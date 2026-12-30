import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import {
    BOOKING_STATUSES,
    TRIP_STATUSES,
    BOOKING_CATEGORIES,
    AVAILABILITY_STATUSES,
    DOC_TYPES,
    DOC_STATUSES,
    DEFAULT_PRICING,
    DEFAULT_CATALOG,
    phonesMatch,
    generateBookingRef,
    isValidDriverTransition,
    sanitizePricing,
    calculateFareEstimate,
    sanitizeCatalog,
    extractYouTubeId,
    isValidDocumentUpload,
    toCsv,
    sanitizeCoordPair,
    findLandmarkCoords,
    haversineKm,
    computeBoostedFare
} from './lib/core.js';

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
const COMPANY_WHATSAPP = '918918843345';
const WHATSAPP_MODES = new Set(['company', 'driver']);
const DEFAULT_WHATSAPP_MODE = 'company';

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
const defaultJsonParser = express.json({ limit: '64kb' });
const docJsonParser = express.json({ limit: '1mb' });
app.use((req, res, next) => {
    if (req.path === '/api/driver/documents' && req.method === 'POST') {
        return docJsonParser(req, res, next);
    }
    return defaultJsonParser(req, res, next);
});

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

function normalizeUsername(raw) {
    return String(raw ?? '')
        .trim()
        .toLowerCase()
        .replace(/^@+/, '')
        .replace(/[^a-z0-9_]+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 30);
}

function isValidPhotoUrl(url) {
    if (url === '') return true;
    if (typeof url !== 'string' || url.length > 80000) return false;
    return /^https:\/\/.+/i.test(url)
        || /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(url);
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

// Simple in-memory rate limit for public review intake
const reviewHits = new Map();
function reviewRateLimit(req, res, next) {
    const now = Date.now();
    const windowMs = 10 * 60 * 1000;
    const maxHits = 10;
    const key = req.ip || 'unknown';
    const arr = (reviewHits.get(key) || []).filter((ts) => now - ts < windowMs);
    if (arr.length >= maxHits) {
        return res.status(429).json({ error: 'Too many reviews submitted. Please try again shortly.' });
    }
    arr.push(now);
    reviewHits.set(key, arr);
    next();
}

// Authenticated user middleware (for signed-in drivers reading their own summary/reviews)
async function requireAuthenticatedUser(req, res, next) {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Authentication required' });
    }
    const token = authHeader.slice(7).trim();
    if (!token) return res.status(401).json({ error: 'Missing authentication token' });
    try {
        const decoded = await adminAuth.verifyIdToken(token);
        req.user = { uid: decoded.uid, email: String(decoded.email || '').toLowerCase() };
        next();
    } catch (err) {
        console.error('Auth verification failed:', err?.code || err?.message);
        return res.status(401).json({ error: 'Invalid or expired session token' });
    }
}

// Compute live completed trips, review count, and average star rating per driver
function computeDriverStats(trips, reviews) {
    const statsMap = new Map();
    const getOrCreate = (id) => {
        if (!statsMap.has(id)) statsMap.set(id, { tripsCompleted: 0, reviewCount: 0, ratingSum: 0, avgRating: 0 });
        return statsMap.get(id);
    };
    for (const t of trips) {
        if (t.status === 'completed' && t.assignedDriverId) {
            getOrCreate(t.assignedDriverId).tripsCompleted += 1;
        }
    }
    for (const r of reviews) {
        if (r.driverId && Number.isFinite(Number(r.rating))) {
            const s = getOrCreate(r.driverId);
            s.reviewCount += 1;
            s.ratingSum += Number(r.rating);
        }
    }
    for (const s of statsMap.values()) {
        s.avgRating = s.reviewCount > 0 ? Math.round((s.ratingSum / s.reviewCount) * 10) / 10 : 0;
    }
    return statsMap;
}

const HERO_MEDIA_TYPES = new Set(['default', 'image', 'youtube']);
const DEFAULT_HERO_MEDIA = { type: 'default', url: '', youtubeId: '' };

function sanitizeHeroMedia(raw) {
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_HERO_MEDIA };
    const type = cleanStr(raw.type, 20).toLowerCase();
    if (!HERO_MEDIA_TYPES.has(type) || type === 'default') return { ...DEFAULT_HERO_MEDIA };
    const url = cleanStr(raw.url, 1000);
    if (type === 'image') {
        return /^https?:\/\//i.test(url) ? { type: 'image', url, youtubeId: '' } : { ...DEFAULT_HERO_MEDIA };
    }
    const youtubeId = extractYouTubeId(url || raw.youtubeId);
    if (!youtubeId) return { ...DEFAULT_HERO_MEDIA };
    return {
        type: 'youtube',
        url: url || `https://youtu.be/${youtubeId}`,
        youtubeId
    };
}

// Global dispatch & site settings (default: company WhatsApp routing, default hero carousel)
async function getDispatchSettings() {
    try {
        const snap = await adminDb.collection('settings').doc('dispatch').get();
        const data = snap.exists ? snap.data() : null;
        const mode = data?.bookingWhatsAppMode;
        return {
            bookingWhatsAppMode: WHATSAPP_MODES.has(mode) ? mode : DEFAULT_WHATSAPP_MODE,
            companyWhatsApp: COMPANY_WHATSAPP,
            heroMedia: sanitizeHeroMedia(data?.heroMedia)
        };
    } catch (err) {
        console.error('Failed to load dispatch settings, defaulting:', err?.message);
        return {
            bookingWhatsAppMode: DEFAULT_WHATSAPP_MODE,
            companyWhatsApp: COMPANY_WHATSAPP,
            heroMedia: { ...DEFAULT_HERO_MEDIA }
        };
    }
}

async function getPricingSettings() {
    try {
        const snap = await adminDb.collection('settings').doc('pricing').get();
        return snap.exists ? sanitizePricing(snap.data()) : sanitizePricing(DEFAULT_PRICING);
    } catch (err) {
        console.error('Failed to load pricing settings, defaulting:', err?.message);
        return sanitizePricing(DEFAULT_PRICING);
    }
}

async function getCatalogSettings() {
    try {
        const snap = await adminDb.collection('settings').doc('catalog').get();
        return snap.exists ? sanitizeCatalog(snap.data()) : sanitizeCatalog(DEFAULT_CATALOG);
    } catch (err) {
        console.error('Failed to load catalog settings, defaulting:', err?.message);
        return sanitizeCatalog(DEFAULT_CATALOG);
    }
}

async function syncLinkedBookingStatus(tripId, tripStatus, extra = {}) {
    if (!tripId) return;
    try {
        const snap = await adminDb.collection('bookings').where('tripId', '==', tripId).limit(3).get();
        if (snap.empty) return;
        const statusMap = {
            open: 'confirmed',
            assigned: 'assigned',
            accepted: 'accepted',
            driver_arriving: 'driver_arriving',
            in_progress: 'in_progress',
            completed: 'completed',
            cancelled: 'cancelled'
        };
        const mapped = statusMap[tripStatus];
        if (!mapped) return;
        const batch = adminDb.batch();
        snap.docs.forEach((d) => {
            const payload = { status: mapped, updatedAt: FieldValue.serverTimestamp() };
            if (tripStatus === 'cancelled' && extra.cancellationReason) {
                payload.cancellationReason = cleanStr(extra.cancellationReason, 200);
                payload.cancelledBy = cleanStr(extra.cancelledBy || 'driver', 40);
                payload.cancelledAt = FieldValue.serverTimestamp();
            }
            if (extra.assignedDriverName !== undefined) {
                payload.assignedDriverName = cleanStr(extra.assignedDriverName, 80);
            }
            batch.update(d.ref, payload);
        });
        await batch.commit();
    } catch (err) {
        console.warn('Linked booking sync skipped:', err?.message);
    }
}

// Public driver profile projection (never exposes email, license, plate, or adminNote;
// only exposes whatsappNumber when admin enables direct-to-driver WhatsApp booking)
function toPublicDriverProfile(d, statsMap, { includeWhatsApp = false } = {}) {
    const s = statsMap.get(d.id) || { tripsCompleted: 0, reviewCount: 0, avgRating: 0 };
    const profile = {
        id: d.id,
        name: d.name || '',
        username: d.username || '',
        photoUrl: d.photoUrl || '',
        vehicleType: d.vehicleType || '',
        model: d.model || '',
        vehicleCapacity: Number(d.vehicleCapacity) || 0,
        exp: d.exp || '',
        base: d.base || '',
        services: Array.isArray(d.services) ? d.services : [],
        bio: d.bio || '',
        languages: d.languages || '',
        availability: AVAILABILITY_STATUSES.has(d.availability) ? d.availability : 'available',
        tripsCompleted: s.tripsCompleted,
        reviewCount: s.reviewCount,
        avgRating: s.avgRating
    };
    if (includeWhatsApp) {
        const normPhone = normalizeIndianPhone(d.phone);
        profile.whatsappNumber = /^[6-9]\d{9}$/.test(normPhone) ? `91${normPhone}` : null;
    }
    return profile;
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

app.get('/api/settings/public', async (_req, res) => {
    const [settings, pricing, catalog] = await Promise.all([
        getDispatchSettings(),
        getPricingSettings(),
        getCatalogSettings()
    ]);
    const rawMapbox = String(process.env.MAPBOX_PUBLIC_TOKEN || '').trim();
    const mapboxPublicToken = rawMapbox.startsWith('pk.') ? rawMapbox : '';
    return res.json({
        ...settings,
        pricing,
        catalog,
        mapboxPublicToken,
        mapEngine: mapboxPublicToken ? 'mapbox' : 'osm_fallback'
    });
});

app.get('/api/pricing', async (_req, res) => {
    const pricing = await getPricingSettings();
    return res.json(pricing);
});

app.get('/api/catalog', async (_req, res) => {
    const catalog = await getCatalogSettings();
    return res.json(catalog);
});

app.post('/api/fare-estimate', async (req, res) => {
    try {
        const [pricing, catalog] = await Promise.all([getPricingSettings(), getCatalogSettings()]);
        const estimate = calculateFareEstimate({
            pricing,
            catalog,
            category: cleanStr(req.body?.category, 30),
            vehicleType: cleanStr(req.body?.vehicleType, 60),
            distanceKm: req.body?.distanceKm,
            rideTime: cleanStr(req.body?.rideTime, 10),
            drop: cleanStr(req.body?.drop, 120)
        });
        return res.json({ ...estimate, currency: pricing.currency });
    } catch (err) {
        return sendError(res, err, 'Could not estimate fare');
    }
});

app.get('/api/drivers', async (_req, res) => {
    try {
        const [driversSnap, tripsSnap, reviewsSnap, settings] = await Promise.all([
            adminDb.collection('drivers').where('verificationStatus', '==', 'verified').get(),
            adminDb.collection('trips').where('status', '==', 'completed').get(),
            adminDb.collection('reviews').get(),
            getDispatchSettings()
        ]);
        const includeWhatsApp = settings.bookingWhatsAppMode === 'driver';
        const trips = tripsSnap.docs.map(serializeDoc);
        const reviews = reviewsSnap.docs.map(serializeDoc);
        const statsMap = computeDriverStats(trips, reviews);
        const drivers = driversSnap.docs
            .map(serializeDoc)
            .map((d) => toPublicDriverProfile(d, statsMap, { includeWhatsApp }))
            .sort((a, b) => (b.avgRating - a.avgRating)
                || (b.tripsCompleted - a.tripsCompleted)
                || a.name.localeCompare(b.name));
        return res.json({
            drivers,
            bookingWhatsAppMode: settings.bookingWhatsAppMode,
            companyWhatsApp: settings.companyWhatsApp,
            heroMedia: settings.heroMedia
        });
    } catch (err) {
        return sendError(res, err, 'Could not load drivers');
    }
});

app.get('/api/drivers/:id', async (req, res) => {
    try {
        const rawParam = cleanStr(req.params.id, 128);
        let driverSnap = await adminDb.collection('drivers').doc(rawParam).get();
        if (!driverSnap.exists) {
            const handle = normalizeUsername(rawParam);
            if (handle.length >= 3) {
                const byHandle = await adminDb.collection('drivers')
                    .where('username', '==', handle)
                    .where('verificationStatus', '==', 'verified')
                    .limit(1)
                    .get();
                if (!byHandle.empty) driverSnap = byHandle.docs[0];
            }
        }
        if (!driverSnap.exists) return res.status(404).json({ error: 'Driver not found' });
        const rawDriver = serializeDoc(driverSnap);
        if (rawDriver.verificationStatus !== 'verified') {
            return res.status(404).json({ error: 'Driver profile is not public yet' });
        }
        const driverId = driverSnap.id;
        const [tripsSnap, reviewsSnap, settings] = await Promise.all([
            adminDb.collection('trips').where('assignedDriverId', '==', driverId).where('status', '==', 'completed').get(),
            adminDb.collection('reviews').where('driverId', '==', driverId).get(),
            getDispatchSettings()
        ]);
        const includeWhatsApp = settings.bookingWhatsAppMode === 'driver';
        const reviews = reviewsSnap.docs
            .map(serializeDoc)
            .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
        const statsMap = computeDriverStats(tripsSnap.docs.map(serializeDoc), reviews);
        return res.json({
            driver: toPublicDriverProfile(rawDriver, statsMap, { includeWhatsApp }),
            reviews,
            bookingWhatsAppMode: settings.bookingWhatsAppMode,
            companyWhatsApp: settings.companyWhatsApp
        });
    } catch (err) {
        return sendError(res, err, 'Could not load driver profile');
    }
});

app.post('/api/drivers/:id/reviews', reviewRateLimit, async (req, res) => {
    try {
        const driverId = cleanStr(req.params.id, 128);
        const reviewerName = cleanStr(req.body?.reviewerName, 60);
        const rating = Number(req.body?.rating);
        const comment = cleanStr(req.body?.comment, 400);
        const tripType = cleanStr(req.body?.tripType, 60);

        if (reviewerName.length < 2) {
            return res.status(400).json({ error: 'Please enter your name (min 2 characters).' });
        }
        if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
            return res.status(400).json({ error: 'Please select a star rating from 1 to 5.' });
        }
        if (comment.length < 2) {
            return res.status(400).json({ error: 'Please write a short review comment.' });
        }

        const driverSnap = await adminDb.collection('drivers').doc(driverId).get();
        if (!driverSnap.exists || driverSnap.data()?.verificationStatus !== 'verified') {
            return res.status(404).json({ error: 'Only verified drivers can receive reviews.' });
        }

        const ref = await adminDb.collection('reviews').add({
            driverId,
            reviewerName,
            rating,
            comment,
            tripType,
            createdAt: FieldValue.serverTimestamp()
        });

        await logActivity({
            type: 'review',
            action: 'created',
            summary: `New ${rating}★ review for ${driverSnap.data()?.name || driverId} by ${reviewerName}`,
            actorEmail: 'guest-review',
            entityId: ref.id
        });

        const saved = await ref.get();
        return res.status(201).json({ review: serializeDoc(saved) });
    } catch (err) {
        return sendError(res, err, 'Could not submit review');
    }
});

// --- Authenticated Driver Summary & Vara APIs ---
async function requireVerifiedDriverAccount(uid) {
    const snap = await adminDb.collection('drivers').doc(uid).get();
    if (!snap.exists) {
        const err = new Error('Complete your driver registration first.');
        err.statusCode = 403;
        throw err;
    }
    const data = snap.data();
    if (data.verificationStatus !== 'verified') {
        const err = new Error('Only verified drivers can access the Vara board.');
        err.statusCode = 403;
        throw err;
    }
    return { id: snap.id, ...data };
}

// Driver: read/save profile (server-gated to guarantee consistency & support expiry metadata)
app.get('/api/driver/profile', requireAuthenticatedUser, async (req, res) => {
    try {
        const snap = await adminDb.collection('drivers').doc(req.user.uid).get();
        if (!snap.exists) return res.json({ profile: null });
        return res.json({ profile: serializeDoc(snap) });
    } catch (err) {
        return sendError(res, err, 'Could not load driver profile');
    }
});

app.put('/api/driver/profile', requireAuthenticatedUser, async (req, res) => {
    try {
        const uid = req.user.uid;
        const name = cleanStr(req.body?.name, 80);
        const usernameRaw = String(req.body?.username ?? '').trim();
        const username = usernameRaw ? normalizeUsername(usernameRaw) : '';
        const photoUrl = String(req.body?.photoUrl ?? '').trim();
        const phone = normalizeIndianPhone(req.body?.phone);
        const vehicleType = cleanStr(req.body?.vehicleType, 60);
        const plate = cleanStr(req.body?.plate, 20).toUpperCase();
        const exp = cleanStr(req.body?.exp, 30);
        const model = cleanStr(req.body?.model, 80);
        const license = cleanStr(req.body?.license, 30).toUpperCase();
        const base = cleanStr(req.body?.base, 100);
        const languages = cleanStr(req.body?.languages, 120);
        const bio = cleanStr(req.body?.bio, 300);
        const vehicleCapacity = Math.min(20, Math.max(0, Number(req.body?.vehicleCapacity) || 0));
        const rcExpiry = cleanStr(req.body?.rcExpiry, 10);
        const insuranceExpiry = cleanStr(req.body?.insuranceExpiry, 10);
        const permitExpiry = cleanStr(req.body?.permitExpiry, 10);
        const services = Array.isArray(req.body?.services)
            ? [...new Set(req.body.services.filter((s) => ALLOWED_SERVICES.has(s)))].slice(0, 4)
            : [];

        if (name.length < 2) return res.status(400).json({ error: 'Full name must be at least 2 characters.' });
        if (username && !/^[a-z0-9_]{3,30}$/.test(username)) {
            return res.status(400).json({ error: 'Username must be 3–30 chars (lowercase letters, numbers, _).' });
        }
        if (photoUrl && !isValidPhotoUrl(photoUrl)) {
            return res.status(400).json({ error: 'Invalid profile photo format or size.' });
        }
        if (!/^[6-9]\d{9}$/.test(phone)) return res.status(400).json({ error: 'Enter a valid 10-digit Indian mobile number.' });
        if (!VEHICLE_TYPES.has(vehicleType)) return res.status(400).json({ error: 'Select a valid vehicle type.' });
        if (plate.length < 4) return res.status(400).json({ error: 'Vehicle registration number must be at least 4 characters.' });
        if (!EXP_OPTIONS.has(exp)) return res.status(400).json({ error: 'Select a valid driving experience option.' });
        if (base.length < 2) return res.status(400).json({ error: 'Base location must be at least 2 characters.' });
        if (services.length === 0) return res.status(400).json({ error: 'Select at least one service.' });

        const dateRe = /^$|^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;
        if (!dateRe.test(rcExpiry) || !dateRe.test(insuranceExpiry) || !dateRe.test(permitExpiry)) {
            return res.status(400).json({ error: 'Expiry dates must be in YYYY-MM-DD format.' });
        }

        if (username) {
            const conflict = await adminDb.collection('drivers').where('username', '==', username).limit(2).get();
            if (conflict.docs.some((d) => d.id !== uid)) {
                return res.status(409).json({ error: `Username @${username} is already taken.` });
            }
        }

        const ref = adminDb.collection('drivers').doc(uid);
        const snap = await ref.get();
        const isUpdate = snap.exists;
        const payload = {
            name, username, photoUrl, phone, vehicleType, plate, exp, model,
            license, base, languages, bio, services,
            vehicleCapacity, rcExpiry, insuranceExpiry, permitExpiry,
            updatedAt: FieldValue.serverTimestamp()
        };

        if (isUpdate) {
            await ref.update(payload);
        } else {
            await ref.set({
                ...payload,
                ownerId: uid,
                email: req.user.email || '',
                availability: 'available',
                verificationStatus: 'pending',
                adminNote: '',
                createdAt: FieldValue.serverTimestamp()
            });
            await logActivity({
                type: 'driver',
                action: 'registered',
                summary: `New driver registered: ${name} (${plate})`,
                actorEmail: req.user.email || uid,
                entityId: uid
            });
        }

        const saved = await ref.get();
        return res.status(isUpdate ? 200 : 201).json({ profile: serializeDoc(saved) });
    } catch (err) {
        return sendError(res, err, 'Could not save driver profile');
    }
});

// Driver: availability toggle (available | busy | offline)
app.patch('/api/driver/availability', requireAuthenticatedUser, async (req, res) => {
    try {
        const availability = cleanStr(req.body?.availability, 20).toLowerCase();
        if (!AVAILABILITY_STATUSES.has(availability)) {
            return res.status(400).json({ error: 'Invalid availability status. Use available, busy, or offline.' });
        }
        const ref = adminDb.collection('drivers').doc(req.user.uid);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Complete driver registration first.' });
        await ref.update({ availability, updatedAt: FieldValue.serverTimestamp() });
        await logActivity({
            type: 'driver',
            action: 'availability',
            summary: `${snap.data().name || 'Driver'} set status to ${availability.toUpperCase()}`,
            actorEmail: req.user.email || req.user.uid,
            entityId: req.user.uid
        });
        return res.json({ availability });
    } catch (err) {
        return sendError(res, err, 'Could not update availability');
    }
});

// Driver: share live GPS location for proximity-based bhara matching
app.post('/api/driver/location', requireAuthenticatedUser, async (req, res) => {
    try {
        const coords = sanitizeCoordPair(req.body?.lat, req.body?.lng);
        if (!coords) {
            return res.status(400).json({ error: 'Valid latitude and longitude are required.' });
        }
        const ref = adminDb.collection('drivers').doc(req.user.uid);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Complete driver registration first.' });
        const headingRaw = Number(req.body?.heading);
        const heading = Number.isFinite(headingRaw) ? Math.round(((headingRaw % 360) + 360) % 360) : null;
        await ref.update({
            lastLat: coords.lat,
            lastLng: coords.lng,
            lastHeading: heading,
            locationUpdatedAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });
        return res.json({ ok: true, lat: coords.lat, lng: coords.lng, heading });
    } catch (err) {
        return sendError(res, err, 'Could not update live location');
    }
});

// Driver: stream live GPS position onto an active assigned trip so customer can track navigation
app.post('/api/driver/trips/:id/location', requireAuthenticatedUser, async (req, res) => {
    try {
        await requireVerifiedDriverAccount(req.user.uid);
        const tripId = cleanStr(req.params.id, 128);
        const coords = sanitizeCoordPair(req.body?.lat, req.body?.lng);
        if (!coords) {
            return res.status(400).json({ error: 'Valid latitude and longitude are required.' });
        }
        const ref = adminDb.collection('trips').doc(tripId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Trip not found.' });
        const trip = snap.data();
        if (trip.assignedDriverId !== req.user.uid) {
            return res.status(403).json({ error: 'Only the assigned driver can share trip location.' });
        }
        if (!['assigned', 'accepted', 'driver_arriving', 'in_progress'].includes(trip.status)) {
            return res.status(400).json({ error: 'Live tracking is only active during an ongoing trip.' });
        }
        const headingRaw = Number(req.body?.heading);
        const heading = Number.isFinite(headingRaw) ? Math.round(((headingRaw % 360) + 360) % 360) : null;
        const speedRaw = Number(req.body?.speed);
        const speed = Number.isFinite(speedRaw) && speedRaw >= 0 ? Math.round(speedRaw * 10) / 10 : null;

        await Promise.all([
            ref.update({
                driverLat: coords.lat,
                driverLng: coords.lng,
                driverHeading: heading,
                driverSpeed: speed,
                driverLocationUpdatedAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp()
            }),
            adminDb.collection('drivers').doc(req.user.uid).update({
                lastLat: coords.lat,
                lastLng: coords.lng,
                lastHeading: heading,
                locationUpdatedAt: FieldValue.serverTimestamp()
            }).catch(() => {})
        ]);
        return res.json({ ok: true, lat: coords.lat, lng: coords.lng, heading, speed });
    } catch (err) {
        return sendError(res, err, 'Could not update trip location');
    }
});

// Driver: strict trip lifecycle transitions (supports driver_arriving + cancellationReason)
app.post('/api/driver/trips/:id/status', requireAuthenticatedUser, async (req, res) => {
    try {
        const driver = await requireVerifiedDriverAccount(req.user.uid);
        const tripId = cleanStr(req.params.id, 128);
        const nextStatus = cleanStr(req.body?.status, 30);
        const cancellationReason = cleanStr(req.body?.cancellationReason, 200);

        const ref = adminDb.collection('trips').doc(tripId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Trip not found.' });
        const trip = snap.data();

        if (trip.assignedDriverId !== req.user.uid) {
            return res.status(403).json({ error: 'Only the assigned driver can update this trip.' });
        }
        if (!isValidDriverTransition(trip.status, nextStatus)) {
            return res.status(400).json({ error: `Cannot change trip from ${trip.status} to ${nextStatus}.` });
        }
        if (nextStatus === 'cancelled' && cancellationReason.length < 3) {
            return res.status(400).json({ error: 'Please provide a brief cancellation/decline reason.' });
        }

        const updates = {
            status: nextStatus,
            updatedAt: FieldValue.serverTimestamp()
        };
        if (nextStatus === 'cancelled') {
            updates.cancellationReason = cancellationReason;
            updates.cancelledBy = 'driver';
            updates.cancelledAt = FieldValue.serverTimestamp();
        }
        if (nextStatus === 'completed') {
            updates.completedAt = FieldValue.serverTimestamp();
        }
        await ref.update(updates);

        // Auto-sync driver availability on active trip / completion
        const driverRef = adminDb.collection('drivers').doc(req.user.uid);
        if (nextStatus === 'in_progress' || nextStatus === 'driver_arriving') {
            await driverRef.update({ availability: 'busy', updatedAt: FieldValue.serverTimestamp() }).catch(() => {});
        } else if (nextStatus === 'completed') {
            await driverRef.update({ availability: 'available', updatedAt: FieldValue.serverTimestamp() }).catch(() => {});
        }

        await syncLinkedBookingStatus(tripId, nextStatus, {
            cancellationReason,
            cancelledBy: 'driver'
        });

        await logActivity({
            type: 'trip',
            action: `driver_${nextStatus}`,
            summary: `${driver.name || 'Driver'} marked trip ${trip.pickup} → ${trip.drop} as ${nextStatus.toUpperCase()}${nextStatus === 'cancelled' ? ` (${cancellationReason})` : ''}`,
            actorEmail: req.user.email || req.user.uid,
            entityId: tripId
        });

        const updated = await ref.get();
        return res.json(serializeDoc(updated));
    } catch (err) {
        return sendError(res, err, 'Could not update trip status');
    }
});

// Driver: private verification documents (DL, RC, Permit, Insurance, Vehicle Photo)
app.get('/api/driver/documents', requireAuthenticatedUser, async (req, res) => {
    try {
        const snap = await adminDb.collection('driver_documents')
            .where('driverId', '==', req.user.uid)
            .get();
        const docs = snap.docs
            .map(serializeDoc)
            .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
        return res.json({ documents: docs });
    } catch (err) {
        return sendError(res, err, 'Could not load documents');
    }
});

app.post('/api/driver/documents', requireAuthenticatedUser, async (req, res) => {
    try {
        const uid = req.user.uid;
        const docType = cleanStr(req.body?.docType, 30).toLowerCase();
        const fileName = cleanStr(req.body?.fileName, 120) || `${docType}.jpg`;
        const mimeType = cleanStr(req.body?.mimeType, 60).toLowerCase();
        const dataUrl = String(req.body?.dataUrl ?? '').trim();

        const check = isValidDocumentUpload({ docType, mimeType, dataUrl });
        if (!check.ok) return res.status(400).json({ error: check.error });

        const driverSnap = await adminDb.collection('drivers').doc(uid).get();
        if (!driverSnap.exists) {
            return res.status(400).json({ error: 'Submit your driver profile before uploading documents.' });
        }

        // Replace existing doc of the same type for this driver
        const existingSnap = await adminDb.collection('driver_documents')
            .where('driverId', '==', uid)
            .where('docType', '==', docType)
            .get();
        const batch = adminDb.batch();
        existingSnap.docs.forEach((d) => batch.delete(d.ref));
        const newRef = adminDb.collection('driver_documents').doc();
        batch.set(newRef, {
            driverId: uid,
            driverName: cleanStr(driverSnap.data().name, 80),
            docType,
            fileName,
            mimeType,
            dataUrl,
            sizeBytes: Math.round((dataUrl.length * 3) / 4),
            status: 'pending',
            reviewNote: '',
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });
        await batch.commit();

        await logActivity({
            type: 'driver',
            action: 'document_uploaded',
            summary: `${driverSnap.data().name || 'Driver'} uploaded ${docType.toUpperCase()} document`,
            actorEmail: req.user.email || uid,
            entityId: uid
        });

        const created = await newRef.get();
        return res.status(201).json({ document: serializeDoc(created) });
    } catch (err) {
        return sendError(res, err, 'Could not upload document');
    }
});

app.delete('/api/driver/documents/:id', requireAuthenticatedUser, async (req, res) => {
    try {
        const docId = cleanStr(req.params.id, 128);
        const ref = adminDb.collection('driver_documents').doc(docId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Document not found.' });
        if (snap.data().driverId !== req.user.uid) {
            return res.status(403).json({ error: 'Cannot delete another driver document.' });
        }
        await ref.delete();
        return res.json({ deleted: true, id: docId });
    } catch (err) {
        return sendError(res, err, 'Could not delete document');
    }
});

app.get('/api/driver/summary', requireAuthenticatedUser, async (req, res) => {
    try {
        const uid = req.user.uid;
        const [allTripsSnap, reviewsSnap] = await Promise.all([
            adminDb.collection('trips').where('assignedDriverId', '==', uid).get(),
            adminDb.collection('reviews').where('driverId', '==', uid).get()
        ]);
        const myTrips = allTripsSnap.docs.map(serializeDoc);
        const completedTrips = myTrips.filter((t) => t.status === 'completed');
        const activeTrips = myTrips.filter((t) => ['assigned', 'accepted', 'driver_arriving', 'in_progress'].includes(t.status)).length;
        const totalEarnings = completedTrips.reduce((sum, t) => sum + (Number(t.fare) || 0), 0);

        const reviews = reviewsSnap.docs
            .map(serializeDoc)
            .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
        const tripsCompleted = completedTrips.length;
        const reviewCount = reviews.length;
        const avgRating = reviewCount > 0
            ? Math.round((reviews.reduce((sum, r) => sum + Number(r.rating || 0), 0) / reviewCount) * 10) / 10
            : 0;
        return res.json({ tripsCompleted, activeTrips, totalEarnings, reviewCount, avgRating, reviews });
    } catch (err) {
        return sendError(res, err, 'Could not load driver summary');
    }
});

app.get('/api/driver/vara', requireAuthenticatedUser, async (req, res) => {
    try {
        const uid = req.user.uid;
        const drvSnap = await adminDb.collection('drivers').doc(uid).get();
        const drvData = drvSnap.exists ? drvSnap.data() : null;
        const isVerified = Boolean(drvData && drvData.verificationStatus === 'verified');
        if (!isVerified) {
            return res.json({ verified: false, availableVara: [], myOfferedVara: [], driverLocation: null });
        }

        const liveCoords = sanitizeCoordPair(drvData.lastLat, drvData.lastLng);
        const driverCoords = liveCoords || findLandmarkCoords(drvData.base || 'Darjeeling');
        const PROXIMITY_RADIUS_KM = 10;

        const withProximity = (item, pickupLat, pickupLng) => {
            const pCoords = sanitizeCoordPair(pickupLat, pickupLng) || findLandmarkCoords(item.pickup);
            const distKm = (driverCoords && pCoords)
                ? haversineKm(driverCoords.lat, driverCoords.lng, pCoords.lat, pCoords.lng)
                : null;
            return {
                ...item,
                pickupLat: pCoords ? pCoords.lat : null,
                pickupLng: pCoords ? pCoords.lng : null,
                distanceFromDriverKm: distKm,
                nearby: distKm !== null ? distKm <= PROXIMITY_RADIUS_KM : false
            };
        };

        const [openTripsSnap, openVaraSnap, openBookingsSnap, myVaraSnap] = await Promise.all([
            adminDb.collection('trips').where('status', '==', 'open').get(),
            adminDb.collection('vara').where('status', '==', 'open').get(),
            adminDb.collection('bookings').where('status', '==', 'open_bhara').get(),
            adminDb.collection('vara').where('offeredByDriverId', '==', uid).get()
        ]);

        const openCustomerBhara = openBookingsSnap.docs
            .map(serializeDoc)
            .filter((b) => !b.tripId)
            .map((b) => withProximity({
                id: b.id,
                source: 'booking',
                bookingRef: b.bookingRef || '',
                customerName: b.customerName || 'Guest',
                category: b.category || 'point_to_point',
                passengers: Number(b.passengers || 2),
                luggage: Number(b.luggage ?? 1),
                pickup: b.pickup || '',
                drop: b.drop || '',
                tripDate: b.rideDate || '',
                tripTime: b.rideTime || '',
                vehicleType: b.vehicleType || 'Any Cab',
                fare: Number(b.estimatedFare || 0),
                originalFare: Number(b.originalFare || b.estimatedFare || 0),
                fareBoostCount: Number(b.fareBoostCount || 0),
                fareBoostTotal: Number(b.fareBoostTotal || 0),
                distanceKm: b.distanceKm ?? null,
                notes: b.notes || '',
                offeredByName: b.bookingRef ? `Customer Ride • ${b.bookingRef}` : 'Customer Ride',
                isMine: false,
                createdAt: b.createdAt || ''
            }, b.pickupLat, b.pickupLng));

        const openDispatch = openTripsSnap.docs
            .map(serializeDoc)
            .filter((t) => !t.assignedDriverId)
            .map((t) => withProximity({
                id: t.id,
                source: 'trip',
                bookingRef: t.bookingRef || '',
                pickup: t.pickup || '',
                drop: t.drop || '',
                tripDate: t.tripDate || '',
                tripTime: t.tripTime || '',
                vehicleType: t.vehicleType || 'Any Cab',
                fare: Number(t.fare || 0),
                originalFare: Number(t.originalFare || t.fare || 0),
                fareBoostCount: Number(t.fareBoostCount || 0),
                fareBoostTotal: Number(t.fareBoostTotal || 0),
                notes: t.notes || '',
                offeredByName: 'Official Dispatch',
                isMine: false,
                createdAt: t.createdAt || ''
            }, t.pickupLat, t.pickupLng));

        const openDriverVara = openVaraSnap.docs
            .map(serializeDoc)
            .map((v) => withProximity({
                id: v.id,
                source: 'vara',
                pickup: v.pickup || '',
                drop: v.drop || '',
                tripDate: v.tripDate || '',
                tripTime: v.tripTime || '',
                vehicleType: v.vehicleType || 'Any Cab',
                fare: Number(v.fare || 0),
                originalFare: Number(v.originalFare || v.fare || 0),
                fareBoostCount: Number(v.fareBoostCount || 0),
                fareBoostTotal: Number(v.fareBoostTotal || 0),
                notes: v.notes || '',
                offeredByName: v.offeredByDriverName || 'Partner Driver',
                isMine: v.offeredByDriverId === uid,
                createdAt: v.createdAt || ''
            }, v.pickupLat, v.pickupLng));

        // Sort closest pickup first, then newest customer bhara first
        const availableVara = [...openCustomerBhara, ...openDispatch, ...openDriverVara]
            .sort((a, b) => {
                const da = a.distanceFromDriverKm ?? 9999;
                const db = b.distanceFromDriverKm ?? 9999;
                if (da !== db) return da - db;
                if (a.source === 'booking' && b.source !== 'booking') return -1;
                if (b.source === 'booking' && a.source !== 'booking') return 1;
                return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
            });

        const myOfferedVara = myVaraSnap.docs
            .map(serializeDoc)
            .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

        return res.json({
            verified: true,
            availableVara,
            myOfferedVara,
            driverLocation: driverCoords ? { ...driverCoords, isLive: Boolean(liveCoords) } : null
        });
    } catch (err) {
        return sendError(res, err, 'Could not load Vara board');
    }
});

app.post('/api/driver/vara', requireAuthenticatedUser, async (req, res) => {
    try {
        const driver = await requireVerifiedDriverAccount(req.user.uid);
        const pickup = cleanStr(req.body?.pickup, 120);
        const drop = cleanStr(req.body?.drop, 120);
        const tripDate = cleanStr(req.body?.tripDate, 10);
        const tripTime = cleanStr(req.body?.tripTime, 5);
        const vehicleType = cleanStr(req.body?.vehicleType || 'Any Cab', 60);
        const fare = Number(req.body?.fare || 0);
        const notes = cleanStr(req.body?.notes, 300);

        if (pickup.length < 2 || drop.length < 2) {
            return res.status(400).json({ error: 'Pickup and drop need at least 2 characters.' });
        }
        if (!/^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.test(tripDate)) {
            return res.status(400).json({ error: 'Enter a valid date (YYYY-MM-DD).' });
        }
        if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(tripTime)) {
            return res.status(400).json({ error: 'Enter a valid time (HH:MM).' });
        }
        if (!Number.isFinite(fare) || fare < 0 || fare > 500000) {
            return res.status(400).json({ error: 'Enter a valid fare amount (0–500000).' });
        }

        const ref = await adminDb.collection('vara').add({
            pickup,
            drop,
            tripDate,
            tripTime,
            vehicleType,
            fare,
            notes,
            status: 'open',
            offeredByDriverId: driver.id,
            offeredByDriverName: cleanStr(driver.name, 80),
            claimedByDriverId: '',
            claimedByDriverName: '',
            tripId: '',
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });

        await logActivity({
            type: 'vara',
            action: 'offered',
            summary: `${driver.name} offered extra vara: ${pickup} → ${drop} (${tripDate} ${tripTime}, ₹${fare})`,
            actorEmail: req.user.email,
            entityId: ref.id
        });

        const saved = await ref.get();
        return res.status(201).json({ vara: serializeDoc(saved) });
    } catch (err) {
        return sendError(res, err, 'Could not post extra vara');
    }
});

app.post('/api/driver/vara/:source/:id/claim', requireAuthenticatedUser, async (req, res) => {
    try {
        const driver = await requireVerifiedDriverAccount(req.user.uid);
        const source = cleanStr(req.params.source, 20);
        const itemId = cleanStr(req.params.id, 128);
        if (source !== 'trip' && source !== 'vara' && source !== 'booking') {
            return res.status(400).json({ error: 'Invalid vara source' });
        }

        const normPhone = normalizeIndianPhone(driver.phone);
        if (!/^[6-9]\d{9}$/.test(normPhone)) {
            return res.status(400).json({ error: 'Update a valid 10-digit phone in your profile first.' });
        }

        const assignment = {
            assignedDriverId: driver.id,
            assignedDriverName: cleanStr(driver.name, 80),
            assignedDriverPlate: cleanStr(driver.plate, 20),
            assignedDriverPhone: normPhone
        };

        if (source === 'booking') {
            const bookingRefDoc = adminDb.collection('bookings').doc(itemId);
            const newTripRef = adminDb.collection('trips').doc();
            const fallbackDate = new Date().toISOString().split('T')[0];

            const claimedBooking = await adminDb.runTransaction(async (tx) => {
                const snap = await tx.get(bookingRefDoc);
                if (!snap.exists) {
                    const e = new Error('Ride request not found');
                    e.statusCode = 404;
                    throw e;
                }
                const b = snap.data();
                if (b.status !== 'open_bhara' || b.tripId) {
                    const e = new Error('This bhara was already claimed by another driver.');
                    e.statusCode = 409;
                    throw e;
                }
                const tripDate = /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.test(b.rideDate || '')
                    ? b.rideDate
                    : fallbackDate;
                const tripTime = /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(b.rideTime || '')
                    ? b.rideTime
                    : '09:00';
                const drvLat = sanitizeCoordPair(driver.lastLat, driver.lastLng);
                const pCoords = sanitizeCoordPair(b.pickupLat, b.pickupLng) || findLandmarkCoords(b.pickup);
                const dCoords = sanitizeCoordPair(b.dropLat, b.dropLng) || findLandmarkCoords(b.drop);
                const metaLine = `${b.passengers ? `${b.passengers} pax` : ''}${b.luggage !== undefined ? `, ${b.luggage} bags` : ''}`;
                const combinedNotes = cleanStr([b.bookingRef ? `Ref: ${b.bookingRef}` : '', metaLine, b.notes || ''].filter(Boolean).join(' | '), 400);

                tx.set(newTripRef, {
                    customerName: cleanStr(b.customerName, 80),
                    customerPhone: cleanStr(b.customerPhone, 15),
                    pickup: cleanStr(b.pickup, 120),
                    drop: cleanStr(b.drop, 120),
                    pickupLat: pCoords ? pCoords.lat : null,
                    pickupLng: pCoords ? pCoords.lng : null,
                    dropLat: dCoords ? dCoords.lat : null,
                    dropLng: dCoords ? dCoords.lng : null,
                    driverLat: drvLat ? drvLat.lat : null,
                    driverLng: drvLat ? drvLat.lng : null,
                    driverHeading: driver.lastHeading ?? null,
                    driverLocationUpdatedAt: drvLat ? FieldValue.serverTimestamp() : null,
                    tripDate,
                    tripTime,
                    vehicleType: cleanStr(b.vehicleType || driver.vehicleType || 'Any Cab', 60),
                    fare: Number(b.estimatedFare || 0),
                    bookingRef: b.bookingRef || '',
                    category: b.category || 'point_to_point',
                    notes: combinedNotes,
                    status: 'accepted',
                    ...assignment,
                    createdBy: 'open_bhara',
                    createdAt: FieldValue.serverTimestamp(),
                    updatedAt: FieldValue.serverTimestamp()
                });
                tx.update(bookingRefDoc, {
                    status: 'accepted',
                    tripId: newTripRef.id,
                    assignedDriverId: driver.id,
                    assignedDriverName: assignment.assignedDriverName,
                    assignedDriverPlate: assignment.assignedDriverPlate,
                    updatedAt: FieldValue.serverTimestamp()
                });
                return b;
            });

            await adminDb.collection('drivers').doc(driver.id).update({
                availability: 'busy',
                updatedAt: FieldValue.serverTimestamp()
            }).catch(() => {});

            await logActivity({
                type: 'vara',
                action: 'claimed_open_bhara',
                summary: `${driver.name} claimed open bhara ${claimedBooking.bookingRef || ''}: ${claimedBooking.pickup} → ${claimedBooking.drop}`,
                actorEmail: req.user.email,
                entityId: newTripRef.id
            });

            return res.json({ claimed: true, tripId: newTripRef.id, bookingRef: claimedBooking.bookingRef || '' });
        }

        if (source === 'trip') {
            const tripRef = adminDb.collection('trips').doc(itemId);
            const claimedTrip = await adminDb.runTransaction(async (tx) => {
                const snap = await tx.get(tripRef);
                if (!snap.exists) {
                    const e = new Error('Trip not found');
                    e.statusCode = 404;
                    throw e;
                }
                const t = snap.data();
                if (t.status !== 'open' || t.assignedDriverId) {
                    const e = new Error('This vara was already claimed by another driver.');
                    e.statusCode = 409;
                    throw e;
                }
                tx.update(tripRef, {
                    ...assignment,
                    status: 'assigned',
                    updatedAt: FieldValue.serverTimestamp()
                });
                return t;
            });

            await logActivity({
                type: 'vara',
                action: 'claimed',
                summary: `${driver.name} claimed dispatch vara: ${claimedTrip.pickup} → ${claimedTrip.drop} (${claimedTrip.tripDate})`,
                actorEmail: req.user.email,
                entityId: itemId
            });

            return res.json({ claimed: true, tripId: itemId });
        }

        // source === 'vara'
        const varaRef = adminDb.collection('vara').doc(itemId);
        const newTripRef = adminDb.collection('trips').doc();
        const claimedVara = await adminDb.runTransaction(async (tx) => {
            const snap = await tx.get(varaRef);
            if (!snap.exists) {
                const e = new Error('Vara offer not found');
                e.statusCode = 404;
                throw e;
            }
            const v = snap.data();
            if (v.status !== 'open') {
                const e = new Error('This vara was already claimed or cancelled.');
                e.statusCode = 409;
                throw e;
            }
            if (v.offeredByDriverId === driver.id) {
                const e = new Error('You cannot claim your own vara offer.');
                e.statusCode = 400;
                throw e;
            }
            tx.set(newTripRef, {
                customerName: cleanStr(`Vara via ${v.offeredByDriverName || 'Partner'}`, 80),
                customerPhone: '',
                pickup: cleanStr(v.pickup, 120),
                drop: cleanStr(v.drop, 120),
                tripDate: cleanStr(v.tripDate, 10),
                tripTime: cleanStr(v.tripTime, 5),
                vehicleType: cleanStr(v.vehicleType || 'Any Cab', 60),
                fare: Number(v.fare || 0),
                notes: cleanStr(v.notes || `Shared vara from ${v.offeredByDriverName || 'driver'}`, 400),
                status: 'assigned',
                ...assignment,
                createdBy: cleanStr(v.offeredByDriverId, 128),
                createdAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp()
            });
            tx.update(varaRef, {
                status: 'claimed',
                claimedByDriverId: driver.id,
                claimedByDriverName: cleanStr(driver.name, 80),
                tripId: newTripRef.id,
                updatedAt: FieldValue.serverTimestamp()
            });
            return v;
        });

        await logActivity({
            type: 'vara',
            action: 'claimed',
            summary: `${driver.name} claimed vara from ${claimedVara.offeredByDriverName}: ${claimedVara.pickup} → ${claimedVara.drop}`,
            actorEmail: req.user.email,
            entityId: newTripRef.id
        });

        return res.json({ claimed: true, tripId: newTripRef.id });
    } catch (err) {
        return sendError(res, err, 'Could not claim vara');
    }
});

app.post('/api/driver/vara/:id/boost-fare', requireAuthenticatedUser, async (req, res) => {
    try {
        const driver = await requireVerifiedDriverAccount(req.user.uid);
        const varaId = cleanStr(req.params.id, 128);
        const ref = adminDb.collection('vara').doc(varaId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Vara offer not found.' });
        const v = snap.data();
        if (v.offeredByDriverId !== driver.id) {
            return res.status(403).json({ error: 'Only the offering driver can boost this vara.' });
        }
        if (v.status !== 'open') {
            return res.status(400).json({ error: 'Only open vara offers can be boosted.' });
        }
        const calc = computeBoostedFare(v.fare, { addAmount: req.body?.addAmount, newFare: req.body?.newFare });
        if (!calc.ok) return res.status(400).json({ error: calc.error });
        const originalFare = Number(v.originalFare || calc.previousFare || 0);
        const nextCount = Number(v.fareBoostCount || 0) + 1;
        const nextTotal = Number(v.fareBoostTotal || 0) + calc.added;
        await ref.update({
            fare: calc.newFare,
            originalFare,
            fareBoostCount: nextCount,
            fareBoostTotal: nextTotal,
            lastFareBoostAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });
        await logActivity({
            type: 'vara',
            action: 'fare_boosted',
            summary: `${driver.name} raised vara payout ${v.pickup} → ${v.drop} from ₹${calc.previousFare} to ₹${calc.newFare}`,
            actorEmail: req.user.email,
            entityId: varaId
        });
        return res.json({ id: varaId, fare: calc.newFare, originalFare, fareBoostCount: nextCount, fareBoostTotal: nextTotal });
    } catch (err) {
        return sendError(res, err, 'Could not boost vara offer');
    }
});

app.delete('/api/driver/vara/:id', requireAuthenticatedUser, async (req, res) => {
    try {
        const driver = await requireVerifiedDriverAccount(req.user.uid);
        const varaId = cleanStr(req.params.id, 128);
        const ref = adminDb.collection('vara').doc(varaId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Vara offer not found' });
        const v = snap.data();
        if (v.offeredByDriverId !== driver.id) {
            return res.status(403).json({ error: 'You can only cancel your own vara offers.' });
        }
        if (v.status !== 'open') {
            return res.status(409).json({ error: 'Only open vara offers can be cancelled.' });
        }
        await ref.delete();
        await logActivity({
            type: 'vara',
            action: 'cancelled',
            summary: `${driver.name} cancelled open vara: ${v.pickup} → ${v.drop}`,
            actorEmail: req.user.email,
            entityId: varaId
        });
        return res.json({ deleted: true, id: varaId });
    } catch (err) {
        return sendError(res, err, 'Could not cancel vara offer');
    }
});

app.post('/api/bookings', bookingRateLimit, async (req, res) => {
    try {
        const customerName = cleanStr(req.body?.customerName, 80);
        const customerPhone = cleanStr(req.body?.customerPhone, 15);
        const pickup = cleanStr(req.body?.pickup, 120);
        const drop = cleanStr(req.body?.drop, 120);
        const rideDate = cleanStr(req.body?.rideDate || 'Not specified', 20);
        const rideTime = cleanStr(req.body?.rideTime || 'Not specified', 20);
        const rawNotes = cleanStr(req.body?.notes, 300);
        const preferredDriverId = cleanStr(req.body?.preferredDriverId, 128);
        const rawCategory = cleanStr(req.body?.category, 30).toLowerCase();
        const category = BOOKING_CATEGORIES.has(rawCategory) ? rawCategory : 'point_to_point';
        const vehicleType = cleanStr(req.body?.vehicleType || '', 60);
        const passengersRaw = Number(req.body?.passengers);
        const passengers = Number.isFinite(passengersRaw) ? Math.min(12, Math.max(1, Math.round(passengersRaw))) : 2;
        const luggageRaw = Number(req.body?.luggage);
        const luggage = Number.isFinite(luggageRaw) ? Math.min(10, Math.max(0, Math.round(luggageRaw))) : 1;
        const distanceRaw = Number(req.body?.distanceKm);
        const distanceKm = Number.isFinite(distanceRaw) && distanceRaw > 0 && distanceRaw <= 1000
            ? Math.round(distanceRaw * 10) / 10
            : null;

        if (customerName.length < 2 || pickup.length < 2 || drop.length < 2) {
            return res.status(400).json({ error: 'Please provide valid name, pickup, and drop locations.' });
        }
        if (customerPhone && !/^[+0-9 -]{6,15}$/.test(customerPhone)) {
            return res.status(400).json({ error: 'Invalid phone number format.' });
        }

        const [settings, pricing, catalog] = await Promise.all([
            getDispatchSettings(),
            getPricingSettings(),
            getCatalogSettings()
        ]);

        const fareEst = calculateFareEstimate({
            pricing,
            catalog,
            category,
            vehicleType,
            distanceKm,
            rideTime,
            drop
        });

        let preferredDriverName = '';
        let whatsappTarget = COMPANY_WHATSAPP;
        let targetType = 'company';
        let notes = rawNotes;

        if (preferredDriverId) {
            const drvSnap = await adminDb.collection('drivers').doc(preferredDriverId).get();
            if (drvSnap.exists && drvSnap.data()?.verificationStatus === 'verified') {
                const drv = drvSnap.data();
                preferredDriverName = cleanStr(drv.name, 80);
                const prefLine = `Preferred Driver: ${preferredDriverName}${drv.vehicleType ? ` (${drv.vehicleType})` : ''}`;
                notes = cleanStr(rawNotes ? `${prefLine} | ${rawNotes}` : prefLine, 300);
                if (settings.bookingWhatsAppMode === 'driver') {
                    const normPhone = normalizeIndianPhone(drv.phone);
                    if (/^[6-9]\d{9}$/.test(normPhone)) {
                        whatsappTarget = `91${normPhone}`;
                        targetType = 'driver';
                    }
                }
            }
        }

        const pCoords = sanitizeCoordPair(req.body?.pickupLat, req.body?.pickupLng) || findLandmarkCoords(pickup);
        const dCoords = sanitizeCoordPair(req.body?.dropLat, req.body?.dropLng) || findLandmarkCoords(drop);

        const bookingRef = generateBookingRef();
        const ref = await adminDb.collection('bookings').add({
            bookingRef,
            customerName,
            customerPhone,
            pickup,
            drop,
            pickupLat: pCoords ? pCoords.lat : null,
            pickupLng: pCoords ? pCoords.lng : null,
            dropLat: dCoords ? dCoords.lat : null,
            dropLng: dCoords ? dCoords.lng : null,
            rideDate,
            rideTime,
            category,
            vehicleType,
            passengers,
            luggage,
            distanceKm,
            estimatedFare: fareEst.estimatedFare,
            fareBreakdown: fareEst.breakdown,
            notes,
            status: 'open_bhara',
            tripId: '',
            assignedDriverId: '',
            assignedDriverName: '',
            assignedDriverPlate: '',
            cancellationReason: '',
            cancelledBy: '',
            source: 'web',
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });

        await logActivity({
            type: 'booking',
            action: 'open_bhara',
            summary: `Open Bhara ${bookingRef} from ${customerName}: ${pickup} → ${drop} (${rideDate} ${rideTime}, ${passengers} pax${fareEst.estimatedFare ? `, fare ₹${fareEst.estimatedFare}` : ''})`,
            actorEmail: 'customer-web',
            entityId: ref.id
        });

        return res.status(201).json({
            id: ref.id,
            bookingRef,
            status: 'open_bhara',
            category,
            vehicleType,
            passengers,
            luggage,
            pickupLat: pCoords ? pCoords.lat : null,
            pickupLng: pCoords ? pCoords.lng : null,
            dropLat: dCoords ? dCoords.lat : null,
            dropLng: dCoords ? dCoords.lng : null,
            estimatedFare: fareEst.estimatedFare,
            fareBreakdown: fareEst.breakdown,
            fallbackWhatsApp: COMPANY_WHATSAPP,
            bookingWhatsAppMode: settings.bookingWhatsAppMode,
            whatsappTarget,
            targetType,
            preferredDriverName
        });
    } catch (err) {
        return sendError(res, err, 'Could not save booking');
    }
});

// Public booking lookup by unique reference (+ phone verification if phone was stored)
app.get('/api/bookings/lookup', bookingRateLimit, async (req, res) => {
    try {
        const refCode = cleanStr(req.query?.ref, 20).toUpperCase();
        const phone = cleanStr(req.query?.phone, 20);
        if (!/^DT-[A-Z0-9]{6}$/.test(refCode)) {
            return res.status(400).json({ error: 'Enter a valid booking reference (e.g. DT-AB12CD).' });
        }
        const snap = await adminDb.collection('bookings').where('bookingRef', '==', refCode).limit(1).get();
        if (snap.empty) return res.status(404).json({ error: 'Booking not found.' });
        const b = serializeDoc(snap.docs[0]);
        if (b.customerPhone && !phonesMatch(b.customerPhone, phone)) {
            return res.status(403).json({ error: 'Please enter the phone number (or last 4 digits) used when booking.' });
        }

        const pCoords = sanitizeCoordPair(b.pickupLat, b.pickupLng) || findLandmarkCoords(b.pickup);
        const dCoords = sanitizeCoordPair(b.dropLat, b.dropLng) || findLandmarkCoords(b.drop);

        let tripInfo = null;
        if (b.tripId) {
            const tripSnap = await adminDb.collection('trips').doc(b.tripId).get();
            if (tripSnap.exists) {
                const t = serializeDoc(tripSnap);
                let driverLocation = sanitizeCoordPair(t.driverLat, t.driverLng);
                let driverLocationUpdatedAt = t.driverLocationUpdatedAt || null;
                let driverHeading = t.driverHeading ?? null;
                let driverPhotoUrl = '';
                let driverModel = '';

                if (t.assignedDriverId) {
                    const drvSnap = await adminDb.collection('drivers').doc(t.assignedDriverId).get();
                    if (drvSnap.exists) {
                        const drv = serializeDoc(drvSnap);
                        driverPhotoUrl = drv.photoUrl || '';
                        driverModel = drv.model || '';
                        if (!driverLocation) {
                            driverLocation = sanitizeCoordPair(drv.lastLat, drv.lastLng);
                            driverHeading = drv.lastHeading ?? null;
                            driverLocationUpdatedAt = drv.locationUpdatedAt || null;
                        }
                    }
                }

                const targetCoords = t.status === 'in_progress' ? dCoords : pCoords;
                const distanceToTargetKm = (driverLocation && targetCoords)
                    ? haversineKm(driverLocation.lat, driverLocation.lng, targetCoords.lat, targetCoords.lng)
                    : null;

                tripInfo = {
                    status: t.status,
                    fare: t.fare,
                    assignedDriverName: t.assignedDriverName || '',
                    assignedDriverPlate: t.assignedDriverPlate || '',
                    vehicleType: t.vehicleType || '',
                    driverModel,
                    driverPhotoUrl,
                    driverLocation: driverLocation
                        ? { ...driverLocation, heading: driverHeading, updatedAt: driverLocationUpdatedAt }
                        : null,
                    distanceToTargetKm
                };
            }
        }
        return res.json({
            booking: {
                bookingRef: b.bookingRef,
                status: b.status,
                customerName: b.customerName,
                pickup: b.pickup,
                drop: b.drop,
                pickupLat: pCoords ? pCoords.lat : null,
                pickupLng: pCoords ? pCoords.lng : null,
                dropLat: dCoords ? dCoords.lat : null,
                dropLng: dCoords ? dCoords.lng : null,
                rideDate: b.rideDate,
                rideTime: b.rideTime,
                category: b.category || 'point_to_point',
                vehicleType: b.vehicleType || '',
                passengers: b.passengers || 2,
                luggage: b.luggage ?? 1,
                estimatedFare: b.estimatedFare ?? null,
                originalFare: b.originalFare ?? b.estimatedFare ?? null,
                fareBoostCount: Number(b.fareBoostCount || 0),
                fareBoostTotal: Number(b.fareBoostTotal || 0),
                fareBreakdown: b.fareBreakdown || '',
                fallbackWhatsApp: COMPANY_WHATSAPP,
                cancellationReason: b.cancellationReason || '',
                cancelledBy: b.cancelledBy || '',
                createdAt: b.createdAt,
                trip: tripInfo
            }
        });
    } catch (err) {
        return sendError(res, err, 'Could not look up booking');
    }
});

// Public customer fare boost (raise offer on an open_bhara/pending booking so drivers accept faster)
app.post('/api/bookings/:ref/boost-fare', bookingRateLimit, async (req, res) => {
    try {
        const refCode = cleanStr(req.params.ref, 20).toUpperCase();
        const phone = cleanStr(req.body?.phone, 20);
        if (!/^DT-[A-Z0-9]{6}$/.test(refCode)) {
            return res.status(400).json({ error: 'Invalid booking reference.' });
        }
        const snap = await adminDb.collection('bookings').where('bookingRef', '==', refCode).limit(1).get();
        if (snap.empty) return res.status(404).json({ error: 'Booking not found.' });
        const docRef = snap.docs[0].ref;
        const b = snap.docs[0].data();
        if (b.customerPhone && !phonesMatch(b.customerPhone, phone)) {
            return res.status(403).json({ error: 'Phone number does not match this booking.' });
        }
        if (!['open_bhara', 'pending', 'confirmed'].includes(b.status) || b.tripId) {
            return res.status(400).json({ error: 'Fare can only be raised while waiting for a driver.' });
        }
        const calc = computeBoostedFare(b.estimatedFare, { addAmount: req.body?.addAmount, newFare: req.body?.newFare });
        if (!calc.ok) return res.status(400).json({ error: calc.error });
        const originalFare = Number(b.originalFare || calc.previousFare || 0);
        const nextCount = Number(b.fareBoostCount || 0) + 1;
        const nextTotal = Number(b.fareBoostTotal || 0) + calc.added;
        await docRef.update({
            estimatedFare: calc.newFare,
            originalFare,
            fareBoostCount: nextCount,
            fareBoostTotal: nextTotal,
            status: 'open_bhara',
            lastFareBoostAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });
        await logActivity({
            type: 'booking',
            action: 'fare_boosted',
            summary: `Customer boosted ${refCode} offer from ₹${calc.previousFare} to ₹${calc.newFare} (+₹${calc.added})`,
            actorEmail: 'customer-web',
            entityId: docRef.id
        });
        return res.json({
            bookingRef: refCode,
            status: 'open_bhara',
            estimatedFare: calc.newFare,
            originalFare,
            fareBoostCount: nextCount,
            fareBoostTotal: nextTotal
        });
    } catch (err) {
        return sendError(res, err, 'Could not raise fare offer');
    }
});

// Public customer cancellation (requires ref + phone verification if phone was stored)
app.post('/api/bookings/:ref/cancel', bookingRateLimit, async (req, res) => {
    try {
        const refCode = cleanStr(req.params.ref, 20).toUpperCase();
        const phone = cleanStr(req.body?.phone, 20);
        const reason = cleanStr(req.body?.reason, 200) || 'Cancelled by customer';
        if (!/^DT-[A-Z0-9]{6}$/.test(refCode)) {
            return res.status(400).json({ error: 'Invalid booking reference.' });
        }
        const snap = await adminDb.collection('bookings').where('bookingRef', '==', refCode).limit(1).get();
        if (snap.empty) return res.status(404).json({ error: 'Booking not found.' });
        const docRef = snap.docs[0].ref;
        const b = snap.docs[0].data();
        if (b.customerPhone && !phonesMatch(b.customerPhone, phone)) {
            return res.status(403).json({ error: 'Phone number does not match this booking.' });
        }
        if (['in_progress', 'completed', 'cancelled', 'rejected'].includes(b.status)) {
            return res.status(400).json({ error: `Cannot cancel a booking that is already ${b.status}.` });
        }
        await docRef.update({
            status: 'cancelled',
            cancellationReason: reason,
            cancelledBy: 'customer',
            cancelledAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });
        if (b.tripId) {
            const tripRef = adminDb.collection('trips').doc(b.tripId);
            const tripSnap = await tripRef.get();
            if (tripSnap.exists && ['open', 'assigned', 'accepted'].includes(tripSnap.data().status)) {
                await tripRef.update({
                    status: 'cancelled',
                    cancellationReason: reason,
                    cancelledBy: 'customer',
                    cancelledAt: FieldValue.serverTimestamp(),
                    updatedAt: FieldValue.serverTimestamp()
                });
            }
        }
        await logActivity({
            type: 'booking',
            action: 'cancelled_by_customer',
            summary: `Customer cancelled booking ${refCode}: ${b.pickup} → ${b.drop} (${reason})`,
            actorEmail: 'customer-web',
            entityId: docRef.id
        });
        return res.json({ bookingRef: refCode, status: 'cancelled', cancellationReason: reason });
    } catch (err) {
        return sendError(res, err, 'Could not cancel booking');
    }
});

// --- Protected Super Admin API ---
app.get('/api/admin/overview', requireSuperAdmin, async (_req, res) => {
    try {
        const [driversSnap, tripsSnap, bookingsSnap, reviewsSnap, activitiesSnap, docsSnap, settings, pricing, catalog] = await Promise.all([
            adminDb.collection('drivers').get(),
            adminDb.collection('trips').get(),
            adminDb.collection('bookings').get(),
            adminDb.collection('reviews').get(),
            adminDb.collection('activities').orderBy('createdAt', 'desc').limit(100).get(),
            adminDb.collection('driver_documents').select('driverId', 'docType', 'status').get(),
            getDispatchSettings(),
            getPricingSettings(),
            getCatalogSettings()
        ]);

        const docsByDriver = new Map();
        let pendingDocsCount = 0;
        docsSnap.docs.forEach((docSnap) => {
            const data = docSnap.data() || {};
            if (data.status === 'pending') pendingDocsCount += 1;
            const dId = data.driverId;
            if (!dId) return;
            const entry = docsByDriver.get(dId) || { total: 0, approved: 0, pending: 0, rejected: 0 };
            entry.total += 1;
            if (data.status === 'approved') entry.approved += 1;
            else if (data.status === 'rejected') entry.rejected += 1;
            else entry.pending += 1;
            docsByDriver.set(dId, entry);
        });

        const trips = tripsSnap.docs
            .map(serializeDoc)
            .sort((a, b) => `${b.tripDate || ''} ${b.tripTime || ''}`.localeCompare(`${a.tripDate || ''} ${a.tripTime || ''}`));

        const reviews = reviewsSnap.docs
            .map(serializeDoc)
            .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

        const statsMap = computeDriverStats(trips, reviews);
        const driverNameMap = new Map();

        const rank = { pending: 0, rejected: 1, verified: 2 };
        const drivers = driversSnap.docs
            .map(serializeDoc)
            .map((d) => {
                driverNameMap.set(d.id, d.name || d.id);
                const s = statsMap.get(d.id) || { tripsCompleted: 0, reviewCount: 0, avgRating: 0 };
                return {
                    ...d,
                    availability: AVAILABILITY_STATUSES.has(d.availability) ? d.availability : 'available',
                    bio: d.bio || '',
                    languages: d.languages || '',
                    docsSummary: docsByDriver.get(d.id) || { total: 0, approved: 0, pending: 0, rejected: 0 },
                    tripsCompleted: s.tripsCompleted,
                    reviewCount: s.reviewCount,
                    avgRating: s.avgRating
                };
            })
            .sort((a, b) => (rank[a.verificationStatus] ?? 9) - (rank[b.verificationStatus] ?? 9)
                || String(a.name || '').localeCompare(String(b.name || '')));

        const reviewsWithNames = reviews.map((r) => ({
            ...r,
            driverName: driverNameMap.get(r.driverId) || 'Driver'
        }));

        const bRank = { open_bhara: 0, pending: 1, confirmed: 2, accepted: 3, assigned: 4, driver_arriving: 5, in_progress: 6, converted: 7, completed: 8, cancelled: 9, rejected: 10 };
        const bookings = bookingsSnap.docs
            .map(serializeDoc)
            .sort((a, b) => (bRank[a.status] ?? 11) - (bRank[b.status] ?? 11)
                || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

        const activities = activitiesSnap.docs.map(serializeDoc);
        const totalRevenue = trips
            .filter((t) => t.status === 'completed')
            .reduce((sum, t) => sum + (Number(t.fare) || 0), 0);

        const stats = {
            totalDrivers: drivers.length,
            verifiedDrivers: drivers.filter((d) => d.verificationStatus === 'verified').length,
            availableDrivers: drivers.filter((d) => d.verificationStatus === 'verified' && d.availability === 'available').length,
            pendingDrivers: drivers.filter((d) => d.verificationStatus === 'pending').length,
            rejectedDrivers: drivers.filter((d) => d.verificationStatus === 'rejected').length,
            pendingDocuments: pendingDocsCount,
            totalTrips: trips.length,
            completedTrips: trips.filter((t) => t.status === 'completed').length,
            cancelledTrips: trips.filter((t) => t.status === 'cancelled').length,
            activeTrips: trips.filter((t) => ['open', 'assigned', 'accepted', 'driver_arriving', 'in_progress'].includes(t.status)).length,
            pendingBookings: bookings.filter((b) => b.status === 'pending' || b.status === 'open_bhara').length,
            totalBookings: bookings.length,
            totalReviews: reviews.length,
            totalRevenue
        };

        return res.json({ stats, settings, pricing, catalog, drivers, trips, bookings, reviews: reviewsWithNames, activities });
    } catch (err) {
        return sendError(res, err, 'Failed to load admin overview');
    }
});

// Admin: Pricing rules CRUD
app.patch('/api/admin/pricing', requireSuperAdmin, async (req, res) => {
    try {
        const nextPricing = sanitizePricing(req.body);
        await adminDb.collection('settings').doc('pricing').set({
            ...nextPricing,
            updatedBy: req.adminUser.email,
            updatedAt: FieldValue.serverTimestamp()
        });
        await logActivity({
            type: 'settings',
            action: 'pricing_updated',
            summary: `Updated fare rules: Base ₹${nextPricing.baseFare}, ₹${nextPricing.perKmRate}/km, Min ₹${nextPricing.minimumFare}, Hill +${nextPricing.hillSurchargePercent}%, Night +${nextPricing.nightSurchargePercent}%`,
            actorEmail: req.adminUser.email,
            entityId: 'pricing'
        });
        return res.json(nextPricing);
    } catch (err) {
        return sendError(res, err, 'Failed to update pricing rules');
    }
});

// Admin: Sightseeing, Transfer & Hyperlocal catalog CRUD
app.put('/api/admin/catalog', requireSuperAdmin, async (req, res) => {
    try {
        const nextCatalog = sanitizeCatalog(req.body);
        await adminDb.collection('settings').doc('catalog').set({
            ...nextCatalog,
            updatedBy: req.adminUser.email,
            updatedAt: FieldValue.serverTimestamp()
        });
        await logActivity({
            type: 'settings',
            action: 'catalog_updated',
            summary: `Updated routes catalog (${nextCatalog.sightseeing.length} tours, ${nextCatalog.transfers.length} transfers, ${nextCatalog.hyperlocal.length} local rides)`,
            actorEmail: req.adminUser.email,
            entityId: 'catalog'
        });
        return res.json(nextCatalog);
    } catch (err) {
        return sendError(res, err, 'Failed to update routes catalog');
    }
});

// Admin: Review driver verification documents
app.get('/api/admin/drivers/:id/documents', requireSuperAdmin, async (req, res) => {
    try {
        const driverId = cleanStr(req.params.id, 128);
        const snap = await adminDb.collection('driver_documents')
            .where('driverId', '==', driverId)
            .get();
        const documents = snap.docs
            .map(serializeDoc)
            .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
        return res.json({ documents });
    } catch (err) {
        return sendError(res, err, 'Failed to load driver documents');
    }
});

app.patch('/api/admin/documents/:id', requireSuperAdmin, async (req, res) => {
    try {
        const docId = cleanStr(req.params.id, 128);
        const status = cleanStr(req.body?.status, 20).toLowerCase();
        const reviewNote = cleanStr(req.body?.reviewNote, 200);
        if (!DOC_STATUSES.has(status)) {
            return res.status(400).json({ error: 'Invalid document status. Use pending, approved, or rejected.' });
        }
        const ref = adminDb.collection('driver_documents').doc(docId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Document not found.' });
        const docData = snap.data();
        await ref.update({
            status,
            reviewNote,
            reviewedBy: req.adminUser.email,
            updatedAt: FieldValue.serverTimestamp()
        });
        await logActivity({
            type: 'driver',
            action: `document_${status}`,
            summary: `${status.toUpperCase()} ${String(docData.docType || '').toUpperCase()} document for ${docData.driverName || docData.driverId}${reviewNote ? ` (${reviewNote})` : ''}`,
            actorEmail: req.adminUser.email,
            entityId: docData.driverId
        });
        const updated = await ref.get();
        return res.json({ document: serializeDoc(updated) });
    } catch (err) {
        return sendError(res, err, 'Failed to update document status');
    }
});

// Admin: Operational Reports & Database Backup Export (CSV / JSON)
app.get('/api/admin/reports/export', requireSuperAdmin, async (req, res) => {
    try {
        const entity = cleanStr(req.query?.entity || 'bookings', 20).toLowerCase();
        const format = cleanStr(req.query?.format || 'csv', 10).toLowerCase();
        const stamp = new Date().toISOString().split('T')[0];

        if (entity === 'all' || format === 'json') {
            const [driversSnap, tripsSnap, bookingsSnap, reviewsSnap, activitiesSnap, settings, pricing, catalog] = await Promise.all([
                adminDb.collection('drivers').get(),
                adminDb.collection('trips').get(),
                adminDb.collection('bookings').get(),
                adminDb.collection('reviews').get(),
                adminDb.collection('activities').orderBy('createdAt', 'desc').limit(500).get(),
                getDispatchSettings(),
                getPricingSettings(),
                getCatalogSettings()
            ]);
            const snapshot = {
                exportedAt: new Date().toISOString(),
                exportedBy: req.adminUser.email,
                settings,
                pricing,
                catalog,
                drivers: driversSnap.docs.map(serializeDoc),
                trips: tripsSnap.docs.map(serializeDoc),
                bookings: bookingsSnap.docs.map(serializeDoc),
                reviews: reviewsSnap.docs.map(serializeDoc),
                activities: activitiesSnap.docs.map(serializeDoc)
            };
            const payload = entity === 'all' ? snapshot : { exportedAt: snapshot.exportedAt, [entity]: snapshot[entity] || [] };
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="darjeeling-taxi-${entity}-${stamp}.json"`);
            return res.send(JSON.stringify(payload, null, 2));
        }

        let headers = [];
        let rows = [];
        if (entity === 'bookings') {
            const snap = await adminDb.collection('bookings').get();
            headers = ['bookingRef', 'status', 'customerName', 'customerPhone', 'category', 'vehicleType', 'passengers', 'luggage', 'pickup', 'drop', 'rideDate', 'rideTime', 'estimatedFare', 'assignedDriverName', 'cancellationReason', 'createdAt'];
            rows = snap.docs.map(serializeDoc);
        } else if (entity === 'trips') {
            const snap = await adminDb.collection('trips').get();
            headers = ['id', 'status', 'customerName', 'customerPhone', 'pickup', 'drop', 'tripDate', 'tripTime', 'vehicleType', 'fare', 'assignedDriverName', 'assignedDriverPlate', 'cancellationReason', 'createdAt'];
            rows = snap.docs.map(serializeDoc);
        } else if (entity === 'drivers') {
            const snap = await adminDb.collection('drivers').get();
            headers = ['id', 'name', 'username', 'email', 'phone', 'verificationStatus', 'availability', 'vehicleType', 'plate', 'model', 'base', 'exp', 'license', 'rcExpiry', 'insuranceExpiry', 'permitExpiry'];
            rows = snap.docs.map(serializeDoc);
        } else if (entity === 'earnings') {
            const snap = await adminDb.collection('trips').where('status', '==', 'completed').get();
            const map = new Map();
            snap.docs.map(serializeDoc).forEach((t) => {
                const key = t.assignedDriverId || 'unassigned';
                const row = map.get(key) || { driverId: key, driverName: t.assignedDriverName || 'Unassigned', plate: t.assignedDriverPlate || '', completedTrips: 0, totalEarnings: 0 };
                row.completedTrips += 1;
                row.totalEarnings += Number(t.fare) || 0;
                map.set(key, row);
            });
            headers = ['driverId', 'driverName', 'plate', 'completedTrips', 'totalEarnings'];
            rows = Array.from(map.values());
        } else if (entity === 'reviews') {
            const snap = await adminDb.collection('reviews').get();
            headers = ['id', 'driverId', 'reviewerName', 'rating', 'tripType', 'comment', 'createdAt'];
            rows = snap.docs.map(serializeDoc);
        } else {
            return res.status(400).json({ error: 'Unknown export entity.' });
        }

        const csv = toCsv(headers, rows);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="darjeeling-taxi-${entity}-${stamp}.csv"`);
        return res.send(csv);
    } catch (err) {
        return sendError(res, err, 'Failed to export report');
    }
});

// Settings: update WhatsApp booking routing and/or Home hero media
app.patch('/api/admin/settings', requireSuperAdmin, async (req, res) => {
    try {
        const hasWhatsAppMode = req.body && Object.prototype.hasOwnProperty.call(req.body, 'bookingWhatsAppMode');
        const hasHeroMedia = req.body && Object.prototype.hasOwnProperty.call(req.body, 'heroMedia');
        if (!hasWhatsAppMode && !hasHeroMedia) {
            return res.status(400).json({ error: 'Provide bookingWhatsAppMode or heroMedia to update.' });
        }

        const updates = {
            updatedBy: req.adminUser.email,
            updatedAt: FieldValue.serverTimestamp()
        };
        const activities = [];

        if (hasWhatsAppMode) {
            const bookingWhatsAppMode = cleanStr(req.body?.bookingWhatsAppMode, 20);
            if (!WHATSAPP_MODES.has(bookingWhatsAppMode)) {
                return res.status(400).json({ error: 'Invalid booking WhatsApp mode. Use "company" or "driver".' });
            }
            updates.bookingWhatsAppMode = bookingWhatsAppMode;
            activities.push({
                action: 'whatsapp_routing',
                summary: bookingWhatsAppMode === 'driver'
                    ? 'Switched booking WhatsApp routing to DIRECT TO DRIVER'
                    : 'Switched booking WhatsApp routing to COMPANY WHATSAPP (+91 89188 43345)'
            });
        }

        if (hasHeroMedia) {
            const rawHero = req.body?.heroMedia || {};
            const type = cleanStr(rawHero.type, 20).toLowerCase();
            if (!HERO_MEDIA_TYPES.has(type)) {
                return res.status(400).json({ error: 'Invalid hero media type. Use "default", "image", or "youtube".' });
            }
            if (type === 'image') {
                const url = cleanStr(rawHero.url, 1000);
                if (!/^https?:\/\//i.test(url)) {
                    return res.status(400).json({ error: 'Please enter a valid http/https image URL.' });
                }
                updates.heroMedia = { type: 'image', url, youtubeId: '' };
                activities.push({
                    action: 'hero_media',
                    summary: `Updated header banner to custom image (${url.slice(0, 60)})`
                });
            } else if (type === 'youtube') {
                const rawUrl = cleanStr(rawHero.url, 1000);
                const youtubeId = extractYouTubeId(rawUrl || rawHero.youtubeId);
                if (!youtubeId) {
                    return res.status(400).json({ error: 'Please enter a valid YouTube link or 11-character video ID.' });
                }
                updates.heroMedia = {
                    type: 'youtube',
                    url: rawUrl || `https://youtu.be/${youtubeId}`,
                    youtubeId
                };
                activities.push({
                    action: 'hero_media',
                    summary: `Updated header banner to YouTube video (${youtubeId})`
                });
            } else {
                updates.heroMedia = { ...DEFAULT_HERO_MEDIA };
                activities.push({
                    action: 'hero_media',
                    summary: 'Reset header banner to default 3-slide carousel'
                });
            }
        }

        await adminDb.collection('settings').doc('dispatch').set(updates, { merge: true });

        for (const act of activities) {
            await logActivity({
                type: 'settings',
                action: act.action,
                summary: act.summary,
                actorEmail: req.adminUser.email,
                entityId: 'dispatch'
            });
        }

        const latest = await getDispatchSettings();
        return res.json(latest);
    } catch (err) {
        return sendError(res, err, 'Failed to update dispatch settings');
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
        if (req.body.bio !== undefined) updates.bio = cleanStr(req.body.bio, 300);
        if (req.body.languages !== undefined) updates.languages = cleanStr(req.body.languages, 120);
        if (req.body.username !== undefined) {
            const rawU = String(req.body.username ?? '').trim();
            if (rawU === '') {
                updates.username = '';
            } else {
                const u = normalizeUsername(rawU);
                if (!/^[a-z0-9_]{3,30}$/.test(u)) {
                    return res.status(400).json({ error: 'Username must be 3–30 chars (lowercase letters, numbers, _)' });
                }
                const conflict = await adminDb.collection('drivers').where('username', '==', u).limit(2).get();
                if (conflict.docs.some((docItem) => docItem.id !== driverId)) {
                    return res.status(409).json({ error: `Username @${u} is already taken` });
                }
                updates.username = u;
            }
        }
        if (req.body.photoUrl !== undefined) {
            const photoUrl = String(req.body.photoUrl ?? '').trim();
            if (!isValidPhotoUrl(photoUrl)) {
                return res.status(400).json({ error: 'Invalid profile photo format or size' });
            }
            updates.photoUrl = photoUrl;
        }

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
            const status = cleanStr(req.body.status, 30);
            if (!TRIP_STATUSES.has(status)) return res.status(400).json({ error: 'Invalid trip status' });
            updates.status = status;
            if (status === 'cancelled') {
                updates.cancellationReason = cleanStr(req.body?.cancellationReason, 200) || 'Cancelled by admin';
                updates.cancelledBy = 'admin';
                updates.cancelledAt = FieldValue.serverTimestamp();
            }
            if (status === 'completed') {
                updates.completedAt = FieldValue.serverTimestamp();
            }
        }

        await ref.update(updates);
        if (updates.status || assignmentChanged) {
            await syncLinkedBookingStatus(tripId, updates.status || current.status, {
                cancellationReason: updates.cancellationReason || '',
                cancelledBy: 'admin',
                assignedDriverName: updates.assignedDriverName !== undefined ? updates.assignedDriverName : current.assignedDriverName
            });
        }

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

app.post('/api/admin/trips/:id/boost-fare', requireSuperAdmin, async (req, res) => {
    try {
        const tripId = cleanStr(req.params.id, 128);
        const ref = adminDb.collection('trips').doc(tripId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Trip not found' });
        const t = snap.data();
        if (!['open', 'assigned'].includes(t.status)) {
            return res.status(400).json({ error: 'Fare can only be boosted on open or unassigned trips.' });
        }
        const calc = computeBoostedFare(t.fare, { addAmount: req.body?.addAmount, newFare: req.body?.newFare });
        if (!calc.ok) return res.status(400).json({ error: calc.error });
        const originalFare = Number(t.originalFare || calc.previousFare || 0);
        const nextCount = Number(t.fareBoostCount || 0) + 1;
        const nextTotal = Number(t.fareBoostTotal || 0) + calc.added;
        await ref.update({
            fare: calc.newFare,
            originalFare,
            fareBoostCount: nextCount,
            fareBoostTotal: nextTotal,
            lastFareBoostAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });
        // Keep linked booking estimatedFare synced
        const bkgSnap = await adminDb.collection('bookings').where('tripId', '==', tripId).limit(3).get();
        if (!bkgSnap.empty) {
            const batch = adminDb.batch();
            bkgSnap.docs.forEach((d) => batch.update(d.ref, { estimatedFare: calc.newFare, updatedAt: FieldValue.serverTimestamp() }));
            await batch.commit();
        }
        await logActivity({
            type: 'trip',
            action: 'fare_boosted',
            summary: `Boosted open trip ${t.pickup} → ${t.drop} offer from ₹${calc.previousFare} to ₹${calc.newFare} (+₹${calc.added})`,
            actorEmail: req.adminUser.email,
            entityId: tripId
        });
        const updated = await ref.get();
        return res.json(serializeDoc(updated));
    } catch (err) {
        return sendError(res, err, 'Failed to boost trip fare');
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

// Bookings: confirm, accept, edit, cancel, reject, convert to trip, delete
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
            const status = cleanStr(req.body.status, 30);
            if (!BOOKING_STATUSES.has(status)) return res.status(400).json({ error: 'Invalid booking status' });
            updates.status = status;
            if (status === 'cancelled' || status === 'rejected') {
                updates.cancellationReason = cleanStr(req.body?.cancellationReason, 200) || `Marked ${status} by admin`;
                updates.cancelledBy = 'admin';
                updates.cancelledAt = FieldValue.serverTimestamp();
            }
        }

        await ref.update(updates);

        await logActivity({
            type: 'booking',
            action: updates.status || 'edited',
            summary: `Booking ${current.bookingRef || ''} ${updates.customerName || current.customerName}: ${updates.pickup || current.pickup} → ${updates.drop || current.drop} marked ${(updates.status || current.status).toUpperCase()}`,
            actorEmail: req.adminUser.email,
            entityId: bookingId
        });

        const updated = await ref.get();
        return res.json(serializeDoc(updated));
    } catch (err) {
        return sendError(res, err, 'Failed to update booking');
    }
});

app.post('/api/admin/bookings/:id/boost-fare', requireSuperAdmin, async (req, res) => {
    try {
        const bookingId = cleanStr(req.params.id, 128);
        const ref = adminDb.collection('bookings').doc(bookingId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Booking not found' });
        const b = snap.data();
        if (!['open_bhara', 'pending', 'confirmed'].includes(b.status) || b.tripId) {
            return res.status(400).json({ error: 'Fare can only be boosted on unclaimed open bookings.' });
        }
        const calc = computeBoostedFare(b.estimatedFare, { addAmount: req.body?.addAmount, newFare: req.body?.newFare });
        if (!calc.ok) return res.status(400).json({ error: calc.error });
        const originalFare = Number(b.originalFare || calc.previousFare || 0);
        const nextCount = Number(b.fareBoostCount || 0) + 1;
        const nextTotal = Number(b.fareBoostTotal || 0) + calc.added;
        await ref.update({
            estimatedFare: calc.newFare,
            originalFare,
            fareBoostCount: nextCount,
            fareBoostTotal: nextTotal,
            status: 'open_bhara',
            lastFareBoostAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });
        await logActivity({
            type: 'booking',
            action: 'fare_boosted',
            summary: `Admin boosted open bhara ${b.bookingRef || ''} offer from ₹${calc.previousFare} to ₹${calc.newFare} (+₹${calc.added})`,
            actorEmail: req.adminUser.email,
            entityId: bookingId
        });
        const updated = await ref.get();
        return res.json(serializeDoc(updated));
    } catch (err) {
        return sendError(res, err, 'Failed to boost booking fare');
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
        const rawFare = req.body?.fare;
        const fare = rawFare !== undefined && rawFare !== '' ? Number(rawFare) : (Number(b.estimatedFare) || 0);
        const vehicleType = cleanStr(req.body?.vehicleType || b.vehicleType || 'Any Cab', 60);
        const assignment = await resolveDriverSnapshot(cleanStr(req.body?.assignedDriverId, 128));

        if (!Number.isFinite(fare) || fare < 0 || fare > 500000) {
            return res.status(400).json({ error: 'Invalid fare amount' });
        }

        const nextStatus = assignment.assignedDriverId ? 'assigned' : 'open';
        const refLine = b.bookingRef ? `Ref: ${b.bookingRef}` : '';
        const metaLine = `${b.passengers ? `${b.passengers} pax` : ''}${b.luggage !== undefined ? `, ${b.luggage} bags` : ''}`;
        const combinedNotes = cleanStr([refLine, metaLine, b.notes || ''].filter(Boolean).join(' | '), 400);

        const tripRef = await adminDb.collection('trips').add({
            customerName: cleanStr(b.customerName, 80),
            customerPhone: cleanStr(b.customerPhone, 15),
            pickup: cleanStr(b.pickup, 120),
            drop: cleanStr(b.drop, 120),
            tripDate,
            tripTime,
            vehicleType,
            fare,
            bookingRef: b.bookingRef || '',
            category: b.category || 'point_to_point',
            notes: combinedNotes,
            status: nextStatus,
            ...assignment,
            createdBy: req.adminUser.uid,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });

        await ref.update({
            status: assignment.assignedDriverId ? 'assigned' : 'confirmed',
            assignedDriverName: assignment.assignedDriverName || '',
            tripId: tripRef.id,
            updatedAt: FieldValue.serverTimestamp()
        });

        await logActivity({
            type: 'booking',
            action: 'converted',
            summary: `Converted booking ${b.bookingRef || ''} from ${b.customerName} (${b.pickup} → ${b.drop}) into Trip${assignment.assignedDriverName ? ` → ${assignment.assignedDriverName}` : ''}`,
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

// Reviews: Owner moderation
app.delete('/api/admin/reviews/:id', requireSuperAdmin, async (req, res) => {
    try {
        const reviewId = cleanStr(req.params.id, 128);
        const ref = adminDb.collection('reviews').doc(reviewId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Review not found' });

        const r = snap.data();
        await ref.delete();

        await logActivity({
            type: 'review',
            action: 'deleted',
            summary: `Removed ${r.rating || ''}★ review by ${r.reviewerName || 'Guest'}`,
            actorEmail: req.adminUser.email,
            entityId: reviewId
        });

        return res.json({ deleted: true, id: reviewId });
    } catch (err) {
        return sendError(res, err, 'Failed to delete review');
    }
});

// --- Static files allowlist ---
const PUBLIC_FILES = new Map([
    ['/', 'index.html'],
    ['/index.html', 'index.html'],
    ['/admin', 'index.html'],
    ['/driver', 'driver.html'],
    ['/driver.html', 'driver.html'],
    ['/drivers', 'drivers.html'],
    ['/drivers.html', 'drivers.html'],
    ['/portal.js', 'portal.js'],
    ['/map.js', 'map.js'],
    ['/manifest.json', 'manifest.json'],
    ['/driver-manifest.json', 'driver-manifest.json'],
    ['/sw.js', 'sw.js'],
    ['/firebase-applet-config.json', 'firebase-applet-config.json']
]);

app.get(Array.from(PUBLIC_FILES.keys()), (req, res) => {
    const file = PUBLIC_FILES.get(req.path);
    if (file === 'sw.js' || file === 'index.html' || file === 'driver.html' || file === 'drivers.html' || file === 'portal.js' || file === 'map.js') {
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
