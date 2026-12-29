/* Adda & Roast — Kolkata Cafe Finder
 * Pure HTML + CSS + JavaScript — Real-time Google Maps Platform (Map, Photos, Reviews & Ratings)
 * Optimized with O(1) LRU session cache, O(1) Set/Map lookups, precomputed search indices,
 * single-pass filtering, in-place DOM reordering, and zero duplicate photo downloads.
 */

const MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
const FAVORITES_STORAGE_KEY = 'adda-roast-saved-place-ids';
const EARTH_RADIUS_KM = 6371;
const DEG_TO_RAD = Math.PI / 180;
const MAX_SEARCH_CACHE_ENTRIES = 16;
const MAX_DETAILS_CACHE_ENTRIES = 30;
const SEARCH_DEBOUNCE_MS = 100;

const KOLKATA_AREAS = [
  { id: 'park-street', label: 'Park Street', center: { lat: 22.5519, lng: 88.3526 }, radius: 2200, zoom: 14 },
  { id: 'south-kolkata', label: 'South Kolkata', center: { lat: 22.5176, lng: 88.3563 }, radius: 2600, zoom: 14 },
  { id: 'ballygunge', label: 'Ballygunge', center: { lat: 22.528, lng: 88.3659 }, radius: 2000, zoom: 14 },
  { id: 'salt-lake', label: 'Salt Lake', center: { lat: 22.5867, lng: 88.4178 }, radius: 2800, zoom: 14 },
  { id: 'college-street', label: 'College Street', center: { lat: 22.5764, lng: 88.3639 }, radius: 2000, zoom: 14 },
  { id: 'new-town', label: 'New Town', center: { lat: 22.5922, lng: 88.4775 }, radius: 3200, zoom: 13 },
];

const KOLKATA_BOUNDS_CENTER = { lat: 22.5519, lng: 88.3526 };

const LIST_FIELDS = [
  'id',
  'displayName',
  'formattedAddress',
  'location',
  'photos',
  'googleMapsURI',
  'businessStatus',
  'rating',
  'userRatingCount',
  'regularOpeningHours',
  'utcOffsetMinutes',
  'types',
];

const DETAILS_FIELDS = [
  'displayName',
  'formattedAddress',
  'location',
  'photos',
  'reviews',
  'editorialSummary',
  'nationalPhoneNumber',
  'websiteURI',
  'googleMapsURI',
  'regularOpeningHours',
  'utcOffsetMinutes',
  'rating',
  'userRatingCount',
  'hasOutdoorSeating',
  'hasWiFi',
  'hasDineIn',
  'hasTakeout',
  'servesCoffee',
  'servesBreakfast',
  'servesBrunch',
  'servesDessert',
  'servesVegetarianFood',
];

const SMALL_TEA_SHOP_RE =
  /\b(tea\s*(stall|shop|stand|kiosk|cart|point|centre|center|depot|store|mart|corner|booth|hut|bhandar|bar)|chai\s*(stall|shop|stand|kiosk|point|wala|walla|tapri|bar|stop|corner|junction|express|sutta|adda|ghar)|tapri|bhanr|bhari)\b/i;
const TEA_OR_CHAI_NAME_RE = /\b(tea|chai|chaa|cha)\b/i;
const FULL_CAFE_NAME_RE =
  /\b(cafe|café|coffee|bakery|bistro|roaster|roastery|espresso|lounge|kitchen|patisserie|brasserie|restaurant)\b/i;
const EXCLUDED_CAFE_TYPES = new Set([
  'convenience_store',
  'grocery_store',
  'supermarket',
  'food_court',
  'meal_takeaway',
  'fast_food_restaurant',
  'kiosk',
  'street_food',
]);

/* --- Bounded O(1) in-memory LRU cache (session only; never persisted) --- */
class LruCache {
  constructor(maxSize) {
    this.store = new Map();
    this.maxSize = maxSize;
  }

  get(key) {
    const val = this.store.get(key);
    if (val === undefined) return undefined;
    this.store.delete(key);
    this.store.set(key, val);
    return val;
  }

  set(key, value) {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxSize) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    this.store.set(key, value);
  }
}

/* --- Inline SVG icons --- */
const SVG = {
  coffee:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 2v2"/><path d="M14 2v2"/><path d="M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1"/><path d="M6 2v2"/></svg>',
  utensils:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16 2-2.3 2.3a3 3 0 0 0 0 4.2l1.8 1.8a3 3 0 0 0 4.2 0L22 8"/><path d="M15 15 3.3 3.3a4.2 4.2 0 0 0 0 6l7.3 7.3c.7.7 2 .7 2.8 0L15 15Zm0 0 7 7"/><path d="m2.1 21.8 6.4-6.3"/><path d="m19 5-7 7"/></svg>',
  star:
    '<svg class="star-amber" viewBox="0 0 24 24" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
  heart:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon-sm" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>',
  pin:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/></svg>',
  clock:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
  phone:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>',
  globe:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>',
  chevronDown:
    '<svg class="hours-chevron icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
};

/* --- Pure utility functions (O(1) math & escaping) --- */
function calculateDistanceKm(from, to) {
  const dLat = (to.lat - from.lat) * DEG_TO_RAD;
  const dLng = (to.lng - from.lng) * DEG_TO_RAD;
  const sinHalfLat = Math.sin(dLat * 0.5);
  const sinHalfLng = Math.sin(dLng * 0.5);
  const a =
    sinHalfLat * sinHalfLat +
    Math.cos(from.lat * DEG_TO_RAD) *
      Math.cos(to.lat * DEG_TO_RAD) *
      sinHalfLng *
      sinHalfLng;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDistance(km) {
  if (!Number.isFinite(km)) return '—';
  return km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`;
}

function formatShortAddress(address) {
  return String(address || '')
    .replace(/,?\s*West Bengal.*$/i, '')
    .replace(/,?\s*India$/i, '')
    .split(',')
    .slice(0, 2)
    .join(',')
    .trim();
}

function buildSearchText(name, address, types) {
  const typeWords = Array.isArray(types)
    ? types
        .filter((t) => t !== 'point_of_interest' && t !== 'establishment' && t !== 'food')
        .map((t) => t.replace(/_/g, ' '))
        .join(' ')
    : '';
  return `${name} ${address} ${typeWords}`.toLowerCase();
}

function isWithinKolkataMetro(point) {
  return calculateDistanceKm(KOLKATA_BOUNDS_CENTER, point) <= 35;
}

function normalizeUri(uri) {
  if (!uri) return null;
  return uri.startsWith('//') ? `https:${uri}` : uri;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getInitialReferrerPolicy(url) {
  try {
    if (new URL(url).hostname.endsWith('googleusercontent.com')) {
      return 'no-referrer';
    }
  } catch {
    // Fallback
  }
  return 'strict-origin-when-cross-origin';
}

function flipReferrerPolicy(policy) {
  return policy === 'no-referrer'
    ? 'strict-origin-when-cross-origin'
    : 'no-referrer';
}

function getSafeHost(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return 'unknown-host';
  }
}

function isQuotaError(err) {
  if (!err) return false;
  const text =
    err instanceof Error
      ? `${err.name} ${err.message}`
      : typeof err === 'object'
        ? JSON.stringify(err)
        : String(err);
  return (
    text.includes('429') ||
    text.includes('RESOURCE_EXHAUSTED') ||
    text.includes('OVER_QUERY_LIMIT') ||
    text.includes('QuotaExceededError') ||
    text.includes('OverQuotaMapError')
  );
}

function showQuotaBanner() {
  const banner = document.getElementById('quota-banner');
  if (banner) banner.hidden = false;
}

function loadSavedPlaceIds() {
  try {
    const raw = window.localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((id) => typeof id === 'string'))
      : new Set();
  } catch {
    return new Set();
  }
}

const COOKIE_CONSENT_KEY = 'adda-roast-cookie-consent';
const COOKIE_DISMISSED_KEY = 'adda-roast-cookie-dismissed';

function getCookieConsent() {
  try {
    return window.localStorage.getItem(COOKIE_CONSENT_KEY);
  } catch {
    return null;
  }
}

function setCookieConsent(value) {
  try {
    window.localStorage.setItem(COOKIE_CONSENT_KEY, value);
    if (value === 'declined') {
      window.localStorage.removeItem(FAVORITES_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

function persistSavedPlaceIds(set) {
  if (getCookieConsent() === 'declined') return;
  try {
    window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify([...set]));
  } catch {
    // Ignore storage quota errors
  }
}

function getLatLngLiteral(location) {
  if (!location) return null;
  if (typeof location.lat === 'function') {
    return { lat: location.lat(), lng: location.lng() };
  }
  if (typeof location.lat === 'number' && typeof location.lng === 'number') {
    return { lat: location.lat, lng: location.lng };
  }
  return null;
}

function extractPhotos(rawPhotos, maxWidth, limit) {
  if (!rawPhotos || !rawPhotos.length) return [];
  const results = [];
  const roundedWidth = Math.round(maxWidth);
  const count = Math.min(rawPhotos.length, limit);
  for (let i = 0; i < count; i++) {
    const photo = rawPhotos[i];
    try {
      const url = normalizeUri(photo.getURI({ maxWidth: roundedWidth }));
      if (!url) continue;
      results.push({
        url,
        widthPx: photo.widthPx,
        heightPx: photo.heightPx,
        googleMapsURI: normalizeUri(photo.googleMapsURI),
        authorAttributions: (photo.authorAttributions || []).map((attr) => ({
          displayName: attr.displayName || 'Google Contributor',
          uri: normalizeUri(attr.uri),
          photoURI: normalizeUri(attr.photoURI),
        })),
      });
    } catch (err) {
      console.warn('Could not resolve Google Place photo URI:', err);
    }
  }
  return results;
}

function extractReviews(rawReviews) {
  if (!rawReviews || !rawReviews.length) return [];
  return rawReviews.map((rev) => ({
    authorName: rev.authorAttribution?.displayName || 'Google User',
    authorUri: normalizeUri(rev.authorAttribution?.uri),
    authorPhotoUri: normalizeUri(rev.authorAttribution?.photoURI),
    rating: typeof rev.rating === 'number' ? rev.rating : null,
    text: rev.text || '',
    relativeTime: rev.relativePublishTimeDescription || '',
  }));
}

function mapPlaceToSummary(place, referencePoint, isOpenValue) {
  const coords = getLatLngLiteral(place.location);
  if (!place.id || !coords) return null;
  const name = place.displayName || 'Unnamed Place';
  const address = place.formattedAddress || 'Kolkata, West Bengal';
  const types = place.types || [];
  const photos = extractPhotos(place.photos, 800, 2);
  return {
    id: place.id,
    name,
    address,
    shortAddress: formatShortAddress(address),
    searchText: buildSearchText(name, address, types),
    location: coords,
    rating: typeof place.rating === 'number' ? place.rating : null,
    userRatingCount:
      typeof place.userRatingCount === 'number' ? place.userRatingCount : null,
    businessStatus: place.businessStatus || null,
    isOpen: isOpenValue,
    weekdayHours: place.regularOpeningHours?.weekdayDescriptions || [],
    googleMapsURI: place.googleMapsURI || null,
    primaryPhoto: photos[0] || null,
    photos,
    distanceKm: calculateDistanceKm(referencePoint, coords),
    types,
  };
}

function isSmallTeaShop(place) {
  if (place.businessStatus === 'CLOSED_PERMANENTLY') return true;
  if (SMALL_TEA_SHOP_RE.test(place.name)) return true;

  const hasCafeType =
    place.types.includes('coffee_shop') ||
    place.types.includes('cafe') ||
    place.types.includes('bakery');

  if (!hasCafeType && place.types.some((t) => EXCLUDED_CAFE_TYPES.has(t))) {
    return true;
  }
  if (place.types.includes('tea_house') && !hasCafeType) {
    return true;
  }
  if (TEA_OR_CHAI_NAME_RE.test(place.name) && !FULL_CAFE_NAME_RE.test(place.name)) {
    return true;
  }
  return false;
}

/* --- Single direct <img> photo loader with referrer flip & backup fallback --- */
function createPhotoElement({ photos, alt, priority = false, fallbackHtml, onLoadedPhoto }) {
  const wrap = document.createElement('div');
  wrap.className = 'photo-wrap';

  if (!photos || photos.length === 0) {
    wrap.innerHTML = fallbackHtml;
    if (onLoadedPhoto) onLoadedPhoto(null);
    return wrap;
  }

  let candidateIndex = 0;
  let triedAltPolicy = false;

  const skeleton = document.createElement('div');
  skeleton.className = 'skeleton-warm photo-skeleton';
  skeleton.setAttribute('aria-hidden', 'true');
  wrap.appendChild(skeleton);

  let activeImg = null;

  function renderCandidate() {
    if (activeImg) {
      activeImg.onload = null;
      activeImg.onerror = null;
      activeImg.remove();
      activeImg = null;
    }

    const photo = photos[candidateIndex];
    if (!photo) {
      skeleton.remove();
      wrap.innerHTML = fallbackHtml;
      if (onLoadedPhoto) onLoadedPhoto(null);
      return;
    }

    const initialPolicy = getInitialReferrerPolicy(photo.url);
    const activePolicy = triedAltPolicy ? flipReferrerPolicy(initialPolicy) : initialPolicy;

    const img = document.createElement('img');
    img.className = 'photo-img';
    img.src = photo.url;
    img.alt = alt;
    img.loading = priority ? 'eager' : 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = activePolicy;

    img.onload = () => {
      skeleton.hidden = true;
      img.classList.add('is-loaded');
      if (onLoadedPhoto) onLoadedPhoto(photo);
    };

    img.onerror = () => {
      if (!triedAltPolicy) {
        triedAltPolicy = true;
        renderCandidate();
        return;
      }
      if (candidateIndex + 1 < photos.length) {
        candidateIndex += 1;
        triedAltPolicy = false;
        renderCandidate();
        return;
      }
      console.warn(`PlacePhoto failed to load for "${alt}" from ${getSafeHost(photo.url)}.`);
      skeleton.remove();
      wrap.innerHTML = fallbackHtml;
      if (onLoadedPhoto) onLoadedPhoto(null);
    };

    activeImg = img;
    wrap.appendChild(img);
  }

  renderCandidate();
  return wrap;
}

function buildAttrHtml(attr, extraClass = '') {
  if (!attr) return '';
  const name = escapeHtml(attr.displayName);
  if (attr.uri) {
    return `<a href="${escapeHtml(attr.uri)}" target="_blank" rel="noopener noreferrer" class="${extraClass}">Photo by ${name}</a>`;
  }
  return `<span class="${extraClass}">Photo by ${name}</span>`;
}

/* --- Google Maps Dynamic Library Import bootstrapper --- */
function loadGoogleMapsBootstrap(apiKey) {
  if (window.google?.maps?.importLibrary) return;
  ((g) => {
    var h,
      a,
      k,
      p = 'The Google Maps JavaScript API',
      c = 'google',
      l = 'importLibrary',
      q = '__ib__',
      m = document,
      b = window;
    b = b[c] || (b[c] = {});
    var d = b.maps || (b.maps = {}),
      r = new Set(),
      e = new URLSearchParams(),
      u = () =>
        h ||
        (h = new Promise(async (f, n) => {
          await (a = m.createElement('script'));
          e.set('libraries', [...r] + '');
          for (k in g)
            e.set(
              k.replace(/[A-Z]/g, (t) => '_' + t[0].toLowerCase()),
              g[k]
            );
          e.set('callback', c + '.maps.' + q);
          a.src = `https://maps.${c}apis.com/maps/api/js?` + e;
          d[q] = f;
          a.onerror = () => (h = n(Error(p + ' could not load.')));
          a.nonce = m.querySelector('script[nonce]')?.nonce || '';
          m.head.append(a);
        }));
    d[l]
      ? console.warn(p + ' only loads once. Ignoring:', g)
      : (d[l] = (f, ...n) => r.add(f) && u().then(() => d[l](f, ...n)));
  })({
    key: apiKey,
    v: 'weekly',
    language: 'en',
    region: 'IN',
  });
}

/* --- Application State --- */
const state = {
  category: 'cafe',
  activeArea: KOLKATA_AREAS[0],
  customCenter: null,
  userLocation: null,
  isUsingUserLocation: false,
  isLocating: false,
  locationNotice: null,

  searchInput: '',
  deferredQuery: '',
  submittedQuery: '',
  sortBy: 'distance', // 'distance' | 'name' (A–Z)
  openNowOnly: false,
  favoritesOnly: false,
  savedPlaceIds: loadSavedPlaceIds(),

  cafes: [],
  filteredCafes: [],
  isLoading: true,
  error: null,

  selectedCafeId: null,
  selectedDetails: null,
  isDetailsLoading: false,
  detailsError: null,
  activePhotoIndex: 0,
  showHours: false,

  hoveredCafeId: null,
  mobileView: 'list',
};

const searchCache = new LruCache(MAX_SEARCH_CACHE_ENTRIES);
const detailsCache = new LruCache(MAX_DETAILS_CACHE_ENTRIES);
const cardNodes = new Map(); // id -> { el, distEl, favBtn, name }
const markersMap = new Map(); // id -> { marker, pinBtn }

let placesLib = null;
let mapsLib = null;
let markerLib = null;
let mapInstance = null;
let userMarker = null;
let pannedCenter = null;
let showSearchArea = false;
let lastSearchKey = null;
let inFlightSearch = null;
let searchRequestId = 0;
let detailRequestId = 0;
let searchDebounceTimer = null;
let prevMapCenterKey = '';

/* --- DOM References --- */
const el = {
  missingKey: document.getElementById('missing-key-screen'),
  appShell: document.getElementById('app-shell'),
  brandBtn: document.getElementById('brand-btn'),
  headerNav: document.getElementById('header-nav'),
  locateBtn: document.getElementById('locate-btn'),
  locateIcon: document.getElementById('locate-icon'),
  locateSpinner: document.getElementById('locate-spinner'),
  locateLabel: document.getElementById('locate-label'),

  categoryIndicator: document.getElementById('category-indicator'),
  tabCafe: document.getElementById('tab-cafe'),
  tabRestaurant: document.getElementById('tab-restaurant'),

  mobileListBtn: document.getElementById('mobile-list-btn'),
  mobileMapBtn: document.getElementById('mobile-map-btn'),
  listPane: document.getElementById('list-pane'),
  mapPane: document.getElementById('map-pane'),

  activeHeading: document.getElementById('active-heading'),
  activeSubtitle: document.getElementById('active-subtitle'),
  locationNotice: document.getElementById('location-notice'),

  searchForm: document.getElementById('search-form'),
  searchInput: document.getElementById('search-input'),
  searchClearBtn: document.getElementById('search-clear-btn'),
  sortGroup: document.getElementById('sort-group'),
  sortIndicator: document.getElementById('sort-indicator'),
  areaPills: document.getElementById('area-pills'),

  toggleOpen: document.getElementById('toggle-open'),
  toggleSaved: document.getElementById('toggle-saved'),
  savedToggleLabel: document.getElementById('saved-toggle-label'),
  resultCount: document.getElementById('result-count'),

  errorState: document.getElementById('error-state'),
  errorHeading: document.getElementById('error-heading'),
  errorMessage: document.getElementById('error-message'),
  retryBtn: document.getElementById('retry-btn'),
  skeletonGrid: document.getElementById('skeleton-grid'),
  emptyState: document.getElementById('empty-state'),
  emptyIcon: document.getElementById('empty-icon'),
  emptyHeading: document.getElementById('empty-heading'),
  resetFiltersBtn: document.getElementById('reset-filters-btn'),
  cafeGrid: document.getElementById('cafe-grid'),

  googleMap: document.getElementById('google-map'),
  searchAreaWrap: document.getElementById('search-area-wrap'),
  searchAreaBtn: document.getElementById('search-area-btn'),

  drawer: document.getElementById('detail-drawer'),
  drawerBackdrop: document.getElementById('drawer-backdrop'),
  drawerTypeLabel: document.getElementById('drawer-type-label'),
  drawerSaveBtn: document.getElementById('drawer-save-btn'),
  drawerSaveLabel: document.getElementById('drawer-save-label'),
  drawerCloseBtn: document.getElementById('drawer-close-btn'),
  drawerPhotoStage: document.getElementById('drawer-photo-stage'),
  galleryPrev: document.getElementById('gallery-prev'),
  galleryNext: document.getElementById('gallery-next'),
  galleryAttr: document.getElementById('gallery-attr'),
  galleryCounter: document.getElementById('gallery-counter'),
  drawerThumbs: document.getElementById('drawer-thumbs'),
  drawerTitle: document.getElementById('drawer-title'),
  drawerMeta: document.getElementById('drawer-meta'),
  drawerOpenStatus: document.getElementById('drawer-open-status'),
  drawerSummary: document.getElementById('drawer-summary'),
  drawerDirectionsLink: document.getElementById('drawer-directions-link'),
  drawerMapsLink: document.getElementById('drawer-maps-link'),
  drawerAmenities: document.getElementById('drawer-amenities'),
  drawerAmenitiesText: document.getElementById('drawer-amenities-text'),
  drawerInfoRows: document.getElementById('drawer-info-rows'),
  reviewsTotal: document.getElementById('reviews-total'),
  drawerReviewsError: document.getElementById('drawer-reviews-error'),
  drawerReviewsSkeleton: document.getElementById('drawer-reviews-skeleton'),
  drawerReviewsEmpty: document.getElementById('drawer-reviews-empty'),
  drawerReviewsList: document.getElementById('drawer-reviews-list'),
};

function getSearchCenter() {
  return state.customCenter || state.activeArea.center;
}

function getDistanceOrigin() {
  return state.userLocation || getSearchCenter();
}

function getPluralLabel() {
  return state.category === 'restaurant' ? 'restaurants' : 'cafes';
}

function buildSearchKey() {
  const c = getSearchCenter();
  return `${state.category}:${c.lat.toFixed(4)},${c.lng.toFixed(4)}:${state.activeArea.radius}:${state.submittedQuery.trim().toLowerCase()}`;
}

/* --- Render Neighborhood Controls --- */
function renderNeighborhoodControls() {
  el.headerNav.innerHTML = '';
  KOLKATA_AREAS.slice(0, 4).forEach((area) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'nav-area-btn';
    btn.dataset.areaId = area.id;
    btn.textContent = area.label;
    btn.addEventListener('click', () => selectArea(area));
    el.headerNav.appendChild(btn);
  });

  KOLKATA_AREAS.forEach((area) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'area-pill';
    btn.dataset.areaId = area.id;
    btn.textContent = area.label;
    btn.addEventListener('click', () => selectArea(area));
    el.areaPills.appendChild(btn);
  });
}

function updateChromeUI() {
  const isRestaurant = state.category === 'restaurant';
  const plural = getPluralLabel();
  const pluralTitle = isRestaurant ? 'Restaurants' : 'Cafes';

  el.categoryIndicator.style.transform = isRestaurant ? 'translateX(100%)' : 'translateX(0%)';
  el.tabCafe.classList.toggle('is-active', !isRestaurant);
  el.tabCafe.setAttribute('aria-selected', String(!isRestaurant));
  el.tabRestaurant.classList.toggle('is-active', isRestaurant);
  el.tabRestaurant.setAttribute('aria-selected', String(isRestaurant));

  if (state.submittedQuery) {
    el.activeHeading.textContent = `${pluralTitle} for "${state.submittedQuery}"`;
  } else {
    el.activeHeading.textContent = state.isUsingUserLocation
      ? `${pluralTitle} near you`
      : state.customCenter
        ? `${pluralTitle} in this map area`
        : `${pluralTitle} in ${state.activeArea.label}`;
  }

  el.activeSubtitle.textContent = isRestaurant
    ? 'Real-time Kolkata dining rooms, heritage eateries, and modern kitchens.'
    : 'Real-time Kolkata coffee houses, heritage haunts, and garden cafes.';

  el.searchInput.placeholder = isRestaurant
    ? 'Search by restaurant name, street, cuisine...'
    : 'Search by cafe name, street, cuisine...';
  el.searchInput.setAttribute(
    'aria-label',
    isRestaurant
      ? 'Search by restaurant name, street, or cuisine'
      : 'Search by cafe name, street, or cuisine'
  );
  el.searchClearBtn.hidden = !(state.searchInput || state.submittedQuery);
  el.sortGroup.setAttribute('aria-label', `Sort ${plural} by`);
  el.mapPane.setAttribute('aria-label', `Kolkata ${plural} map`);

  el.locateIcon.hidden = state.isLocating;
  el.locateSpinner.hidden = !state.isLocating;
  el.locateBtn.disabled = state.isLocating;
  el.locateLabel.textContent = state.isUsingUserLocation ? 'Near You' : 'Use My Location';
  if (state.locationNotice) {
    el.locationNotice.textContent = state.locationNotice;
    el.locationNotice.hidden = false;
  } else {
    el.locationNotice.hidden = true;
  }

  el.headerNav.querySelectorAll('.nav-area-btn').forEach((btn) => {
    btn.classList.toggle(
      'is-active',
      !state.isUsingUserLocation && !state.submittedQuery && btn.dataset.areaId === state.activeArea.id
    );
  });
  el.areaPills.querySelectorAll('.area-pill').forEach((btn) => {
    btn.classList.toggle(
      'is-active',
      !state.isUsingUserLocation && !state.submittedQuery && btn.dataset.areaId === state.activeArea.id
    );
  });

  // Sort segmented indicator (Distance | A-Z)
  el.sortIndicator.style.transform = state.sortBy === 'name' ? 'translateX(100%)' : 'translateX(0%)';
  el.sortGroup.querySelectorAll('.sort-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.sort === state.sortBy);
  });

  // Filter toggles (Open Now | Saved Spots)
  el.toggleOpen.classList.toggle('is-active', state.openNowOnly);
  el.toggleOpen.setAttribute('aria-pressed', String(state.openNowOnly));
  el.toggleSaved.classList.toggle('is-active', state.favoritesOnly);
  el.toggleSaved.setAttribute('aria-pressed', String(state.favoritesOnly));
  const favCount = state.savedPlaceIds.size;
  el.savedToggleLabel.textContent = favCount > 0 ? `Saved Spots (${favCount})` : 'Saved Spots';

  // Mobile toggle
  const showMap = state.mobileView === 'map';
  el.mobileListBtn.classList.toggle('is-active', !showMap);
  el.mobileMapBtn.classList.toggle('is-active', showMap);
  el.listPane.classList.toggle('is-hidden-mobile', showMap);
  el.mapPane.classList.toggle('is-visible-mobile', showMap);
}

function recomputeDistances() {
  const origin = getDistanceOrigin();
  for (let i = 0; i < state.cafes.length; i++) {
    state.cafes[i].distanceKm = calculateDistanceKm(origin, state.cafes[i].location);
  }
}

/* --- Single-pass filter + O(n log n) sort --- */
function applyFiltersAndSort() {
  const queryLower = state.deferredQuery.trim().toLowerCase();
  const applyLocalTextFilter = Boolean(queryLower && !state.submittedQuery);
  const filtered = [];

  for (let i = 0; i < state.cafes.length; i++) {
    const cafe = state.cafes[i];
    if (state.favoritesOnly && !state.savedPlaceIds.has(cafe.id)) continue;
    if (state.openNowOnly && cafe.isOpen !== true) continue;
    if (applyLocalTextFilter && !cafe.searchText.includes(queryLower)) continue;
    filtered.push(cafe);
  }

  if (state.sortBy === 'name') {
    filtered.sort((a, b) => a.name.localeCompare(b.name));
  } else {
    filtered.sort((a, b) => a.distanceKm - b.distanceKm);
  }

  state.filteredCafes = filtered;
}

/* --- Cards (O(1) DOM node reuse so photos never reload on filter/sort) --- */
function createCardElement(cafe, index) {
  const article = document.createElement('article');
  article.className = 'cafe-card animate-card-enter';
  article.style.animationDelay = `${Math.min(index * 28, 220)}ms`;
  article.dataset.placeId = cafe.id;

  article.addEventListener('mouseenter', () => setHoveredCafe(cafe.id));
  article.addEventListener('mouseleave', () => setHoveredCafe(null));

  const media = document.createElement('div');
  media.className = 'card-media';

  const photoBtn = document.createElement('button');
  photoBtn.type = 'button';
  photoBtn.className = 'card-photo-btn';
  photoBtn.setAttribute('aria-label', `View details, photos, and Google reviews for ${cafe.name}`);
  photoBtn.addEventListener('click', () => selectCafe(cafe));

  const attrEl = document.createElement('div');
  attrEl.className = 'card-photo-attr';
  attrEl.hidden = true;

  const fallbackHtml = `<div class="photo-fallback">${
    state.category === 'restaurant' ? SVG.utensils : SVG.coffee
  }<span>${escapeHtml(cafe.name)}</span></div>`;

  const photos =
    cafe.photos.length > 0 ? cafe.photos : cafe.primaryPhoto ? [cafe.primaryPhoto] : [];

  const photoWrap = createPhotoElement({
    photos,
    alt: cafe.name,
    priority: index < 2,
    fallbackHtml,
    onLoadedPhoto: (loadedPhoto) => {
      const attr = loadedPhoto?.authorAttributions?.[0];
      if (attr) {
        attrEl.innerHTML = buildAttrHtml(attr);
        attrEl.hidden = false;
      } else {
        attrEl.hidden = true;
      }
    },
  });

  const grad = document.createElement('div');
  grad.className = 'photo-gradient';
  grad.setAttribute('aria-hidden', 'true');

  photoBtn.append(photoWrap, grad);
  media.appendChild(photoBtn);

  const favBtn = document.createElement('button');
  favBtn.type = 'button';
  favBtn.className = 'card-fav-btn';
  favBtn.innerHTML = SVG.heart;
  favBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleFavorite(cafe.id);
  });
  media.append(favBtn, attrEl);

  const bodyBtn = document.createElement('button');
  bodyBtn.type = 'button';
  bodyBtn.className = 'card-body';
  bodyBtn.addEventListener('click', () => selectCafe(cafe));

  const titleGroup = document.createElement('div');
  titleGroup.className = 'card-title-group';
  const ratingHtml =
    typeof cafe.rating === 'number'
      ? `<span class="card-rating">${SVG.star}${cafe.rating.toFixed(1)}</span>`
      : '';
  titleGroup.innerHTML = `<div class="card-title-row"><h3 class="card-name">${escapeHtml(
    cafe.name
  )}</h3>${ratingHtml}</div><p class="card-address">${escapeHtml(cafe.shortAddress)}</p>`;

  const meta = document.createElement('div');
  meta.className = 'card-meta';
  if (cafe.userRatingCount !== null) {
    const revSpan = document.createElement('span');
    revSpan.textContent = `${cafe.userRatingCount.toLocaleString()} reviews`;
    const dot = document.createElement('span');
    dot.setAttribute('aria-hidden', 'true');
    dot.textContent = '·';
    meta.append(revSpan, dot);
  }
  const distEl = document.createElement('span');
  distEl.textContent = formatDistance(cafe.distanceKm);
  meta.appendChild(distEl);

  if (cafe.isOpen !== null) {
    const dot = document.createElement('span');
    dot.setAttribute('aria-hidden', 'true');
    dot.textContent = '·';
    const openEl = document.createElement('span');
    openEl.className = cafe.isOpen ? 'status-open' : 'status-closed';
    openEl.textContent = cafe.isOpen ? 'Open' : 'Closed';
    meta.append(dot, openEl);
  }

  bodyBtn.append(titleGroup, meta);
  article.append(media, bodyBtn);

  const entry = { el: article, distEl, favBtn, name: cafe.name };
  cardNodes.set(cafe.id, entry);
  return entry;
}

function updateCardVisualState(id) {
  const entry = cardNodes.get(id);
  if (!entry) return;
  const isFav = state.savedPlaceIds.has(id);
  entry.el.classList.toggle('is-selected', id === state.selectedCafeId);
  entry.el.classList.toggle('is-hovered', id === state.hoveredCafeId);
  entry.favBtn.classList.toggle('is-fav', isFav);
  entry.favBtn.setAttribute('aria-pressed', String(isFav));
  entry.favBtn.setAttribute(
    'aria-label',
    isFav ? `Remove ${entry.name} from saved spots` : `Save ${entry.name}`
  );
}

function renderListState() {
  const plural = getPluralLabel();
  const total = state.cafes.length;
  const shown = state.filteredCafes.length;
  el.resultCount.textContent =
    shown === total ? `${total} ${plural}` : `${shown} of ${total} ${plural}`;

  el.skeletonGrid.hidden = !state.isLoading;

  if (state.error && !state.isLoading) {
    el.errorHeading.textContent = `Could not load live ${plural}`;
    el.errorMessage.textContent = state.error;
    el.errorState.hidden = false;
  } else {
    el.errorState.hidden = true;
  }

  if (!state.isLoading && !state.error && shown === 0) {
    el.emptyIcon.innerHTML = state.category === 'restaurant' ? SVG.utensils : SVG.coffee;
    el.emptyHeading.textContent = state.submittedQuery
      ? `No ${plural} found for "${state.submittedQuery}"`
      : `No matching ${plural} found`;
    el.emptyState.hidden = false;
  } else {
    el.emptyState.hidden = true;
  }

  if (state.isLoading || state.error || shown === 0) {
    el.cafeGrid.hidden = true;
    syncMapMarkers();
    return;
  }

  el.cafeGrid.hidden = false;
  const frag = document.createDocumentFragment();
  for (let i = 0; i < shown; i++) {
    const cafe = state.filteredCafes[i];
    const entry = cardNodes.get(cafe.id) || createCardElement(cafe, i);
    entry.distEl.textContent = formatDistance(cafe.distanceKm);
    updateCardVisualState(cafe.id);
    frag.appendChild(entry.el);
  }
  el.cafeGrid.replaceChildren(frag);
  syncMapMarkers();
}

function clearCardNodeCache() {
  cardNodes.clear();
  el.cafeGrid.replaceChildren();
}

/* --- Google Map & Advanced Markers --- */
async function initMap() {
  if (!mapsLib || !markerLib || mapInstance) return;
  const center = getSearchCenter();
  mapInstance = new mapsLib.Map(el.googleMap, {
    center,
    zoom: state.activeArea.zoom,
    mapId: 'DEMO_MAP_ID',
    gestureHandling: 'greedy',
    mapTypeControl: false,
    streetViewControl: false,
    fullscreenControl: true,
    clickableIcons: false,
    internalUsageAttributionIds: ['gmp_mcp_codeassist_v1_aistudio'],
  });
  prevMapCenterKey = `${center.lat.toFixed(4)},${center.lng.toFixed(4)}:${state.activeArea.zoom}`;

  mapInstance.addListener('idle', () => {
    const c = mapInstance.getCenter();
    if (!c) return;
    const movedKm = calculateDistanceKm(getSearchCenter(), { lat: c.lat(), lng: c.lng() });
    if (movedKm > 1.0) {
      pannedCenter = { lat: c.lat(), lng: c.lng() };
      if (!showSearchArea) {
        showSearchArea = true;
        el.searchAreaWrap.hidden = false;
      }
    } else {
      pannedCenter = null;
      if (showSearchArea) {
        showSearchArea = false;
        el.searchAreaWrap.hidden = true;
      }
    }
  });

  syncMapMarkers();
}

function panMapToSearchCenter() {
  if (!mapInstance) return;
  const c = getSearchCenter();
  const key = `${c.lat.toFixed(4)},${c.lng.toFixed(4)}:${state.activeArea.zoom}`;
  if (key === prevMapCenterKey) return;
  prevMapCenterKey = key;
  mapInstance.panTo(c);
  mapInstance.setZoom(state.activeArea.zoom);
}

function fitMapToResults(places) {
  if (!mapInstance || !places.length || !state.submittedQuery) return;
  if (places.length === 1) {
    mapInstance.panTo(places[0].location);
    mapInstance.setZoom(16);
    prevMapCenterKey = '';
    return;
  }
  const LatLngBoundsCtor = window.google?.maps?.LatLngBounds;
  if (!LatLngBoundsCtor) return;
  const bounds = new LatLngBoundsCtor();
  for (let i = 0; i < places.length; i++) {
    bounds.extend(places[i].location);
  }
  mapInstance.fitBounds(bounds, { top: 48, right: 48, bottom: 48, left: 48 });
  prevMapCenterKey = '';
}

function syncUserMarker() {
  if (!mapInstance || !markerLib) return;
  if (!state.userLocation) {
    if (userMarker) {
      userMarker.map = null;
      userMarker = null;
    }
    return;
  }
  if (!userMarker) {
    const dot = document.createElement('div');
    dot.className = 'user-dot';
    userMarker = new markerLib.AdvancedMarkerElement({
      map: mapInstance,
      position: state.userLocation,
      title: 'Your current location',
      content: dot,
      zIndex: 5,
    });
  } else {
    userMarker.position = state.userLocation;
  }
}

function updateMarkerVisualState(id) {
  const entry = markersMap.get(id);
  if (!entry) return;
  const isSelected = id === state.selectedCafeId;
  const isHovered = id === state.hoveredCafeId;
  entry.pinBtn.classList.toggle('is-active', isSelected || isHovered);
  entry.marker.zIndex = isSelected ? 40 : isHovered ? 30 : 10;
}

function syncMapMarkers() {
  if (!mapInstance || !markerLib) return;
  const visibleIds = new Set();

  for (let i = 0; i < state.filteredCafes.length; i++) {
    const cafe = state.filteredCafes[i];
    visibleIds.add(cafe.id);
    let entry = markersMap.get(cafe.id);
    if (!entry) {
      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'map-pin';
      pinBtn.setAttribute('aria-label', `Select ${cafe.name} on map`);
      pinBtn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg><span>${
        cafe.rating ? cafe.rating.toFixed(1) : 'New'
      }</span>`;
      pinBtn.addEventListener('mouseenter', () => setHoveredCafe(cafe.id));
      pinBtn.addEventListener('mouseleave', () => setHoveredCafe(null));
      pinBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        selectCafe(cafe);
      });

      const marker = new markerLib.AdvancedMarkerElement({
        map: mapInstance,
        position: cafe.location,
        title: `${cafe.name}${cafe.rating ? ` (${cafe.rating.toFixed(1)}★)` : ''}`,
        content: pinBtn,
        zIndex: 10,
      });
      marker.addListener('gmp-click', () => selectCafe(cafe));
      entry = { marker, pinBtn };
      markersMap.set(cafe.id, entry);
    } else {
      entry.marker.map = mapInstance;
      entry.marker.position = cafe.location;
    }
    updateMarkerVisualState(cafe.id);
  }

  markersMap.forEach((entry, id) => {
    if (!visibleIds.has(id)) {
      entry.marker.map = null;
    }
  });

  syncUserMarker();
}

/* --- Live Google Places API (New) Fetching --- */
async function runSearch(force = false) {
  if (!placesLib) return;
  const key = buildSearchKey();
  if (!force && lastSearchKey === key) return;

  const reqId = ++searchRequestId;

  if (!force) {
    const cached = searchCache.get(key);
    if (cached) {
      lastSearchKey = key;
      clearCardNodeCache();
      state.cafes = cached;
      state.error = null;
      state.isLoading = false;
      recomputeDistances();
      applyFiltersAndSort();
      updateChromeUI();
      renderListState();
      if (state.submittedQuery && cached.length > 0) {
        fitMapToResults(cached);
      } else {
        panMapToSearchCenter();
      }
      return;
    }
  }

  state.isLoading = true;
  state.error = null;
  clearCardNodeCache();
  updateChromeUI();
  renderListState();
  if (!state.submittedQuery) {
    panMapToSearchCenter();
  }

  const center = getSearchCenter();
  const activeCategory = state.category;
  const query = state.submittedQuery.trim();
  const radius = state.activeArea.radius;

  let fetchPromise;
  if (inFlightSearch && inFlightSearch.key === key) {
    fetchPromise = inFlightSearch.promise;
  } else {
    fetchPromise = (async () => {
      let places = [];
      if (query) {
        const res = await placesLib.Place.searchByText({
          textQuery: `${query} ${activeCategory} Kolkata`,
          fields: LIST_FIELDS,
          locationBias: {
            center,
            radius: Math.min(Math.max(radius, 3000), 15000),
          },
          includedType: activeCategory,
          maxResultCount: 20,
          language: 'en',
          region: 'IN',
        });
        places = res.places || [];
      } else {
        const res = await placesLib.Place.searchNearby({
          fields: LIST_FIELDS,
          locationRestriction: {
            center,
            radius: Math.min(Math.max(radius, 1200), 6000),
          },
          includedPrimaryTypes:
            activeCategory === 'cafe' ? ['cafe', 'coffee_shop'] : ['restaurant'],
          maxResultCount: 20,
          rankPreference: placesLib.SearchNearbyRankPreference.POPULARITY,
          language: 'en',
          region: 'IN',
        });
        places = res.places || [];
      }

      const mapped = await Promise.all(
        places.map(async (place) => {
          let openNow = null;
          try {
            if (typeof place.isOpen === 'function') {
              const r = await place.isOpen();
              if (typeof r === 'boolean') openNow = r;
            }
          } catch {
            openNow = null;
          }
          return mapPlaceToSummary(place, center, openNow);
        })
      );

      const results = [];
      for (let i = 0; i < mapped.length; i++) {
        const item = mapped[i];
        if (!item) continue;
        if (activeCategory === 'cafe' && isSmallTeaShop(item)) continue;
        if (activeCategory === 'restaurant' && item.businessStatus === 'CLOSED_PERMANENTLY') {
          continue;
        }
        results.push(item);
      }
      return results;
    })();
    inFlightSearch = { key, promise: fetchPromise };
  }

  try {
    const results = await fetchPromise;
    if (reqId !== searchRequestId) return;
    lastSearchKey = key;
    searchCache.set(key, results);
    state.cafes = results;
    state.error = null;
    recomputeDistances();
    applyFiltersAndSort();
    if (state.submittedQuery && results.length > 0) {
      fitMapToResults(results);
    }
  } catch (err) {
    if (reqId !== searchRequestId) return;
    lastSearchKey = key;
    if (isQuotaError(err)) {
      showQuotaBanner();
      state.error = 'Unable to load places right now because the Google Maps quota was reached.';
    } else {
      console.error('Error fetching Kolkata places:', err);
      state.error = `Unable to load Kolkata ${getPluralLabel()} from Google Maps. Please try again.`;
    }
    state.cafes = [];
    state.filteredCafes = [];
  } finally {
    if (inFlightSearch?.key === key) inFlightSearch = null;
    if (reqId === searchRequestId) {
      state.isLoading = false;
      updateChromeUI();
      renderListState();
    }
  }
}

/* --- Detail Drawer --- */
function renderDrawerGallery() {
  const cafe = state.selectedDetails;
  if (!cafe) return;
  const photos = cafe.photos || [];
  const safeIdx = Math.min(state.activePhotoIndex, Math.max(photos.length - 1, 0));
  const current = photos[safeIdx];
  const orderedPhotos = current
    ? [current, ...photos.filter((_, i) => i !== safeIdx)]
    : [];

  const fallbackHtml = `<div class="photo-fallback">${
    state.category === 'restaurant' ? SVG.utensils : SVG.coffee
  }<span>No Google photo available</span></div>`;

  const stageWrap = createPhotoElement({
    photos: orderedPhotos,
    alt: `${cafe.name} photo ${safeIdx + 1}`,
    priority: true,
    fallbackHtml,
    onLoadedPhoto: (loaded) => {
      const attr = (loaded || current)?.authorAttributions?.[0];
      el.galleryAttr.innerHTML = buildAttrHtml(attr);
    },
  });
  stageWrap.classList.add('animate-photo-fade');
  el.drawerPhotoStage.replaceChildren(stageWrap);

  const multi = photos.length > 1;
  el.galleryPrev.hidden = !multi;
  el.galleryNext.hidden = !multi;
  el.galleryCounter.hidden = !multi;
  if (multi) {
    el.galleryCounter.textContent = `${safeIdx + 1} / ${photos.length}`;
  }

  if (multi) {
    el.drawerThumbs.hidden = false;
    el.drawerThumbs.replaceChildren();
    photos.forEach((ph, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `thumb-btn${idx === safeIdx ? ' is-active' : ''}`;
      btn.setAttribute('aria-label', `View photo ${idx + 1}`);
      const img = document.createElement('img');
      img.src = ph.url;
      img.alt = `${cafe.name} thumbnail ${idx + 1}`;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.referrerPolicy = getInitialReferrerPolicy(ph.url);
      img.onerror = () => btn.remove();
      btn.appendChild(img);
      btn.addEventListener('click', () => {
        state.activePhotoIndex = idx;
        renderDrawerGallery();
      });
      el.drawerThumbs.appendChild(btn);
    });
  } else {
    el.drawerThumbs.hidden = true;
  }
}

function renderDrawer() {
  const cafe = state.selectedDetails;
  if (!cafe) {
    el.drawer.hidden = true;
    return;
  }

  el.drawer.hidden = false;
  el.drawerTypeLabel.textContent =
    state.category === 'restaurant'
      ? 'Restaurant Details · Google Maps'
      : 'Cafe Details · Google Maps';

  const isFav = state.savedPlaceIds.has(cafe.id);
  el.drawerSaveBtn.classList.toggle('is-fav', isFav);
  el.drawerSaveBtn.setAttribute('aria-pressed', String(isFav));
  el.drawerSaveLabel.textContent = isFav ? 'Saved' : 'Save';

  renderDrawerGallery();

  el.drawerTitle.textContent = cafe.name;

  const metaParts = [];
  if (typeof cafe.rating === 'number') {
    metaParts.push(`<span class="drawer-rating">${SVG.star}${cafe.rating.toFixed(1)}</span>`);
  }
  if (cafe.userRatingCount !== null) {
    metaParts.push(`<span>(${cafe.userRatingCount.toLocaleString()} Google reviews)</span>`);
  }
  metaParts.push('<span aria-hidden="true">·</span>');
  metaParts.push(`<span>${escapeHtml(formatDistance(cafe.distanceKm))} away</span>`);
  el.drawerMeta.innerHTML = metaParts.join('');

  if (cafe.isOpen !== null) {
    el.drawerOpenStatus.hidden = false;
    el.drawerOpenStatus.innerHTML = cafe.isOpen
      ? '<span class="is-open">Open now</span>'
      : '<span class="is-closed">Currently closed</span>';
  } else {
    el.drawerOpenStatus.hidden = true;
  }

  if (cafe.editorialSummary) {
    el.drawerSummary.hidden = false;
    el.drawerSummary.textContent = cafe.editorialSummary;
  } else {
    el.drawerSummary.hidden = true;
  }

  el.drawerDirectionsLink.href = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
    `${cafe.location.lat},${cafe.location.lng}`
  )}&destination_place_id=${encodeURIComponent(cafe.id)}`;

  if (cafe.googleMapsURI) {
    el.drawerMapsLink.hidden = false;
    el.drawerMapsLink.href = cafe.googleMapsURI;
  } else {
    el.drawerMapsLink.hidden = true;
  }

  const amenities = [];
  if (cafe.amenities?.servesCoffee) amenities.push('Specialty coffee');
  if (cafe.amenities?.hasOutdoorSeating) amenities.push('Outdoor seating');
  if (cafe.amenities?.hasWifi) amenities.push('Wi-Fi');
  if (cafe.amenities?.servesBreakfast) amenities.push('Breakfast');
  if (cafe.amenities?.servesBrunch) amenities.push('Brunch');
  if (cafe.amenities?.servesDessert) amenities.push('Desserts');
  if (cafe.amenities?.servesVegetarianFood) amenities.push('Vegetarian options');
  if (cafe.amenities?.hasDineIn) amenities.push('Dine-in');
  if (cafe.amenities?.hasTakeout) amenities.push('Takeaway');

  if (amenities.length > 0) {
    el.drawerAmenities.hidden = false;
    el.drawerAmenitiesText.textContent = amenities.join(' · ');
  } else {
    el.drawerAmenities.hidden = true;
  }

  el.drawerInfoRows.replaceChildren();
  const addrRow = document.createElement('div');
  addrRow.className = 'info-row';
  addrRow.innerHTML = `${SVG.pin}<span>${escapeHtml(cafe.address)}</span>`;
  el.drawerInfoRows.appendChild(addrRow);

  if (cafe.weekdayHours && cafe.weekdayHours.length > 0) {
    const hoursWrap = document.createElement('div');
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'hours-toggle-btn';
    toggleBtn.setAttribute('aria-expanded', String(state.showHours));
    const statusText =
      cafe.isOpen === true
        ? 'Open now · View weekly hours'
        : cafe.isOpen === false
          ? 'Closed · View weekly hours'
          : 'Opening hours';
    toggleBtn.innerHTML = `<span class="hours-toggle-left">${SVG.clock}<span>${statusText}</span></span>${SVG.chevronDown}`;

    const list = document.createElement('ul');
    list.className = 'hours-list animate-fade-in';
    list.hidden = !state.showHours;
    cafe.weekdayHours.forEach((line) => {
      const li = document.createElement('li');
      li.textContent = line;
      list.appendChild(li);
    });

    toggleBtn.addEventListener('click', () => {
      state.showHours = !state.showHours;
      toggleBtn.setAttribute('aria-expanded', String(state.showHours));
      list.hidden = !state.showHours;
    });

    hoursWrap.append(toggleBtn, list);
    el.drawerInfoRows.appendChild(hoursWrap);
  }

  if (cafe.nationalPhoneNumber) {
    const phoneRow = document.createElement('div');
    phoneRow.className = 'info-row';
    const cleanPhone = escapeHtml(cafe.nationalPhoneNumber);
    phoneRow.innerHTML = `${SVG.phone}<a href="tel:${cleanPhone}">${cleanPhone}</a>`;
    el.drawerInfoRows.appendChild(phoneRow);
  }

  if (cafe.websiteURI) {
    const webRow = document.createElement('div');
    webRow.className = 'info-row';
    const label = escapeHtml(
      cafe.websiteURI.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')
    );
    webRow.innerHTML = `${SVG.globe}<a href="${escapeHtml(
      cafe.websiteURI
    )}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    el.drawerInfoRows.appendChild(webRow);
  }

  el.reviewsTotal.textContent =
    cafe.userRatingCount !== null ? `${cafe.userRatingCount.toLocaleString()} total` : '';
  el.drawerReviewsError.hidden = !state.detailsError;
  if (state.detailsError) el.drawerReviewsError.textContent = state.detailsError;

  el.drawerReviewsSkeleton.hidden = !(state.isDetailsLoading && !cafe.detailsLoaded);

  const reviews = cafe.reviews || [];
  if (!state.isDetailsLoading && cafe.detailsLoaded && reviews.length === 0) {
    el.drawerReviewsEmpty.hidden = false;
    el.drawerReviewsEmpty.textContent = `No written Google reviews were returned for this ${
      state.category === 'restaurant' ? 'restaurant' : 'cafe'
    }.`;
  } else {
    el.drawerReviewsEmpty.hidden = true;
  }

  el.drawerReviewsList.replaceChildren();
  reviews.forEach((rev) => {
    const card = document.createElement('article');
    card.className = 'review-card';

    const head = document.createElement('div');
    head.className = 'review-head';

    const authorWrap = document.createElement('div');
    authorWrap.className = 'review-author-wrap';

    const fallbackAvatar = document.createElement('div');
    fallbackAvatar.className = 'review-avatar-fallback';
    fallbackAvatar.textContent = rev.authorName.charAt(0).toUpperCase();

    if (rev.authorPhotoUri) {
      const av = document.createElement('img');
      av.className = 'review-avatar';
      av.src = rev.authorPhotoUri;
      av.alt = rev.authorName;
      av.loading = 'lazy';
      av.referrerPolicy = 'no-referrer';
      av.onerror = () => av.replaceWith(fallbackAvatar);
      authorWrap.appendChild(av);
    } else {
      authorWrap.appendChild(fallbackAvatar);
    }

    const authorMeta = document.createElement('div');
    authorMeta.className = 'review-author-meta';
    if (rev.authorUri) {
      const link = document.createElement('a');
      link.href = rev.authorUri;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'review-author-name';
      link.textContent = rev.authorName;
      authorMeta.appendChild(link);
    } else {
      const span = document.createElement('span');
      span.className = 'review-author-name';
      span.textContent = rev.authorName;
      authorMeta.appendChild(span);
    }
    if (rev.relativeTime) {
      const time = document.createElement('span');
      time.className = 'review-time';
      time.textContent = rev.relativeTime;
      authorMeta.appendChild(time);
    }
    authorWrap.appendChild(authorMeta);
    head.appendChild(authorWrap);

    if (typeof rev.rating === 'number') {
      const ratingEl = document.createElement('span');
      ratingEl.className = 'card-rating';
      ratingEl.innerHTML = `${SVG.star}${rev.rating.toFixed(1)}`;
      head.appendChild(ratingEl);
    }

    card.appendChild(head);
    if (rev.text) {
      const p = document.createElement('p');
      p.className = 'review-text';
      p.textContent = rev.text;
      card.appendChild(p);
    }
    el.drawerReviewsList.appendChild(card);
  });
}

async function selectCafe(summary) {
  const prevId = state.selectedCafeId;
  state.selectedCafeId = summary.id;
  state.activePhotoIndex = 0;
  state.showHours = false;
  if (prevId) {
    updateCardVisualState(prevId);
    updateMarkerVisualState(prevId);
  }
  updateCardVisualState(summary.id);
  updateMarkerVisualState(summary.id);

  if (mapInstance) {
    mapInstance.panTo(summary.location);
  }

  const cached = detailsCache.get(summary.id);
  if (cached) {
    state.selectedDetails = { ...cached, distanceKm: summary.distanceKm };
    state.detailsError = null;
    state.isDetailsLoading = false;
    renderDrawer();
    return;
  }

  state.selectedDetails = {
    ...summary,
    editorialSummary: null,
    nationalPhoneNumber: null,
    websiteURI: null,
    reviews: [],
    amenities: {},
    detailsLoaded: false,
  };
  state.detailsError = null;
  state.isDetailsLoading = true;
  renderDrawer();

  if (!placesLib) return;
  const reqId = ++detailRequestId;

  try {
    const place = new placesLib.Place({
      id: summary.id,
      requestedLanguage: 'en',
      requestedRegion: 'IN',
    });
    await place.fetchFields({ fields: DETAILS_FIELDS });
    if (reqId !== detailRequestId) return;

    let openNow = summary.isOpen;
    try {
      if (typeof place.isOpen === 'function') {
        const res = await place.isOpen();
        if (typeof res === 'boolean') openNow = res;
      }
    } catch {
      // Keep summary status
    }

    const fullPhotos = extractPhotos(place.photos, 800, 5);
    const coords = getLatLngLiteral(place.location) || summary.location;
    const name = place.displayName || summary.name;
    const address = place.formattedAddress || summary.address;

    const details = {
      ...summary,
      name,
      address,
      shortAddress: formatShortAddress(address),
      searchText: buildSearchText(name, address, summary.types),
      location: coords,
      rating: typeof place.rating === 'number' ? place.rating : summary.rating,
      userRatingCount:
        typeof place.userRatingCount === 'number'
          ? place.userRatingCount
          : summary.userRatingCount,
      isOpen: openNow,
      weekdayHours: place.regularOpeningHours?.weekdayDescriptions || summary.weekdayHours,
      googleMapsURI: place.googleMapsURI || summary.googleMapsURI,
      photos: fullPhotos.length > 0 ? fullPhotos : summary.photos,
      primaryPhoto: fullPhotos[0] || summary.primaryPhoto,
      editorialSummary: place.editorialSummary || null,
      nationalPhoneNumber: place.nationalPhoneNumber || null,
      websiteURI: place.websiteURI || null,
      reviews: extractReviews(place.reviews),
      amenities: {
        hasOutdoorSeating: place.hasOutdoorSeating ?? null,
        hasWifi: place.hasWiFi ?? null,
        hasDineIn: place.hasDineIn ?? null,
        hasTakeout: place.hasTakeout ?? null,
        servesCoffee: place.servesCoffee ?? null,
        servesBreakfast: place.servesBreakfast ?? null,
        servesBrunch: place.servesBrunch ?? null,
        servesDessert: place.servesDessert ?? null,
        servesVegetarianFood: place.servesVegetarianFood ?? null,
      },
      detailsLoaded: true,
    };

    detailsCache.set(summary.id, details);
    state.selectedDetails = details;
  } catch (err) {
    if (reqId !== detailRequestId) return;
    if (isQuotaError(err)) {
      showQuotaBanner();
      state.detailsError =
        'Unable to fetch full reviews and gallery because the Google Maps quota was reached.';
    } else {
      console.error('Error fetching place details:', err);
      state.detailsError = 'Could not load Google reviews and full photos for this place.';
    }
  } finally {
    if (reqId === detailRequestId) {
      state.isDetailsLoading = false;
      renderDrawer();
    }
  }
}

function closeDrawer() {
  detailRequestId++;
  const prevId = state.selectedCafeId;
  state.selectedCafeId = null;
  state.selectedDetails = null;
  state.detailsError = null;
  state.isDetailsLoading = false;
  if (prevId) {
    updateCardVisualState(prevId);
    updateMarkerVisualState(prevId);
  }
  el.drawer.hidden = true;
}

/* --- Actions --- */
function setHoveredCafe(id) {
  if (state.hoveredCafeId === id) return;
  const prev = state.hoveredCafeId;
  state.hoveredCafeId = id;
  if (prev) {
    updateCardVisualState(prev);
    updateMarkerVisualState(prev);
  }
  if (id) {
    updateCardVisualState(id);
    updateMarkerVisualState(id);
  }
}

function toggleFavorite(id) {
  if (state.savedPlaceIds.has(id)) {
    state.savedPlaceIds.delete(id);
  } else {
    state.savedPlaceIds.add(id);
  }
  persistSavedPlaceIds(state.savedPlaceIds);
  updateChromeUI();
  updateCardVisualState(id);
  if (state.selectedDetails?.id === id) {
    const isFav = state.savedPlaceIds.has(id);
    el.drawerSaveBtn.classList.toggle('is-fav', isFav);
    el.drawerSaveBtn.setAttribute('aria-pressed', String(isFav));
    el.drawerSaveLabel.textContent = isFav ? 'Saved' : 'Save';
  }
  if (state.favoritesOnly) {
    applyFiltersAndSort();
    renderListState();
  }
}

function selectCategory(next) {
  if (next === state.category) return;
  state.category = next;
  state.searchInput = '';
  state.deferredQuery = '';
  state.submittedQuery = '';
  el.searchInput.value = '';
  closeDrawer();
  void runSearch();
}

function selectArea(area) {
  state.activeArea = area;
  state.customCenter = null;
  state.isUsingUserLocation = false;
  state.locationNotice = null;
  state.searchInput = '';
  state.deferredQuery = '';
  state.submittedQuery = '';
  el.searchInput.value = '';
  closeDrawer();
  void runSearch();
}

function useMyLocation() {
  if (!navigator.geolocation) {
    state.locationNotice =
      'Location services are unavailable in this browser. Showing Park Street instead.';
    updateChromeUI();
    return;
  }

  state.isLocating = true;
  state.locationNotice = null;
  updateChromeUI();

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const coords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      state.userLocation = coords;
      state.isLocating = false;
      syncUserMarker();

      if (isWithinKolkataMetro(coords)) {
        state.customCenter = coords;
        state.isUsingUserLocation = true;
        state.submittedQuery = '';
        state.sortBy = 'distance';
        void runSearch();
      } else {
        state.isUsingUserLocation = false;
        state.locationNotice =
          'You appear to be outside Kolkata. Showing Park Street with live distance updates.';
        recomputeDistances();
        applyFiltersAndSort();
        updateChromeUI();
        renderListState();
      }
    },
    () => {
      state.isLocating = false;
      state.locationNotice =
        'Location access was denied. You can still browse any Kolkata neighborhood.';
      updateChromeUI();
    },
    { enableHighAccuracy: false, timeout: 8000 }
  );
}

function bindEvents() {
  el.brandBtn.addEventListener('click', () => selectArea(KOLKATA_AREAS[0]));
  el.locateBtn.addEventListener('click', useMyLocation);

  el.tabCafe.addEventListener('click', () => selectCategory('cafe'));
  el.tabRestaurant.addEventListener('click', () => selectCategory('restaurant'));

  el.mobileListBtn.addEventListener('click', () => {
    state.mobileView = 'list';
    updateChromeUI();
  });
  el.mobileMapBtn.addEventListener('click', () => {
    state.mobileView = 'map';
    updateChromeUI();
  });

  el.searchInput.addEventListener('input', () => {
    const val = el.searchInput.value;
    state.searchInput = val;
    el.searchClearBtn.hidden = !(val || state.submittedQuery);
    clearTimeout(searchDebounceTimer);

    // If user empties the input after a live Places text search, restore neighborhood results
    if (!val.trim() && state.submittedQuery) {
      state.deferredQuery = '';
      state.submittedQuery = '';
      void runSearch();
      return;
    }

    searchDebounceTimer = setTimeout(() => {
      state.deferredQuery = val;
      applyFiltersAndSort();
      renderListState();
    }, SEARCH_DEBOUNCE_MS);
  });

  el.searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(searchDebounceTimer);
    const trimmed = el.searchInput.value.trim();
    state.searchInput = el.searchInput.value;
    state.deferredQuery = el.searchInput.value;
    state.submittedQuery = trimmed;
    void runSearch();
  });

  el.searchClearBtn.addEventListener('click', () => {
    clearTimeout(searchDebounceTimer);
    const hadSubmitted = Boolean(state.submittedQuery);
    state.searchInput = '';
    state.deferredQuery = '';
    state.submittedQuery = '';
    el.searchInput.value = '';
    updateChromeUI();
    if (hadSubmitted) {
      void runSearch();
    } else {
      applyFiltersAndSort();
      renderListState();
    }
  });

  el.sortGroup.querySelectorAll('.sort-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.sort;
      if (!next || next === state.sortBy) return;
      state.sortBy = next;
      applyFiltersAndSort();
      updateChromeUI();
      renderListState();
    });
  });

  el.toggleOpen.addEventListener('click', () => {
    state.openNowOnly = !state.openNowOnly;
    applyFiltersAndSort();
    updateChromeUI();
    renderListState();
  });

  el.toggleSaved.addEventListener('click', () => {
    state.favoritesOnly = !state.favoritesOnly;
    applyFiltersAndSort();
    updateChromeUI();
    renderListState();
  });

  el.retryBtn.addEventListener('click', () => {
    lastSearchKey = null;
    void runSearch(true);
  });

  el.resetFiltersBtn.addEventListener('click', () => {
    const hadSubmitted = Boolean(state.submittedQuery);
    state.openNowOnly = false;
    state.favoritesOnly = false;
    state.searchInput = '';
    state.deferredQuery = '';
    state.submittedQuery = '';
    el.searchInput.value = '';
    if (hadSubmitted) {
      void runSearch();
    } else {
      applyFiltersAndSort();
      updateChromeUI();
      renderListState();
    }
  });

  el.searchAreaBtn.addEventListener('click', () => {
    if (!pannedCenter) return;
    state.customCenter = pannedCenter;
    state.isUsingUserLocation = false;
    state.submittedQuery = '';
    state.locationNotice = null;
    pannedCenter = null;
    showSearchArea = false;
    el.searchAreaWrap.hidden = true;
    void runSearch();
  });

  el.drawerBackdrop.addEventListener('click', closeDrawer);
  el.drawerCloseBtn.addEventListener('click', closeDrawer);
  el.drawerSaveBtn.addEventListener('click', () => {
    if (state.selectedDetails) toggleFavorite(state.selectedDetails.id);
  });

  el.galleryPrev.addEventListener('click', () => {
    const len = state.selectedDetails?.photos?.length || 0;
    if (len < 2) return;
    state.activePhotoIndex = state.activePhotoIndex === 0 ? len - 1 : state.activePhotoIndex - 1;
    renderDrawerGallery();
  });

  el.galleryNext.addEventListener('click', () => {
    const len = state.selectedDetails?.photos?.length || 0;
    if (len < 2) return;
    state.activePhotoIndex = state.activePhotoIndex === len - 1 ? 0 : state.activePhotoIndex + 1;
    renderDrawerGallery();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.selectedDetails) {
      closeDrawer();
    }
  });

  const downloadPngBtn = document.getElementById('download-icon-png-btn');
  if (downloadPngBtn) {
    downloadPngBtn.addEventListener('click', () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = 512;
        canvas.height = 512;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, 512, 512);
        const link = document.createElement('a');
        link.download = 'adda-and-roast-icon.png';
        link.href = canvas.toDataURL('image/png');
        document.body.appendChild(link);
        link.click();
        link.remove();
      };
      img.src = './adda-and-roast-icon.svg';
    });
  }

  initCookieModal();
}

function initCookieModal() {
  const modal = document.getElementById('cookie-modal');
  const acceptBtn = document.getElementById('cookie-accept-btn');
  const declineBtn = document.getElementById('cookie-decline-btn');
  const closeBtn = document.getElementById('cookie-close-btn');
  if (!modal || !acceptBtn || !declineBtn || !closeBtn) return;

  let dismissedThisSession = false;
  try {
    dismissedThisSession = window.sessionStorage.getItem(COOKIE_DISMISSED_KEY) === '1';
  } catch {
    dismissedThisSession = false;
  }

  const savedChoice = getCookieConsent();
  if (!savedChoice && !dismissedThisSession) {
    modal.hidden = false;
  }

  const hideModal = () => {
    modal.hidden = true;
  };

  acceptBtn.addEventListener('click', () => {
    setCookieConsent('accepted');
    persistSavedPlaceIds(state.savedPlaceIds);
    hideModal();
  });

  declineBtn.addEventListener('click', () => {
    setCookieConsent('declined');
    hideModal();
  });

  closeBtn.addEventListener('click', () => {
    try {
      window.sessionStorage.setItem(COOKIE_DISMISSED_KEY, '1');
    } catch {
      // Ignore storage errors
    }
    hideModal();
  });
}

/* --- Quota & Auth Failure Handlers --- */
window.gm_authFailure = showQuotaBanner;
const origConsoleError = console.error;
console.error = (...args) => {
  origConsoleError.apply(console, args);
  const msg = args.map((a) => String(a)).join(' ');
  if (msg.includes('OverQuotaMapError') || msg.includes('QuotaExceededError')) {
    showQuotaBanner();
  }
};

/* --- Bootstrapping --- */
async function boot() {
  if (!MAPS_API_KEY) {
    el.missingKey.hidden = false;
    el.appShell.hidden = true;
    return;
  }

  renderNeighborhoodControls();
  bindEvents();
  updateChromeUI();

  try {
    loadGoogleMapsBootstrap(MAPS_API_KEY);
    const [maps, places, marker] = await Promise.all([
      window.google.maps.importLibrary('maps'),
      window.google.maps.importLibrary('places'),
      window.google.maps.importLibrary('marker'),
    ]);
    mapsLib = maps;
    placesLib = places;
    markerLib = marker;
    await initMap();
    await runSearch();
  } catch (err) {
    console.error('Failed to initialize Google Maps:', err);
    state.isLoading = false;
    if (isQuotaError(err)) {
      showQuotaBanner();
      state.error = 'Unable to connect to Google Maps because the quota was reached.';
    } else {
      state.error = 'Failed to load Google Maps. Please check your connection and retry.';
    }
    renderListState();
  }
}

void boot();
