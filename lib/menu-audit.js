import crypto from 'crypto'
import { resolveExactKitchen, EXACT_KITCHENS } from './restaurant-locations.js'
import { getStoreMapEntry, loadStoreMap } from './live-platform-checkers.js'

const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
export const PRODUCT_HISTORY_DB_ORDER_ID = 'sys_product_history_v1'

const SYRVE_DEFAULT_KEYS = [
  '93a34e75123e47b897e390f31ecfa4cb',
  'd2879e94add948599051d37154e0ad7d'
]

const GLOVO_CITY_ALT_COORDS = {
  CTA: { lat: EXACT_KITCHENS.CONSTANTA_CITYPARK.lat, lng: EXACT_KITCHENS.CONSTANTA_CITYPARK.lng },
  CLJ: { lat: EXACT_KITCHENS.CLUJ_VIVO.lat, lng: EXACT_KITCHENS.CLUJ_VIVO.lng },
  ORA: { lat: EXACT_KITCHENS.ORADEA_NUFARULUI.lat, lng: EXACT_KITCHENS.ORADEA_NUFARULUI.lng },
  IAS: { lat: EXACT_KITCHENS.IASI_2.lat, lng: EXACT_KITCHENS.IASI_2.lng }
}

// Packaging, cutlery & non-food service groups excluded from "missing on platform" alerts
const NON_FOOD_CATEGORY_RX = /\b(extra|servicii|service|ambalaj|sgr|scos|garantie|pungi|tacamuri|bete|kiosk|doze extra|sosuri extra|sos extra|cartofi extra|cartofi 60g|cartofi 150g)\b/i
const NON_FOOD_ITEM_RX = /\b(punga|ambalaj|garantie sgr|sgr|bete sushi|tacamuri|servetele|sos \w+ \d+g)\b/i

/**
 * Normalize dish name for reliable Romanian/sushi cross-platform matching
 * (fixes known iiko typos like "Philadephia" -> "philadelphia", "Bolgogi" -> "bulgogi").
 */
export function normalizeDishName(raw = '') {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/philadephia/g, 'philadelphia')
    .replace(/bolgogi/g, 'bulgogi')
    .replace(/cheesburger/g, 'cheeseburger')
    .replace(/smashed\s+me/g, 'smash me')
    .replace(/\bdouble\b/g, 'dublu')
    .replace(/somon/g, 'salmon')
    .replace(/creveti/g, 'shrimp')
    .replace(/ton\b/g, 'tuna')
    .replace(/pui\b/g, 'chicken')
    .replace(/\b\d+\s*(g|gr|ml|buc|pcs|cm)\b/g, ' ')
    .replace(/[^\w\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function dishTokens(normName) {
  return new Set(normName.split(' ').filter(t => t.length >= 2 && !['cu', 'de', 'la', 'si', 'by', 'in', 'new'].includes(t)))
}

function matchDish(iikoNorm, iikoToks, platformIndex) {
  if (!iikoNorm) return null
  if (platformIndex.byNorm.has(iikoNorm)) return platformIndex.byNorm.get(iikoNorm)
  // High-confidence token Jaccard / containment match (handles minor punctuation/ordering differences)
  let best = null
  let bestScore = 0
  for (const cand of platformIndex.list) {
    if (!cand.tokens.size || !iikoToks.size) continue
    let inter = 0
    for (const t of iikoToks) if (cand.tokens.has(t)) inter++
    if (inter === 0) continue
    const union = iikoToks.size + cand.tokens.size - inter
    const jaccard = inter / union
    const contain = inter / Math.min(iikoToks.size, cand.tokens.size)
    const score = (jaccard >= 0.72 || (contain >= 0.9 && Math.abs(iikoToks.size - cand.tokens.size) <= 1)) ? Math.max(jaccard, contain * 0.92) : 0
    if (score > bestScore) {
      bestScore = score
      best = cand
    }
  }
  return best
}

async function getSyrveTokenAndOrg(orgId, restaurant) {
  globalThis.__MENU_SYRVE_TOKENS = globalThis.__MENU_SYRVE_TOKENS || new Map()
  globalThis.__MENU_SYRVE_ORG_KEY = globalThis.__MENU_SYRVE_ORG_KEY || new Map()

  const candidateKeys = []
  const cfgKey = restaurant?.iiko_config?.api_login || restaurant?.iiko_config?.apiLogin
  if (cfgKey) candidateKeys.push(String(cfgKey).trim())
  if (process.env.SYRVE_SMASHME_API_LOGIN) candidateKeys.push(String(process.env.SYRVE_SMASHME_API_LOGIN).trim())
  if (process.env.SYRVE_API_LOGINS) {
    String(process.env.SYRVE_API_LOGINS).split(',').map(s => s.trim()).filter(Boolean).forEach(k => candidateKeys.push(k))
  }
  for (const dk of SYRVE_DEFAULT_KEYS) candidateKeys.push(dk)

  const cachedKey = globalThis.__MENU_SYRVE_ORG_KEY.get(orgId)
  const orderedKeys = [...new Set(cachedKey ? [cachedKey, ...candidateKeys] : candidateKeys)]

  for (const apiKey of orderedKeys) {
    try {
      let tokObj = globalThis.__MENU_SYRVE_TOKENS.get(apiKey)
      if (!tokObj || Date.now() - tokObj.ts > 12 * 60 * 1000) {
        const res = await fetch('https://api-eu.syrve.live/api/1/access_token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ apiLogin: apiKey }),
          signal: AbortSignal.timeout(4000)
        })
        if (!res.ok) continue
        const j = await res.json().catch(() => null)
        if (!j?.token) continue
        tokObj = { token: j.token, ts: Date.now() }
        globalThis.__MENU_SYRVE_TOKENS.set(apiKey, tokObj)
      }
      // Verify org belongs to this key by fetching nomenclature (cached 10 min per orgId)
      const nomCacheKey = `nom:${orgId}`
      globalThis.__MENU_SYRVE_NOM_CACHE = globalThis.__MENU_SYRVE_NOM_CACHE || new Map()
      const cachedNom = globalThis.__MENU_SYRVE_NOM_CACHE.get(nomCacheKey)
      if (cachedNom && Date.now() - cachedNom.ts < 10 * 60 * 1000) {
        return { token: tokObj.token, nom: cachedNom.data }
      }
      const nomRes = await fetch('https://api-eu.syrve.live/api/1/nomenclature', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokObj.token}` },
        body: JSON.stringify({ organizationId: orgId }),
        signal: AbortSignal.timeout(6000)
      })
      if (!nomRes.ok) continue
      const nom = await nomRes.json().catch(() => null)
      if (nom && Array.isArray(nom.products)) {
        globalThis.__MENU_SYRVE_ORG_KEY.set(orgId, apiKey)
        globalThis.__MENU_SYRVE_NOM_CACHE.set(nomCacheKey, { ts: Date.now(), data: nom })
        return { token: tokObj.token, nom }
      }
    } catch (_) { }
  }
  return null
}

function selectBrandRootNames(restaurant) {
  const hay = `${restaurant?.name || ''} ${restaurant?.brand || ''} ${restaurant?.brands?.name || ''}`.toUpperCase()
  if (hay.includes('POKI') || hay.includes('IKURA')) return ['POKI WOKI PLATFORME', 'POKI WOKI']
  if (hay.includes('CRUNCH')) return ['CRUNCH', 'MENIU']
  if (hay.includes('SMASH')) return ['MENIU']
  return ['SUSHI MASTER', 'MENIU']
}

/**
 * Fetch live iiko/Syrve brand menu + real-time stop_lists for a restaurant.
 */
export async function fetchIikoMenuAndStopList(restaurant) {
  const orgId = restaurant?.iiko_restaurant_id || restaurant?.iiko_config?.organization_id
  if (!orgId) return { configured: false, items: [], stopList: [], error: 'iiko organization_id lipsă' }

  const ctx = await getSyrveTokenAndOrg(orgId, restaurant)
  if (!ctx) return { configured: true, items: [], stopList: [], error: 'iiko indisponibil sau cheie neautorizată' }

  const { token, nom } = ctx
  let stopIds = new Set()
  let stopBalances = new Map()
  try {
    const stopRes = await fetch('https://api-eu.syrve.live/api/1/stop_lists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ organizationIds: [orgId] }),
      signal: AbortSignal.timeout(4500)
    })
    if (stopRes.ok) {
      const sj = await stopRes.json().catch(() => null)
      for (const tg of (sj?.terminalGroupStopLists || [])) {
        for (const grp of (tg?.items || [])) {
          for (const p of (grp?.items || [])) {
            if (p?.productId && Number(p.balance) <= 0) {
              stopIds.add(p.productId)
              stopBalances.set(p.productId, Number(p.balance))
            }
          }
        }
      }
    }
  } catch (_) { }

  const gById = new Map((nom.groups || []).map(g => [g.id, g]))
  const rootOf = (gid) => {
    let cur = gById.get(gid)
    let depth = 0
    while (cur?.parentGroup && gById.has(cur.parentGroup) && depth++ < 10) {
      cur = gById.get(cur.parentGroup)
    }
    return cur?.name || ''
  }

  const preferredRoots = selectBrandRootNames(restaurant)
  const itemsByRoot = new Map()
  for (const p of (nom.products || [])) {
    if (p.isDeleted || p.type !== 'Dish') continue
    const sp = p.sizePrices?.[0]?.price
    const price = Number(sp?.currentPrice || 0)
    if (price <= 0 || sp?.isIncludedInMenu === false) continue
    const rootName = rootOf(p.parentGroup).toUpperCase().trim()
    const catName = gById.get(p.parentGroup)?.name || 'Meniu'
    if (NON_FOOD_CATEGORY_RX.test(rootName) || NON_FOOD_CATEGORY_RX.test(catName) || NON_FOOD_ITEM_RX.test(p.name || '')) {
      continue
    }
    if (!itemsByRoot.has(rootName)) itemsByRoot.set(rootName, [])
    itemsByRoot.get(rootName).push({
      id: p.id,
      name: p.name,
      category: catName,
      price,
      onIikoStop: stopIds.has(p.id),
      balance: stopBalances.get(p.id) ?? null
    })
  }

  // Pick the highest-priority brand root that actually has dishes
  let selectedRoot = ''
  let items = []
  for (const pr of preferredRoots) {
    const arr = itemsByRoot.get(pr)
    if (arr && arr.length >= 5) {
      selectedRoot = pr
      items = arr
      break
    }
  }
  if (items.length === 0) {
    // Fallback: largest food root group in org
    for (const [rt, arr] of itemsByRoot.entries()) {
      if (arr.length > items.length) {
        selectedRoot = rt
        items = arr
      }
    }
  }

  // Brand-mismatch guard: never compare Sushi Master iiko catalog against Smash Me / Crunch burger stores
  const restHay = `${restaurant?.name || ''} ${restaurant?.brand || ''} ${restaurant?.brands?.name || ''}`.toUpperCase()
  const isBurgerBrand = (restHay.includes('SMASH') || restHay.includes('CRUNCH')) && !restHay.includes('SUSHI') && !restHay.includes('ROLL')
  if (isBurgerBrand && items.length > 0) {
    const sushiHits = items.filter(it => /rollmaster|sushi|philadelphia|maki|nigiri|california/i.test(it.name || '')).length
    if (sushiHits / items.length > 0.2) {
      return {
        configured: true,
        org_id: orgId,
        root_group: selectedRoot,
        items: [],
        stopList: [],
        error: 'Organizația iiko asociată aparține Sushi Master, nu Smash Me / Crunch'
      }
    }
  }

  // Deduplicate by normalized name inside the selected root
  const dedup = new Map()
  for (const it of items) {
    const k = normalizeDishName(it.name)
    if (!dedup.has(k) || it.onIikoStop) dedup.set(k, it)
  }
  const cleanItems = [...dedup.values()]
  const stopList = cleanItems.filter(it => it.onIikoStop)

  return {
    configured: true,
    org_id: orgId,
    root_group: selectedRoot,
    items: cleanItems,
    stopList,
    error: null
  }
}

/**
 * Fetch LIVE full Glovo menu via v3 store -> v4 content/main (per physical branch addressId, ~250ms, 0 Puppeteer).
 */
export async function fetchGlovoLiveMenu(restaurant, storeEntry = null) {
  const entry = storeEntry || getStoreMapEntry(restaurant)
  const cc = entry?.glovo_city_code
  const target = entry?.glovo_store_id || entry?.glovo_slug
  if (!cc || !target) return { ok: false, error: 'Glovo store_id neconfigurat', items: [], categories: [] }

  const kitchen = resolveExactKitchen({
    city: restaurant.city || entry?.city || '',
    restaurantName: restaurant.name || entry?.name || '',
    brandName: restaurant.brand || '',
    address: restaurant.address || ''
  })

  const buildHeaders = (lat, lng) => ({
    'User-Agent': CHROME_UA,
    'Glovo-API-Version': '14',
    'Glovo-App-Platform': 'web',
    'Glovo-App-Type': 'customer',
    'Glovo-Language-Code': 'ro',
    'Glovo-Location-City-Code': cc,
    'Glovo-Delivery-Location-Latitude': String(lat),
    'Glovo-Delivery-Location-Longitude': String(lng),
    'Glovo-Delivery-Location-Accuracy': '0',
    'Glovo-Delivery-Location-Timestamp': String(Date.now()),
    'Glovo-Perseus-Session-Id': crypto.randomUUID(),
    'Glovo-Perseus-Client-Id': crypto.randomUUID(),
    'Glovo-Dynamic-Session-Id': crypto.randomUUID()
  })

  try {
    let lat = kitchen.lat
    let lng = kitchen.lng
    let storeRes = await fetch(`https://api.glovoapp.com/v3/stores/${encodeURIComponent(target)}`, {
      headers: buildHeaders(lat, lng),
      signal: AbortSignal.timeout(5000)
    })
    if (storeRes.status === 404 && GLOVO_CITY_ALT_COORDS[cc]) {
      lat = GLOVO_CITY_ALT_COORDS[cc].lat
      lng = GLOVO_CITY_ALT_COORDS[cc].lng
      storeRes = await fetch(`https://api.glovoapp.com/v3/stores/${encodeURIComponent(target)}`, {
        headers: buildHeaders(lat, lng),
        signal: AbortSignal.timeout(5000)
      })
    }
    if (!storeRes.ok) return { ok: false, error: `Glovo HTTP ${storeRes.status}`, items: [], categories: [] }
    const storeJson = await storeRes.json().catch(() => null)
    const storeId = storeJson?.id
    const addressId = storeJson?.addressId
    if (!storeId || !addressId) return { ok: false, error: 'Glovo addressId indisponibil', items: [], categories: [] }

    const menuRes = await fetch(`https://api.glovoapp.com/v4/stores/${storeId}/addresses/${addressId}/content/main`, {
      headers: buildHeaders(lat, lng),
      signal: AbortSignal.timeout(6500)
    })
    if (!menuRes.ok) return { ok: false, error: `Glovo menu HTTP ${menuRes.status}`, items: [], categories: [] }
    const menuJson = await menuRes.json().catch(() => null)

    const seen = new Map()
    const categories = []
    for (const sec of (menuJson?.data?.body || [])) {
      const catTitle = sec?.data?.title || ''
      if (catTitle && !categories.includes(catTitle)) categories.push(catTitle)
      for (const el of (sec?.data?.elements || [])) {
        const d = el?.data
        if (!d?.name) continue
        const n = normalizeDishName(d.name)
        if (!seen.has(n)) {
          seen.set(n, {
            name: d.name,
            category: catTitle || 'Glovo',
            price: Number(d.price || 0),
            available: d.available !== false
          })
        }
      }
    }
    return {
      ok: true,
      store_id: storeId,
      address_id: addressId,
      branch_address: storeJson.address ? String(storeJson.address).replace(/\n/g, ', ').trim() : null,
      open: storeJson.open === true,
      categories,
      items: [...seen.values()]
    }
  } catch (err) {
    return { ok: false, error: err.message, items: [], categories: [] }
  }
}

/**
 * Fetch LIVE full Wolt menu via public consumer-assortment endpoint (~200ms, 0 Puppeteer).
 */
export async function fetchWoltLiveMenu(restaurant, storeEntry = null) {
  const entry = storeEntry || getStoreMapEntry(restaurant)
  const slug = entry?.wolt_slug
  if (!slug) return { ok: false, error: 'Wolt slug neconfigurat', items: [], categories: [] }

  try {
    const res = await fetch(
      `https://consumer-api.wolt.com/consumer-api/consumer-assortment/v1/venues/slug/${encodeURIComponent(slug)}/assortment`,
      { headers: { 'User-Agent': CHROME_UA, Accept: 'application/json' }, signal: AbortSignal.timeout(6500) }
    )
    if (!res.ok) return { ok: false, error: `Wolt menu HTTP ${res.status}`, items: [], categories: [] }
    const json = await res.json().catch(() => null)
    const catByItem = new Map()
    const categories = []
    for (const c of (json?.categories || [])) {
      if (c?.name) categories.push(c.name)
      for (const id of (c?.item_ids || [])) catByItem.set(id, c.name || 'Wolt')
    }
    const seen = new Map()
    for (const it of (json?.items || [])) {
      if (!it?.name || it.is_cutlery) continue
      const n = normalizeDishName(it.name)
      if (!seen.has(n)) {
        seen.set(n, {
          name: it.name,
          category: catByItem.get(it.id) || 'Wolt',
          price: Number(((Number(it.price || 0)) / 100).toFixed(2)),
          available: it.enabled !== false && it.is_available !== false
        })
      }
    }
    return { ok: true, slug, categories, items: [...seen.values()] }
  } catch (err) {
    return { ok: false, error: err.message, items: [], categories: [] }
  }
}

/**
 * Compare live platform menu against active iiko dishes & iiko stop-list.
 */
export function comparePlatformMenuVsIiko({ iikoItems = [], platformItems = [] }) {
  const availPlatform = platformItems.filter(p => p.available !== false)
  const platformIndex = { byNorm: new Map(), list: [] }
  for (const p of availPlatform) {
    const norm = normalizeDishName(p.name)
    const entry = { ...p, norm, tokens: dishTokens(norm) }
    platformIndex.byNorm.set(norm, entry)
    platformIndex.list.push(entry)
  }

  const missingOnPlatform = []
  const iikoStopDesync = []
  const iikoStopSynced = []
  const priceDiffs = []
  const catStats = new Map()
  let matchedCount = 0

  for (const dish of iikoItems) {
    const norm = normalizeDishName(dish.name)
    const toks = dishTokens(norm)
    const hit = matchDish(norm, toks, platformIndex)

    if (!dish.onIikoStop) {
      const cs = catStats.get(dish.category) || { total: 0, present: 0 }
      cs.total++
      if (hit) cs.present++
      catStats.set(dish.category, cs)
    }

    if (dish.onIikoStop) {
      if (hit) {
        // DANGER: kitchen put this product on STOP in iiko, yet it is STILL active/sellable on the platform!
        iikoStopDesync.push({
          name: dish.name,
          category: dish.category,
          iiko_price: dish.price,
          platform_name: hit.name,
          platform_price: hit.price
        })
      } else {
        iikoStopSynced.push({ name: dish.name, category: dish.category })
      }
    } else if (hit) {
      matchedCount++
      if (dish.price > 0 && hit.price > 0) {
        const diffPct = Math.round(((hit.price - dish.price) / dish.price) * 100)
        if (Math.abs(diffPct) >= 20 && Math.abs(hit.price - dish.price) >= 5) {
          priceDiffs.push({
            name: dish.name,
            category: dish.category,
            iiko_price: dish.price,
            platform_price: hit.price,
            diff_pct: diffPct
          })
        }
      }
    } else {
      missingOnPlatform.push({
        name: dish.name,
        category: dish.category,
        iiko_price: dish.price
      })
    }
  }

  const missingCategories = []
  for (const [cat, st] of catStats.entries()) {
    if (st.total >= 3 && st.present === 0) {
      missingCategories.push({ category: cat, iiko_items_count: st.total })
    }
  }

  return {
    total_live: availPlatform.length,
    iiko_active_total: iikoItems.filter(i => !i.onIikoStop).length,
    matched_count: matchedCount,
    coverage_pct: iikoItems.length > 0 ? Math.round((matchedCount / Math.max(1, iikoItems.filter(i => !i.onIikoStop).length)) * 100) : 100,
    missing_on_platform: missingOnPlatform,
    missing_categories: missingCategories,
    iiko_stop_desync: iikoStopDesync,
    iiko_stop_synced: iikoStopSynced,
    price_diffs: priceDiffs.slice(0, 30)
  }
}

export async function loadProductHistoryRegistry(supabase) {
  if (!supabase) return { events: [], snapshots: {} }
  try {
    const { data } = await supabase
      .from('platform_sales')
      .select('items')
      .eq('order_id', PRODUCT_HISTORY_DB_ORDER_ID)
      .maybeSingle()
    const payload = data?.items?.[0] || {}
    return {
      events: Array.isArray(payload.events) ? payload.events : [],
      snapshots: (payload.snapshots && typeof payload.snapshots === 'object') ? payload.snapshots : {}
    }
  } catch (_) {
    return { events: [], snapshots: {} }
  }
}

export async function saveProductHistoryRegistry(supabase, registry, fallbackRestaurantId = null) {
  if (!supabase || !registry) return false
  try {
    const trimmedEvents = (registry.events || []).slice(0, 500)
    const payload = [{
      _order_meta: { isPartnerMetaOnly: true, status: 'Cancelled' },
      updated_at: new Date().toISOString(),
      events: trimmedEvents,
      snapshots: registry.snapshots || {}
    }]
    const { data: existing } = await supabase
      .from('platform_sales')
      .select('id')
      .eq('order_id', PRODUCT_HISTORY_DB_ORDER_ID)
      .maybeSingle()
    if (existing?.id) {
      await supabase.from('platform_sales').update({ items: payload }).eq('id', existing.id)
    } else {
      await supabase.from('platform_sales').insert({
        order_id: PRODUCT_HISTORY_DB_ORDER_ID,
        restaurant_id: fallbackRestaurantId || '7990f9b6-9fa0-46d4-9ec5-219d10458ecc',
        platform: 'delivery',
        total_amount: 0,
        placed_at: '2020-01-01T00:00:00.000Z',
        items: payload
      })
    }
    return true
  } catch (_) {
    return false
  }
}

function reconcileProductHistoryEvents(events, { restaurant, platform, missingItems, desyncItems, checkedAt }) {
  const nowMs = new Date(checkedAt).getTime()
  const activeKeySet = new Set()
  const restId = restaurant.id
  const restName = restaurant.name
  const city = restaurant.city || ''

  const ensureOpen = (productName, category, eventType) => {
    const key = `${restId}|${platform}|${eventType}|${normalizeDishName(productName)}`
    activeKeySet.add(key)
    const existing = events.find(e => !e.ended_at && e._key === key)
    if (!existing) {
      events.unshift({
        id: `ph_${crypto.randomBytes(4).toString('hex')}`,
        _key: key,
        restaurant_id: restId,
        restaurant_name: restName,
        city,
        platform,
        product_name: productName,
        category: category || 'Meniu',
        event_type: eventType,
        started_at: checkedAt,
        ended_at: null,
        duration_minutes: null
      })
    }
  }

  for (const m of (missingItems || [])) ensureOpen(m.name, m.category, 'missing_vs_iiko')
  for (const d of (desyncItems || [])) ensureOpen(d.name, d.category, 'iiko_stop_desync')

  // Close any previously open event for this restaurant+platform whose product is now back/synced!
  for (const ev of events) {
    if (!ev.ended_at && ev.restaurant_id === restId && ev.platform === platform && !activeKeySet.has(ev._key)) {
      ev.ended_at = checkedAt
      ev.duration_minutes = Math.max(1, Math.round((nowMs - new Date(ev.started_at).getTime()) / 60000))
    }
  }
  return events
}

/**
 * Full real-time menu comparison for ONE restaurant (iiko vs Glovo vs Wolt) + history persistence.
 */
export async function auditSingleRestaurantMenu({ restaurant, storeMap = null, supabase = null, persist = true }) {
  if (storeMap) loadStoreMap(storeMap)
  const checkedAt = new Date().toISOString()
  const entry = getStoreMapEntry(restaurant)

  const hasGlovoUrl = Boolean(restaurant?.glovo_url && !String(restaurant.glovo_url).includes('/search'))
  const hasWoltUrl = Boolean(restaurant?.wolt_url && !String(restaurant.wolt_url).includes('/search'))

  const [iiko, glovoMenu, woltMenu] = await Promise.all([
    fetchIikoMenuAndStopList(restaurant),
    hasGlovoUrl ? fetchGlovoLiveMenu(restaurant, entry) : Promise.resolve({ ok: false, configured: false, items: [] }),
    hasWoltUrl ? fetchWoltLiveMenu(restaurant, entry) : Promise.resolve({ ok: false, configured: false, items: [] })
  ])

  const platforms = {}
  if (!hasGlovoUrl) {
    platforms.glovo = { ok: false, configured: false, platform_items_total: 0, error: null }
  } else if (glovoMenu.ok && iiko.items.length > 0) {
    platforms.glovo = {
      ok: true,
      configured: true,
      open: glovoMenu.open,
      address_id: glovoMenu.address_id,
      branch_address: glovoMenu.branch_address,
      ...comparePlatformMenuVsIiko({ iikoItems: iiko.items, platformItems: glovoMenu.items })
    }
  } else {
    platforms.glovo = {
      ok: false,
      configured: true,
      platform_items_total: glovoMenu.ok ? glovoMenu.items.length : 0,
      error: !glovoMenu.ok ? (glovoMenu.error || 'Indisponibil pe Glovo') : (iiko.error || 'iiko indisponibil')
    }
  }

  if (!hasWoltUrl) {
    platforms.wolt = { ok: false, configured: false, platform_items_total: 0, error: null }
  } else if (woltMenu.ok && iiko.items.length > 0) {
    platforms.wolt = {
      ok: true,
      configured: true,
      slug: woltMenu.slug,
      ...comparePlatformMenuVsIiko({ iikoItems: iiko.items, platformItems: woltMenu.items })
    }
  } else {
    platforms.wolt = {
      ok: false,
      configured: true,
      platform_items_total: woltMenu.ok ? woltMenu.items.length : 0,
      error: !woltMenu.ok ? (woltMenu.error || 'Indisponibil pe Wolt') : (iiko.error || 'iiko indisponibil')
    }
  }

  const snapshot = {
    restaurant_id: restaurant.id,
    restaurant_name: restaurant.name,
    city: restaurant.city || '',
    checked_at: checkedAt,
    iiko: {
      configured: iiko.configured,
      root_group: iiko.root_group || null,
      total_dishes: iiko.items.length,
      stop_list_count: iiko.stopList.length,
      stop_list: iiko.stopList,
      error: iiko.error || null
    },
    platforms
  }

  let historyForRestaurant = []
  if (supabase) {
    const reg = await loadProductHistoryRegistry(supabase)
    if (persist) {
      if (platforms.glovo?.ok) {
        reconcileProductHistoryEvents(reg.events, {
          restaurant,
          platform: 'glovo',
          missingItems: platforms.glovo.missing_on_platform,
          desyncItems: platforms.glovo.iiko_stop_desync,
          checkedAt
        })
      }
      if (platforms.wolt?.ok) {
        reconcileProductHistoryEvents(reg.events, {
          restaurant,
          platform: 'wolt',
          missingItems: platforms.wolt.missing_on_platform,
          desyncItems: platforms.wolt.iiko_stop_desync,
          checkedAt
        })
      }
      reg.snapshots[restaurant.id] = {
        checked_at: checkedAt,
        iiko_total: snapshot.iiko.total_dishes,
        iiko_stop_count: snapshot.iiko.stop_list_count,
        glovo_missing: platforms.glovo?.ok ? platforms.glovo.missing_on_platform.length : null,
        glovo_desync: platforms.glovo?.ok ? platforms.glovo.iiko_stop_desync.length : null,
        wolt_missing: platforms.wolt?.ok ? platforms.wolt.missing_on_platform.length : null,
        wolt_desync: platforms.wolt?.ok ? platforms.wolt.iiko_stop_desync.length : null,
        snapshot
      }
      await saveProductHistoryRegistry(supabase, reg, restaurant.id)
    }
    historyForRestaurant = reg.events.filter(e => e.restaurant_id === restaurant.id).slice(0, 60)
  }

  return {
    ...snapshot,
    history: historyForRestaurant
  }
}

const DEFAULT_SYRVE_ORGS = {
  main: '0a7c46eb-f8e1-43f8-bac2-f7c34239d185', // SM BUC UNIRII (full Roll Master + Poki Woki + Love Sushi + Crunch catalog)
  smash: '9c63cff6-1d66-442d-a98d-2302656e3943' // Smash Me Cluj (full Smash Me + Crunch burger catalog)
}

function parseSyrveDescription(raw = '') {
  const cleaned = String(raw || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\r/g, '')
    .trim()
  if (!cleaned) return { composition: null, nutritionText: null, allergens: null, additives: null }

  const lines = cleaned.split('\n').map(l => l.trim()).filter(Boolean)
  const compLines = []
  let nutritionText = null
  let allergens = null
  let additives = null

  for (const line of lines) {
    if (/^(declara[țt]ie nutri[țt]ional[ăa]|valori nutritive)/i.test(line)) {
      nutritionText = line.replace(/^(declara[țt]ie nutri[țt]ional[ăa]|valori nutritive)[^:]*:\s*/i, '').trim()
    } else if (/^alergeni\s*:/i.test(line)) {
      allergens = line.replace(/^alergeni\s*:\s*/i, '').trim()
    } else if (/^e-uri\s*:/i.test(line)) {
      additives = line.replace(/^e-uri\s*:\s*/i, '').trim()
    } else {
      compLines.push(line)
    }
  }
  return {
    composition: compLines.join('\n') || null,
    nutritionText,
    allergens,
    additives
  }
}

/**
 * On-demand real product recipe, ingredients, weight, calories & allergens directly from Syrve EU nomenclature.
 * Cached 10 min in RAM per orgId (0ms on repeat clicks, 0 extra bytes on order lists).
 */
export async function lookupSyrveProductInfo({ name = '', brand = '' } = {}) {
  const rawName = String(name || '').trim()
  if (!rawName) return { found: false }

  const cleanInput = rawName.replace(/^[A-Z0-9]{1,3}_\s*/i, '').trim()
  const targetNorm = normalizeDishName(cleanInput)
  const targetToks = dishTokens(targetNorm)
  if (!targetNorm) return { found: false }

  const brandUp = String(brand || '').toUpperCase()
  const orgOrder = (brandUp.includes('SMASH') || brandUp.includes('CRUNCH'))
    ? [DEFAULT_SYRVE_ORGS.smash, DEFAULT_SYRVE_ORGS.main]
    : [DEFAULT_SYRVE_ORGS.main, DEFAULT_SYRVE_ORGS.smash]

  let bestProduct = null
  let bestScore = 0

  for (const orgId of orgOrder) {
    const ctx = await getSyrveTokenAndOrg(orgId, null)
    if (!ctx?.nom?.products) continue
    for (const p of ctx.nom.products) {
      if (p.isDeleted || p.type !== 'Dish') continue
      const pClean = String(p.name || '').replace(/^[A-Z0-9]{1,3}_\s*/i, '').trim()
      const pNorm = normalizeDishName(pClean)
      if (!pNorm) continue

      let score = 0
      if (pNorm === targetNorm) {
        score = 1.0
      } else {
        const pToks = dishTokens(pNorm)
        if (!pToks.size || !targetToks.size) continue
        let inter = 0
        for (const t of targetToks) if (pToks.has(t)) inter++
        if (inter === 0) continue
        const jaccard = inter / (targetToks.size + pToks.size - inter)
        const contain = inter / Math.min(targetToks.size, pToks.size)
        if (jaccard >= 0.72 || (contain >= 0.9 && Math.abs(targetToks.size - pToks.size) <= 1)) {
          score = Math.max(jaccard, contain * 0.92)
        }
      }

      if (score > 0) {
        // Tie-breaker: strongly prefer entries that actually have real recipe description & nutrition
        const hasDescBonus = (p.description && p.description.trim().length > 10) ? 0.08 : 0
        const totalScore = score + hasDescBonus
        if (totalScore > bestScore) {
          bestScore = totalScore
          bestProduct = p
        }
      }
    }
    if (bestScore >= 1.05) break
  }

  if (!bestProduct) return { found: false }

  const parsed = parseSyrveDescription(bestProduct.description || bestProduct.additionalInfo || '')
  const weightKg = Number(bestProduct.weight || 0)
  const weightGrams = weightKg > 0 ? Math.round(weightKg < 15 ? weightKg * 1000 : weightKg) : null
  const kcal = Number(bestProduct.energyFullAmount || bestProduct.energyAmount || 0)
  const proteins = Number(bestProduct.proteinsFullAmount || bestProduct.proteinsAmount || 0)
  const fats = Number(bestProduct.fatFullAmount || bestProduct.fatAmount || 0)
  const carbs = Number(bestProduct.carbohydratesFullAmount || bestProduct.carbohydratesAmount || 0)
  const isPerPortion = Boolean(bestProduct.energyFullAmount && Number(bestProduct.energyFullAmount) > 0)

  return {
    found: true,
    name: bestProduct.name,
    code: bestProduct.code || null,
    weight_grams: weightGrams,
    composition: parsed.composition,
    nutrition_text: parsed.nutritionText,
    allergens: parsed.allergens,
    additives: parsed.additives,
    image_url: bestProduct.imageLinks?.[0] || null,
    nutrition: kcal > 0 ? {
      scope: isPerPortion ? 'portion' : '100g',
      kcal: Math.round(kcal),
      proteins_g: proteins > 0 ? Number(proteins.toFixed(1)) : null,
      fats_g: fats > 0 ? Number(fats.toFixed(1)) : null,
      carbs_g: carbs > 0 ? Number(carbs.toFixed(1)) : null
    } : null
  }
}
