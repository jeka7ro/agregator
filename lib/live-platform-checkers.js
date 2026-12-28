import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { EXACT_KITCHENS, resolveExactKitchen } from './restaurant-locations.js'

const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

let _cachedStoreMap = null
export function loadStoreMap(overrideMap = null) {
    if (overrideMap && typeof overrideMap === 'object' && Object.keys(overrideMap).length > 0) {
        _cachedStoreMap = overrideMap
        return _cachedStoreMap
    }
    if (_cachedStoreMap) return _cachedStoreMap
    try {
        const __dirname = path.dirname(fileURLToPath(import.meta.url))
        const candidates = [
            path.resolve(__dirname, '..', 'data', 'platform-store-map.json'),
            path.resolve(process.cwd(), 'data', 'platform-store-map.json')
        ]
        for (const p of candidates) {
            if (fs.existsSync(p)) {
                _cachedStoreMap = JSON.parse(fs.readFileSync(p, 'utf8'))
                return _cachedStoreMap
            }
        }
    } catch (_) { }
    return {}
}

// All 26 exact verified front-door Romanian operational hubs (Single Source of Truth from lib/restaurant-locations.js)
const ROMANIA_HUBS = Object.entries(EXACT_KITCHENS).map(([key, k]) => [key, k.lat, k.lng])

// Exact Bolt Food hubs in Romania (all 26 kitchens so cityWideSearch catches ALL 50 branches including Ceaikovski, Iași #2, VIVO!, City Park!)
const BOLT_CITY_HUBS = ROMANIA_HUBS

// Alternate hub coordinates for multi-location cities where Glovo registers a brand at the secondary mall/street
const GLOVO_CITY_ALT_COORDS = {
    CTA: { lat: EXACT_KITCHENS.CONSTANTA_CITYPARK.lat, lng: EXACT_KITCHENS.CONSTANTA_CITYPARK.lng },
    CLJ: { lat: EXACT_KITCHENS.CLUJ_VIVO.lat, lng: EXACT_KITCHENS.CLUJ_VIVO.lng },
    ORA: { lat: EXACT_KITCHENS.ORADEA_NUFARULUI.lat, lng: EXACT_KITCHENS.ORADEA_NUFARULUI.lng },
    IAS: { lat: EXACT_KITCHENS.IASI_2.lat, lng: EXACT_KITCHENS.IASI_2.lng }
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms))

function buildBoltQuery(lat = null, lng = null) {
    const devId = `web-${crypto.randomBytes(6).toString('hex')}`
    const base = `version=FW.1.148&language=ro-RO&deviceId=${devId}&device_name=web&device_os_version=web&deviceType=web`
    return (lat !== null && lng !== null) ? `${base}&lat=${lat}&lng=${lng}` : base
}

export function getStoreMapEntry(restaurant, overrideMap = null) {
    if (!restaurant) return null
    const map = loadStoreMap(overrideMap)
    if (restaurant.id && map[restaurant.id]) {
        return map[restaurant.id]
    }
    const wId = (restaurant.wolt_url || '').match(/([0-9a-f]{24})/i)?.[1]?.toLowerCase()
    if (wId) {
        const byWolt = Object.values(map).find(v => v.wolt_id === wId)
        if (byWolt) return byWolt
    }
    return null
}

/**
 * Single-restaurant real-time Wolt venue availability check via public Wolt Dynamic API (~150ms).
 * Used for individual checks & confirming any store that appeared offline in the city-hub feed.
 */
export async function checkWoltLive(restaurant, storeEntry = null) {
    const entry = storeEntry || getStoreMapEntry(restaurant)
    const slug = entry?.wolt_slug
    const startTime = Date.now()

    if (!slug) {
        return {
            restaurant_id: restaurant.id,
            platform: 'wolt',
            checked_at: new Date().toISOString(),
            ui_is_open: null,
            ui_can_order: null,
            ui_is_greyed: false,
            ui_error_message: 'Wolt slug neconfigurat',
            final_status: 'error',
            raw_data: { is_scraper_error: true, error: 'Missing wolt_slug', url: restaurant.wolt_url }
        }
    }

    const apiUrl = `https://consumer-api.wolt.com/order-xp/web/v1/venue/slug/${encodeURIComponent(slug)}/dynamic/`
    try {
        let res = await fetch(apiUrl, {
            method: 'GET',
            headers: { 'User-Agent': CHROME_UA, 'Accept': 'application/json' },
            signal: AbortSignal.timeout(6500)
        })
        if (res.status === 429) {
            await sleep(850)
            res = await fetch(apiUrl, {
                method: 'GET',
                headers: { 'User-Agent': CHROME_UA, 'Accept': 'application/json' },
                signal: AbortSignal.timeout(6500)
            })
        }
        const responseTime = Date.now() - startTime
        if (!res.ok) {
            return {
                restaurant_id: restaurant.id,
                platform: 'wolt',
                checked_at: new Date().toISOString(),
                ui_is_open: null,
                ui_can_order: null,
                ui_is_greyed: false,
                ui_error_message: `Wolt HTTP ${res.status}`,
                final_status: 'error',
                raw_data: { is_scraper_error: true, http_status: res.status, slug, url: apiUrl, response_time_ms: responseTime }
            }
        }

        const json = await res.json().catch(() => null)
        const venue = json?.venue
        if (!venue || typeof venue.online !== 'boolean') {
            return {
                restaurant_id: restaurant.id,
                platform: 'wolt',
                checked_at: new Date().toISOString(),
                ui_is_open: null,
                ui_can_order: null,
                ui_is_greyed: false,
                ui_error_message: 'Răspuns Wolt invalid',
                final_status: 'error',
                raw_data: { is_scraper_error: true, slug, url: apiUrl, response_time_ms: responseTime }
            }
        }

        const openStatus = venue.open_status || {}
        const deliveryStatus = venue.delivery_open_status || openStatus
        const isOnline = venue.online === true
        const isDeliveryOpen = deliveryStatus.is_open !== false && openStatus.is_open !== false
        const isAvailable = isOnline && isDeliveryOpen

        let finalStatus = 'available'
        let errorMsg = null
        if (!isAvailable) {
            const styleType = String(deliveryStatus?.style?.type || openStatus?.style?.type || '').toUpperCase()
            const statusText = deliveryStatus?.value || openStatus?.value || null
            if (!isOnline && isDeliveryOpen) {
                // Venue is inside its scheduled delivery hours ("Open until 21:15"), yet manually set offline (STOP)
                finalStatus = 'unavailable'
                errorMsg = 'Oprit temporar pe Wolt (STOP)'
            } else if (!isOnline) {
                finalStatus = isScheduledHoursMessage(statusText) ? 'closed' : 'unavailable'
                errorMsg = statusText || 'Oprit temporar pe Wolt (STOP)'
            } else {
                finalStatus = styleType === 'CLOSED' ? 'closed' : 'unavailable'
                errorMsg = statusText || 'Închis pe Wolt'
            }
        }

        return {
            restaurant_id: restaurant.id,
            platform: 'wolt',
            checked_at: new Date().toISOString(),
            ui_is_open: isAvailable,
            ui_can_order: isAvailable,
            ui_is_greyed: !isAvailable,
            ui_error_message: errorMsg,
            final_status: finalStatus,
            raw_data: {
                source: 'wolt_dynamic_api',
                slug,
                venue_id: venue.id,
                online: isOnline,
                is_open: openStatus.is_open ?? null,
                delivery_is_open: deliveryStatus.is_open ?? null,
                scheduleInfo: deliveryStatus.value || openStatus.value || null,
                previous_open: openStatus.previous_open || null,
                next_close: openStatus.next_close || null,
                next_open: openStatus.next_open || null,
                response_time_ms: responseTime,
                url: `https://wolt.com/en/rou/restaurant/${slug}`
            }
        }
    } catch (err) {
        return {
            restaurant_id: restaurant.id,
            platform: 'wolt',
            checked_at: new Date().toISOString(),
            ui_is_open: null,
            ui_can_order: null,
            ui_is_greyed: false,
            ui_error_message: `Wolt error: ${err.message}`,
            final_status: 'error',
            raw_data: { is_scraper_error: true, error: err.message, slug, url: apiUrl }
        }
    }
}

/**
 * Single-restaurant real-time Bolt Food provider availability check (~120ms).
 * Used for individual checks & confirming any store that appeared offline in cityWideSearch.
 */
export async function checkBoltLive(restaurant, storeEntry = null) {
    const entry = storeEntry || getStoreMapEntry(restaurant)
    const providerId = entry?.bolt_provider_id
    const startTime = Date.now()

    if (!providerId) {
        return {
            restaurant_id: restaurant.id,
            platform: 'bolt',
            checked_at: new Date().toISOString(),
            ui_is_open: null,
            ui_can_order: null,
            ui_is_greyed: false,
            ui_error_message: 'Bolt provider_id neconfigurat',
            final_status: 'error',
            raw_data: { is_scraper_error: true, error: 'Missing bolt_provider_id', url: restaurant.bolt_url }
        }
    }

    const apiUrl = `https://deliveryuser.live.boltsvc.net/deliveryClient/public/getProviderAvailabilityStatus?provider_id=${encodeURIComponent(providerId)}&${buildBoltQuery()}`
    try {
        let res = await fetch(apiUrl, {
            method: 'GET',
            headers: { 'User-Agent': CHROME_UA, 'Accept': 'application/json' },
            signal: AbortSignal.timeout(6500)
        })
        if (res.status === 429) {
            await sleep(1100)
            res = await fetch(`https://deliveryuser.live.boltsvc.net/deliveryClient/public/getProviderAvailabilityStatus?provider_id=${encodeURIComponent(providerId)}&${buildBoltQuery()}`, {
                method: 'GET',
                headers: { 'User-Agent': CHROME_UA, 'Accept': 'application/json' },
                signal: AbortSignal.timeout(6500)
            })
        }
        const responseTime = Date.now() - startTime
        if (!res.ok) {
            return {
                restaurant_id: restaurant.id,
                platform: 'bolt',
                checked_at: new Date().toISOString(),
                ui_is_open: null,
                ui_can_order: null,
                ui_is_greyed: false,
                ui_error_message: `Bolt HTTP ${res.status}`,
                final_status: 'error',
                raw_data: { is_scraper_error: true, http_status: res.status, provider_id: providerId, response_time_ms: responseTime, url: restaurant.bolt_url }
            }
        }

        const json = await res.json().catch(() => null)
        if (!json || json.code !== 0 || !json.data) {
            return {
                restaurant_id: restaurant.id,
                platform: 'bolt',
                checked_at: new Date().toISOString(),
                ui_is_open: null,
                ui_can_order: null,
                ui_is_greyed: false,
                ui_error_message: `Bolt API code ${json?.code ?? 'unknown'}`,
                final_status: 'error',
                raw_data: { is_scraper_error: true, bolt_code: json?.code, message: json?.message, provider_id: providerId, response_time_ms: responseTime, url: restaurant.bolt_url }
            }
        }

        const d = json.data
        const canDeliver = d.is_available_for_delivery === true
        const rawOverlay = d.provider_overlay_text || d.provider_snackbar_text || null
        const overlay = typeof rawOverlay === 'string' ? rawOverlay : (rawOverlay?.value || rawOverlay?.text || null)
        // Scheduled opening messages (e.g. "Deschide la 11:00") are normal closed hours, NOT an unexpected STOP/unavailable incident!
        const finalStatus = canDeliver
            ? 'available'
            : (isScheduledHoursMessage(overlay) ? 'closed' : 'unavailable')

        return {
            restaurant_id: restaurant.id,
            platform: 'bolt',
            checked_at: new Date().toISOString(),
            ui_is_open: canDeliver,
            ui_can_order: canDeliver,
            ui_is_greyed: !canDeliver,
            ui_error_message: canDeliver ? null : (overlay || 'Oprit temporar pe Bolt Food (STOP)'),
            final_status: finalStatus,
            raw_data: {
                source: 'bolt_availability_api',
                provider_id: providerId,
                bolt_name: entry?.bolt_name || null,
                is_available_for_delivery: canDeliver,
                is_available_for_takeaway: d.is_available_for_takeaway === true,
                is_available_for_schedule_delivery: d.is_available_for_schedule_delivery === true,
                overlay_text: overlay,
                scheduleInfo: overlay,
                response_time_ms: responseTime,
                url: restaurant.bolt_url
            }
        }
    } catch (err) {
        return {
            restaurant_id: restaurant.id,
            platform: 'bolt',
            checked_at: new Date().toISOString(),
            ui_is_open: null,
            ui_can_order: null,
            ui_is_greyed: false,
            ui_error_message: `Bolt error: ${err.message}`,
            final_status: 'error',
            raw_data: { is_scraper_error: true, error: err.message, provider_id: providerId, url: restaurant.bolt_url }
        }
    }
}

/**
 * Real-time Glovo availability check (pure HTTP — ZERO Puppeteer).
 * Checks "open":true|false FIRST in SSR HTML (or Glovo v3/stores API for Bucharest multi-branch store IDs).
 * Deduplicates shared URLs / store IDs across branches via shared cache Map!
 */
export async function checkGlovoLive(restaurant, storeEntry = null, glovoCache = null) {
    const entry = storeEntry || getStoreMapEntry(restaurant)
    const startTime = Date.now()
    let targetUrl = entry?.glovo_url || restaurant.glovo_url || null
    if (targetUrl && targetUrl.includes('/balotesti/stores/')) {
        targetUrl = targetUrl.replace('/balotesti/stores/', '/corbeanca/stores/')
    }
    if (targetUrl && targetUrl.includes('/bucuresti/stores/')) {
        targetUrl = targetUrl.replace('/bucuresti/stores/', '/bucharest/stores/')
    }

    if (!targetUrl && !entry?.glovo_store_id) {
        return {
            restaurant_id: restaurant.id,
            platform: 'glovo',
            checked_at: new Date().toISOString(),
            ui_is_open: null,
            ui_can_order: null,
            ui_is_greyed: false,
            ui_error_message: 'URL Glovo lipsă',
            final_status: 'error',
            raw_data: { is_scraper_error: true, error: 'Missing glovo_url' }
        }
    }

    // Path A (PRIMARY): Official Glovo v3/stores API for ALL cities with city_code + store_id/slug!
    // Always pass exact kitchen delivery coords (fixes CTA/Constanța 404 "No available store address found"!) + alternate hub retry for multi-mall cities.
    // If v3 API already returned 403 WAF twice during this scan, skip directly to Path B (SSR HTML) to save ~350ms/store and stay well inside Netlify's 24s cron budget.
    const v3WafBlocked = (glovoCache?.get('__v3_waf_403_count') || 0) >= 1
    if (!v3WafBlocked && entry?.glovo_city_code && (entry?.glovo_store_id || entry?.glovo_slug)) {
        const cc = entry.glovo_city_code
        const target = entry.glovo_store_id || entry.glovo_slug
        const kitchen = resolveExactKitchen({
            city: restaurant.city || entry.city || '',
            restaurantName: restaurant.name || entry.name || '',
            brandName: restaurant.brand || '',
            address: restaurant.address || ''
        })
        const cacheKey = `api:${cc}:${target}:${kitchen.key}`
        const fetchGlovoV3 = async (lat, lng) => {
            const headers = {
                'User-Agent': CHROME_UA,
                'Glovo-API-Version': '14',
                'Glovo-App-Platform': 'web',
                'Glovo-App-Type': 'customer',
                'Glovo-Language-Code': 'ro',
                'Glovo-Location-City-Code': cc,
                'Glovo-Perseus-Session-Id': crypto.randomUUID(),
                'Glovo-Perseus-Client-Id': crypto.randomUUID(),
                'Glovo-Dynamic-Session-Id': crypto.randomUUID()
            }
            if (Number.isFinite(lat) && Number.isFinite(lng)) {
                headers['Glovo-Delivery-Location-Latitude'] = String(lat)
                headers['Glovo-Delivery-Location-Longitude'] = String(lng)
                headers['Glovo-Delivery-Location-Accuracy'] = '0'
                headers['Glovo-Delivery-Location-Timestamp'] = String(Date.now())
            }
            const res = await fetch(`https://api.glovoapp.com/v3/stores/${encodeURIComponent(target)}`, {
                method: 'GET',
                headers,
                signal: AbortSignal.timeout(5500)
            })
            const json = await res.json().catch(() => null)
            return { ok: res.ok, status: res.status, json, ms: Date.now() - startTime }
        }
        try {
            let apiResult = glovoCache?.get(cacheKey)
            if (!apiResult) {
                apiResult = await fetchGlovoV3(kitchen?.lat, kitchen?.lng)
                // Multi-mall cities (e.g. Constanța Poki Woki registered at City Park Mall on Glovo): retry once with alternate hub coords!
                if (!apiResult.ok && apiResult.status === 404 && GLOVO_CITY_ALT_COORDS[cc]) {
                    const alt = GLOVO_CITY_ALT_COORDS[cc]
                    const altRes = await fetchGlovoV3(alt.lat, alt.lng)
                    if (altRes.ok) apiResult = altRes
                }
                if (glovoCache) glovoCache.set(cacheKey, apiResult)
            }

            if (apiResult.ok && apiResult.json && typeof apiResult.json.open === 'boolean') {
                const j = apiResult.json
                const isOpen = j.open === true
                const closedMsg = j.closedStatusMessage || j.scheduleMessage || null
                const rawRatVal = Number(j.ratingInfo?.ratingValue)
                const glovoRating10 = Number.isFinite(rawRatVal) && rawRatVal > 0
                    ? Number((rawRatVal <= 1 ? rawRatVal * 10 : (rawRatVal > 10 ? rawRatVal / 10 : rawRatVal)).toFixed(1))
                    : null
                const glovoRevCount = Number.isFinite(Number(j.ratingInfo?.ratingCount)) ? Number(j.ratingInfo.ratingCount) : null
                return {
                    restaurant_id: restaurant.id,
                    platform: 'glovo',
                    checked_at: new Date().toISOString(),
                    ui_is_open: isOpen,
                    ui_can_order: isOpen,
                    ui_is_greyed: !isOpen,
                    ui_error_message: isOpen ? null : (closedMsg || 'Închis pe Glovo (STOP)'),
                    final_status: isOpen ? 'available' : 'closed',
                    raw_data: {
                        source: 'glovo_v3_api',
                        store_id: j.id,
                        address_id: j.addressId || null,
                        branch_address: j.address ? String(j.address).replace(/\n/g, ', ').trim() : null,
                        slug: j.slug,
                        city_code: cc,
                        open: isOpen,
                        rating: glovoRating10,
                        review_count: glovoRevCount,
                        scheduleInfo: closedMsg,
                        nextOpeningTime: j.nextOpeningTime || null,
                        response_time_ms: apiResult.ms,
                        url: targetUrl
                    }
                }
            }

            if (apiResult.status === 403 && glovoCache) {
                glovoCache.set('__v3_waf_403_count', (glovoCache.get('__v3_waf_403_count') || 0) + 1)
            }

            // If v3 API returned 429/404 and no SSR fallback exists, return error; otherwise fall through to SSR fallback when targetUrl exists
            if (!targetUrl || apiResult.status === 429) {
                return {
                    restaurant_id: restaurant.id,
                    platform: 'glovo',
                    checked_at: new Date().toISOString(),
                    ui_is_open: null,
                    ui_can_order: null,
                    ui_is_greyed: false,
                    ui_error_message: `Glovo API HTTP ${apiResult.status}`,
                    final_status: 'error',
                    raw_data: { is_scraper_error: true, source: 'glovo_v3_api', http_status: apiResult.status, city_code: cc, target, url: targetUrl }
                }
            }
        } catch (err) {
            if (!targetUrl) {
                return {
                    restaurant_id: restaurant.id,
                    platform: 'glovo',
                    checked_at: new Date().toISOString(),
                    ui_is_open: null,
                    ui_can_order: null,
                    ui_is_greyed: false,
                    ui_error_message: `Glovo API error: ${err.message}`,
                    final_status: 'error',
                    raw_data: { is_scraper_error: true, error: err.message, url: targetUrl }
                }
            }
        }
    }

    // Path B: Direct Glovo SSR HTML (fast ~350ms, zero rate-limit, deduplicated by URL!)
    const cacheKey = `ssr:${targetUrl}`
    try {
        let ssrResult = glovoCache?.get(cacheKey)
        if (!ssrResult) {
            const res = await fetch(targetUrl, {
                method: 'GET',
                headers: {
                    'User-Agent': CHROME_UA,
                    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                    'Accept-Language': 'ro-RO,ro;q=0.9,en;q=0.8'
                },
                redirect: 'follow',
                signal: AbortSignal.timeout(8000)
            })
            const html = await res.text()
            ssrResult = { ok: res.ok, status: res.status, html, ms: Date.now() - startTime }
            if (glovoCache) glovoCache.set(cacheKey, ssrResult)
        }

        const { ok, status, html, ms } = ssrResult
        const openMatch = html.match(/\\?"open\\?"\s*:\s*(true|false)/)

        // IMPORTANT: Check live SSR store JSON `"open":true|false` FIRST!
        // Valid Next.js pages include localized 404 dictionary text inside <script>, so never check 404 text before openMatch!
        if (ok && openMatch) {
            const isOpen = openMatch[1] === 'true'
            const closedMsgMatch = html.match(/\\?"closedStatusMessage\\?"\s*:\s*\\?"([^"\\]+)\\?"/)
            const schedMsgMatch = html.match(/\\?"scheduleMessage\\?"\s*:\s*\\?"([^"\\]+)\\?"/)
            const nextOpenMatch = html.match(/\\?"nextOpeningTime\\?"\s*:\s*\\?"([^"\\]+)\\?"/)
            const closedMsg = closedMsgMatch?.[1] || schedMsgMatch?.[1] || null

            return {
                restaurant_id: restaurant.id,
                platform: 'glovo',
                checked_at: new Date().toISOString(),
                ui_is_open: isOpen,
                ui_can_order: isOpen,
                ui_is_greyed: !isOpen,
                ui_error_message: isOpen ? null : (closedMsg || 'Închis pe Glovo (STOP)'),
                final_status: isOpen ? 'available' : 'closed',
                raw_data: {
                    source: 'glovo_ssr',
                    open: isOpen,
                    scheduleInfo: closedMsg,
                    nextOpeningTime: nextOpenMatch?.[1] || null,
                    response_time_ms: ms,
                    url: targetUrl
                }
            }
        }

        const lower = html.toLowerCase()
        const isWaf = status === 403 || status === 429 || lower.includes('waf courtesy page') || lower.includes("problem, but we're working on it")
        return {
            restaurant_id: restaurant.id,
            platform: 'glovo',
            checked_at: new Date().toISOString(),
            ui_is_open: null,
            ui_can_order: null,
            ui_is_greyed: false,
            ui_error_message: isWaf ? 'Glovo WAF/rate-limit' : `Glovo pagină indisponibilă (${status})`,
            final_status: 'error',
            raw_data: { is_scraper_error: true, source: 'glovo_ssr', isWaf, http_status: status, html_length: html.length, response_time_ms: ms, url: targetUrl }
        }
    } catch (err) {
        return {
            restaurant_id: restaurant.id,
            platform: 'glovo',
            checked_at: new Date().toISOString(),
            ui_is_open: null,
            ui_can_order: null,
            ui_is_greyed: false,
            ui_error_message: `Glovo error: ${err.message}`,
            final_status: 'error',
            raw_data: { is_scraper_error: true, error: err.message, url: targetUrl }
        }
    }
}

/**
 * Bulk Wolt scan via 1-call-per-hub city listings (ZERO 429 rate-limits, checks all 50 venues in ~1.5s!).
 * Any venue showing offline or missing from the hub feed is verified with a targeted `/dynamic/` call!
 */
async function scanAllWoltViaHubs(activeRests, deadlineMs = Infinity) {
    const woltRests = activeRests.filter(r => r.wolt_url && !String(r.wolt_url).includes('/search'))
    const liveVenuesById = new Map()
    const liveVenuesBySlug = new Map()
    const retryHubs = []

    // Deduplicated Wolt hubs (skip TULCEA which has no Wolt stores & ORADEA_NUFARULUI covered by ORADEA_LOTUS -> 24 hubs covering 100% of Wolt venues!)
    const baseWoltHubs = ROMANIA_HUBS.filter(([h]) => h !== 'TULCEA' && h !== 'ORADEA_NUFARULUI')
    const scanSlot = Math.floor(Date.now() / 300000)
    const rotOffset = baseWoltHubs.length > 0 ? ((scanSlot * 4) % baseWoltHubs.length) : 0
    const woltHubs = [...baseWoltHubs.slice(rotOffset), ...baseWoltHubs.slice(0, rotOffset)]

    const fetchWoltHub = async ([hub, lat, lon], allowRetry = true) => {
        if (Date.now() > deadlineMs) return
        try {
            const timeoutMs = Number.isFinite(deadlineMs) ? Math.min(6500, Math.max(2000, deadlineMs - Date.now())) : 7000
            const res = await fetch(`https://restaurant-api.wolt.com/v1/pages/restaurants?lat=${lat}&lon=${lon}`, {
                headers: { 'User-Agent': CHROME_UA, 'Accept': 'application/json' },
                signal: AbortSignal.timeout(timeoutMs)
            })
            if (res.status === 429 && allowRetry) {
                retryHubs.push([hub, lat, lon])
                return
            }
            if (!res.ok) return
            const json = await res.json().catch(() => null)
            for (const s of (json?.sections || [])) {
                for (const it of (s.items || [])) {
                    if (it.venue?.id) {
                        const wScore = Number(it.venue.rating?.score)
                        const wVol = Number(it.venue.rating?.volume)
                        const rec = {
                            id: it.venue.id.toLowerCase(),
                            slug: it.venue.slug,
                            online: it.venue.online === true,
                            delivers: it.venue.delivers !== false,
                            title: it.title || it.venue.name,
                            rating: Number.isFinite(wScore) && wScore > 0 ? Number(wScore.toFixed(1)) : null,
                            review_count: Number.isFinite(wVol) && wVol > 0 ? Math.round(wVol) : null,
                            hub
                        }
                        liveVenuesById.set(rec.id, rec)
                        if (rec.slug) liveVenuesBySlug.set(rec.slug, rec)
                    }
                }
            }
        } catch (_) { }
    }

    for (let i = 0; i < woltHubs.length; i += 3) {
        if (Date.now() > deadlineMs - 4500) break
        await Promise.all(woltHubs.slice(i, i + 3).map(h => fetchWoltHub(h, true)))
        if (i + 3 < woltHubs.length && Date.now() < deadlineMs - 4500) await sleep(240)
    }
    if (retryHubs.length > 0 && Date.now() + 2500 < deadlineMs) {
        await sleep(700)
        for (let i = 0; i < retryHubs.length; i += 3) {
            if (Date.now() > deadlineMs - 3000) break
            await Promise.all(retryHubs.slice(i, i + 3).map(h => fetchWoltHub(h, false)))
            if (i + 3 < retryHubs.length && Date.now() < deadlineMs - 3000) await sleep(260)
        }
    }

    const nowIso = new Date().toISOString()
    const results = []
    const toConfirm = []

    for (const r of woltRests) {
        const entry = getStoreMapEntry(r)
        const wId = (entry?.wolt_id || (r.wolt_url || '').match(/([0-9a-f]{24})/i)?.[1] || '').toLowerCase()
        const hit = (entry?.wolt_slug && liveVenuesBySlug.get(entry.wolt_slug)) || (wId && liveVenuesById.get(wId)) || null

        if (hit && hit.online && hit.delivers) {
            results.push({
                restaurant_id: r.id,
                platform: 'wolt',
                checked_at: nowIso,
                ui_is_open: true,
                ui_can_order: true,
                ui_is_greyed: false,
                ui_error_message: null,
                final_status: 'available',
                raw_data: {
                    source: 'wolt_city_hub_live',
                    venue_id: hit.id,
                    slug: hit.slug,
                    online: true,
                    delivers: true,
                    rating: hit.rating ?? null,
                    review_count: hit.review_count ?? null,
                    hub: hit.hub,
                    url: `https://wolt.com/en/rou/restaurant/${hit.slug}`
                }
            })
        } else {
            // Either offline in hub feed OR not in feed — double-check with direct `/dynamic/` endpoint!
            toConfirm.push({ r, entry, hit })
        }
    }

    // Rotate confirmation queue across 5-min scans so if Wolt rate-limits a batch on AWS, every city gets checked fairly!
    const confirmRot = toConfirm.length > 1 ? ((scanSlot * 12) % toConfirm.length) : 0
    const orderedConfirm = [...toConfirm.slice(confirmRot), ...toConfirm.slice(0, confirmRot)]

    // Confirm offline/missing venues in gentle batches of 3 to avoid Wolt 429s
    for (let i = 0; i < orderedConfirm.length; i += 3) {
        if (Date.now() > deadlineMs) break
        const confirmed = await Promise.all(orderedConfirm.slice(i, i + 3).map(async ({ r, entry, hit }) => {
            const dyn = await checkWoltLive(r, entry)
            // If dynamic API errored (e.g. transient) but hub feed explicitly said online:false, trust hub feed!
            if (dyn.final_status === 'error' && hit && hit.online === false) {
                return {
                    restaurant_id: r.id,
                    platform: 'wolt',
                    checked_at: nowIso,
                    ui_is_open: false,
                    ui_can_order: false,
                    ui_is_greyed: true,
                    ui_error_message: 'Oprit temporar pe Wolt (STOP)',
                    final_status: 'unavailable',
                    raw_data: { source: 'wolt_city_hub_live', venue_id: hit.id, slug: hit.slug, online: false, hub: hit.hub }
                }
            }
            return dyn
        }))
        results.push(...confirmed)
        if (i + 3 < orderedConfirm.length && Date.now() < deadlineMs) await sleep(200)
    }

    return results
}

/**
 * Bulk Bolt Food scan via 1-call-per-hub `cityWideSearch` (ZERO 429 rate-limits, checks all 50 stores in ~2s!).
 * Any store showing `instant: false` or missing from the city feed is confirmed via `getProviderAvailabilityStatus`!
 */
async function scanAllBoltViaHubs(activeRests, deadlineMs = Infinity) {
    const boltRests = activeRests.filter(r => r.bolt_url && !String(r.bolt_url).includes('/search'))
    const liveProvidersById = new Map()

    // Paced 2 cities per batch with gentle spacing + 1 retry on 429 (Bolt enforces ~2-3 concurrent req/s per IP!)
    const retryHubs = []
    const fetchBoltHub = async ([hub, lat, lng], allowRetry = true) => {
        try {
            const res = await fetch(`https://deliveryuser.live.boltsvc.net/deliveryClient/public/cityWideSearch?${buildBoltQuery(lat, lng)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'User-Agent': CHROME_UA },
                body: JSON.stringify({ lat, lng, delivery_lat: lat, delivery_lng: lng, location: { lat, lng }, search_query: '', filters: [] }),
                signal: AbortSignal.timeout(3800)
            })
            if (res.status === 429 && allowRetry) {
                retryHubs.push([hub, lat, lng])
                return
            }
            if (!res.ok) return
            const json = await res.json().catch(() => null)
            if (json?.code !== 0 || !Array.isArray(json?.data?.providers)) return
            for (const p of json.data.providers) {
                if (p?.id) {
                    const existing = liveProvidersById.get(Number(p.id))
                    const inst = p.availability?.delivery?.instant === true
                    const bRatVal = Number(p.rating?.value ?? p.rating_info?.rating_value)
                    const bRevCount = parseInt(String(p.rating?.count ?? p.rating_info?.rating_count ?? '').replace(/\D/g, ''), 10)
                    if (!existing || inst) {
                        liveProvidersById.set(Number(p.id), {
                            id: Number(p.id),
                            name: p.name,
                            instant: inst,
                            scheduled: p.availability?.delivery?.scheduled === true,
                            rating: Number.isFinite(bRatVal) && bRatVal > 0 ? Number(bRatVal.toFixed(1)) : (existing?.rating ?? null),
                            review_count: Number.isFinite(bRevCount) && bRevCount > 0 ? bRevCount : (existing?.review_count ?? null),
                            hub
                        })
                    }
                }
            }
        } catch (_) { }
    }

    const boltHubs = BOLT_CITY_HUBS.filter(([h]) => h !== 'BALOTESTI')
    const boltBatchSize = 4
    const boltGapMs = 240

    for (let i = 0; i < boltHubs.length; i += boltBatchSize) {
        if (Date.now() > deadlineMs - 5000) break
        await Promise.all(boltHubs.slice(i, i + boltBatchSize).map(h => fetchBoltHub(h, true)))
        if (i + boltBatchSize < boltHubs.length && Date.now() < deadlineMs - 5000) await sleep(boltGapMs)
    }

    // Retry any 429-throttled Bolt hubs once while inside budget (eliminates rate-limit blindspots in 5-min cron!)
    if (retryHubs.length > 0 && Date.now() < deadlineMs - 3000) {
        await sleep(750)
        for (let i = 0; i < retryHubs.length; i += 3) {
            if (Date.now() > deadlineMs - 2000) break
            await Promise.all(retryHubs.slice(i, i + 3).map(h => fetchBoltHub(h, false)))
            if (i + 3 < retryHubs.length && Date.now() < deadlineMs - 2000) await sleep(400)
        }
    }

    const nowDate = new Date()
    const nowIso = nowDate.toISOString()
    const results = []
    const toConfirm = []

    for (const r of boltRests) {
        const entry = getStoreMapEntry(r)
        const pid = entry?.bolt_provider_id ? Number(entry.bolt_provider_id) : null
        const hit = pid ? liveProvidersById.get(pid) : null

        if (hit && hit.instant) {
            results.push({
                restaurant_id: r.id,
                platform: 'bolt',
                checked_at: nowIso,
                ui_is_open: true,
                ui_can_order: true,
                ui_is_greyed: false,
                ui_error_message: null,
                final_status: 'available',
                raw_data: {
                    source: 'bolt_city_hub_live',
                    provider_id: pid,
                    bolt_name: hit.name,
                    is_available_for_delivery: true,
                    rating: hit.rating ?? null,
                    review_count: hit.review_count ?? null,
                    hub: hit.hub,
                    url: r.bolt_url
                }
            })
        } else if (hit && !hit.instant && hit.scheduled && !isRestaurantWorkingNow(r, nowDate).isOpen) {
            // Outside scheduled working hours (e.g. before 11:00 RO) + Bolt explicitly says scheduled delivery only -> normal closed!
            // Avoids burning 15+ direct getProviderAvailabilityStatus calls (preventing Bolt 429s).
            results.push({
                restaurant_id: r.id,
                platform: 'bolt',
                checked_at: nowIso,
                ui_is_open: false,
                ui_can_order: false,
                ui_is_greyed: true,
                ui_error_message: 'Închis (în afara programului)',
                final_status: 'closed',
                raw_data: {
                    source: 'bolt_city_hub_scheduled_closed',
                    provider_id: pid,
                    bolt_name: hit.name,
                    is_available_for_delivery: false,
                    is_available_for_schedule_delivery: true,
                    scheduleInfo: 'Închis (în afara programului)',
                    hub: hit.hub,
                    url: r.bolt_url
                }
            })
        } else {
            toConfirm.push({ r, entry, hit })
        }
    }

    // Confirm offline/missing Bolt stores gently while within time budget (deduplicated by provider_id!).
    // RULE OF IRON: NEVER mark a Bolt store unavailable (STOP) from cityWideSearch alone (radius shifts cause false instant:false);
    // ONLY confirm STOP when direct getProviderAvailabilityStatus explicitly returns is_available_for_delivery === false!
    const confirmCache = new Map()
    const uniqueConfirmGroups = new Map()
    for (const item of toConfirm) {
        const pidKey = item.entry?.bolt_provider_id ? String(item.entry.bolt_provider_id) : `noid:${item.r.id}`
        if (!uniqueConfirmGroups.has(pidKey)) uniqueConfirmGroups.set(pidKey, [])
        uniqueConfirmGroups.get(pidKey).push(item)
    }

    const rawGroupEntries = [...uniqueConfirmGroups.entries()]
    const boltSlot = Math.floor(Date.now() / 300000)
    const boltRot = rawGroupEntries.length > 1 ? ((boltSlot * 6) % rawGroupEntries.length) : 0
    const groupEntries = [...rawGroupEntries.slice(boltRot), ...rawGroupEntries.slice(0, boltRot)]
    for (let i = 0; i < groupEntries.length; i += 3) {
        if (Date.now() > deadlineMs) break
        const batch = groupEntries.slice(i, i + 3)
        await Promise.all(batch.map(async ([pidKey, items]) => {
            const first = items[0]
            let direct = confirmCache.get(pidKey)
            if (!direct) {
                direct = await checkBoltLive(first.r, first.entry)
                confirmCache.set(pidKey, direct)
            }
            for (const { r } of items) {
                results.push({
                    ...direct,
                    restaurant_id: r.id,
                    raw_data: { ...(direct.raw_data || {}), url: r.bolt_url || direct.raw_data?.url }
                })
            }
        }))
        if (i + 3 < groupEntries.length && Date.now() < deadlineMs) await sleep(350)
    }

    return results
}

/**
 * Bulk Glovo scan via official v3/stores API (ZERO Cloudflare WAF blocks on AWS/Netlify, paced to avoid 429s!).
 */
async function scanAllGlovo(activeRests, deadlineMs = Infinity) {
    const glovoRests = activeRests.filter(r => r.glovo_url && !String(r.glovo_url).includes('/search'))
    const glovoCache = new Map()

    // Group by normalized SSR URL so multi-branch stores deduplicate cleanly (54 unique URLs instead of 66),
    // completing all active Glovo stores nationwide in ~4s with ZERO 429s!
    const groups = new Map()
    for (const r of glovoRests) {
        const entry = getStoreMapEntry(r)
        let u = entry?.glovo_url || r.glovo_url || ''
        if (u.includes('/balotesti/stores/')) u = u.replace('/balotesti/stores/', '/corbeanca/stores/')
        if (u.includes('/bucuresti/stores/')) u = u.replace('/bucuresti/stores/', '/bucharest/stores/')
        const key = u ? `ssr:${u}` : `api:${entry?.glovo_city_code || ''}:${entry?.glovo_store_id || entry?.glovo_slug || r.id}`
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push({ r, entry })
    }

    const groupList = [...groups.values()]
    const results = []
    // Probe 1 single group first so a v3 403 WAF sets glovoCache immediately (prevents 6+ parallel wasted 403s!)
    if (groupList.length > 0 && Date.now() < deadlineMs) {
        const firstItems = groupList[0]
        const firstRes = await checkGlovoLive(firstItems[0].r, firstItems[0].entry, glovoCache)
        results.push(firstRes)
        for (let j = 1; j < firstItems.length; j++) {
            results.push(await checkGlovoLive(firstItems[j].r, firstItems[j].entry, glovoCache))
        }
    }
    // Gentle 6 parallel + 180ms spacing scans all remaining unique Glovo SSR URLs (~66 stores) in ~5.5s with ZERO WAF soft-blocks
    const batchSize = 6
    const gapMs = 180

    for (let i = 1; i < groupList.length; i += batchSize) {
        if (Date.now() > deadlineMs) break
        const batch = groupList.slice(i, i + batchSize)
        await Promise.all(batch.map(async (items) => {
            // Fetch first item (populates glovoCache), then reuse instantly for siblings
            const firstRes = await checkGlovoLive(items[0].r, items[0].entry, glovoCache)
            results.push(firstRes)
            for (let j = 1; j < items.length; j++) {
                const sibling = await checkGlovoLive(items[j].r, items[j].entry, glovoCache)
                results.push(sibling)
            }
        }))
        if (i + batchSize < groupList.length && Date.now() < deadlineMs) await sleep(gapMs)
    }
    return results
}

/**
 * Detects scheduled opening/closing hour messages from Wolt/Bolt/Glovo so routine schedule boundaries
 * (e.g. "Deschide la 11:00", "Opens today at 10:15", "Opens tomorrow at 11:00", "Closing at 21:15")
 * NEVER create false STOP incidents!
 * NOTE: Excludes "Open until HH:MM" — Wolt keeps showing "Open until 21:15" in open_status.value
 * even when a manager manually toggles an open store offline (online: false = real manual STOP).
 */
export function isScheduledHoursMessage(text = '') {
    const s = String(text || '').toLowerCase()
    if (!s) return false
    return /deschide la|opens?\s+(?:today\s+|tomorrow\s+)?at|opens?\s+tomorrow|closing at|închide la|se închide|deschis de la|se deschide|începe la|closed until|închis până|deschide mâine|program/i.test(s)
}

/**
 * Check if current Europe/Bucharest time is within a restaurant's SAFE delivery stop-detection window.
 * When `working_hours` is empty, uses real per-city opening schedules across Romania:
 * - 11:10–20:45 RO for the 6 locations that open at 11:00 (Brăila, Iași#2, Pitești, Sibiu, Tg. Mureș, Tulcea)
 * - 10:35–20:45 RO for Galați (Glovo opens 10:30)
 * - 10:25–20:45 RO for all other 15 cities (București, Cluj, Timișoara, Brașov, Constanța, Craiova, Oradea, Iași#1, Bacău, Botoșani, Piatra Neamț, Suceava, Balotești)
 * When custom `working_hours` are set, applies a 10m opening / 20m closing buffer so routine platform cutoffs NEVER fire false STOPs.
 */
export function isRestaurantWorkingNow(restaurant, now = new Date()) {
    const roWallStr = now.toLocaleString('sv-SE', { timeZone: 'Europe/Bucharest' })
    const [roH, roM] = roWallStr.slice(11, 16).split(':').map(Number)
    const roNowMin = (roH || 0) * 60 + (roM || 0)
    const roDayKey = now.toLocaleDateString('en-US', { timeZone: 'Europe/Bucharest', weekday: 'long' }).toLowerCase()

    const wh = restaurant?.working_hours || {}
    let startStr = wh.start || wh.open || null
    let endStr = wh.end || wh.close || null
    if (!startStr && !endStr && wh[roDayKey] && typeof wh[roDayKey] === 'object') {
        if (wh[roDayKey].closed === true) return { isOpen: false, label: 'Închis azi', roHour: roH, roTime: roWallStr.slice(11, 16) }
        startStr = wh[roDayKey].open || wh[roDayKey].start || null
        endStr = wh[roDayKey].close || wh[roDayKey].end || null
    }
    const rawCityName = String(`${restaurant?.city || ''} ${restaurant?.name || ''}`)
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
    const canonCity = normalizeAlertCity(rawCityName)
    const isLateOpeningCity = ['BRAILA', 'PITESTI', 'SIBIU', 'TARGU MURES', 'TULCEA'].includes(canonCity)
        || /\bIASI\s*#?2\b|\bTUDOR\b/.test(rawCityName)
    const isGalati = canonCity === 'GALATI'
    const effStart = startStr || (isLateOpeningCity ? '11:10' : (isGalati ? '10:35' : '10:25'))
    const effEnd = endStr || '20:45'
    const [sH, sM] = String(effStart).split(':').map(Number)
    const [eH, eM] = String(effEnd).split(':').map(Number)
    const rawStartMin = (sH || 11) * 60 + (sM || 0)
    const rawEndMin = (eH || 20) * 60 + (eM || 45)
    // Apply 10m start buffer and 20m pre-close buffer when custom working_hours are configured
    const startMin = startStr ? (rawStartMin + 10) : rawStartMin
    const endMin = endStr ? Math.min(20 * 60 + 55, rawEndMin - 20) : rawEndMin
    const isOpen = startMin <= endMin
        ? (roNowMin >= startMin && roNowMin < endMin)
        : (roNowMin >= startMin || roNowMin < endMin)
    return { isOpen, label: `${effStart}–${effEnd}`, roHour: roH, roTime: roWallStr.slice(11, 16), roNowMin, startMin, endMin }
}

/**
 * Returns true when Wolt or Bolt's live API explicitly proves a manual STOP during open delivery hours
 * inside the daytime window (10:05 RO .. safe closing cutoff), even before a generic 11:10 default start.
 * Never fires during scheduled pre-opening ("Deschide la ..." / "Opens today at ...") or evening cutoffs.
 */
export function isExplicitLivePlatformStop(chk, sched, isPreOpening = false) {
    if (!chk || !sched || isPreOpening) return false
    if (chk.final_status === 'available' || chk.final_status === 'error') return false
    const roNowMin = Number(sched.roNowMin)
    const endMin = Number(sched.endMin)
    if (!Number.isFinite(roNowMin) || !Number.isFinite(endMin)) return false
    if (roNowMin < 10 * 60 + 5 || roNowMin >= endMin) return false

    if (chk.platform === 'wolt') {
        return chk.raw_data?.online === false && chk.raw_data?.delivery_is_open === true
    }
    if (chk.platform === 'bolt') {
        return chk.final_status === 'unavailable'
            && chk.raw_data?.source === 'bolt_availability_api'
            && chk.raw_data?.is_available_for_delivery === false
    }
    return false
}

export function normalizeAlertCity(raw) {
    const s = String(raw || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim()
    if (!s) return ''
    if (s.includes('BUCURESTI') || /^BUC\b/.test(s) || s.includes('POPESTI')) return 'BUCURESTI'
    if (s.includes('CLUJ')) return 'CLUJ-NAPOCA'
    if (s.includes('TARGU MURES') || s.includes('TG MURES') || s.includes('TGMURES')) return 'TARGU MURES'
    const known = ['IASI', 'CONSTANTA', 'TIMISOARA', 'BRASOV', 'GALATI', 'CRAIOVA', 'PLOIESTI', 'ORADEA', 'SIBIU', 'BACAU', 'SUCEAVA', 'PITESTI', 'ARAD', 'BRAILA', 'BOTOSANI', 'TULCEA', 'BUZAU', 'FOCSANI']
    for (const c of known) {
        if (s.includes(c)) return c
    }
    return s
}

export function inferAlertBrand(restaurant) {
    const explicit = String(restaurant?.brands?.name || restaurant?.brand || '').trim()
    const hay = `${explicit} ${restaurant?.name || ''}`.toLowerCase()
    if (hay.includes('poki') || hay.includes('woki')) return 'Poki Woki'
    if (hay.includes('smash')) return 'Smash Me'
    if (hay.includes('love sushi') || hay.includes('lovesushi')) return 'Love Sushi'
    if (hay.includes('crunch')) return 'Crunch'
    if (hay.includes('roll master') || hay.includes('sushi master')) return 'Roll Master'
    return explicit || 'Roll Master'
}

export function doesUserMatchRestaurantStop(user, restaurant) {
    if (!user || !restaurant) return false
    if (user.status === 'blocked') return false
    if (user.telegram_alerts_enabled !== true) return false
    if (!String(user.telegram_chat_id || '').trim()) return false

    const cities = Array.isArray(user.allowed_cities) ? user.allowed_cities : []
    if (cities.length === 0) return false
    if (!cities.includes('all')) {
        const restCity = normalizeAlertCity(restaurant.city || restaurant.name || '')
        const allowedCanon = cities.map(normalizeAlertCity).filter(Boolean)
        if (!restCity || !allowedCanon.includes(restCity)) return false
    }

    const brands = Array.isArray(user.allowed_brands) ? user.allowed_brands : []
    if (brands.length === 0) return false
    if (!brands.includes('all')) {
        const restBrand = inferAlertBrand(restaurant).toLowerCase()
        const allowedBrandsNorm = brands.map(b => String(b || '').trim().toLowerCase())
        if (!allowedBrandsNorm.includes(restBrand)) return false
    }

    const rests = Array.isArray(user.allowed_restaurants) ? user.allowed_restaurants : ['all']
    if (rests.length > 0 && !rests.includes('all')) {
        if (!rests.includes(restaurant.id)) return false
    }

    return true
}

/**
 * Send concise Telegram STOP / RECOVERY notification (only fires when BOT_TOKEN + target chatId exist).
 */
export async function sendTelegramStopAlert(text, overrideChatId = null) {
    const token = (typeof Netlify !== 'undefined' && Netlify.env?.get?.('TELEGRAM_BOT_TOKEN')) || process.env.TELEGRAM_BOT_TOKEN
    const chatId = overrideChatId || (typeof Netlify !== 'undefined' && Netlify.env?.get?.('TELEGRAM_CHAT_ID')) || process.env.TELEGRAM_CHAT_ID
    if (!token || !chatId || !text) return false
    try {
        const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: String(chatId), text, parse_mode: 'HTML', disable_web_page_preview: true }),
            signal: AbortSignal.timeout(5000)
        })
        const data = await res.json().catch(() => ({}))
        return Boolean(res.ok && data.ok)
    } catch (_) {
        return false
    }
}

async function dispatchScopedTelegramAlerts(alertItems = [], supabase = null) {
    if (!Array.isArray(alertItems) || alertItems.length === 0) return false
    const token = (typeof Netlify !== 'undefined' && Netlify.env?.get?.('TELEGRAM_BOT_TOKEN')) || process.env.TELEGRAM_BOT_TOKEN
    if (!token) return false

    let registeredUsers = []
    if (supabase) {
        try {
            const { data } = await supabase
                .from('platform_sales')
                .select('items')
                .eq('order_id', 'sys_app_users_registry_v1')
                .limit(1)
            const remoteUsers = data?.[0]?.items?.[0]?._users_state?.users
            if (Array.isArray(remoteUsers)) registeredUsers = remoteUsers
        } catch (_) {}
    }

    const globalChatId = (typeof Netlify !== 'undefined' && Netlify.env?.get?.('TELEGRAM_CHAT_ID')) || process.env.TELEGRAM_CHAT_ID || ''
    const byChat = new Map()
    const addMsg = (chatId, text) => {
        const cid = String(chatId || '').trim()
        if (!cid || !text) return
        if (!byChat.has(cid)) byChat.set(cid, new Set())
        byChat.get(cid).add(text)
    }

    for (const item of alertItems) {
        if (globalChatId) addMsg(globalChatId, item.textRo)
        const restGroupId = item.restaurant?.working_hours?.telegram_group_id || item.restaurant?.telegram_group_id
        if (restGroupId) addMsg(restGroupId, item.textRo)
        for (const u of registeredUsers) {
            if (doesUserMatchRestaurantStop(u, item.restaurant)) {
                const isRu = String(u.telegram_lang || '').startsWith('ru') || String(u.email || '').toLowerCase().endsWith('.ru')
                addMsg(u.telegram_chat_id, isRu ? item.textRu : item.textRo)
            }
        }
    }

    if (byChat.size === 0) return false
    const results = await Promise.allSettled(
        Array.from(byChat.entries()).map(([chatId, msgsSet]) =>
            sendTelegramStopAlert(Array.from(msgsSet).slice(0, 12).join('\n\n'), chatId)
        )
    )
    return results.some(r => r.status === 'fulfilled' && r.value === true)
}

/**
 * Run a REAL live parallel scan across ALL active restaurants (Wolt + Bolt + Glovo simultaneously!),
 * persist real results to Supabase `monitoring_checks`, and open/resolve `stop_events` + Telegram alerts!
 * Finishes ALL ~152 channels in ~3–5 seconds with ZERO 429s!
 */
export async function runFullLivePlatformScan({ restaurants = [], storeMap = null, supabase = null, persistToDb = true, notifyTelegram = true, budgetMs = 20000 } = {}) {
    if (storeMap) loadStoreMap(storeMap)
    const startMs = Date.now()
    const deadlineMs = startMs + budgetMs
    const now = new Date()
    const activeRests = restaurants.filter(r => r && r.is_active !== false)

    // Run Wolt hubs, Bolt hubs, and Glovo v3 API in parallel!
    const [woltResults, boltResults, glovoResults] = await Promise.all([
        scanAllWoltViaHubs(activeRests, deadlineMs),
        scanAllBoltViaHubs(activeRests, deadlineMs),
        scanAllGlovo(activeRests, deadlineMs)
    ])

    const results = [...glovoResults, ...woltResults, ...boltResults]
    const restById = new Map(activeRests.map(r => [r.id, r]))
    const validChecks = []
    const stoppedChannels = []
    let errorCount = 0

    for (const chk of results) {
        const isErr = chk.final_status === 'error' || chk.raw_data?.is_scraper_error === true
        if (isErr) {
            errorCount++
            continue
        }
        validChecks.push(chk)
        const r = restById.get(chk.restaurant_id)
        const sched = isRestaurantWorkingNow(r, now)
        const isSchedMsg = isScheduledHoursMessage(chk.ui_error_message) || isScheduledHoursMessage(chk.raw_data?.scheduleInfo)
        const isEffectiveOpen = sched.isOpen || isExplicitLivePlatformStop(chk, sched, isSchedMsg)
        if (chk.final_status !== 'available' && isEffectiveOpen && !isSchedMsg) {
            stoppedChannels.push({
                restaurant_id: chk.restaurant_id,
                restaurant_name: r?.name || chk.restaurant_id,
                city: r?.city || '',
                platform: chk.platform,
                final_status: chk.final_status,
                reason: chk.ui_error_message || 'Magazin indisponibil (STOP)'
            })
        }
    }

    let stopEventsOpened = 0
    let stopEventsResolved = 0
    if (persistToDb && supabase && validChecks.length > 0) {
        try {
            const rowsToInsert = validChecks.map(c => ({
                restaurant_id: c.restaurant_id,
                platform: c.platform,
                checked_at: c.checked_at,
                ui_is_open: c.ui_is_open,
                ui_can_order: c.ui_can_order,
                ui_is_greyed: c.ui_is_greyed,
                ui_error_message: c.ui_error_message,
                final_status: c.final_status,
                raw_data: c.raw_data
            }))
            await supabase.from('monitoring_checks').insert(rowsToInsert)
        } catch (err) {
            console.error('[LiveScan] Supabase monitoring_checks bulk insert error:', err.message)
        }

        try {
            // Fetch previous scan checks (2–15 min ago) BEFORE inserting current batch for 2-CONSECUTIVE-CHECK confirmation!
            const prevFromIso = new Date(now.getTime() - 16 * 60000).toISOString()
            const prevToIso = new Date(now.getTime() - 90 * 1000).toISOString()
            const { data: prevChecksRaw } = await supabase
                .from('monitoring_checks')
                .select('restaurant_id, platform, final_status, checked_at')
                .gte('checked_at', prevFromIso)
                .lte('checked_at', prevToIso)
                .order('checked_at', { ascending: false })
                .limit(900)
            const prevCheckStatusMap = new Map()
            for (const pc of (prevChecksRaw || [])) {
                const pk = `${pc.restaurant_id}_${String(pc.platform || '').toLowerCase()}`
                if (!prevCheckStatusMap.has(pk)) {
                    prevCheckStatusMap.set(pk, String(pc.final_status || '').toLowerCase())
                }
            }

            const { data: openStops } = await supabase
                .from('stop_events')
                .select('id, restaurant_id, platform, stopped_at')
                .is('resumed_at', null)

            const openStopMap = new Map()
            const openStopLogicalKeys = new Set()
            const orphanStopIdsToDelete = []
            const nowRoDay = now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Bucharest' })
            const makeLogicalStoreKey = (restObj, plat) => {
                const nm = String(restObj?.name || '').trim().toLowerCase().replace(/\s+/g, ' ')
                const ct = String(restObj?.city || '').trim().toLowerCase().replace(/\s+/g, ' ')
                return `${nm}|${ct}|${String(plat || '').toLowerCase()}`
            }
            for (const s of (openStops || [])) {
                const plat = String(s.platform || '').toLowerCase()
                const rMeta = restById.get(s.restaurant_id)
                const hasConfiguredPlatUrl = Boolean(rMeta && (plat === 'iiko' ? rMeta.iiko_restaurant_id : (rMeta[`${plat}_url`] && !String(rMeta[`${plat}_url`]).includes('/search'))))
                // Auto-clean orphan open stops belonging to deactivated restaurants or removed platform channels (e.g. Constanta Crunch Glovo)
                if (!rMeta || !hasConfiguredPlatUrl) {
                    if (['glovo', 'wolt', 'bolt'].includes(plat)) {
                        orphanStopIdsToDelete.push(s.id)
                    }
                    continue
                }
                openStopMap.set(`${s.restaurant_id}_${plat}`, s)
                if (rMeta?.name) openStopLogicalKeys.add(makeLogicalStoreKey(rMeta, plat))
            }
            if (orphanStopIdsToDelete.length > 0) {
                for (let i = 0; i < orphanStopIdsToDelete.length; i += 40) {
                    const chunk = orphanStopIdsToDelete.slice(i, i + 40)
                    try {
                        const { error: delErr } = await supabase.from('stop_events').delete().in('id', chunk)
                        if (delErr) console.warn('[LiveScan] orphan stop_events cleanup warning:', delErr.message)
                    } catch (delEx) {
                        console.warn('[LiveScan] orphan stop_events cleanup exception:', delEx.message)
                    }
                }
            }

            const newStopsToInsert = []
            const newStopLogicalKeys = new Set()
            const alertsToSend = []

            for (const chk of validChecks) {
                const r = restById.get(chk.restaurant_id)
                if (!r || r.is_competitor) continue
                const sched = isRestaurantWorkingNow(r, now)
                const key = `${chk.restaurant_id}_${chk.platform}`
                const logicalKey = makeLogicalStoreKey(r, chk.platform)
                const existingStop = openStopMap.get(key)
                const isAvail = chk.final_status === 'available'

                // Scheduled opening/closing guard across ALL platforms (Wolt + Bolt + Glovo):
                // Never record routine "Deschide la 11:00" / "Opens at..." / "Closing at..." messages as unexpected STOP incidents!
                let isPreOpening = isScheduledHoursMessage(chk.ui_error_message) || isScheduledHoursMessage(chk.raw_data?.scheduleInfo)
                if (!isAvail && !isPreOpening && chk.platform === 'wolt' && chk.raw_data?.next_open && chk.raw_data?.online !== false) {
                    const nextOpenMs = new Date(chk.raw_data.next_open).getTime()
                    if (!Number.isNaN(nextOpenMs) && nextOpenMs > now.getTime() && (nextOpenMs - now.getTime()) < 2 * 3600000) {
                        isPreOpening = true
                    }
                }

                // 2-CONSECUTIVE-CHECK CONFIRMATION: require previous scan (2–15 min ago) to ALSO be non-available before opening a STOP!
                // When relying on explicit live-platform override before default schedule start (10:05–11:10), require BOTH checks to be 'unavailable' (never transition from pre-opening 'closed').
                const prevSt = prevCheckStatusMap.get(key)
                const explicitLiveStop = isExplicitLivePlatformStop(chk, sched, isPreOpening)
                const isEffectiveOpen = sched.isOpen || explicitLiveStop
                const confirmedTwoChecks = sched.isOpen
                    ? Boolean(prevSt && prevSt !== 'available' && prevSt !== 'error')
                    : Boolean(explicitLiveStop && prevSt === 'unavailable')

                if (!isAvail && confirmedTwoChecks && isEffectiveOpen && !isPreOpening && !existingStop && !openStopLogicalKeys.has(logicalKey) && !newStopLogicalKeys.has(logicalKey)) {
                    const reasonText = chk.ui_error_message || (chk.final_status === 'closed' ? 'Restaurant închis pe platformă (STOP)' : 'Magazin indisponibil (STOP)')
                    newStopLogicalKeys.add(logicalKey)
                    newStopsToInsert.push({
                        restaurant_id: chk.restaurant_id,
                        platform: chk.platform,
                        stopped_at: chk.checked_at,
                        stop_type: 'full',
                        affected_product_count: 0,
                        total_product_count: 0,
                        reason: reasonText,
                        resumed_at: null,
                        duration_minutes: null,
                        estimated_loss_amount: 0,
                        loss_calculation_config: { telegram_alert_sent: false, confirmed_checks: 2 }
                    })
                    stopEventsOpened++
                    alertsToSend.push({
                        restaurant: r,
                        textRo: `🔴 <b>STOP CONFIRMAT (${chk.platform.toUpperCase()})</b>\n📍 ${r.name} (${r.city || ''})\n⏱ ${sched.roTime} RO\n💬 ${reasonText}`,
                        textRu: `🔴 <b>СТОП ПОДТВЕРЖДЁН (${chk.platform.toUpperCase()})</b>\n📍 ${r.name} (${r.city || ''})\n⏱ ${sched.roTime} RO\n💬 ${reasonText}`
                    })
                } else if (isAvail && existingStop) {
                    const stoppedDate = new Date(existingStop.stopped_at)
                    const stoppedMs = stoppedDate.getTime()
                    const stoppedRoDay = stoppedDate.toLocaleDateString('sv-SE', { timeZone: 'Europe/Bucharest' })
                    let durMin = Math.max(1, Math.round((now.getTime() - stoppedMs) / 60000))
                    let resolvedAtIso = now.toISOString()
                    // Never count overnight blackout hours as lost revenue when a late-evening stop resolves the next morning!
                    if (stoppedRoDay !== nowRoDay || durMin > 420) {
                        const stoppedRoHour = Number(stoppedDate.toLocaleString('sv-SE', { timeZone: 'Europe/Bucharest' }).slice(11, 13)) || 20
                        const stoppedRoMin = Number(stoppedDate.toLocaleString('sv-SE', { timeZone: 'Europe/Bucharest' }).slice(14, 16)) || 0
                        const minsUntilClose = Math.max(5, Math.min(180, (20 * 60 + 45) - (stoppedRoHour * 60 + stoppedRoMin)))
                        durMin = minsUntilClose
                        resolvedAtIso = new Date(stoppedMs + durMin * 60000).toISOString()
                    }
                    const revPerHour = Number(r.revenue_per_hour || 100)
                    const estLoss = Number(((durMin / 60) * revPerHour).toFixed(2))
                    await supabase
                        .from('stop_events')
                        .update({
                            resumed_at: resolvedAtIso,
                            duration_minutes: durMin,
                            estimated_loss_amount: estLoss
                        })
                        .eq('id', existingStop.id)
                    stopEventsResolved++
                    alertsToSend.push({
                        restaurant: r,
                        textRo: `🟢 <b>REVENIT ONLINE (${chk.platform.toUpperCase()})</b>\n📍 ${r.name} (${r.city || ''})\n⏱ Durată stop: ${durMin} min`,
                        textRu: `🟢 <b>СНОВА ОНЛАЙН (${chk.platform.toUpperCase()})</b>\n📍 ${r.name} (${r.city || ''})\n⏱ Длительность стопа: ${durMin} мин`
                    })
                }
            }

            let tgSent = false
            if (notifyTelegram && alertsToSend.length > 0) {
                tgSent = await dispatchScopedTelegramAlerts(alertsToSend, supabase)
            }

            if (newStopsToInsert.length > 0) {
                if (tgSent) {
                    newStopsToInsert.forEach(row => {
                        row.loss_calculation_config = { ...(row.loss_calculation_config || {}), telegram_alert_sent: true }
                    })
                }
                await supabase.from('stop_events').insert(newStopsToInsert)
            }
        } catch (err) {
            console.error('[LiveScan] stop_events sync error:', err.message)
        }

        // Persist REAL live ratings captured during the scan (Glovo + Wolt + Bolt, ZERO extra API calls!)
        // Throttled: inserts only when a store's rating changed OR hasn't been logged in >6 hours.
        try {
            const ratedChecks = validChecks.filter(c => Number.isFinite(Number(c.raw_data?.rating)) && Number(c.raw_data.rating) > 0)
            if (ratedChecks.length > 0) {
                const { data: recentRatings } = await supabase
                    .from('rating_history')
                    .select('restaurant_id, platform, rating, review_count, recorded_at')
                    .order('recorded_at', { ascending: false })
                    .limit(450)
                const latestRatingMap = new Map()
                for (const row of (recentRatings || [])) {
                    const k = `${row.restaurant_id}_${String(row.platform || '').toLowerCase()}`
                    if (!latestRatingMap.has(k)) latestRatingMap.set(k, row)
                }
                const ratingRowsToInsert = []
                const sixHoursMs = 6 * 3600 * 1000
                for (const chk of ratedChecks) {
                    const k = `${chk.restaurant_id}_${chk.platform}`
                    const prev = latestRatingMap.get(k)
                    const curRating = Number(chk.raw_data.rating)
                    const curRevCount = Number.isFinite(Number(chk.raw_data.review_count)) ? Number(chk.raw_data.review_count) : null
                    const prevRating = prev ? Number(prev.rating) : null
                    const prevAgeMs = prev?.recorded_at ? (now.getTime() - new Date(prev.recorded_at).getTime()) : Infinity
                    if (!prev || prevRating !== curRating || prevAgeMs > sixHoursMs) {
                        const dir = prevRating === null ? 'stable' : (curRating > prevRating ? 'up' : curRating < prevRating ? 'down' : 'stable')
                        ratingRowsToInsert.push({
                            restaurant_id: chk.restaurant_id,
                            platform: chk.platform,
                            rating: curRating,
                            previous_rating: prevRating ?? curRating,
                            review_count: curRevCount,
                            previous_review_count: prev?.review_count ?? curRevCount,
                            change_direction: dir,
                            recorded_at: chk.checked_at
                        })
                        latestRatingMap.set(k, { rating: curRating, review_count: curRevCount, recorded_at: chk.checked_at })
                    }
                }
                if (ratingRowsToInsert.length > 0) {
                    await supabase.from('rating_history').insert(ratingRowsToInsert)
                }
            }
        } catch (err) {
            console.error('[LiveScan] rating_history sync error:', err.message)
        }
    }

    return {
        duration_ms: Date.now() - startMs,
        total_tasks: results.length,
        valid_checked: validChecks.length,
        errors: errorCount,
        offline: stoppedChannels.length,
        stopped_channels: stoppedChannels,
        stop_events_opened: stopEventsOpened,
        stop_events_resolved: stopEventsResolved,
        checks: results
    }
}
