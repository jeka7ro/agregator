import crypto from 'crypto'

/**
 * Syrve / iiko Server OLAP v2 In-Store Orders Client (Casierie / LA PACHET / Restaurant)
 *
 * Fetches `Delivery.IsDelivery = ORDER_WITHOUT_DELIVERY` receipts that Syrve Cloud Delivery API
 * (`/api/1/deliveries/by_delivery_date_and_status`) never returns.
 *
 * Supports multiple iiko Server hosts configured strictly via environment secrets:
 *   1. Gourmand (Roll Master / Poki Woki / Love Sushi / Crunch — 25 physical kitchens):
 *      SYRVE_OLAP_URL, SYRVE_OLAP_LOGIN, SYRVE_OLAP_PASSWORD
 *   2. Smash Me (SmashMe Cluj — 1 physical kitchen):
 *      SYRVE_SMASHME_OLAP_URL, SYRVE_SMASHME_OLAP_LOGIN, SYRVE_SMASHME_OLAP_PASSWORD
 *
 * Shared by BOTH `netlify/functions/api.js` and `workers/src/api-server.js`.
 */

const OLAP_GROUP_BY_FIELDS = [
  'UniqOrderId.Id',
  'OrderNum',
  'OpenTime',
  'CloseTime',
  'Conception.Code',
  'Conception',
  'OrderDiscount.Type.IDs',
  'OrderDiscount.Type',
  'PayTypes.GUID',
  'PayTypes',
  'OrderType.Id',
  'OrderType',
  'DishName',
  'DishId'
]

const OLAP_AGGREGATE_FIELDS = [
  'DishDiscountSumInt',
  'DishAmountInt',
  'DiscountSum'
]

/**
 * Exact 1:1 mapping from Syrve OLAP Conception -> physical kitchen `iiko_restaurant_id` & canonical city.
 * Anchors every physical kitchen deterministically so street-name collisions
 * (e.g. "Brasov-01 Calea Bucuresti 107", "Craiova Calea Bucuresti 80", "Galati-01 Brasov 91")
 * and multi-kitchen cities (Constanta Tomis vs City Park, Oradea Lotus vs Nufarul, Iasi 1 vs 2,
 * Bucuresti 4 hubs, Cluj Center vs SmashMe) NEVER cross-contaminate.
 */
export const CONCEPTION_TO_KITCHEN_MAP = [
  { match: 'BACAU', orgId: 'd0ca9d11-a38e-48e1-ae02-54ce627f8419', city: 'BACAU', label: 'BACAU', kitchenKey: 'BACAU' },
  { match: 'BALOTESTI', orgId: '264cb8e8-0dc9-46c3-b8f5-6a38f6c43fe9', city: 'BALOTESTI', label: 'BALOTESTI', kitchenKey: 'BALOTESTI' },
  { match: 'BOTOSANI', orgId: 'f6c77b52-5bf8-4808-b4e4-e7fbfa1a2805', city: 'BOTOSANI', label: 'BOTOSANI', kitchenKey: 'BOTOSANI' },
  { match: 'BRAILA', orgId: 'effc9518-ceef-4eec-8ad5-9b48ae84c540', city: 'BRAILA', label: 'BRAILA', kitchenKey: 'BRAILA' },
  { match: 'BRASOV-01', orgId: 'adddb5a0-26e5-4d50-b472-1c74726c3f72', city: 'BRASOV', label: 'BRASOV', kitchenKey: 'BRASOV' },
  { match: 'BUCURESTI POPESTI', orgId: 'c62f1a95-ef5e-489d-b5d7-91eee1966863', city: 'BUCURESTI', label: 'BUC POPESTI', kitchenKey: 'BUC_POPESTI' },
  { match: 'BUCURESTI-01', orgId: '04062575-5a47-426b-9d35-9dc748f24139', city: 'BUCURESTI', label: 'BUC TITAN', kitchenKey: 'BUC_TITAN' },
  { match: 'BUCURESTI-02', orgId: '0a7c46eb-f8e1-43f8-bac2-f7c34239d185', city: 'BUCURESTI', label: 'BUC UNIRII', kitchenKey: 'BUC_UNIRII' },
  { match: 'BUCURESTI-03', orgId: '6956213e-6f71-48ed-9431-44d020511190', city: 'BUCURESTI', label: 'BUC CORA', kitchenKey: 'BUC_CORA' },
  { match: 'BUCURESTI-04', orgId: '742343d9-38c1-4712-add3-1035b6bd7637', city: 'BUCURESTI', label: 'BUC CEAIKOVSKI', kitchenKey: 'BUC_CEAIKOVSKI' },
  { match: 'SMASHME', orgId: '9c63cff6-1d66-442d-a98d-2302656e3943', city: 'CLUJ-NAPOCA', label: 'Smash Me Cluj', kitchenKey: 'CLUJ_VIVO', defaultBrand: 'Smash Me' },
  { match: 'CLUJ-01', orgId: '90296b11-9ba9-4279-a69b-1f84e193315e', city: 'CLUJ-NAPOCA', label: 'CLUJ', kitchenKey: 'CLUJ-NAPOCA' },
  { match: 'POKI WOKI CONSTANTA', orgId: '29ba038b-f7b6-4b64-ad1f-aef5ccbd43c4', city: 'CONSTANTA', label: 'CONSTANTA (City Park)', kitchenKey: 'CONSTANTA_CITYPARK', defaultBrand: 'Poki Woki' },
  { match: 'CONSTANTA-01', orgId: '8ed15b53-e788-411b-8a06-96d0f9ee005a', city: 'CONSTANTA', label: 'CONSTANTA (Tomis 56)', kitchenKey: 'CONSTANTA' },
  { match: 'CRAIOVA', orgId: 'a7f99f17-1ded-4f6f-8920-931ace99b3e0', city: 'CRAIOVA', label: 'CRAIOVA', kitchenKey: 'CRAIOVA' },
  { match: 'GALATI', orgId: '37512ec4-ce69-4ce7-91f8-76d7a4216091', city: 'GALATI', label: 'GALATI', kitchenKey: 'GALATI' },
  { match: 'IASI-01', orgId: '26bc7c2c-5113-4a18-a9e9-c1c84da4ba9f', city: 'IASI', label: 'IASI#1', kitchenKey: 'IASI_1' },
  { match: 'IASI-02', orgId: '9f260bf3-b6d8-42db-b2f1-ee8bb01cc7aa', city: 'IASI', label: 'IASI#2', kitchenKey: 'IASI_2' },
  { match: 'ORADEA-01', orgId: 'f4742901-905f-4b4c-86ea-ce85dc09a041', city: 'ORADEA', label: 'ORADEA (Lotus)', kitchenKey: 'ORADEA', defaultBrand: 'Roll Master' },
  { match: 'ORADEA-02', orgId: 'd1cb5d9d-6aeb-4b0c-adf9-5ce8648ce4e1', city: 'ORADEA', label: 'ORADEA (Nufărului)', kitchenKey: 'ORADEA_NUFARULUI', defaultBrand: 'Poki Woki' },
  { match: 'PIATRA NEAMT', orgId: 'c54de781-08e4-4226-bea8-28565ab2b3d0', city: 'PIATRA NEAMT', label: 'PIATRA NEAMT', kitchenKey: 'PIATRA NEAMT' },
  { match: 'PITESTI', orgId: 'f0454d67-586e-4a21-9fda-f0b0f6f601e9', city: 'PITESTI', label: 'PITESTI', kitchenKey: 'PITESTI' },
  { match: 'SIBIU', orgId: 'c45b986e-5297-47b7-b733-293bbc91da23', city: 'SIBIU', label: 'SIBIU', kitchenKey: 'SIBIU' },
  { match: 'SUCEAVA', orgId: '502e619b-c6bf-47b9-8c93-75833c810deb', city: 'SUCEAVA', label: 'SUCEAVA', kitchenKey: 'SUCEAVA' },
  { match: 'TARGU MURES', orgId: '958aefef-28b5-4f25-9f4d-97fb02d2bf9d', city: 'TARGU MURES', label: 'TARGU MURES', kitchenKey: 'TARGU MURES' },
  { match: 'TIMISOARA', orgId: '0af6b0d4-c56f-4264-9384-965d24c97e43', city: 'TIMISOARA', label: 'TIMISOARA', kitchenKey: 'TIMISOARA' },
  { match: 'TULCEA', orgId: '5989edaa-038d-4407-8d98-be180b5b5b65', city: 'TULCEA', label: 'TULCEA', kitchenKey: 'TULCEA' }
]

function normUpper(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim()
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100
}

function readEnv(key) {
  try {
    if (typeof Netlify !== 'undefined' && Netlify?.env?.get) {
      const v = Netlify.env.get(key)
      if (v) return String(v).trim()
    }
  } catch (_) { }
  return process.env[key] ? String(process.env[key]).trim() : ''
}

export function shiftDayYmd(dayStr, deltaDays = 1) {
  const [y, m, d] = String(dayStr).split('-').map(Number)
  if (!y || !m || !d) return dayStr
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays))
  return dt.toISOString().slice(0, 10)
}

/**
 * Deterministic conception -> physical kitchen lookup (never confuses street names like "Calea Bucuresti" or "Brasov 91").
 */
export function resolveOlapKitchen(conception, serverKey = 'gourmand') {
  if (serverKey === 'smashme') {
    return CONCEPTION_TO_KITCHEN_MAP.find(k => k.match === 'SMASHME')
  }
  const c = normUpper(conception)
  if (!c) return null

  // 1. Exact/ordered specific matches first (handles "GALATI-01 BRASOV 91", "BRASOV-01 CALEA BUCURESTI 107", etc.)
  for (const entry of CONCEPTION_TO_KITCHEN_MAP) {
    if (c.includes(entry.match)) return entry
  }

  // 2. Fallback prefix/keyword match for renamed conceptions
  if (c.startsWith('BRASOV')) return CONCEPTION_TO_KITCHEN_MAP.find(k => k.city === 'BRASOV')
  if (c.includes('TOMIS')) return CONCEPTION_TO_KITCHEN_MAP.find(k => k.match === 'CONSTANTA-01')
  if (c.includes('CONSTANTA') && (c.includes('POKI') || c.includes('CITY PARK') || c.includes('LAPUSNEANU'))) {
    return CONCEPTION_TO_KITCHEN_MAP.find(k => k.match === 'POKI WOKI CONSTANTA')
  }
  if (c.includes('CONSTANTA')) return CONCEPTION_TO_KITCHEN_MAP.find(k => k.match === 'CONSTANTA-01')
  if (c.includes('ORADEA') && (c.includes('NUFARUL') || c.includes('POKI') || c.includes('LOVE'))) {
    return CONCEPTION_TO_KITCHEN_MAP.find(k => k.match === 'ORADEA-02')
  }
  if (c.includes('ORADEA')) return CONCEPTION_TO_KITCHEN_MAP.find(k => k.match === 'ORADEA-01')
  if (c.includes('IASI') && (c.includes('VLADIMIR') || c.includes('VLADIMER') || c.includes('02') || c.includes('#2'))) {
    return CONCEPTION_TO_KITCHEN_MAP.find(k => k.match === 'IASI-02')
  }
  if (c.includes('IASI')) return CONCEPTION_TO_KITCHEN_MAP.find(k => k.match === 'IASI-01')
  if (c.includes('CLUJ')) return CONCEPTION_TO_KITCHEN_MAP.find(k => k.match === 'CLUJ-01')
  if (c.includes('TITAN') || c.includes('1 DECEMBRIE1918 33') || c.includes('1 DECEMBRIE 1918 33')) {
    return CONCEPTION_TO_KITCHEN_MAP.find(k => k.match === 'BUCURESTI-01')
  }
  if (c.includes('UNIRII') || c.includes('HALELOR')) return CONCEPTION_TO_KITCHEN_MAP.find(k => k.match === 'BUCURESTI-02')
  if (c.includes('CORA') || c.includes('LUJERULUI') || c.includes('IULIU MANIU')) {
    return CONCEPTION_TO_KITCHEN_MAP.find(k => k.match === 'BUCURESTI-03')
  }
  if (c.includes('POPESTI') || c.includes('BIRUINTEI') || c.includes('LEORDENI')) {
    return CONCEPTION_TO_KITCHEN_MAP.find(k => k.match === 'BUCURESTI POPESTI')
  }
  if (c.includes('CEAIKOVSKI') || c.includes('FLOREASCA')) {
    return CONCEPTION_TO_KITCHEN_MAP.find(k => k.match === 'BUCURESTI-04')
  }
  if (c.includes('MURES')) return CONCEPTION_TO_KITCHEN_MAP.find(k => k.city === 'TARGU MURES')
  if (c.includes('NEAMT')) return CONCEPTION_TO_KITCHEN_MAP.find(k => k.city === 'PIATRA NEAMT')
  return null
}

function normalizeOlapOrderType(rawOrderType) {
  const s = String(rawOrderType || '').trim()
  if (!s) return 'Casierie (POS)'
  const low = s.toLowerCase()
  if (low.includes('pachet') || low.includes('take')) return 'La Pachet'
  if (low.includes('restaurant') || low.includes('pe loc') || low.includes('mas')) return 'La Masă'
  return s
}

function normalizeWallClockIso(rawTs) {
  if (!rawTs || typeof rawTs !== 'string') return null
  const trimmed = rawTs.trim().replace(' ', 'T')
  const noTz = trimmed.replace(/(Z|[+-]\d{2}:\d{2})$/, '')
  const dt = new Date(`${noTz}Z`)
  return isNaN(dt.getTime()) ? null : dt.toISOString()
}

function brandMatchesRestaurant(brandLower, r) {
  const bName = String(r?.brands?.name || '').toLowerCase()
  const rName = String(r?.name || '').toLowerCase()
  if (brandLower === 'roll master') {
    return bName.includes('roll master') || bName.includes('sushi master') || rName.includes('roll master') || rName.includes('sushi master')
  }
  if (brandLower === 'poki woki') {
    return bName.includes('poki') || bName.includes('woki') || bName.includes('ikura') || rName.includes('poki') || rName.includes('woki') || rName.includes('ikura')
  }
  if (brandLower === 'love sushi') {
    return bName.includes('love') || bName.includes('wls') || rName.includes('love') || rName.includes('wls')
  }
  if (brandLower === 'smash me') {
    return bName === 'smash me' || (rName.includes('smash') && !rName.includes('crunch'))
  }
  if (brandLower === 'crunch') {
    return bName === 'crunch' || rName.includes('crunch')
  }
  return false
}

/**
 * Pure transformation: raw Syrve OLAP v2 SALES rows -> GetApp.FooD `platform: 'casierie'` order objects.
 * Handles split-payment row deduplication (`CARD` + `Numerar`), zero-value `(no payment)` staff rows,
 * exact physical kitchen anchoring, and safe dine-in check dwell guard (never creates >45m fake cook times).
 */
export function groupOlapRowsToOrders(rawRows, {
  serverKey = 'gourmand',
  allRests = [],
  detectBrandFromItems = null,
  resolveMatchingRestaurant = null
} = {}) {
  if (!Array.isArray(rawRows) || rawRows.length === 0) return []

  const restsByOrgId = new Map()
  for (const r of (allRests || [])) {
    if (!r?.iiko_restaurant_id) continue
    if (!restsByOrgId.has(r.iiko_restaurant_id)) restsByOrgId.set(r.iiko_restaurant_id, [])
    restsByOrgId.get(r.iiko_restaurant_id).push(r)
  }

  // 1. Group dish/payment rows by UniqOrderId.Id
  const orderBuckets = new Map()
  for (const row of rawRows) {
    const uid = String(row['UniqOrderId.Id'] || '').trim()
    if (!uid) continue

    let bucket = orderBuckets.get(uid)
    if (!bucket) {
      bucket = {
        uid,
        orderNum: row['OrderNum'] != null ? String(row['OrderNum']) : null,
        openTime: row['OpenTime'] || null,
        closeTime: row['CloseTime'] || null,
        conception: row['Conception'] || '',
        conceptionCode: row['Conception.Code'] || '',
        orderTypeRaw: row['OrderType'] || null,
        payTypes: new Set(),
        discountTypes: new Set(),
        netSum: 0,
        discountSum: 0,
        dishesByKey: new Map()
      }
      orderBuckets.set(uid, bucket)
    }

    const rowNet = Number(row['DishDiscountSumInt'] || 0)
    const rowDisc = Number(row['DiscountSum'] || 0)
    const rowQty = Number(row['DishAmountInt'] || 0)
    bucket.netSum += rowNet
    bucket.discountSum += rowDisc

    const pt = String(row['PayTypes'] || '').trim()
    if (pt) bucket.payTypes.add(pt)

    const dtName = String(row['OrderDiscount.Type'] || '').trim()
    if (dtName) bucket.discountTypes.add(dtName)

    if (!bucket.openTime && row['OpenTime']) bucket.openTime = row['OpenTime']
    if (!bucket.closeTime && row['CloseTime']) bucket.closeTime = row['CloseTime']
    if (!bucket.orderTypeRaw && row['OrderType']) bucket.orderTypeRaw = row['OrderType']

    // Merge split-payment dish rows (same DishId/DishName split across CARD + Numerar)
    const dishName = String(row['DishName'] || '').trim()
    if (dishName) {
      const dishKey = String(row['DishId'] || dishName)
      let dish = bucket.dishesByKey.get(dishKey)
      if (!dish) {
        dish = { dishId: row['DishId'] || null, name: dishName, qty: 0, netSum: 0, discSum: 0 }
        bucket.dishesByKey.set(dishKey, dish)
      }
      dish.qty += rowQty
      dish.netSum += rowNet
      dish.discSum += rowDisc
    }
  }

  // 2. Build normalized GetApp.FooD order rows
  const orders = []
  for (const bucket of orderBuckets.values()) {
    const netAmount = round2(bucket.netSum)
    const discountAmount = Math.max(0, round2(bucket.discountSum))
    const grossAmount = round2(netAmount + discountAmount)

    const realPayTypes = [...bucket.payTypes].filter(p => !/^\(no payment\)$/i.test(p))
    // Skip 0 RON `(no payment)` 100%-discounted internal staff/protocol checks (zero revenue impact, keeps avg ticket & counts clean)
    if (netAmount <= 0 && realPayTypes.length === 0) continue

    const paymentMethod = realPayTypes.length > 0 ? realPayTypes.join(' + ') : 'Casă de marcat'
    const orderTypeLabel = normalizeOlapOrderType(bucket.orderTypeRaw)
    const placedAt = normalizeWallClockIso(bucket.openTime) || normalizeWallClockIso(bucket.closeTime) || new Date().toISOString()

    // Safe dwell-time guard: OLAP CloseTime - OpenTime is check dwell time (can be hours for dine-in tables).
    // Only treat <= 45 min as active prep/service duration; longer tables mark Closed with null cook/close timestamps
    // so Dispatch records `stage = 'delivered'` with 0m instead of fake multi-hour cook times.
    let dwellMinutes = null
    if (bucket.openTime && bucket.closeTime) {
      const oIso = normalizeWallClockIso(bucket.openTime)
      const cIso = normalizeWallClockIso(bucket.closeTime)
      if (oIso && cIso) {
        dwellMinutes = (new Date(cIso).getTime() - new Date(oIso).getTime()) / 60000
      }
    }
    const useCloseAsCook = dwellMinutes !== null && dwellMinutes >= 0 && dwellMinutes <= 45

    const timings = {
      whenCreated: bucket.openTime || null,
      whenConfirmed: null,
      whenPrinted: null,
      whenCookingCompleted: useCloseAsCook ? bucket.closeTime : null,
      whenSended: null,
      whenDelivered: null,
      whenClosed: useCloseAsCook ? bucket.closeTime : null,
      posClosedAt: bucket.closeTime || null,
      completeBefore: null
    }

    const kitchen = resolveOlapKitchen(bucket.conception, serverKey)
    const orgRests = kitchen?.orgId
      ? (restsByOrgId.get(kitchen.orgId) || []).filter(r => r.is_active !== false)
      : []

    // Primary restaurant anchor for this physical kitchen (prefer kitchen's defaultBrand -> Roll Master -> non-Crunch)
    const preferredBrandLower = (kitchen?.defaultBrand || '').toLowerCase()
    const primaryRest = (preferredBrandLower && orgRests.find(r => brandMatchesRestaurant(preferredBrandLower, r)))
      || orgRests.find(r => brandMatchesRestaurant('roll master', r))
      || orgRests.find(r => !String(r.name || '').toLowerCase().includes('crunch'))
      || orgRests[0]
      || null

    const cityCanon = kitchen?.city || ''
    const isCash = /numerar|cash/i.test(paymentMethod)
    const isCard = /card/i.test(paymentMethod)
    const discountLabel = [...bucket.discountTypes].join(', ') || null

    const dishEntries = [...bucket.dishesByKey.values()]
    if (dishEntries.length === 0) continue

    const meta = {
      source: 'syrve_olap',
      posId: bucket.uid,
      orderNumber: bucket.orderNum || bucket.uid.slice(0, 8),
      city: cityCanon || bucket.conception,
      conception: bucket.conception || kitchen?.label || '',
      conceptionCode: bucket.conceptionCode || null,
      customer: null,
      customerName: null,
      customerPhone: null,
      customerAddress: 'În Restaurant',
      courier: null,
      courierName: null,
      courierPhone: null,
      pickUpCode: null,
      externalOrderId: null,
      kioskId: null,
      diningOption: orderTypeLabel,
      paymentMethod,
      isCash,
      isCard,
      orderType: orderTypeLabel,
      discountName: discountLabel,
      grossSum: grossAmount,
      discountSum: discountAmount,
      status: 'Closed',
      stage: 'Closed',
      comment: discountLabel ? `Reducere: ${discountLabel}` : null,
      timings
    }

    const items = dishEntries.map((d, idx) => {
      const cleanQty = d.qty > 0 ? Math.max(1, Math.round(d.qty * 100) / 100) : 1
      const itemNet = round2(d.netSum)
      const itemGross = round2(d.netSum + d.discSum)
      const unitPrice = cleanQty > 0 ? round2((itemGross > 0 ? itemGross : itemNet) / cleanQty) : itemNet
      return {
        product_name: d.name,
        price: unitPrice,
        amount: cleanQty,
        quantity: cleanQty,
        sum: itemNet,
        ...(idx === 0 ? { _order_meta: meta } : {})
      }
    })

    // Brand detection anchored to physical kitchen:
    // - SmashMe server is 100% Smash Me (unless explicitly Crunch items and Smash Me Cluj Crunch exists)
    // - Multi-kitchen cities stay locked to their exact physical kitchen (`orgRests`)
    let detectedBrand = serverKey === 'smashme'
      ? 'Smash Me'
      : (typeof detectBrandFromItems === 'function'
          ? detectBrandFromItems(items, primaryRest)
          : (kitchen?.defaultBrand || primaryRest?.brands?.name || 'Roll Master'))

    let resolvedRest = null
    if (orgRests.length > 0) {
      const bLow = String(detectedBrand || '').toLowerCase()
      resolvedRest = orgRests.find(r => brandMatchesRestaurant(bLow, r)) || primaryRest
      // Keep brand_name consistent with physical kitchen when kitchen only runs a subset of brands
      // (e.g. drink-only receipt at Poki Woki Constanta or Oradea-02 Nufarul stays on that kitchen's brand)
      if (!orgRests.some(r => brandMatchesRestaurant(bLow, r)) && resolvedRest?.brands?.name) {
        const rb = resolvedRest.brands.name
        detectedBrand = rb.toLowerCase().includes('sushi master') ? 'Roll Master'
          : rb.toLowerCase().includes('ikura') ? 'Poki Woki'
          : rb
      }
    } else if (typeof resolveMatchingRestaurant === 'function') {
      resolvedRest = resolveMatchingRestaurant(allRests, primaryRest, detectedBrand, cityCanon, meta) || primaryRest
    } else {
      resolvedRest = primaryRest
    }

    orders.push({
      id: bucket.uid,
      order_id: resolvedRest ? `${bucket.uid}_${resolvedRest.id}` : bucket.uid,
      restaurant_id: resolvedRest?.id || null,
      restaurant_city: cityCanon,
      brand_name: detectedBrand,
      platform: 'casierie',
      total_amount: netAmount,
      gross_amount: grossAmount,
      placed_at: placedAt,
      created_at: placedAt,
      items
    })
  }

  orders.sort((a, b) => new Date(b.placed_at || 0) - new Date(a.placed_at || 0))
  return orders
}

async function fetchWithTimeout(url, options, ms = 4500) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

async function getOlapToken(serverCfg, forceRefresh = false) {
  globalThis.__SYRVE_OLAP_TOKEN_CACHE = globalThis.__SYRVE_OLAP_TOKEN_CACHE || new Map()
  const cacheKey = `${serverCfg.key}:${serverCfg.baseUrl}`
  const cached = globalThis.__SYRVE_OLAP_TOKEN_CACHE.get(cacheKey)
  if (!forceRefresh && cached && (Date.now() - cached.ts < 600000)) {
    return cached.token
  }

  const passHash = crypto.createHash('sha1').update(serverCfg.password).digest('hex')
  const authUrl = `${serverCfg.baseUrl.replace(/\/+$/, '')}/resto/api/auth?login=${encodeURIComponent(serverCfg.login)}&pass=${passHash}`
  const res = await fetchWithTimeout(authUrl, { method: 'GET' }, 3500)
  if (!res.ok) {
    throw new Error(`OLAP auth HTTP ${res.status} (${serverCfg.key})`)
  }
  const token = (await res.text()).trim()
  if (!token || token.length < 16 || token.includes('<')) {
    throw new Error(`OLAP auth invalid token (${serverCfg.key})`)
  }
  globalThis.__SYRVE_OLAP_TOKEN_CACHE.set(cacheKey, { token, ts: Date.now() })
  return token
}

async function postOlapQuery(serverCfg, payload, timeoutMs = 7500) {
  const olapUrl = `${serverCfg.baseUrl.replace(/\/+$/, '')}/resto/api/v2/reports/olap`
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await getOlapToken(serverCfg, attempt > 0)
    const res = await fetchWithTimeout(olapUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cookie': `key=${token}`
      },
      body: JSON.stringify(payload)
    }, timeoutMs)

    if ((res.status === 401 || res.status === 403) && attempt === 0) {
      globalThis.__SYRVE_OLAP_TOKEN_CACHE?.delete(`${serverCfg.key}:${serverCfg.baseUrl}`)
      continue
    }
    if (!res.ok) {
      throw new Error(`OLAP query HTTP ${res.status} (${serverCfg.key})`)
    }
    const json = await res.json()
    return Array.isArray(json?.data) ? json.data : []
  }
  return []
}

async function queryOlapServer(serverCfg, fromDay, toDayExclusive) {
  const payload = {
    reportType: 'SALES',
    buildSummary: 'false',
    groupByRowFields: OLAP_GROUP_BY_FIELDS,
    aggregateFields: OLAP_AGGREGATE_FIELDS,
    filters: {
      'OpenDate.Typed': {
        filterType: 'DateRange',
        periodType: 'CUSTOM',
        from: `${fromDay}T00:00:00.000`,
        to: `${toDayExclusive}T00:00:00.000`
      },
      'Delivery.IsDelivery': {
        filterType: 'IncludeValues',
        values: ['ORDER_WITHOUT_DELIVERY']
      },
      'DeletedWithWriteoff': {
        filterType: 'IncludeValues',
        values: ['NOT_DELETED']
      },
      'OrderDeleted': {
        filterType: 'IncludeValues',
        values: ['NOT_DELETED']
      }
    }
  }
  return postOlapQuery(serverCfg, payload, 4500)
}

function getConfiguredOlapServers() {
  const servers = []
  const gourmandUrl = readEnv('SYRVE_OLAP_URL')
  const gourmandLogin = readEnv('SYRVE_OLAP_LOGIN')
  const gourmandPass = readEnv('SYRVE_OLAP_PASSWORD')
  if (gourmandUrl && gourmandLogin && gourmandPass) {
    servers.push({ key: 'gourmand', baseUrl: gourmandUrl, login: gourmandLogin, password: gourmandPass })
  }

  const smashUrl = readEnv('SYRVE_SMASHME_OLAP_URL')
  const smashLogin = readEnv('SYRVE_SMASHME_OLAP_LOGIN')
  const smashPass = readEnv('SYRVE_SMASHME_OLAP_PASSWORD')
  if (smashUrl && smashLogin && smashPass) {
    servers.push({ key: 'smashme', baseUrl: smashUrl, login: smashLogin, password: smashPass })
  }
  return servers
}

/**
 * Fetch in-store Casierie/POS (`ORDER_WITHOUT_DELIVERY`) orders across all configured Syrve OLAP servers.
 * Pass `{ dayStr: 'YYYY-MM-DD' }` for a single day or `{ fromDay, toDayExclusive }` for a date range.
 * Gracefully returns `[]` if OLAP env vars are unset or a server temporarily times out.
 */
export async function fetchSyrveOlapInStoreOrders({
  dayStr = null,
  fromDay = null,
  toDayExclusive = null,
  allRests = [],
  detectBrandFromItems = null,
  resolveMatchingRestaurant = null
} = {}) {
  const startDay = fromDay || dayStr
  if (!startDay) return []
  const endDayExcl = toDayExclusive || shiftDayYmd(startDay, 1)

  const servers = getConfiguredOlapServers()
  if (servers.length === 0) return []

  const roTodayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Bucharest' })
  const ttlMs = endDayExcl <= roTodayStr ? 43200000 : 15000 // 12h completed past days, 15s live today
  const cacheKey = `olap_${startDay}_${endDayExcl}`

  globalThis.__SYRVE_OLAP_RESULT_CACHE = globalThis.__SYRVE_OLAP_RESULT_CACHE || new Map()
  const cached = globalThis.__SYRVE_OLAP_RESULT_CACHE.get(cacheKey)
  if (cached && (Date.now() - cached.ts < ttlMs)) {
    return cached.data
  }

  globalThis.__SYRVE_OLAP_INFLIGHT = globalThis.__SYRVE_OLAP_INFLIGHT || new Map()
  if (globalThis.__SYRVE_OLAP_INFLIGHT.has(cacheKey)) {
    return globalThis.__SYRVE_OLAP_INFLIGHT.get(cacheKey)
  }

  const runPromise = (async () => {
    const results = await Promise.all(servers.map(async (srv) => {
      try {
        const rawRows = await queryOlapServer(srv, startDay, endDayExcl)
        return groupOlapRowsToOrders(rawRows, {
          serverKey: srv.key,
          allRests,
          detectBrandFromItems,
          resolveMatchingRestaurant
        })
      } catch (err) {
        console.warn(`[SyrveOLAP] ${srv.key} ${startDay}..${endDayExcl} warning:`, err.message)
        return []
      }
    }))

    const merged = results.flat()
    if (merged.length > 0) {
      globalThis.__SYRVE_OLAP_RESULT_CACHE.set(cacheKey, { ts: Date.now(), data: merged })
    }
    return merged
  })().finally(() => {
    globalThis.__SYRVE_OLAP_INFLIGHT.delete(cacheKey)
  })

  globalThis.__SYRVE_OLAP_INFLIGHT.set(cacheKey, runPromise)
  return runPromise
}

/**
 * Pure classifier: OLAP full-sales row (all channels: Delivery + Kiosk + Direct + Casierie) -> `{ channel, brand }`.
 */
export function classifyOlapChannelAndBrand(row, kitchen = null, serverKey = 'gourmand') {
  const isDelivery = String(row['Delivery.IsDelivery'] || '').toUpperCase()
  const src = String(row['Delivery.SourceKey'] || '').toLowerCase()
  const ot = String(row['OrderType'] || '').toLowerCase()

  let channel = 'direct'
  if (isDelivery === 'ORDER_WITHOUT_DELIVERY') {
    channel = 'casierie'
  } else if (src.includes('kiosk') || ot.includes('kiosk')) {
    channel = 'kiosk'
  } else if (src.includes('glovo') || ot.includes('glovo')) {
    channel = 'glovo'
  } else if (src.includes('wolt') || ot.includes('wolt')) {
    channel = 'wolt'
  } else if (src.includes('bolt') || ot.includes('bolt')) {
    channel = 'bolt'
  } else {
    channel = 'direct'
  }

  let brand = kitchen?.defaultBrand || 'Roll Master'
  if (ot.includes('_cr') || ot.includes('crunch')) {
    brand = 'Crunch'
  } else if (serverKey === 'smashme') {
    brand = 'Smash Me'
  } else if (ot.includes('_pw') || ot.includes('poki')) {
    brand = 'Poki Woki'
  } else if (ot.includes('_ls') || ot.includes('love sushi')) {
    brand = 'Love Sushi'
  } else if (!kitchen?.defaultBrand) {
    brand = 'Roll Master'
  }

  return { channel, brand }
}

/**
 * Pure aggregator: converts raw Syrve OLAP full-sales cube rows into normalized per-kitchen/brand/channel/day/hour buckets
 * and compact per-kitchen/brand/channel slices (used by both Dashboard Executive Summary and Dispatch KPIs).
 */
export function aggregateOlapFullSalesRows(rawRows, { serverKey = 'gourmand', allRests = [] } = {}) {
  if (!Array.isArray(rawRows) || rawRows.length === 0) return { buckets: [], slices: [] }

  const restsByOrgId = new Map()
  for (const r of (allRests || [])) {
    if (!r?.iiko_restaurant_id) continue
    if (!restsByOrgId.has(r.iiko_restaurant_id)) restsByOrgId.set(r.iiko_restaurant_id, [])
    restsByOrgId.get(r.iiko_restaurant_id).push(r)
  }

  const buckets = []
  const sliceMap = new Map()

  for (const row of rawRows) {
    const count = Number(row['UniqOrderId.OrdersCount'] || 0)
    const revenue = round2(Number(row['DishDiscountSumInt'] || 0))
    const discount = Math.max(0, round2(Number(row['DiscountSum'] || 0)))
    const grossRevenue = round2(revenue + discount)
    if (count <= 0 && revenue <= 0) continue

    const kitchen = resolveOlapKitchen(row['Conception'] || '', serverKey)
    const { channel, brand } = classifyOlapChannelAndBrand(row, kitchen, serverKey)

    const orgRests = kitchen?.orgId
      ? (restsByOrgId.get(kitchen.orgId) || []).filter(r => r.is_active !== false)
      : []

    const bLow = brand.toLowerCase()
    const matchedRest = orgRests.find(r => brandMatchesRestaurant(bLow, r))
      || (kitchen?.defaultBrand && orgRests.find(r => brandMatchesRestaurant(kitchen.defaultBrand.toLowerCase(), r)))
      || orgRests.find(r => brandMatchesRestaurant('roll master', r))
      || orgRests[0]
      || null

    const restaurantId = matchedRest?.id || kitchen?.orgId || `olap_${kitchen?.kitchenKey || 'general'}_${bLow}`
    const city = kitchen?.city || 'Alte Orașe'
    const kitchenKey = kitchen?.kitchenKey || city
    const restaurantName = matchedRest?.name || `${kitchen?.label || city} (${brand})`
    const day = String(row['OpenDate.Typed'] || '').slice(0, 10)
    const rawHour = row['HourOpen']
    const hour = rawHour !== undefined && rawHour !== null && rawHour !== '' ? parseInt(rawHour, 10) : -1

    buckets.push({
      restaurant_id: restaurantId,
      restaurant_name: restaurantName,
      city,
      kitchen_key: kitchenKey,
      brand,
      channel,
      day,
      hour: Number.isFinite(hour) ? hour : -1,
      count,
      revenue,
      grossRevenue
    })

    const sliceKey = `${restaurantId}|${kitchenKey}|${brand}|${channel}`
    let sl = sliceMap.get(sliceKey)
    if (!sl) {
      sl = {
        restaurant_id: restaurantId,
        restaurant_name: restaurantName,
        city,
        kitchen_key: kitchenKey,
        brand,
        channel,
        count: 0,
        revenue: 0,
        grossRevenue: 0
      }
      sliceMap.set(sliceKey, sl)
    }
    sl.count += count
    sl.revenue = round2(sl.revenue + revenue)
    sl.grossRevenue = round2(sl.grossRevenue + grossRevenue)
  }

  return {
    buckets,
    slices: Array.from(sliceMap.values())
  }
}

/**
 * Fetch 100% authoritative multi-day full sales summary (ALL channels: Glovo, Wolt, Bolt, Kiosk, Direct, Casierie POS)
 * directly from Syrve/iiko OLAP v2 across Gourmand + Smash Me in ~500-1500ms.
 * Completed past ranges (`toDayExclusive <= today`) are cached for 12h so filter switches happen in <50ms.
 */
export async function fetchSyrveOlapFullSalesSummary({
  fromDay = null,
  toDayExclusive = null,
  allRests = [],
  includeProducts = false
} = {}) {
  if (!fromDay || !toDayExclusive || fromDay >= toDayExclusive) {
    return { buckets: [], slices: [], topProducts: [], ok: false }
  }

  const servers = getConfiguredOlapServers()
  if (servers.length === 0) {
    return { buckets: [], slices: [], topProducts: [], ok: false }
  }

  const roTodayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Bucharest' })
  const ttlMs = toDayExclusive <= roTodayStr ? 43200000 : 60000 // 12h completed past ranges, 60s if includes today
  const cacheKey = `olap_full_${fromDay}_${toDayExclusive}_${includeProducts ? 'p1' : 'p0'}`

  globalThis.__SYRVE_OLAP_SUMMARY_CACHE = globalThis.__SYRVE_OLAP_SUMMARY_CACHE || new Map()
  const cached = globalThis.__SYRVE_OLAP_SUMMARY_CACHE.get(cacheKey)
  if (cached && (Date.now() - cached.ts < ttlMs)) {
    return cached.data
  }

  globalThis.__SYRVE_OLAP_SUMMARY_INFLIGHT = globalThis.__SYRVE_OLAP_SUMMARY_INFLIGHT || new Map()
  if (globalThis.__SYRVE_OLAP_SUMMARY_INFLIGHT.has(cacheKey)) {
    return globalThis.__SYRVE_OLAP_SUMMARY_INFLIGHT.get(cacheKey)
  }

  const baseFilters = {
    'OpenDate.Typed': {
      filterType: 'DateRange',
      periodType: 'CUSTOM',
      from: `${fromDay}T00:00:00.000`,
      to: `${toDayExclusive}T00:00:00.000`
    },
    'DeletedWithWriteoff': {
      filterType: 'IncludeValues',
      values: ['NOT_DELETED']
    },
    'OrderDeleted': {
      filterType: 'IncludeValues',
      values: ['NOT_DELETED']
    }
  }

  const salesPayload = {
    reportType: 'SALES',
    buildSummary: 'false',
    groupByRowFields: ['Conception', 'OrderType', 'Delivery.IsDelivery', 'Delivery.SourceKey', 'OpenDate.Typed', 'HourOpen'],
    aggregateFields: ['UniqOrderId.OrdersCount', 'DishDiscountSumInt', 'DiscountSum'],
    filters: baseFilters
  }

  const productsPayload = {
    reportType: 'SALES',
    buildSummary: 'false',
    groupByRowFields: ['DishName'],
    aggregateFields: ['DishAmountInt', 'DishDiscountSumInt'],
    filters: baseFilters
  }

  const runPromise = (async () => {
    const serverResults = await Promise.all(servers.map(async (srv) => {
      try {
        const [salesRows, prodRows] = await Promise.all([
          postOlapQuery(srv, salesPayload, 8500),
          includeProducts ? postOlapQuery(srv, productsPayload, 8500).catch(() => []) : Promise.resolve([])
        ])
        const agg = aggregateOlapFullSalesRows(salesRows, { serverKey: srv.key, allRests })
        return { ok: true, buckets: agg.buckets, slices: agg.slices, prodRows }
      } catch (err) {
        console.warn(`[SyrveOLAPFull] ${srv.key} ${fromDay}..${toDayExclusive} warning:`, err.message)
        return { ok: false, buckets: [], slices: [], prodRows: [] }
      }
    }))

    const anyOk = serverResults.some(r => r.ok)
    const buckets = serverResults.flatMap(r => r.buckets)

    // Merge slices across servers cleanly
    const sliceMap = new Map()
    for (const r of serverResults) {
      for (const sl of r.slices) {
        const k = `${sl.restaurant_id}|${sl.kitchen_key}|${sl.brand}|${sl.channel}`
        const prev = sliceMap.get(k)
        if (!prev) {
          sliceMap.set(k, { ...sl })
        } else {
          prev.count += sl.count
          prev.revenue = round2(prev.revenue + sl.revenue)
          prev.grossRevenue = round2(prev.grossRevenue + sl.grossRevenue)
        }
      }
    }

    // Merge top products across servers cleanly
    const prodMap = new Map()
    for (const r of serverResults) {
      for (const pr of (r.prodRows || [])) {
        const name = String(pr['DishName'] || '').trim()
        if (!name || /^(garantie\s*sgr|ambalaj|punga|tacamuri|bete\s*sushi|service\s*fee)/i.test(name)) continue
        const qty = Number(pr['DishAmountInt'] || 0)
        const rev = Number(pr['DishDiscountSumInt'] || 0)
        if (qty <= 0 && rev <= 0) continue
        const prev = prodMap.get(name)
        if (!prev) {
          prodMap.set(name, { name, qty, revenue: rev })
        } else {
          prev.qty += qty
          prev.revenue += rev
        }
      }
    }
    const topProducts = Array.from(prodMap.values())
      .map(p => ({ name: p.name, qty: Math.round(p.qty), revenue: Math.round(p.revenue) }))
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 20)

    const out = {
      ok: anyOk && buckets.length > 0,
      buckets,
      slices: Array.from(sliceMap.values()),
      topProducts
    }

    if (out.ok) {
      globalThis.__SYRVE_OLAP_SUMMARY_CACHE.set(cacheKey, { ts: Date.now(), data: out })
    }
    return out
  })().finally(() => {
    globalThis.__SYRVE_OLAP_SUMMARY_INFLIGHT.delete(cacheKey)
  })

  globalThis.__SYRVE_OLAP_SUMMARY_INFLIGHT.set(cacheKey, runPromise)
  return runPromise
}

/**
 * Computes exact OLAP completed-days range + live-today flag for multi-day periods.
 * Completed days (`< roTodayStr`) come from Syrve OLAP v2 (1:1 iiko, cached 12h),
 * while `roTodayStr` comes from live Syrve Cloud + Webhooks + OLAP In-Store (zero overlap!).
 */
export function buildMultiDayOlapPlan({
  periodKey = '',
  fromYmd = null,
  toYmd = null,
  roTodayStr = '',
  histCutoffDay = null,
  hasHistBucket = false
} = {}) {
  if (!roTodayStr) {
    return { useOlap: false, olapFromDay: null, olapToDayExcl: null, includeLiveToday: false, bypassHistBucket: false }
  }

  if (periodKey === 'this_week' || periodKey === 'this_month') {
    const startDay = fromYmd || roTodayStr
    return {
      useOlap: true,
      olapFromDay: startDay < roTodayStr ? startDay : null,
      olapToDayExcl: startDay < roTodayStr ? roTodayStr : null,
      includeLiveToday: true,
      bypassHistBucket: true
    }
  }

  if (periodKey === 'last_month' && fromYmd && toYmd) {
    return {
      useOlap: true,
      olapFromDay: fromYmd,
      olapToDayExcl: shiftDayYmd(toYmd, 1),
      includeLiveToday: false,
      bypassHistBucket: true
    }
  }

  if (periodKey === 'custom' && fromYmd && toYmd && fromYmd < toYmd) {
    const [fy, fm, fd] = fromYmd.split('-').map(Number)
    const [ty, tm, td] = toYmd.split('-').map(Number)
    const spanDays = Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000) + 1
    if (spanDays <= 95) {
      const includesToday = toYmd >= roTodayStr && fromYmd <= roTodayStr
      const olapEndExcl = includesToday ? roTodayStr : shiftDayYmd(toYmd < roTodayStr ? toYmd : roTodayStr, 1)
      const hasCompletedPart = fromYmd < olapEndExcl
      return {
        useOlap: true,
        olapFromDay: hasCompletedPart ? fromYmd : null,
        olapToDayExcl: hasCompletedPart ? olapEndExcl : null,
        includeLiveToday: includesToday,
        bypassHistBucket: true
      }
    }
  }

  if ((periodKey === 'this_year' || periodKey === 'all') && hasHistBucket && histCutoffDay) {
    const gapStart = shiftDayYmd(histCutoffDay, 1)
    return {
      useOlap: true,
      olapFromDay: gapStart < roTodayStr ? gapStart : null,
      olapToDayExcl: gapStart < roTodayStr ? roTodayStr : null,
      includeLiveToday: true,
      bypassHistBucket: false
    }
  }

  return { useOlap: false, olapFromDay: null, olapToDayExcl: null, includeLiveToday: false, bypassHistBucket: false }
}

/**
 * Merges completed-day OLAP slices + live today enriched orders + optional historical bucket restStats
 * into a single compact per-(restaurant, kitchen_key, brand, channel) slice array for Dispatch KPI parity.
 */
export function mergeDispatchPeriodSlices({
  olapSlices = [],
  liveTodayOrders = [],
  roTodayStr = '',
  histBucket = null,
  restMap = {},
  getCanonicalCity = null,
  resolveExactKitchen = null
} = {}) {
  const sliceMap = new Map()

  const addSlice = ({ restaurant_id, restaurant_name, city, kitchen_key, brand, channel, count, revenue, grossRevenue }) => {
    const rid = restaurant_id || ''
    const c = city || 'Alte Orașe'
    const kk = kitchen_key || c
    const b = brand || 'Roll Master'
    const ch = channel || 'direct'
    const k = `${rid}|${kk}|${b}|${ch}`
    const prev = sliceMap.get(k)
    if (!prev) {
      sliceMap.set(k, {
        restaurant_id: rid,
        restaurant_name: restaurant_name || `${c} (${b})`,
        city: c,
        kitchen_key: kk,
        brand: b,
        channel: ch,
        count: Number(count) || 0,
        revenue: round2(revenue),
        grossRevenue: round2(grossRevenue || revenue)
      })
    } else {
      prev.count += Number(count) || 0
      prev.revenue = round2(prev.revenue + (Number(revenue) || 0))
      prev.grossRevenue = round2(prev.grossRevenue + (Number(grossRevenue || revenue) || 0))
    }
  }

  // 1. Completed days from Syrve OLAP v2
  for (const sl of (olapSlices || [])) {
    addSlice(sl)
  }

  // 2. Optional historical bucket (for this_year / all up to histCutoffDay)
  if (histBucket?.restStats) {
    for (const [rid, rdata] of Object.entries(histBucket.restStats)) {
      const r = restMap[rid]
      const city = typeof getCanonicalCity === 'function'
        ? (getCanonicalCity(r?.city || r?.name || '') || 'Alte Orașe')
        : (r?.city || 'Alte Orașe')
      let brand = String(r?.brands?.name || 'Roll Master')
      if (brand.toLowerCase().includes('sushi master')) brand = 'Roll Master'
      if (brand.toLowerCase().includes('ikura')) brand = 'Poki Woki'
      const kitchenKey = typeof resolveExactKitchen === 'function'
        ? (resolveExactKitchen({ city, restaurantName: r?.name || '', brandName: brand })?.key || city)
        : city
      const rCnt = Number(rdata.count) || 0
      const rRev = Number(rdata.revenue) || 0
      const rGross = Number(rdata.grossRevenue || rRev) || 0
      if (rCnt <= 0) continue
      for (const [chKey, chVal] of Object.entries(rdata.channels || {})) {
        const cNum = Number(chVal) || 0
        if (cNum <= 0) continue
        const ratio = cNum / rCnt
        addSlice({
          restaurant_id: rid,
          restaurant_name: r?.name || `${city} (${brand})`,
          city,
          kitchen_key: kitchenKey,
          brand,
          channel: chKey,
          count: cNum,
          revenue: rRev * ratio,
          grossRevenue: rGross * ratio
        })
      }
    }
  }

  // 3. Live today orders (strictly roTodayStr, zero overlap with completed OLAP days)
  for (const o of (liveTodayOrders || [])) {
    if (o.stage === 'cancelled') continue
    const oDay = String(o.placed_at || o.created_at || '').slice(0, 10)
    if (roTodayStr && oDay && oDay !== roTodayStr) continue
    const pLow = String(o.channel_type || o.platform || '').toLowerCase()
    const ch = pLow === 'kiosk' ? 'kiosk'
      : (pLow === 'casierie' || pLow === 'in-store' || pLow === 'pos' || pLow === 'restaurant') ? 'casierie'
      : pLow === 'glovo' ? 'glovo'
      : pLow === 'wolt' ? 'wolt'
      : pLow.includes('bolt') ? 'bolt'
      : (pLow === 'own_delivery' || pLow === 'direct' || pLow === 'ecosystem') ? 'direct'
      : (String(o.platform || '').toLowerCase().includes('glovo') ? 'glovo'
        : String(o.platform || '').toLowerCase().includes('wolt') ? 'wolt'
        : String(o.platform || '').toLowerCase().includes('bolt') ? 'bolt' : 'direct')

    const city = o.restaurant_city || (typeof getCanonicalCity === 'function' ? getCanonicalCity(o.restaurant_name || '') : '') || 'Alte Orașe'
    const brand = o.brand_name || 'Roll Master'
    const kitchenKey = typeof resolveExactKitchen === 'function'
      ? (resolveExactKitchen({ city, restaurantName: o.restaurant_name || '', brandName: brand })?.key || city)
      : city
    addSlice({
      restaurant_id: o.restaurant_id || '',
      restaurant_name: o.restaurant_name || `${city} (${brand})`,
      city,
      kitchen_key: kitchenKey,
      brand,
      channel: ch,
      count: 1,
      revenue: Number(o.total_amount) || 0,
      grossRevenue: Number(o.gross_amount || o.total_amount) || 0
    })
  }

  return Array.from(sliceMap.values())
}
