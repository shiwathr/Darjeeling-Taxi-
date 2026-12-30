import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js';
import {
    getAuth,
    GoogleAuthProvider,
    signInWithPopup,
    signOut,
    onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js';
import {
    getFirestore,
    collection,
    doc,
    setDoc,
    updateDoc,
    onSnapshot,
    query,
    where,
    serverTimestamp
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js';

const SUPER_ADMIN_EMAIL = 'shiwathr@gmail.com';
const WHATSAPP_NUMBER = '918918843345';

const VEHICLE_TYPES = [
    'Hatchback (WagonR / Alto / Celerio)',
    'Sedan (Dzire / Etios / Amaze)',
    'SUV (Innova / Xylo / Bolero)',
    'Luxury SUV (Innova Crysta / Hycross)',
    'Sumo / Bolero Gold (Hill Special)',
    'Bike / Scooter'
];

const EXP_OPTIONS = [
    'Less than 2 Years',
    '2–5 Years',
    '5–10 Years',
    '10+ Years'
];

const ALLOWED_SERVICES = [
    'Sightseeing',
    'Airport / NJP Transfers',
    'Hyperlocal',
    'Outstation'
];

const TRIP_STATUSES = [
    { value: 'open', label: 'Open' },
    { value: 'assigned', label: 'Assigned' },
    { value: 'accepted', label: 'Accepted' },
    { value: 'driver_arriving', label: 'Driver Arriving' },
    { value: 'in_progress', label: 'In Progress' },
    { value: 'completed', label: 'Completed' },
    { value: 'cancelled', label: 'Cancelled' }
];

// Normalize 127.0.0.1 -> localhost so Firebase Auth pre-authorized domain matches
const standaloneUrl = new URL(window.location.href);
if (standaloneUrl.hostname === '127.0.0.1') {
    standaloneUrl.hostname = 'localhost';
    window.location.replace(standaloneUrl.toString());
}

const state = {
    auth: null,
    db: null,
    user: null,
    driverProfile: null,
    driverTrips: [],
    driverDocuments: [],
    pendingDocUpload: null,
    driverSummary: { tripsCompleted: 0, activeTrips: 0, totalEarnings: 0, reviewCount: 0, avgRating: 0, reviews: [] },
    driverTab: 'overview',
    varaAvailable: [],
    varaMine: [],
    varaVerified: false,
    myTripFilter: 'all',
    publicDrivers: [],
    selectedDriverId: null,
    selectedRating: 5,
    allDrivers: [],
    allTrips: [],
    allBookings: [],
    allReviews: [],
    allActivities: [],
    adminStats: {},
    pricing: null,
    catalog: null,
    settings: {
        bookingWhatsAppMode: 'company',
        companyWhatsApp: WHATSAPP_NUMBER,
        heroMedia: { type: 'default', url: '', youtubeId: '' }
    },
    adminHeroDraftType: 'default',
    heroYouTubeMuted: true,
    adminTab: 'bookings',
    bookingFilter: 'all',
    driverFilter: 'all',
    tripFilter: 'all',
    unsubs: [],
    editingDriverProfile: false
};

function notify(message, type = 'info') {
    if (typeof window.showToast === 'function') {
        window.showToast(message, type);
    } else {
        console.log(`[${type}] ${message}`);
    }
}

function escapeHtml(val) {
    return String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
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

function initialsFor(name) {
    return String(name || 'D').trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase() || 'D';
}

function isSafePhotoSrc(url) {
    if (!url || typeof url !== 'string') return false;
    return /^https:\/\/.+/i.test(url) || /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(url);
}

function driverAvatarHtml(d, sizeCls = 'w-14 h-14 rounded-2xl', textCls = 'text-lg') {
    const initials = initialsFor(d?.name);
    if (isSafePhotoSrc(d?.photoUrl)) {
        return `<img src="${escapeHtml(d.photoUrl)}" alt="${escapeHtml(d?.name || 'Driver')}" class="${sizeCls} shrink-0 object-cover border border-slate-200 bg-slate-900">`;
    }
    return `<div class="${sizeCls} shrink-0 bg-slate-900 text-yellow-brand flex items-center justify-center ${textCls} font-black">${escapeHtml(initials)}</div>`;
}

function renderPhotoPreview(prefix, photoUrl, fallbackName = 'DP') {
    const preview = document.getElementById(`${prefix}-photo-preview`);
    const hidden = document.getElementById(`${prefix}-photo-url`);
    if (hidden) hidden.value = isSafePhotoSrc(photoUrl) ? photoUrl : '';
    if (!preview) return;
    if (isSafePhotoSrc(photoUrl)) {
        preview.innerHTML = `<img src="${escapeHtml(photoUrl)}" alt="Driver DP" class="w-full h-full object-cover">`;
    } else {
        preview.textContent = fallbackName ? initialsFor(fallbackName) : 'DP';
    }
}

function compressDriverImage(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Could not read file'));
        reader.onload = () => {
            const img = new Image();
            img.onerror = () => reject(new Error('Invalid image file'));
            img.onload = () => {
                const size = 240;
                const canvas = document.createElement('canvas');
                canvas.width = size;
                canvas.height = size;
                const ctx = canvas.getContext('2d');
                const minSide = Math.min(img.width, img.height);
                const sx = (img.width - minSide) / 2;
                const sy = (img.height - minSide) / 2;
                ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
                let out = canvas.toDataURL('image/jpeg', 0.82);
                if (out.length > 75000) out = canvas.toDataURL('image/jpeg', 0.65);
                if (out.length > 78000) out = canvas.toDataURL('image/jpeg', 0.48);
                resolve(out);
            };
            img.src = String(reader.result || '');
        };
        reader.readAsDataURL(file);
    });
}

async function handleDriverPhotoFile(event, prefix) {
    const file = event?.target?.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
        notify('Please choose an image file (JPG/PNG/WebP)', 'error');
        return;
    }
    try {
        const dataUrl = await compressDriverImage(file);
        if (dataUrl.length > 80000) {
            notify('Image is too large even after compression. Try a smaller photo.', 'error');
            return;
        }
        renderPhotoPreview(prefix, dataUrl);
        notify('Photo ready!');
    } catch {
        notify('Could not process this image', 'error');
    }
}

function clearDriverPhoto(prefix) {
    const fileInput = document.getElementById(`${prefix}-photo-file`);
    if (fileInput) fileInput.value = '';
    const nameInput = document.getElementById(`${prefix}-name`);
    renderPhotoPreview(prefix, '', nameInput?.value || 'DP');
}

function isSuperAdmin(user) {
    return Boolean(user && (user.email || '').toLowerCase() === SUPER_ADMIN_EMAIL && user.emailVerified === true);
}

function formatTimestamp(val) {
    if (!val) return '';
    try {
        const d = typeof val === 'string' ? new Date(val) : (typeof val.toDate === 'function' ? val.toDate() : new Date(val));
        if (Number.isNaN(d.getTime())) return '';
        return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
    } catch {
        return '';
    }
}

function starsHtml(rating, sizeCls = 'w-3.5 h-3.5') {
    const n = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
    let out = '';
    for (let i = 1; i <= 5; i += 1) {
        out += `<i data-lucide="star" class="${sizeCls} ${i <= n ? 'fill-yellow-400 text-yellow-400' : 'text-slate-200'}"></i>`;
    }
    return out;
}

function handleFirestoreError(error, operationType, path) {
    const u = state.auth?.currentUser;
    const errInfo = {
        error: error instanceof Error ? error.message : String(error),
        operationType,
        path,
        authInfo: {
            userId: u?.uid ?? null,
            email: u?.email ?? null,
            emailVerified: u?.emailVerified ?? null,
            isAnonymous: u?.isAnonymous ?? null,
            tenantId: u?.tenantId ?? null,
            providerInfo: u?.providerData?.map((p) => ({
                providerId: p.providerId,
                email: p.email
            })) || []
        }
    };
    console.error('Firestore Error: ', JSON.stringify(errInfo));
    notify(error?.code === 'permission-denied' ? 'Access denied for this action' : 'Could not sync data. Please retry.', 'error');
    throw new Error(JSON.stringify(errInfo));
}

async function authApi(path, { method = 'GET', body } = {}) {
    if (!state.auth?.currentUser) throw new Error('Not signed in');
    const token = await state.auth.currentUser.getIdToken();
    const res = await fetch(path, {
        method,
        headers: {
            'Authorization': `Bearer ${token}`,
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const msg = data.error || `Request failed (${res.status})`;
        notify(msg, 'error');
        throw new Error(msg);
    }
    return data;
}

function clearSubscriptions() {
    state.unsubs.forEach((fn) => {
        try { fn(); } catch { /* noop */ }
    });
    state.unsubs = [];
}

function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
        window.lucide.createIcons();
    }
}

function showPopupFallback() {
    const href = standaloneUrl.toString();
    document.querySelectorAll('.auth-fallback-box').forEach((box) => {
        box.classList.remove('hidden');
        const link = box.querySelector('a');
        if (link) link.href = href;
    });
}

function hidePopupFallback() {
    document.querySelectorAll('.auth-fallback-box').forEach((box) => {
        box.classList.add('hidden');
    });
}

function statusBadgeMeta(status) {
    switch (status) {
        case 'verified':
            return { label: 'Verified Driver', cls: 'bg-green-100 text-green-800 border-green-200', icon: 'shield-check' };
        case 'rejected':
            return { label: 'Needs Update', cls: 'bg-red-100 text-red-800 border-red-200', icon: 'alert-circle' };
        default:
            return { label: 'Pending Review', cls: 'bg-amber-100 text-amber-800 border-amber-200', icon: 'clock' };
    }
}

function bookingBadgeMeta(status) {
    switch (status) {
        case 'open_bhara': return { label: 'Open Bhara', cls: 'bg-yellow-brand/30 text-yellow-900' };
        case 'confirmed': return { label: 'Confirmed', cls: 'bg-blue-100 text-blue-800' };
        case 'accepted': return { label: 'Accepted', cls: 'bg-indigo-100 text-indigo-800' };
        case 'assigned': return { label: 'Assigned', cls: 'bg-sky-100 text-sky-800' };
        case 'driver_arriving': return { label: 'Arriving', cls: 'bg-purple-100 text-purple-800' };
        case 'in_progress': return { label: 'In Progress', cls: 'bg-amber-100 text-amber-800' };
        case 'converted': return { label: 'Trip Created', cls: 'bg-green-100 text-green-800' };
        case 'completed': return { label: 'Completed', cls: 'bg-green-100 text-green-800' };
        case 'cancelled': return { label: 'Cancelled', cls: 'bg-red-100 text-red-800' };
        case 'rejected': return { label: 'Rejected', cls: 'bg-red-100 text-red-800' };
        default: return { label: 'Pending', cls: 'bg-amber-100 text-amber-800' };
    }
}

function tripStatusBadge(status) {
    switch (status) {
        case 'open': return { label: 'Open', cls: 'bg-slate-100 text-slate-700' };
        case 'assigned': return { label: 'Assigned', cls: 'bg-blue-100 text-blue-800' };
        case 'accepted': return { label: 'Accepted', cls: 'bg-indigo-100 text-indigo-800' };
        case 'driver_arriving': return { label: 'Driver Arriving', cls: 'bg-purple-100 text-purple-800' };
        case 'in_progress': return { label: 'In Progress', cls: 'bg-amber-100 text-amber-800' };
        case 'completed': return { label: 'Completed', cls: 'bg-green-100 text-green-800' };
        case 'cancelled': return { label: 'Cancelled', cls: 'bg-red-100 text-red-800' };
        default: return { label: status || 'Open', cls: 'bg-slate-100 text-slate-700' };
    }
}

function availabilityBadgeMeta(avail) {
    switch (avail) {
        case 'busy': return { label: 'Busy / On Trip', cls: 'bg-amber-100 text-amber-800' };
        case 'offline': return { label: 'Offline', cls: 'bg-slate-200 text-slate-600' };
        default: return { label: 'Available', cls: 'bg-green-100 text-green-800' };
    }
}

function sortTripsDesc(list) {
    return [...list].sort((a, b) => `${b.tripDate || ''} ${b.tripTime || ''}`.localeCompare(`${a.tripDate || ''} ${a.tripTime || ''}`));
}

function driverSelectOptionsHtml(selectedId = '') {
    return `<option value="">Unassigned (Open Trip)</option>` + state.allDrivers.map((d) => {
        const tag = d.verificationStatus === 'verified' ? '✓ Verified' : d.verificationStatus === 'pending' ? 'Pending' : 'Rejected';
        return `<option value="${escapeHtml(d.id)}" ${selectedId === d.id ? 'selected' : ''}>[${tag}] ${escapeHtml(d.name)} — ${escapeHtml(d.plate)}</option>`;
    }).join('');
}

function renderSidebarAuthState() {
    const userBox = document.getElementById('sidebar-auth-summary');
    const adminBtn = document.getElementById('sidebar-admin-btn');
    const user = state.user;

    if (adminBtn) adminBtn.classList.toggle('hidden', !isSuperAdmin(user));
    if (!userBox) return;

    if (!user) {
        userBox.classList.add('hidden');
        userBox.innerHTML = '';
        return;
    }

    const roleLabel = isSuperAdmin(user) ? 'Owner / Super Admin' : 'Driver Account';
    const initials = (user.displayName || user.email || 'U').trim().charAt(0).toUpperCase();
    userBox.classList.remove('hidden');
    userBox.innerHTML = `
        <div class="flex items-center gap-3">
            <div class="w-9 h-9 rounded-full bg-slate-900 text-yellow-brand flex items-center justify-center text-xs font-black shrink-0">${escapeHtml(initials)}</div>
            <div class="min-w-0 flex-1">
                <p class="text-xs font-black text-slate-900 truncate">${escapeHtml(user.displayName || 'Account')}</p>
                <p class="text-[10px] font-bold text-slate-400 uppercase tracking-wide">${escapeHtml(roleLabel)}</p>
            </div>
        </div>
    `;
}

function whatsappTargetForDriver(driver) {
    const companyPhone = state.settings?.companyWhatsApp || WHATSAPP_NUMBER;
    if (
        state.settings?.bookingWhatsAppMode === 'driver'
        && driver
        && /^91[6-9]\d{9}$/.test(String(driver.whatsappNumber || ''))
    ) {
        return { phone: String(driver.whatsappNumber), isDirect: true };
    }
    return { phone: companyPhone, isDirect: false };
}

function resolveHomeBookingWhatsApp(driverId) {
    const driver = state.publicDrivers.find((d) => d.id === driverId);
    const { phone, isDirect } = whatsappTargetForDriver(driver);
    return { phone, isDirect, driverName: driver ? driver.name : '' };
}

function renderHomePreferredDriverSelect() {
    const wrap = document.getElementById('cust-driver-wrap');
    const select = document.getElementById('cust-driver');
    if (!wrap || !select) return;

    const directMode = state.settings?.bookingWhatsAppMode === 'driver';
    const eligible = state.publicDrivers.filter((d) => /^91[6-9]\d{9}$/.test(String(d.whatsappNumber || '')));

    if (!directMode || eligible.length === 0) {
        wrap.classList.add('hidden');
        select.value = '';
        return;
    }

    const prev = select.value;
    wrap.classList.remove('hidden');
    select.innerHTML = `<option value="">Any Available Cab (Company Dispatch)</option>` + eligible.map((d) => (
        `<option value="${escapeHtml(d.id)}" ${prev === d.id ? 'selected' : ''}>${escapeHtml(d.name)} — ${escapeHtml(d.vehicleType)}</option>`
    )).join('');
}

// --- PUBLIC VERIFIED DRIVERS & PROFILES ---
async function loadPublicDrivers() {
    const listEl = document.getElementById('public-drivers-list');
    try {
        const res = await fetch('./api/drivers', { cache: 'no-store' });
        if (!res.ok) throw new Error('Failed to fetch drivers');
        const data = await res.json();
        state.publicDrivers = data.drivers || [];
        state.settings = {
            bookingWhatsAppMode: data.bookingWhatsAppMode === 'driver' ? 'driver' : 'company',
            companyWhatsApp: data.companyWhatsApp || WHATSAPP_NUMBER,
            heroMedia: data.heroMedia || { type: 'default', url: '', youtubeId: '' }
        };
        applyHeroMedia();
        updateHomeDriversSubtitle();
        renderHomePreferredDriverSelect();
        renderAdminWhatsAppToggle();
        renderAdminHeroMediaControls();
        renderHyperlocalDriversList();
        if (listEl) renderPublicDriversList();
    } catch (err) {
        console.warn('Public drivers load skipped:', err);
        if (listEl && state.publicDrivers.length === 0) {
            listEl.innerHTML = `<div class="bg-white rounded-[2rem] border border-gray-100 p-6 text-center card-shadow"><p class="text-sm font-bold text-slate-700">Could not load drivers right now.</p></div>`;
        }
        const hlListEl = document.getElementById('hyperlocal-drivers-list');
        if (hlListEl && state.publicDrivers.length === 0) {
            hlListEl.innerHTML = `<div class="bg-white rounded-[2rem] border border-gray-100 p-6 text-center card-shadow"><p class="text-sm font-bold text-slate-700">Could not load drivers right now.</p></div>`;
        }
    }
}

function renderHyperlocalDriversList() {
    const container = document.getElementById('hyperlocal-drivers-list');
    const countEl = document.getElementById('hyperlocal-drivers-count');
    if (!container) return;

    const hlDrivers = state.publicDrivers.filter((d) => Array.isArray(d.services) && d.services.includes('Hyperlocal'));
    if (countEl) {
        countEl.textContent = hlDrivers.length > 0 ? `${hlDrivers.length} Available` : '0 Tagged';
        countEl.className = hlDrivers.length > 0
            ? 'px-2 py-0.5 rounded-full bg-green-100 text-green-800 text-[9px] font-black uppercase'
            : 'px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[9px] font-black uppercase';
    }

    if (hlDrivers.length === 0) {
        container.innerHTML = `
            <div class="bg-white rounded-[2rem] border border-gray-100 p-6 text-center card-shadow space-y-3">
                <div class="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                    <i data-lucide="car-front" class="w-6 h-6"></i>
                </div>
                <div>
                    <p class="text-sm font-black text-slate-800">No Hyperlocal drivers tagged yet</p>
                    <p class="text-xs text-slate-500 mt-1 leading-relaxed">Book through dispatch anytime or browse all verified drivers for town drops.</p>
                </div>
                <div class="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <a href="./drivers" class="px-4 py-2.5 rounded-xl bg-slate-900 text-yellow-brand text-[10px] font-black uppercase tracking-wider tap-scale">All Verified Drivers</a>
                    <button type="button" onclick="bookService('Mall Road / Town Drop', 'Current Location')" class="px-4 py-2.5 rounded-xl bg-yellow-brand text-black text-[10px] font-black uppercase tracking-wider tap-scale">Book via Dispatch</button>
                </div>
            </div>
        `;
        refreshIcons();
        return;
    }

    container.innerHTML = hlDrivers.map((d) => {
        const ratingText = d.reviewCount > 0 ? `${d.avgRating.toFixed(1)} (${d.reviewCount})` : 'New';
        const target = whatsappTargetForDriver(d);
        const bookMsg = encodeURIComponent(`*HYPERLOCAL RIDE REQUEST*\nPreferred Driver: ${d.name} (${d.vehicleType})\n--------------------------\nHello, I need a quick local ride in Darjeeling town.`);
        return `
            <article class="bg-white rounded-[2rem] p-5 card-shadow border border-gray-100 space-y-3.5">
                <div class="flex items-start gap-3.5">
                    ${driverAvatarHtml(d, 'w-12 h-12 rounded-2xl', 'text-base')}
                    <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-1.5 flex-wrap">
                            <h4 class="text-base font-black text-slate-900 truncate">${escapeHtml(d.name)}</h4>
                            <i data-lucide="badge-check" class="w-4 h-4 text-green-600 shrink-0"></i>
                            ${d.username ? `<span class="text-[11px] font-bold text-slate-400 truncate">@${escapeHtml(d.username)}</span>` : ''}
                        </div>
                        <p class="text-[11px] font-semibold text-slate-500 truncate mt-0.5">${escapeHtml(d.vehicleType)}${d.model ? ` • ${escapeHtml(d.model)}` : ''}</p>
                        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5 text-[11px] font-black">
                            <span class="inline-flex items-center gap-1 text-yellow-700"><i data-lucide="star" class="w-3.5 h-3.5 fill-yellow-400 text-yellow-400"></i> ${escapeHtml(ratingText)}</span>
                            <span class="inline-flex items-center gap-1 text-slate-600"><i data-lucide="route" class="w-3.5 h-3.5 text-slate-400"></i> ${escapeHtml(d.tripsCompleted)} trips</span>
                            <span class="inline-flex items-center gap-1 text-slate-500"><i data-lucide="map-pin" class="w-3 h-3 text-green-600"></i> ${escapeHtml(d.base || 'Darjeeling')}</span>
                        </div>
                    </div>
                </div>
                <div class="grid grid-cols-2 gap-2.5">
                    <button type="button" data-hl-view-driver="${escapeHtml(d.id)}" class="hl-open-profile-btn py-2.5 rounded-xl bg-slate-900 text-white text-[10px] font-black uppercase tracking-wider tap-scale flex items-center justify-center gap-1.5">
                        <i data-lucide="star" class="w-3.5 h-3.5 text-yellow-brand"></i> Reviews
                    </button>
                    <a href="https://wa.me/${target.phone}?text=${bookMsg}" target="_blank" rel="noopener noreferrer" title="${target.isDirect ? 'Direct WhatsApp to driver' : 'Book via Darjeeling Taxi Dispatch'}" class="py-2.5 rounded-xl bg-yellow-brand text-black text-[10px] font-black uppercase tracking-wider tap-scale flex items-center justify-center gap-1.5">
                        <i data-lucide="message-circle" class="w-3.5 h-3.5 fill-green-600 text-green-600"></i> ${target.isDirect ? 'Direct Book' : 'Book'}
                    </a>
                </div>
            </article>
        `;
    }).join('');

    container.querySelectorAll('.hl-open-profile-btn').forEach((btn) => {
        btn.addEventListener('click', () => openDriverProfile(btn.dataset.hlViewDriver));
    });
    refreshIcons();
}

function updateHomeDriversSubtitle() {
    const sub = document.getElementById('home-drivers-subtitle');
    if (!sub) return;
    const count = state.publicDrivers.length;
    if (count === 0) {
        sub.textContent = 'View profiles, trips completed & reviews';
        return;
    }
    const totalCompleted = state.publicDrivers.reduce((sum, d) => sum + Number(d.tripsCompleted || 0), 0);
    sub.textContent = `${count} verified driver${count > 1 ? 's' : ''}${totalCompleted > 0 ? ` • ${totalCompleted} trips completed` : ''} • Reviews`;
}

function renderPublicDriversList() {
    const container = document.getElementById('public-drivers-list');
    if (!container) return;

    if (state.publicDrivers.length === 0) {
        container.innerHTML = `
            <div class="bg-white rounded-[2.5rem] border border-gray-100 p-8 text-center card-shadow">
                <div class="w-14 h-14 bg-slate-100 rounded-2xl flex items-center justify-center mx-auto mb-3 text-slate-400">
                    <i data-lucide="users" class="w-7 h-7"></i>
                </div>
                <p class="text-sm font-black text-slate-800">No verified drivers listed yet</p>
                <p class="text-xs text-slate-500 mt-1">Drive in Darjeeling? Join our verified fleet today.</p>
                <button type="button" onclick="switchPage('driver')" class="mt-4 px-5 py-3 rounded-2xl bg-yellow-brand text-black text-xs font-black uppercase tracking-wider tap-scale">Join as a Driver</button>
            </div>
        `;
        refreshIcons();
        return;
    }

    container.innerHTML = state.publicDrivers.map((d) => {
        const ratingText = d.reviewCount > 0 ? `${d.avgRating.toFixed(1)} (${d.reviewCount})` : 'New';
        const services = (d.services || []).slice(0, 3).map((s) => `<span class="px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 text-[9px] font-bold">${escapeHtml(s)}</span>`).join('');
        return `
            <div data-open-driver="${escapeHtml(d.id)}" class="public-driver-card bg-white rounded-[2.5rem] p-5 card-shadow border border-gray-100 tap-scale cursor-pointer space-y-4">
                <div class="flex items-start gap-4">
                    ${driverAvatarHtml(d, 'w-14 h-14 rounded-2xl', 'text-lg')}
                    <div class="flex-1 min-w-0">
                        <div class="flex items-center gap-1.5 flex-wrap">
                            <h3 class="text-base font-black text-slate-900 truncate">${escapeHtml(d.name)}</h3>
                            <i data-lucide="badge-check" class="w-4 h-4 text-green-600 shrink-0"></i>
                            ${d.username ? `<span class="text-[11px] font-bold text-slate-400 truncate">@${escapeHtml(d.username)}</span>` : ''}
                        </div>
                        <p class="text-xs font-semibold text-slate-500 truncate mt-0.5">${escapeHtml(d.vehicleType)}${d.model ? ` • ${escapeHtml(d.model)}` : ''}</p>
                        <div class="flex items-center gap-3 mt-2 text-[11px] font-black text-slate-700">
                            <span class="inline-flex items-center gap-1 text-yellow-700"><i data-lucide="star" class="w-3.5 h-3.5 fill-yellow-400 text-yellow-400"></i> ${escapeHtml(ratingText)}</span>
                            <span class="inline-flex items-center gap-1 text-slate-600"><i data-lucide="route" class="w-3.5 h-3.5 text-slate-400"></i> ${escapeHtml(d.tripsCompleted)} trips</span>
                        </div>
                    </div>
                </div>
                ${d.bio ? `<p class="text-xs text-slate-600 leading-relaxed line-clamp-2">${escapeHtml(d.bio)}</p>` : ''}
                <div class="flex items-center justify-between gap-2">
                    <div class="flex flex-wrap gap-1.5 min-w-0">${services}</div>
                    <span class="shrink-0 inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-slate-900">Profile <i data-lucide="arrow-right" class="w-3.5 h-3.5"></i></span>
                </div>
            </div>
        `;
    }).join('');

    container.querySelectorAll('.public-driver-card').forEach((card) => {
        card.addEventListener('click', () => openDriverProfile(card.dataset.openDriver));
    });
    refreshIcons();
}

async function openDriverProfile(driverId) {
    state.selectedDriverId = driverId;
    state.selectedRating = 5;
    window.switchPage('driver-profile');
    const content = document.getElementById('driver-profile-content');
    if (content) {
        content.innerHTML = `<div class="bg-white rounded-[2.5rem] p-8 text-center card-shadow"><p class="text-xs font-bold text-slate-400 uppercase tracking-wider">Loading profile...</p></div>`;
    }
    try {
        const res = await fetch(`./api/drivers/${encodeURIComponent(driverId)}`, { cache: 'no-store' });
        if (!res.ok) throw new Error('Driver profile unavailable');
        const { driver, reviews, bookingWhatsAppMode, companyWhatsApp } = await res.json();
        if (bookingWhatsAppMode === 'driver' || bookingWhatsAppMode === 'company') {
            state.settings = {
                bookingWhatsAppMode,
                companyWhatsApp: companyWhatsApp || WHATSAPP_NUMBER
            };
        }
        renderDriverProfileDetail(driver, reviews || []);
    } catch (err) {
        console.error(err);
        if (content) {
            content.innerHTML = `<div class="bg-red-50 border border-red-200 rounded-[2rem] p-6 text-center"><p class="text-sm font-bold text-red-800">Driver profile is not available.</p></div>`;
        }
    }
}

function renderDriverProfileDetail(d, reviews) {
    const content = document.getElementById('driver-profile-content');
    if (!content) return;

    const admin = isSuperAdmin(state.user);
    const serviceChips = (d.services || []).map((s) => `<span class="px-3 py-1.5 rounded-full bg-yellow-50 text-yellow-800 border border-yellow-200 text-[10px] font-black">${escapeHtml(s)}</span>`).join('');

    const reviewsHtml = reviews.length === 0
        ? `<div class="bg-slate-50 rounded-2xl p-5 text-center"><p class="text-xs font-bold text-slate-500">No guest reviews yet. Be the first to review ${escapeHtml(d.name)}!</p></div>`
        : reviews.map((r) => `
            <div class="bg-slate-50 rounded-2xl p-4 space-y-2 border border-slate-100">
                <div class="flex items-start justify-between gap-2">
                    <div>
                        <div class="flex items-center gap-0.5">${starsHtml(r.rating, 'w-3.5 h-3.5')}</div>
                        <p class="text-xs font-black text-slate-900 mt-1">${escapeHtml(r.reviewerName)}</p>
                    </div>
                    <div class="text-right">
                        <p class="text-[10px] font-semibold text-slate-400">${escapeHtml(formatTimestamp(r.createdAt))}</p>
                        ${admin ? `<button type="button" data-del-profile-review="${escapeHtml(r.id)}" class="profile-del-review text-[10px] font-bold text-red-600 mt-0.5">Delete</button>` : ''}
                    </div>
                </div>
                ${r.tripType ? `<span class="inline-block px-2 py-0.5 rounded-full bg-white border border-slate-200 text-[9px] font-bold text-slate-600">${escapeHtml(r.tripType)}</span>` : ''}
                <p class="text-xs text-slate-700 leading-relaxed">${escapeHtml(r.comment)}</p>
            </div>
        `).join('');

    const avatarHtml = isSafePhotoSrc(d.photoUrl)
        ? `<img src="${escapeHtml(d.photoUrl)}" alt="${escapeHtml(d.name)}" class="w-16 h-16 shrink-0 rounded-[1.25rem] object-cover border-2 border-yellow-brand shadow-lg">`
        : `<div class="w-16 h-16 shrink-0 rounded-[1.25rem] bg-yellow-brand text-black flex items-center justify-center text-xl font-black shadow-lg">${escapeHtml(initialsFor(d.name))}</div>`;

    content.innerHTML = `
        <!-- Hero Profile Card -->
        <div class="bg-slate-900 text-white rounded-[2.5rem] p-7 card-shadow relative overflow-hidden">
            <div class="absolute -right-8 -top-8 w-36 h-36 bg-yellow-brand/15 rounded-full pointer-events-none"></div>
            <div class="relative z-10">
                <div class="flex items-center gap-4">
                    ${avatarHtml}
                    <div class="min-w-0">
                        <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-green-500/20 text-green-300 text-[9px] font-black uppercase tracking-wider">
                            <i data-lucide="badge-check" class="w-3 h-3"></i> Verified Partner
                        </span>
                        <h2 class="text-2xl font-black mt-1 truncate">${escapeHtml(d.name)}</h2>
                        <p class="text-xs text-slate-400 truncate">${d.username ? `<span class="text-yellow-brand font-bold">@${escapeHtml(d.username)}</span> • ` : ''}${escapeHtml(d.base || 'Darjeeling')}</p>
                    </div>
                </div>

                <div class="grid grid-cols-3 gap-2.5 mt-6">
                    <div class="bg-white/5 border border-white/10 rounded-2xl p-3 text-center">
                        <p class="text-lg font-black text-yellow-brand">${escapeHtml(d.tripsCompleted)}</p>
                        <p class="text-[8px] font-black uppercase tracking-wider text-slate-300">Trips Done</p>
                    </div>
                    <div class="bg-white/5 border border-white/10 rounded-2xl p-3 text-center">
                        <p class="text-lg font-black text-yellow-brand">${d.reviewCount > 0 ? `${escapeHtml(d.avgRating.toFixed(1))}★` : 'New'}</p>
                        <p class="text-[8px] font-black uppercase tracking-wider text-slate-300">${escapeHtml(d.reviewCount)} Review${d.reviewCount === 1 ? '' : 's'}</p>
                    </div>
                    <div class="bg-white/5 border border-white/10 rounded-2xl p-3 text-center">
                        <p class="text-xs font-black text-white mt-1 leading-tight">${escapeHtml(d.exp || 'Pro')}</p>
                        <p class="text-[8px] font-black uppercase tracking-wider text-slate-300 mt-1">Experience</p>
                    </div>
                </div>

                <button type="button" id="book-with-driver-btn" class="mt-5 w-full bg-yellow-brand text-black py-4 rounded-2xl font-black text-xs uppercase tracking-widest shadow-lg tap-scale flex items-center justify-center gap-2">
                    <i data-lucide="message-circle" class="w-4 h-4 fill-green-600 text-green-600"></i> Book With ${escapeHtml(d.name)}
                </button>
                <p class="text-[10px] text-center text-slate-400 font-semibold mt-2">${whatsappTargetForDriver(d).isDirect ? 'Direct WhatsApp to driver' : 'Sent via Darjeeling Taxi Dispatch'}</p>
            </div>
        </div>

        <!-- Driver Info Card -->
        <div class="bg-white rounded-[2.5rem] p-6 card-shadow border border-gray-100 space-y-4">
            <h3 class="font-black text-lg text-slate-900">Driver Info</h3>
            ${d.bio ? `<p class="text-sm text-slate-600 leading-relaxed">${escapeHtml(d.bio)}</p>` : ''}
            <div class="space-y-2.5 text-xs text-slate-700">
                <div class="flex items-center gap-3"><i data-lucide="car-front" class="w-4 h-4 text-slate-400 shrink-0"></i><span><strong>Vehicle:</strong> ${escapeHtml(d.vehicleType)}${d.model ? ` (${escapeHtml(d.model)})` : ''}</span></div>
                <div class="flex items-center gap-3"><i data-lucide="map-pin" class="w-4 h-4 text-green-500 shrink-0"></i><span><strong>Base Stand:</strong> ${escapeHtml(d.base)}</span></div>
                ${d.languages ? `<div class="flex items-center gap-3"><i data-lucide="globe" class="w-4 h-4 text-blue-500 shrink-0"></i><span><strong>Languages:</strong> ${escapeHtml(d.languages)}</span></div>` : ''}
            </div>
            ${serviceChips ? `<div class="flex flex-wrap gap-1.5 pt-1">${serviceChips}</div>` : ''}
        </div>

        <!-- Guest Reviews & Write Review -->
        <div class="bg-white rounded-[2.5rem] p-6 card-shadow border border-gray-100 space-y-5">
            <div class="flex items-center justify-between">
                <h3 class="font-black text-lg text-slate-900">Guest Reviews</h3>
                <span class="text-xs font-black text-slate-500">${escapeHtml(d.reviewCount)} total</span>
            </div>

            <form id="driver-review-form" class="bg-slate-50 rounded-2xl p-4 space-y-3 border border-slate-100">
                <p class="text-xs font-black text-slate-800">Rate your ride with ${escapeHtml(d.name)}</p>
                <div class="flex items-center gap-1.5" id="review-star-picker">
                    ${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-star="${n}" aria-label="Rate ${n} stars" class="star-pick-btn p-1 tap-scale"><i data-lucide="star" class="w-6 h-6 fill-yellow-400 text-yellow-400"></i></button>`).join('')}
                </div>
                <input type="text" id="rev-name" maxlength="60" placeholder="Your Name *" class="form-input bg-white w-full px-4 py-3 rounded-xl text-xs font-semibold outline-none">
                <input type="text" id="rev-trip-type" maxlength="60" placeholder="Trip taken (e.g. Tiger Hill Tour, Optional)" class="form-input bg-white w-full px-4 py-3 rounded-xl text-xs font-semibold outline-none">
                <textarea id="rev-comment" rows="2" maxlength="400" placeholder="Share your experience *" class="form-input bg-white w-full px-4 py-3 rounded-xl text-xs font-semibold outline-none resize-none"></textarea>
                <button type="submit" class="w-full bg-slate-900 text-yellow-brand py-3 rounded-xl text-xs font-black uppercase tracking-wider tap-scale">Post Review</button>
            </form>

            <div class="space-y-3">${reviewsHtml}</div>
        </div>
    `;

    document.getElementById('book-with-driver-btn')?.addEventListener('click', () => {
        const target = whatsappTargetForDriver(d);
        const msg = `*TAXI BOOKING REQUEST*\nPreferred Driver: ${d.name} (${d.vehicleType})\n--------------------------\nHello, I would like to book a ride with ${d.name}.`;
        window.open(`https://wa.me/${target.phone}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer');
    });

    const starBtns = content.querySelectorAll('.star-pick-btn');
    const paintStars = (val) => {
        state.selectedRating = val;
        starBtns.forEach((b) => {
            const sv = Number(b.dataset.star);
            const icon = b.querySelector('svg');
            if (icon) {
                icon.classList.toggle('fill-yellow-400', sv <= val);
                icon.classList.toggle('text-yellow-400', sv <= val);
                icon.classList.toggle('text-slate-300', sv > val);
            }
        });
    };
    starBtns.forEach((b) => b.addEventListener('click', () => paintStars(Number(b.dataset.star))));

    document.getElementById('driver-review-form')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        const reviewerName = document.getElementById('rev-name').value.trim();
        const tripType = document.getElementById('rev-trip-type').value.trim();
        const comment = document.getElementById('rev-comment').value.trim();
        if (reviewerName.length < 2 || comment.length < 2) {
            notify('Enter your name and a short review comment', 'error');
            return;
        }
        try {
            const res = await fetch(`./api/drivers/${encodeURIComponent(d.id)}/reviews`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reviewerName, rating: state.selectedRating, comment, tripType })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                notify(data.error || 'Could not post review', 'error');
                return;
            }
            notify('Thank you for your review!');
            await openDriverProfile(d.id);
            loadPublicDrivers();
        } catch {
            notify('Network error posting review', 'error');
        }
    });

    content.querySelectorAll('.profile-del-review').forEach((btn) => {
        btn.addEventListener('click', async () => {
            try {
                await authApi(`/api/admin/reviews/${encodeURIComponent(btn.dataset.delProfileReview)}`, { method: 'DELETE' });
                notify('Review removed');
                await openDriverProfile(d.id);
                refreshAdminOverview();
            } catch { /* toasted */ }
        });
    });

    refreshIcons();
}

// --- DRIVER PORTAL ---
function populateDriverForm(profile, user) {
    const set = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
    if (profile) {
        set('drv-name', profile.name || '');
        set('drv-username', profile.username || '');
        set('drv-phone', profile.phone || '');
        set('drv-vehicle-type', profile.vehicleType || '');
        set('drv-plate', profile.plate || '');
        set('drv-exp', profile.exp || '');
        set('drv-model', profile.model || '');
        set('drv-license', profile.license || '');
        set('drv-base', profile.base || '');
        set('drv-languages', profile.languages || '');
        set('drv-bio', profile.bio || '');
        set('drv-capacity', profile.vehicleCapacity || '');
        set('drv-rc-expiry', profile.rcExpiry || '');
        set('drv-insurance-expiry', profile.insuranceExpiry || '');
        set('drv-permit-expiry', profile.permitExpiry || '');
        renderPhotoPreview('drv', profile.photoUrl || '', profile.name || 'DP');
        const termsEl = document.getElementById('drv-terms');
        if (termsEl) termsEl.checked = true;
        const selected = new Set(Array.isArray(profile.services) ? profile.services : []);
        document.querySelectorAll('#drv-services .service-chip').forEach((btn) => {
            const active = selected.has(btn.dataset.service);
            btn.classList.toggle('active', active);
            const icon = btn.querySelector('svg');
            if (icon) icon.style.opacity = active ? '1' : '0.25';
        });
    } else if (user) {
        const nameEl = document.getElementById('drv-name');
        if (nameEl && !nameEl.value) nameEl.value = user.displayName || '';
        const usernameEl = document.getElementById('drv-username');
        if (usernameEl && !usernameEl.value && user.displayName) {
            const suggested = normalizeUsername(user.displayName);
            if (suggested.length >= 3) usernameEl.value = suggested;
        }
        const photoHidden = document.getElementById('drv-photo-url');
        if (photoHidden && !photoHidden.value) {
            renderPhotoPreview('drv', user.photoURL || '', user.displayName || 'DP');
        }
    }
}

async function refreshDriverSummary() {
    if (!state.auth?.currentUser) return;
    try {
        const data = await authApi('/api/driver/summary');
        state.driverSummary = data;
        renderDriverPortal();
    } catch (err) {
        console.warn('Driver summary unavailable:', err);
    }
}

function setMyTripFilter(filter) {
    state.myTripFilter = filter;
    renderDriverPortal();
}

function updateBottomNavMode() {
    const guestBar = document.getElementById('bottom-tab-bar-guest');
    const driverBar = document.getElementById('bottom-tab-bar-driver');
    const isDriverLoggedIn = Boolean(state.user);
    if (guestBar) guestBar.classList.toggle('hidden', isDriverLoggedIn && Boolean(driverBar));
    if (driverBar) {
        driverBar.classList.toggle('hidden', !isDriverLoggedIn);
        if (isDriverLoggedIn) {
            const activePage = document.getElementById('page-home')
                ? (document.querySelector('.page-active')?.id?.replace('page-', '') || 'home')
                : 'driver';
            syncDriverBottomBarActive(activePage);
        }
    }
    refreshIcons();
}

function syncDriverBottomBarActive(pageId) {
    const tabs = ['overview', 'trips', 'vara', 'reviews', 'profile'];
    const activeTab = (pageId === 'driver' || !document.getElementById('page-home')) ? (state.driverTab || 'overview') : null;
    tabs.forEach((t) => {
        const el = document.getElementById(`drv-nav-${t}`);
        if (!el) return;
        const isActive = activeTab === t;
        el.classList.toggle('text-yellow-brand', isActive);
        el.classList.toggle('text-slate-400', !isActive);
    });
}

function openDriverDashboardTab(tab) {
    state.driverTab = tab || 'overview';
    if (document.getElementById('page-home') && typeof window.switchPage === 'function') {
        window.switchPage('driver');
    } else {
        syncDriverBottomBarActive('driver');
    }
    renderDriverPortal();
    if (state.driverTab === 'vara' && state.driverProfile?.verificationStatus === 'verified') {
        refreshDriverVara();
    }
}

function switchDriverTab(tab) {
    state.driverTab = tab;
    renderDriverPortal();
    syncDriverBottomBarActive('driver');
    if (tab === 'vara' && state.driverProfile?.verificationStatus === 'verified') {
        refreshDriverVara();
    }
}

async function copyDriverProfileLink(profile) {
    const handle = profile?.username || profile?.id || state.user?.uid;
    if (!handle) return;
    const shareUrl = `${window.location.origin}/drivers?u=${encodeURIComponent(handle)}`;
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(shareUrl);
            notify('Profile link copied!');
        } else {
            notify(shareUrl);
        }
    } catch {
        notify(shareUrl);
    }
}

const seenBharaIds = new Set();
const seenBharaFares = new Map();
let varaInitialLoadDone = false;

function playBharaChime() {
    try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        const ctx = new Ctx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(784, ctx.currentTime);
        osc.frequency.setValueAtTime(988, ctx.currentTime + 0.14);
        gain.gain.setValueAtTime(0.08, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.45);
    } catch { /* autoplay blocked before user gesture */ }
}

function showVaraAlertBanner(item, { boosted = false } = {}) {
    const banner = document.getElementById('vara-alert-banner');
    if (!banner || !item) return;
    const distLabel = Number.isFinite(Number(item.distanceFromDriverKm)) ? `${item.distanceFromDriverKm} km away • ` : '';
    const fareNum = Number(item.fare || 0);
    const titleEl = document.getElementById('vara-alert-title');
    if (titleEl) {
        titleEl.textContent = boosted
            ? `Fare Boosted! ₹${fareNum.toLocaleString('en-IN')}`
            : (item.nearby ? 'Nearby Bhara Alert!' : 'New Open Bhara!');
    }
    const boostSuffix = Number(item.fareBoostTotal || 0) > 0
        ? ` (+₹${Number(item.fareBoostTotal).toLocaleString('en-IN')} boost)`
        : '';
    document.getElementById('vara-alert-route').textContent = `${item.pickup} → ${item.drop}`;
    document.getElementById('vara-alert-meta').textContent = `${distLabel}₹${fareNum.toLocaleString('en-IN')}${boostSuffix} • ${item.tripDate} ${item.tripTime}`;
    const btn = document.getElementById('vara-alert-claim-btn');
    if (btn) {
        btn.onclick = () => {
            dismissVaraAlert();
            claimVaraOffer(item.source, item.id);
        };
    }
    banner.classList.remove('hidden');
    playBharaChime();
    if ('Notification' in window && Notification.permission === 'granted') {
        try {
            new Notification(boosted ? `Fare Boosted to ₹${fareNum}!` : 'New Darjeeling Taxi Bhara', {
                body: `${distLabel}${item.pickup} → ${item.drop} (₹${fareNum}${boostSuffix})`
            });
        } catch { /* ignore */ }
    }
}

function dismissVaraAlert() {
    document.getElementById('vara-alert-banner')?.classList.add('hidden');
}

async function refreshDriverVara() {
    if (!state.auth?.currentUser) return;
    try {
        const data = await authApi('/api/driver/vara');
        state.varaVerified = Boolean(data.verified);
        const list = data.availableVara || [];
        state.varaAvailable = list;
        state.varaMine = data.myOfferedVara || [];

        if (state.varaVerified && state.driverProfile?.availability !== 'offline') {
            const fresh = [];
            const boosted = [];
            list.forEach((v) => {
                if (v.isMine) return;
                const key = `${v.source}:${v.id}`;
                const fareVal = Number(v.fare || 0);
                if (!seenBharaIds.has(key)) {
                    fresh.push(v);
                } else if (seenBharaFares.has(key) && fareVal > seenBharaFares.get(key)) {
                    boosted.push(v);
                }
            });
            if (varaInitialLoadDone && boosted.length > 0) {
                const top = boosted.sort((a, b) => Number(b.fareBoostTotal || 0) - Number(a.fareBoostTotal || 0))[0];
                showVaraAlertBanner(top, { boosted: true });
            } else if (varaInitialLoadDone && fresh.length > 0) {
                const best = fresh.find((v) => v.source === 'booking' && v.nearby)
                    || fresh.find((v) => v.nearby)
                    || fresh.find((v) => v.source === 'booking')
                    || fresh[0];
                showVaraAlertBanner(best);
            }
            list.forEach((v) => {
                const key = `${v.source}:${v.id}`;
                seenBharaIds.add(key);
                seenBharaFares.set(key, Number(v.fare || 0));
            });
            varaInitialLoadDone = true;
        }

        renderDriverVaraBoard();
        renderDriverPortalVaraBadges();
    } catch (err) {
        console.warn('Vara board unavailable:', err);
    }
}

function renderDriverPortalVaraBadges() {
    const badge = document.getElementById('drv-vara-badge');
    const bottomBadge = document.getElementById('bottom-vara-badge');
    const quickSub = document.getElementById('driver-quick-vara-sub');
    const openCount = (state.varaAvailable || []).filter((v) => !v.isMine).length;
    const nearbyCount = (state.varaAvailable || []).filter((v) => !v.isMine && v.nearby).length;
    if (badge) {
        badge.textContent = String(openCount);
        badge.classList.toggle('hidden', openCount === 0);
    }
    if (bottomBadge) {
        bottomBadge.textContent = String(openCount);
        bottomBadge.classList.toggle('hidden', openCount === 0);
    }
    if (quickSub) {
        quickSub.textContent = openCount > 0
            ? `${openCount} open bhara${nearbyCount > 0 ? ` (${nearbyCount} nearby)` : ''} • tap to claim`
            : 'Claim nearby open bhara or offer extra vara';
    }
}

function renderDriverVaraBoard() {
    const availEl = document.getElementById('driver-vara-available');
    const mineEl = document.getElementById('driver-vara-mine');
    if (!availEl || !mineEl) return;

    if (state.driverProfile?.verificationStatus !== 'verified') {
        availEl.innerHTML = `
            <div class="bg-amber-50 border border-amber-200 rounded-[2rem] p-6 text-center space-y-2">
                <i data-lucide="shield-alert" class="w-8 h-8 text-amber-600 mx-auto"></i>
                <p class="text-sm font-black text-amber-900">Verification Required for Open Bhara</p>
                <p class="text-xs text-amber-800 leading-relaxed">Once the owner verifies your account, you receive nearby open bhara requests and can claim or share extra vara.</p>
            </div>
        `;
        mineEl.innerHTML = '';
        refreshIcons();
        return;
    }

    const list = state.varaAvailable || [];
    if (list.length === 0) {
        availEl.innerHTML = `
            <div class="bg-white rounded-[2rem] border border-gray-100 p-6 text-center card-shadow">
                <i data-lucide="repeat" class="w-8 h-8 text-slate-300 mx-auto mb-2"></i>
                <p class="text-sm font-bold text-slate-700">No open bhara right now</p>
                <p class="text-xs text-slate-400 mt-1">New customer ride requests near your location appear here automatically.</p>
            </div>
        `;
    } else {
        availEl.innerHTML = `
            <div class="flex items-center justify-between px-1">
                <h4 class="text-xs font-black uppercase tracking-wider text-slate-500">Open Bhara (${list.length}) • Closest First</h4>
            </div>
        ` + list.map((v) => {
            const isBooking = v.source === 'booking';
            const badgeCls = isBooking
                ? 'bg-green-100 text-green-800'
                : (v.source === 'trip' ? 'bg-blue-100 text-blue-800' : 'bg-amber-100 text-amber-800');
            const sourceLabel = isBooking
                ? `Customer Bhara${v.bookingRef ? ` • ${escapeHtml(v.bookingRef)}` : ''}`
                : (v.source === 'trip' ? 'Dispatch Vara' : `From ${escapeHtml(v.offeredByName)}`);
            const distText = Number.isFinite(Number(v.distanceFromDriverKm))
                ? `${v.distanceFromDriverKm} km away`
                : '';
            const boostTotal = Number(v.fareBoostTotal || 0);
            const origFare = Number(v.originalFare || 0);
            const boostBadge = boostTotal > 0
                ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-orange-500 text-white">🔥 Boosted +₹${escapeHtml(boostTotal.toLocaleString('en-IN'))}${origFare > 0 && origFare < Number(v.fare || 0) ? ` (was ₹${escapeHtml(origFare.toLocaleString('en-IN'))})` : ''}</span>`
                : '';
            return `
            <div class="bg-white rounded-[2rem] border ${boostTotal > 0 ? 'border-orange-400 ring-2 ring-orange-200' : (v.nearby && isBooking ? 'border-yellow-400 ring-2 ring-yellow-brand/30' : 'border-gray-100')} p-5 card-shadow space-y-3">
                <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0">
                        <div class="flex flex-wrap gap-1">
                            <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider ${badgeCls}">${sourceLabel}</span>
                            ${distText ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider ${v.nearby ? 'bg-slate-900 text-yellow-brand' : 'bg-slate-100 text-slate-500'}">${v.nearby ? 'Nearby • ' : ''}${escapeHtml(distText)}</span>` : ''}
                            ${boostBadge}
                        </div>
                        <h4 class="text-sm font-black text-slate-900 mt-2">${escapeHtml(v.pickup)} → ${escapeHtml(v.drop)}</h4>
                        <p class="text-[11px] font-bold text-slate-500 mt-0.5">${escapeHtml(v.tripDate)} at ${escapeHtml(v.tripTime)}${isBooking ? ` • ${escapeHtml(v.passengers || 2)} pax, ${escapeHtml(v.luggage ?? 1)} bags` : ''}</p>
                    </div>
                    <div class="text-right shrink-0">
                        <p class="text-base font-black text-slate-900">₹${escapeHtml(Number(v.fare || 0).toLocaleString('en-IN'))}</p>
                        <p class="text-[10px] font-bold text-slate-400">${escapeHtml(v.vehicleType || 'Any Cab')}</p>
                    </div>
                </div>
                ${v.notes ? `<p class="text-xs text-slate-600 bg-slate-50 rounded-xl p-3">${escapeHtml(v.notes)}</p>` : ''}
                ${v.isMine
                    ? `<span class="inline-block px-3 py-1.5 rounded-xl bg-slate-100 text-slate-500 text-[10px] font-black uppercase tracking-wider">Your Open Offer</span>`
                    : `<button type="button" data-claim-src="${escapeHtml(v.source)}" data-claim-id="${escapeHtml(v.id)}" class="vara-claim-btn w-full py-3 rounded-xl bg-yellow-brand text-black text-xs font-black uppercase tracking-widest tap-scale shadow-md">${isBooking ? 'Claim This Bhara' : 'Claim This Vara'}</button>`}
            </div>
        `;
        }).join('');

        availEl.querySelectorAll('.vara-claim-btn').forEach((btn) => {
            btn.addEventListener('click', () => claimVaraOffer(btn.dataset.claimSrc, btn.dataset.claimId));
        });
    }

    const mine = state.varaMine || [];
    if (mine.length === 0) {
        mineEl.innerHTML = '';
    } else {
        mineEl.innerHTML = `
            <div class="flex items-center justify-between px-1 pt-2">
                <h4 class="text-xs font-black uppercase tracking-wider text-slate-500">Vara You Offered (${mine.length})</h4>
            </div>
        ` + mine.map((v) => {
            const boostTotal = Number(v.fareBoostTotal || 0);
            return `
            <div class="bg-white rounded-2xl border border-gray-100 p-4 card-shadow space-y-2.5">
                <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0">
                        <div class="flex flex-wrap gap-1 items-center">
                            <span class="inline-block px-2 py-0.5 rounded-full text-[9px] font-black uppercase ${v.status === 'claimed' ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800'}">
                                ${v.status === 'claimed' ? `Claimed by ${escapeHtml(v.claimedByDriverName || 'Driver')}` : 'Open'}
                            </span>
                            ${boostTotal > 0 ? `<span class="inline-block px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-orange-500 text-white">+₹${escapeHtml(boostTotal.toLocaleString('en-IN'))} Boosted</span>` : ''}
                        </div>
                        <p class="text-xs font-black text-slate-900 mt-1.5">${escapeHtml(v.pickup)} → ${escapeHtml(v.drop)}</p>
                        <p class="text-[10px] font-semibold text-slate-500">${escapeHtml(v.tripDate)} at ${escapeHtml(v.tripTime)} • ₹${escapeHtml(Number(v.fare || 0).toLocaleString('en-IN'))}</p>
                    </div>
                    ${v.status === 'open' ? `<button type="button" data-cancel-vara="${escapeHtml(v.id)}" class="vara-cancel-btn text-[10px] font-bold text-red-600 px-2 py-1">Cancel</button>` : ''}
                </div>
                ${v.status === 'open' ? `
                <div class="flex items-center gap-1.5 pt-1 border-t border-slate-100">
                    <span class="text-[9px] font-black uppercase text-slate-400 mr-auto">Offer More:</span>
                    <button type="button" data-boost-vara="${escapeHtml(v.id)}" data-boost-amt="100" class="vara-boost-btn px-2.5 py-1.5 rounded-lg bg-yellow-brand text-black text-[10px] font-black tap-scale">+₹100</button>
                    <button type="button" data-boost-vara="${escapeHtml(v.id)}" data-boost-amt="200" class="vara-boost-btn px-2.5 py-1.5 rounded-lg bg-yellow-brand text-black text-[10px] font-black tap-scale">+₹200</button>
                    <button type="button" data-boost-vara="${escapeHtml(v.id)}" data-boost-custom="1" class="vara-boost-btn px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-[10px] font-black tap-scale">Custom</button>
                </div>` : ''}
            </div>
        `;
        }).join('');

        mineEl.querySelectorAll('.vara-cancel-btn').forEach((btn) => {
            btn.addEventListener('click', () => cancelMyVara(btn.dataset.cancelVara));
        });
        mineEl.querySelectorAll('.vara-boost-btn').forEach((btn) => {
            btn.addEventListener('click', () => boostMyVara(btn.dataset.boostVara, Number(btn.dataset.boostAmt || 0), btn.dataset.boostCustom === '1'));
        });
    }

    refreshIcons();
}

async function submitDriverVara(event) {
    event.preventDefault();
    if (state.driverProfile?.verificationStatus !== 'verified') {
        notify('Only verified drivers can offer extra vara.', 'error');
        return;
    }
    try {
        await authApi('/api/driver/vara', {
            method: 'POST',
            body: {
                pickup: document.getElementById('vara-pickup').value.trim(),
                drop: document.getElementById('vara-drop').value.trim(),
                tripDate: document.getElementById('vara-date').value,
                tripTime: document.getElementById('vara-time').value,
                vehicleType: document.getElementById('vara-vehicle').value,
                fare: Number(document.getElementById('vara-fare').value || 0),
                notes: document.getElementById('vara-notes').value.trim()
            }
        });
        event.target.reset();
        const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
        document.getElementById('vara-date').value = tomorrow.toISOString().split('T')[0];
        document.getElementById('vara-time').value = '09:00';
        notify('Extra vara posted to the board!');
        await refreshDriverVara();
    } catch { /* toasted */ }
}

async function claimVaraOffer(source, id) {
    try {
        await authApi(`/api/driver/vara/${encodeURIComponent(source)}/${encodeURIComponent(id)}/claim`, {
            method: 'POST'
        });
        notify('Vara claimed! Added to Your Trips.');
        state.driverTab = 'trips';
        await Promise.all([refreshDriverVara(), refreshDriverSummary()]);
        renderDriverPortal();
    } catch { /* toasted */ }
}

async function cancelMyVara(id) {
    try {
        await authApi(`/api/driver/vara/${encodeURIComponent(id)}`, { method: 'DELETE' });
        notify('Vara offer cancelled');
        await refreshDriverVara();
    } catch { /* toasted */ }
}

function renderDriverPortal() {
    const authGate = document.getElementById('driver-auth-gate');
    const portalBody = document.getElementById('driver-portal-body');
    const tabsBar = document.getElementById('driver-dashboard-tabs');
    const accountBar = document.getElementById('driver-account-bar');
    const statusCard = document.getElementById('driver-status-card');
    const quickVaraBanner = document.getElementById('driver-quick-vara-banner');
    const tripsSection = document.getElementById('driver-trips-section');
    const tripsList = document.getElementById('driver-trips-list');
    const reviewsSection = document.getElementById('driver-reviews-section');
    const reviewsList = document.getElementById('driver-reviews-list');
    const reviewsPill = document.getElementById('driver-reviews-rating-pill');
    const formCard = document.getElementById('driver-form-card');
    const formHeading = document.getElementById('driver-form-heading');
    const formSubmitLabel = document.getElementById('driver-form-submit-label');
    if (!authGate || !portalBody) return;

    const guestBanner = document.getElementById('driver-guest-banner');
    const user = state.user;
    if (!user) {
        guestBanner?.classList.remove('hidden');
        authGate.classList.remove('hidden');
        portalBody.classList.add('hidden');
        if (window.self !== window.top) showPopupFallback();
        refreshIcons();
        return;
    }

    guestBanner?.classList.add('hidden');
    authGate.classList.add('hidden');
    portalBody.classList.remove('hidden');

    const admin = isSuperAdmin(user);
    const initials = (user.displayName || user.email || 'D').trim().charAt(0).toUpperCase();
    accountBar.innerHTML = `
        <div class="flex items-center justify-between gap-3">
            <div class="flex items-center gap-3 min-w-0">
                ${isSafePhotoSrc(user.photoURL)
                    ? `<img src="${escapeHtml(user.photoURL)}" alt="${escapeHtml(user.displayName || 'Driver')}" class="w-10 h-10 rounded-full object-cover border border-slate-200 shrink-0">`
                    : `<div class="w-10 h-10 rounded-full bg-slate-900 text-yellow-brand flex items-center justify-center text-sm font-black shrink-0">${escapeHtml(initials)}</div>`}
                <div class="min-w-0">
                    <p class="text-sm font-black text-slate-900 truncate">${escapeHtml(user.displayName || 'Driver')}</p>
                    <p class="text-[11px] text-slate-500 truncate">${escapeHtml(user.email || '')}</p>
                </div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
                ${admin ? `<button type="button" onclick="switchPage('admin')" class="px-3 py-2 rounded-xl bg-yellow-brand text-black text-[10px] font-black uppercase tracking-wider tap-scale">Admin</button>` : ''}
                <button type="button" onclick="signOutUser()" class="px-3 py-2 rounded-xl bg-slate-100 text-slate-700 text-[10px] font-black uppercase tracking-wider tap-scale">Sign Out</button>
            </div>
        </div>
    `;

    const profile = state.driverProfile;
    const setTabPanelVisibility = (activeTab) => {
        ['overview', 'trips', 'vara', 'reviews', 'profile'].forEach((t) => {
            const btn = document.getElementById(`drv-tab-${t}`);
            const panel = document.getElementById(`driver-panel-${t}`);
            const isActive = activeTab === t;
            if (btn) {
                btn.className = `${t === 'vara' ? 'relative ' : ''}py-2.5 px-1 rounded-2xl flex flex-col items-center justify-center gap-1 text-[9px] font-black uppercase tracking-tight transition ${isActive ? 'bg-slate-900 text-yellow-brand shadow-md' : 'text-slate-500'}`;
            }
            if (panel) panel.classList.toggle('hidden', !isActive);
        });
    };

    if (!profile) {
        if (tabsBar) tabsBar.classList.add('hidden');
        setTabPanelVisibility('profile');
        statusCard.classList.add('hidden');
        quickVaraBanner?.classList.add('hidden');
        formCard.classList.remove('hidden');
        if (formHeading) formHeading.textContent = 'Complete Driver Registration';
        if (formSubmitLabel) formSubmitLabel.textContent = 'Submit Registration';
        populateDriverForm(null, user);
        refreshIcons();
        return;
    }

    if (tabsBar) tabsBar.classList.remove('hidden');
    setTabPanelVisibility(state.driverTab || 'overview');

    const meta = statusBadgeMeta(profile.verificationStatus);
    const localCompleted = state.driverTrips.filter((t) => t.status === 'completed');
    const tripsCompleted = Math.max(localCompleted.length, Number(state.driverSummary.tripsCompleted || 0));
    const localActive = state.driverTrips.filter((t) => ['assigned', 'accepted', 'in_progress'].includes(t.status)).length;
    const activeTrips = Math.max(localActive, Number(state.driverSummary.activeTrips || 0));
    const localEarnings = localCompleted.reduce((sum, t) => sum + (Number(t.fare) || 0), 0);
    const totalEarnings = Math.max(localEarnings, Number(state.driverSummary.totalEarnings || 0));
    const reviewCount = Number(state.driverSummary.reviewCount || 0);
    const avgRating = Number(state.driverSummary.avgRating || 0);

    const noteHtml = profile.adminNote
        ? `<div class="mt-3 p-3 rounded-xl bg-white/80 border border-slate-200/70 text-xs text-slate-700"><strong class="text-slate-900">Owner note:</strong> ${escapeHtml(profile.adminNote)}</div>`
        : '';

    statusCard.classList.remove('hidden');
    statusCard.innerHTML = `
        <div class="flex items-start justify-between gap-3">
            <div class="flex items-start gap-3.5 min-w-0">
                ${driverAvatarHtml(profile, 'w-14 h-14 rounded-2xl', 'text-lg')}
                <div class="min-w-0">
                    <span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider border ${meta.cls}">
                        <i data-lucide="${meta.icon}" class="w-3.5 h-3.5"></i> ${meta.label}
                    </span>
                    <h4 class="text-lg font-black text-slate-900 mt-2 truncate">${escapeHtml(profile.name)}</h4>
                    ${profile.username ? `<p class="text-xs font-bold text-slate-500 truncate">@${escapeHtml(profile.username)}</p>` : ''}
                    <p class="text-xs font-semibold text-slate-600 mt-0.5">${escapeHtml(profile.plate)} • ${escapeHtml(profile.vehicleType)}</p>
                    <p class="text-[11px] text-slate-500 mt-1">${escapeHtml(profile.base)} • ${escapeHtml(profile.exp)}${profile.languages ? ` • ${escapeHtml(profile.languages)}` : ''}</p>
                    ${profile.bio ? `<p class="text-xs text-slate-600 mt-2 leading-relaxed">${escapeHtml(profile.bio)}</p>` : ''}
                </div>
            </div>
            <button type="button" onclick="toggleDriverEditForm()" class="px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-700 text-[10px] font-black uppercase tracking-wider tap-scale shrink-0">
                Edit
            </button>
        </div>

        <div class="grid grid-cols-4 gap-2 mt-4">
            <div class="bg-green-50 rounded-2xl p-2.5 text-center border border-green-100">
                <p class="text-sm font-black text-green-800 truncate">₹${escapeHtml(totalEarnings.toLocaleString('en-IN'))}</p>
                <p class="text-[8px] font-black uppercase tracking-wider text-green-700/70">Earnings</p>
            </div>
            <div class="bg-blue-50 rounded-2xl p-2.5 text-center border border-blue-100">
                <p class="text-sm font-black text-blue-800">${escapeHtml(activeTrips)}</p>
                <p class="text-[8px] font-black uppercase tracking-wider text-blue-700/70">Active</p>
            </div>
            <div class="bg-slate-50 rounded-2xl p-2.5 text-center">
                <p class="text-sm font-black text-slate-900">${escapeHtml(tripsCompleted)}</p>
                <p class="text-[8px] font-black uppercase tracking-wider text-slate-400">Done</p>
            </div>
            <div class="bg-yellow-50 rounded-2xl p-2.5 text-center">
                <p class="text-sm font-black text-yellow-700">${reviewCount > 0 ? `${escapeHtml(avgRating.toFixed(1))}★` : 'New'}</p>
                <p class="text-[8px] font-black uppercase tracking-wider text-yellow-700/70">Rating</p>
            </div>
        </div>

        ${noteHtml}
        <div class="flex flex-wrap gap-2 mt-4">
            <button type="button" onclick="sendDriverDocsWhatsApp()" class="px-3.5 py-2.5 rounded-xl bg-green-600 text-white text-[11px] font-bold tap-scale inline-flex items-center gap-1.5">
                <i data-lucide="message-circle" class="w-4 h-4"></i> Send Docs
            </button>
            ${profile.verificationStatus === 'verified' ? `
                <button type="button" id="driver-view-public-btn" class="px-3.5 py-2.5 rounded-xl bg-slate-900 text-yellow-brand text-[11px] font-bold tap-scale inline-flex items-center gap-1.5"><i data-lucide="external-link" class="w-4 h-4"></i> Public Profile</button>
                <button type="button" id="driver-copy-link-btn" class="px-3.5 py-2.5 rounded-xl bg-slate-100 text-slate-700 text-[11px] font-bold tap-scale inline-flex items-center gap-1.5"><i data-lucide="share-2" class="w-4 h-4"></i> Share Link</button>
            ` : ''}
        </div>
    `;

    document.getElementById('driver-view-public-btn')?.addEventListener('click', () => openDriverProfile(profile.id || user.uid));
    document.getElementById('driver-copy-link-btn')?.addEventListener('click', () => copyDriverProfileLink(profile));

    if (quickVaraBanner) {
        quickVaraBanner.classList.toggle('hidden', profile.verificationStatus !== 'verified');
    }
    renderDriverPortalVaraBadges();

    formCard.classList.remove('hidden');
    if (formHeading) formHeading.textContent = 'Update Vehicle & Profile';
    if (formSubmitLabel) formSubmitLabel.textContent = 'Save Profile Updates';
    if (state.driverTab === 'profile') populateDriverForm(profile, user);

    // Filter pills for driver's trips
    document.querySelectorAll('.drv-my-trip-filter').forEach((btn) => {
        const active = btn.dataset.filter === state.myTripFilter;
        btn.className = `drv-my-trip-filter px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-wider transition ${active ? 'bg-slate-900 text-yellow-brand' : 'bg-slate-100 text-slate-600'}`;
    });

    tripsSection.classList.remove('hidden');
    const allMyTrips = sortTripsDesc(state.driverTrips);
    const trips = allMyTrips.filter((t) => {
        if (state.myTripFilter === 'active') return ['assigned', 'accepted', 'driver_arriving', 'in_progress'].includes(t.status);
        if (state.myTripFilter === 'completed') return t.status === 'completed';
        return true;
    });

    if (trips.length === 0) {
        tripsList.innerHTML = `
            <div class="bg-white rounded-[2rem] border border-gray-100 p-6 text-center card-shadow">
                <i data-lucide="calendar-clock" class="w-8 h-8 text-slate-300 mx-auto mb-2"></i>
                <p class="text-sm font-bold text-slate-700">${state.myTripFilter === 'completed' ? 'No completed trips yet' : 'No trips in this view'}</p>
                <p class="text-xs text-slate-400 mt-1">${profile.verificationStatus === 'verified' ? 'Assigned trips and claimed vara appear here live.' : 'Once verified by the owner, trips can be assigned to you.'}</p>
            </div>
        `;
    } else {
        tripsList.innerHTML = trips.map((t) => {
            const tb = tripStatusBadge(t.status);
            const verified = profile.verificationStatus === 'verified';
            const canAccept = verified && t.status === 'assigned';
            const canArriving = verified && t.status === 'accepted';
            const canStart = verified && (t.status === 'accepted' || t.status === 'driver_arriving');
            const canComplete = verified && t.status === 'in_progress';
            const canCancel = verified && ['assigned', 'accepted', 'driver_arriving'].includes(t.status);
            const guestDigits = String(t.customerPhone || '').replace(/\D/g, '');
            const guestWa = guestDigits.length >= 10 ? `https://wa.me/${guestDigits.length === 10 ? `91${guestDigits}` : guestDigits}` : '';
            return `
                <div class="bg-white rounded-[2rem] border border-gray-100 p-5 card-shadow space-y-3">
                    <div class="flex items-start justify-between gap-2">
                        <div>
                            <span class="inline-block px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-wider ${tb.cls}">${escapeHtml(tb.label)}</span>
                            ${t.bookingRef ? `<span class="ml-1.5 text-[10px] font-black text-slate-500">${escapeHtml(t.bookingRef)}</span>` : ''}
                            <h4 class="text-sm font-black text-slate-900 mt-2">${escapeHtml(t.pickup)} → ${escapeHtml(t.drop)}</h4>
                            <p class="text-[11px] font-bold text-slate-500 mt-0.5">${escapeHtml(t.tripDate)} at ${escapeHtml(t.tripTime)}</p>
                        </div>
                        <div class="text-right shrink-0">
                            <p class="text-base font-black text-slate-900">₹${escapeHtml(Number(t.fare || 0).toLocaleString('en-IN'))}</p>
                            <p class="text-[10px] font-bold text-slate-400">${escapeHtml(t.vehicleType || 'Any')}</p>
                        </div>
                    </div>
                    <div class="bg-slate-50 rounded-2xl p-3 text-xs space-y-1.5">
                        <p class="font-bold text-slate-800">Guest: ${escapeHtml(t.customerName)}</p>
                        ${t.customerPhone ? `
                            <div class="flex flex-wrap gap-2">
                                <a href="tel:${escapeHtml(t.customerPhone)}" class="inline-flex items-center gap-1 text-blue-600 font-bold"><i data-lucide="phone" class="w-3.5 h-3.5"></i> ${escapeHtml(t.customerPhone)}</a>
                                ${guestWa ? `<a href="${escapeHtml(guestWa)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 text-green-600 font-bold"><i data-lucide="message-circle" class="w-3.5 h-3.5"></i> WhatsApp</a>` : ''}
                            </div>
                        ` : ''}
                        ${t.notes ? `<p class="text-slate-600">${escapeHtml(t.notes)}</p>` : ''}
                        ${t.cancellationReason ? `<p class="text-red-700 font-semibold">Reason: ${escapeHtml(t.cancellationReason)}</p>` : ''}
                    </div>
                    ${(canAccept || canArriving || canStart || canComplete || canCancel) ? `
                        <div class="flex flex-wrap gap-2 pt-1">
                            ${canAccept ? `<button type="button" data-trip-id="${escapeHtml(t.id)}" data-next-status="accepted" class="driver-trip-status-btn flex-1 py-2.5 rounded-xl bg-yellow-brand text-black text-xs font-black uppercase tracking-wider tap-scale">Accept Trip</button>` : ''}
                            ${canArriving ? `<button type="button" data-trip-id="${escapeHtml(t.id)}" data-next-status="driver_arriving" class="driver-trip-status-btn flex-1 py-2.5 rounded-xl bg-purple-600 text-white text-xs font-black uppercase tracking-wider tap-scale">I'm Arriving</button>` : ''}
                            ${canStart ? `<button type="button" data-trip-id="${escapeHtml(t.id)}" data-next-status="in_progress" class="driver-trip-status-btn flex-1 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-black uppercase tracking-wider tap-scale">Start Trip</button>` : ''}
                            ${canComplete ? `<button type="button" data-trip-id="${escapeHtml(t.id)}" data-next-status="completed" class="driver-trip-status-btn flex-1 py-2.5 rounded-xl bg-green-600 text-white text-xs font-black uppercase tracking-wider tap-scale">Mark Completed</button>` : ''}
                            ${canCancel ? `<button type="button" data-trip-id="${escapeHtml(t.id)}" data-next-status="cancelled" class="driver-trip-status-btn px-4 py-2.5 rounded-xl bg-red-50 text-red-700 border border-red-200 text-xs font-bold tap-scale">${t.status === 'assigned' ? 'Decline' : 'Cancel'}</button>` : ''}
                        </div>
                    ` : ''}
                </div>
            `;
        }).join('');

        tripsList.querySelectorAll('.driver-trip-status-btn').forEach((btn) => {
            btn.addEventListener('click', () => updateTripStatusAsDriver(btn.dataset.tripId, btn.dataset.nextStatus));
        });
    }

    renderDriverAvailabilityCard();
    renderDriverDocumentsSection();
    renderDriverVaraBoard();

    // Driver's own reviews
    if (reviewsSection && reviewsList) {
        reviewsSection.classList.remove('hidden');
        if (reviewsPill) reviewsPill.textContent = reviewCount > 0 ? `${avgRating.toFixed(1)}★ (${reviewCount})` : 'New';
        const myReviews = state.driverSummary.reviews || [];
        if (myReviews.length === 0) {
            reviewsList.innerHTML = `<div class="bg-white rounded-[2rem] border border-gray-100 p-5 text-center card-shadow"><p class="text-xs font-bold text-slate-500">No guest reviews yet. Share your Public Profile link with guests after a trip!</p></div>`;
        } else {
            reviewsList.innerHTML = myReviews.map((r) => `
                <div class="bg-white rounded-2xl border border-gray-100 p-4 card-shadow space-y-1.5">
                    <div class="flex items-center justify-between gap-2">
                        <div class="flex items-center gap-0.5">${starsHtml(r.rating, 'w-3.5 h-3.5')}</div>
                        <span class="text-[10px] font-semibold text-slate-400">${escapeHtml(formatTimestamp(r.createdAt))}</span>
                    </div>
                    <p class="text-xs font-black text-slate-900">${escapeHtml(r.reviewerName)}${r.tripType ? ` <span class="font-semibold text-slate-400">• ${escapeHtml(r.tripType)}</span>` : ''}</p>
                    <p class="text-xs text-slate-600 leading-relaxed">${escapeHtml(r.comment)}</p>
                </div>
            `).join('');
        }
    }

    refreshIcons();
}

// --- OWNER / SUPER ADMIN PANEL ---
function renderAdminConsole() {
    const authGate = document.getElementById('admin-auth-gate');
    const deniedCard = document.getElementById('admin-denied-card');
    const adminBody = document.getElementById('admin-body');
    const refreshBtn = document.getElementById('admin-refresh-btn');
    if (!authGate || !deniedCard || !adminBody) return;

    const user = state.user;
    if (!user) {
        authGate.classList.remove('hidden');
        deniedCard.classList.add('hidden');
        adminBody.classList.add('hidden');
        if (refreshBtn) refreshBtn.classList.add('hidden');
        if (window.self !== window.top) showPopupFallback();
        refreshIcons();
        return;
    }

    if (!isSuperAdmin(user)) {
        authGate.classList.add('hidden');
        deniedCard.classList.remove('hidden');
        adminBody.classList.add('hidden');
        if (refreshBtn) refreshBtn.classList.add('hidden');
        const emailEl = document.getElementById('admin-denied-email');
        if (emailEl) emailEl.textContent = user.email || 'this account';
        refreshIcons();
        return;
    }

    authGate.classList.add('hidden');
    deniedCard.classList.add('hidden');
    adminBody.classList.remove('hidden');
    if (refreshBtn) refreshBtn.classList.remove('hidden');

    const setStat = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = String(val); };
    setStat('stat-pending-bookings', state.allBookings.filter((b) => b.status === 'pending' || b.status === 'open_bhara').length);
    setStat('stat-pending-drivers', state.allDrivers.filter((d) => d.verificationStatus === 'pending').length);
    setStat('stat-verified-drivers', state.allDrivers.filter((d) => d.verificationStatus === 'verified').length);
    setStat('stat-active-trips', state.allTrips.filter((t) => ['open', 'assigned', 'accepted', 'driver_arriving', 'in_progress'].includes(t.status)).length);
    const totalRev = state.adminStats?.totalRevenue ?? state.allTrips.filter((t) => t.status === 'completed').reduce((s, t) => s + (Number(t.fare) || 0), 0);
    setStat('stat-total-revenue', `₹${Number(totalRev).toLocaleString('en-IN')}`);
    setStat('stat-available-drivers', state.allDrivers.filter((d) => d.verificationStatus === 'verified' && (d.availability || 'available') === 'available').length);
    setStat('stat-pending-docs', state.adminStats?.pendingDocuments ?? 0);

    ['bookings', 'drivers', 'trips', 'pricing', 'reports', 'reviews', 'activity'].forEach((tab) => {
        const btn = document.getElementById(`admin-tab-${tab}`);
        const panel = document.getElementById(`admin-panel-${tab}`);
        const active = state.adminTab === tab;
        if (btn) btn.className = `flex-1 min-w-[60px] py-2.5 px-2 rounded-2xl text-[10px] font-black uppercase tracking-wide whitespace-nowrap transition ${active ? 'bg-slate-900 text-yellow-brand shadow-md' : 'text-slate-500'}`;
        if (panel) panel.classList.toggle('hidden', !active);
    });

    renderAdminWhatsAppToggle();
    renderAdminOpenBharaBanner();
    renderAdminHeroMediaControls();
    renderAdminBookingsList();
    renderAdminDriversList();
    renderAdminDriverOptions();
    renderAdminTripsList();
    renderAdminPricingEditor();
    renderAdminReviewsList();
    renderAdminActivityList();
    refreshIcons();
}

function renderAdminOpenBharaBanner() {
    const banner = document.getElementById('admin-open-bhara-banner');
    const countEl = document.getElementById('admin-open-bhara-count');
    const listEl = document.getElementById('admin-open-bhara-list');
    if (!banner || !listEl) return;

    const openRequests = state.allBookings.filter((b) => ['open_bhara', 'pending'].includes(b.status) && !b.tripId);
    if (openRequests.length === 0) {
        banner.classList.add('hidden');
        listEl.innerHTML = '';
        return;
    }

    banner.classList.remove('hidden');
    if (countEl) countEl.textContent = String(openRequests.length);

    listEl.innerHTML = openRequests.map((b) => {
        const fareNum = Number(b.estimatedFare || 0);
        const boostTotal = Number(b.fareBoostTotal || 0);
        const origFare = Number(b.originalFare || 0);
        return `
            <div class="bg-white rounded-2xl border border-yellow-300 p-3.5 shadow-sm space-y-2.5">
                <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0">
                        <div class="flex flex-wrap items-center gap-1">
                            <span class="px-2 py-0.5 rounded-full bg-orange-100 text-orange-800 text-[9px] font-black uppercase">${b.status === 'open_bhara' ? 'Open Bhara' : 'Pending'}</span>
                            ${b.bookingRef ? `<span class="text-[10px] font-black text-slate-700">${escapeHtml(b.bookingRef)}</span>` : ''}
                            ${boostTotal > 0 ? `<span class="px-2 py-0.5 rounded-full bg-orange-500 text-white text-[9px] font-black uppercase">+₹${escapeHtml(boostTotal.toLocaleString('en-IN'))} Boosted</span>` : ''}
                        </div>
                        <p class="text-xs font-black text-slate-900 mt-1">${escapeHtml(b.pickup)} → ${escapeHtml(b.drop)}</p>
                        <p class="text-[10px] font-semibold text-slate-500">${escapeHtml(b.rideDate)} • ${escapeHtml(b.rideTime)} • ${escapeHtml(b.customerName || 'Guest')}${b.customerPhone ? ` (${escapeHtml(b.customerPhone)})` : ''}</p>
                    </div>
                    <div class="text-right shrink-0">
                        <p class="text-sm font-black text-slate-900">${fareNum > 0 ? `₹${escapeHtml(fareNum.toLocaleString('en-IN'))}` : 'Quote'}</p>
                        ${boostTotal > 0 && origFare > 0 && origFare < fareNum ? `<p class="text-[9px] font-bold text-slate-400 line-through">₹${escapeHtml(origFare.toLocaleString('en-IN'))}</p>` : ''}
                    </div>
                </div>
                <div class="flex flex-wrap gap-1.5">
                    <button type="button" data-banner-assign="${escapeHtml(b.id)}" class="admin-banner-assign px-3 py-1.5 rounded-xl bg-slate-900 text-yellow-brand text-[10px] font-black uppercase tracking-wider tap-scale">Assign</button>
                    <button type="button" data-banner-boost="${escapeHtml(b.id)}" data-amt="100" class="admin-banner-boost px-2.5 py-1.5 rounded-xl bg-yellow-brand text-black text-[10px] font-black tap-scale">+₹100</button>
                    <button type="button" data-banner-boost="${escapeHtml(b.id)}" data-amt="200" class="admin-banner-boost px-2.5 py-1.5 rounded-xl bg-yellow-brand text-black text-[10px] font-black tap-scale">+₹200</button>
                    <button type="button" data-banner-boost="${escapeHtml(b.id)}" data-amt="500" class="admin-banner-boost px-2.5 py-1.5 rounded-xl bg-yellow-brand text-black text-[10px] font-black tap-scale">+₹500</button>
                    <button type="button" data-banner-boost="${escapeHtml(b.id)}" data-custom="1" class="admin-banner-boost px-2.5 py-1.5 rounded-xl bg-slate-100 text-slate-700 text-[10px] font-black tap-scale">Custom</button>
                </div>
            </div>
        `;
    }).join('');

    listEl.querySelectorAll('.admin-banner-assign').forEach((btn) => {
        btn.addEventListener('click', () => openConvertBookingModal(btn.dataset.bannerAssign));
    });
    listEl.querySelectorAll('.admin-banner-boost').forEach((btn) => {
        btn.addEventListener('click', () => boostAdminBooking(btn.dataset.bannerBoost, Number(btn.dataset.amt || 0), btn.dataset.custom === '1'));
    });
}

function renderAdminWhatsAppToggle() {
    const companyBtn = document.getElementById('wa-mode-company-btn');
    const driverBtn = document.getElementById('wa-mode-driver-btn');
    const badge = document.getElementById('wa-routing-badge');
    const caption = document.getElementById('wa-routing-caption');
    if (!companyBtn || !driverBtn) return;

    const isDriver = state.settings?.bookingWhatsAppMode === 'driver';
    companyBtn.className = `py-2.5 px-3 rounded-xl text-[10px] font-black uppercase tracking-wider transition ${!isDriver ? 'bg-slate-900 text-yellow-brand shadow-sm' : 'bg-slate-100 text-slate-600'}`;
    driverBtn.className = `py-2.5 px-3 rounded-xl text-[10px] font-black uppercase tracking-wider transition ${isDriver ? 'bg-green-600 text-white shadow-sm' : 'bg-slate-100 text-slate-600'}`;

    if (badge) {
        badge.textContent = isDriver ? 'Direct Driver' : 'Company';
        badge.className = `shrink-0 px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-wider ${isDriver ? 'bg-green-100 text-green-800' : 'bg-slate-900 text-yellow-brand'}`;
    }
    if (caption) {
        caption.textContent = isDriver
            ? 'Direct to selected driver (company fallback)'
            : 'Sending bookings to Company (+91 89188 43345)';
    }
}

function renderAdminBookingsList() {
    const container = document.getElementById('admin-bookings-list');
    if (!container) return;

    document.querySelectorAll('.admin-bkg-filter').forEach((btn) => {
        const active = btn.dataset.filter === state.bookingFilter;
        btn.className = `admin-bkg-filter px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-wider whitespace-nowrap transition ${active ? 'bg-slate-900 text-yellow-brand' : 'bg-slate-100 text-slate-600'}`;
    });

    const filtered = state.allBookings.filter((b) => {
        if (state.bookingFilter === 'all') return true;
        if (state.bookingFilter === 'cancelled') return b.status === 'cancelled' || b.status === 'rejected';
        if (state.bookingFilter === 'confirmed') return b.status === 'confirmed' || b.status === 'accepted';
        return b.status === state.bookingFilter;
    });
    if (filtered.length === 0) {
        container.innerHTML = `<div class="bg-white rounded-[2rem] border border-gray-100 p-6 text-center card-shadow"><i data-lucide="inbox" class="w-8 h-8 text-slate-300 mx-auto mb-2"></i><p class="text-sm font-bold text-slate-700">No bookings here yet</p><p class="text-xs text-slate-400 mt-1">Customer bookings submitted on the home page land here automatically.</p></div>`;
        return;
    }

    container.innerHTML = filtered.map((b) => {
        const meta = bookingBadgeMeta(b.status);
        const waDigits = String(b.customerPhone || '').replace(/\D/g, '');
        const waLink = waDigits.length >= 10 ? `https://wa.me/${waDigits.length === 10 ? `91${waDigits}` : waDigits}` : '';
        const catLabel = b.category === 'sightseeing' ? 'Sightseeing' : (b.category === 'local' ? 'Local' : 'Point-to-Point');
        const boostTotal = Number(b.fareBoostTotal || 0);
        const origFare = Number(b.originalFare || 0);
        const canBoost = !b.tripId && ['open_bhara', 'pending', 'confirmed'].includes(b.status);
        return `
            <div class="bg-white rounded-[2rem] border ${b.status === 'open_bhara' ? 'border-yellow-300 ring-1 ring-yellow-brand/30' : 'border-gray-100'} p-5 card-shadow space-y-3">
                <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0">
                        <div class="flex flex-wrap items-center gap-1">
                            <span class="inline-block px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-wider ${meta.cls}">${meta.label}</span>
                            ${b.bookingRef ? `<span class="text-[10px] font-black text-slate-600">${escapeHtml(b.bookingRef)}</span>` : ''}
                            ${boostTotal > 0 ? `<span class="px-2 py-0.5 rounded-full bg-orange-500 text-white text-[9px] font-black uppercase">Boosted +₹${escapeHtml(boostTotal.toLocaleString('en-IN'))}${origFare > 0 && origFare < Number(b.estimatedFare || 0) ? ` (was ₹${escapeHtml(origFare.toLocaleString('en-IN'))})` : ''}</span>` : ''}
                        </div>
                        <h4 class="text-sm font-black text-slate-900 mt-2">${escapeHtml(b.pickup)} → ${escapeHtml(b.drop)}</h4>
                        <p class="text-[11px] font-bold text-slate-500 mt-0.5">${escapeHtml(b.rideDate)} • ${escapeHtml(b.rideTime)} • ${catLabel}</p>
                    </div>
                    <div class="flex gap-1.5 shrink-0">
                        ${b.customerPhone ? `<a href="tel:${escapeHtml(b.customerPhone)}" class="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center tap-scale"><i data-lucide="phone" class="w-4 h-4"></i></a>` : ''}
                        ${waLink ? `<a href="${escapeHtml(waLink)}" target="_blank" rel="noopener noreferrer" class="w-9 h-9 rounded-xl bg-green-100 text-green-700 flex items-center justify-center tap-scale"><i data-lucide="message-circle" class="w-4 h-4"></i></a>` : ''}
                    </div>
                </div>
                <div class="bg-slate-50 rounded-2xl p-3 text-xs space-y-1">
                    <p class="font-bold text-slate-800">Guest: ${escapeHtml(b.customerName)}${b.customerPhone ? ` • ${escapeHtml(b.customerPhone)}` : ''}</p>
                    <p class="text-[11px] text-slate-600">${b.vehicleType ? `${escapeHtml(b.vehicleType)} • ` : ''}${escapeHtml(b.passengers || 2)} guests • ${escapeHtml(b.luggage ?? 1)} bags${b.estimatedFare ? ` • <strong class="text-slate-900">Offer ₹${escapeHtml(Number(b.estimatedFare).toLocaleString('en-IN'))}</strong>` : ''}</p>
                    ${b.assignedDriverName ? `<p class="text-[11px] font-bold text-green-700">Driver: ${escapeHtml(b.assignedDriverName)}</p>` : ''}
                    ${b.notes ? `<p class="text-slate-600">${escapeHtml(b.notes)}</p>` : ''}
                    ${b.cancellationReason ? `<p class="text-red-700 font-semibold">Cancelled (${escapeHtml(b.cancelledBy || 'admin')}): ${escapeHtml(b.cancellationReason)}</p>` : ''}
                    <p class="text-[10px] text-slate-400">${escapeHtml(formatTimestamp(b.createdAt))}</p>
                </div>
                ${canBoost ? `
                <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <span class="text-[9px] font-black uppercase tracking-wider text-slate-400 mr-auto">Offer More:</span>
                    <button type="button" data-boost-bkg="${escapeHtml(b.id)}" data-amt="100" class="admin-bkg-boost px-2.5 py-1.5 rounded-xl bg-yellow-brand text-black text-[10px] font-black tap-scale">+₹100</button>
                    <button type="button" data-boost-bkg="${escapeHtml(b.id)}" data-amt="200" class="admin-bkg-boost px-2.5 py-1.5 rounded-xl bg-yellow-brand text-black text-[10px] font-black tap-scale">+₹200</button>
                    <button type="button" data-boost-bkg="${escapeHtml(b.id)}" data-amt="500" class="admin-bkg-boost px-2.5 py-1.5 rounded-xl bg-yellow-brand text-black text-[10px] font-black tap-scale">+₹500</button>
                    <button type="button" data-boost-bkg="${escapeHtml(b.id)}" data-custom="1" class="admin-bkg-boost px-2.5 py-1.5 rounded-xl bg-slate-100 text-slate-700 text-[10px] font-black tap-scale">Custom</button>
                </div>` : ''}
                <div class="flex flex-wrap gap-2">
                    ${!b.tripId && !['cancelled', 'rejected', 'completed'].includes(b.status) ? `<button type="button" data-convert-bkg="${escapeHtml(b.id)}" class="admin-bkg-convert flex-1 py-2.5 px-3 rounded-xl bg-yellow-brand text-black text-[10px] font-black uppercase tracking-wider tap-scale">Assign / Trip</button>` : ''}
                    ${['pending', 'open_bhara'].includes(b.status) ? `<button type="button" data-status-bkg="${escapeHtml(b.id)}" data-val="confirmed" class="admin-bkg-status px-3 py-2.5 rounded-xl bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-black uppercase tracking-wider tap-scale">Confirm</button>` : ''}
                    ${!['cancelled', 'rejected', 'completed'].includes(b.status) ? `<button type="button" data-status-bkg="${escapeHtml(b.id)}" data-val="cancelled" class="admin-bkg-status px-3 py-2.5 rounded-xl bg-red-50 text-red-700 border border-red-200 text-[10px] font-black uppercase tracking-wider tap-scale">Cancel</button>` : ''}
                    <button type="button" data-del-bkg="${escapeHtml(b.id)}" class="admin-bkg-del text-[10px] font-bold text-slate-400 hover:text-red-600 px-2 py-1 ml-auto">Delete</button>
                </div>
            </div>
        `;
    }).join('');

    container.querySelectorAll('.admin-bkg-boost').forEach((btn) => btn.addEventListener('click', () => boostAdminBooking(btn.dataset.boostBkg, Number(btn.dataset.amt || 0), btn.dataset.custom === '1')));
    container.querySelectorAll('.admin-bkg-convert').forEach((btn) => btn.addEventListener('click', () => openConvertBookingModal(btn.dataset.convertBkg)));
    container.querySelectorAll('.admin-bkg-status').forEach((btn) => btn.addEventListener('click', () => updateBookingStatus(btn.dataset.statusBkg, btn.dataset.val)));
    container.querySelectorAll('.admin-bkg-del').forEach((btn) => btn.addEventListener('click', () => armAndRunDelete(btn, 'Delete', 'Tap again', () => deleteBooking(btn.dataset.delBkg))));
}

function renderAdminDriversList() {
    const container = document.getElementById('admin-drivers-list');
    if (!container) return;

    document.querySelectorAll('.admin-drv-filter').forEach((btn) => {
        const active = btn.dataset.filter === state.driverFilter;
        btn.className = `admin-drv-filter px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-wider transition ${active ? 'bg-slate-900 text-yellow-brand' : 'bg-slate-100 text-slate-600'}`;
    });

    const filtered = state.allDrivers.filter((d) => state.driverFilter === 'all' || d.verificationStatus === state.driverFilter);
    if (filtered.length === 0) {
        container.innerHTML = `<div class="bg-white rounded-[2rem] border border-gray-100 p-6 text-center card-shadow"><i data-lucide="users" class="w-8 h-8 text-slate-300 mx-auto mb-2"></i><p class="text-sm font-bold text-slate-700">No drivers in this view</p><p class="text-xs text-slate-400 mt-1">Registered drivers appear here for verification and editing.</p></div>`;
        return;
    }

    container.innerHTML = filtered.map((d) => {
        const meta = statusBadgeMeta(d.verificationStatus);
        const avail = availabilityBadgeMeta(d.availability);
        const ds = d.docsSummary || { total: 0, approved: 0, pending: 0, rejected: 0 };
        const services = Array.isArray(d.services) ? d.services.join(', ') : '';
        return `
            <div class="bg-white rounded-[2rem] border border-gray-100 p-5 card-shadow space-y-3">
                <div class="flex items-start justify-between gap-2">
                    <div class="flex items-start gap-3 min-w-0">
                        ${driverAvatarHtml(d, 'w-12 h-12 rounded-2xl', 'text-base')}
                        <div class="min-w-0">
                            <div class="flex flex-wrap gap-1">
                                <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider border ${meta.cls}">
                                    <i data-lucide="${meta.icon}" class="w-3 h-3"></i> ${meta.label}
                                </span>
                                <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider ${avail.cls}">${avail.label}</span>
                            </div>
                            <h4 class="text-base font-black text-slate-900 mt-1.5 truncate">${escapeHtml(d.name)}</h4>
                            <p class="text-[11px] text-slate-500 truncate">${d.username ? `<span class="font-bold text-slate-700">@${escapeHtml(d.username)}</span> • ` : ''}${escapeHtml(d.email)}</p>
                        </div>
                    </div>
                    <div class="flex gap-1.5 shrink-0">
                        <button type="button" data-edit-drv="${escapeHtml(d.id)}" aria-label="Edit driver" class="admin-drv-edit w-9 h-9 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center tap-scale"><i data-lucide="pencil" class="w-4 h-4"></i></button>
                        <a href="tel:+91${escapeHtml(d.phone)}" aria-label="Call driver" class="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center tap-scale"><i data-lucide="phone" class="w-4 h-4"></i></a>
                        <a href="https://wa.me/91${escapeHtml(d.phone)}" target="_blank" rel="noopener noreferrer" aria-label="WhatsApp driver" class="w-9 h-9 rounded-xl bg-green-100 text-green-700 flex items-center justify-center tap-scale"><i data-lucide="message-circle" class="w-4 h-4"></i></a>
                    </div>
                </div>

                <div class="grid grid-cols-4 gap-1.5">
                    <div class="bg-slate-50 rounded-xl p-2 text-center">
                        <p class="text-sm font-black text-slate-900">${escapeHtml(d.tripsCompleted || 0)}</p>
                        <p class="text-[8px] font-black uppercase text-slate-400">Trips</p>
                    </div>
                    <div class="bg-yellow-50 rounded-xl p-2 text-center">
                        <p class="text-sm font-black text-yellow-700">${d.reviewCount > 0 ? `${escapeHtml(d.avgRating.toFixed(1))}★` : 'New'}</p>
                        <p class="text-[8px] font-black uppercase text-yellow-700/70">Rating</p>
                    </div>
                    <div class="bg-slate-50 rounded-xl p-2 text-center">
                        <p class="text-sm font-black text-slate-900">${escapeHtml(d.reviewCount || 0)}</p>
                        <p class="text-[8px] font-black uppercase text-slate-400">Reviews</p>
                    </div>
                    <button type="button" data-docs-drv="${escapeHtml(d.id)}" data-docs-name="${escapeHtml(d.name)}" class="admin-drv-docs rounded-xl p-2 text-center tap-scale ${ds.pending > 0 ? 'bg-violet-100 text-violet-800 border border-violet-200' : 'bg-slate-50 text-slate-700'}">
                        <p class="text-sm font-black">${ds.approved}/${ds.total}</p>
                        <p class="text-[8px] font-black uppercase">${ds.pending > 0 ? `${ds.pending} Due` : 'Docs'}</p>
                    </button>
                </div>

                <div class="bg-slate-50 rounded-2xl p-3.5 text-xs space-y-1 text-slate-700">
                    <p><strong class="text-slate-900">${escapeHtml(d.plate)}</strong> • ${escapeHtml(d.vehicleType)}${d.vehicleCapacity ? ` (${escapeHtml(d.vehicleCapacity)} seats)` : ''}</p>
                    ${d.model ? `<p>Model: ${escapeHtml(d.model)}</p>` : ''}
                    <p>Phone: +91 ${escapeHtml(d.phone)} • Exp: ${escapeHtml(d.exp)}</p>
                    ${d.license ? `<p>DL: ${escapeHtml(d.license)}</p>` : ''}
                    ${(d.rcExpiry || d.insuranceExpiry || d.permitExpiry) ? `<p class="text-[11px] text-slate-500">${d.rcExpiry ? `RC: ${escapeHtml(d.rcExpiry)} ` : ''}${d.insuranceExpiry ? `• Ins: ${escapeHtml(d.insuranceExpiry)} ` : ''}${d.permitExpiry ? `• Permit: ${escapeHtml(d.permitExpiry)}` : ''}</p>` : ''}
                    <p>Base: ${escapeHtml(d.base)}</p>
                    ${d.languages ? `<p>Languages: ${escapeHtml(d.languages)}</p>` : ''}
                    ${d.bio ? `<p>Bio: ${escapeHtml(d.bio)}</p>` : ''}
                    ${services ? `<p>Trips: ${escapeHtml(services)}</p>` : ''}
                </div>

                <div>
                    <label class="block text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1">Verification Note</label>
                    <input type="text" maxlength="300" data-note-input="${escapeHtml(d.id)}" value="${escapeHtml(d.adminNote || '')}" placeholder="e.g. Verified DL & RC / Resend clear photo" class="form-input w-full px-4 py-3 rounded-xl text-xs font-semibold outline-none">
                </div>

                <div class="grid grid-cols-3 gap-2">
                    <button type="button" data-action="verified" data-driver-id="${escapeHtml(d.id)}" class="admin-drv-status-btn py-2.5 rounded-xl text-[10px] font-black uppercase tracking-wider tap-scale ${d.verificationStatus === 'verified' ? 'bg-green-600 text-white shadow' : 'bg-green-50 text-green-700 border border-green-200'}">Accept</button>
                    <button type="button" data-action="pending" data-driver-id="${escapeHtml(d.id)}" class="admin-drv-status-btn py-2.5 rounded-xl text-[10px] font-black uppercase tracking-wider tap-scale ${d.verificationStatus === 'pending' ? 'bg-amber-500 text-white shadow' : 'bg-amber-50 text-amber-800 border border-amber-200'}">Pending</button>
                    <button type="button" data-action="rejected" data-driver-id="${escapeHtml(d.id)}" class="admin-drv-status-btn py-2.5 rounded-xl text-[10px] font-black uppercase tracking-wider tap-scale ${d.verificationStatus === 'rejected' ? 'bg-red-600 text-white shadow' : 'bg-red-50 text-red-700 border border-red-200'}">Reject</button>
                </div>

                <div class="flex items-center justify-between pt-1">
                    <button type="button" data-docs-drv="${escapeHtml(d.id)}" data-docs-name="${escapeHtml(d.name)}" class="admin-drv-docs text-[10px] font-black uppercase tracking-wider text-violet-700 px-2 py-1">Review Docs</button>
                    ${d.verificationStatus === 'verified' ? `<button type="button" data-view-profile="${escapeHtml(d.id)}" class="admin-drv-profile text-[10px] font-black uppercase tracking-wider text-blue-600 px-2 py-1">View Profile</button>` : '<span></span>'}
                    <button type="button" data-delete-driver="${escapeHtml(d.id)}" class="admin-drv-del-btn text-[10px] font-bold text-slate-400 hover:text-red-600 px-2 py-1">Remove</button>
                </div>
            </div>
        `;
    }).join('');

    container.querySelectorAll('.admin-drv-edit').forEach((btn) => btn.addEventListener('click', () => openEditDriverModal(btn.dataset.editDrv)));
    container.querySelectorAll('.admin-drv-docs').forEach((btn) => btn.addEventListener('click', () => openAdminDriverDocs(btn.dataset.docsDrv, btn.dataset.docsName)));
    container.querySelectorAll('.admin-drv-profile').forEach((btn) => btn.addEventListener('click', () => openDriverProfile(btn.dataset.viewProfile)));
    container.querySelectorAll('.admin-drv-status-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const id = btn.dataset.driverId;
            const noteInput = container.querySelector(`[data-note-input="${CSS.escape(id)}"]`);
            setDriverVerificationStatus(id, btn.dataset.action, noteInput ? noteInput.value.trim() : '');
        });
    });
    container.querySelectorAll('.admin-drv-del-btn').forEach((btn) => btn.addEventListener('click', () => armAndRunDelete(btn, 'Remove', 'Tap again', () => deleteDriverDoc(btn.dataset.deleteDriver))));
}

function renderAdminDriverOptions() {
    const select = document.getElementById('trip-driver');
    if (select) select.innerHTML = driverSelectOptionsHtml(select.value);
}

function renderAdminTripsList() {
    const container = document.getElementById('admin-trips-list');
    if (!container) return;

    document.querySelectorAll('.admin-trip-filter').forEach((btn) => {
        const active = btn.dataset.filter === state.tripFilter;
        btn.className = `admin-trip-filter px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-wider whitespace-nowrap transition ${active ? 'bg-slate-900 text-yellow-brand' : 'bg-slate-100 text-slate-600'}`;
    });

    const filtered = sortTripsDesc(state.allTrips).filter((t) => state.tripFilter === 'all' || t.status === state.tripFilter);
    if (filtered.length === 0) {
        container.innerHTML = `<div class="bg-white rounded-[2rem] border border-gray-100 p-6 text-center card-shadow"><i data-lucide="route" class="w-8 h-8 text-slate-300 mx-auto mb-2"></i><p class="text-sm font-bold text-slate-700">No trips found</p><p class="text-xs text-slate-400 mt-1">Use Add New Trip above or convert a booking to a trip.</p></div>`;
        return;
    }

    container.innerHTML = filtered.map((t) => {
        const tb = tripStatusBadge(t.status);
        const driverOpts = driverSelectOptionsHtml(t.assignedDriverId || '');
        const statusOpts = TRIP_STATUSES.map((s) => `<option value="${s.value}" ${t.status === s.value ? 'selected' : ''}>${s.label}</option>`).join('');
        const waBtn = t.assignedDriverPhone
            ? `<button type="button" data-wa-trip="${escapeHtml(t.id)}" class="admin-trip-wa-btn px-3 py-2 rounded-xl bg-green-600 text-white text-[10px] font-black uppercase tracking-wider tap-scale inline-flex items-center gap-1"><i data-lucide="message-circle" class="w-3.5 h-3.5"></i> WhatsApp Driver</button>`
            : '';
        const boostTotal = Number(t.fareBoostTotal || 0);
        const origFare = Number(t.originalFare || 0);
        const canBoostTrip = ['open', 'assigned'].includes(t.status);

        return `
            <div class="bg-white rounded-[2rem] border ${boostTotal > 0 ? 'border-orange-300' : 'border-gray-100'} p-5 card-shadow space-y-3">
                <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0">
                        <div class="flex flex-wrap items-center gap-1">
                            <span class="inline-block px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-wider ${tb.cls}">${escapeHtml(tb.label)}</span>
                            ${boostTotal > 0 ? `<span class="px-2 py-0.5 rounded-full bg-orange-500 text-white text-[9px] font-black uppercase">Boosted +₹${escapeHtml(boostTotal.toLocaleString('en-IN'))}${origFare > 0 && origFare < Number(t.fare || 0) ? ` (was ₹${escapeHtml(origFare.toLocaleString('en-IN'))})` : ''}</span>` : ''}
                        </div>
                        <h4 class="text-sm font-black text-slate-900 mt-2">${escapeHtml(t.pickup)} → ${escapeHtml(t.drop)}</h4>
                        <p class="text-[11px] font-bold text-slate-500 mt-0.5">${escapeHtml(t.tripDate)} • ${escapeHtml(t.tripTime)}</p>
                    </div>
                    <div class="text-right shrink-0">
                        <p class="text-base font-black text-slate-900">₹${escapeHtml(Number(t.fare || 0).toLocaleString('en-IN'))}</p>
                        <p class="text-[10px] font-bold text-slate-400">${escapeHtml(t.vehicleType || 'Any')}</p>
                    </div>
                </div>
                <div class="bg-slate-50 rounded-2xl p-3 text-xs space-y-1">
                    <p class="font-bold text-slate-800">Guest: ${escapeHtml(t.customerName)} ${t.customerPhone ? `(${escapeHtml(t.customerPhone)})` : ''}</p>
                    <p class="text-slate-600">Driver: <strong class="text-slate-900">${t.assignedDriverName ? `${escapeHtml(t.assignedDriverName)} (${escapeHtml(t.assignedDriverPlate)})` : 'Unassigned'}</strong></p>
                    ${t.notes ? `<p class="text-slate-500">${escapeHtml(t.notes)}</p>` : ''}
                </div>
                ${canBoostTrip ? `
                <div class="flex flex-wrap items-center gap-1.5">
                    <span class="text-[9px] font-black uppercase tracking-wider text-slate-400 mr-auto">Offer More:</span>
                    <button type="button" data-boost-trip="${escapeHtml(t.id)}" data-amt="100" class="admin-trip-boost px-2.5 py-1.5 rounded-xl bg-yellow-brand text-black text-[10px] font-black tap-scale">+₹100</button>
                    <button type="button" data-boost-trip="${escapeHtml(t.id)}" data-amt="200" class="admin-trip-boost px-2.5 py-1.5 rounded-xl bg-yellow-brand text-black text-[10px] font-black tap-scale">+₹200</button>
                    <button type="button" data-boost-trip="${escapeHtml(t.id)}" data-amt="500" class="admin-trip-boost px-2.5 py-1.5 rounded-xl bg-yellow-brand text-black text-[10px] font-black tap-scale">+₹500</button>
                    <button type="button" data-boost-trip="${escapeHtml(t.id)}" data-custom="1" class="admin-trip-boost px-2.5 py-1.5 rounded-xl bg-slate-100 text-slate-700 text-[10px] font-black tap-scale">Custom</button>
                </div>` : ''}
                <div class="grid grid-cols-2 gap-2">
                    <select data-assign-trip="${escapeHtml(t.id)}" class="admin-trip-assign form-input px-3 py-2.5 rounded-xl text-[11px] font-bold outline-none">${driverOpts}</select>
                    <select data-status-trip="${escapeHtml(t.id)}" class="admin-trip-status form-input px-3 py-2.5 rounded-xl text-[11px] font-bold outline-none">${statusOpts}</select>
                </div>
                <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div class="flex items-center gap-2">
                        <button type="button" data-edit-trip="${escapeHtml(t.id)}" class="admin-trip-edit px-3 py-2 rounded-xl bg-amber-50 text-amber-800 text-[10px] font-black uppercase tracking-wider tap-scale inline-flex items-center gap-1"><i data-lucide="pencil" class="w-3.5 h-3.5"></i> Edit</button>
                        ${waBtn}
                    </div>
                    <button type="button" data-delete-trip="${escapeHtml(t.id)}" class="admin-trip-del-btn text-[10px] font-bold text-slate-400 hover:text-red-600 px-2 py-1">Delete</button>
                </div>
            </div>
        `;
    }).join('');

    container.querySelectorAll('.admin-trip-boost').forEach((btn) => btn.addEventListener('click', () => boostAdminTrip(btn.dataset.boostTrip, Number(btn.dataset.amt || 0), btn.dataset.custom === '1')));
    container.querySelectorAll('.admin-trip-edit').forEach((btn) => btn.addEventListener('click', () => openEditTripModal(btn.dataset.editTrip)));
    container.querySelectorAll('.admin-trip-assign').forEach((sel) => sel.addEventListener('change', () => patchTrip(sel.dataset.assignTrip, { assignedDriverId: sel.value })));
    container.querySelectorAll('.admin-trip-status').forEach((sel) => sel.addEventListener('change', () => patchTrip(sel.dataset.statusTrip, { status: sel.value })));
    container.querySelectorAll('.admin-trip-wa-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const trip = state.allTrips.find((x) => x.id === btn.dataset.waTrip);
            if (!trip || !trip.assignedDriverPhone) return;
            const msg = [
                '*TRIP DISPATCH*',
                `📍 Pickup: ${trip.pickup}`,
                `🏁 Drop: ${trip.drop}`,
                `📅 Date: ${trip.tripDate}`,
                `🕒 Time: ${trip.tripTime}`,
                `🚗 Vehicle: ${trip.vehicleType || 'Standard'}`,
                `💰 Fare: ₹${trip.fare || 0}`,
                `👤 Guest: ${trip.customerName}${trip.customerPhone ? ` (${trip.customerPhone})` : ''}`,
                trip.notes ? `📝 Notes: ${trip.notes}` : '',
                'Please accept the trip in the Driver Portal.'
            ].filter(Boolean).join('\n');
            window.open(`https://wa.me/91${trip.assignedDriverPhone}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer');
        });
    });
    container.querySelectorAll('.admin-trip-del-btn').forEach((btn) => btn.addEventListener('click', () => armAndRunDelete(btn, 'Delete', 'Tap again', () => deleteTripDoc(btn.dataset.deleteTrip))));
}

function renderAdminReviewsList() {
    const container = document.getElementById('admin-reviews-list');
    if (!container) return;

    if (state.allReviews.length === 0) {
        container.innerHTML = `<div class="bg-white rounded-[2rem] border border-gray-100 p-6 text-center card-shadow"><i data-lucide="star" class="w-8 h-8 text-slate-300 mx-auto mb-2"></i><p class="text-sm font-bold text-slate-700">No driver reviews yet</p><p class="text-xs text-slate-400 mt-1">Guest reviews posted on driver profiles appear here for moderation.</p></div>`;
        return;
    }

    container.innerHTML = state.allReviews.map((r) => `
        <div class="bg-white rounded-2xl border border-gray-100 p-4 card-shadow space-y-2">
            <div class="flex items-start justify-between gap-2">
                <div>
                    <div class="flex items-center gap-0.5">${starsHtml(r.rating, 'w-3.5 h-3.5')}</div>
                    <p class="text-xs font-black text-slate-900 mt-1">${escapeHtml(r.reviewerName)} <span class="text-slate-400 font-semibold">for</span> ${escapeHtml(r.driverName || 'Driver')}</p>
                </div>
                <span class="text-[10px] font-semibold text-slate-400">${escapeHtml(formatTimestamp(r.createdAt))}</span>
            </div>
            ${r.tripType ? `<span class="inline-block px-2 py-0.5 rounded-full bg-slate-100 text-[9px] font-bold text-slate-600">${escapeHtml(r.tripType)}</span>` : ''}
            <p class="text-xs text-slate-700 leading-relaxed">${escapeHtml(r.comment)}</p>
            <div class="flex justify-end">
                <button type="button" data-del-review="${escapeHtml(r.id)}" class="admin-rev-del text-[10px] font-bold text-slate-400 hover:text-red-600 px-2 py-1">Delete Review</button>
            </div>
        </div>
    `).join('');

    container.querySelectorAll('.admin-rev-del').forEach((btn) => btn.addEventListener('click', () => armAndRunDelete(btn, 'Delete Review', 'Tap again', () => deleteReviewDoc(btn.dataset.delReview))));
}

function renderAdminActivityList() {
    const container = document.getElementById('admin-activity-list');
    if (!container) return;

    if (state.allActivities.length === 0) {
        container.innerHTML = `<div class="bg-white rounded-[2rem] border border-gray-100 p-6 text-center card-shadow"><i data-lucide="activity" class="w-8 h-8 text-slate-300 mx-auto mb-2"></i><p class="text-sm font-bold text-slate-700">No backend activity yet</p><p class="text-xs text-slate-400 mt-1">All bookings, driver verifications, edits, reviews, and trip updates appear here.</p></div>`;
        return;
    }

    const iconFor = (type) => {
        if (type === 'booking') return { icon: 'calendar-plus', bg: 'bg-blue-50 text-blue-600' };
        if (type === 'driver') return { icon: 'shield-check', bg: 'bg-amber-50 text-amber-700' };
        if (type === 'review') return { icon: 'star', bg: 'bg-yellow-50 text-yellow-700' };
        if (type === 'settings') return { icon: 'sliders', bg: 'bg-purple-50 text-purple-700' };
        return { icon: 'car-front', bg: 'bg-slate-900 text-yellow-brand' };
    };

    container.innerHTML = state.allActivities.map((a) => {
        const style = iconFor(a.type);
        return `
            <div class="bg-white rounded-2xl border border-gray-100 p-4 card-shadow flex items-start gap-3">
                <div class="w-9 h-9 shrink-0 rounded-xl ${style.bg} flex items-center justify-center"><i data-lucide="${style.icon}" class="w-4 h-4"></i></div>
                <div class="min-w-0 flex-1">
                    <p class="text-xs font-bold text-slate-800 leading-snug break-words">${escapeHtml(a.summary)}</p>
                    <p class="text-[10px] font-semibold text-slate-400 mt-1">${escapeHtml(a.actorEmail)} • ${escapeHtml(formatTimestamp(a.createdAt))}</p>
                </div>
            </div>
        `;
    }).join('');
}

function armAndRunDelete(btn, defaultText, armedText, fn) {
    if (btn.dataset.armed === 'true') { fn(); return; }
    btn.dataset.armed = 'true';
    btn.textContent = armedText;
    btn.classList.add('text-red-600');
    setTimeout(() => {
        btn.dataset.armed = 'false';
        btn.textContent = defaultText;
        btn.classList.remove('text-red-600');
    }, 4000);
}

// --- MODALS ---
function openAdminModal(id) { document.getElementById(id)?.classList.remove('hidden'); refreshIcons(); }
function closeAdminModal(id) { document.getElementById(id)?.classList.add('hidden'); }

function openEditDriverModal(driverId) {
    const d = state.allDrivers.find((x) => x.id === driverId);
    if (!d) return;
    document.getElementById('edit-drv-id').value = d.id;
    document.getElementById('edit-drv-name').value = d.name || '';
    document.getElementById('edit-drv-username').value = d.username || '';
    renderPhotoPreview('edit-drv', d.photoUrl || '', d.name || 'DP');
    document.getElementById('edit-drv-phone').value = d.phone || '';
    document.getElementById('edit-drv-vehicle').value = d.vehicleType || VEHICLE_TYPES[0];
    document.getElementById('edit-drv-plate').value = d.plate || '';
    document.getElementById('edit-drv-exp').value = d.exp || EXP_OPTIONS[0];
    document.getElementById('edit-drv-model').value = d.model || '';
    document.getElementById('edit-drv-license').value = d.license || '';
    document.getElementById('edit-drv-base').value = d.base || '';
    document.getElementById('edit-drv-languages').value = d.languages || '';
    document.getElementById('edit-drv-bio').value = d.bio || '';
    document.getElementById('edit-drv-status').value = d.verificationStatus || 'pending';
    document.getElementById('edit-drv-note').value = d.adminNote || '';
    openAdminModal('admin-edit-driver-modal');
}

function openEditTripModal(tripId) {
    const t = state.allTrips.find((x) => x.id === tripId);
    if (!t) return;
    document.getElementById('edit-trip-id').value = t.id;
    document.getElementById('edit-trip-customer').value = t.customerName || '';
    document.getElementById('edit-trip-phone').value = t.customerPhone || '';
    document.getElementById('edit-trip-pickup').value = t.pickup || '';
    document.getElementById('edit-trip-drop').value = t.drop || '';
    document.getElementById('edit-trip-date').value = t.tripDate || '';
    document.getElementById('edit-trip-time').value = t.tripTime || '09:00';
    document.getElementById('edit-trip-vehicle').value = t.vehicleType || 'Any Cab';
    document.getElementById('edit-trip-fare').value = t.fare ?? 0;
    document.getElementById('edit-trip-driver').innerHTML = driverSelectOptionsHtml(t.assignedDriverId || '');
    document.getElementById('edit-trip-status').value = t.status || 'open';
    const cancelEl = document.getElementById('edit-trip-cancel-reason');
    if (cancelEl) cancelEl.value = t.cancellationReason || '';
    document.getElementById('edit-trip-notes').value = t.notes || '';
    openAdminModal('admin-edit-trip-modal');
}

function openConvertBookingModal(bookingId) {
    const b = state.allBookings.find((x) => x.id === bookingId);
    if (!b) return;
    document.getElementById('convert-booking-id').value = b.id;
    document.getElementById('convert-booking-summary').textContent = `${b.bookingRef ? `[${b.bookingRef}] ` : ''}${b.customerName}: ${b.pickup} → ${b.drop} (${b.rideDate} at ${b.rideTime})`;
    document.getElementById('convert-trip-fare').value = b.estimatedFare ? String(b.estimatedFare) : '';
    document.getElementById('convert-trip-vehicle').value = b.vehicleType || 'Any Cab';
    document.getElementById('convert-trip-driver').innerHTML = driverSelectOptionsHtml('');
    openAdminModal('admin-convert-modal');
}

// --- BACKEND REFRESH & LISTENERS ---
let refreshInFlight = null;
async function refreshAdminOverview() {
    if (!isSuperAdmin(state.user)) return;
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = authApi('/api/admin/overview')
        .then((data) => {
            state.adminStats = data.stats || {};
            if (data.settings && (data.settings.bookingWhatsAppMode === 'driver' || data.settings.bookingWhatsAppMode === 'company')) {
                state.settings = {
                    bookingWhatsAppMode: data.settings.bookingWhatsAppMode,
                    companyWhatsApp: data.settings.companyWhatsApp || WHATSAPP_NUMBER,
                    heroMedia: data.settings.heroMedia || { type: 'default', url: '', youtubeId: '' }
                };
                applyHeroMedia();
                renderAdminHeroMediaControls();
            }
            if (data.pricing) state.pricing = data.pricing;
            if (data.catalog) state.catalog = data.catalog;
            state.allDrivers = data.drivers || [];
            state.allTrips = data.trips || [];
            state.allBookings = data.bookings || [];
            state.allReviews = data.reviews || [];
            state.allActivities = data.activities || [];
            renderAdminConsole();
        })
        .catch((err) => console.error('Admin overview error:', err))
        .finally(() => { refreshInFlight = null; });
    return refreshInFlight;
}

function attachListenersForUser(user) {
    clearSubscriptions();
    state.driverProfile = null;
    state.driverTrips = [];
    state.driverSummary = { tripsCompleted: 0, activeTrips: 0, totalEarnings: 0, reviewCount: 0, avgRating: 0, reviews: [] };
    state.driverTab = 'overview';
    state.varaAvailable = [];
    state.varaMine = [];
    state.varaVerified = false;
    state.allDrivers = [];
    state.allTrips = [];
    state.allBookings = [];
    state.allReviews = [];
    state.allActivities = [];

    if (!user || !state.db) {
        updateBottomNavMode();
        renderSidebarAuthState();
        renderDriverPortal();
        renderAdminConsole();
        return;
    }

    const db = state.db;

    state.unsubs.push(onSnapshot(
        doc(db, 'drivers', user.uid),
        (snap) => {
            state.driverProfile = snap.exists() ? { id: snap.id, ...snap.data() } : null;
            renderDriverPortal();
            if (state.driverProfile) {
                refreshDriverSummary();
                if (state.driverProfile.verificationStatus === 'verified') {
                    refreshDriverVara();
                }
            }
        },
        (err) => handleFirestoreError(err, 'get', `drivers/${user.uid}`)
    ));

    state.unsubs.push(onSnapshot(
        query(collection(db, 'trips'), where('assignedDriverId', '==', user.uid)),
        (snap) => {
            state.driverTrips = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            renderDriverPortal();
        },
        (err) => handleFirestoreError(err, 'list', 'trips')
    ));

    if (isSuperAdmin(user)) {
        refreshAdminOverview();
        state.unsubs.push(onSnapshot(collection(db, 'drivers'), () => refreshAdminOverview(), (err) => console.error(err)));
        state.unsubs.push(onSnapshot(collection(db, 'trips'), () => refreshAdminOverview(), (err) => console.error(err)));
        state.unsubs.push(onSnapshot(collection(db, 'bookings'), () => refreshAdminOverview(), (err) => console.error(err)));
        state.unsubs.push(onSnapshot(collection(db, 'reviews'), () => refreshAdminOverview(), (err) => console.error(err)));
        state.unsubs.push(onSnapshot(doc(db, 'settings', 'dispatch'), () => refreshAdminOverview(), (err) => console.error(err)));
    }

    updateBottomNavMode();
    renderSidebarAuthState();
    renderDriverPortal();
    renderAdminConsole();
}

// --- AUTH ACTIONS ---
async function signInWithGoogle() {
    if (!state.auth) {
        notify('Still loading sign-in. Try again in a moment.', 'error');
        return;
    }
    hidePopupFallback();
    try {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        await signInWithPopup(state.auth, provider);
        notify('Signed in successfully!');
    } catch (err) {
        const code = err?.code || '';
        console.error('Sign-in error:', code, err?.message);
        if (['auth/popup-blocked', 'auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/unauthorized-domain'].includes(code)) {
            showPopupFallback();
            notify('Tap "Open in Browser to Sign In" below if popup was blocked.', 'error');
        } else {
            notify('Sign-in failed. Please try again.', 'error');
        }
    }
}

async function signOutUser() {
    if (!state.auth) return;
    clearSubscriptions();
    state.editingDriverProfile = false;
    await signOut(state.auth);
    notify('Signed out');
}

// --- DRIVER ACTIONS ---
function toggleDriverEditForm() {
    state.driverTab = 'profile';
    renderDriverPortal();
}

async function submitDriverPortalForm(event) {
    event.preventDefault();
    let user = state.auth?.currentUser;
    if (!user) {
        await signInWithGoogle();
        user = state.auth?.currentUser;
        if (!user) return;
    }

    const name = document.getElementById('drv-name').value.trim();
    const rawUsername = document.getElementById('drv-username')?.value || '';
    let username = normalizeUsername(rawUsername);
    if (!rawUsername.trim() && !state.driverProfile) {
        const auto = normalizeUsername(name);
        if (auto.length >= 3) username = auto;
    }
    const photoUrl = (document.getElementById('drv-photo-url')?.value || '').trim();
    const phone = normalizeIndianPhone(document.getElementById('drv-phone').value);
    const vehicleType = document.getElementById('drv-vehicle-type').value;
    const plate = document.getElementById('drv-plate').value.trim().toUpperCase();
    const exp = document.getElementById('drv-exp').value;
    const model = document.getElementById('drv-model').value.trim();
    const license = document.getElementById('drv-license').value.trim().toUpperCase();
    const base = document.getElementById('drv-base').value.trim();
    const languages = document.getElementById('drv-languages').value.trim().slice(0, 120);
    const bio = document.getElementById('drv-bio').value.trim().slice(0, 300);
    const terms = document.getElementById('drv-terms').checked;
    const services = Array.from(document.querySelectorAll('#drv-services .service-chip.active'))
        .map((el) => el.dataset.service)
        .filter((s) => ALLOWED_SERVICES.includes(s));

    if (!name || !vehicleType || !plate || !exp || !base) { notify('Please fill all required (*) fields', 'error'); return; }
    if (name.length < 2 || name.length > 80 || plate.length < 4 || plate.length > 20 || base.length < 2 || base.length > 100) {
        notify('Check field lengths (name, reg no., base)', 'error'); return;
    }
    if (username && !/^[a-z0-9_]{3,30}$/.test(username)) {
        notify('Username must be 3–30 chars (lowercase letters, numbers, _)', 'error'); return;
    }
    if (photoUrl && !isSafePhotoSrc(photoUrl)) {
        notify('Invalid profile photo format', 'error'); return;
    }
    if (!/^[6-9]\d{9}$/.test(phone)) { notify('Enter a valid 10-digit mobile number', 'error'); return; }
    if (!VEHICLE_TYPES.includes(vehicleType) || !EXP_OPTIONS.includes(exp)) { notify('Select a valid vehicle type and experience', 'error'); return; }
    if (services.length === 0) { notify('Select at least one preferred trip type', 'error'); return; }
    if (!terms) { notify('Please confirm your license declaration', 'error'); return; }

    const vehicleCapacity = Number(document.getElementById('drv-capacity')?.value || 0);
    const rcExpiry = document.getElementById('drv-rc-expiry')?.value || '';
    const insuranceExpiry = document.getElementById('drv-insurance-expiry')?.value || '';
    const permitExpiry = document.getElementById('drv-permit-expiry')?.value || '';

    try {
        const res = await authApi('/api/driver/profile', {
            method: 'PUT',
            body: {
                name, username, photoUrl, phone, vehicleType, plate, exp,
                model: model.slice(0, 80),
                license: license.slice(0, 30),
                base, languages, bio, services,
                vehicleCapacity, rcExpiry, insuranceExpiry, permitExpiry
            }
        });
        const isUpdate = Boolean(state.driverProfile);
        state.driverProfile = res.profile || state.driverProfile;
        state.editingDriverProfile = false;
        notify(isUpdate ? 'Profile updated!' : 'Registration submitted! Status: Pending Review');
        renderDriverPortal();
        loadDriverDocuments();
    } catch { /* toasted */ }
}

function sendDriverDocsWhatsApp() {
    const p = state.driverProfile;
    if (!p) return;
    const msg = [
        '*DRIVER VERIFICATION DOCUMENTS*',
        `👤 Name: ${p.name}`,
        `📞 Phone: +91 ${p.phone}`,
        `🚗 Vehicle: ${p.vehicleType}`,
        `🔢 Reg No.: ${p.plate}`,
        `📍 Base Stand: ${p.base}`,
        '--------------------------',
        'Hello, I have registered in the Driver Portal. Attaching my DL, RC, and vehicle photo below.'
    ].join('\n');
    window.open(`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer');
}

async function updateTripStatusAsDriver(tripId, nextStatus) {
    let cancellationReason = '';
    if (nextStatus === 'cancelled') {
        const input = window.prompt('Enter reason for declining/cancelling this trip:');
        if (input === null) return;
        cancellationReason = input.trim();
        if (cancellationReason.length < 3) {
            notify('Please enter a short reason (min 3 characters).', 'error');
            return;
        }
    }
    try {
        const updated = await authApi(`/api/driver/trips/${encodeURIComponent(tripId)}/status`, {
            method: 'POST',
            body: { status: nextStatus, cancellationReason }
        });
        state.driverTrips = state.driverTrips.map((t) => (t.id === tripId ? updated : t));
        if (nextStatus === 'in_progress' || nextStatus === 'driver_arriving') {
            if (state.driverProfile) state.driverProfile.availability = 'busy';
        } else if (nextStatus === 'completed') {
            if (state.driverProfile) state.driverProfile.availability = 'available';
            refreshDriverSummary();
        }
        renderDriverPortal();
        notify(`Trip marked ${nextStatus.replace('_', ' ')}`);
    } catch { /* toasted */ }
}

// --- OWNER ADMIN ACTIONS ---
function switchAdminTab(tab) { state.adminTab = tab; renderAdminConsole(); }
function setBookingFilter(filter) { state.bookingFilter = filter; renderAdminBookingsList(); }
function setDriverFilter(filter) { state.driverFilter = filter; renderAdminDriversList(); }
function setTripFilter(filter) { state.tripFilter = filter; renderAdminTripsList(); }

async function setDriverVerificationStatus(driverId, verificationStatus, adminNote) {
    try {
        await authApi(`/api/admin/drivers/${encodeURIComponent(driverId)}/verify`, { method: 'POST', body: { verificationStatus, adminNote } });
        notify(`Driver marked ${verificationStatus}!`);
        await refreshAdminOverview();
        loadPublicDrivers();
    } catch { /* toasted */ }
}

async function saveAdminDriverEdit(event) {
    event.preventDefault();
    const id = document.getElementById('edit-drv-id').value;
    try {
        await authApi(`/api/admin/drivers/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: {
                name: document.getElementById('edit-drv-name').value.trim(),
                username: normalizeUsername(document.getElementById('edit-drv-username')?.value || ''),
                photoUrl: (document.getElementById('edit-drv-photo-url')?.value || '').trim(),
                phone: document.getElementById('edit-drv-phone').value.trim(),
                vehicleType: document.getElementById('edit-drv-vehicle').value,
                plate: document.getElementById('edit-drv-plate').value.trim().toUpperCase(),
                exp: document.getElementById('edit-drv-exp').value,
                model: document.getElementById('edit-drv-model').value.trim(),
                license: document.getElementById('edit-drv-license').value.trim().toUpperCase(),
                base: document.getElementById('edit-drv-base').value.trim(),
                languages: document.getElementById('edit-drv-languages').value.trim(),
                bio: document.getElementById('edit-drv-bio').value.trim(),
                verificationStatus: document.getElementById('edit-drv-status').value,
                adminNote: document.getElementById('edit-drv-note').value.trim()
            }
        });
        closeAdminModal('admin-edit-driver-modal');
        notify('Driver updated!');
        await refreshAdminOverview();
        loadPublicDrivers();
    } catch { /* toasted */ }
}

async function deleteDriverDoc(driverId) {
    try {
        await authApi(`/api/admin/drivers/${encodeURIComponent(driverId)}`, { method: 'DELETE' });
        notify('Driver removed');
        await refreshAdminOverview();
        loadPublicDrivers();
    } catch { /* toasted */ }
}

async function submitNewTrip(event) {
    event.preventDefault();
    try {
        await authApi('/api/admin/trips', {
            method: 'POST',
            body: {
                customerName: document.getElementById('trip-customer').value.trim(),
                customerPhone: document.getElementById('trip-phone').value.trim(),
                pickup: document.getElementById('trip-pickup').value.trim(),
                drop: document.getElementById('trip-drop').value.trim(),
                tripDate: document.getElementById('trip-date').value,
                tripTime: document.getElementById('trip-time').value,
                vehicleType: document.getElementById('trip-vehicle').value,
                fare: Number(document.getElementById('trip-fare').value || 0),
                notes: document.getElementById('trip-notes').value.trim(),
                assignedDriverId: document.getElementById('trip-driver').value
            }
        });
        event.target.reset();
        const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
        document.getElementById('trip-date').value = tomorrow.toISOString().split('T')[0];
        document.getElementById('trip-time').value = '09:00';
        notify('Trip created!');
        await refreshAdminOverview();
    } catch { /* toasted */ }
}

async function saveAdminTripEdit(event) {
    event.preventDefault();
    const id = document.getElementById('edit-trip-id').value;
    try {
        await authApi(`/api/admin/trips/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: {
                customerName: document.getElementById('edit-trip-customer').value.trim(),
                customerPhone: document.getElementById('edit-trip-phone').value.trim(),
                pickup: document.getElementById('edit-trip-pickup').value.trim(),
                drop: document.getElementById('edit-trip-drop').value.trim(),
                tripDate: document.getElementById('edit-trip-date').value,
                tripTime: document.getElementById('edit-trip-time').value,
                vehicleType: document.getElementById('edit-trip-vehicle').value,
                fare: Number(document.getElementById('edit-trip-fare').value || 0),
                assignedDriverId: document.getElementById('edit-trip-driver').value,
                status: document.getElementById('edit-trip-status').value,
                cancellationReason: document.getElementById('edit-trip-cancel-reason')?.value.trim() || '',
                notes: document.getElementById('edit-trip-notes').value.trim()
            }
        });
        closeAdminModal('admin-edit-trip-modal');
        notify('Trip updated!');
        await refreshAdminOverview();
    } catch { /* toasted */ }
}

async function patchTrip(tripId, body) {
    try {
        await authApi(`/api/admin/trips/${encodeURIComponent(tripId)}`, { method: 'PATCH', body });
        notify('Trip updated!');
        await refreshAdminOverview();
    } catch { /* toasted */ }
}

async function deleteTripDoc(tripId) {
    try {
        await authApi(`/api/admin/trips/${encodeURIComponent(tripId)}`, { method: 'DELETE' });
        notify('Trip deleted');
        await refreshAdminOverview();
    } catch { /* toasted */ }
}

async function updateBookingStatus(bookingId, status) {
    let cancellationReason = '';
    if (status === 'cancelled' || status === 'rejected') {
        const input = window.prompt('Reason for cancelling this booking (optional):', 'Cancelled by dispatch');
        if (input === null) return;
        cancellationReason = input.trim();
    }
    try {
        await authApi(`/api/admin/bookings/${encodeURIComponent(bookingId)}`, { method: 'PATCH', body: { status, cancellationReason } });
        notify(`Booking ${status}!`);
        await refreshAdminOverview();
    } catch { /* toasted */ }
}

async function confirmConvertBooking(event) {
    event.preventDefault();
    const id = document.getElementById('convert-booking-id').value;
    try {
        await authApi(`/api/admin/bookings/${encodeURIComponent(id)}/convert`, {
            method: 'POST',
            body: {
                vehicleType: document.getElementById('convert-trip-vehicle').value,
                fare: Number(document.getElementById('convert-trip-fare').value || 0),
                assignedDriverId: document.getElementById('convert-trip-driver').value
            }
        });
        closeAdminModal('admin-convert-modal');
        state.adminTab = 'trips';
        notify('Booking converted into Trip!');
        await refreshAdminOverview();
    } catch { /* toasted */ }
}

async function deleteBooking(bookingId) {
    try {
        await authApi(`/api/admin/bookings/${encodeURIComponent(bookingId)}`, { method: 'DELETE' });
        notify('Booking deleted');
        await refreshAdminOverview();
    } catch { /* toasted */ }
}

async function deleteReviewDoc(reviewId) {
    try {
        await authApi(`/api/admin/reviews/${encodeURIComponent(reviewId)}`, { method: 'DELETE' });
        notify('Review deleted');
        await refreshAdminOverview();
        loadPublicDrivers();
    } catch { /* toasted */ }
}

async function setBookingWhatsAppMode(mode) {
    if (mode !== 'company' && mode !== 'driver') return;
    if (state.settings?.bookingWhatsAppMode === mode) return;
    const prevMode = state.settings?.bookingWhatsAppMode || 'company';
    state.settings = { ...state.settings, bookingWhatsAppMode: mode };
    renderAdminWhatsAppToggle();
    try {
        const res = await authApi('/api/admin/settings', {
            method: 'PATCH',
            body: { bookingWhatsAppMode: mode }
        });
        state.settings = {
            bookingWhatsAppMode: res.bookingWhatsAppMode === 'driver' ? 'driver' : 'company',
            companyWhatsApp: res.companyWhatsApp || WHATSAPP_NUMBER,
            heroMedia: res.heroMedia || state.settings?.heroMedia || { type: 'default', url: '', youtubeId: '' }
        };
        notify(
            state.settings.bookingWhatsAppMode === 'driver'
                ? 'Bookings now route direct to selected driver!'
                : 'Bookings now route to Company WhatsApp!'
        );
        await Promise.all([refreshAdminOverview(), loadPublicDrivers()]);
    } catch {
        state.settings = { ...state.settings, bookingWhatsAppMode: prevMode };
        renderAdminWhatsAppToggle();
    }
}

function extractYouTubeId(input) {
    const raw = String(input || '').trim();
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

function buildYouTubeEmbedSrc(videoId, muted) {
    const id = encodeURIComponent(videoId);
    return `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&mute=${muted ? 1 : 0}&loop=1&playlist=${id}&controls=0&playsinline=1&rel=0&modestbranding=1`;
}

function applyHeroMedia() {
    const media = state.settings?.heroMedia || { type: 'default', url: '', youtubeId: '' };

    const targets = [
        {
            wrap: document.getElementById('hero-custom-media'),
            img: document.getElementById('hero-custom-image'),
            ytWrap: document.getElementById('hero-youtube-wrap'),
            ytIframe: document.getElementById('hero-youtube-iframe'),
            defaultSlides: document.getElementById('hero-default-slides')
        },
        {
            wrap: document.getElementById('driver-hero-media-card'),
            img: document.getElementById('driver-hero-custom-image'),
            ytWrap: document.getElementById('driver-hero-youtube-wrap'),
            ytIframe: document.getElementById('driver-hero-youtube-iframe'),
            defaultSlides: null
        }
    ];

    targets.forEach(({ wrap, img, ytWrap, ytIframe, defaultSlides }) => {
        if (!wrap) return;
        if (media.type === 'image' && media.url) {
            if (defaultSlides) defaultSlides.classList.add('hidden');
            wrap.classList.remove('hidden');
            if (ytWrap) ytWrap.classList.add('hidden');
            if (ytIframe) ytIframe.removeAttribute('src');
            if (img) {
                img.style.backgroundImage = `url('${media.url.replace(/'/g, '%27')}')`;
                img.classList.remove('hidden');
            }
        } else if (media.type === 'youtube' && media.youtubeId) {
            if (defaultSlides) defaultSlides.classList.add('hidden');
            wrap.classList.remove('hidden');
            if (img) {
                img.classList.add('hidden');
                img.style.backgroundImage = '';
            }
            if (ytWrap) ytWrap.classList.remove('hidden');
            if (ytIframe) {
                const targetSrc = buildYouTubeEmbedSrc(media.youtubeId, state.heroYouTubeMuted);
                if (ytIframe.getAttribute('src') !== targetSrc) {
                    ytIframe.setAttribute('src', targetSrc);
                }
            }
        } else {
            wrap.classList.add('hidden');
            if (img) {
                img.classList.add('hidden');
                img.style.backgroundImage = '';
            }
            if (ytWrap) ytWrap.classList.add('hidden');
            if (ytIframe) ytIframe.removeAttribute('src');
            if (defaultSlides) defaultSlides.classList.remove('hidden');
        }
    });

    updateHeroMuteButtonUI();
    refreshIcons();
}

function updateHeroMuteButtonUI() {
    const html = state.heroYouTubeMuted
        ? `<i data-lucide="volume-x" class="w-3.5 h-3.5 text-yellow-brand"></i><span>Unmute</span>`
        : `<i data-lucide="volume-2" class="w-3.5 h-3.5 text-yellow-brand"></i><span>Mute</span>`;
    ['hero-yt-mute-btn', 'driver-hero-yt-mute-btn'].forEach((id) => {
        const btn = document.getElementById(id);
        if (btn) btn.innerHTML = html;
    });
    refreshIcons();
}

function toggleHeroYouTubeMute() {
    const media = state.settings?.heroMedia;
    if (!media || media.type !== 'youtube' || !media.youtubeId) return;
    state.heroYouTubeMuted = !state.heroYouTubeMuted;
    const targetSrc = buildYouTubeEmbedSrc(media.youtubeId, state.heroYouTubeMuted);
    ['hero-youtube-iframe', 'driver-hero-youtube-iframe'].forEach((id) => {
        const ytIframe = document.getElementById(id);
        if (ytIframe) ytIframe.setAttribute('src', targetSrc);
    });
    updateHeroMuteButtonUI();
}

function renderAdminHeroMediaControls() {
    const badge = document.getElementById('hero-media-badge');
    const caption = document.getElementById('hero-media-caption');
    const urlInput = document.getElementById('admin-hero-media-url');
    const media = state.settings?.heroMedia || { type: 'default', url: '', youtubeId: '' };

    if (badge) {
        badge.textContent = media.type === 'youtube' ? 'YouTube' : (media.type === 'image' ? 'Image' : 'Default');
        badge.className = `shrink-0 px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-wider ${
            media.type === 'youtube'
                ? 'bg-red-600 text-white'
                : (media.type === 'image' ? 'bg-blue-600 text-white' : 'bg-slate-900 text-yellow-brand')
        }`;
    }
    if (caption) {
        caption.textContent = media.type === 'youtube'
            ? `Embedded YouTube video (${media.youtubeId})`
            : (media.type === 'image'
                ? `Custom banner image`
                : 'Using default 3-slide photo carousel');
    }
    if (urlInput && document.activeElement !== urlInput) {
        urlInput.value = media.url || '';
    }
    selectAdminHeroMediaType(media.type || 'default', { preserveUrl: true });
}

function selectAdminHeroMediaType(type, { preserveUrl = false } = {}) {
    state.adminHeroDraftType = ['default', 'image', 'youtube'].includes(type) ? type : 'default';
    ['default', 'image', 'youtube'].forEach((t) => {
        const btn = document.getElementById(`hero-type-${t}-btn`);
        if (!btn) return;
        const active = state.adminHeroDraftType === t;
        btn.className = `py-2.5 px-2 rounded-xl text-[10px] font-black uppercase tracking-wider transition ${
            active ? 'bg-slate-900 text-yellow-brand shadow-sm' : 'bg-slate-100 text-slate-600'
        }`;
    });

    const urlWrap = document.getElementById('admin-hero-url-wrap');
    const urlLabel = document.getElementById('admin-hero-url-label');
    const urlInput = document.getElementById('admin-hero-media-url');
    const urlHint = document.getElementById('admin-hero-url-hint');
    if (urlWrap) urlWrap.classList.toggle('hidden', state.adminHeroDraftType === 'default');
    if (urlLabel) {
        urlLabel.textContent = state.adminHeroDraftType === 'youtube'
            ? 'YouTube Video Link or ID'
            : 'Header Image URL (https://...)';
    }
    if (urlInput) {
        urlInput.placeholder = state.adminHeroDraftType === 'youtube'
            ? 'https://www.youtube.com/watch?v=... or https://youtu.be/...'
            : 'https://example.com/darjeeling-taxi-banner.jpg';
        if (!preserveUrl && state.adminHeroDraftType === 'default') {
            urlInput.value = '';
        }
    }
    if (urlHint) {
        urlHint.textContent = state.adminHeroDraftType === 'youtube'
            ? 'Supports youtube.com/watch, youtu.be, Shorts, or 11-character video ID. Plays muted & looped.'
            : 'Paste any direct HTTPS image link (Google Drive lh3, Unsplash, CDN, etc.).';
    }
    updateAdminHeroPreview();
}

function updateAdminHeroPreview() {
    const preview = document.getElementById('admin-hero-preview');
    const urlInput = document.getElementById('admin-hero-media-url');
    if (!preview || !urlInput) return;

    const val = urlInput.value.trim();
    if (state.adminHeroDraftType === 'image' && /^https?:\/\//i.test(val)) {
        preview.classList.remove('hidden');
        preview.innerHTML = `<img src="${escHtml(val)}" alt="Header image preview" class="w-full h-full object-cover" onerror="this.parentElement.classList.add('hidden')" />`;
    } else if (state.adminHeroDraftType === 'youtube') {
        const ytId = extractYouTubeId(val);
        if (ytId) {
            preview.classList.remove('hidden');
            preview.innerHTML = `
                <img src="https://img.youtube.com/vi/${escHtml(ytId)}/hqdefault.jpg" alt="YouTube preview" class="w-full h-full object-cover opacity-80" />
                <div class="absolute inset-0 flex items-center justify-center bg-black/30">
                    <span class="px-3 py-1 rounded-full bg-red-600 text-white text-[10px] font-black uppercase tracking-wider">YouTube: ${escHtml(ytId)}</span>
                </div>
            `;
        } else {
            preview.classList.add('hidden');
            preview.innerHTML = '';
        }
    } else {
        preview.classList.add('hidden');
        preview.innerHTML = '';
    }
}

async function saveAdminHeroMedia() {
    const type = state.adminHeroDraftType || 'default';
    const urlInput = document.getElementById('admin-hero-media-url');
    const url = urlInput ? urlInput.value.trim() : '';

    if (type === 'image' && !/^https?:\/\//i.test(url)) {
        notify('Please enter a valid http/https image URL.', 'error');
        return;
    }
    let youtubeId = '';
    if (type === 'youtube') {
        youtubeId = extractYouTubeId(url);
        if (!youtubeId) {
            notify('Please enter a valid YouTube link or 11-character video ID.', 'error');
            return;
        }
    }

    try {
        const res = await authApi('/api/admin/settings', {
            method: 'PATCH',
            body: {
                heroMedia: type === 'default'
                    ? { type: 'default', url: '', youtubeId: '' }
                    : { type, url, youtubeId }
            }
        });
        state.settings = {
            bookingWhatsAppMode: res.bookingWhatsAppMode === 'driver' ? 'driver' : 'company',
            companyWhatsApp: res.companyWhatsApp || WHATSAPP_NUMBER,
            heroMedia: res.heroMedia || { type: 'default', url: '', youtubeId: '' }
        };
        applyHeroMedia();
        renderAdminHeroMediaControls();
        notify(
            type === 'youtube'
                ? 'Header updated to YouTube video!'
                : (type === 'image' ? 'Header updated to custom image!' : 'Header reset to default carousel!')
        );
        await refreshAdminOverview();
    } catch {
        // authApi already toasted error
    }
}

async function resetAdminHeroMedia() {
    selectAdminHeroMediaType('default');
    await saveAdminHeroMedia();
}

// --- CUSTOMER FARE ESTIMATE, CONFIRMATION, HISTORY & CANCELLATION ---
let fareTimer = null;
function refreshLiveFareEstimate() {
    const amountEl = document.getElementById('booking-fare-amount');
    const brkEl = document.getElementById('booking-fare-breakdown');
    if (!amountEl || !brkEl) return;
    clearTimeout(fareTimer);
    fareTimer = setTimeout(async () => {
        const drop = document.getElementById('drop-loc')?.value.trim() || '';
        const vehicleType = document.getElementById('cust-vehicle')?.value || '';
        const rideTime = document.getElementById('ride-time')?.value || '09:00';
        const category = typeof window.getBookingCategory === 'function' ? window.getBookingCategory() : 'point_to_point';
        const routeInfo = typeof window.getBookingRouteSummary === 'function' ? window.getBookingRouteSummary() : null;
        try {
            const res = await fetch('./api/fare-estimate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    category,
                    vehicleType,
                    distanceKm: routeInfo ? routeInfo.distanceKm : null,
                    rideTime,
                    drop
                })
            });
            if (!res.ok) return;
            const est = await res.json();
            amountEl.textContent = est.estimatedFare ? `₹${Number(est.estimatedFare).toLocaleString('en-IN')}` : '—';
            brkEl.textContent = est.breakdown || 'Select route or package for live estimate';
        } catch {
            // Keep existing preview silently
        }
    }, 180);
}

const MY_BOOKINGS_KEY = 'dt_my_bookings_v1';
function getStoredBookings() {
    try {
        const parsed = JSON.parse(localStorage.getItem(MY_BOOKINGS_KEY) || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function saveStoredBooking(entry) {
    try {
        const next = [entry, ...getStoredBookings().filter((x) => x.bookingRef !== entry.bookingRef)].slice(0, 10);
        localStorage.setItem(MY_BOOKINGS_KEY, JSON.stringify(next));
    } catch { /* ignore quota */ }
}

let customerTrackTimer = null;
let customerFallbackTimer = null;
let activeTrackingRef = '';
let activeTrackingPhone = '';

function stopCustomerTrackingPolling() {
    if (customerTrackTimer) { clearInterval(customerTrackTimer); customerTrackTimer = null; }
    if (customerFallbackTimer) { clearTimeout(customerFallbackTimer); customerFallbackTimer = null; }
}

function updateConfirmTrackingUI(b) {
    const pill = document.getElementById('confirm-status-pill');
    const drvCard = document.getElementById('confirm-driver-card');
    const drvAvatar = document.getElementById('confirm-driver-avatar');
    const drvName = document.getElementById('confirm-driver-name');
    const drvVeh = document.getElementById('confirm-driver-vehicle');
    const drvDist = document.getElementById('confirm-driver-distance');
    const liveLabel = document.getElementById('tracking-live-label');
    const effectiveStatus = b.trip?.status || b.status || 'open_bhara';

    if (pill) {
        const labelMap = {
            open_bhara: 'Broadcasting to Nearby Drivers',
            pending: 'Finding Driver',
            confirmed: 'Confirmed • Assigning Driver',
            assigned: 'Driver Assigned',
            accepted: 'Driver Accepted & Preparing',
            driver_arriving: 'Driver Is Arriving!',
            in_progress: 'Trip In Progress',
            completed: 'Trip Completed',
            cancelled: 'Booking Cancelled',
            rejected: 'Booking Rejected'
        };
        const isLive = ['open_bhara', 'accepted', 'driver_arriving', 'in_progress'].includes(effectiveStatus);
        const dotColor = effectiveStatus === 'completed' ? 'bg-green-400' : (['cancelled', 'rejected'].includes(effectiveStatus) ? 'bg-red-400' : 'bg-yellow-brand animate-pulse');
        pill.innerHTML = `<span class="w-1.5 h-1.5 rounded-full ${dotColor}"></span> ${escapeHtml(labelMap[effectiveStatus] || effectiveStatus)}`;
        if (liveLabel) liveLabel.textContent = isLive ? '● Live' : effectiveStatus.toUpperCase();
    }

    // Highlight status timeline progress
    const order = ['open_bhara', 'accepted', 'driver_arriving', 'in_progress', 'completed'];
    const normIdx = effectiveStatus === 'pending' || effectiveStatus === 'confirmed' || effectiveStatus === 'assigned'
        ? 0
        : order.indexOf(effectiveStatus);
    document.querySelectorAll('#confirm-timeline .trk-step').forEach((el) => {
        const idx = order.indexOf(el.dataset.step);
        const active = normIdx >= 0 && idx <= normIdx;
        el.className = `trk-step text-[8px] font-black uppercase ${active ? 'text-yellow-brand' : 'text-slate-600'}`;
    });

    // Sync latest fare & boost badge in tracking card
    const boostTotal = Number(b.fareBoostTotal || 0);
    const fareNum = Number(b.estimatedFare || 0);
    const metaEl = document.getElementById('confirm-booking-meta');
    if (metaEl && b.pickup && b.drop) {
        const farePart = fareNum > 0
            ? ` • Offer ₹${fareNum.toLocaleString('en-IN')}${boostTotal > 0 ? ` (+₹${boostTotal.toLocaleString('en-IN')} boost)` : ''}`
            : '';
        metaEl.textContent = `${b.pickup} → ${b.drop} • ${b.rideDate || ''} at ${b.rideTime || ''}${farePart}`;
    }
    const boostBox = document.getElementById('confirm-fare-boost-box');
    const boostBadge = document.getElementById('confirm-boost-badge');
    const canBoost = ['open_bhara', 'pending', 'confirmed'].includes(effectiveStatus) && !b.trip;
    if (boostBox) boostBox.classList.toggle('hidden', !canBoost);
    if (boostBadge) {
        boostBadge.classList.toggle('hidden', boostTotal <= 0);
        if (boostTotal > 0) boostBadge.textContent = `Boosted +₹${boostTotal.toLocaleString('en-IN')}`;
    }

    // Show driver details once claimed
    if (drvCard && b.trip?.assignedDriverName) {
        drvCard.classList.remove('hidden');
        if (drvName) drvName.textContent = b.trip.assignedDriverName;
        if (drvVeh) drvVeh.textContent = [b.trip.driverModel || b.trip.vehicleType, b.trip.assignedDriverPlate].filter(Boolean).join(' • ');
        if (drvAvatar) {
            drvAvatar.innerHTML = b.trip.driverPhotoUrl && isSafePhotoSrc(b.trip.driverPhotoUrl)
                ? `<img src="${escapeHtml(b.trip.driverPhotoUrl)}" alt="${escapeHtml(b.trip.assignedDriverName)}" class="w-full h-full object-cover">`
                : escapeHtml(b.trip.assignedDriverName.slice(0, 2).toUpperCase());
        }
        if (drvDist) {
            drvDist.textContent = Number.isFinite(Number(b.trip.distanceToTargetKm))
                ? `${b.trip.distanceToTargetKm} km`
                : (effectiveStatus === 'driver_arriving' ? 'Near' : 'Live');
        }
        // Reset WhatsApp fallback highlight since a driver accepted
        const waBtn = document.getElementById('confirm-whatsapp-link');
        if (waBtn) {
            waBtn.classList.remove('bg-green-600', 'ring-2', 'ring-green-400');
            waBtn.classList.add('bg-white/10');
        }
        if (customerFallbackTimer) { clearTimeout(customerFallbackTimer); customerFallbackTimer = null; }
    } else if (drvCard) {
        drvCard.classList.add('hidden');
    }

    if (typeof window.updateTrackingMap === 'function') {
        window.updateTrackingMap({
            pickupLat: b.pickupLat,
            pickupLng: b.pickupLng,
            dropLat: b.dropLat,
            dropLng: b.dropLng,
            driverLat: b.trip?.driverLocation?.lat ?? null,
            driverLng: b.trip?.driverLocation?.lng ?? null,
            driverHeading: b.trip?.driverLocation?.heading ?? null,
            status: effectiveStatus
        });
    }

    if (['completed', 'cancelled', 'rejected'].includes(effectiveStatus)) {
        stopCustomerTrackingPolling();
    }
}

async function pollCustomerTrackingOnce() {
    if (!activeTrackingRef || document.hidden) return;
    try {
        const res = await fetch(`./api/bookings/lookup?ref=${encodeURIComponent(activeTrackingRef)}&phone=${encodeURIComponent(activeTrackingPhone)}`, { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        if (data?.booking) updateConfirmTrackingUI(data.booking);
    } catch { /* retry next tick */ }
}

function startCustomerTrackingPolling(ref, phone) {
    stopCustomerTrackingPolling();
    activeTrackingRef = ref;
    activeTrackingPhone = phone || '';
    customerTrackTimer = setInterval(pollCustomerTrackingOnce, 5000);

    // Highlight Company WhatsApp fallback after 60s if still waiting for a driver
    customerFallbackTimer = setTimeout(() => {
        const waBtn = document.getElementById('confirm-whatsapp-link');
        const lbl = document.getElementById('confirm-fallback-label');
        if (waBtn) {
            waBtn.classList.remove('bg-white/10');
            waBtn.classList.add('bg-green-600', 'ring-2', 'ring-green-400');
        }
        if (lbl) lbl.textContent = 'No driver yet? Send to Company WhatsApp';
    }, 60000);
}

function showBookingConfirmation({ bookingRef, customerPhone, pickup, drop, pickupLat, pickupLng, dropLat, dropLng, rideDate, rideTime, estimatedFare, whatsappUrl }) {
    const card = document.getElementById('booking-confirm-card');
    if (!card) return;
    document.getElementById('confirm-booking-ref').textContent = bookingRef;
    document.getElementById('confirm-booking-meta').textContent = `${pickup} → ${drop} • ${rideDate} at ${rideTime}${estimatedFare ? ` • Offer ₹${Number(estimatedFare).toLocaleString('en-IN')}` : ''}`;
    const waLink = document.getElementById('confirm-whatsapp-link');
    const waLbl = document.getElementById('confirm-fallback-label');
    if (waLink) {
        waLink.href = whatsappUrl;
        waLink.classList.remove('bg-green-600', 'ring-2', 'ring-green-400');
        waLink.classList.add('bg-white/10');
    }
    if (waLbl) waLbl.textContent = 'Fallback: Message Company WhatsApp';
    card.classList.remove('hidden');
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    updateConfirmTrackingUI({
        status: 'open_bhara',
        pickup, drop, rideDate, rideTime,
        estimatedFare: estimatedFare || null,
        originalFare: estimatedFare || null,
        fareBoostTotal: 0,
        pickupLat, pickupLng, dropLat, dropLng,
        trip: null
    });
    startCustomerTrackingPolling(bookingRef, customerPhone || '');
    saveStoredBooking({ bookingRef, phone: customerPhone || '', pickup, drop, rideDate, rideTime, estimatedFare: estimatedFare || null });
    renderMyBookingsHistory();
    refreshIcons();
}

function copyBookingRef() {
    const ref = document.getElementById('confirm-booking-ref')?.textContent?.trim();
    if (!ref) return;
    navigator.clipboard?.writeText(ref).then(() => notify(`Copied ${ref}`)).catch(() => notify(ref));
}

function renderMyBookingsHistory() {
    const wrap = document.getElementById('my-bookings-history');
    const list = document.getElementById('my-bookings-list');
    if (!wrap || !list) return;
    const items = getStoredBookings();
    if (items.length === 0) {
        wrap.classList.add('hidden');
        return;
    }
    wrap.classList.remove('hidden');
    list.innerHTML = items.map((b) => `
        <button type="button" data-ref="${escapeHtml(b.bookingRef)}" data-phone="${escapeHtml(b.phone || '')}" class="my-bkg-item w-full text-left bg-slate-50 hover:bg-slate-100 border border-slate-200/70 rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2 transition">
            <div class="min-w-0">
                <p class="text-xs font-black text-slate-900 truncate">${escapeHtml(b.bookingRef)} • ${escapeHtml(b.pickup)} → ${escapeHtml(b.drop)}</p>
                <p class="text-[10px] font-semibold text-slate-500">${escapeHtml(b.rideDate)} ${escapeHtml(b.rideTime)}</p>
            </div>
            <span class="text-[10px] font-black uppercase text-blue-600 shrink-0">Track</span>
        </button>
    `).join('');
    list.querySelectorAll('.my-bkg-item').forEach((btn) => {
        btn.addEventListener('click', () => {
            const refEl = document.getElementById('lookup-ref');
            const phEl = document.getElementById('lookup-phone');
            if (refEl) refEl.value = btn.dataset.ref;
            if (phEl && btn.dataset.phone) phEl.value = btn.dataset.phone;
            trackBookingByRef(btn.dataset.ref, btn.dataset.phone);
        });
    });
}

async function lookupCustomerBooking(event) {
    event.preventDefault();
    const ref = document.getElementById('lookup-ref')?.value.trim().toUpperCase() || '';
    const phone = document.getElementById('lookup-phone')?.value.trim() || '';
    await trackBookingByRef(ref, phone);
}

async function trackBookingByRef(refCode, phoneOverride) {
    const resultEl = document.getElementById('lookup-result');
    if (!resultEl) return;
    const ref = String(refCode || '').trim().toUpperCase();
    const phone = phoneOverride !== undefined ? phoneOverride : (document.getElementById('lookup-phone')?.value.trim() || '');
    if (!ref) { notify('Enter your booking reference (e.g. DT-AB12CD)', 'error'); return; }
    const section = document.getElementById('customer-lookup-section');
    const refEl = document.getElementById('lookup-ref');
    if (refEl) refEl.value = ref;
    resultEl.classList.remove('hidden');
    resultEl.innerHTML = `<p class="text-xs text-slate-500 font-semibold py-2">Checking booking status…</p>`;
    try {
        const res = await fetch(`./api/bookings/lookup?ref=${encodeURIComponent(ref)}&phone=${encodeURIComponent(phone)}`, { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            resultEl.innerHTML = `<div class="bg-red-50 border border-red-200 rounded-2xl p-4 text-xs font-bold text-red-700">${escapeHtml(data.error || 'Booking not found.')}</div>`;
            return;
        }
        const b = data.booking;
        const meta = bookingBadgeMeta(b.trip?.status || b.status);
        const effectiveStatus = b.trip?.status || b.status;
        const canCancel = !['in_progress', 'completed', 'cancelled', 'rejected'].includes(effectiveStatus);
        const canBoostLookup = !b.trip && ['open_bhara', 'pending', 'confirmed'].includes(effectiveStatus);
        const boostTotal = Number(b.fareBoostTotal || 0);
        resultEl.innerHTML = `
            <div class="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2.5 text-xs">
                <div class="flex items-center justify-between gap-2">
                    <span class="font-black text-slate-900">${escapeHtml(b.bookingRef)}</span>
                    <span class="px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider ${meta.cls}">${escapeHtml(meta.label)}</span>
                </div>
                <p class="font-bold text-slate-800">${escapeHtml(b.pickup)} → ${escapeHtml(b.drop)}</p>
                <p class="text-slate-500">${escapeHtml(b.rideDate)} at ${escapeHtml(b.rideTime)} • ${escapeHtml(b.passengers)} guests • ${escapeHtml(b.luggage)} bags</p>
                ${(b.trip?.fare || b.estimatedFare) ? `<p class="font-black text-slate-900">${b.trip?.fare ? 'Confirmed Fare' : 'Current Offer'}: ₹${escapeHtml(Number(b.trip?.fare || b.estimatedFare).toLocaleString('en-IN'))}${boostTotal > 0 ? ` <span class="ml-1 px-2 py-0.5 rounded-full bg-orange-500 text-white text-[9px] font-black uppercase">Boosted +₹${escapeHtml(boostTotal.toLocaleString('en-IN'))}</span>` : ''}</p>` : ''}
                ${b.trip?.assignedDriverName ? `<p class="font-bold text-green-700">Assigned Driver: ${escapeHtml(b.trip.assignedDriverName)}${b.trip.assignedDriverPlate ? ` (${escapeHtml(b.trip.assignedDriverPlate)})` : ''}</p>` : ''}
                ${b.cancellationReason ? `<p class="text-red-700 font-semibold">Cancelled: ${escapeHtml(b.cancellationReason)}</p>` : ''}
                ${canBoostLookup ? `
                <div class="bg-amber-50 border border-yellow-300 rounded-xl p-2.5 space-y-1.5">
                    <p class="text-[10px] font-black uppercase tracking-wider text-slate-800">Need a driver faster? Offer more:</p>
                    <div class="grid grid-cols-3 gap-1.5">
                        <button type="button" onclick="boostCustomerFare(100)" class="py-1.5 rounded-lg bg-yellow-brand text-black text-[10px] font-black tap-scale">+₹100</button>
                        <button type="button" onclick="boostCustomerFare(200)" class="py-1.5 rounded-lg bg-yellow-brand text-black text-[10px] font-black tap-scale">+₹200</button>
                        <button type="button" onclick="boostCustomerFareCustom()" class="py-1.5 rounded-lg bg-slate-900 text-white text-[10px] font-black tap-scale">Custom</button>
                    </div>
                </div>` : ''}
                ${canCancel ? `<button type="button" onclick="cancelCustomerBooking('${escapeHtml(b.bookingRef)}')" class="w-full py-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-[10px] font-black uppercase tracking-wider tap-scale">Cancel Booking</button>` : ''}
            </div>
        `;
        const card = document.getElementById('booking-confirm-card');
        if (card) {
            document.getElementById('confirm-booking-ref').textContent = b.bookingRef;
            document.getElementById('confirm-booking-meta').textContent = `${b.pickup} → ${b.drop} • ${b.rideDate} at ${b.rideTime}${b.estimatedFare ? ` • Fare ₹${Number(b.estimatedFare).toLocaleString('en-IN')}` : ''}`;
            const waLink = document.getElementById('confirm-whatsapp-link');
            if (waLink) {
                const msg = `*TAXI BOOKING (FALLBACK)*\n🔖 Ref: ${b.bookingRef}\n📍 Pickup: ${b.pickup}\n🏁 Drop: ${b.drop}\n📅 Date: ${b.rideDate} ${b.rideTime}`;
                waLink.href = `https://wa.me/${b.fallbackWhatsApp || WHATSAPP_NUMBER}?text=${encodeURIComponent(msg)}`;
            }
            card.classList.remove('hidden');
            updateConfirmTrackingUI(b);
            if (!['completed', 'cancelled', 'rejected'].includes(b.trip?.status || b.status)) {
                startCustomerTrackingPolling(b.bookingRef, phone);
            }
        }
        section?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch {
        resultEl.innerHTML = `<div class="bg-red-50 border border-red-200 rounded-2xl p-4 text-xs font-bold text-red-700">Could not check status right now.</div>`;
    }
}

async function cancelCustomerBooking(refCode) {
    const reason = window.prompt('Please share a reason for cancelling:', 'Plans changed');
    if (reason === null) return;
    const phone = document.getElementById('lookup-phone')?.value.trim() || '';
    try {
        const res = await fetch(`./api/bookings/${encodeURIComponent(refCode)}/cancel`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phone, reason: reason.trim() || 'Cancelled by customer' })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            notify(data.error || 'Could not cancel booking.', 'error');
            return;
        }
        notify(`Booking ${refCode} cancelled`);
        await trackBookingByRef(refCode, phone);
    } catch {
        notify('Network error cancelling booking.', 'error');
    }
}

// --- DRIVER AVAILABILITY & PRIVATE DOCUMENTS ---
function renderDriverAvailabilityCard() {
    const card = document.getElementById('driver-availability-card');
    const pill = document.getElementById('driver-availability-pill');
    if (!card || !state.driverProfile) {
        card?.classList.add('hidden');
        return;
    }
    card.classList.remove('hidden');
    const current = state.driverProfile.availability || 'available';
    const meta = availabilityBadgeMeta(current);
    if (pill) {
        pill.textContent = meta.label;
        pill.className = `px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider ${meta.cls}`;
    }
    card.querySelectorAll('.drv-avail-btn').forEach((btn) => {
        const active = btn.dataset.avail === current;
        const activeCls = current === 'busy'
            ? 'bg-amber-500 text-white shadow-sm'
            : (current === 'offline' ? 'bg-slate-900 text-white shadow-sm' : 'bg-green-600 text-white shadow-sm');
        btn.className = `drv-avail-btn py-2.5 rounded-xl text-[10px] font-black uppercase tracking-wider transition ${active ? activeCls : 'bg-slate-100 text-slate-600'}`;
    });
}

async function setDriverAvailability(availability) {
    if (!state.driverProfile) return;
    try {
        const res = await authApi('/api/driver/availability', { method: 'PATCH', body: { availability } });
        state.driverProfile.availability = res.availability;
        renderDriverAvailabilityCard();
        notify(`Status set to ${availability.toUpperCase()}`);
    } catch { /* toasted */ }
}

const DOC_TYPE_LABELS = {
    dl: 'Driving License (DL)',
    rc: 'Vehicle RC',
    permit: 'Tourist / Hill Permit',
    insurance: 'Insurance Policy',
    vehicle_photo: 'Cab Front Photo'
};

async function loadDriverDocuments() {
    if (!state.user || !document.getElementById('driver-documents-card')) return;
    try {
        const res = await authApi('/api/driver/documents');
        state.driverDocuments = res.documents || [];
        renderDriverDocumentsSection();
    } catch { /* ignore */ }
}

function renderDriverDocumentsSection() {
    const card = document.getElementById('driver-documents-card');
    const list = document.getElementById('driver-documents-list');
    const pill = document.getElementById('driver-docs-count-pill');
    if (!card || !list) return;
    if (!state.driverProfile) {
        card.classList.add('hidden');
        return;
    }
    card.classList.remove('hidden');
    const docs = state.driverDocuments || [];
    if (pill) pill.textContent = `${docs.length}/5`;
    if (docs.length === 0) {
        list.innerHTML = `<p class="text-[11px] text-slate-400 font-semibold text-center py-2">No documents uploaded yet.</p>`;
        return;
    }
    list.innerHTML = docs.map((d) => {
        const badgeCls = d.status === 'approved' ? 'bg-green-100 text-green-800' : (d.status === 'rejected' ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800');
        return `
            <div class="bg-slate-50 border border-slate-200/80 rounded-2xl p-3 flex items-center justify-between gap-2">
                <div class="min-w-0">
                    <p class="text-xs font-black text-slate-900 truncate">${escapeHtml(DOC_TYPE_LABELS[d.docType] || d.docType)}</p>
                    <p class="text-[10px] text-slate-500 truncate">${escapeHtml(d.fileName)}</p>
                    ${d.reviewNote ? `<p class="text-[10px] font-semibold text-amber-800 mt-0.5">${escapeHtml(d.reviewNote)}</p>` : ''}
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                    <span class="px-2 py-0.5 rounded-full text-[9px] font-black uppercase ${badgeCls}">${escapeHtml(d.status)}</span>
                    <button type="button" data-del-doc="${escapeHtml(d.id)}" class="drv-doc-del text-[10px] font-bold text-red-600 px-1.5 py-1">Delete</button>
                </div>
            </div>
        `;
    }).join('');
    list.querySelectorAll('.drv-doc-del').forEach((btn) => {
        btn.addEventListener('click', () => deleteDriverDocument(btn.dataset.delDoc));
    });
}

function onDriverDocFileSelected(event) {
    const file = event.target?.files?.[0];
    const label = document.getElementById('drv-doc-file-label');
    if (!file) {
        state.pendingDocUpload = null;
        if (label) label.textContent = 'Choose JPG, PNG, WebP or PDF (max 400 KB)';
        return;
    }
    if (file.type === 'application/pdf') {
        if (file.size > 400 * 1024) {
            notify('PDF must be under 400 KB.', 'error');
            event.target.value = '';
            return;
        }
        const reader = new FileReader();
        reader.onload = () => {
            state.pendingDocUpload = { fileName: file.name, mimeType: file.type, dataUrl: String(reader.result || '') };
            if (label) label.textContent = `Selected: ${file.name}`;
        };
        reader.readAsDataURL(file);
        return;
    }
    // Compress images cleanly on client before uploading
    const img = new Image();
    const reader = new FileReader();
    reader.onload = () => {
        img.onload = () => {
            const maxDim = 1000;
            const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(img.width * scale));
            canvas.height = Math.max(1, Math.round(img.height * scale));
            canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
            if (dataUrl.length > 540000) {
                notify('Compressed image is still too large. Choose a smaller photo.', 'error');
                return;
            }
            state.pendingDocUpload = { fileName: file.name, mimeType: 'image/jpeg', dataUrl };
            if (label) label.textContent = `Ready: ${file.name}`;
        };
        img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
}

async function uploadDriverDocument(event) {
    event.preventDefault();
    if (!state.pendingDocUpload) {
        notify('Select a document file first.', 'error');
        return;
    }
    const docType = document.getElementById('drv-doc-type')?.value || 'dl';
    const btn = document.getElementById('drv-doc-upload-btn');
    if (btn) btn.disabled = true;
    try {
        await authApi('/api/driver/documents', {
            method: 'POST',
            body: { docType, ...state.pendingDocUpload }
        });
        state.pendingDocUpload = null;
        const fileEl = document.getElementById('drv-doc-file');
        const label = document.getElementById('drv-doc-file-label');
        if (fileEl) fileEl.value = '';
        if (label) label.textContent = 'Choose JPG, PNG, WebP or PDF (max 400 KB)';
        notify('Document uploaded for verification!');
        await loadDriverDocuments();
    } catch { /* toasted */ }
    finally {
        if (btn) btn.disabled = false;
    }
}

async function deleteDriverDocument(docId) {
    try {
        await authApi(`/api/driver/documents/${encodeURIComponent(docId)}`, { method: 'DELETE' });
        state.driverDocuments = state.driverDocuments.filter((d) => d.id !== docId);
        renderDriverDocumentsSection();
        notify('Document removed');
    } catch { /* toasted */ }
}

// --- ADMIN: DRIVER DOCS REVIEW, PRICING, CATALOG & REPORTS ---
async function openAdminDriverDocs(driverId, driverName) {
    const nameEl = document.getElementById('admin-docs-driver-name');
    const listEl = document.getElementById('admin-docs-list');
    if (nameEl) nameEl.textContent = driverName || driverId;
    if (listEl) listEl.innerHTML = `<p class="text-xs text-slate-500 font-semibold py-4 text-center">Loading documents…</p>`;
    openAdminModal('admin-docs-modal');
    try {
        const res = await authApi(`/api/admin/drivers/${encodeURIComponent(driverId)}/documents`);
        const docs = res.documents || [];
        if (docs.length === 0) {
            listEl.innerHTML = `<p class="text-xs text-slate-500 font-semibold py-6 text-center">No verification documents uploaded yet.</p>`;
            return;
        }
        listEl.innerHTML = docs.map((d) => {
            const isPdf = d.mimeType === 'application/pdf';
            const badgeCls = d.status === 'approved' ? 'bg-green-100 text-green-800' : (d.status === 'rejected' ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800');
            return `
                <div class="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 space-y-2.5">
                    <div class="flex items-center justify-between gap-2">
                        <p class="text-xs font-black text-slate-900">${escapeHtml(DOC_TYPE_LABELS[d.docType] || d.docType)}</p>
                        <span class="px-2 py-0.5 rounded-full text-[9px] font-black uppercase ${badgeCls}">${escapeHtml(d.status)}</span>
                    </div>
                    ${isPdf
                        ? `<a href="${escapeHtml(d.dataUrl)}" download="${escapeHtml(d.fileName)}" class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-slate-200 text-xs font-bold text-blue-700">Download PDF (${escapeHtml(d.fileName)})</a>`
                        : `<img src="${escapeHtml(d.dataUrl)}" alt="${escapeHtml(d.docType)}" class="w-full max-h-56 object-contain rounded-xl bg-slate-900">`}
                    <input type="text" data-doc-note="${escapeHtml(d.id)}" value="${escapeHtml(d.reviewNote || '')}" placeholder="Reviewer note (optional)" class="form-input w-full px-3 py-2 rounded-xl text-xs font-semibold outline-none">
                    <div class="grid grid-cols-2 gap-2">
                        <button type="button" onclick="reviewAdminDocument('${escapeHtml(d.id)}', 'approved', '${escapeHtml(driverId)}', '${escapeHtml(driverName)}')" class="py-2 rounded-xl bg-green-600 text-white text-[10px] font-black uppercase tracking-wider tap-scale">Approve</button>
                        <button type="button" onclick="reviewAdminDocument('${escapeHtml(d.id)}', 'rejected', '${escapeHtml(driverId)}', '${escapeHtml(driverName)}')" class="py-2 rounded-xl bg-red-600 text-white text-[10px] font-black uppercase tracking-wider tap-scale">Reject</button>
                    </div>
                </div>
            `;
        }).join('');
    } catch {
        listEl.innerHTML = `<p class="text-xs text-red-700 font-semibold py-4 text-center">Could not load documents.</p>`;
    }
}

async function reviewAdminDocument(docId, status, driverId, driverName) {
    const noteEl = document.querySelector(`[data-doc-note="${CSS.escape(docId)}"]`);
    const reviewNote = noteEl ? noteEl.value.trim() : '';
    try {
        await authApi(`/api/admin/documents/${encodeURIComponent(docId)}`, {
            method: 'PATCH',
            body: { status, reviewNote }
        });
        notify(`Document ${status}`);
        await Promise.all([refreshAdminOverview(), openAdminDriverDocs(driverId, driverName)]);
    } catch { /* toasted */ }
}

function renderAdminPricingEditor() {
    const p = state.pricing;
    if (!p) return;
    const set = (id, v) => { const el = document.getElementById(id); if (el && document.activeElement !== el) el.value = v; };
    set('prc-base', p.baseFare ?? 250);
    set('prc-perkm', p.perKmRate ?? 28);
    set('prc-min', p.minimumFare ?? 300);
    set('prc-hill', p.hillSurchargePercent ?? 15);
    set('prc-night', p.nightSurchargePercent ?? 20);

    const multGrid = document.getElementById('prc-multipliers-grid');
    if (multGrid && p.vehicleMultipliers && !multGrid.dataset.rendered) {
        multGrid.dataset.rendered = '1';
        multGrid.innerHTML = Object.entries(p.vehicleMultipliers).map(([k, v]) => `
            <div>
                <label class="block text-[9px] font-black uppercase tracking-wider text-slate-400 px-1 mb-1 truncate">${escapeHtml(k.split('(')[0].trim())} ×</label>
                <input type="number" step="0.05" min="0.3" max="5" data-mult-key="${escapeHtml(k)}" value="${escapeHtml(v)}" class="prc-mult-input form-input w-full px-3 py-2.5 rounded-xl text-xs font-bold outline-none">
            </div>
        `).join('');
    }

    const catEl = document.getElementById('admin-catalog-editor');
    const c = state.catalog;
    if (catEl && c && !catEl.dataset.rendered) {
        catEl.dataset.rendered = '1';
        const sectionHtml = (title, key, list) => `
            <div class="space-y-2">
                <p class="text-[10px] font-black uppercase tracking-wider text-slate-400">${title}</p>
                ${(list || []).map((item, idx) => `
                    <div class="flex items-center gap-2">
                        <span class="flex-1 text-xs font-bold text-slate-700 truncate">${escapeHtml(item.name)}</span>
                        <input type="number" min="0" max="100000" data-cat-group="${key}" data-cat-idx="${idx}" value="${escapeHtml(item.price || 0)}" class="cat-price-input w-24 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-black text-right outline-none">
                    </div>
                `).join('')}
            </div>
        `;
        catEl.innerHTML = [
            sectionHtml('Sightseeing Packages (₹)', 'sightseeing', c.sightseeing),
            sectionHtml('Airport / Station Transfers (₹)', 'transfers', c.transfers),
            sectionHtml('Hyperlocal Rides (₹)', 'hyperlocal', c.hyperlocal)
        ].join('');
    }
}

async function saveAdminPricing(event) {
    event.preventDefault();
    const vehicleMultipliers = {};
    document.querySelectorAll('.prc-mult-input').forEach((inp) => {
        vehicleMultipliers[inp.dataset.multKey] = Number(inp.value) || 1;
    });
    const body = {
        baseFare: Number(document.getElementById('prc-base')?.value || 0),
        perKmRate: Number(document.getElementById('prc-perkm')?.value || 0),
        minimumFare: Number(document.getElementById('prc-min')?.value || 0),
        hillSurchargePercent: Number(document.getElementById('prc-hill')?.value || 0),
        nightSurchargePercent: Number(document.getElementById('prc-night')?.value || 0),
        vehicleMultipliers
    };
    try {
        const res = await authApi('/api/admin/pricing', { method: 'PATCH', body });
        state.pricing = res;
        notify('Pricing rules saved!');
        refreshLiveFareEstimate();
    } catch { /* toasted */ }
}

async function saveAdminCatalogPrices() {
    if (!state.catalog) return;
    const next = JSON.parse(JSON.stringify(state.catalog));
    document.querySelectorAll('.cat-price-input').forEach((inp) => {
        const group = inp.dataset.catGroup;
        const idx = Number(inp.dataset.catIdx);
        if (next[group]?.[idx]) next[group][idx].price = Number(inp.value) || 0;
    });
    try {
        const res = await authApi('/api/admin/catalog', { method: 'PUT', body: next });
        state.catalog = res;
        if (typeof window.renderDynamicCatalog === 'function') window.renderDynamicCatalog(res);
        notify('Route prices updated!');
    } catch { /* toasted */ }
}

async function downloadAdminReport(entity, format) {
    try {
        const token = await state.user.getIdToken();
        const res = await fetch(`./api/admin/reports/export?entity=${encodeURIComponent(entity)}&format=${encodeURIComponent(format)}`, {
            headers: { Authorization: `Bearer ${token}` }
        });
        if (!res.ok) {
            notify('Could not export report.', 'error');
            return;
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `darjeeling-taxi-${entity}-${new Date().toISOString().split('T')[0]}.${format}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        notify(`Downloaded ${entity.toUpperCase()} ${format.toUpperCase()}`);
    } catch {
        notify('Report download failed.', 'error');
    }
}

// --- EXPOSE HANDLERS ---
window.signInWithGoogle = signInWithGoogle;
window.signOutUser = signOutUser;
window.submitDriverPortalForm = submitDriverPortalForm;
window.toggleDriverEditForm = toggleDriverEditForm;
window.switchDriverTab = switchDriverTab;
window.openDriverDashboardTab = openDriverDashboardTab;
window.syncDriverBottomBarActive = syncDriverBottomBarActive;
window.refreshDriverVara = refreshDriverVara;
window.submitDriverVara = submitDriverVara;
window.setDriverAvailability = setDriverAvailability;
window.onDriverDocFileSelected = onDriverDocFileSelected;
window.uploadDriverDocument = uploadDriverDocument;
window.handleDriverPhotoFile = handleDriverPhotoFile;
window.clearDriverPhoto = clearDriverPhoto;
window.sendDriverDocsWhatsApp = sendDriverDocsWhatsApp;
window.setMyTripFilter = setMyTripFilter;
window.loadPublicDrivers = loadPublicDrivers;
window.openDriverProfile = openDriverProfile;
window.resolveHomeBookingWhatsApp = resolveHomeBookingWhatsApp;
window.refreshLiveFareEstimate = refreshLiveFareEstimate;
window.showBookingConfirmation = showBookingConfirmation;
window.copyBookingRef = copyBookingRef;
window.lookupCustomerBooking = lookupCustomerBooking;
window.trackBookingByRef = trackBookingByRef;
window.cancelCustomerBooking = cancelCustomerBooking;
window.switchAdminTab = switchAdminTab;
window.setBookingWhatsAppMode = setBookingWhatsAppMode;
window.selectAdminHeroMediaType = selectAdminHeroMediaType;
window.updateAdminHeroPreview = updateAdminHeroPreview;
window.saveAdminHeroMedia = saveAdminHeroMedia;
window.resetAdminHeroMedia = resetAdminHeroMedia;
window.toggleHeroYouTubeMute = toggleHeroYouTubeMute;
window.saveAdminPricing = saveAdminPricing;
window.saveAdminCatalogPrices = saveAdminCatalogPrices;
window.openAdminDriverDocs = openAdminDriverDocs;
window.reviewAdminDocument = reviewAdminDocument;
window.downloadAdminReport = downloadAdminReport;
// --- DRIVER LIVE GPS STREAMING & PROXIMITY BHARA POLLING ---
let driverGpsWatchId = null;
let driverGpsLastSentAt = 0;
let driverVaraPollTimer = null;

function stopDriverProximityPolling() {
    if (driverVaraPollTimer) { clearInterval(driverVaraPollTimer); driverVaraPollTimer = null; }
}

function startDriverProximityPolling() {
    stopDriverProximityPolling();
    if (!document.getElementById('driver-vara-available')) return;
    driverVaraPollTimer = setInterval(() => {
        if (!document.hidden && state.user && state.driverProfile?.verificationStatus === 'verified') {
            refreshDriverVara();
        }
    }, 8000);
}

function setDriverGpsUI(active, text) {
    const statusEl = document.getElementById('driver-gps-status');
    const btnEl = document.getElementById('driver-gps-toggle-btn');
    if (statusEl) {
        statusEl.textContent = text || (active ? 'Live GPS sharing active' : 'GPS off • using base stand for proximity');
        statusEl.className = `text-[10px] font-bold truncate ${active ? 'text-green-700' : 'text-slate-500'}`;
    }
    if (btnEl) {
        btnEl.textContent = active ? 'Stop GPS' : 'Share GPS';
        btnEl.className = `shrink-0 px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider tap-scale ${active ? 'bg-green-600 text-white' : 'bg-slate-900 text-yellow-brand'}`;
    }
}

async function pushDriverCoords(pos) {
    const now = Date.now();
    if (now - driverGpsLastSentAt < 4000) return;
    driverGpsLastSentAt = now;
    const lat = pos.coords.latitude;
    const lng = pos.coords.longitude;
    const heading = Number.isFinite(pos.coords.heading) ? pos.coords.heading : null;
    const speed = Number.isFinite(pos.coords.speed) ? pos.coords.speed : null;

    setDriverGpsUI(true, `Live GPS active (${lat.toFixed(4)}, ${lng.toFixed(4)})`);
    try {
        await authApi('/api/driver/location', { method: 'POST', body: { lat, lng, heading } });
        const activeTrip = (state.driverTrips || []).find((t) => ['assigned', 'accepted', 'driver_arriving', 'in_progress'].includes(t.status));
        if (activeTrip) {
            await authApi(`/api/driver/trips/${encodeURIComponent(activeTrip.id)}/location`, {
                method: 'POST',
                body: { lat, lng, heading, speed }
            });
        }
    } catch { /* retry on next GPS fix */ }
}

function toggleDriverLiveGps() {
    if (driverGpsWatchId !== null) {
        navigator.geolocation?.clearWatch(driverGpsWatchId);
        driverGpsWatchId = null;
        setDriverGpsUI(false);
        notify('Live GPS sharing stopped');
        return;
    }
    if (!navigator.geolocation) {
        notify('GPS is not supported on this device.', 'error');
        return;
    }
    if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
    }
    driverGpsLastSentAt = 0;
    setDriverGpsUI(true, 'Locating GPS…');
    driverGpsWatchId = navigator.geolocation.watchPosition(
        pushDriverCoords,
        () => {
            navigator.geolocation.clearWatch(driverGpsWatchId);
            driverGpsWatchId = null;
            setDriverGpsUI(false, 'GPS permission denied • using base stand');
            notify('Allow location access to share live navigation.', 'error');
        },
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 }
    );
    notify('Live GPS sharing enabled!');
}

function buildCustomBoostPayload(currentFare, label = 'new fare offer') {
    const base = Number.isFinite(Number(currentFare)) && Number(currentFare) > 0 ? Math.round(Number(currentFare)) : 0;
    const raw = window.prompt(`Enter ${label} in ₹ (must be higher than ₹${base}):`, String(base + 150));
    if (raw === null) return null;
    const val = Math.round(Number(String(raw).replace(/[^\d.]/g, '')));
    if (!Number.isFinite(val) || val <= base) {
        notify(`Enter an amount higher than ₹${base}.`, 'error');
        return null;
    }
    return { newFare: val };
}

async function boostCustomerFare(addAmount) {
    if (!activeTrackingRef) {
        notify('Open a live booking first to raise the fare.', 'error');
        return;
    }
    try {
        const res = await fetch(`./api/bookings/${encodeURIComponent(activeTrackingRef)}/boost-fare`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phone: activeTrackingPhone, addAmount: Number(addAmount) })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            notify(data.error || 'Could not raise fare offer.', 'error');
            return;
        }
        notify(`Offer raised to ₹${Number(data.estimatedFare || 0).toLocaleString('en-IN')}! Drivers notified.`);
        await pollCustomerTrackingOnce();
    } catch {
        notify('Network error while raising fare offer.', 'error');
    }
}

async function boostCustomerFareCustom() {
    if (!activeTrackingRef) {
        notify('Open a live booking first to raise the fare.', 'error');
        return;
    }
    const metaText = document.getElementById('confirm-booking-meta')?.textContent || '';
    const match = metaText.match(/Offer ₹([\d,]+)/);
    const current = match ? Number(match[1].replace(/,/g, '')) : 0;
    const payload = buildCustomBoostPayload(current, 'your higher fare offer');
    if (!payload) return;
    try {
        const res = await fetch(`./api/bookings/${encodeURIComponent(activeTrackingRef)}/boost-fare`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phone: activeTrackingPhone, ...payload })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            notify(data.error || 'Could not raise fare offer.', 'error');
            return;
        }
        notify(`Offer raised to ₹${Number(data.estimatedFare || 0).toLocaleString('en-IN')}! Drivers notified.`);
        await pollCustomerTrackingOnce();
    } catch {
        notify('Network error while raising fare offer.', 'error');
    }
}

async function boostAdminBooking(id, addAmount, custom = false) {
    const b = state.allBookings.find((x) => x.id === id);
    const payload = custom
        ? buildCustomBoostPayload(b?.estimatedFare || 0, 'new driver offer')
        : { addAmount: Number(addAmount) };
    if (!payload) return;
    try {
        const data = await authApi(`/api/admin/bookings/${encodeURIComponent(id)}/boost-fare`, {
            method: 'POST',
            body: payload
        });
        notify(`Booking offer raised to ₹${Number(data.estimatedFare || 0).toLocaleString('en-IN')}!`);
        await refreshAdminOverview();
    } catch { /* toasted */ }
}

async function boostAdminTrip(id, addAmount, custom = false) {
    const t = state.allTrips.find((x) => x.id === id);
    const payload = custom
        ? buildCustomBoostPayload(t?.fare || 0, 'new trip offer')
        : { addAmount: Number(addAmount) };
    if (!payload) return;
    try {
        const data = await authApi(`/api/admin/trips/${encodeURIComponent(id)}/boost-fare`, {
            method: 'POST',
            body: payload
        });
        notify(`Trip offer raised to ₹${Number(data.fare || 0).toLocaleString('en-IN')}!`);
        await refreshAdminOverview();
    } catch { /* toasted */ }
}

async function boostMyVara(id, addAmount, custom = false) {
    const v = (state.varaMine || []).find((x) => x.id === id);
    const payload = custom
        ? buildCustomBoostPayload(v?.fare || 0, 'new vara payout')
        : { addAmount: Number(addAmount) };
    if (!payload) return;
    try {
        const data = await authApi(`/api/driver/vara/${encodeURIComponent(id)}/boost-fare`, {
            method: 'POST',
            body: payload
        });
        notify(`Vara payout raised to ₹${Number(data.fare || 0).toLocaleString('en-IN')}!`);
        await refreshDriverVara();
    } catch { /* toasted */ }
}

window.toggleDriverLiveGps = toggleDriverLiveGps;
window.dismissVaraAlert = dismissVaraAlert;
window.boostCustomerFare = boostCustomerFare;
window.boostCustomerFareCustom = boostCustomerFareCustom;
window.boostAdminBooking = boostAdminBooking;
window.boostAdminTrip = boostAdminTrip;
window.boostMyVara = boostMyVara;
window.setBookingFilter = setBookingFilter;
window.setDriverFilter = setDriverFilter;
window.setTripFilter = setTripFilter;
window.refreshAdminOverview = refreshAdminOverview;
window.submitNewTrip = submitNewTrip;
window.saveAdminDriverEdit = saveAdminDriverEdit;
window.saveAdminTripEdit = saveAdminTripEdit;
window.confirmConvertBooking = confirmConvertBooking;
window.closeAdminModal = closeAdminModal;

// --- BOOTSTRAP ---
async function initPortal() {
    loadPublicDrivers();
    renderMyBookingsHistory();
    fetch('./api/settings/public', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
            if (!data) return;
            if (data.pricing) state.pricing = data.pricing;
            if (data.catalog) {
                state.catalog = data.catalog;
                if (typeof window.renderDynamicCatalog === 'function') window.renderDynamicCatalog(data.catalog);
            }
            refreshLiveFareEstimate();
        })
        .catch(() => {});

    try {
        const res = await fetch('./firebase-applet-config.json', { cache: 'no-store' });
        if (!res.ok) throw new Error('Failed to load app configuration');
        const firebaseConfig = await res.json();
        const app = initializeApp(firebaseConfig);
        state.auth = getAuth(app);
        state.db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

        onAuthStateChanged(state.auth, (user) => {
            state.user = user;
            attachListenersForUser(user);
            if (user) {
                loadDriverDocuments();
                startDriverProximityPolling();
            } else {
                stopDriverProximityPolling();
                if (driverGpsWatchId !== null) {
                    navigator.geolocation?.clearWatch(driverGpsWatchId);
                    driverGpsWatchId = null;
                }
            }
        });
    } catch (err) {
        console.error('Portal init error:', err);
    }

    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = tomorrow.toISOString().split('T')[0];

    const tripDateEl = document.getElementById('trip-date');
    const tripTimeEl = document.getElementById('trip-time');
    if (tripDateEl && !tripDateEl.value) tripDateEl.value = tomorrowStr;
    if (tripTimeEl && !tripTimeEl.value) tripTimeEl.value = '09:00';

    const varaDateEl = document.getElementById('vara-date');
    const varaTimeEl = document.getElementById('vara-time');
    if (varaDateEl && !varaDateEl.value) varaDateEl.value = tomorrowStr;
    if (varaTimeEl && !varaTimeEl.value) varaTimeEl.value = '09:00';
}

initPortal();
