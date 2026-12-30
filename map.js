// Darjeeling Taxi Service — Interactive Map Module (Mapbox GL JS + Zero-Token Leaflet Fallback)

const DARJEELING_CENTER = [88.2636, 27.0410]; // [lng, lat]
const DARJEELING_BBOX = '87.90,26.55,88.70,27.32'; // Covers Siliguri / NJP / Bagdogra / Darjeeling / Kalimpong / Mirik

const DARJEELING_LANDMARKS = [
    { id: 'office', name: 'Darjeeling Taxi Service Office', sub: 'Official Dispatch Point • Darjeeling', lng: 88.2636, lat: 27.0410, isOffice: true },
    { id: 'mall', name: 'Mall Road / Chowrasta', sub: 'Town Center & Promenade', lng: 88.2673, lat: 27.0449 },
    { id: 'dhr', name: 'Darjeeling Railway Station (DHR)', sub: 'Toy Train Station', lng: 88.2602, lat: 27.0398 },
    { id: 'bazar', name: 'Chowk Bazar Market', sub: 'Main Market & Taxi Stand', lng: 88.2623, lat: 27.0402 },
    { id: 'ghoom', name: 'Ghoom / Batasia Loop', sub: 'Batasia Loop & Ghoom Monastery', lng: 88.2481, lat: 27.0180 },
    { id: 'zoo', name: 'Padmaja Zoo / Ropeway', sub: 'Zoological Park & Cable Car', lng: 88.2546, lat: 27.0588 },
    { id: 'hospital', name: 'Planters / Sadar Hospital', sub: 'Hospital & Medical Clinics', lng: 88.2612, lat: 27.0365 },
    { id: 'tiger', name: 'Tiger Hill Viewpoint', sub: 'Sunrise Point', lng: 88.2848, lat: 26.9953 },
    { id: 'bagdogra', name: 'Bagdogra Airport (IXB)', sub: 'Airport Transfer', lng: 88.3286, lat: 26.6812 },
    { id: 'njp', name: 'NJP Railway Station', sub: 'New Jalpaiguri Junction', lng: 88.4368, lat: 26.6836 }
];

const mapState = {
    token: '',
    engine: null, // 'mapbox' | 'leaflet' | null
    bookingMap: null,
    standsMap: null,
    helpMap: null,
    pickMode: 'pickup', // 'pickup' | 'drop'
    pickup: null, // { lng, lat, label }
    drop: null,   // { lng, lat, label }
    pickupMarker: null,
    dropMarker: null,
    leafletRouteLayer: null,
    routeInfo: null, // { distanceKm, durationMin, durationLabel }
    routeReqSeq: 0,
    acTimers: { pickup: null, drop: null }
};

function notifyMap(msg, type = 'info') {
    if (typeof window.showToast === 'function') window.showToast(msg, type);
}

function escapeMapHtml(val) {
    return String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatDuration(seconds) {
    const totalMin = Math.max(1, Math.round(seconds / 60));
    if (totalMin < 60) return `${totalMin} min`;
    const hrs = Math.floor(totalMin / 60);
    const mins = totalMin % 60;
    return mins > 0 ? `${hrs} hr ${mins} min` : `${hrs} hr`;
}

function makePinHtml(color, label, size = 28, fontSize = 11) {
    return `<div style="
        width:${size}px; height:${size}px; border-radius:9999px;
        background:${color}; border:3px solid #ffffff;
        box-shadow:0 6px 16px rgba(15, 23, 42, 0.35);
        display:flex; align-items:center; justify-content:center;
        color:${color === '#FFC801' ? '#0f172a' : '#ffffff'}; font-size:${fontSize}px; font-weight:900;
        cursor:grab; font-family:'Plus Jakarta Sans', sans-serif;
    ">${label}</div>`;
}

function makePinEl(color, label) {
    const wrapper = document.createElement('div');
    wrapper.innerHTML = makePinHtml(color, label);
    return wrapper.firstElementChild;
}

function makeLeafletIcon(color, label, size = 28, fontSize = 11) {
    return window.L.divIcon({
        className: '',
        html: makePinHtml(color, label, size, fontSize),
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
        popupAnchor: [0, -size / 2]
    });
}

function findLandmarkMatch(text) {
    const q = String(text || '').trim().toLowerCase();
    if (!q || q === 'current location' || q === 'darjeeling town') return null;
    return DARJEELING_LANDMARKS.find((l) => {
        const name = l.name.toLowerCase();
        return name === q || name.includes(q) || q.includes(name.split(' / ')[0].toLowerCase()) || q.includes(name.split(' (')[0].toLowerCase());
    }) || null;
}

function haversineKm(lat1, lng1, lat2, lng2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2
        + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function nearestLandmarkLabel(lng, lat) {
    let best = null;
    let bestDist = Infinity;
    for (const lm of DARJEELING_LANDMARKS) {
        const d = haversineKm(lat, lng, lm.lat, lm.lng);
        if (d < bestDist) {
            bestDist = d;
            best = lm;
        }
    }
    if (best && bestDist <= 0.25) return best.name;
    if (best && bestDist <= 2.5) return `Near ${best.name}`;
    return 'Current Location';
}

function formatNominatimLabel(data) {
    if (!data) return '';
    const a = data.address || {};
    const primary = data.name || a.road || a.pedestrian || a.neighbourhood || a.suburb || a.hamlet || a.village || a.town || a.city;
    const area = a.suburb || a.town || a.city || a.county || a.state_district;
    if (primary && area && primary.toLowerCase() !== area.toLowerCase()) {
        return `${primary}, ${area}`.slice(0, 120);
    }
    if (primary) return String(primary).slice(0, 120);
    if (data.display_name) {
        return String(data.display_name).split(',').slice(0, 3).join(', ').trim().slice(0, 120);
    }
    return '';
}

function resizeMapInstance(map) {
    if (!map) return;
    if (mapState.engine === 'mapbox' && typeof map.resize === 'function') map.resize();
    if (mapState.engine === 'leaflet' && typeof map.invalidateSize === 'function') map.invalidateSize();
}

function focusMapPoint(map, lng, lat, zoom = 14) {
    if (!map) return;
    if (mapState.engine === 'mapbox') {
        map.easeTo({ center: [lng, lat], zoom, duration: 500 });
    } else if (mapState.engine === 'leaflet') {
        map.setView([lat, lng], zoom, { animate: true });
    }
}

// --- Pin Mode & Controls ---
function setMapPickMode(mode) {
    mapState.pickMode = mode === 'drop' ? 'drop' : 'pickup';
    const pBtn = document.getElementById('map-mode-pickup');
    const dBtn = document.getElementById('map-mode-drop');
    if (pBtn) {
        pBtn.className = `px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-wider transition flex items-center gap-1.5 ${mapState.pickMode === 'pickup' ? 'bg-green-600 text-white shadow-sm' : 'bg-slate-100 text-slate-600'}`;
    }
    if (dBtn) {
        dBtn.className = `px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-wider transition flex items-center gap-1.5 ${mapState.pickMode === 'drop' ? 'bg-red-600 text-white shadow-sm' : 'bg-slate-100 text-slate-600'}`;
    }
    const hint = document.getElementById('booking-map-hint');
    if (hint) {
        hint.textContent = mapState.pickMode === 'pickup'
            ? 'Tap map or drag green pin to set Pickup'
            : 'Tap map or drag red pin to set Drop';
    }
}

function updateMarkersAndRoute() {
    const map = mapState.bookingMap;
    if (!map || !mapState.engine) return;

    if (mapState.engine === 'mapbox') {
        if (mapState.pickup) {
            if (!mapState.pickupMarker) {
                mapState.pickupMarker = new mapboxgl.Marker({ element: makePinEl('#16a34a', 'P'), draggable: true })
                    .setLngLat([mapState.pickup.lng, mapState.pickup.lat])
                    .addTo(map);
                mapState.pickupMarker.on('dragend', async () => {
                    const { lng, lat } = mapState.pickupMarker.getLngLat();
                    await setBookingPoint('pickup', { lng, lat }, true);
                });
            } else {
                mapState.pickupMarker.setLngLat([mapState.pickup.lng, mapState.pickup.lat]);
            }
        }
        if (mapState.drop) {
            if (!mapState.dropMarker) {
                mapState.dropMarker = new mapboxgl.Marker({ element: makePinEl('#dc2626', 'D'), draggable: true })
                    .setLngLat([mapState.drop.lng, mapState.drop.lat])
                    .addTo(map);
                mapState.dropMarker.on('dragend', async () => {
                    const { lng, lat } = mapState.dropMarker.getLngLat();
                    await setBookingPoint('drop', { lng, lat }, true);
                });
            } else {
                mapState.dropMarker.setLngLat([mapState.drop.lng, mapState.drop.lat]);
            }
        }
    } else if (mapState.engine === 'leaflet') {
        if (mapState.pickup) {
            if (!mapState.pickupMarker) {
                mapState.pickupMarker = window.L.marker([mapState.pickup.lat, mapState.pickup.lng], {
                    icon: makeLeafletIcon('#16a34a', 'P'),
                    draggable: true
                }).addTo(map);
                mapState.pickupMarker.on('dragend', async () => {
                    const { lat, lng } = mapState.pickupMarker.getLatLng();
                    await setBookingPoint('pickup', { lng, lat }, true);
                });
            } else {
                mapState.pickupMarker.setLatLng([mapState.pickup.lat, mapState.pickup.lng]);
            }
        }
        if (mapState.drop) {
            if (!mapState.dropMarker) {
                mapState.dropMarker = window.L.marker([mapState.drop.lat, mapState.drop.lng], {
                    icon: makeLeafletIcon('#dc2626', 'D'),
                    draggable: true
                }).addTo(map);
                mapState.dropMarker.on('dragend', async () => {
                    const { lat, lng } = mapState.dropMarker.getLatLng();
                    await setBookingPoint('drop', { lng, lat }, true);
                });
            } else {
                mapState.dropMarker.setLatLng([mapState.drop.lat, mapState.drop.lng]);
            }
        }
    }

    if (mapState.pickup && mapState.drop) {
        fetchAndDrawRoute();
    } else {
        clearRouteLine();
        const pt = mapState.pickup || mapState.drop;
        if (pt) focusMapPoint(map, pt.lng, pt.lat, 15);
    }
}

function clearRouteLine() {
    mapState.routeInfo = null;
    const summaryEl = document.getElementById('route-eta-bar');
    if (summaryEl) summaryEl.classList.add('hidden');
    const map = mapState.bookingMap;
    if (!map) return;
    if (mapState.engine === 'mapbox' && map.getSource('booking-route')) {
        map.getSource('booking-route').setData({ type: 'FeatureCollection', features: [] });
    }
    if (mapState.engine === 'leaflet' && mapState.leafletRouteLayer) {
        map.removeLayer(mapState.leafletRouteLayer);
        mapState.leafletRouteLayer = null;
    }
    if (typeof window.refreshLiveFareEstimate === 'function') window.refreshLiveFareEstimate();
}

function applyRouteSummary(distanceKm, durationSec) {
    const durationMin = Math.max(1, Math.round(durationSec / 60));
    mapState.routeInfo = { distanceKm, durationMin, durationLabel: formatDuration(durationSec) };
    const summaryEl = document.getElementById('route-eta-bar');
    const distEl = document.getElementById('route-distance-text');
    const etaEl = document.getElementById('route-eta-text');
    if (summaryEl && distEl && etaEl) {
        distEl.textContent = `${distanceKm.toFixed(1)} km`;
        etaEl.textContent = `~${mapState.routeInfo.durationLabel} drive`;
        summaryEl.classList.remove('hidden');
    }
    if (typeof window.refreshLiveFareEstimate === 'function') window.refreshLiveFareEstimate();
}

async function fetchAndDrawRoute() {
    const map = mapState.bookingMap;
    if (!map || !mapState.pickup || !mapState.drop) return;

    const seq = ++mapState.routeReqSeq;
    const coords = `${mapState.pickup.lng},${mapState.pickup.lat};${mapState.drop.lng},${mapState.drop.lat}`;

    if (mapState.engine === 'mapbox' && mapState.token) {
        const url = `https://api.mapbox.com/directions/v5/mapbox/driving/${coords}?geometries=geojson&overview=full&access_token=${encodeURIComponent(mapState.token)}`;
        try {
            const res = await fetch(url);
            if (!res.ok) throw new Error('Directions HTTP ' + res.status);
            const data = await res.json();
            if (seq !== mapState.routeReqSeq) return;
            const route = data.routes && data.routes[0];
            if (!route || !route.geometry) {
                clearRouteLine();
                return;
            }
            const distanceKm = Math.round((route.distance / 1000) * 10) / 10;
            applyRouteSummary(distanceKm, route.duration);

            const feature = { type: 'Feature', properties: {}, geometry: route.geometry };
            const applyLine = () => {
                if (!map.getSource('booking-route')) {
                    map.addSource('booking-route', { type: 'geojson', data: feature });
                    map.addLayer({
                        id: 'booking-route-outline',
                        type: 'line',
                        source: 'booking-route',
                        layout: { 'line-join': 'round', 'line-cap': 'round' },
                        paint: { 'line-color': '#0f172a', 'line-width': 7, 'line-opacity': 0.85 }
                    });
                    map.addLayer({
                        id: 'booking-route-line',
                        type: 'line',
                        source: 'booking-route',
                        layout: { 'line-join': 'round', 'line-cap': 'round' },
                        paint: { 'line-color': '#FFC801', 'line-width': 4 }
                    });
                } else {
                    map.getSource('booking-route').setData(feature);
                }
                const bounds = new mapboxgl.LngLatBounds();
                route.geometry.coordinates.forEach((c) => bounds.extend(c));
                map.fitBounds(bounds, { padding: 42, maxZoom: 15, duration: 600 });
            };
            if (map.isStyleLoaded()) applyLine();
            else map.once('load', applyLine);
        } catch (err) {
            console.warn('Route calculation failed:', err);
            clearRouteLine();
        }
        return;
    }

    // Leaflet engine: OSRM driving directions with straight-line fallback
    if (mapState.engine === 'leaflet') {
        let latLngs = null;
        try {
            const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson`;
            const res = await fetch(osrmUrl);
            if (res.ok) {
                const data = await res.json();
                if (seq !== mapState.routeReqSeq) return;
                const route = data.routes && data.routes[0];
                if (route?.geometry?.coordinates?.length) {
                    latLngs = route.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
                    const distanceKm = Math.round((route.distance / 1000) * 10) / 10;
                    applyRouteSummary(distanceKm, route.duration);
                }
            }
        } catch { /* fall through to direct estimate */ }

        if (!latLngs) {
            if (seq !== mapState.routeReqSeq) return;
            latLngs = [
                [mapState.pickup.lat, mapState.pickup.lng],
                [mapState.drop.lat, mapState.drop.lng]
            ];
            const airKm = haversineKm(mapState.pickup.lat, mapState.pickup.lng, mapState.drop.lat, mapState.drop.lng);
            const estKm = Math.max(0.5, Math.round(airKm * 1.35 * 10) / 10);
            const estSec = Math.round((estKm / 22) * 3600);
            applyRouteSummary(estKm, estSec);
        }

        if (mapState.leafletRouteLayer) {
            map.removeLayer(mapState.leafletRouteLayer);
        }
        mapState.leafletRouteLayer = window.L.layerGroup([
            window.L.polyline(latLngs, { color: '#0f172a', weight: 7, opacity: 0.85 }),
            window.L.polyline(latLngs, { color: '#FFC801', weight: 4, opacity: 1 })
        ]).addTo(map);
        map.fitBounds(window.L.latLngBounds(latLngs), { padding: [36, 36], maxZoom: 15 });
    }
}

async function reverseGeocode(lng, lat) {
    // 1. Try Mapbox Reverse Geocoding when token is configured
    if (mapState.token) {
        try {
            const url = `https://api.mapbox.com/search/geocode/v6/reverse?longitude=${lng}&latitude=${lat}&limit=1&access_token=${encodeURIComponent(mapState.token)}`;
            const res = await fetch(url);
            if (res.ok) {
                const data = await res.json();
                const feat = data.features && data.features[0];
                const props = feat?.properties;
                const name = props?.name_preferred || props?.name;
                const place = props?.context?.place?.name || props?.context?.locality?.name;
                const label = (name && place && !String(name).toLowerCase().includes(String(place).toLowerCase()))
                    ? `${name}, ${place}`
                    : (name || props?.full_address);
                if (label && !/^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(String(label).trim())) {
                    return String(label).slice(0, 120);
                }
            }
        } catch { /* fall through to Nominatim */ }
    }

    // 2. Fallback to OpenStreetMap Nominatim (works even without Mapbox token)
    try {
        const nomUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&zoom=17&addressdetails=1`;
        const res = await fetch(nomUrl, { headers: { 'Accept-Language': 'en' } });
        if (res.ok) {
            const data = await res.json();
            const label = formatNominatimLabel(data);
            if (label) return label;
        }
    } catch { /* fall through to landmark fallback */ }

    // 3. Offline / final fallback: nearest known landmark or generic label (never raw coordinates)
    return nearestLandmarkLabel(lng, lat);
}

async function forwardGeocodeOne(query) {
    const landmark = findLandmarkMatch(query);
    if (landmark) return { lng: landmark.lng, lat: landmark.lat, label: landmark.name };
    if (!query || query.trim().length < 2) return null;

    if (mapState.token) {
        try {
            const url = `https://api.mapbox.com/search/geocode/v6/forward?q=${encodeURIComponent(query.trim())}&proximity=${DARJEELING_CENTER[0]},${DARJEELING_CENTER[1]}&country=IN&bbox=${DARJEELING_BBOX}&limit=1&access_token=${encodeURIComponent(mapState.token)}`;
            const res = await fetch(url);
            if (res.ok) {
                const data = await res.json();
                const feat = data.features && data.features[0];
                if (feat?.geometry?.coordinates) {
                    const [lng, lat] = feat.geometry.coordinates;
                    return { lng, lat, label: feat.properties?.name_preferred || feat.properties?.name || query };
                }
            }
        } catch { /* fall through to Nominatim */ }
    }

    try {
        const nomUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(query.trim())}&viewbox=87.90,27.32,88.70,26.55&countrycodes=in&limit=1`;
        const res = await fetch(nomUrl, { headers: { 'Accept-Language': 'en' } });
        if (res.ok) {
            const data = await res.json();
            const first = Array.isArray(data) && data[0];
            if (first && first.lat && first.lon) {
                return { lng: Number(first.lon), lat: Number(first.lat), label: first.name || query };
            }
        }
    } catch { /* noop */ }
    return null;
}

async function setBookingPoint(kind, { lng, lat, label }, shouldReverse = false) {
    const finalLabel = (label && !shouldReverse) ? label : await reverseGeocode(lng, lat);
    mapState[kind] = { lng, lat, label: finalLabel };
    const inputEl = document.getElementById(kind === 'pickup' ? 'pickup-loc' : 'drop-loc');
    if (inputEl && finalLabel) inputEl.value = finalLabel;
    initBookingMap();
    resizeMapInstance(mapState.bookingMap);
    updateMarkersAndRoute();
}

function useCurrentLocationForPickup() {
    if (!navigator.geolocation) {
        notifyMap('Location not supported on this device', 'error');
        return;
    }
    initBookingMap();
    resizeMapInstance(mapState.bookingMap);
    document.getElementById('booking-map-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    notifyMap('Detecting your location...');
    navigator.geolocation.getCurrentPosition(
        async (pos) => {
            const { latitude: lat, longitude: lng } = pos.coords;
            setMapPickMode('pickup');
            await setBookingPoint('pickup', { lng, lat }, true);
            const detectedName = mapState.pickup?.label || 'Current Location';
            notifyMap(`Pickup set: ${detectedName}`);
        },
        () => notifyMap('Allow location permission to use GPS', 'error'),
        { enableHighAccuracy: true, timeout: 10000 }
    );
}

function swapBookingPoints() {
    const pEl = document.getElementById('pickup-loc');
    const dEl = document.getElementById('drop-loc');
    const prevPickup = mapState.pickup;
    mapState.pickup = mapState.drop;
    mapState.drop = prevPickup;
    if (pEl && dEl) {
        const tmp = pEl.value;
        pEl.value = dEl.value;
        dEl.value = tmp;
    }
    updateMarkersAndRoute();
}

// --- Autocomplete ---
function renderAutocompleteBox(kind, items) {
    const box = document.getElementById(kind === 'pickup' ? 'pickup-ac' : 'drop-ac');
    if (!box) return;
    if (!items || items.length === 0) {
        box.classList.add('hidden');
        box.innerHTML = '';
        return;
    }
    box.classList.remove('hidden');
    box.innerHTML = items.map((it, idx) => `
        <button type="button" data-ac-idx="${idx}" class="w-full text-left px-4 py-3 hover:bg-yellow-50 border-b border-slate-100 last:border-0 flex items-start gap-2.5 transition">
            <i data-lucide="map-pin" class="w-4 h-4 ${kind === 'pickup' ? 'text-green-600' : 'text-red-500'} shrink-0 mt-0.5"></i>
            <div class="min-w-0">
                <p class="text-xs font-black text-slate-900 truncate">${escapeMapHtml(it.name)}</p>
                ${it.sub ? `<p class="text-[10px] font-semibold text-slate-400 truncate">${escapeMapHtml(it.sub)}</p>` : ''}
            </div>
        </button>
    `).join('');

    box.querySelectorAll('button[data-ac-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const picked = items[Number(btn.dataset.acIdx)];
            box.classList.add('hidden');
            setBookingPoint(kind, { lng: picked.lng, lat: picked.lat, label: picked.name }, false);
            if (kind === 'pickup' && !mapState.drop) setMapPickMode('drop');
        });
    });

    if (window.lucide && typeof window.lucide.createIcons === 'function') {
        window.lucide.createIcons();
    }
}

function attachAutocomplete(kind) {
    const input = document.getElementById(kind === 'pickup' ? 'pickup-loc' : 'drop-loc');
    const box = document.getElementById(kind === 'pickup' ? 'pickup-ac' : 'drop-ac');
    if (!input || !box) return;

    input.addEventListener('focus', () => setMapPickMode(kind));
    input.addEventListener('input', () => {
        clearTimeout(mapState.acTimers[kind]);
        const q = input.value.trim();
        if (q.length < 2) {
            box.classList.add('hidden');
            return;
        }
        const qLower = q.toLowerCase();
        const localMatches = DARJEELING_LANDMARKS
            .filter((l) => `${l.name} ${l.sub}`.toLowerCase().includes(qLower))
            .slice(0, 3);

        mapState.acTimers[kind] = setTimeout(async () => {
            try {
                let remote = [];
                if (mapState.token) {
                    const url = `https://api.mapbox.com/search/geocode/v6/forward?q=${encodeURIComponent(q)}&proximity=${DARJEELING_CENTER[0]},${DARJEELING_CENTER[1]}&country=IN&bbox=${DARJEELING_BBOX}&limit=4&access_token=${encodeURIComponent(mapState.token)}`;
                    const res = await fetch(url);
                    const data = res.ok ? await res.json() : { features: [] };
                    remote = (data.features || []).map((f) => ({
                        name: f.properties?.name_preferred || f.properties?.name || '',
                        sub: f.properties?.place_formatted || f.properties?.full_address || '',
                        lng: f.geometry?.coordinates?.[0],
                        lat: f.geometry?.coordinates?.[1]
                    })).filter((x) => x.name && Number.isFinite(x.lng) && Number.isFinite(x.lat));
                } else {
                    const nomUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(q)}&viewbox=87.90,27.32,88.70,26.55&countrycodes=in&limit=4`;
                    const res = await fetch(nomUrl, { headers: { 'Accept-Language': 'en' } });
                    const data = res.ok ? await res.json() : [];
                    remote = (Array.isArray(data) ? data : []).map((f) => ({
                        name: f.name || String(f.display_name || '').split(',')[0],
                        sub: String(f.display_name || '').split(',').slice(1, 3).join(', ').trim(),
                        lng: Number(f.lon),
                        lat: Number(f.lat)
                    })).filter((x) => x.name && Number.isFinite(x.lng) && Number.isFinite(x.lat));
                }

                const seen = new Set(localMatches.map((x) => x.name.toLowerCase()));
                const merged = [...localMatches, ...remote.filter((x) => !seen.has(x.name.toLowerCase()))].slice(0, 5);
                renderAutocompleteBox(kind, merged);
            } catch {
                renderAutocompleteBox(kind, localMatches);
            }
        }, 250);
    });

    document.addEventListener('click', (e) => {
        if (!box.contains(e.target) && e.target !== input) box.classList.add('hidden');
    });
}

// --- Map Initialization ---
function initBookingMap() {
    const el = document.getElementById('booking-map');
    const wrap = document.getElementById('booking-map-wrap');
    if (!el || !wrap || !mapState.engine) return;

    wrap.classList.remove('hidden');
    if (mapState.bookingMap) return;

    if (mapState.engine === 'mapbox') {
        mapboxgl.accessToken = mapState.token;
        const map = new mapboxgl.Map({
            container: el,
            style: 'mapbox://styles/mapbox/streets-v12',
            center: DARJEELING_CENTER,
            zoom: 13,
            attributionControl: true
        });
        map.addControl(new mapboxgl.NavigationControl({ showCompass: false }), 'top-right');
        map.on('click', async (e) => {
            await setBookingPoint(mapState.pickMode, { lng: e.lngLat.lng, lat: e.lngLat.lat }, true);
            if (mapState.pickMode === 'pickup' && !mapState.drop) setMapPickMode('drop');
        });
        mapState.bookingMap = map;
        return;
    }

    if (mapState.engine === 'leaflet') {
        const map = window.L.map(el, { zoomControl: true }).setView([DARJEELING_CENTER[1], DARJEELING_CENTER[0]], 13);
        window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '&copy; OpenStreetMap'
        }).addTo(map);
        map.on('click', async (e) => {
            await setBookingPoint(mapState.pickMode, { lng: e.latlng.lng, lat: e.latlng.lat }, true);
            if (mapState.pickMode === 'pickup' && !mapState.drop) setMapPickMode('drop');
        });
        mapState.bookingMap = map;
        setTimeout(() => map.invalidateSize(), 150);
    }
}

function buildStandsMap(containerId, wrapId, center, zoom) {
    const el = document.getElementById(containerId);
    const wrap = document.getElementById(wrapId);
    if (!el || !wrap || !mapState.engine) return null;

    wrap.classList.remove('hidden');
    const stands = DARJEELING_LANDMARKS.filter((l) => l.lat >= 26.98 && l.lat <= 27.08);
    const popupHtmlFor = (s) => `
        <div style="font-family:'Plus Jakarta Sans',sans-serif; min-width:170px; padding:2px;">
            <p style="font-weight:800; font-size:12px; color:#0f172a; margin:0;">${escapeMapHtml(s.name)}</p>
            <p style="font-size:10px; color:#64748b; margin:2px 0 8px;">${escapeMapHtml(s.sub)}</p>
            <div style="display:flex; gap:6px;">
                <button type="button" onclick="window.pickStandForBooking('${s.id}','pickup')" style="flex:1; background:#16a34a; color:#fff; border:none; border-radius:8px; padding:5px 6px; font-size:10px; font-weight:800; cursor:pointer;">Pickup</button>
                <button type="button" onclick="window.pickStandForBooking('${s.id}','drop')" style="flex:1; background:#FFC801; color:#0f172a; border:none; border-radius:8px; padding:5px 6px; font-size:10px; font-weight:800; cursor:pointer;">Drop</button>
            </div>
        </div>
    `;

    if (mapState.engine === 'mapbox') {
        mapboxgl.accessToken = mapState.token;
        const map = new mapboxgl.Map({
            container: el,
            style: 'mapbox://styles/mapbox/streets-v12',
            center,
            zoom,
            attributionControl: true
        });
        map.addControl(new mapboxgl.NavigationControl({ showCompass: false }), 'top-right');
        stands.forEach((s) => {
            const pin = makePinEl(s.isOffice ? '#0f172a' : '#FFC801', s.isOffice ? '★' : '●');
            if (!s.isOffice) {
                pin.style.width = '22px';
                pin.style.height = '22px';
                pin.style.fontSize = '9px';
            }
            pin.style.cursor = 'pointer';
            new mapboxgl.Marker({ element: pin })
                .setLngLat([s.lng, s.lat])
                .setPopup(new mapboxgl.Popup({ offset: 18 }).setHTML(popupHtmlFor(s)))
                .addTo(map);
        });
        return map;
    }

    if (mapState.engine === 'leaflet') {
        const map = window.L.map(el, { zoomControl: true }).setView([center[1], center[0]], Math.round(zoom));
        window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '&copy; OpenStreetMap'
        }).addTo(map);
        stands.forEach((s) => {
            const icon = makeLeafletIcon(
                s.isOffice ? '#0f172a' : '#FFC801',
                s.isOffice ? '★' : '●',
                s.isOffice ? 28 : 22,
                s.isOffice ? 11 : 9
            );
            window.L.marker([s.lat, s.lng], { icon })
                .bindPopup(popupHtmlFor(s))
                .addTo(map);
        });
        setTimeout(() => map.invalidateSize(), 150);
        return map;
    }

    return null;
}

function pickStandForBooking(standId, kind) {
    const stand = DARJEELING_LANDMARKS.find((s) => s.id === standId);
    if (!stand) return;
    if (typeof window.switchPage === 'function') window.switchPage('home');
    setTimeout(() => {
        setBookingPoint(kind, { lng: stand.lng, lat: stand.lat, label: stand.name }, false);
        setMapPickMode(kind === 'pickup' ? 'drop' : 'pickup');
        if (typeof window.scrollToBooking === 'function') window.scrollToBooking();
        notifyMap(`${kind === 'pickup' ? 'Pickup' : 'Drop'}: ${stand.name}`);
    }, 350);
}

async function syncMapFromBookingInputs() {
    if (!mapState.engine) return;
    const pText = (document.getElementById('pickup-loc')?.value || '').trim();
    const dText = (document.getElementById('drop-loc')?.value || '').trim();
    const [p, d] = await Promise.all([
        pText ? forwardGeocodeOne(pText) : Promise.resolve(null),
        dText ? forwardGeocodeOne(dText) : Promise.resolve(null)
    ]);
    if (p) mapState.pickup = p;
    if (d) mapState.drop = d;
    if (mapState.bookingMap) {
        resizeMapInstance(mapState.bookingMap);
        updateMarkersAndRoute();
    }
}

function refreshMapsOnPageChange(pageId) {
    if (!mapState.engine) return;
    setTimeout(() => {
        if (pageId === 'home') {
            initBookingMap();
            resizeMapInstance(mapState.bookingMap);
        } else if (pageId === 'hyperlocal') {
            if (!mapState.standsMap) {
                mapState.standsMap = buildStandsMap('stands-map', 'stands-map-wrap', DARJEELING_CENTER, 13);
            } else {
                resizeMapInstance(mapState.standsMap);
            }
        } else if (pageId === 'help') {
            if (!mapState.helpMap) {
                mapState.helpMap = buildStandsMap('help-office-map', 'help-office-map-wrap', DARJEELING_CENTER, 14);
            } else {
                resizeMapInstance(mapState.helpMap);
            }
        }
    }, 180);
}

function getBookingRouteSummary() {
    return mapState.routeInfo ? { ...mapState.routeInfo } : null;
}

function getBookingCoords() {
    return {
        pickupLat: mapState.pickup ? mapState.pickup.lat : null,
        pickupLng: mapState.pickup ? mapState.pickup.lng : null,
        dropLat: mapState.drop ? mapState.drop.lat : null,
        dropLng: mapState.drop ? mapState.drop.lng : null
    };
}

const trackingState = {
    map: null,
    engine: null,
    pickupMarker: null,
    dropMarker: null,
    driverMarker: null,
    routeLayer: null,
    fittedOnce: false,
    lastRouteKey: ''
};

async function drawTrackingRoute(fromCoords, toCoords) {
    if (!trackingState.map || !fromCoords || !toCoords) return;
    const key = `${fromCoords.lat.toFixed(3)},${fromCoords.lng.toFixed(3)}->${toCoords.lat.toFixed(3)},${toCoords.lng.toFixed(3)}`;
    if (key === trackingState.lastRouteKey) return;
    trackingState.lastRouteKey = key;

    try {
        let coords = null;
        if (mapState.engine === 'mapbox' && mapState.token) {
            const url = `https://api.mapbox.com/directions/v5/mapbox/driving/${fromCoords.lng},${fromCoords.lat};${toCoords.lng},${toCoords.lat}?geometries=geojson&access_token=${encodeURIComponent(mapState.token)}`;
            const res = await fetch(url);
            if (res.ok) {
                const json = await res.json();
                coords = json.routes?.[0]?.geometry?.coordinates || null;
            }
        } else {
            const url = `https://router.project-osrm.org/route/v1/driving/${fromCoords.lng},${fromCoords.lat};${toCoords.lng},${toCoords.lat}?overview=full&geometries=geojson`;
            const res = await fetch(url);
            if (res.ok) {
                const json = await res.json();
                coords = json.routes?.[0]?.geometry?.coordinates || null;
            }
        }
        if (!coords || coords.length < 2) return;

        if (trackingState.engine === 'mapbox') {
            const geojson = { type: 'Feature', geometry: { type: 'LineString', coordinates: coords } };
            if (trackingState.map.getSource('trk-route')) {
                trackingState.map.getSource('trk-route').setData(geojson);
            } else {
                trackingState.map.addSource('trk-route', { type: 'geojson', data: geojson });
                trackingState.map.addLayer({
                    id: 'trk-route-line',
                    type: 'line',
                    source: 'trk-route',
                    layout: { 'line-join': 'round', 'line-cap': 'round' },
                    paint: { 'line-color': '#0f172a', 'line-width': 4 }
                });
            }
        } else if (trackingState.engine === 'leaflet' && window.L) {
            if (trackingState.routeLayer) trackingState.map.removeLayer(trackingState.routeLayer);
            const latLngs = coords.map(([lng, lat]) => [lat, lng]);
            trackingState.routeLayer = window.L.polyline(latLngs, { color: '#0f172a', weight: 4, opacity: 0.85 }).addTo(trackingState.map);
        }
    } catch {
        // Silently keep markers visible even if routing service is busy
    }
}

function makeCabPinHtml(heading) {
    const rot = Number.isFinite(Number(heading)) ? `transform:rotate(${Number(heading)}deg);` : '';
    return `<div style="
        width:36px; height:36px; border-radius:9999px;
        background:#FFC801; border:3px solid #0f172a;
        box-shadow:0 8px 18px rgba(15,23,42,0.45);
        display:flex; align-items:center; justify-content:center;
        font-size:17px; ${rot}
    ">🚕</div>`;
}

function updateTrackingMap({ pickupLat, pickupLng, dropLat, dropLng, driverLat, driverLng, driverHeading, status }) {
    const wrap = document.getElementById('tracking-map-wrap');
    const el = document.getElementById('tracking-map');
    if (!wrap || !el) return;

    const hasPickup = Number.isFinite(Number(pickupLat)) && Number.isFinite(Number(pickupLng));
    const hasDrop = Number.isFinite(Number(dropLat)) && Number.isFinite(Number(dropLng));
    const hasDriver = Number.isFinite(Number(driverLat)) && Number.isFinite(Number(driverLng));
    if (!hasPickup && !hasDrop && !hasDriver) {
        wrap.classList.add('hidden');
        return;
    }
    wrap.classList.remove('hidden');

    const engine = (mapState.engine === 'mapbox' && window.mapboxgl) ? 'mapbox' : (window.L ? 'leaflet' : null);
    if (!engine) return;

    const center = hasDriver
        ? [Number(driverLng), Number(driverLat)]
        : (hasPickup ? [Number(pickupLng), Number(pickupLat)] : DARJEELING_CENTER);

    if (!trackingState.map || el.dataset.ready !== '1') {
        el.innerHTML = '';
        trackingState.engine = engine;
        trackingState.fittedOnce = false;
        trackingState.lastRouteKey = '';
        if (engine === 'mapbox') {
            trackingState.map = new window.mapboxgl.Map({
                container: el,
                style: 'mapbox://styles/mapbox/streets-v12',
                center,
                zoom: 13
            });
        } else {
            trackingState.map = window.L.map(el, { zoomControl: false }).setView([center[1], center[0]], 13);
            window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
                maxZoom: 18,
                attribution: '© OpenStreetMap'
            }).addTo(trackingState.map);
        }
        el.dataset.ready = '1';
        setTimeout(() => {
            if (engine === 'mapbox') trackingState.map?.resize();
            else trackingState.map?.invalidateSize();
        }, 120);
    }

    const setOrMoveMarker = (key, lat, lng, html, size = 28) => {
        if (trackingState.engine === 'mapbox') {
            if (!trackingState[key]) {
                const holder = document.createElement('div');
                holder.innerHTML = html;
                trackingState[key] = new window.mapboxgl.Marker({ element: holder.firstElementChild })
                    .setLngLat([lng, lat])
                    .addTo(trackingState.map);
            } else {
                trackingState[key].setLngLat([lng, lat]);
            }
        } else if (window.L) {
            const icon = window.L.divIcon({ className: '', html, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
            if (!trackingState[key]) {
                trackingState[key] = window.L.marker([lat, lng], { icon }).addTo(trackingState.map);
            } else {
                trackingState[key].setLatLng([lat, lng]);
                trackingState[key].setIcon(icon);
            }
        }
    };

    const points = [];
    if (hasPickup) {
        setOrMoveMarker('pickupMarker', Number(pickupLat), Number(pickupLng), makePinHtml('#16a34a', 'P'));
        points.push([Number(pickupLat), Number(pickupLng)]);
    }
    if (hasDrop) {
        setOrMoveMarker('dropMarker', Number(dropLat), Number(dropLng), makePinHtml('#dc2626', 'D'));
        points.push([Number(dropLat), Number(dropLng)]);
    }
    if (hasDriver) {
        setOrMoveMarker('driverMarker', Number(driverLat), Number(driverLng), makeCabPinHtml(driverHeading), 36);
        points.push([Number(driverLat), Number(driverLng)]);
    }

    if (!trackingState.fittedOnce && points.length > 0) {
        trackingState.fittedOnce = true;
        if (points.length >= 2) {
            if (trackingState.engine === 'mapbox') {
                const bounds = new window.mapboxgl.LngLatBounds();
                points.forEach(([la, ln]) => bounds.extend([ln, la]));
                trackingState.map.fitBounds(bounds, { padding: 48, maxZoom: 15 });
            } else {
                trackingState.map.fitBounds(points, { padding: [36, 36], maxZoom: 15 });
            }
        } else if (trackingState.engine === 'mapbox') {
            trackingState.map.setCenter([points[0][1], points[0][0]]);
        } else {
            trackingState.map.setView(points[0], 14);
        }
    }

    if (hasDriver && status === 'in_progress' && hasDrop) {
        drawTrackingRoute({ lat: Number(driverLat), lng: Number(driverLng) }, { lat: Number(dropLat), lng: Number(dropLng) });
    } else if (hasDriver && hasPickup) {
        drawTrackingRoute({ lat: Number(driverLat), lng: Number(driverLng) }, { lat: Number(pickupLat), lng: Number(pickupLng) });
    } else if (hasPickup && hasDrop) {
        drawTrackingRoute({ lat: Number(pickupLat), lng: Number(pickupLng) }, { lat: Number(dropLat), lng: Number(dropLng) });
    }
}

function showMapPendingNotices() {
    ['booking-map-pending', 'stands-map-pending', 'help-office-map-pending'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.classList.remove('hidden');
    });
}

async function initMapbox() {
    attachAutocomplete('pickup');
    attachAutocomplete('drop');

    try {
        const res = await fetch('./api/settings/public', { cache: 'no-store' });
        const data = res.ok ? await res.json() : {};
        mapState.token = String(data.mapboxPublicToken || '').trim();
    } catch {
        mapState.token = '';
    }

    if (mapState.token && window.mapboxgl) {
        mapState.engine = 'mapbox';
    } else if (window.L) {
        mapState.engine = 'leaflet';
    } else {
        mapState.engine = null;
        showMapPendingNotices();
        return;
    }

    ['booking-map-pending', 'stands-map-pending', 'help-office-map-pending'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.classList.add('hidden');
    });

    initBookingMap();
    const activePage = document.querySelector('.page-active')?.id?.replace('page-', '') || 'home';
    if (activePage !== 'home') refreshMapsOnPageChange(activePage);
}

// Expose globally
window.setMapPickMode = setMapPickMode;
window.useCurrentLocationForPickup = useCurrentLocationForPickup;
window.swapBookingPoints = swapBookingPoints;
window.pickStandForBooking = pickStandForBooking;
window.syncMapFromBookingInputs = syncMapFromBookingInputs;
window.refreshMapsOnPageChange = refreshMapsOnPageChange;
window.getBookingRouteSummary = getBookingRouteSummary;
window.getBookingCoords = getBookingCoords;
window.updateTrackingMap = updateTrackingMap;

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initMapbox);
} else {
    initMapbox();
}
