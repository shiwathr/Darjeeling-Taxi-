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
const WHATSAPP_NUMBER = '918207219672';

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
    driverSummary: { tripsCompleted: 0, reviewCount: 0, avgRating: 0, reviews: [] },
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
    settings: { bookingWhatsAppMode: 'company', companyWhatsApp: WHATSAPP_NUMBER },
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
        case 'accepted': return { label: 'Accepted', cls: 'bg-blue-100 text-blue-800' };
        case 'converted': return { label: 'Trip Created', cls: 'bg-green-100 text-green-800' };
        case 'rejected': return { label: 'Rejected', cls: 'bg-red-100 text-red-800' };
        default: return { label: 'Pending', cls: 'bg-amber-100 text-amber-800' };
    }
}

function tripStatusBadge(status) {
    switch (status) {
        case 'open': return { label: 'Open', cls: 'bg-slate-100 text-slate-700' };
        case 'assigned': return { label: 'Assigned', cls: 'bg-blue-100 text-blue-800' };
        case 'accepted': return { label: 'Accepted', cls: 'bg-indigo-100 text-indigo-800' };
        case 'in_progress': return { label: 'In Progress', cls: 'bg-amber-100 text-amber-800' };
        case 'completed': return { label: 'Completed', cls: 'bg-green-100 text-green-800' };
        case 'cancelled': return { label: 'Cancelled', cls: 'bg-red-100 text-red-800' };
        default: return { label: status || 'Open', cls: 'bg-slate-100 text-slate-700' };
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
            companyWhatsApp: data.companyWhatsApp || WHATSAPP_NUMBER
        };
        updateHomeDriversSubtitle();
        renderHomePreferredDriverSelect();
        renderAdminWhatsAppToggle();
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
        const initials = (d.name || 'D').trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
        const ratingText = d.reviewCount > 0 ? `${d.avgRating.toFixed(1)} (${d.reviewCount})` : 'New';
        const target = whatsappTargetForDriver(d);
        const bookMsg = encodeURIComponent(`*HYPERLOCAL RIDE REQUEST*\nPreferred Driver: ${d.name} (${d.vehicleType})\n--------------------------\nHello, I need a quick local ride in Darjeeling town.`);
        return `
            <article class="bg-white rounded-[2rem] p-5 card-shadow border border-gray-100 space-y-3.5">
                <div class="flex items-start gap-3.5">
                    <div class="w-12 h-12 shrink-0 rounded-2xl bg-slate-900 text-yellow-brand flex items-center justify-center text-base font-black">${escapeHtml(initials)}</div>
                    <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-1.5">
                            <h4 class="text-base font-black text-slate-900 truncate">${escapeHtml(d.name)}</h4>
                            <i data-lucide="badge-check" class="w-4 h-4 text-green-600 shrink-0"></i>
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
        const initials = (d.name || 'D').trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
        const ratingText = d.reviewCount > 0 ? `${d.avgRating.toFixed(1)} (${d.reviewCount})` : 'New';
        const services = (d.services || []).slice(0, 3).map((s) => `<span class="px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 text-[9px] font-bold">${escapeHtml(s)}</span>`).join('');
        return `
            <div data-open-driver="${escapeHtml(d.id)}" class="public-driver-card bg-white rounded-[2.5rem] p-5 card-shadow border border-gray-100 tap-scale cursor-pointer space-y-4">
                <div class="flex items-start gap-4">
                    <div class="w-14 h-14 shrink-0 rounded-2xl bg-slate-900 text-yellow-brand flex items-center justify-center text-lg font-black">${escapeHtml(initials)}</div>
                    <div class="flex-1 min-w-0">
                        <div class="flex items-center gap-1.5 flex-wrap">
                            <h3 class="text-base font-black text-slate-900 truncate">${escapeHtml(d.name)}</h3>
                            <i data-lucide="badge-check" class="w-4 h-4 text-green-600 shrink-0"></i>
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

    const initials = (d.name || 'D').trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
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

    content.innerHTML = `
        <!-- Hero Profile Card -->
        <div class="bg-slate-900 text-white rounded-[2.5rem] p-7 card-shadow relative overflow-hidden">
            <div class="absolute -right-8 -top-8 w-36 h-36 bg-yellow-brand/15 rounded-full pointer-events-none"></div>
            <div class="relative z-10">
                <div class="flex items-center gap-4">
                    <div class="w-16 h-16 shrink-0 rounded-[1.25rem] bg-yellow-brand text-black flex items-center justify-center text-xl font-black shadow-lg">${escapeHtml(initials)}</div>
                    <div class="min-w-0">
                        <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-green-500/20 text-green-300 text-[9px] font-black uppercase tracking-wider">
                            <i data-lucide="badge-check" class="w-3 h-3"></i> Verified Partner
                        </span>
                        <h2 class="text-2xl font-black mt-1 truncate">${escapeHtml(d.name)}</h2>
                        <p class="text-xs text-slate-400 truncate">${escapeHtml(d.base || 'Darjeeling')}</p>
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
        set('drv-phone', profile.phone || '');
        set('drv-vehicle-type', profile.vehicleType || '');
        set('drv-plate', profile.plate || '');
        set('drv-exp', profile.exp || '');
        set('drv-model', profile.model || '');
        set('drv-license', profile.license || '');
        set('drv-base', profile.base || '');
        set('drv-languages', profile.languages || '');
        set('drv-bio', profile.bio || '');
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

function renderDriverPortal() {
    const authGate = document.getElementById('driver-auth-gate');
    const portalBody = document.getElementById('driver-portal-body');
    const accountBar = document.getElementById('driver-account-bar');
    const statusCard = document.getElementById('driver-status-card');
    const tripsSection = document.getElementById('driver-trips-section');
    const tripsList = document.getElementById('driver-trips-list');
    const reviewsSection = document.getElementById('driver-reviews-section');
    const reviewsList = document.getElementById('driver-reviews-list');
    const reviewsPill = document.getElementById('driver-reviews-rating-pill');
    const formCard = document.getElementById('driver-form-card');
    const formHeading = document.getElementById('driver-form-heading');
    const formSubmitLabel = document.getElementById('driver-form-submit-label');
    if (!authGate || !portalBody) return;

    const user = state.user;
    if (!user) {
        authGate.classList.remove('hidden');
        portalBody.classList.add('hidden');
        if (window.self !== window.top) showPopupFallback();
        refreshIcons();
        return;
    }

    authGate.classList.add('hidden');
    portalBody.classList.remove('hidden');

    const admin = isSuperAdmin(user);
    const initials = (user.displayName || user.email || 'D').trim().charAt(0).toUpperCase();
    accountBar.innerHTML = `
        <div class="flex items-center justify-between gap-3">
            <div class="flex items-center gap-3 min-w-0">
                <div class="w-10 h-10 rounded-full bg-slate-900 text-yellow-brand flex items-center justify-center text-sm font-black shrink-0">${escapeHtml(initials)}</div>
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
    if (!profile) {
        statusCard.classList.add('hidden');
        tripsSection.classList.add('hidden');
        reviewsSection?.classList.add('hidden');
        formCard.classList.remove('hidden');
        if (formHeading) formHeading.textContent = 'Complete Driver Registration';
        if (formSubmitLabel) formSubmitLabel.textContent = 'Submit Registration';
        populateDriverForm(null, user);
        refreshIcons();
        return;
    }

    const meta = statusBadgeMeta(profile.verificationStatus);
    const localCompleted = state.driverTrips.filter((t) => t.status === 'completed').length;
    const tripsCompleted = Math.max(localCompleted, Number(state.driverSummary.tripsCompleted || 0));
    const reviewCount = Number(state.driverSummary.reviewCount || 0);
    const avgRating = Number(state.driverSummary.avgRating || 0);

    const noteHtml = profile.adminNote
        ? `<div class="mt-3 p-3 rounded-xl bg-white/80 border border-slate-200/70 text-xs text-slate-700"><strong class="text-slate-900">Owner note:</strong> ${escapeHtml(profile.adminNote)}</div>`
        : '';

    statusCard.classList.remove('hidden');
    statusCard.innerHTML = `
        <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
                <span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider border ${meta.cls}">
                    <i data-lucide="${meta.icon}" class="w-3.5 h-3.5"></i> ${meta.label}
                </span>
                <h4 class="text-lg font-black text-slate-900 mt-3 truncate">${escapeHtml(profile.name)}</h4>
                <p class="text-xs font-semibold text-slate-600 mt-0.5">${escapeHtml(profile.plate)} • ${escapeHtml(profile.vehicleType)}</p>
                <p class="text-[11px] text-slate-500 mt-1">${escapeHtml(profile.base)} • ${escapeHtml(profile.exp)}${profile.languages ? ` • ${escapeHtml(profile.languages)}` : ''}</p>
                ${profile.bio ? `<p class="text-xs text-slate-600 mt-2 leading-relaxed">${escapeHtml(profile.bio)}</p>` : ''}
            </div>
            <button type="button" onclick="toggleDriverEditForm()" class="px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-700 text-[10px] font-black uppercase tracking-wider tap-scale shrink-0">
                ${state.editingDriverProfile ? 'Close Edit' : 'Edit'}
            </button>
        </div>

        <div class="grid grid-cols-3 gap-2 mt-4">
            <div class="bg-slate-50 rounded-2xl p-3 text-center">
                <p class="text-base font-black text-slate-900">${escapeHtml(tripsCompleted)}</p>
                <p class="text-[8px] font-black uppercase tracking-wider text-slate-400">Completed</p>
            </div>
            <div class="bg-yellow-50 rounded-2xl p-3 text-center">
                <p class="text-base font-black text-yellow-700">${reviewCount > 0 ? `${escapeHtml(avgRating.toFixed(1))}★` : 'New'}</p>
                <p class="text-[8px] font-black uppercase tracking-wider text-yellow-700/70">Rating</p>
            </div>
            <div class="bg-slate-50 rounded-2xl p-3 text-center">
                <p class="text-base font-black text-slate-900">${escapeHtml(reviewCount)}</p>
                <p class="text-[8px] font-black uppercase tracking-wider text-slate-400">Reviews</p>
            </div>
        </div>

        ${noteHtml}
        <div class="flex flex-wrap gap-2 mt-4">
            <button type="button" onclick="sendDriverDocsWhatsApp()" class="px-4 py-2.5 rounded-xl bg-green-600 text-white text-[11px] font-bold tap-scale inline-flex items-center gap-1.5">
                <i data-lucide="message-circle" class="w-4 h-4"></i> Send Docs
            </button>
            ${profile.verificationStatus === 'verified' ? `<button type="button" id="driver-view-public-btn" class="px-4 py-2.5 rounded-xl bg-slate-900 text-yellow-brand text-[11px] font-bold tap-scale inline-flex items-center gap-1.5"><i data-lucide="external-link" class="w-4 h-4"></i> Public Profile</button>` : ''}
        </div>
    `;

    document.getElementById('driver-view-public-btn')?.addEventListener('click', () => openDriverProfile(profile.id || user.uid));

    formCard.classList.toggle('hidden', !state.editingDriverProfile);
    if (formHeading) formHeading.textContent = 'Update Vehicle & Profile';
    if (formSubmitLabel) formSubmitLabel.textContent = 'Save Profile Updates';
    if (state.editingDriverProfile) populateDriverForm(profile, user);

    // Filter pills for driver's trips
    document.querySelectorAll('.drv-my-trip-filter').forEach((btn) => {
        const active = btn.dataset.filter === state.myTripFilter;
        btn.className = `drv-my-trip-filter px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-wider transition ${active ? 'bg-slate-900 text-yellow-brand' : 'bg-slate-100 text-slate-600'}`;
    });

    tripsSection.classList.remove('hidden');
    const allMyTrips = sortTripsDesc(state.driverTrips);
    const trips = allMyTrips.filter((t) => {
        if (state.myTripFilter === 'active') return ['assigned', 'accepted', 'in_progress'].includes(t.status);
        if (state.myTripFilter === 'completed') return t.status === 'completed';
        return true;
    });

    if (trips.length === 0) {
        tripsList.innerHTML = `
            <div class="bg-white rounded-[2rem] border border-gray-100 p-6 text-center card-shadow">
                <i data-lucide="calendar-clock" class="w-8 h-8 text-slate-300 mx-auto mb-2"></i>
                <p class="text-sm font-bold text-slate-700">${state.myTripFilter === 'completed' ? 'No completed trips yet' : 'No trips in this view'}</p>
                <p class="text-xs text-slate-400 mt-1">${profile.verificationStatus === 'verified' ? 'Trips assigned to you by dispatch appear here live.' : 'Once verified by the owner, trips can be assigned to you.'}</p>
            </div>
        `;
    } else {
        tripsList.innerHTML = trips.map((t) => {
            const tb = tripStatusBadge(t.status);
            const verified = profile.verificationStatus === 'verified';
            const canAccept = verified && t.status === 'assigned';
            const canStart = verified && t.status === 'accepted';
            const canComplete = verified && t.status === 'in_progress';
            const canCancel = verified && t.status === 'assigned';
            return `
                <div class="bg-white rounded-[2rem] border border-gray-100 p-5 card-shadow space-y-3">
                    <div class="flex items-start justify-between gap-2">
                        <div>
                            <span class="inline-block px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-wider ${tb.cls}">${escapeHtml(tb.label)}</span>
                            <h4 class="text-sm font-black text-slate-900 mt-2">${escapeHtml(t.pickup)} → ${escapeHtml(t.drop)}</h4>
                            <p class="text-[11px] font-bold text-slate-500 mt-0.5">${escapeHtml(t.tripDate)} at ${escapeHtml(t.tripTime)}</p>
                        </div>
                        <div class="text-right shrink-0">
                            <p class="text-base font-black text-slate-900">₹${escapeHtml(Number(t.fare || 0).toLocaleString('en-IN'))}</p>
                            <p class="text-[10px] font-bold text-slate-400">${escapeHtml(t.vehicleType || 'Any')}</p>
                        </div>
                    </div>
                    <div class="bg-slate-50 rounded-2xl p-3 text-xs space-y-1">
                        <p class="font-bold text-slate-800">Guest: ${escapeHtml(t.customerName)}</p>
                        ${t.customerPhone ? `<a href="tel:${escapeHtml(t.customerPhone)}" class="inline-flex items-center gap-1.5 text-blue-600 font-bold"><i data-lucide="phone" class="w-3.5 h-3.5"></i> ${escapeHtml(t.customerPhone)}</a>` : ''}
                        ${t.notes ? `<p class="text-slate-600">${escapeHtml(t.notes)}</p>` : ''}
                    </div>
                    ${(canAccept || canStart || canComplete || canCancel) ? `
                        <div class="flex flex-wrap gap-2 pt-1">
                            ${canAccept ? `<button type="button" data-trip-id="${escapeHtml(t.id)}" data-next-status="accepted" class="driver-trip-status-btn flex-1 py-2.5 rounded-xl bg-yellow-brand text-black text-xs font-black uppercase tracking-wider tap-scale">Accept Trip</button>` : ''}
                            ${canStart ? `<button type="button" data-trip-id="${escapeHtml(t.id)}" data-next-status="in_progress" class="driver-trip-status-btn flex-1 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-black uppercase tracking-wider tap-scale">Start Trip</button>` : ''}
                            ${canComplete ? `<button type="button" data-trip-id="${escapeHtml(t.id)}" data-next-status="completed" class="driver-trip-status-btn flex-1 py-2.5 rounded-xl bg-green-600 text-white text-xs font-black uppercase tracking-wider tap-scale">Mark Completed</button>` : ''}
                            ${canCancel ? `<button type="button" data-trip-id="${escapeHtml(t.id)}" data-next-status="cancelled" class="driver-trip-status-btn px-4 py-2.5 rounded-xl bg-red-50 text-red-700 border border-red-200 text-xs font-bold tap-scale">Decline</button>` : ''}
                        </div>
                    ` : ''}
                </div>
            `;
        }).join('');

        tripsList.querySelectorAll('.driver-trip-status-btn').forEach((btn) => {
            btn.addEventListener('click', () => updateTripStatusAsDriver(btn.dataset.tripId, btn.dataset.nextStatus));
        });
    }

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
    setStat('stat-pending-bookings', state.allBookings.filter((b) => b.status === 'pending').length);
    setStat('stat-pending-drivers', state.allDrivers.filter((d) => d.verificationStatus === 'pending').length);
    setStat('stat-verified-drivers', state.allDrivers.filter((d) => d.verificationStatus === 'verified').length);
    setStat('stat-active-trips', state.allTrips.filter((t) => ['open', 'assigned', 'accepted', 'in_progress'].includes(t.status)).length);

    ['bookings', 'drivers', 'trips', 'reviews', 'activity'].forEach((tab) => {
        const btn = document.getElementById(`admin-tab-${tab}`);
        const panel = document.getElementById(`admin-panel-${tab}`);
        const active = state.adminTab === tab;
        if (btn) btn.className = `flex-1 min-w-[66px] py-2.5 px-2 rounded-2xl text-[10px] font-black uppercase tracking-wide whitespace-nowrap transition ${active ? 'bg-slate-900 text-yellow-brand shadow-md' : 'text-slate-500'}`;
        if (panel) panel.classList.toggle('hidden', !active);
    });

    renderAdminWhatsAppToggle();
    renderAdminBookingsList();
    renderAdminDriversList();
    renderAdminDriverOptions();
    renderAdminTripsList();
    renderAdminReviewsList();
    renderAdminActivityList();
    refreshIcons();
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
            : 'Sending bookings to Company (+91 82072 19672)';
    }
}

function renderAdminBookingsList() {
    const container = document.getElementById('admin-bookings-list');
    if (!container) return;

    document.querySelectorAll('.admin-bkg-filter').forEach((btn) => {
        const active = btn.dataset.filter === state.bookingFilter;
        btn.className = `admin-bkg-filter px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-wider transition ${active ? 'bg-slate-900 text-yellow-brand' : 'bg-slate-100 text-slate-600'}`;
    });

    const filtered = state.allBookings.filter((b) => state.bookingFilter === 'all' || b.status === state.bookingFilter);
    if (filtered.length === 0) {
        container.innerHTML = `<div class="bg-white rounded-[2rem] border border-gray-100 p-6 text-center card-shadow"><i data-lucide="inbox" class="w-8 h-8 text-slate-300 mx-auto mb-2"></i><p class="text-sm font-bold text-slate-700">No bookings here yet</p><p class="text-xs text-slate-400 mt-1">Customer bookings submitted on the home page land here automatically.</p></div>`;
        return;
    }

    container.innerHTML = filtered.map((b) => {
        const meta = bookingBadgeMeta(b.status);
        const waDigits = String(b.customerPhone || '').replace(/\D/g, '');
        const waLink = waDigits.length >= 10 ? `https://wa.me/${waDigits.length === 10 ? `91${waDigits}` : waDigits}` : '';
        return `
            <div class="bg-white rounded-[2rem] border border-gray-100 p-5 card-shadow space-y-3">
                <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0">
                        <span class="inline-block px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-wider ${meta.cls}">${meta.label}</span>
                        <h4 class="text-sm font-black text-slate-900 mt-2">${escapeHtml(b.pickup)} → ${escapeHtml(b.drop)}</h4>
                        <p class="text-[11px] font-bold text-slate-500 mt-0.5">${escapeHtml(b.rideDate)} • ${escapeHtml(b.rideTime)}</p>
                    </div>
                    <div class="flex gap-1.5 shrink-0">
                        ${b.customerPhone ? `<a href="tel:${escapeHtml(b.customerPhone)}" class="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center tap-scale"><i data-lucide="phone" class="w-4 h-4"></i></a>` : ''}
                        ${waLink ? `<a href="${escapeHtml(waLink)}" target="_blank" rel="noopener noreferrer" class="w-9 h-9 rounded-xl bg-green-100 text-green-700 flex items-center justify-center tap-scale"><i data-lucide="message-circle" class="w-4 h-4"></i></a>` : ''}
                    </div>
                </div>
                <div class="bg-slate-50 rounded-2xl p-3 text-xs space-y-1">
                    <p class="font-bold text-slate-800">Guest: ${escapeHtml(b.customerName)}${b.customerPhone ? ` • ${escapeHtml(b.customerPhone)}` : ''}</p>
                    ${b.notes ? `<p class="text-slate-600">${escapeHtml(b.notes)}</p>` : ''}
                    <p class="text-[10px] text-slate-400">${escapeHtml(formatTimestamp(b.createdAt))}</p>
                </div>
                <div class="flex flex-wrap gap-2">
                    ${b.status !== 'converted' ? `<button type="button" data-convert-bkg="${escapeHtml(b.id)}" class="admin-bkg-convert flex-1 py-2.5 px-3 rounded-xl bg-yellow-brand text-black text-[10px] font-black uppercase tracking-wider tap-scale">Convert to Trip</button>` : ''}
                    ${b.status === 'pending' ? `<button type="button" data-status-bkg="${escapeHtml(b.id)}" data-val="accepted" class="admin-bkg-status px-3 py-2.5 rounded-xl bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-black uppercase tracking-wider tap-scale">Accept</button>` : ''}
                    ${b.status !== 'rejected' && b.status !== 'converted' ? `<button type="button" data-status-bkg="${escapeHtml(b.id)}" data-val="rejected" class="admin-bkg-status px-3 py-2.5 rounded-xl bg-red-50 text-red-700 border border-red-200 text-[10px] font-black uppercase tracking-wider tap-scale">Reject</button>` : ''}
                    <button type="button" data-del-bkg="${escapeHtml(b.id)}" class="admin-bkg-del text-[10px] font-bold text-slate-400 hover:text-red-600 px-2 py-1 ml-auto">Delete</button>
                </div>
            </div>
        `;
    }).join('');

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
        const services = Array.isArray(d.services) ? d.services.join(', ') : '';
        return `
            <div class="bg-white rounded-[2rem] border border-gray-100 p-5 card-shadow space-y-3">
                <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0">
                        <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-wider border ${meta.cls}">
                            <i data-lucide="${meta.icon}" class="w-3 h-3"></i> ${meta.label}
                        </span>
                        <h4 class="text-base font-black text-slate-900 mt-2 truncate">${escapeHtml(d.name)}</h4>
                        <p class="text-[11px] text-slate-500 truncate">${escapeHtml(d.email)}</p>
                    </div>
                    <div class="flex gap-1.5 shrink-0">
                        <button type="button" data-edit-drv="${escapeHtml(d.id)}" aria-label="Edit driver" class="admin-drv-edit w-9 h-9 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center tap-scale"><i data-lucide="pencil" class="w-4 h-4"></i></button>
                        <a href="tel:+91${escapeHtml(d.phone)}" aria-label="Call driver" class="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center tap-scale"><i data-lucide="phone" class="w-4 h-4"></i></a>
                        <a href="https://wa.me/91${escapeHtml(d.phone)}" target="_blank" rel="noopener noreferrer" aria-label="WhatsApp driver" class="w-9 h-9 rounded-xl bg-green-100 text-green-700 flex items-center justify-center tap-scale"><i data-lucide="message-circle" class="w-4 h-4"></i></a>
                    </div>
                </div>

                <div class="grid grid-cols-3 gap-2">
                    <div class="bg-slate-50 rounded-xl p-2 text-center">
                        <p class="text-sm font-black text-slate-900">${escapeHtml(d.tripsCompleted || 0)}</p>
                        <p class="text-[8px] font-black uppercase text-slate-400">Completed</p>
                    </div>
                    <div class="bg-yellow-50 rounded-xl p-2 text-center">
                        <p class="text-sm font-black text-yellow-700">${d.reviewCount > 0 ? `${escapeHtml(d.avgRating.toFixed(1))}★` : 'New'}</p>
                        <p class="text-[8px] font-black uppercase text-yellow-700/70">Rating</p>
                    </div>
                    <div class="bg-slate-50 rounded-xl p-2 text-center">
                        <p class="text-sm font-black text-slate-900">${escapeHtml(d.reviewCount || 0)}</p>
                        <p class="text-[8px] font-black uppercase text-slate-400">Reviews</p>
                    </div>
                </div>

                <div class="bg-slate-50 rounded-2xl p-3.5 text-xs space-y-1 text-slate-700">
                    <p><strong class="text-slate-900">${escapeHtml(d.plate)}</strong> • ${escapeHtml(d.vehicleType)}</p>
                    ${d.model ? `<p>Model: ${escapeHtml(d.model)}</p>` : ''}
                    <p>Phone: +91 ${escapeHtml(d.phone)} • Exp: ${escapeHtml(d.exp)}</p>
                    ${d.license ? `<p>DL: ${escapeHtml(d.license)}</p>` : ''}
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
                    ${d.verificationStatus === 'verified' ? `<button type="button" data-view-profile="${escapeHtml(d.id)}" class="admin-drv-profile text-[10px] font-black uppercase tracking-wider text-blue-600 px-2 py-1">View Profile</button>` : '<span></span>'}
                    <button type="button" data-delete-driver="${escapeHtml(d.id)}" class="admin-drv-del-btn text-[10px] font-bold text-slate-400 hover:text-red-600 px-2 py-1">Remove Driver</button>
                </div>
            </div>
        `;
    }).join('');

    container.querySelectorAll('.admin-drv-edit').forEach((btn) => btn.addEventListener('click', () => openEditDriverModal(btn.dataset.editDrv)));
    container.querySelectorAll('.admin-drv-profile').forEach((btn) => btn.addEventListener('click', () => openDriverProfile(btn.dataset.viewProfile)));
    container.querySelectorAll('.admin-drv-status-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const id = btn.dataset.driverId;
            const noteInput = container.querySelector(`[data-note-input="${CSS.escape(id)}"]`);
            setDriverVerificationStatus(id, btn.dataset.action, noteInput ? noteInput.value.trim() : '');
        });
    });
    container.querySelectorAll('.admin-drv-del-btn').forEach((btn) => btn.addEventListener('click', () => armAndRunDelete(btn, 'Remove Driver', 'Tap again to remove', () => deleteDriverDoc(btn.dataset.deleteDriver))));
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

        return `
            <div class="bg-white rounded-[2rem] border border-gray-100 p-5 card-shadow space-y-3">
                <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0">
                        <span class="inline-block px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-wider ${tb.cls}">${escapeHtml(tb.label)}</span>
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
    document.getElementById('edit-trip-notes').value = t.notes || '';
    openAdminModal('admin-edit-trip-modal');
}

function openConvertBookingModal(bookingId) {
    const b = state.allBookings.find((x) => x.id === bookingId);
    if (!b) return;
    document.getElementById('convert-booking-id').value = b.id;
    document.getElementById('convert-booking-summary').textContent = `${b.customerName}: ${b.pickup} → ${b.drop} (${b.rideDate} at ${b.rideTime})`;
    document.getElementById('convert-trip-fare').value = '';
    document.getElementById('convert-trip-vehicle').value = 'Any Cab';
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
                    companyWhatsApp: data.settings.companyWhatsApp || WHATSAPP_NUMBER
                };
            }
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
    state.driverSummary = { tripsCompleted: 0, reviewCount: 0, avgRating: 0, reviews: [] };
    state.allDrivers = [];
    state.allTrips = [];
    state.allBookings = [];
    state.allReviews = [];
    state.allActivities = [];

    if (!user || !state.db) {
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
            if (state.driverProfile) refreshDriverSummary();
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
function toggleDriverEditForm() { state.editingDriverProfile = !state.editingDriverProfile; renderDriverPortal(); }

async function submitDriverPortalForm(event) {
    event.preventDefault();
    let user = state.auth?.currentUser;
    if (!user) {
        await signInWithGoogle();
        user = state.auth?.currentUser;
        if (!user) return;
    }

    const name = document.getElementById('drv-name').value.trim();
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
    if (!/^[6-9]\d{9}$/.test(phone)) { notify('Enter a valid 10-digit mobile number', 'error'); return; }
    if (!VEHICLE_TYPES.includes(vehicleType) || !EXP_OPTIONS.includes(exp)) { notify('Select a valid vehicle type and experience', 'error'); return; }
    if (services.length === 0) { notify('Select at least one preferred trip type', 'error'); return; }
    if (!terms) { notify('Please confirm your license declaration', 'error'); return; }

    const ref = doc(state.db, 'drivers', user.uid);
    try {
        if (state.driverProfile) {
            await updateDoc(ref, {
                name, phone, vehicleType, plate, exp,
                model: model.slice(0, 80),
                license: license.slice(0, 30),
                base, languages, bio, services,
                updatedAt: serverTimestamp()
            });
            state.editingDriverProfile = false;
            notify('Profile updated!');
        } else {
            await setDoc(ref, {
                ownerId: user.uid,
                email: user.email || '',
                name, phone, vehicleType, plate, exp,
                model: model.slice(0, 80),
                license: license.slice(0, 30),
                base, languages, bio, services,
                verificationStatus: 'pending',
                adminNote: '',
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp()
            });
            notify('Registration submitted! Status: Pending Review');
        }
    } catch (err) {
        handleFirestoreError(err, state.driverProfile ? 'update' : 'create', `drivers/${user.uid}`);
    }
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
    try {
        await updateDoc(doc(state.db, 'trips', tripId), {
            status: nextStatus,
            updatedAt: serverTimestamp()
        });
        notify(`Trip marked ${nextStatus.replace('_', ' ')}`);
        if (nextStatus === 'completed') refreshDriverSummary();
    } catch (err) {
        handleFirestoreError(err, 'update', `trips/${tripId}`);
    }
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
    try {
        await authApi(`/api/admin/bookings/${encodeURIComponent(bookingId)}`, { method: 'PATCH', body: { status } });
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
            companyWhatsApp: res.companyWhatsApp || WHATSAPP_NUMBER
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

// --- EXPOSE HANDLERS ---
window.signInWithGoogle = signInWithGoogle;
window.signOutUser = signOutUser;
window.submitDriverPortalForm = submitDriverPortalForm;
window.toggleDriverEditForm = toggleDriverEditForm;
window.sendDriverDocsWhatsApp = sendDriverDocsWhatsApp;
window.setMyTripFilter = setMyTripFilter;
window.loadPublicDrivers = loadPublicDrivers;
window.openDriverProfile = openDriverProfile;
window.resolveHomeBookingWhatsApp = resolveHomeBookingWhatsApp;
window.switchAdminTab = switchAdminTab;
window.setBookingWhatsAppMode = setBookingWhatsAppMode;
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
        });
    } catch (err) {
        console.error('Portal init error:', err);
    }

    const tripDateEl = document.getElementById('trip-date');
    const tripTimeEl = document.getElementById('trip-time');
    if (tripDateEl && !tripDateEl.value) {
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        tripDateEl.value = tomorrow.toISOString().split('T')[0];
    }
    if (tripTimeEl && !tripTimeEl.value) tripTimeEl.value = '09:00';
}

initPortal();
