import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SUPER_ADMIN_EMAIL = 'shiwathr@gmail.com';
const VEHICLE_TYPES = new Set([
    'Hatchback (WagonR / Alto / Celerio)',
    'Sedan (Dzire / Etios / Amaze)',
    'SUV (Innova / Xylo / Bolero)',
    'Luxury SUV (Innova Crysta / Hycross)',
    'Sumo / Bolero Gold (Hill Special)',
    'Bike / Scooter'
]);
const EXP_OPTIONS = new Set([
    'Less than 2 Years',
    '2–5 Years',
    '5–10 Years',
    '10+ Years'
]);
const ALLOWED_SERVICES = new Set([
    'Sightseeing',
    'Airport / NJP Transfers',
    'Hyperlocal',
    'Outstation'
]);
const VERIFICATION_STATUSES = new Set(['pending', 'verified', 'rejected']);
const TRIP_STATUSES = new Set(['open', 'assigned', 'accepted', 'in_progress', 'completed', 'cancelled']);
const BOOKING_STATUSES = new Set(['pending', 'accepted', 'converted', 'rejected']);

const firebaseConfig = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'firebase-applet-config.json'), 'utf8')
);

const adminApp = getApps().length
    ? getApps()[0]
    : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);
const adminDb = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));

app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    next();
});

// --- Helpers ---
function cleanStr(val, maxLen) {
    return String(val ?? '').trim().slice(0, maxLen);
}

function normalizeIndianPhone(raw) {
    const digits = String(raw ?? '').replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
    if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
    return digits;
}

function serializeValue(val) {
    if (val && typeof val.toDate === 'function') {
        return val.toDate().toISOString();
    }
    return val;
}

function serializeDoc(docSnap) {
    const raw = docSnap.data() || {};
    const out = { id: docSnap.id };
    for (const [k, v] of Object.entries(raw)) {
        out[k] = serializeValue(v);
    }
    return out;
}

async function logActivity({ type, action, summary, actorEmail, entityId }) {
    try {
        await adminDb.collection('activities').add({
            type: cleanStr(type, 30),
            action: cleanStr(action, 40),
            summary: cleanStr(summary, 300),
            actorEmail: cleanStr(actorEmail, 160),
            entityId: cleanStr(entityId, 128),
            createdAt: FieldValue.serverTimestamp()
        });
    } catch (err) {
        console.error('Failed to write activity log:', err);
    }
}

async function resolveDriverSnapshot(driverId) {
    if (!driverId) {
        return {
            assignedDriverId: '',
            assignedDriverName: '',
            assignedDriverPlate: '',
            assignedDriverPhone: ''
        };
    }
    const snap = await adminDb.collection('drivers').doc(driverId).get();
    if (!snap.exists) {
        const err = new Error('Selected driver was not found');
        err.statusCode = 404;
        throw err;
    }
    const d = snap.data();
    return {
        assignedDriverId: snap.id,
        assignedDriverName: cleanStr(d.name, 80),
        assignedDriverPlate: cleanStr(d.plate, 20),
        assignedDriverPhone: cleanStr(d.phone, 15)
    };
}

// Simple in-memory rate limit for public booking intake
const bookingHits = new Map();
function bookingRateLimit(req, res, next) {
    const now = Date.now();
    const windowMs = 10 * 60 * 1000;
    const maxHits = 15;
    const key = req.ip || 'unknown';
    const arr = (bookingHits.get(key) || []).filter((ts) => now - ts < windowMs);
    if (arr.length >= maxHits) {
        return res.status(429).json({ error: 'Too many booking requests. Please try again shortly.' });
    }
    arr.push(now);
    bookingHits.set(key, arr);
    next();
}

// Strict Super Admin auth middleware (cryptographically verifies Firebase ID token)
async function requireSuperAdmin(req, res, next) {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Authentication required' });
    }
    const token = authHeader.slice(7).trim();
    if (!token) {
        return res.status(401).json({ error: 'Missing authentication token' });
    }
    try {
        const decoded = await adminAuth.verifyIdToken(token);
        const email = String(decoded.email || '').toLowerCase();
        if (email !== SUPER_ADMIN_EMAIL || decoded.email_verified !== true) {
            return res.status(403).json({ error: 'Super Admin access denied for this account' });
        }
        req.adminUser = { uid: decoded.uid, email };
        next();
    } catch (err) {
        console.error('Auth verification failed:', err?.code || err?.message);
        return res.status(401).json({ error: 'Invalid or expired session token' });
    }
}

function sendError(res, err, fallback = 'Server error') {
    const code = err?.statusCode || 500;
    if (code >= 500) console.error(fallback, err);
    return res.status(code).json({ error: code < 500 ? err.message : fallback });
}

// --- Public API ---
app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
});

app.post('/api/bookings', bookingRateLimit, async (req, res) => {
    try {
        const customerName = cleanStr(req.body?.customerName, 80);
        const customerPhone = cleanStr(req.body?.customerPhone, 15);
        const pickup = cleanStr(req.body?.pickup, 120);
        const drop = cleanStr(req.body?.drop, 120);
        const rideDate = cleanStr(req.body?.rideDate || 'Not specified', 20);
        const rideTime = cleanStr(req.body?.rideTime || 'Not specified', 20);
        const notes = cleanStr(req.body?.notes, 300);

        if (customerName.length < 2 || pickup.length < 2 || drop.length < 2) {
            return res.status(400).json({ error: 'Please provide valid name, pickup, and drop locations.' });
        }
        if (customerPhone && !/^[+0-9 -]{6,15}$/.test(customerPhone)) {
            return res.status(400).json({ error: 'Invalid phone number format.' });
        }

        const ref = await adminDb.collection('bookings').add({
            customerName,
            customerPhone,
            pickup,
            drop,
            rideDate,
            rideTime,
            notes,
            status: 'pending',
            tripId: '',
            source: 'web',
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });

        await logActivity({
            type: 'booking',
            action: 'received',
            summary: `New booking from ${customerName}: ${pickup} → ${drop} (${rideDate} ${rideTime})`,
            actorEmail: 'customer-web',
            entityId: ref.id
        });

        return res.status(201).json({ id: ref.id, status: 'pending' });
    } catch (err) {
        return sendError(res, err, 'Could not save booking');
    }
});

// --- Protected Super Admin API ---
app.get('/api/admin/overview', requireSuperAdmin, async (_req, res) => {
    try {
        const [driversSnap, tripsSnap, bookingsSnap, activitiesSnap] = await Promise.all([
            adminDb.collection('drivers').get(),
            adminDb.collection('trips').get(),
            adminDb.collection('bookings').get(),
            adminDb.collection('activities').orderBy('createdAt', 'desc').limit(100).get()
        ]);

        const rank = { pending: 0, rejected: 1, verified: 2 };
        const drivers = driversSnap.docs
            .map(serializeDoc)
            .sort((a, b) => (rank[a.verificationStatus] ?? 9) - (rank[b.verificationStatus] ?? 9)
                || String(a.name || '').localeCompare(String(b.name || '')));

        const trips = tripsSnap.docs
            .map(serializeDoc)
            .sort((a, b) => `${b.tripDate || ''} ${b.tripTime || ''}`.localeCompare(`${a.tripDate || ''} ${a.tripTime || ''}`));

        const bRank = { pending: 0, accepted: 1, converted: 2, rejected: 3 };
        const bookings = bookingsSnap.docs
            .map(serializeDoc)
            .sort((a, b) => (bRank[a.status] ?? 9) - (bRank[b.status] ?? 9)
                || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

        const activities = activitiesSnap.docs.map(serializeDoc);

        const stats = {
            totalDrivers: drivers.length,
            verifiedDrivers: drivers.filter((d) => d.verificationStatus === 'verified').length,
            pendingDrivers: drivers.filter((d) => d.verificationStatus === 'pending').length,
            rejectedDrivers: drivers.filter((d) => d.verificationStatus === 'rejected').length,
            totalTrips: trips.length,
            activeTrips: trips.filter((t) => ['open', 'assigned', 'accepted', 'in_progress'].includes(t.status)).length,
            pendingBookings: bookings.filter((b) => b.status === 'pending').length,
            totalBookings: bookings.length
        };

        return res.json({ stats, drivers, trips, bookings, activities });
    } catch (err) {
        return sendError(res, err, 'Failed to load admin overview');
    }
});

// Drivers: verify / reject / pending
app.post('/api/admin/drivers/:id/verify', requireSuperAdmin, async (req, res) => {
    try {
        const driverId = cleanStr(req.params.id, 128);
        const verificationStatus = cleanStr(req.body?.verificationStatus, 20);
        const adminNote = cleanStr(req.body?.adminNote, 300);

        if (!VERIFICATION_STATUSES.has(verificationStatus)) {
            return res.status(400).json({ error: 'Invalid verification status' });
        }

        const ref = adminDb.collection('drivers').doc(driverId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Driver not found' });

        await ref.update({
            verificationStatus,
            adminNote,
            updatedAt: FieldValue.serverTimestamp()
        });

        const d = snap.data();
        await logActivity({
            type: 'driver',
            action: verificationStatus,
            summary: `Marked driver ${d.name || driverId} (${d.plate || ''}) as ${verificationStatus.toUpperCase()}${adminNote ? ` — "${adminNote}"` : ''}`,
            actorEmail: req.adminUser.email,
            entityId: driverId
        });

        return res.json({ id: driverId, verificationStatus, adminNote });
    } catch (err) {
        return sendError(res, err, 'Failed to update driver status');
    }
});

// Drivers: full edit
app.patch('/api/admin/drivers/:id', requireSuperAdmin, async (req, res) => {
    try {
        const driverId = cleanStr(req.params.id, 128);
        const ref = adminDb.collection('drivers').doc(driverId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Driver not found' });

        const current = snap.data();
        const updates = { updatedAt: FieldValue.serverTimestamp() };

        if (req.body.name !== undefined) {
            const name = cleanStr(req.body.name, 80);
            if (name.length < 2) return res.status(400).json({ error: 'Name must be at least 2 characters' });
            updates.name = name;
        }
        if (req.body.phone !== undefined) {
            const phone = normalizeIndianPhone(req.body.phone);
            if (!/^[6-9]\d{9}$/.test(phone)) return res.status(400).json({ error: 'Invalid 10-digit Indian mobile number' });
            updates.phone = phone;
        }
        if (req.body.vehicleType !== undefined) {
            const vehicleType = cleanStr(req.body.vehicleType, 60);
            if (!VEHICLE_TYPES.has(vehicleType)) return res.status(400).json({ error: 'Invalid vehicle type' });
            updates.vehicleType = vehicleType;
        }
        if (req.body.plate !== undefined) {
            const plate = cleanStr(req.body.plate, 20).toUpperCase();
            if (plate.length < 4) return res.status(400).json({ error: 'Registration number must be at least 4 characters' });
            updates.plate = plate;
        }
        if (req.body.exp !== undefined) {
            const exp = cleanStr(req.body.exp, 30);
            if (!EXP_OPTIONS.has(exp)) return res.status(400).json({ error: 'Invalid experience option' });
            updates.exp = exp;
        }
        if (req.body.model !== undefined) updates.model = cleanStr(req.body.model, 80);
        if (req.body.license !== undefined) updates.license = cleanStr(req.body.license, 30).toUpperCase();
        if (req.body.base !== undefined) {
            const base = cleanStr(req.body.base, 100);
            if (base.length < 2) return res.status(400).json({ error: 'Base location must be at least 2 characters' });
            updates.base = base;
        }
        if (req.body.services !== undefined) {
            if (!Array.isArray(req.body.services)) return res.status(400).json({ error: 'Invalid services list' });
            const unique = [...new Set(req.body.services.filter((s) => ALLOWED_SERVICES.has(s)))].slice(0, 4);
            if (unique.length === 0) return res.status(400).json({ error: 'Select at least one service' });
            updates.services = unique;
        }
        if (req.body.verificationStatus !== undefined) {
            const vs = cleanStr(req.body.verificationStatus, 20);
            if (!VERIFICATION_STATUSES.has(vs)) return res.status(400).json({ error: 'Invalid verification status' });
            updates.verificationStatus = vs;
        }
        if (req.body.adminNote !== undefined) updates.adminNote = cleanStr(req.body.adminNote, 300);

        await ref.update(updates);

        await logActivity({
            type: 'driver',
            action: 'edited',
            summary: `Edited driver profile: ${updates.name || current.name} (${updates.plate || current.plate})`,
            actorEmail: req.adminUser.email,
            entityId: driverId
        });

        const updated = await ref.get();
        return res.json(serializeDoc(updated));
    } catch (err) {
        return sendError(res, err, 'Failed to edit driver');
    }
});

app.delete('/api/admin/drivers/:id', requireSuperAdmin, async (req, res) => {
    try {
        const driverId = cleanStr(req.params.id, 128);
        const ref = adminDb.collection('drivers').doc(driverId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Driver not found' });

        const d = snap.data();
        await ref.delete();

        await logActivity({
            type: 'driver',
            action: 'deleted',
            summary: `Removed driver ${d.name || driverId} (${d.plate || ''})`,
            actorEmail: req.adminUser.email,
            entityId: driverId
        });

        return res.json({ deleted: true, id: driverId });
    } catch (err) {
        return sendError(res, err, 'Failed to remove driver');
    }
});

// Trips: create, edit, delete
app.post('/api/admin/trips', requireSuperAdmin, async (req, res) => {
    try {
        const customerName = cleanStr(req.body?.customerName, 80);
        const customerPhone = cleanStr(req.body?.customerPhone, 15);
        const pickup = cleanStr(req.body?.pickup, 120);
        const drop = cleanStr(req.body?.drop, 120);
        const tripDate = cleanStr(req.body?.tripDate, 10);
        const tripTime = cleanStr(req.body?.tripTime, 5);
        const vehicleType = cleanStr(req.body?.vehicleType || 'Any Cab', 60);
        const fare = Number(req.body?.fare || 0);
        const notes = cleanStr(req.body?.notes, 400);
        const rawDriverId = cleanStr(req.body?.assignedDriverId, 128);

        if (customerName.length < 2 || pickup.length < 2 || drop.length < 2) {
            return res.status(400).json({ error: 'Guest name, pickup & drop need at least 2 characters' });
        }
        if (customerPhone && !/^[+0-9 -]{6,15}$/.test(customerPhone)) {
            return res.status(400).json({ error: 'Guest phone can only use digits, +, spaces, or -' });
        }
        if (!/^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.test(tripDate)) {
            return res.status(400).json({ error: 'Enter a valid trip date (YYYY-MM-DD)' });
        }
        if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(tripTime)) {
            return res.status(400).json({ error: 'Enter a valid trip time (HH:MM)' });
        }
        if (!Number.isFinite(fare) || fare < 0 || fare > 500000) {
            return res.status(400).json({ error: 'Enter a valid fare amount (0–500000)' });
        }

        const assignment = await resolveDriverSnapshot(rawDriverId);
        const status = assignment.assignedDriverId ? 'assigned' : 'open';

        const ref = await adminDb.collection('trips').add({
            customerName,
            customerPhone,
            pickup,
            drop,
            tripDate,
            tripTime,
            vehicleType,
            fare,
            notes,
            status,
            ...assignment,
            createdBy: req.adminUser.uid,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });

        await logActivity({
            type: 'trip',
            action: 'created',
            summary: `Created trip: ${pickup} → ${drop} (${tripDate} ${tripTime}, ₹${fare})${assignment.assignedDriverName ? ` → ${assignment.assignedDriverName}` : ' [Open]'}`,
            actorEmail: req.adminUser.email,
            entityId: ref.id
        });

        const created = await ref.get();
        return res.status(201).json(serializeDoc(created));
    } catch (err) {
        return sendError(res, err, 'Failed to create trip');
    }
});

app.patch('/api/admin/trips/:id', requireSuperAdmin, async (req, res) => {
    try {
        const tripId = cleanStr(req.params.id, 128);
        const ref = adminDb.collection('trips').doc(tripId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Trip not found' });

        const current = snap.data();
        const updates = { updatedAt: FieldValue.serverTimestamp() };

        if (req.body.customerName !== undefined) {
            const v = cleanStr(req.body.customerName, 80);
            if (v.length < 2) return res.status(400).json({ error: 'Guest name must be at least 2 characters' });
            updates.customerName = v;
        }
        if (req.body.customerPhone !== undefined) {
            const v = cleanStr(req.body.customerPhone, 15);
            if (v && !/^[+0-9 -]{6,15}$/.test(v)) return res.status(400).json({ error: 'Invalid guest phone format' });
            updates.customerPhone = v;
        }
        if (req.body.pickup !== undefined) {
            const v = cleanStr(req.body.pickup, 120);
            if (v.length < 2) return res.status(400).json({ error: 'Pickup must be at least 2 characters' });
            updates.pickup = v;
        }
        if (req.body.drop !== undefined) {
            const v = cleanStr(req.body.drop, 120);
            if (v.length < 2) return res.status(400).json({ error: 'Drop must be at least 2 characters' });
            updates.drop = v;
        }
        if (req.body.tripDate !== undefined) {
            const v = cleanStr(req.body.tripDate, 10);
            if (!/^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.test(v)) return res.status(400).json({ error: 'Invalid trip date' });
            updates.tripDate = v;
        }
        if (req.body.tripTime !== undefined) {
            const v = cleanStr(req.body.tripTime, 5);
            if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(v)) return res.status(400).json({ error: 'Invalid trip time' });
            updates.tripTime = v;
        }
        if (req.body.vehicleType !== undefined) updates.vehicleType = cleanStr(req.body.vehicleType, 60);
        if (req.body.fare !== undefined) {
            const fare = Number(req.body.fare);
            if (!Number.isFinite(fare) || fare < 0 || fare > 500000) return res.status(400).json({ error: 'Invalid fare amount' });
            updates.fare = fare;
        }
        if (req.body.notes !== undefined) updates.notes = cleanStr(req.body.notes, 400);

        let assignmentChanged = false;
        if (req.body.assignedDriverId !== undefined) {
            const driverId = cleanStr(req.body.assignedDriverId, 128);
            const assignment = await resolveDriverSnapshot(driverId);
            Object.assign(updates, assignment);
            assignmentChanged = driverId !== (current.assignedDriverId || '');
            if (req.body.status === undefined) {
                updates.status = assignment.assignedDriverId ? 'assigned' : 'open';
            }
        }
        if (req.body.status !== undefined) {
            const status = cleanStr(req.body.status, 20);
            if (!TRIP_STATUSES.has(status)) return res.status(400).json({ error: 'Invalid trip status' });
            updates.status = status;
        }

        await ref.update(updates);

        const nextPickup = updates.pickup || current.pickup;
        const nextDrop = updates.drop || current.drop;
        const action = assignmentChanged ? 'reassigned' : (updates.status && updates.status !== current.status ? 'status_updated' : 'edited');
        await logActivity({
            type: 'trip',
            action,
            summary: `Updated trip ${nextPickup} → ${nextDrop} (${updates.status || current.status}${updates.assignedDriverName ? ` • ${updates.assignedDriverName}` : ''})`,
            actorEmail: req.adminUser.email,
            entityId: tripId
        });

        const updated = await ref.get();
        return res.json(serializeDoc(updated));
    } catch (err) {
        return sendError(res, err, 'Failed to update trip');
    }
});

app.delete('/api/admin/trips/:id', requireSuperAdmin, async (req, res) => {
    try {
        const tripId = cleanStr(req.params.id, 128);
        const ref = adminDb.collection('trips').doc(tripId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Trip not found' });

        const t = snap.data();
        await ref.delete();

        await logActivity({
            type: 'trip',
            action: 'deleted',
            summary: `Deleted trip: ${t.pickup || ''} → ${t.drop || ''} (${t.customerName || ''})`,
            actorEmail: req.adminUser.email,
            entityId: tripId
        });

        return res.json({ deleted: true, id: tripId });
    } catch (err) {
        return sendError(res, err, 'Failed to delete trip');
    }
});

// Bookings: accept, edit, reject, convert to trip, delete
app.patch('/api/admin/bookings/:id', requireSuperAdmin, async (req, res) => {
    try {
        const bookingId = cleanStr(req.params.id, 128);
        const ref = adminDb.collection('bookings').doc(bookingId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Booking not found' });

        const current = snap.data();
        const updates = { updatedAt: FieldValue.serverTimestamp() };

        if (req.body.customerName !== undefined) {
            const v = cleanStr(req.body.customerName, 80);
            if (v.length < 2) return res.status(400).json({ error: 'Name must be at least 2 characters' });
            updates.customerName = v;
        }
        if (req.body.customerPhone !== undefined) {
            const v = cleanStr(req.body.customerPhone, 15);
            if (v && !/^[+0-9 -]{6,15}$/.test(v)) return res.status(400).json({ error: 'Invalid phone format' });
            updates.customerPhone = v;
        }
        if (req.body.pickup !== undefined) {
            const v = cleanStr(req.body.pickup, 120);
            if (v.length < 2) return res.status(400).json({ error: 'Pickup must be at least 2 characters' });
            updates.pickup = v;
        }
        if (req.body.drop !== undefined) {
            const v = cleanStr(req.body.drop, 120);
            if (v.length < 2) return res.status(400).json({ error: 'Drop must be at least 2 characters' });
            updates.drop = v;
        }
        if (req.body.rideDate !== undefined) updates.rideDate = cleanStr(req.body.rideDate, 20);
        if (req.body.rideTime !== undefined) updates.rideTime = cleanStr(req.body.rideTime, 20);
        if (req.body.notes !== undefined) updates.notes = cleanStr(req.body.notes, 300);
        if (req.body.status !== undefined) {
            const status = cleanStr(req.body.status, 20);
            if (!BOOKING_STATUSES.has(status)) return res.status(400).json({ error: 'Invalid booking status' });
            updates.status = status;
        }

        await ref.update(updates);

        await logActivity({
            type: 'booking',
            action: updates.status || 'edited',
            summary: `Booking ${updates.customerName || current.customerName}: ${updates.pickup || current.pickup} → ${updates.drop || current.drop} marked ${(updates.status || current.status).toUpperCase()}`,
            actorEmail: req.adminUser.email,
            entityId: bookingId
        });

        const updated = await ref.get();
        return res.json(serializeDoc(updated));
    } catch (err) {
        return sendError(res, err, 'Failed to update booking');
    }
});

app.post('/api/admin/bookings/:id/convert', requireSuperAdmin, async (req, res) => {
    try {
        const bookingId = cleanStr(req.params.id, 128);
        const ref = adminDb.collection('bookings').doc(bookingId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Booking not found' });

        const b = snap.data();
        const fallbackDate = new Date().toISOString().split('T')[0];
        const tripDate = /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.test(b.rideDate || '')
            ? b.rideDate
            : fallbackDate;
        const tripTime = /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(b.rideTime || '')
            ? b.rideTime
            : '09:00';
        const fare = Number(req.body?.fare || 0);
        const vehicleType = cleanStr(req.body?.vehicleType || 'Any Cab', 60);
        const assignment = await resolveDriverSnapshot(cleanStr(req.body?.assignedDriverId, 128));

        if (!Number.isFinite(fare) || fare < 0 || fare > 500000) {
            return res.status(400).json({ error: 'Invalid fare amount' });
        }

        const tripRef = await adminDb.collection('trips').add({
            customerName: cleanStr(b.customerName, 80),
            customerPhone: cleanStr(b.customerPhone, 15),
            pickup: cleanStr(b.pickup, 120),
            drop: cleanStr(b.drop, 120),
            tripDate,
            tripTime,
            vehicleType,
            fare,
            notes: cleanStr(b.notes, 400),
            status: assignment.assignedDriverId ? 'assigned' : 'open',
            ...assignment,
            createdBy: req.adminUser.uid,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });

        await ref.update({
            status: 'converted',
            tripId: tripRef.id,
            updatedAt: FieldValue.serverTimestamp()
        });

        await logActivity({
            type: 'booking',
            action: 'converted',
            summary: `Converted booking from ${b.customerName} (${b.pickup} → ${b.drop}) into Trip`,
            actorEmail: req.adminUser.email,
            entityId: tripRef.id
        });

        const tripSnap = await tripRef.get();
        return res.status(201).json({ bookingId, trip: serializeDoc(tripSnap) });
    } catch (err) {
        return sendError(res, err, 'Failed to convert booking to trip');
    }
});

app.delete('/api/admin/bookings/:id', requireSuperAdmin, async (req, res) => {
    try {
        const bookingId = cleanStr(req.params.id, 128);
        const ref = adminDb.collection('bookings').doc(bookingId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Booking not found' });

        const b = snap.data();
        await ref.delete();

        await logActivity({
            type: 'booking',
            action: 'deleted',
            summary: `Deleted booking from ${b.customerName || bookingId}`,
            actorEmail: req.adminUser.email,
            entityId: bookingId
        });

        return res.json({ deleted: true, id: bookingId });
    } catch (err) {
        return sendError(res, err, 'Failed to delete booking');
    }
});

// --- Static files allowlist ---
const PUBLIC_FILES = new Map([
    ['/', 'index.html'],
    ['/index.html', 'index.html'],
    ['/admin', 'index.html'],
    ['/portal.js', 'portal.js'],
    ['/manifest.json', 'manifest.json'],
    ['/sw.js', 'sw.js'],
    ['/firebase-applet-config.json', 'firebase-applet-config.json']
]);

app.get(Array.from(PUBLIC_FILES.keys()), (req, res) => {
    const file = PUBLIC_FILES.get(req.path);
    if (file === 'sw.js' || file === 'index.html' || file === 'portal.js') {
        res.setHeader('Cache-Control', 'no-cache');
    }
    res.sendFile(path.join(__dirname, file));
});

app.use('/icons', express.static(path.join(__dirname, 'icons'), {
    fallthrough: false,
    maxAge: '7d'
}));

app.use((_req, res) => {
    res.status(404).send('Not found');
});

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
app.listen(PORT, HOST, () => {
    console.log(`Darjeeling Taxi Service listening on http://localhost:${PORT}`);
});
