import crypto from 'node:crypto';

export const BOOKING_STATUSES = new Set([
    'open_bhara',
    'pending',
    'confirmed',
    'accepted', // legacy alias kept for existing records
    'assigned',
    'converted',
    'driver_arriving',
    'in_progress',
    'completed',
    'cancelled',
    'rejected'
]);

export const TRIP_STATUSES = new Set([
    'open',
    'assigned',
    'accepted',
    'driver_arriving',
    'in_progress',
    'completed',
    'cancelled'
]);

export const BOOKING_CATEGORIES = new Set(['local', 'point_to_point', 'sightseeing']);
export const AVAILABILITY_STATUSES = new Set(['available', 'busy', 'offline']);
export const DOC_TYPES = new Set(['dl', 'rc', 'permit', 'insurance', 'vehicle_photo']);
export const DOC_STATUSES = new Set(['pending', 'approved', 'rejected']);

export const DRIVER_TRIP_TRANSITIONS = {
    assigned: new Set(['accepted', 'cancelled']),
    accepted: new Set(['driver_arriving', 'in_progress', 'cancelled']),
    driver_arriving: new Set(['in_progress', 'cancelled']),
    in_progress: new Set(['completed'])
};

export const DEFAULT_PRICING = {
    baseFare: 250,
    perKmRate: 28,
    minimumFare: 300,
    hillSurchargePercent: 15,
    nightSurchargePercent: 20,
    nightStartHour: 21,
    nightEndHour: 5,
    currency: 'INR',
    vehicleMultipliers: {
        'Hatchback (WagonR / Alto / Celerio)': 1.0,
        'Sedan (Dzire / Etios / Amaze)': 1.15,
        'SUV (Innova / Xylo / Bolero)': 1.45,
        'Luxury SUV (Innova Crysta / Hycross)': 1.85,
        'Sumo / Bolero Gold (Hill Special)': 1.35,
        'Bike / Scooter': 0.55
    }
};

export const DEFAULT_CATALOG = {
    sightseeing: [
        { id: 'tigermix', name: 'TigerMix Tour', sub: 'Tiger Hill + Mix Points', img: 'https://lh3.googleusercontent.com/d/1i05D7yI2IBvoYUOKreBipAEFMxjMyBPx', price: 2800, category: 'sightseeing' },
        { id: 'local10', name: 'Local 10 Point', sub: 'Full City Tour', img: 'https://lh3.googleusercontent.com/d/1uWpPlXlmsm8Kfu2oT2yQNn8XKOSsv7aT', price: 2600, category: 'sightseeing' },
        { id: 'point7', name: '7 Point Tour', sub: 'Popular Choice', img: 'https://lh3.googleusercontent.com/d/1P9aTAU0hOUa3ruKhRB2ml28MMct6qk1g', price: 2200, category: 'sightseeing' },
        { id: 'point3', name: '3 Point Tour', sub: 'Morning Ghoom', img: 'https://lh3.googleusercontent.com/d/17kazOKVHVy8iuglnrIpz3CgxN8gYNX84', price: 1500, category: 'sightseeing' },
        { id: 'lamahatta', name: 'Lamahatta Route', sub: 'Pine Forest Path', img: 'https://lh3.googleusercontent.com/d/1h1dMtKedFua1uPCjyvYk7qTbVsLYpF0f', price: 2800, category: 'sightseeing' },
        { id: 'tukvar', name: 'Tukvar Route', sub: 'Tea Garden Valley', img: 'https://lh3.googleusercontent.com/d/1WmqBH3y77GGgmdrkrNrEyoQnYTYk2YJv', price: 1800, category: 'sightseeing' },
        { id: 'mungpoo', name: 'Mungpoo Route', sub: 'Rabindra Bhavan', img: 'https://lh3.googleusercontent.com/d/1ygrTbXStNbKbIJEGsPQhKJ7Wx3M19Qnr', price: 3200, category: 'sightseeing' },
        { id: 'kurseong', name: 'Kurseong Route', sub: 'White Orchid Town', img: 'https://lh3.googleusercontent.com/d/1hu_TzrGhqm6JXgWxqdPHHzvkvgbaJZBM', price: 2800, category: 'sightseeing' },
        { id: 'kalimpong', name: 'Kalimpong Tour', sub: 'Day Sightseeing', img: 'https://lh3.googleusercontent.com/d/1RlT7KYKiba5n78MhmycJNGQq4jRhZYKa', price: 3800, category: 'sightseeing' },
        { id: 'mirik', name: 'Mirik Route', sub: 'Lake & Pashupati', img: 'https://lh3.googleusercontent.com/d/1n4weJlE0ti8JSnFl3dhHOrud-yrQZ5k6', price: 3200, category: 'sightseeing' }
    ],
    transfers: [
        { id: 'njp', name: 'NJP', icon: 'train', price: 3000, category: 'point_to_point' },
        { id: 'airport', name: 'AIRPORT', icon: 'plane', price: 3000, category: 'point_to_point' },
        { id: 'siliguri', name: 'SILIGURI JN', icon: 'map-pin', price: 2800, category: 'point_to_point' },
        { id: 'kalimpong-tx', name: 'KALIMPONG', icon: 'mountain', price: 3000, category: 'point_to_point' },
        { id: 'kurseong-tx', name: 'KURSEONG', icon: 'navigation-2', price: 2000, category: 'point_to_point' },
        { id: 'mungpoo-tx', name: 'MUNGPOO', icon: 'leaf', price: 2800, category: 'point_to_point' },
        { id: 'gangtok', name: 'GANGTOK', icon: 'cloud', price: 4500, category: 'point_to_point' },
        { id: 'jorethang', name: 'JORETHANG', icon: 'milestone', price: 2200, category: 'point_to_point' },
        { id: 'sittong', name: 'SITTONG', icon: 'home', price: 3000, category: 'point_to_point' },
        { id: 'manebhanjyang', name: 'MANEBHANJYANG', icon: 'truck', price: 1800, category: 'point_to_point' }
    ],
    hyperlocal: [
        { id: 'mall-road', name: 'Mall Road & Chowrasta', sub: 'Town center, shops & promenade', dest: 'Mall Road / Chowrasta', cat: 'daily', icon: 'map-pin', bg: 'bg-green-50', text: 'text-green-600', price: 250 },
        { id: 'chowk-bazar', name: 'Chowk Bazar Market', sub: 'Groceries, shopping & local errands', dest: 'Chowk Bazar Market', cat: 'daily', icon: 'shopping-cart', bg: 'bg-emerald-50', text: 'text-emerald-600', price: 200 },
        { id: 'dhr-station', name: 'Darjeeling Railway Station', sub: 'Toy Train (DHR) pickup & drop', dest: 'Darjeeling Railway Station (DHR)', cat: 'daily', icon: 'train-front', bg: 'bg-blue-50', text: 'text-blue-600', price: 250 },
        { id: 'ghoom-run', name: 'Batasia & Ghoom Run', sub: 'Quick point-to-point ride to Ghoom', dest: 'Ghoom / Batasia Loop', cat: 'daily', icon: 'compass', bg: 'bg-indigo-50', text: 'text-indigo-600', price: 400 },
        { id: 'hotel-drop', name: 'Hotel Pickup / Drop', sub: 'Door-to-door across Darjeeling hotels', dest: 'Hotel (Darjeeling Town)', cat: 'stay', icon: 'bed-double', bg: 'bg-amber-50', text: 'text-amber-600', price: 250 },
        { id: 'cafe-drop', name: 'Cafe & Restaurant Drop', sub: "Dinner rides, Glenary's, Keventer's & cafes", dest: 'Cafe / Restaurant (Darjeeling)', cat: 'stay', icon: 'utensils', bg: 'bg-pink-50', text: 'text-pink-600', price: 250 },
        { id: 'zoo-ropeway', name: 'Padmaja Zoo & Ropeway', sub: 'Quick town ride to Zoo / Ropeway gate', dest: 'Padmaja Zoo / Ropeway', cat: 'stay', icon: 'ticket', bg: 'bg-orange-50', text: 'text-orange-600', price: 300 },
        { id: 'school-drop', name: 'School & College Drop', sub: "St. Paul's, Mt. Hermon, Loreto & colleges", dest: 'School / College (Darjeeling)', cat: 'school', icon: 'graduation-cap', bg: 'bg-violet-50', text: 'text-violet-600', price: 250 },
        { id: 'office-bank', name: 'Office & Bank Visit', sub: 'Govt. offices, court, post office & banks', dest: 'Town Office / Bank', cat: 'school', icon: 'briefcase', bg: 'bg-slate-100', text: 'text-slate-700', price: 250 },
        { id: 'hospital', name: 'Hospital & Clinic', sub: 'Planters, Sadar Hospital & clinics', dest: 'Hospital / Medical Clinic', cat: 'health', icon: 'heart-pulse', bg: 'bg-red-50', text: 'text-red-600', price: 250 },
        { id: 'pharmacy', name: 'Pharmacy & Urgent Run', sub: 'Quick drop to nearest medical store', dest: 'Pharmacy / Medical Store', cat: 'health', icon: 'pill', bg: 'bg-rose-50', text: 'text-rose-600', price: 200 },
        { id: 'custom-town', name: 'Custom Town Drop', sub: 'Any two locations inside Darjeeling town', dest: '', cat: 'daily', icon: 'navigation', bg: 'bg-yellow-50', text: 'text-yellow-700', price: 0 }
    ]
};

export function cleanStr(val, maxLen) {
    return String(val ?? '').trim().slice(0, maxLen);
}

export function normalizeIndianPhone(raw) {
    const digits = String(raw ?? '').replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
    if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
    return digits;
}

export function phonesMatch(storedPhone, suppliedPhone) {
    const a = normalizeIndianPhone(storedPhone);
    const b = normalizeIndianPhone(suppliedPhone);
    if (!a) return true;
    if (!b || b.length < 4) return false;
    return a === b || (b.length >= 4 && a.endsWith(b));
}

export function generateBookingRef() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = crypto.randomBytes(6);
    let code = '';
    for (let i = 0; i < 6; i++) {
        code += alphabet[bytes[i] % alphabet.length];
    }
    return `DT-${code}`;
}

export function isValidDriverTransition(currentStatus, nextStatus) {
    const allowed = DRIVER_TRIP_TRANSITIONS[currentStatus];
    return Boolean(allowed && allowed.has(nextStatus));
}

export function isNightTime(rideTime, startHour = 21, endHour = 5) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(rideTime || '').trim());
    if (!m) return false;
    const hour = Number(m[1]);
    if (!Number.isFinite(hour) || hour < 0 || hour > 23) return false;
    if (startHour > endHour) {
        return hour >= startHour || hour < endHour;
    }
    return hour >= startHour && hour < endHour;
}

export function sanitizePricing(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const num = (v, fallback, min, max) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return fallback;
        return Math.min(max, Math.max(min, n));
    };
    const mults = { ...DEFAULT_PRICING.vehicleMultipliers };
    if (src.vehicleMultipliers && typeof src.vehicleMultipliers === 'object') {
        for (const key of Object.keys(DEFAULT_PRICING.vehicleMultipliers)) {
            if (src.vehicleMultipliers[key] !== undefined) {
                mults[key] = Number(num(src.vehicleMultipliers[key], mults[key], 0.3, 5).toFixed(2));
            }
        }
    }
    return {
        baseFare: Math.round(num(src.baseFare, DEFAULT_PRICING.baseFare, 0, 50000)),
        perKmRate: Number(num(src.perKmRate, DEFAULT_PRICING.perKmRate, 0, 500).toFixed(2)),
        minimumFare: Math.round(num(src.minimumFare, DEFAULT_PRICING.minimumFare, 0, 50000)),
        hillSurchargePercent: Number(num(src.hillSurchargePercent, DEFAULT_PRICING.hillSurchargePercent, 0, 100).toFixed(1)),
        nightSurchargePercent: Number(num(src.nightSurchargePercent, DEFAULT_PRICING.nightSurchargePercent, 0, 100).toFixed(1)),
        nightStartHour: Math.round(num(src.nightStartHour, DEFAULT_PRICING.nightStartHour, 0, 23)),
        nightEndHour: Math.round(num(src.nightEndHour, DEFAULT_PRICING.nightEndHour, 0, 23)),
        currency: 'INR',
        vehicleMultipliers: mults
    };
}

export function resolveVehicleMultiplier(pricing, vehicleType) {
    const mults = pricing?.vehicleMultipliers || DEFAULT_PRICING.vehicleMultipliers;
    if (!vehicleType) return 1.0;
    if (mults[vehicleType] !== undefined) return Number(mults[vehicleType]) || 1.0;
    const lower = String(vehicleType).toLowerCase();
    for (const [k, v] of Object.entries(mults)) {
        if (k.toLowerCase().includes(lower) || lower.includes(k.split('(')[0].trim().toLowerCase())) {
            return Number(v) || 1.0;
        }
    }
    return 1.0;
}

export function findCatalogPrice(catalog, dropLabel, category) {
    if (!catalog || !dropLabel) return 0;
    const needle = String(dropLabel).trim().toLowerCase();
    const groups = category === 'sightseeing'
        ? [catalog.sightseeing || []]
        : (category === 'local'
            ? [catalog.hyperlocal || []]
            : [catalog.transfers || [], catalog.sightseeing || [], catalog.hyperlocal || []]);
    for (const list of groups) {
        const hit = list.find((item) => {
            const nm = String(item.name || '').trim().toLowerCase();
            const dt = String(item.dest || '').trim().toLowerCase();
            return (nm && nm === needle) || (dt && dt === needle);
        });
        if (hit && Number(hit.price) > 0) return Number(hit.price);
    }
    return 0;
}

export function calculateFareEstimate({ pricing, catalog, category, vehicleType, distanceKm, rideTime, drop }) {
    const p = sanitizePricing(pricing);
    const mult = resolveVehicleMultiplier(p, vehicleType);
    const nightApplied = isNightTime(rideTime, p.nightStartHour, p.nightEndHour);
    const fixedBase = findCatalogPrice(catalog, drop, category);

    let subtotal = 0;
    let mode = 'meter';
    let km = Number(distanceKm);
    if (!Number.isFinite(km) || km <= 0 || km > 1000) km = 0;

    if (fixedBase > 0 && (category === 'sightseeing' || km === 0)) {
        subtotal = fixedBase * mult;
        mode = 'fixed';
    } else if (km > 0) {
        const raw = (p.baseFare + km * p.perKmRate) * mult;
        const hillFactor = 1 + (p.hillSurchargePercent / 100);
        subtotal = raw * hillFactor;
        mode = 'distance';
    } else {
        return {
            estimatedFare: null,
            mode: 'quote',
            breakdown: 'Select locations on map or pick a route package for an instant fare estimate.',
            nightApplied: false,
            vehicleMultiplier: mult
        };
    }

    if (nightApplied) {
        subtotal *= (1 + p.nightSurchargePercent / 100);
    }

    const total = Math.max(p.minimumFare, Math.round(subtotal / 10) * 10);
    const parts = [];
    if (mode === 'fixed') {
        parts.push(`Package base ₹${fixedBase}`);
    } else {
        parts.push(`Base ₹${p.baseFare} + ${km.toFixed(1)} km × ₹${p.perKmRate}`);
        if (p.hillSurchargePercent > 0) parts.push(`+${p.hillSurchargePercent}% hill`);
    }
    if (mult !== 1) parts.push(`×${mult} vehicle`);
    if (nightApplied) parts.push(`+${p.nightSurchargePercent}% night`);

    return {
        estimatedFare: total,
        mode,
        breakdown: parts.join(' • '),
        nightApplied,
        vehicleMultiplier: mult
    };
}

export function sanitizeCatalog(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const cleanItems = (list, fallbackList, kind) => {
        if (!Array.isArray(list) || list.length === 0) return fallbackList;
        return list.slice(0, 40).map((item, idx) => {
            const name = cleanStr(item?.name, 60);
            if (!name) return null;
            const id = cleanStr(item?.id, 40).toLowerCase().replace(/[^a-z0-9_-]/g, '') || `${kind}-${idx + 1}`;
            const priceNum = Number(item?.price);
            const price = Number.isFinite(priceNum) && priceNum >= 0 && priceNum <= 100000 ? Math.round(priceNum) : 0;
            const base = { id, name, price };
            if (kind === 'sightseeing') {
                const rawImg = cleanStr(item?.img, 500);
                base.sub = cleanStr(item?.sub, 80);
                base.img = /^https:\/\//i.test(rawImg) ? rawImg : (fallbackList[0]?.img || '');
                base.category = 'sightseeing';
            } else if (kind === 'transfers') {
                base.icon = cleanStr(item?.icon, 30).replace(/[^a-z0-9-]/g, '') || 'map-pin';
                base.category = 'point_to_point';
            } else {
                base.sub = cleanStr(item?.sub, 100);
                base.dest = cleanStr(item?.dest, 100);
                base.cat = ['daily', 'stay', 'school', 'health'].includes(item?.cat) ? item.cat : 'daily';
                base.icon = cleanStr(item?.icon, 30).replace(/[^a-z0-9-]/g, '') || 'map-pin';
                base.bg = cleanStr(item?.bg, 30) || 'bg-green-50';
                base.text = cleanStr(item?.text, 30) || 'text-green-600';
            }
            return base;
        }).filter(Boolean);
    };

    return {
        sightseeing: cleanItems(src.sightseeing, DEFAULT_CATALOG.sightseeing, 'sightseeing'),
        transfers: cleanItems(src.transfers, DEFAULT_CATALOG.transfers, 'transfers'),
        hyperlocal: cleanItems(src.hyperlocal, DEFAULT_CATALOG.hyperlocal, 'hyperlocal')
    };
}

export function extractYouTubeId(input) {
    const raw = cleanStr(input, 500);
    if (!raw) return '';
    if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return raw;
    try {
        const parsed = new URL(raw);
        const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
        if (host === 'youtu.be') {
            const id = parsed.pathname.split('/').filter(Boolean)[0] || '';
            return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : '';
        }
        if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
            const v = parsed.searchParams.get('v');
            if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
            const parts = parsed.pathname.split('/').filter(Boolean);
            if (parts.length >= 2 && ['embed', 'shorts', 'live', 'v'].includes(parts[0])) {
                return /^[A-Za-z0-9_-]{11}$/.test(parts[1]) ? parts[1] : '';
            }
        }
    } catch {
        return '';
    }
    return '';
}

export function isValidDocumentUpload({ docType, mimeType, dataUrl }) {
    if (!DOC_TYPES.has(docType)) return { ok: false, error: 'Invalid document type.' };
    const allowedMimes = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf']);
    if (!allowedMimes.has(mimeType)) return { ok: false, error: 'Only JPG, PNG, WebP, or PDF files are allowed.' };
    if (typeof dataUrl !== 'string' || dataUrl.length < 20 || dataUrl.length > 560000) {
        return { ok: false, error: 'Document must be under 400 KB (compress photo or upload a smaller scan).' };
    }
    const pattern = /^data:(image\/(jpeg|jpg|png|webp)|application\/pdf);base64,[A-Za-z0-9+/=]+$/;
    if (!pattern.test(dataUrl)) return { ok: false, error: 'Invalid encoded document data.' };
    return { ok: true };
}

export function csvCell(value) {
    const str = String(value ?? '');
    if (/[",\n\r]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

export function toCsv(headers, rows) {
    const head = headers.map(csvCell).join(',');
    const body = rows.map((row) => headers.map((h) => csvCell(row[h])).join(','));
    return [head, ...body].join('\r\n');
}

export const DARJEELING_COORDS = [
    { keys: ['njp', 'new jalpaiguri'], lat: 26.6836, lng: 88.4368 },
    { keys: ['bagdogra', 'airport', 'ixb'], lat: 26.6812, lng: 88.3286 },
    { keys: ['siliguri'], lat: 26.7271, lng: 88.3953 },
    { keys: ['kurseong'], lat: 26.8821, lng: 88.2789 },
    { keys: ['kalimpong'], lat: 27.0594, lng: 88.4695 },
    { keys: ['mirik'], lat: 26.8886, lng: 88.1870 },
    { keys: ['gangtok'], lat: 27.3389, lng: 88.6065 },
    { keys: ['lamahatta'], lat: 27.0507, lng: 88.3489 },
    { keys: ['tiger hill', 'tigermix'], lat: 26.9953, lng: 88.2848 },
    { keys: ['mall road', 'chowrasta', 'glenary', 'keventer'], lat: 27.0449, lng: 88.2673 },
    { keys: ['chowk bazar', 'market', 'motor stand', 'main stand', 'taxi stand'], lat: 27.0402, lng: 88.2623 },
    { keys: ['dhr', 'toy train', 'darjeeling railway', 'railway station'], lat: 27.0398, lng: 88.2602 },
    { keys: ['ghoom', 'batasia', 'monastery'], lat: 27.0180, lng: 88.2481 },
    { keys: ['zoo', 'ropeway', 'padmaja', 'hmi'], lat: 27.0588, lng: 88.2546 },
    { keys: ['hospital', 'planters', 'sadar', 'clinic'], lat: 27.0365, lng: 88.2612 },
    { keys: ['darjeeling', 'town', 'hotel', 'cafe', 'school'], lat: 27.0410, lng: 88.2636 }
];

export function isValidCoord(lat, lng) {
    const la = Number(lat);
    const ln = Number(lng);
    return Number.isFinite(la) && Number.isFinite(ln) && la >= -90 && la <= 90 && ln >= -180 && ln <= 180;
}

export function sanitizeCoordPair(lat, lng) {
    if (lat === null || lat === undefined || lat === '' || lng === null || lng === undefined || lng === '') {
        return null;
    }
    const la = Number(lat);
    const ln = Number(lng);
    if (!isValidCoord(la, ln)) return null;
    return { lat: Math.round(la * 1e6) / 1e6, lng: Math.round(ln * 1e6) / 1e6 };
}

export function findLandmarkCoords(text) {
    const lower = String(text || '').trim().toLowerCase();
    if (!lower) return null;
    for (const entry of DARJEELING_COORDS) {
        if (entry.keys.some((k) => lower.includes(k))) {
            return { lat: entry.lat, lng: entry.lng };
        }
    }
    return null;
}

export function haversineKm(lat1, lng1, lat2, lng2) {
    if (!isValidCoord(lat1, lng1) || !isValidCoord(lat2, lng2)) return null;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(Number(lat2) - Number(lat1));
    const dLng = toRad(Number(lng2) - Number(lng1));
    const a = Math.sin(dLat / 2) ** 2
        + Math.cos(toRad(Number(lat1))) * Math.cos(toRad(Number(lat2))) * Math.sin(dLng / 2) ** 2;
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Math.round(R * c * 10) / 10;
}

export function computeBoostedFare(currentFare, { addAmount, newFare } = {}) {
    const base = Number.isFinite(Number(currentFare)) && Number(currentFare) > 0 ? Math.round(Number(currentFare)) : 0;
    let target = 0;
    if (newFare !== undefined && newFare !== null && newFare !== '') {
        const parsed = Number(newFare);
        if (!Number.isFinite(parsed)) return { ok: false, error: 'Enter a valid fare amount.' };
        target = Math.round(parsed);
    } else if (addAmount !== undefined && addAmount !== null && addAmount !== '') {
        const delta = Number(addAmount);
        if (!Number.isFinite(delta) || delta <= 0) return { ok: false, error: 'Offer increase must be greater than ₹0.' };
        target = Math.round(base + delta);
    } else {
        return { ok: false, error: 'Provide an amount to increase the fare offer.' };
    }
    if (target <= base) {
        return { ok: false, error: `New offer must be higher than ₹${base}.` };
    }
    if (target > 500000) {
        return { ok: false, error: 'Offer cannot exceed ₹5,00,000.' };
    }
    return { ok: true, previousFare: base, newFare: target, added: target - base };
}
