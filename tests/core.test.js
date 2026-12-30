import test from 'node:test';
import assert from 'node:assert/strict';
import {
    BOOKING_STATUSES,
    TRIP_STATUSES,
    DEFAULT_PRICING,
    DEFAULT_CATALOG,
    generateBookingRef,
    phonesMatch,
    isValidDriverTransition,
    isNightTime,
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
} from '../lib/core.js';

test('Booking & Trip status sets include full lifecycle states', () => {
    for (const s of ['pending', 'confirmed', 'assigned', 'accepted', 'driver_arriving', 'in_progress', 'completed', 'cancelled']) {
        assert.equal(BOOKING_STATUSES.has(s), true, `booking status missing: ${s}`);
    }
    for (const s of ['open', 'assigned', 'accepted', 'driver_arriving', 'in_progress', 'completed', 'cancelled']) {
        assert.equal(TRIP_STATUSES.has(s), true, `trip status missing: ${s}`);
    }
});

test('Driver trip state machine enforces strict valid transitions', () => {
    assert.equal(isValidDriverTransition('assigned', 'accepted'), true);
    assert.equal(isValidDriverTransition('assigned', 'cancelled'), true);
    assert.equal(isValidDriverTransition('accepted', 'driver_arriving'), true);
    assert.equal(isValidDriverTransition('accepted', 'in_progress'), true);
    assert.equal(isValidDriverTransition('driver_arriving', 'in_progress'), true);
    assert.equal(isValidDriverTransition('in_progress', 'completed'), true);

    // Disallowed jumps / reversals
    assert.equal(isValidDriverTransition('assigned', 'completed'), false);
    assert.equal(isValidDriverTransition('assigned', 'in_progress'), false);
    assert.equal(isValidDriverTransition('completed', 'cancelled'), false);
    assert.equal(isValidDriverTransition('cancelled', 'accepted'), false);
    assert.equal(isValidDriverTransition('in_progress', 'cancelled'), false);
});

test('Booking reference generator creates unique DT-XXXXXX codes', () => {
    const seen = new Set();
    for (let i = 0; i < 50; i++) {
        const ref = generateBookingRef();
        assert.match(ref, /^DT-[A-Z0-9]{6}$/);
        seen.add(ref);
    }
    assert.equal(seen.size, 50);
});

test('Phone matching supports full Indian numbers and last-4 digits securely', () => {
    assert.equal(phonesMatch('9876543210', '+91 98765 43210'), true);
    assert.equal(phonesMatch('9876543210', '3210'), true);
    assert.equal(phonesMatch('9876543210', '9999'), false);
    assert.equal(phonesMatch('9876543210', '10'), false);
    assert.equal(phonesMatch('9876543210', ''), false);
    assert.equal(phonesMatch('', ''), true);
});

test('Night time detection wraps across midnight properly', () => {
    assert.equal(isNightTime('21:00', 21, 5), true);
    assert.equal(isNightTime('23:45', 21, 5), true);
    assert.equal(isNightTime('03:15', 21, 5), true);
    assert.equal(isNightTime('05:00', 21, 5), false);
    assert.equal(isNightTime('14:30', 21, 5), false);
});

test('Dynamic fare calculator computes distance, hill, night, vehicle, and fixed package fares', () => {
    const quote = calculateFareEstimate({
        pricing: DEFAULT_PRICING,
        catalog: DEFAULT_CATALOG,
        category: 'point_to_point',
        vehicleType: 'Hatchback (WagonR / Alto / Celerio)',
        distanceKm: null,
        rideTime: '10:00',
        drop: 'Unknown Place'
    });
    assert.equal(quote.mode, 'quote');
    assert.equal(quote.estimatedFare, null);

    // Distance mode: (250 + 10*28) * 1.0 * 1.15 = 609.5 -> rounded to nearest 10 = 610
    const dist = calculateFareEstimate({
        pricing: DEFAULT_PRICING,
        catalog: DEFAULT_CATALOG,
        category: 'point_to_point',
        vehicleType: 'Hatchback (WagonR / Alto / Celerio)',
        distanceKm: 10,
        rideTime: '10:00',
        drop: 'Custom Drop'
    });
    assert.equal(dist.mode, 'distance');
    assert.equal(dist.estimatedFare, 610);
    assert.equal(dist.nightApplied, false);

    // Night + SUV multiplier should strictly increase fare
    const nightSuv = calculateFareEstimate({
        pricing: DEFAULT_PRICING,
        catalog: DEFAULT_CATALOG,
        category: 'point_to_point',
        vehicleType: 'SUV (Innova / Xylo / Bolero)',
        distanceKm: 10,
        rideTime: '22:30',
        drop: 'Custom Drop'
    });
    assert.equal(nightSuv.nightApplied, true);
    assert.ok(nightSuv.estimatedFare > dist.estimatedFare);

    // Fixed sightseeing package
    const tour = calculateFareEstimate({
        pricing: DEFAULT_PRICING,
        catalog: DEFAULT_CATALOG,
        category: 'sightseeing',
        vehicleType: 'Hatchback (WagonR / Alto / Celerio)',
        distanceKm: 0,
        rideTime: '08:00',
        drop: '7 Point Tour'
    });
    assert.equal(tour.mode, 'fixed');
    assert.equal(tour.estimatedFare, 2200);
});

test('Pricing and catalog sanitizers clamp out-of-range inputs safely', () => {
    const p = sanitizePricing({ baseFare: -100, perKmRate: 9999, hillSurchargePercent: 150 });
    assert.equal(p.baseFare, 0);
    assert.equal(p.perKmRate, 500);
    assert.equal(p.hillSurchargePercent, 100);

    const c = sanitizeCatalog({
        sightseeing: [{ id: 't1', name: 'Test Tour', price: 1200, img: 'javascript:alert(1)' }]
    });
    assert.equal(c.sightseeing.length, 1);
    assert.equal(c.sightseeing[0].img.startsWith('https://'), true);
    assert.equal(c.transfers.length > 0, true);
});

test('YouTube ID extraction parses all common formats and rejects invalid inputs', () => {
    assert.equal(extractYouTubeId('dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
    assert.equal(extractYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5s'), 'dQw4w9WgXcQ');
    assert.equal(extractYouTubeId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
    assert.equal(extractYouTubeId('https://youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
    assert.equal(extractYouTubeId('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
    assert.equal(extractYouTubeId('https://evil.example.com/watch?v=dQw4w9WgXcQ'), '');
    assert.equal(extractYouTubeId('too-short'), '');
    assert.equal(extractYouTubeId('bad id!'), '');
});

test('Document upload validation enforces allowed types and data URL format', () => {
    const ok = isValidDocumentUpload({
        docType: 'dl',
        mimeType: 'image/jpeg',
        dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(40)
    });
    assert.equal(ok.ok, true);

    assert.equal(isValidDocumentUpload({ docType: 'passport', mimeType: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(40) }).ok, false);
    assert.equal(isValidDocumentUpload({ docType: 'dl', mimeType: 'text/html', dataUrl: 'data:text/html;base64,' + 'A'.repeat(40) }).ok, false);
    assert.equal(isValidDocumentUpload({ docType: 'dl', mimeType: 'image/jpeg', dataUrl: 'javascript:alert(1)' }).ok, false);
    assert.equal(isValidDocumentUpload({ docType: 'rc', mimeType: 'image/png', dataUrl: 'data:image/png;base64,' + 'A'.repeat(600000) }).ok, false);
});

test('CSV export properly escapes quotes, commas, and newlines', () => {
    const csv = toCsv(['ref', 'note'], [{ ref: 'DT-123456', note: 'Pickup, "Mall Road"\nCall first' }]);
    assert.equal(csv, 'ref,note\r\nDT-123456,"Pickup, ""Mall Road""\nCall first"');
});

test('Open Bhara status and Haversine proximity helpers work accurately', () => {
    assert.equal(BOOKING_STATUSES.has('open_bhara'), true);
    assert.deepEqual(sanitizeCoordPair('27.0410', '88.2636'), { lat: 27.041, lng: 88.2636 });
    assert.equal(sanitizeCoordPair('999', '88.26'), null);
    assert.equal(sanitizeCoordPair('', ''), null);

    const mall = findLandmarkCoords('Mall Road / Chowrasta');
    const ghoom = findLandmarkCoords('Ghoom / Batasia Loop');
    const njp = findLandmarkCoords('NJP Railway Station');
    assert.ok(mall && ghoom && njp);

    const mallToGhoom = haversineKm(mall.lat, mall.lng, ghoom.lat, ghoom.lng);
    const mallToNjp = haversineKm(mall.lat, mall.lng, njp.lat, njp.lng);
    assert.ok(mallToGhoom > 2 && mallToGhoom < 5, `expected 2–5 km, got ${mallToGhoom}`);
    assert.ok(mallToNjp > 35 && mallToNjp < 50, `expected 35–50 km, got ${mallToNjp}`);
    assert.equal(haversineKm(mall.lat, mall.lng, mall.lat, mall.lng), 0);
});

test('computeBoostedFare validates increments, custom fares, and limits', () => {
    assert.deepEqual(computeBoostedFare(1000, { addAmount: 100 }), {
        ok: true,
        previousFare: 1000,
        newFare: 1100,
        added: 100
    });
    assert.deepEqual(computeBoostedFare(1000, { newFare: 1450 }), {
        ok: true,
        previousFare: 1000,
        newFare: 1450,
        added: 450
    });
    assert.deepEqual(computeBoostedFare(0, { addAmount: 500 }), {
        ok: true,
        previousFare: 0,
        newFare: 500,
        added: 500
    });
    assert.equal(computeBoostedFare(1000, { newFare: 1000 }).ok, false);
    assert.equal(computeBoostedFare(1000, { newFare: 900 }).ok, false);
    assert.equal(computeBoostedFare(1000, { addAmount: 0 }).ok, false);
    assert.equal(computeBoostedFare(1000, { addAmount: -50 }).ok, false);
    assert.equal(computeBoostedFare(1000, { newFare: 600000 }).ok, false);
    assert.equal(computeBoostedFare(1000, {}).ok, false);
});

