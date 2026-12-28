/**
 * Single Source of Truth for Exact Physical Kitchen GPS Coordinates (all 26 locations in Romania).
 * Verified against official Wolt Merchant Portal front-door coordinates + OpenStreetMap Nominatim POIs.
 * Shared across Frontend maps (OrderLiveRouteMap, CouriersMap) and Dual Backends (api-server.js, netlify/functions/api.js).
 *
 * ZERO random hash offsets — every restaurant pin & delivery radius starts at the real building door.
 */

export const EXACT_KITCHENS = {
  // ── BUCUREȘTI & ILFOV (6 fizice) ──
  BUC_UNIRII: {
    lat: 44.429329, lng: 26.102899,
    label: 'BUC UNIRII', city: 'BUCURESTI', normalKm: 5.0,
    address: 'Strada Halelor 17, București'
  },
  BUC_CEAIKOVSKI: {
    lat: 44.465597, lng: 26.105791,
    label: 'BUC CEAIKOVSKI', city: 'BUCURESTI', normalKm: 5.0,
    address: 'Strada Piotr Ilici Ceaikovski 9, București'
  },
  BUC_CORA: {
    lat: 44.433267, lng: 26.036057,
    label: 'BUC CORA', city: 'BUCURESTI', normalKm: 5.0,
    address: 'Bulevardul Iuliu Maniu 19, București'
  },
  BUC_TITAN: {
    lat: 44.420027, lng: 26.178122,
    label: 'BUC TITAN', city: 'BUCURESTI', normalKm: 5.0,
    address: 'Bulevardul 1 Decembrie 1918 33A, București'
  },
  BUC_POPESTI: {
    lat: 44.362414, lng: 26.152203,
    label: 'BUC POPESTI', city: 'BUCURESTI', normalKm: 5.0,
    address: 'Strada Biruinței 87, Popești-Leordeni'
  },
  BALOTESTI: {
    lat: 44.603852, lng: 26.069541,
    label: 'BALOTESTI', city: 'BALOTESTI', normalKm: 5.0,
    address: 'Calea București 2bis, Balotești'
  },

  // ── IAȘI (2 fizice) ──
  IASI_1: {
    lat: 47.162589, lng: 27.563980,
    label: 'IASI#1', city: 'IASI', normalKm: 5.0,
    address: 'Piața Voievozilor A9, Iași'
  },
  IASI_2: {
    lat: 47.155377, lng: 27.606816,
    label: 'IASI#2', city: 'IASI', normalKm: 5.0,
    address: 'T17 Campus, Bulevardul Tudor Vladimirescu 111, Iași'
  },

  // ── CLUJ-NAPOCA (2 fizice) ──
  CLUJ_CENTER: {
    lat: 46.770314, lng: 23.584954,
    label: 'CLUJ-NAPOCA', city: 'CLUJ-NAPOCA', normalKm: 4.5,
    address: 'Strada Emil Isac 15, Cluj-Napoca'
  },
  CLUJ_VIVO: {
    lat: 46.748905, lng: 23.531877,
    label: 'SMASH ME CLUJ', city: 'CLUJ-NAPOCA', normalKm: 4.5,
    address: 'Strada Avram Iancu 492-500 (VIVO!), Florești, Cluj'
  },

  // ── CONSTANȚA (2 fizice) ──
  CONSTANTA_TOMIS: {
    lat: 44.177807, lng: 28.652856,
    label: 'CONSTANTA (Tomis 56)', city: 'CONSTANTA', normalKm: 5.0,
    address: 'Bulevardul Tomis 56, Constanța'
  },
  CONSTANTA_CITYPARK: {
    lat: 44.203808, lng: 28.632333,
    label: 'CONSTANTA (City Park)', city: 'CONSTANTA', normalKm: 5.0,
    address: 'City Park Mall, Bulevardul Alexandru Lăpușneanu 116C, Constanța'
  },

  // ── ORADEA (2 fizice) ──
  ORADEA_LOTUS: {
    lat: 47.058323, lng: 21.914498,
    label: 'ORADEA (Lotus)', city: 'ORADEA', normalKm: 4.5,
    address: 'Lotus Retail Park, Strada Ștefan Octavian Iosif 7, Oradea'
  },
  ORADEA_NUFARULUI: {
    lat: 47.035917, lng: 21.949129,
    label: 'ORADEA (Nufărului)', city: 'ORADEA', normalKm: 4.5,
    address: 'Strada Nufărului 30, Oradea'
  },

  // ── CELELALTE 13 ORAȘE (1 bucătărie fizică per oraș) ──
  BACAU: {
    lat: 46.571894, lng: 26.913696,
    label: 'BACAU', city: 'BACAU', normalKm: 4.5,
    address: 'Strada 9 Mai 29, Bacău'
  },
  BOTOSANI: {
    lat: 47.740476, lng: 26.656837,
    label: 'BOTOSANI', city: 'BOTOSANI', normalKm: 4.5,
    address: 'Bulevardul George Enescu 4, Botoșani'
  },
  BRAILA: {
    lat: 45.267920, lng: 27.972576,
    label: 'BRAILA', city: 'BRAILA', normalKm: 4.5,
    address: 'Strada Școlilor 2, Brăila'
  },
  BRASOV: {
    lat: 45.632441, lng: 25.639050,
    label: 'BRASOV', city: 'BRASOV', normalKm: 4.5,
    address: 'Calea București 107, Brașov'
  },
  CRAIOVA: {
    lat: 44.312940, lng: 23.833095,
    label: 'CRAIOVA', city: 'CRAIOVA', normalKm: 4.5,
    address: 'Electroputere Mall, Calea București 80, Craiova'
  },
  GALATI: {
    lat: 45.427671, lng: 28.018445,
    label: 'GALATI', city: 'GALATI', normalKm: 4.5,
    address: 'Strada Brașov 91 / Țiglina 3, Galați'
  },
  PIATRA_NEAMT: {
    lat: 46.934623, lng: 26.347939,
    label: 'PIATRA NEAMT', city: 'PIATRA NEAMT', normalKm: 4.5,
    address: 'Shopping City, Bulevardul Decebal 79, Piatra Neamț'
  },
  PITESTI: {
    lat: 44.854709, lng: 24.866835,
    label: 'PITESTI', city: 'PITESTI', normalKm: 4.5,
    address: 'Strada Teilor 33, Pitești'
  },
  SIBIU: {
    lat: 45.776977, lng: 24.159668,
    label: 'SIBIU', city: 'SIBIU', normalKm: 4.5,
    address: 'Bulevardul Mihai Viteazul 1A, Șelimbăr, Sibiu'
  },
  SUCEAVA: {
    lat: 47.643571, lng: 26.238931,
    label: 'SUCEAVA', city: 'SUCEAVA', normalKm: 4.5,
    address: 'Bulevardul George Enescu 38, Suceava'
  },
  TARGU_MURES: {
    lat: 46.539163, lng: 24.576666,
    label: 'TARGU MURES', city: 'TARGU MURES', normalKm: 4.5,
    address: 'Bulevardul 1 Decembrie 1918 157, Târgu Mureș'
  },
  TIMISOARA: {
    lat: 45.730315, lng: 21.247691,
    label: 'TIMISOARA', city: 'TIMISOARA', normalKm: 5.0,
    address: 'Sud Plaza, Strada Mareșal Constantin Prezan 70-72, Timișoara'
  },
  TULCEA: {
    lat: 45.179161, lng: 28.789146,
    label: 'TULCEA', city: 'TULCEA', normalKm: 4.0,
    address: 'Strada Isaccei 57 bis, Tulcea'
  }
}

export const CITY_FALLBACK_COORDS = {
  'BUCURESTI': { lat: 44.429329, lng: 26.102899, zoom: 12 },
  'BALOTESTI': { lat: 44.603852, lng: 26.069541, zoom: 13 },
  'IASI': { lat: 47.162589, lng: 27.563980, zoom: 13 },
  'TIMISOARA': { lat: 45.730315, lng: 21.247691, zoom: 13 },
  'CLUJ-NAPOCA': { lat: 46.770314, lng: 23.584954, zoom: 13 },
  'CLUJ': { lat: 46.770314, lng: 23.584954, zoom: 13 },
  'BRASOV': { lat: 45.632441, lng: 25.639050, zoom: 13 },
  'CONSTANTA': { lat: 44.177807, lng: 28.652856, zoom: 13 },
  'ORADEA': { lat: 47.058323, lng: 21.914498, zoom: 13 },
  'SUCEAVA': { lat: 47.643571, lng: 26.238931, zoom: 13 },
  'BACAU': { lat: 46.571894, lng: 26.913696, zoom: 13 },
  'CRAIOVA': { lat: 44.312940, lng: 23.833095, zoom: 13 },
  'PITESTI': { lat: 44.854709, lng: 24.866835, zoom: 13 },
  'PLOIESTI': { lat: 44.945100, lng: 26.022100, zoom: 13 },
  'SIBIU': { lat: 45.776977, lng: 24.159668, zoom: 13 },
  'GALATI': { lat: 45.427671, lng: 28.018445, zoom: 13 },
  'ARAD': { lat: 46.186600, lng: 21.312300, zoom: 13 },
  'TARGU MURES': { lat: 46.539163, lng: 24.576666, zoom: 13 },
  'BOTOSANI': { lat: 47.740476, lng: 26.656837, zoom: 13 },
  'BRAILA': { lat: 45.267920, lng: 27.972576, zoom: 13 },
  'TULCEA': { lat: 45.179161, lng: 28.789146, zoom: 13 },
  'PIATRA NEAMT': { lat: 46.934623, lng: 26.347939, zoom: 13 },
  'BAIA MARE': { lat: 47.656700, lng: 23.585000, zoom: 13 },
  'SATU MARE': { lat: 47.792600, lng: 22.885900, zoom: 13 },
  'BUZAU': { lat: 45.150000, lng: 26.816700, zoom: 13 }
}

function norm(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
}

/**
 * Resolve exact front-door kitchen metadata & coordinates from city, restaurant name, brand, or address.
 * Matches city/name/conception FIRST so street names mentioning another city
 * (e.g. "Strada Brașov 91, Galați" or "Calea București 107, Brașov") never mis-route.
 */
export function resolveExactKitchen({ city = '', restaurantName = '', brandName = '', address = '', conception = '' } = {}) {
  const c = norm(city)
  const primary = norm(`${city} ${restaurantName} ${conception}`)
  const full = norm(`${city} ${restaurantName} ${brandName} ${address} ${conception}`)

  // 1. Exact sub-hubs (Balotești, București 5 hubs, Iași 2 hubs)
  if (primary.includes('BALOTESTI') || primary.includes('CORBEANCA') || full.includes('BALOTESTI')) {
    return { key: 'BALOTESTI', ...EXACT_KITCHENS.BALOTESTI }
  }
  if (primary.includes('POPESTI') || primary.includes('LEORDENI') || primary.includes('BUCURESTI-05') || full.includes('BIRUINTEI')) {
    return { key: 'BUC_POPESTI', ...EXACT_KITCHENS.BUC_POPESTI }
  }
  if (primary.includes('CEAIKOVSKI') || primary.includes('FLOREASCA') || primary.includes('AVIATORILOR') || primary.includes('BUCURESTI-04') || full.includes('CEAIKOVSKI')) {
    return { key: 'BUC_CEAIKOVSKI', ...EXACT_KITCHENS.BUC_CEAIKOVSKI }
  }
  if (primary.includes('CORA') || primary.includes('LUJERULUI') || primary.includes('MILITARI') || primary.includes('BUCURESTI-03') || full.includes('IULIU MANIU')) {
    return { key: 'BUC_CORA', ...EXACT_KITCHENS.BUC_CORA }
  }
  if (primary.includes('TITAN') || primary.includes('BUCURESTI-01') || full.includes('1 DECEMBRIE 1918 33') || full.includes('1 DECEMBRIE 1918, NR. 33')) {
    return { key: 'BUC_TITAN', ...EXACT_KITCHENS.BUC_TITAN }
  }
  if (primary.includes('UNIRII') || primary.includes('BUCURESTI-02') || full.includes('HALELOR')) {
    return { key: 'BUC_UNIRII', ...EXACT_KITCHENS.BUC_UNIRII }
  }

  // Iași (2 hubs)
  if (primary.includes('IASI#2') || primary.includes('IASI-02') || primary.includes('IASI 2') || full.includes('VLADIMIRESCU') || full.includes('VLADIMERESCU') || full.includes('T17')) {
    return { key: 'IASI_2', ...EXACT_KITCHENS.IASI_2 }
  }
  if (primary.includes('IASI#1') || primary.includes('IASI-01') || primary.includes('IASI 1') || full.includes('VOIEVOZILOR') || full.includes('VOEVOZILOR') || c === 'IASI' || primary.includes('IASI')) {
    return { key: 'IASI_1', ...EXACT_KITCHENS.IASI_1 }
  }

  // Cluj (2 physical locations: Emil Isac 15 vs VIVO! Smash Me / Crunch)
  if (c === 'CLUJ-NAPOCA' || c === 'CLUJ' || primary.includes('CLUJ')) {
    if (full.includes('SMASH') || full.includes('CRUNCH') || full.includes('AVRAM IANCU') || full.includes('VIVO')) {
      return { key: 'CLUJ_VIVO', ...EXACT_KITCHENS.CLUJ_VIVO }
    }
    return { key: 'CLUJ-NAPOCA', ...EXACT_KITCHENS.CLUJ_CENTER }
  }

  // Constanța (2 physical locations: Tomis 56 Roll Master/Love Sushi vs City Park Mall Poki Woki/Crunch/Smash Me)
  if (c === 'CONSTANTA' || primary.includes('CONSTANTA')) {
    const concNorm = norm(conception)
    if (!concNorm.includes('TOMIS') && (full.includes('POKI') || full.includes('WOKI') || full.includes('IKURA') || full.includes('SMASH') || full.includes('CRUNCH') || full.includes('LAPUSNEANU') || full.includes('CITY PARK'))) {
      return { key: 'CONSTANTA_CITYPARK', ...EXACT_KITCHENS.CONSTANTA_CITYPARK }
    }
    return { key: 'CONSTANTA', ...EXACT_KITCHENS.CONSTANTA_TOMIS }
  }

  // Oradea (2 physical locations: Str. Nufărului 30 Poki Woki & Love Sushi vs Lotus Retail Park Roll Master)
  if (c === 'ORADEA' || primary.includes('ORADEA')) {
    if (full.includes('NUFARUL') || full.includes('ORADEA-02') || full.includes('POKI') || full.includes('LOVE')) {
      return { key: 'ORADEA_NUFARULUI', ...EXACT_KITCHENS.ORADEA_NUFARULUI }
    }
    return { key: 'ORADEA', ...EXACT_KITCHENS.ORADEA_LOTUS }
  }

  // Single-kitchen cities: match primary (city + restaurantName + conception) FIRST to prevent street-name collisions!
  const matchSingleCity = (haystack) => {
    if (haystack.includes('MURES')) return { key: 'TARGU MURES', ...EXACT_KITCHENS.TARGU_MURES }
    if (haystack.includes('PIATRA NEAMT') || haystack.includes('DECEBAL 79')) return { key: 'PIATRA NEAMT', ...EXACT_KITCHENS.PIATRA_NEAMT }
    if (haystack.includes('TIMISOARA') || haystack.includes('PREZAN')) return { key: 'TIMISOARA', ...EXACT_KITCHENS.TIMISOARA }
    if (haystack.includes('GALATI') || haystack.includes('TIGLINA')) return { key: 'GALATI', ...EXACT_KITCHENS.GALATI }
    if (haystack.includes('BRASOV')) return { key: 'BRASOV', ...EXACT_KITCHENS.BRASOV }
    if (haystack.includes('CRAIOVA') || haystack.includes('ELECTROPUTERE')) return { key: 'CRAIOVA', ...EXACT_KITCHENS.CRAIOVA }
    if (haystack.includes('BRAILA')) return { key: 'BRAILA', ...EXACT_KITCHENS.BRAILA }
    if (haystack.includes('SIBIU') || haystack.includes('SELIMBAR')) return { key: 'SIBIU', ...EXACT_KITCHENS.SIBIU }
    if (haystack.includes('SUCEAVA')) return { key: 'SUCEAVA', ...EXACT_KITCHENS.SUCEAVA }
    if (haystack.includes('BOTOSANI')) return { key: 'BOTOSANI', ...EXACT_KITCHENS.BOTOSANI }
    if (haystack.includes('BACAU')) return { key: 'BACAU', ...EXACT_KITCHENS.BACAU }
    if (haystack.includes('PITESTI')) return { key: 'PITESTI', ...EXACT_KITCHENS.PITESTI }
    if (haystack.includes('TULCEA')) return { key: 'TULCEA', ...EXACT_KITCHENS.TULCEA }
    return null
  }
  const byPrimary = matchSingleCity(primary)
  if (byPrimary) return byPrimary
  const byFull = matchSingleCity(full)
  if (byFull) return byFull

  // Fallback by canonical city center (no random jitter!)
  const fb = CITY_FALLBACK_COORDS[c] || CITY_FALLBACK_COORDS['BUCURESTI']
  return { key: c || 'BUCURESTI', lat: fb.lat, lng: fb.lng, label: c || 'BUCURESTI', city: c || 'BUCURESTI', normalKm: 4.5, address: '' }
}

function haversineKmSimple(a, b) {
  if (!a || !b) return 0
  const toRad = (d) => (d * Math.PI) / 180
  const R = 6371
  const dLat = toRad((b.lat || 0) - (a.lat || 0))
  const dLng = toRad((b.lng || 0) - (a.lng || 0))
  const q = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat || 0)) * Math.cos(toRad(b.lat || 0)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.atan2(Math.sqrt(q), Math.sqrt(1 - q))
}

/**
 * Extract valid Romania GPS coordinates from an order's customer payload
 * (supports BOTH flat `customer.lat/lng` from iiko/Syrve AND nested `customer.coordinates`).
 * When `restCoords` is provided, rejects corrupted cross-city GPS (> 35 km from kitchen, e.g. Brasov coords on a Braila order).
 */
export function extractExactOrderCustomerCoords(order, restCoords = null) {
  const candidates = [
    order?.customer,
    order?.customer?.coordinates,
    order?._order_meta?.customer,
    order?._order_meta?.coordinates
  ]
  for (const cand of candidates) {
    if (!cand || typeof cand !== 'object') continue
    const lat = Number(cand.lat ?? cand.latitude)
    const lng = Number(cand.lng ?? cand.lon ?? cand.longitude)
    if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= 43.4 && lat <= 48.4 && lng >= 20.1 && lng <= 30.0) {
      if (restCoords && Number.isFinite(Number(restCoords.lat)) && Number.isFinite(Number(restCoords.lng))) {
        const distKm = haversineKmSimple({ lat: Number(restCoords.lat), lng: Number(restCoords.lng) }, { lat, lng })
        if (distKm > 35) continue
      }
      return { lat, lng, isExactGps: true }
    }
  }
  return null
}

/**
 * Detect orders that have NO real customer GPS and NO real customer street address
 * (e.g. Bolt Food GDPR placeholder addresses like "Iasi, Piata Voievozilor, 1" where iiko stores
 * the restaurant's own street + ", 1", or aggregator pickup/null addresses).
 * Prevents maps from fabricating fake customer pins and fake courier routes!
 */
export function isOrderAddressMissingOrPlaceholder(order, kitchen = null) {
  if (extractExactOrderCustomerCoords(order, kitchen)) return false
  const rawAddr = String(order?.customer?.address || '').trim()
  if (rawAddr.length < 4) return true

  const plat = String(order?.platform || order?.raw_platform || '').toLowerCase()
  const addrNorm = norm(rawAddr)

  // Bolt Food (GDPR): iiko populates "<City>, <Kitchen Street>, 1" as a dummy address
  if (plat.includes('bolt') && /,\s*1\s*$/.test(rawAddr)) {
    return true
  }

  // Generic placeholder check: address ends in ", 1" and shares the kitchen's own street tokens
  if (/,\s*1\s*$/.test(rawAddr) && kitchen?.address) {
    const kitchenStreetTokens = norm(kitchen.address)
      .split(/[^A-Z0-9]+/)
      .filter(tok => tok.length >= 5 && !['STRADA', 'BULEVARDUL', 'CALEA', 'PIATA', 'ROMANIA', 'BUCURESTI', 'SECTOR'].includes(tok))
    if (kitchenStreetTokens.some(tok => addrNorm.includes(tok))) {
      return true
    }
  }

  return false
}

function aerialKm(a, b) {
  const toRad = (deg) => (deg * Math.PI) / 180
  const dLat = toRad((b.lat || 0) - (a.lat || 0))
  const dLng = toRad((b.lng || 0) - (a.lng || 0))
  const s1 = Math.sin(dLat / 2)
  const s2 = Math.sin(dLng / 2)
  const q = s1 * s1 + Math.cos(toRad(a.lat || 0)) * Math.cos(toRad(b.lat || 0)) * s2 * s2
  return 2 * 6371 * Math.atan2(Math.sqrt(q), Math.sqrt(1 - q))
}

/**
 * Clean & geocode a Romanian street address (used ONLY when iiko/Syrve has no valid customer GPS, e.g. Bolt Food).
 * Primary: ArcGIS World Geocoding Service (rooftop Romanian house numbers, full CORS, proximity-biased to `restCoords`).
 * Fallback: OpenStreetMap Nominatim.
 */
export async function geocodeRomanianAddress(rawStreet, cityName, restCoords) {
  const cleaned = String(rawStreet || '')
    .replace(/\b(ROU|Romania|România|\d{6})\b/gi, '')
    .replace(/[;#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length < 4) return null

  // Normalize iiko/Bolt format "Strada X, București, 15B" -> "Strada X 15B" so house number stays with street
  const cityEsc = String(cityName || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const cityNoDiac = norm(cityName || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const parts = cleaned
    .split(',')
    .map(p => p.trim())
    .filter(p => {
      if (!p) return false
      if (cityEsc && new RegExp(`^${cityEsc}$`, 'i').test(p)) return false
      if (cityNoDiac && norm(p) === cityNoDiac) return false
      return true
    })
  const normalizedStreet = parts.join(' ').replace(/\s+/g, ' ').trim() || cleaned
  const q = cityName ? `${normalizedStreet}, ${cityName}, Romania` : `${normalizedStreet}, Romania`

  // 1. ArcGIS World Geocoder (fast, CORS-enabled, rooftop accuracy in Romania)
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 2400)
    const locParam = restCoords?.lat && restCoords?.lng ? `&location=${restCoords.lng},${restCoords.lat}` : ''
    const res = await fetch(
      `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?SingleLine=${encodeURIComponent(q)}&countryCode=ROU${locParam}&f=json&maxLocations=1`,
      { signal: ctrl.signal }
    )
    clearTimeout(timer)
    if (res.ok) {
      const json = await res.json()
      const cand = json?.candidates?.[0]
      const gLat = Number(cand?.location?.y)
      const gLng = Number(cand?.location?.x)
      if (Number.isFinite(gLat) && Number.isFinite(gLng) && Number(cand?.score || 0) >= 65) {
        const dist = aerialKm(restCoords, { lat: gLat, lng: gLng })
        if (dist >= 0.05 && dist <= 22) {
          return { lat: gLat, lng: gLng, isExactGps: true }
        }
      }
    }
  } catch (_) {}

  // 2. Fallback: OpenStreetMap Nominatim
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 2400)
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=ro&q=${encodeURIComponent(q)}`,
      { signal: ctrl.signal }
    )
    clearTimeout(timer)
    if (res.ok) {
      const arr = await res.json()
      const hit = arr?.[0]
      const gLat = Number(hit?.lat)
      const gLng = Number(hit?.lon)
      if (Number.isFinite(gLat) && Number.isFinite(gLng)) {
        const dist = aerialKm(restCoords, { lat: gLat, lng: gLng })
        if (dist >= 0.05 && dist <= 22) {
          return { lat: gLat, lng: gLng, isExactGps: true }
        }
      }
    }
  } catch (_) {}

  return null
}
