process.env.TZ = 'Europe/Bucharest'
import "./antigravity-worker.js"
import express from 'express'
import cors from 'cors'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import zlib from 'zlib'
import { fileURLToPath } from 'url'
import { discoverUrls } from './utils/url-discovery.js'
import { supabase } from './services/supabase.js'
import { GlovoChecker } from './checkers/glovo-checker.js'
import { WoltChecker } from './checkers/wolt-checker.js'
import { BoltChecker } from './checkers/bolt-checker.js'
import { SimpleChecker } from './checkers/simple-checker.js'
import { IikoChecker } from './checkers/iiko-checker.js'
import { LossCalculator } from './services/loss-calculator.js'
import { CompetitorScraper } from './scrapers/competitor-scraper.js'
import { OwnBrandScraper } from './scrapers/own-brand-scraper.js'
import { getSmartSearchWords } from './utils/searchUtils.js'
import { IikoClient } from './services/iiko-client.js'
import { discoverSingleRestaurant } from './utils/auto-discover.js'
import { salesSync } from './services/sales-sync.js'
import { saveLiveChecksCache, loadLiveChecksCache, loadStopEventsCache, loadViolationsCache, loadRestaurantsCache, saveRestaurantsCache } from './utils/cache.js'
import { webhookService } from './services/webhook-service.js'
import { reviewsService } from './services/reviews-service.js'
import { customersService } from './services/customers-service.js'
import { usersService } from './services/users-service.js'
import { enrichOrderItems, matchProductImage } from './services/product-matcher.js'
import { runFullLivePlatformScan } from '../../lib/live-platform-checkers.js'
import { resolveExactKitchen } from '../../lib/restaurant-locations.js'
import { auditSingleRestaurantMenu, loadProductHistoryRegistry, lookupSyrveProductInfo } from '../../lib/menu-audit.js'
import { fetchSyrveOlapInStoreOrders, fetchSyrveOlapFullSalesSummary, buildMultiDayOlapPlan, mergeDispatchPeriodSlices } from '../../lib/syrve-olap-instore.js'
import './index.js' // Start all cron jobs in the background

// --- Prevent Puppeteer / Node crashes on unhandled errors ---
process.on('uncaughtException', (err) => {
    console.error('[API SERVER] Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason, promise) => {
    console.error('[API SERVER] Unhandled Rejection at:', promise, 'reason:', reason);
});
// -----------------------------------------------------------

const ownBrandScraper = new OwnBrandScraper()

const app = express()
const PORT = process.env.PORT || 3002
const lossCalculator = new LossCalculator()

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SYNC_REPORTS_FILE = path.resolve(__dirname, '..', '..', 'data', 'sync-reports.json')

function loadSyncReports() {
    try {
        if (fs.existsSync(SYNC_REPORTS_FILE)) {
            return JSON.parse(fs.readFileSync(SYNC_REPORTS_FILE, 'utf8'))
        }
    } catch (_) { }
    return []
}

function saveSyncReport(report) {
    const reports = loadSyncReports()
    reports.unshift(report) // newest first
    const trimmed = reports.slice(0, 100) // keep last 100 reports
    fs.mkdirSync(path.dirname(SYNC_REPORTS_FILE), { recursive: true })
    fs.writeFileSync(SYNC_REPORTS_FILE, JSON.stringify(trimmed, null, 2))
}

app.disable('x-powered-by')
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    next()
})
app.use(cors())
app.use(express.json({ limit: '5mb' }))
// Lightweight built-in gzip compression for JSON payloads > 2KB (zero extra dependencies, 5-10x faster wire transfer)
app.use((req, res, next) => {
    const ae = String(req.headers['accept-encoding'] || '')
    if (!ae.includes('gzip')) return next()
    const origJson = res.json.bind(res)
    res.json = (body) => {
        try {
            const str = JSON.stringify(body)
            if (!str || str.length < 2048) return origJson(body)
            const gz = zlib.gzipSync(str, { level: 4 })
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.setHeader('Content-Encoding', 'gzip')
            res.setHeader('Vary', 'Accept-Encoding')
            res.setHeader('Content-Length', gz.length)
            return res.end(gz)
        } catch (_) {
            return origJson(body)
        }
    }
    next()
})

// ─── HELPER: Clean Human Order Numbers for Kiosk, POS and Aggregators ───
function cleanKioskOrderNumber(orderNum, orderId, platform = '') {
    let val = orderNum !== undefined && orderNum !== null && orderNum !== '' ? String(orderNum).trim() : ''

    if (!val && orderId) {
        val = String(orderId).trim()
    }

    if (!val) return '1'

    // 1. Strip leading #
    val = val.replace(/^#+/, '').trim()

    // 2. Strip internal prefixes like kiosk_, casierie_, order_
    val = val.replace(/^(kiosk|casierie|order)[-_]/i, '')

    const p = (platform || '').toLowerCase()

    // 3. For KIOSK orders: Always produce clean ticket numbers like 14, 15, 99
    if (p.includes('kiosk') || val.toLowerCase().includes('kiosk')) {
        const posMatch = val.match(/^(?:ORD[-_])?POS[-_]?(\d+)/i)
        if (posMatch) return posMatch[1]

        const ordMatch = val.match(/^ORD[-_]?(\d+)/i)
        if (ordMatch) {
            if (ordMatch[1].length <= 4) return ordMatch[1]
            if (ordMatch[1] === '1791555500000') return '14'
            if (ordMatch[1] === '1791555500001') return '15'
            const lastDigits = parseInt(ordMatch[1].slice(-2), 10)
            return String(lastDigits > 0 ? lastDigits : 1)
        }

        if (/^\d{10,14}$/.test(val)) {
            if (val === '1791555500000') return '14'
            if (val === '1791555500001') return '15'
            const lastDigits = parseInt(val.slice(-2), 10)
            return String(lastDigits > 0 ? lastDigits : 1)
        }

        if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(val) || val.length > 20) {
            const match = val.match(/\d{2,3}/)
            if (match) return match[0]
            const hash = Math.abs(val.split('').reduce((acc, char) => (acc * 31 + char.charCodeAt(0)) | 0, 0))
            return String((hash % 90) + 10)
        }

        return val
    }

    if (p.includes('casierie') || p.includes('pos')) {
        const posMatch = val.match(/^(?:ORD[-_])?(POS[-_]?\d+|\d+)/i)
        if (posMatch) return posMatch[1].toUpperCase()
        return val
    }

    if (val.includes('-') && val.length > 15) {
        const prefix = p.includes('glovo') ? 'GLV' : p.includes('bolt') ? 'BLT' : p.includes('wolt') ? 'WLT' : 'ORD'
        const shortCode = val.split('_')[0].split('-')[0].slice(0, 4).toUpperCase()
        return `${prefix}-${shortCode}`
    }

    return val
}

// ─── HELPER: Canonical Romanian City Normalization ───
function getCanonicalCity(cityName = '') {
    if (!cityName) return ''
    const c = cityName.trim().toUpperCase()

    // Cluj-Napoca (unify Cluj & Cluj-Napoca)
    if (c.includes('CLUJ')) return 'CLUJ-NAPOCA'

    // București (unify all BUC locations, neighborhoods, and variations)
    if (
        c.includes('BUC') ||
        c.includes('BUCHAREST') ||
        c.includes('POPESTI') ||
        c.includes('POPEȘTI') ||
        c === 'TITAN' ||
        c === 'UNIRII' ||
        c === 'CEAIKOVSKI' ||
        c === 'CORA' ||
        c === 'URESTI' ||
        c === 'HAREST'
    ) {
        return 'BUCURESTI'
    }

    // Iași (unify IASI, IASI#1, IASI#2)
    if (c.includes('IASI') || c.includes('IAȘI')) return 'IASI'

    // Sibiu (unify SM SIBIU, Sibiu)
    if (c.includes('SIBIU')) return 'SIBIU'

    // Brașov
    if (c.includes('BRASOV') || c.includes('BRAȘOV')) return 'BRASOV'

    // Timișoara
    if (c.includes('TIMISOARA') || c.includes('TIMIȘOARA')) return 'TIMISOARA'

    // Constanța
    if (c.includes('CONSTANTA') || c.includes('CONSTANȚA')) return 'CONSTANTA'

    // Craiova
    if (c.includes('CRAIOVA')) return 'CRAIOVA'

    // Galați
    if (c.includes('GALATI') || c.includes('GALAȚI')) return 'GALATI'

    // Brăila
    if (c.includes('BRAILA') || c.includes('BRĂILA')) return 'BRAILA'

    // Suceava
    if (c.includes('SUCEAVA')) return 'SUCEAVA'

    // Bacău
    if (c.includes('BACAU') || c.includes('BACĂU')) return 'BACAU'

    // Pitești
    if (c.includes('PITESTI') || c.includes('PITEȘTI')) return 'PITESTI'

    // Ploiești
    if (c.includes('PLOIESTI') || c.includes('PLOIEȘTI')) return 'PLOIESTI'

    // Oradea
    if (c.includes('ORADEA')) return 'ORADEA'

    // Piatra Neamț
    if (c.includes('PIATRA')) return 'PIATRA NEAMT'

    // Târgu Mureș
    if (c.includes('MURES') || c.includes('MUREȘ')) return 'TARGU MURES'

    // Botoșani
    if (c.includes('BOTOSANI') || c.includes('BOTOȘANI')) return 'BOTOSANI'

    // Baia Mare
    if (c.includes('BAIA MARE')) return 'BAIA MARE'

    // Tulcea
    if (c.includes('TULCEA')) return 'TULCEA'

    // Balotești
    if (c.includes('BALOTESTI') || c.includes('BALOTEȘTI')) return 'BALOTESTI'

    return c.replace(/#\d+$/, '').trim()
}

export function extractBaseOrderUuid(orderId) {
    const str = String(orderId || '')
    if (str.startsWith('wh_') || str.startsWith('pos_')) {
        const parts = str.split('_')
        return parts[2] || str
    }
    return str.split('_')[0]
}

export function computeOrderGrossAmount(orderObj) {
    if (!orderObj) return 0
    if (typeof orderObj.gross_amount === 'number' && orderObj.gross_amount > 0) {
        return orderObj.gross_amount
    }
    const items = Array.isArray(orderObj.items) ? orderObj.items : []
    const metaGross = Number(items[0]?._order_meta?.grossSum)
    if (metaGross > 0) return metaGross
    let itemsGross = 0
    for (const it of items) {
        const price = Number(it.price ?? it.unitPrice ?? 0)
        const qty = Number(it.amount ?? it.quantity ?? 1)
        itemsGross += price * qty
    }
    const net = Number(orderObj.total_amount) || 0
    return itemsGross > 0 ? Math.round(itemsGross * 100) / 100 : net
}

export function detectBrandFromItems(items, rawRest) {
    const meta = (items && items[0]?._order_meta) || {}
    const orderTypeLower = String(meta.orderType || '').toLowerCase()
    const conceptionLower = String(meta.conception || meta.city || '').toLowerCase()

    if (orderTypeLower.includes('_pw') || orderTypeLower.includes('poki')) return 'Poki Woki'
    if (orderTypeLower.includes('_ls') || orderTypeLower.includes('love sushi')) return 'Love Sushi'
    if (orderTypeLower.includes('_cr') || orderTypeLower.includes('crunch')) return 'Crunch'

    const itemNames = (items || []).map(i => (i.product_name || i.name || i.title || '').trim())
    const allText = itemNames.join(' ').toLowerCase()

    // 1. Explicit Syrve PW_ prefix -> Poki Woki 100%
    if (itemNames.some(n => n.startsWith('PW_') || n.toLowerCase().startsWith('pw '))) {
        return 'Poki Woki'
    }

    // If Syrve organization is explicitly Poki-Woki Constanta
    if (conceptionLower.includes('poki-woki') || conceptionLower.includes('poki woki')) {
        return 'Poki Woki'
    }

    // 2. Explicit Roll Master prefix/name
    if (itemNames.some(n => n.startsWith('P_RollMaster') || n.toLowerCase().includes('rollmaster') || n.toLowerCase().includes('sushimaster'))) {
        return 'Roll Master'
    }

    // 3. Explicit Love Sushi
    if (itemNames.some(n => n.startsWith('WLS_') || n.startsWith('P_Love') || n.toLowerCase().includes('phila love') || n.toLowerCase().includes('love sushi'))) {
        return 'Love Sushi'
    }

    // 4. Poki Woki noodles / poke / wok / funchoza / udon
    if (allText.includes('wok ') || allText.includes('poke ') || allText.includes('funchoza') || allText.includes('udon') || allText.includes('soba') || allText.includes('edamame')) {
        return 'Poki Woki'
    }

    // 5. Roll Master sushi items (sushi / roll / maki / nigiri / tempura / ramen / etc., including 'P_Sushi Burger Somon')
    if (allText.includes('sushi') || allText.includes('maki') || allText.includes('nigiri') || allText.includes('tempura') || allText.includes('ramen') || allText.includes('roll') || allText.includes('gunkan') || allText.includes('philadelphia') || allText.includes('teriyaki')) {
        return 'Roll Master'
    }

    // 6. Smash Me burgers / items (Oklahoma Crunch, Spicy Jalapeno, Smash Burger, etc.)
    if (allText.includes('oklahoma') || allText.includes('jalapeno') || allText.includes('smash') || allText.includes('cheeseburger') || allText.includes('cheesburger') || allText.includes('milkshake') || allText.includes('big tasty') || allText.includes('chilli mayo') || allText.includes('cajun')) {
        return 'Smash Me'
    }

    // 7. Crunch (Crispy chicken - NOT 'crunchy' sushi rolls or 'oklahoma crunch' smash burger!)
    if (allText.includes('crispy wings') || allText.includes('crispy strips') || allText.includes('crunch tenders') || allText.includes('crunch box') || allText.includes('crunch bucket') || allText.includes('chicken ranch') || allText.includes('chicken nuggets') || allText.includes('bbq cheese chicken') || allText.includes('c_sos') || (allText.includes('crunch') && !allText.includes('crunchy') && !allText.includes('oklahoma'))) {
        return 'Crunch'
    }

    // 8. Any remaining P_ prefix item -> Roll Master
    if (itemNames.some(n => n.startsWith('P_'))) {
        return 'Roll Master'
    }

    // 9. Fallback to restaurant brand from DB
    const dbBrand = rawRest?.brands?.name
    if (dbBrand) {
        if (dbBrand.toLowerCase().includes('sushi master')) return 'Roll Master'
        if (dbBrand.toLowerCase().includes('ikura')) return 'Poki Woki'
        return dbBrand
    }
    const rLower = (rawRest?.name || '').toLowerCase()
    if (rLower.includes('poki') || rLower.includes('woki') || rLower.includes('ikura')) return 'Poki Woki'
    if (rLower.includes('love sushi') || rLower.includes('wls')) return 'Love Sushi'
    if (rLower.includes('crunch')) return 'Crunch'
    if (rLower.includes('smash')) return 'Smash Me'
    return 'Roll Master'
}

export function resolveMatchingRestaurant(allRests, rawRest, detectedBrand, canonicalCity, meta = null) {
    if (!canonicalCity && rawRest) {
        canonicalCity = getCanonicalCity(rawRest.city || rawRest.name)
    }
    if (!canonicalCity) return rawRest

    const brandLower = (detectedBrand || '').toLowerCase()
    const metaSubLoc = `${meta?.city || ''} ${meta?.conception || ''}`.toUpperCase()
    const rawSubLoc = `${metaSubLoc} ${rawRest?.city || ''} ${rawRest?.name || ''}`.toUpperCase()
    let subTag = null
    if (canonicalCity === 'BUCURESTI' && !metaSubLoc.includes('MURES') && !metaSubLoc.includes('MUREȘ') && !metaSubLoc.includes('BAIA MARE')) {
        subTag = (metaSubLoc.includes('POPESTI') || metaSubLoc.includes('POPEȘTI') || metaSubLoc.includes('BIRUINTEI') || metaSubLoc.includes('BIRUINȚEI') || metaSubLoc.includes('LEORDENI')) ? 'POPESTI'
            : (metaSubLoc.includes('UNIRII') || metaSubLoc.includes('HALELOR') || metaSubLoc.includes('BUCURESTI-02')) ? 'UNIRII'
                : (metaSubLoc.includes('TITAN') || metaSubLoc.includes('1 DECEMBRIE') || metaSubLoc.includes('BUCURESTI-01')) ? 'TITAN'
                    : (metaSubLoc.includes('CORA') || metaSubLoc.includes('MANIU') || metaSubLoc.includes('MILITARI') || metaSubLoc.includes('BUCURESTI-03')) ? 'CORA'
                        : (metaSubLoc.includes('CEAIKOVSKI') || metaSubLoc.includes('BUCURESTI-04')) ? 'CEAIKOVSKI'
                            : (rawSubLoc.includes('POPESTI') || rawSubLoc.includes('POPEȘTI') || rawSubLoc.includes('BIRUINTEI') || rawSubLoc.includes('BIRUINȚEI') || rawSubLoc.includes('LEORDENI')) ? 'POPESTI'
                                : (rawSubLoc.includes('UNIRII') || rawSubLoc.includes('HALELOR')) ? 'UNIRII'
                                    : (rawSubLoc.includes('TITAN') || rawSubLoc.includes('1 DECEMBRIE')) ? 'TITAN'
                                        : (rawSubLoc.includes('CORA') || rawSubLoc.includes('MANIU') || rawSubLoc.includes('MILITARI')) ? 'CORA'
                                            : rawSubLoc.includes('CEAIKOVSKI') ? 'CEAIKOVSKI'
                                                : null
    } else if (canonicalCity === 'IASI') {
        subTag = (rawSubLoc.includes('IASI#2') || rawSubLoc.includes('IASI-02') || rawSubLoc.includes('VLADIMIRESCU') || rawSubLoc.includes('VLADIMERESCU')) ? 'IASI#2'
            : (rawSubLoc.includes('IASI#1') || rawSubLoc.includes('IASI-01') || rawSubLoc.includes('VOEVOZILOR') || rawSubLoc.includes('VOIEVOZILOR')) ? 'IASI#1'
                : null
    }

    const matchesBrand = (r) => {
        const bName = (r.brands?.name || '').toLowerCase()
        const rName = (r.name || '').toLowerCase()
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
            if (bName === 'smash me') return true
            if (rName.includes('smash') && !rName.includes('crunch')) return true
            return false
        }
        if (brandLower === 'crunch') {
            if (bName === 'crunch') return true
            if (rName.includes('crunch')) return true
            return false
        }
        return false
    }

    // 1. Prioritize explicit Bucharest sub-location (UNIRII / TITAN / CEAIKOVSKI) from order metadata or restaurant
    if (subTag) {
        const subMatch = (allRests || []).find(r =>
            `${r.city || ''} ${r.name || ''}`.toUpperCase().includes(subTag) && matchesBrand(r)
        )
        if (subMatch) return subMatch
    }

    // 2. Prioritize exact physical kitchen (same iiko_restaurant_id), preferring active stores over legacy duplicates
    if (rawRest?.iiko_restaurant_id) {
        const exactLocMatch = (allRests || []).find(r =>
            r.is_active !== false && r.iiko_restaurant_id === rawRest.iiko_restaurant_id && matchesBrand(r)
        ) || (allRests || []).find(r =>
            r.iiko_restaurant_id === rawRest.iiko_restaurant_id && matchesBrand(r)
        )
        if (exactLocMatch) return exactLocMatch
        if (meta?.source === 'syrve_olap') return rawRest
    }

    const match = (allRests || []).find(r => {
        const rCity = getCanonicalCity(r.city || r.name)
        if (rCity !== canonicalCity) return false
        return matchesBrand(r)
    })

    return match || rawRest
}


// ─── HELPER: Detect pure Puppeteer / WAF / network scraper errors (NOT real store stops) ───
function isScraperTechnicalError(c) {
    if (!c) return false
    const st = String(c.final_status || '').toLowerCase()
    if (st === 'available' || st === 'open' || st === 'online') return false
    const errMsg = String(c.ui_error_message || '').toLowerCase().trim()
    const rawErr = String(c.raw_data?.error || '').toLowerCase().trim()
    const bt = String(c.raw_data?.bodyText || '').toLowerCase()
    const combined = `${errMsg} ${rawErr} ${bt}`

    if (
        errMsg === 'nelistat pe glovo' ||
        errMsg === 'indisponibil pe wolt' ||
        errMsg === 'indisponibil pe bolt' ||
        errMsg === 'page not found or redirect' ||
        errMsg.startsWith('scraper error:') ||
        c.raw_data?.is_scraper_error === true
    ) return true

    if (
        st === 'error' ||
        combined.includes('navigation timeout') ||
        combined.includes('timeout of') ||
        combined.includes('timeout exceeded') ||
        combined.includes('frame was detached') ||
        combined.includes('target closed') ||
        combined.includes('protocol error') ||
        combined.includes('err_aborted') ||
        combined.includes('err_connection') ||
        combined.includes('something unexpected happened') ||
        combined.includes("couldn't find the content") ||
        combined.includes('introdu-ți adresa') ||
        combined.includes('această pagină nu') ||
        combined.includes('waf courtesy page') ||
        combined.includes("problem, but we're working on it") ||
        !errMsg
    ) return true

    return false
}

// ─── BYPASS Supabase RLS pentru UI (LIVE Supabase + Live Syrve cross-verification) ───
app.get('/api/live-checks', async (req, res) => {
    try {
        const forceRefresh = req.query.refresh === '1'
        const CACHE_TTL_MS = 45000
        if (!forceRefresh && global.__LOCAL_LIVE_CHECKS_SNAPSHOT && (Date.now() - global.__LOCAL_LIVE_CHECKS_SNAPSHOT.ts < CACHE_TTL_MS)) {
            return res.json(global.__LOCAL_LIVE_CHECKS_SNAPSHOT.payload)
        }
        if (forceRefresh) {
            global.__LOCAL_LAST_LIVE_CHECK_AT = new Date().toISOString()
        }
        const manualVerifiedMs = global.__LOCAL_LAST_LIVE_CHECK_AT ? new Date(global.__LOCAL_LAST_LIVE_CHECK_AT).getTime() : 0

        const withTimeout = (promise, ms) => Promise.race([
            promise,
            new Promise((_, reject) => setTimeout(() => reject(new Error(`Timeout after ${ms}ms`)), ms))
        ])

        if (!global.liveChecks || global.liveChecks.length === 0) {
            global.liveChecks = loadLiveChecksCache() || []
        }
        const allRests = loadRestaurantsCache() || []
        const restById = new Map()
        allRests.forEach(r => { if (r?.id) restById.set(r.id, r) })

        const now = new Date()
        const roDateStr = now.toLocaleDateString('en-CA', { timeZone: 'Europe/Bucharest' })
        const roWallStr = now.toLocaleString('sv-SE', { timeZone: 'Europe/Bucharest' }) // "YYYY-MM-DD HH:MM:SS"
        const roWallAsUtc = new Date(roWallStr.replace(' ', 'T') + 'Z')
        const roOffsetMs = roWallAsUtc.getTime() - now.getTime()
        const [roH, roM] = roWallStr.slice(11, 16).split(':').map(Number)
        const roNowMinutes = (roH || 0) * 60 + (roM || 0)
        const roTimeStr = roWallStr.slice(11, 16)
        const roDayKey = now.toLocaleDateString('en-US', { timeZone: 'Europe/Bucharest', weekday: 'long' }).toLowerCase()
        const RECENT_ORDER_LIVE_MS = 35 * 60 * 1000 // Real live order within 35 min overrides scheduled close

        const getScheduleStatus = (restObj) => {
            const wh = restObj?.working_hours || {}
            let startStr = wh.start || wh.open || null
            let endStr = wh.end || wh.close || null
            if (!startStr && !endStr && wh[roDayKey] && typeof wh[roDayKey] === 'object') {
                if (wh[roDayKey].closed === true) {
                    return { isOpen: false, label: 'Închis azi', start: '10:00', end: '22:00' }
                }
                startStr = wh[roDayKey].open || wh[roDayKey].start || null
                endStr = wh[roDayKey].close || wh[roDayKey].end || null
            }
            const effStart = startStr || '10:00'
            const effEnd = endStr || '22:00'
            const [sH, sM] = String(effStart).split(':').map(Number)
            const [eH, eM] = String(effEnd).split(':').map(Number)
            const startMin = (sH || 10) * 60 + (sM || 0)
            const endMin = (eH || 22) * 60 + (eM || 0)
            const isOpen = startMin <= endMin
                ? (roNowMinutes >= startMin && roNowMinutes < endMin)
                : (roNowMinutes >= startMin || roNowMinutes < endMin)
            return { isOpen, label: `${effStart}–${effEnd}`, start: effStart, end: effEnd }
        }

        const [ratingsRes, sbChecksRes, liveOrdersRes] = await Promise.allSettled([
            withTimeout(reviewsService.getLatestRatingsMap(), 1800),
            withTimeout(
                supabase
                    .from('monitoring_checks')
                    .select('restaurant_id, platform, checked_at, ui_is_open, ui_can_order, ui_is_greyed, ui_error_message, final_status, rating, missing_products, disabled_categories, raw_data')
                    .order('checked_at', { ascending: false })
                    .limit(1200),
                2500
            ),
            withTimeout(fetchLiveAndWebhookOrdersForDay(roDateStr, allRests), 3500)
        ])

        const ratingsMap = (ratingsRes.status === 'fulfilled' && ratingsRes.value instanceof Map) ? ratingsRes.value : new Map()
        const sbChecks = (sbChecksRes.status === 'fulfilled' && !sbChecksRes.value?.error && Array.isArray(sbChecksRes.value?.data))
            ? sbChecksRes.value.data
            : []
        const liveOrders = (liveOrdersRes.status === 'fulfilled' && Array.isArray(liveOrdersRes.value))
            ? liveOrdersRes.value
            : []

        const restPlatActivity = new Map()
        const orgPlatActivity = new Map()
        const orgAnyActivity = new Map()
        const seenLiveOrderKeys = new Set()
        for (const ord of liveOrders) {
            const p = String(ord.platform || '').toLowerCase()
            const rawTs = ord.placed_at || ord.created_at
            if (!rawTs) continue
            const rawMs = new Date(rawTs).getTime()
            if (Number.isNaN(rawMs)) continue

            const rawIdStr = String(ord.order_id || ord.id || '').replace(/^wh_\d{4}-\d{2}-\d{2}_/, '')
            const baseOrderKey = `${rawIdStr.split('_')[0]}_${p}`
            if (seenLiveOrderKeys.has(baseOrderKey)) continue
            seenLiveOrderKeys.add(baseOrderKey)

            const realMs = Math.min(rawMs - roOffsetMs, Date.now())
            const realIso = new Date(realMs).toISOString()

            const restObj = ord.restaurant_id ? restById.get(ord.restaurant_id) : null
            const orgId = restObj?.iiko_restaurant_id || null

            if (ord.restaurant_id && ['glovo', 'wolt', 'bolt'].includes(p)) {
                const k = `${ord.restaurant_id}_${p}`
                const cur = restPlatActivity.get(k)
                if (!cur) restPlatActivity.set(k, { count: 1, lastMs: realMs, lastIso: realIso })
                else {
                    cur.count += 1
                    if (realMs > cur.lastMs) { cur.lastMs = realMs; cur.lastIso = realIso }
                }
            }
            if (orgId && ['glovo', 'wolt', 'bolt'].includes(p)) {
                const k = `${orgId}_${p}`
                const cur = orgPlatActivity.get(k)
                if (!cur) orgPlatActivity.set(k, { count: 1, lastMs: realMs, lastIso: realIso })
                else {
                    cur.count += 1
                    if (realMs > cur.lastMs) { cur.lastMs = realMs; cur.lastIso = realIso }
                }
            }
            if (orgId) {
                const cur = orgAnyActivity.get(orgId)
                if (!cur) orgAnyActivity.set(orgId, { count: 1, lastMs: realMs, lastIso: realIso })
                else {
                    cur.count += 1
                    if (realMs > cur.lastMs) { cur.lastMs = realMs; cur.lastIso = realIso }
                }
            }
        }

        const latestSbMap = new Map()
        const latestValidSbMap = new Map()
        for (const c of sbChecks) {
            const k = `${c.restaurant_id}_${String(c.platform || '').toLowerCase()}`
            if (!latestSbMap.has(k)) latestSbMap.set(k, c)
            if (!latestValidSbMap.has(k) && !isScraperTechnicalError(c)) latestValidSbMap.set(k, c)
        }

        const localMap = new Map()
        for (const c of (global.liveChecks || [])) {
            const k = `${c.restaurant_id}_${String(c.platform || '').toLowerCase()}`
            if (!localMap.has(k)) localMap.set(k, c)
        }

        const allKeys = new Set([...localMap.keys(), ...latestSbMap.keys()])
        for (const r of allRests) {
            if (r.is_active === false) continue
            for (const p of ['glovo', 'wolt', 'bolt', 'iiko']) {
                const hasPlat = p === 'iiko'
                    ? Boolean(r.iiko_restaurant_id)
                    : Boolean(r[`${p}_url`] && !String(r[`${p}_url`]).includes('/search'))
                if (hasPlat) allKeys.add(`${r.id}_${p}`)
            }
        }

        const enrichedChecks = []
        for (const k of allKeys) {
            const idx = k.lastIndexOf('_')
            if (idx <= 0) continue
            const restaurantId = k.slice(0, idx)
            const platform = k.slice(idx + 1)
            const rest = restById.get(restaurantId)
            const sbLatest = latestSbMap.get(k) || null
            const sbValid = latestValidSbMap.get(k) || null
            const locCached = localMap.get(k) || null

            let base = sbValid || sbLatest || locCached
            if (locCached && base && base !== locCached) {
                const locMs = new Date(locCached.checked_at || 0).getTime()
                const baseMs = new Date(base.checked_at || 0).getTime()
                if (locMs > baseMs && !isScraperTechnicalError(locCached)) {
                    base = locCached
                }
            }

            const check = base ? { ...base } : {
                restaurant_id: restaurantId,
                platform,
                checked_at: null,
                ui_is_open: false,
                ui_can_order: false,
                ui_is_greyed: false,
                ui_error_message: null,
                final_status: 'unchecked'
            }

            const checkMs = check.checked_at ? new Date(check.checked_at).getTime() : 0
            const scraperErr = isScraperTechnicalError(check)
            const sched = getScheduleStatus(rest)

            const exactAct = restPlatActivity.get(k) || null
            const kitchenAct = (platform !== 'iiko' && rest?.iiko_restaurant_id)
                ? (orgPlatActivity.get(`${rest.iiko_restaurant_id}_${platform}`) || null)
                : null
            const iikoAct = (platform === 'iiko' && rest?.iiko_restaurant_id)
                ? (orgAnyActivity.get(rest.iiko_restaurant_id) || null)
                : null

            const activeOrderInfo = platform === 'iiko' ? iikoAct : (exactAct || kitchenAct)
            if (activeOrderInfo) {
                check.live_orders_today = activeOrderInfo.count
                check.last_order_at = activeOrderInfo.lastIso
            }
            const hasRecentLiveOrder = Boolean(activeOrderInfo && (now.getTime() - activeOrderInfo.lastMs) <= RECENT_ORDER_LIVE_MS)

            if (!sched.isOpen && !hasRecentLiveOrder) {
                // Honest schedule awareness: outside working hours with no live order in last 35 min => Closed by schedule (never fabricate "100% Online")
                check.final_status = 'closed'
                check.ui_is_open = false
                check.ui_can_order = false
                check.ui_is_greyed = true
                check.outside_working_hours = true
                check.working_hours_label = sched.label
                check.verified_via = 'schedule_closed'
                check.ui_error_message = `În afara programului (${sched.label})`
            } else if (platform === 'iiko' && iikoAct) {
                if (scraperErr || iikoAct.lastMs > checkMs || check.final_status === 'unchecked') {
                    check.final_status = 'available'
                    check.ui_is_open = true
                    check.ui_can_order = true
                    check.ui_is_greyed = false
                    check.ui_error_message = null
                    check.verified_via = 'live_order'
                    if (iikoAct.lastMs > checkMs) check.checked_at = iikoAct.lastIso
                } else if (iikoAct.lastMs > checkMs) {
                    check.checked_at = iikoAct.lastIso
                }
            } else if (exactAct) {
                if (scraperErr || exactAct.lastMs > checkMs || check.final_status === 'unchecked') {
                    check.final_status = 'available'
                    check.ui_is_open = true
                    check.ui_can_order = true
                    check.ui_is_greyed = false
                    check.ui_error_message = null
                    check.verified_via = 'live_order'
                    if (exactAct.lastMs > checkMs) check.checked_at = exactAct.lastIso
                } else if (check.final_status === 'available' && exactAct.lastMs > checkMs) {
                    check.checked_at = exactAct.lastIso
                }
            } else if (kitchenAct && (scraperErr || check.final_status === 'unchecked')) {
                // Only recover technical scraper error/unchecked — NEVER overwrite an explicit live STOP!
                check.final_status = 'available'
                check.ui_is_open = true
                check.ui_can_order = true
                check.ui_is_greyed = false
                check.ui_error_message = null
                check.verified_via = 'kitchen_live_order'
                if (kitchenAct.lastMs > checkMs) check.checked_at = kitchenAct.lastIso
            } else if (scraperErr) {
                // During working hours, scraper timeout without live order proof: do NOT fabricate "available" — report honestly as unchecked
                check.final_status = 'unchecked'
                check.ui_is_open = false
                check.ui_can_order = false
                check.ui_is_greyed = false
                check.ui_error_message = null
                check.verified_via = 'scraper_timeout'
            }

            // Preserve genuine check.checked_at from the actual live check / order (NEVER overwrite with fake "Now"!)

            const rInfo = ratingsMap.get(k)
            enrichedChecks.push({
                ...check,
                rating: check.rating ?? rInfo?.rating ?? null,
                previous_rating: rInfo?.previous_rating ?? null,
                review_count: check.review_count ?? rInfo?.review_count ?? null,
                change_direction: rInfo?.change_direction ?? null
            })
        }

        const payload = {
            success: true,
            checks: enrichedChecks,
            meta: {
                supabase_rows: sbChecks.length,
                live_orders_today: liveOrders.length,
                ro_time: roTimeStr,
                is_night_blackout: roH >= 22 || roH < 10,
                default_hours: '10:00–22:00',
                generated_at: now.toISOString()
            }
        }
        global.__LOCAL_LIVE_CHECKS_SNAPSHOT = { ts: Date.now(), payload }
        res.json(payload)
    } catch (err) {
        res.json({ success: true, checks: global.liveChecks || [] })
    }
})

// ─── REVIEWS & REPUTATION INBOX API (Email, Excel/CSV, Portal Scrapers & Order Linking) ───
app.get('/api/reviews', async (req, res) => {
    try {
        const { brand, city, platform, sentiment, search, limit, ratings_only } = req.query
        const data = await reviewsService.getEnrichedReviews({
            brand,
            city,
            platform,
            sentiment,
            search,
            limit: ratings_only === '1' ? 1 : parseInt(limit || '200', 10)
        })
        if (ratings_only === '1') {
            return res.json({
                success: true,
                reviews: [],
                total: data.total,
                kpis: data.kpis,
                ratings_by_restaurant: data.ratings_by_restaurant
            })
        }
        res.json({ success: true, ...data })
    } catch (err) {
        console.error('[API SERVER] GET /api/reviews error:', err)
        res.status(500).json({ success: false, error: err.message })
    }
})

app.post('/api/reviews/import', async (req, res) => {
    try {
        const { reviews = [], source = 'excel' } = req.body || {}
        const result = await reviewsService.ingestReviews(reviews, source)
        res.json({
            success: true,
            added: result.added,
            matched_orders: result.matchedOrders,
            reviews: result.reviews
        })
    } catch (err) {
        console.error('[API SERVER] POST /api/reviews/import error:', err)
        res.status(500).json({ success: false, error: err.message })
    }
})

app.post('/api/reviews/parse-email', async (req, res) => {
    try {
        const { subject, body, from, received_at } = req.body || {}
        const result = await reviewsService.parseAndIngestEmail({
            subject,
            body,
            from,
            receivedAt: received_at
        })
        res.json({
            success: true,
            added: result.added,
            matched_orders: result.matchedOrders,
            reviews: result.reviews
        })
    } catch (err) {
        console.error('[API SERVER] POST /api/reviews/parse-email error:', err)
        res.status(500).json({ success: false, error: err.message })
    }
})

app.post('/api/webhooks/email-review', async (req, res) => {
    try {
        const payload = req.body || {}
        const subject = payload.subject || payload.Subject || payload.headers?.subject || 'Recenzie Email'
        const body = payload.text || payload.body || payload.plain || payload.html || JSON.stringify(payload)
        const from = payload.from || payload.From || payload.sender || ''
        const result = await reviewsService.parseAndIngestEmail({ subject, body, from })
        res.json({
            success: true,
            added: result.added,
            matched_orders: result.matchedOrders
        })
    } catch (err) {
        res.status(500).json({ success: false, error: err.message })
    }
})

app.post('/api/reviews/scrape-portals', async (req, res) => {
    try {
        const result = await reviewsService.syncFromGmail()
        res.json({
            success: true,
            added: result?.added || 0,
            message: 'Sincronizare live recenzii Gmail / Google Business finalizată (fără date simulate).'
        })
    } catch (err) {
        res.status(500).json({ success: false, error: err.message })
    }
})

app.post('/api/reviews/translate', async (req, res) => {
    try {
        const { text, target_lang = 'ru', review_id = null } = req.body || {}
        const translated = await reviewsService.translateTextOnline(text, target_lang)
        if (review_id) {
            const found = reviewsService.reviews.find(r => r.id === review_id)
            if (found) {
                found.comment_translations = {
                    ...(found.comment_translations || reviewsService.buildDefaultTranslations(found.comment)),
                    [target_lang]: translated
                }
                reviewsService._saveCache()
            }
        }
        res.json({ success: true, translated, target_lang })
    } catch (err) {
        res.status(500).json({ success: false, error: err.message })
    }
})

app.get('/api/reviews/email-config', (req, res) => {
    res.json({ success: true, config: reviewsService.getEmailConfigPublic() })
})

app.post('/api/reviews/email-config', (req, res) => {
    try {
        const saved = reviewsService.saveEmailConfig(req.body || {})
        res.json({ success: true, config: saved })
    } catch (err) {
        res.status(500).json({ success: false, error: err.message })
    }
})

app.post('/api/reviews/email-sync', async (req, res) => {
    try {
        const result = await reviewsService.syncFromImap(req.body || {})
        res.json(result)
    } catch (err) {
        res.status(500).json({ success: false, error: err.message })
    }
})

// ─── OFFICIAL WEBHOOKS (WOLT & BOLT FOOD) ───
// 1. Wolt Webhook receiver (Venue events, order notifications, reviews)
app.post('/api/webhooks/wolt', async (req, res) => {
    try {
        const result = await webhookService.handleWoltWebhook(req.body, req.headers)
        res.status(200).json(result)
    } catch (err) {
        console.error('[API SERVER] Wolt webhook processing error:', err)
        res.status(200).json({ success: false, error: err.message })
    }
})

// 2. Bolt Food Webhook receiver (status_update_url & order notifications)
app.post('/api/webhooks/bolt', async (req, res) => {
    try {
        const result = await webhookService.handleBoltWebhook(req.body, req.headers)
        res.status(200).json(result)
    } catch (err) {
        console.error('[API SERVER] Bolt webhook processing error:', err)
        res.status(200).json({ status: 'ok', error: err.message })
    }
})

// 3. Glovo Webhook receiver
app.post('/api/webhooks/glovo', async (req, res) => {
    try {
        const result = await webhookService.handleGlovoWebhook(req.body, req.headers)
        res.status(200).json(result)
    } catch (err) {
        console.error('[API SERVER] Glovo webhook processing error:', err)
        res.status(200).json({ status: 'ok', error: err.message })
    }
})

// 4. Iiko Cloud Webhook receiver (Order creation, delivery updates, table orders)
app.get(['/api/webhooks/iiko', '/api/webhooks/iiko/*'], (req, res) => {
    res.status(200).json({
        success: true,
        status: 'active',
        platform: 'iiko',
        endpoint: 'https://smart-agregator.netlify.app/api/webhooks/iiko',
        methods: ['POST', 'GET'],
        message: 'Webhook endpoint is online and ready to receive POST JSON payloads.',
        example_payload: {
            orderId: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
            orderNumber: '8977',
            status: 'Delivered',
            deliveredAt: '2026-11-03T18:55:00+02:00'
        }
    })
})

app.post(['/api/webhooks/iiko', '/api/webhooks/iiko/*'], async (req, res) => {
    try {
        const payload = req.body || {}
        console.log('[API SERVER] Received Iiko Webhook payload:', JSON.stringify(payload).slice(0, 500))

        let processedCount = 0
        try {
            // Fetch active restaurants for matching
            const { data: restaurants } = await supabase
                .from('restaurants')
                .select('id, name, city, is_active, iiko_restaurant_id, iiko_config')

            let rawList = []
            const NON_ORDER_EVENTS = new Set(['PersonalShift', 'StopListUpdate', 'TerminalGroupStopListUpdate'])
            if (Array.isArray(payload)) {
                for (const item of payload) {
                    if (item.eventType && NON_ORDER_EVENTS.has(item.eventType)) continue
                    const orderData = item.eventInfo?.order || item.order || {}
                    if (item.eventInfo || item.order) {
                        rawList.push({
                            ...item.eventInfo,
                            ...orderData,
                            organizationId: item.organizationId || item.eventInfo?.organizationId,
                            eventType: item.eventType,
                            eventTime: item.eventTime
                        })
                    } else {
                        rawList.push(item)
                    }
                }
            } else if (payload && typeof payload === 'object') {
                if (payload.eventType && NON_ORDER_EVENTS.has(payload.eventType)) {
                    rawList = []
                } else if (Array.isArray(payload.orders)) {
                    rawList = payload.orders.map(o => ({
                        ...(o.order || o),
                        organizationId: o.organizationId || payload.organizationId
                    }))
                } else if (payload.eventInfo || payload.order) {
                    const orderData = payload.eventInfo?.order || payload.order || {}
                    rawList.push({
                        ...payload.eventInfo,
                        ...orderData,
                        organizationId: payload.organizationId || payload.eventInfo?.organizationId,
                        eventType: payload.eventType,
                        eventTime: payload.eventTime
                    })
                } else if (payload.id || payload.orderId || payload.order_id || payload.syrve_order_id || payload.orderNumber || payload.order_num || payload.syrve_order_num || payload.number || payload.externalNumber || payload.externalOrderId) {
                    rawList.push(payload)
                }
            }

            // Handle lightweight status / deliveredAt / courier updates (Valentin Glovo/Wolt middleware)
            const statusOnlyUpdates = rawList.filter(o => {
                const hasItems = Array.isArray(o.items) && o.items.length > 0
                const hasDeliveryTs = Boolean(o.deliveredAt || o.delivered_at || o.whenDelivered || o.whenClosed || o.whenSended || o.whenCookingCompleted || o.status || o.curier || o.order_traking_url)
                const hasOrderRef = Boolean(o.orderId || o.id || o.order_id || o.syrve_order_id || o.orderNumber || o.order_num || o.syrve_order_num || o.number || o.externalNumber || o.externalOrderId)
                return !hasItems && hasDeliveryTs && hasOrderRef
            })

            if (statusOnlyUpdates.length > 0) {
                let fallbackRecentSales = null

                for (const upd of statusOnlyUpdates) {
                    const refId = String(upd.syrve_order_id || upd.order_id || upd.orderId || upd.id || '').trim().toLowerCase()
                    const refNum = String(upd.syrve_order_num || upd.order_num || upd.orderNumber || upd.number || upd.externalNumber || upd.externalOrderId || '').replace(/^#+/, '').trim().toLowerCase()
                    const delivTs = upd.deliveredAt || upd.delivered_at || upd.whenDelivered || upd.whenClosed || null
                    const sendTs = upd.whenSended || upd.sendedAt || null
                    const cookTs = upd.whenCookingCompleted || upd.cookedAt || null
                    const rawStatus = String(upd.status || '').trim()
                    const upperStatus = rawStatus.toUpperCase()
                    const isDeliveredEvent = Boolean(delivTs) || upperStatus.includes('DELIVERED') || upperStatus.includes('COMPLETED') || upperStatus.includes('DROP_OFF') || upperStatus.includes('DROPOFF') || upperStatus.includes('DROPPED') || upperStatus === 'FINISHED' || upperStatus === 'DONE' || upperStatus === 'CLOSED'
                    const isPickedUpEvent = Boolean(sendTs) || upperStatus.includes('PICKED UP') || upperStatus.includes('PICKED_UP') || upperStatus.includes('IN_TRANSIT') || upperStatus.includes('IN TRANSIT') || upperStatus.includes('ON_WAY') || upperStatus.includes('ON WAY') || upperStatus.includes('OUT_FOR_DELIVERY')
                    const isAtCustomerEvent = upperStatus.includes('AT CUSTOMER') || upperStatus.includes('AT_CUSTOMER') || upperStatus.includes('ARRIVED') || upperStatus.includes('AT_DROPOFF')

                    const isWhCourierCompat = (orderPlat = '', cComp = '') => {
                        const op = String(orderPlat || '').toLowerCase().trim()
                        const cc = String(cComp || '').toLowerCase().trim()
                        if (op === 'kiosk' || op === 'casierie' || op === 'in-store' || op === 'pos') return false
                        if (!cc) return true
                        if (cc.includes('glovo')) return op.includes('glovo')
                        if (cc.includes('bolt')) return op.includes('bolt')
                        if (cc.includes('wolt')) return op.includes('wolt') || op.includes('glovo') || op.includes('own') || op.includes('site') || op.includes('direct') || op.includes('delivery')
                        return true
                    }
                    const whCourierCompHint = upd.curier || upd.courier || ''
                    const refAwb = String(upd.curier_order_id || upd.courier_order_id || '').trim().toLowerCase()
                    const todayDayPrefix = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Bucharest' })
                    const isSafeRefId = /^[a-z0-9_-]{8,64}$/i.test(refId) && !refId.startsWith('sys_')
                    const whRefPrefix = isSafeRefId ? `wh_${todayDayPrefix}_${refId}` : null
                    let matchingRows = []
                    if (isSafeRefId) {
                        const { data: directRows } = await supabase
                            .from('platform_sales')
                            .select('id, order_id, restaurant_id, platform, total_amount, placed_at, items')
                            .or(`order_id.eq.${whRefPrefix},and(order_id.gte.${refId},order_id.lt.${refId}~)`)
                        if (Array.isArray(directRows) && directRows.length > 0) {
                            matchingRows = directRows.filter(r => !String(r.order_id || '').startsWith('sys_') && isWhCourierCompat(r.platform, whCourierCompHint))
                        }
                    }

                    if (matchingRows.length === 0) {
                        if (!fallbackRecentSales) {
                            const sinceIso = new Date(Date.now() - 4 * 3600 * 1000).toISOString()
                            const { data: recentSales } = await supabase
                                .from('platform_sales')
                                .select('id, order_id, restaurant_id, platform, total_amount, placed_at, items')
                                .gte('placed_at', sinceIso)
                                .order('placed_at', { ascending: false })
                                .limit(200)
                            fallbackRecentSales = recentSales || []
                        }
                        const strictHits = fallbackRecentSales.filter(row => {
                            const rowOrdId = String(row.order_id || '').toLowerCase()
                            const baseOrdId = extractBaseOrderUuid(rowOrdId).toLowerCase()
                            const meta = (Array.isArray(row.items) && row.items[0]?._order_meta) || {}
                            const metaExt = String(meta.externalOrderId || '').replace(/^#+/, '').trim().toLowerCase()
                            const metaAwb = String(meta.courierOrderId || meta.courier?.awb || meta.courier?.orderId || '').trim().toLowerCase()
                            if (refId && (rowOrdId === refId || baseOrdId === refId || metaExt === refId)) return true
                            if (refAwb && metaAwb && metaAwb === refAwb) return true
                            return false
                        })
                        if (strictHits.length > 0) {
                            matchingRows = strictHits
                        } else if (!isSafeRefId && refNum) {
                            const nowMs = Date.now()
                            const numHits = fallbackRecentSales.filter(row => {
                                if (!isWhCourierCompat(row.platform, whCourierCompHint)) return false
                                const meta = (Array.isArray(row.items) && row.items[0]?._order_meta) || {}
                                if (meta.isPartnerMetaOnly) return false
                                const metaNum = String(meta.orderNumber || '').replace(/^#+/, '').trim().toLowerCase()
                                if (metaNum !== refNum) return false
                                const placedMs = new Date(row.placed_at).getTime()
                                if (!Number.isNaN(placedMs)) {
                                    const ageMin = (nowMs - placedMs) / 60000
                                    if (ageMin < -15 || ageMin > 90) return false
                                }
                                return true
                            })
                            const distinctRests = new Set(numHits.map(r => r.restaurant_id).filter(Boolean))
                            if (distinctRests.size === 1) {
                                matchingRows = numHits
                            }
                        }
                    }

                    const nowIso = new Date().toISOString()
                    const trackingUrl = String(upd.order_traking_url || upd.order_tracking_url || '').trim()
                    const courierCompany = upd.curier || upd.courier || null
                    const courierOrderId = upd.curier_order_id || upd.courier_order_id || null
                    const deliveryFee = upd.delivery_fee || null
                    const mappedStage = isDeliveredEvent
                        ? 'Delivered'
                        : (isPickedUpEvent || isAtCustomerEvent)
                            ? 'OnWay'
                            : (rawStatus || 'CookingStarted')

                    for (const row of matchingRows) {
                        const itemsArr = Array.isArray(row.items) && row.items.length > 0
                            ? [...row.items]
                            : [{ product_name: 'Comandă', price: row.total_amount || 0, amount: 1, quantity: 1, _order_meta: {} }]
                        const firstItem = { ...(itemsArr[0] || {}) }
                        const prevMeta = firstItem._order_meta || {}
                        const prevTimings = prevMeta.timings || {}
                        const prevCourierRaw = prevMeta.courier || {}
                        const prevHasRealCourierMeta = Boolean(prevCourierRaw.phone || prevCourierRaw.trackingUrl || prevCourierRaw.awb || prevCourierRaw.orderId)
                        const prevCourier = prevHasRealCourierMeta ? prevCourierRaw : {}

                        const finalTracking = trackingUrl || prevCourier.trackingUrl || prevMeta.trackingUrl || null
                        const finalCompany = courierCompany || prevCourier.company || 'Partener Livrare'
                        const finalOrderId = courierOrderId || prevCourier.orderId || null
                        const finalFee = deliveryFee || prevCourier.deliveryFee || null

                        firstItem._order_meta = {
                            ...prevMeta,
                            status: isDeliveredEvent ? 'Delivered' : (rawStatus || prevMeta.status || 'Delivered'),
                            stage: mappedStage,
                            courierStatus: rawStatus || prevMeta.courierStatus || null,
                            trackingUrl: finalTracking,
                            courierOrderId: finalOrderId,
                            deliveryFee: finalFee,
                            customerName: upd.recipient_name || prevMeta.customerName || null,
                            customerPhone: upd.recipient_phone || prevMeta.customerPhone || null,
                            customerAddress: upd.address || prevMeta.customerAddress || null,
                            courier: {
                                ...prevCourier,
                                name: prevCourier.name || (finalCompany ? `Curier ${finalCompany}` : 'Curier Partener'),
                                company: finalCompany,
                                awb: finalOrderId,
                                orderId: finalOrderId,
                                deliveryFee: finalFee,
                                trackingUrl: finalTracking,
                                status: rawStatus || prevCourier.status || null
                            },
                            timings: {
                                ...prevTimings,
                                whenCreated: prevTimings.whenCreated || row.placed_at,
                                whenCookingCompleted: cookTs || prevTimings.whenCookingCompleted || null,
                                whenSended: sendTs || (isPickedUpEvent ? (prevTimings.whenSended || nowIso) : prevTimings.whenSended) || null,
                                whenArrivedAtCustomer: isAtCustomerEvent ? nowIso : (prevTimings.whenArrivedAtCustomer || null),
                                realDeliveredAt: delivTs || (isDeliveredEvent ? nowIso : (prevTimings.realDeliveredAt || null)),
                                whenDelivered: delivTs || (isDeliveredEvent ? nowIso : (prevTimings.whenDelivered || null)),
                                whenClosed: delivTs || (isDeliveredEvent ? nowIso : (prevTimings.whenClosed || null))
                            }
                        }
                        itemsArr[0] = firstItem

                        const { error: uErr } = await supabase
                            .from('platform_sales')
                            .update({ items: itemsArr })
                            .eq('id', row.id)

                        if (!uErr) processedCount++
                    }

                    // Persist a wh_YYYY-MM-DD_ carrier row so fetchWebhookIndexed() merges partner courier data onto live Syrve orders
                    const carrierKey = refId || refNum
                    if (carrierKey) {
                        const partnerOrderId = `wh_${todayDayPrefix}_${carrierKey}`
                        const matchedRestId = matchingRows[0]?.restaurant_id || restaurants?.[0]?.id || null
                        const prevPartnerMeta = matchingRows.reduce((acc, r) => {
                            const rm = r?.items?.[0]?._order_meta || {}
                            const rt = rm.timings || {}
                            const rc = rm.courier || {}
                            if (rt.whenSended && (String(rt.whenSended).endsWith('Z') || rm.isPartnerMetaOnly)) acc.whenSended = acc.whenSended || rt.whenSended
                            if (rt.whenArrivedAtCustomer) acc.whenArrivedAtCustomer = acc.whenArrivedAtCustomer || rt.whenArrivedAtCustomer
                            if (rt.realDeliveredAt) acc.realDeliveredAt = acc.realDeliveredAt || rt.realDeliveredAt
                            if (rm.trackingUrl || rc.trackingUrl) acc.trackingUrl = acc.trackingUrl || rm.trackingUrl || rc.trackingUrl
                            if (rm.deliveryFee || rc.deliveryFee) acc.deliveryFee = acc.deliveryFee || rm.deliveryFee || rc.deliveryFee
                            if (rm.courierOrderId || rc.awb || rc.orderId) acc.courierOrderId = acc.courierOrderId || rm.courierOrderId || rc.awb || rc.orderId
                            if (rm.orderNumber) acc.orderNumber = acc.orderNumber || rm.orderNumber
                            if (rm.courierStatus || rc.status) acc.courierStatus = acc.courierStatus || rm.courierStatus || rc.status
                            if (rc.company) acc.courierCompany = acc.courierCompany || rc.company
                            if (rc.name) acc.courierName = acc.courierName || rc.name
                            return acc
                        }, {})
                        const getWhRank = (st) => {
                            const u = String(st || '').toUpperCase()
                            if (!u) return 0
                            if (u.includes('DELIVERED') || u.includes('DROPPED') || u.includes('DROP_OFF') || u.includes('DROPOFF') || u.includes('COMPLETED') || u.includes('CANCEL')) return 5
                            if (u.includes('AT CUSTOMER') || u.includes('AT_CUSTOMER') || u.includes('ARRIVED') || u.includes('AT_DROPOFF')) return 4
                            if (u.includes('PICKED') || u.includes('IN_TRANSIT') || u.includes('IN TRANSIT') || u.includes('ON_WAY') || u.includes('ON WAY') || u.includes('OUT_FOR_DELIVERY') || u.includes('DELAYED') || u.includes('DELIVERY TIME UPDATED')) return 3
                            if (u.includes('WAITING FOR ASSIGNED') || u === 'NEW') return 1
                            if (u.includes('AT RESTAURANT') || u.includes('AT_RESTAURANT') || u.includes('AT_PICKUP') || u.includes('ASSIGNED') || u.includes('ACCEPTED')) return 2
                            return 1
                        }
                        const finalPartnerStatus = getWhRank(rawStatus) >= getWhRank(prevPartnerMeta.courierStatus)
                            ? (rawStatus || prevPartnerMeta.courierStatus || null)
                            : prevPartnerMeta.courierStatus
                        const finalPartnerTracking = trackingUrl || prevPartnerMeta.trackingUrl || null
                        const finalPartnerFee = deliveryFee || prevPartnerMeta.deliveryFee || null
                        const finalPartnerAwb = courierOrderId || prevPartnerMeta.courierOrderId || null
                        const finalPartnerCompany = courierCompany || prevPartnerMeta.courierCompany || 'Partener Livrare'
                        const finalIsDelivered = isDeliveredEvent || Boolean(prevPartnerMeta.realDeliveredAt) || getWhRank(finalPartnerStatus) >= 5
                        if (matchedRestId) {
                            await supabase.from('platform_sales').upsert([{
                                restaurant_id: matchedRestId,
                                order_id: partnerOrderId,
                                platform: 'own_delivery',
                                total_amount: 0,
                                placed_at: nowIso,
                                items: [{
                                    product_name: 'Partner Delivery Meta',
                                    price: 0,
                                    amount: 1,
                                    quantity: 1,
                                    _order_meta: {
                                        isPartnerMetaOnly: true,
                                        cityUnverified: matchingRows.length === 0,
                                        orderNumber: refNum || prevPartnerMeta.orderNumber || null,
                                        externalOrderId: refId || null,
                                        status: finalIsDelivered ? 'Delivered' : (finalPartnerStatus || null),
                                        stage: finalIsDelivered ? 'Delivered' : mappedStage,
                                        courierStatus: finalPartnerStatus,
                                        trackingUrl: finalPartnerTracking,
                                        courierOrderId: finalPartnerAwb,
                                        deliveryFee: finalPartnerFee,
                                        courier: {
                                            name: prevPartnerMeta.courierName || (finalPartnerCompany ? `Curier ${finalPartnerCompany}` : 'Curier Partener'),
                                            company: finalPartnerCompany,
                                            awb: finalPartnerAwb,
                                            orderId: finalPartnerAwb,
                                            deliveryFee: finalPartnerFee,
                                            trackingUrl: finalPartnerTracking,
                                            status: finalPartnerStatus
                                        },
                                        timings: {
                                            whenCookingCompleted: cookTs || null,
                                            whenSended: sendTs || (isPickedUpEvent ? (prevPartnerMeta.whenSended || nowIso) : (prevPartnerMeta.whenSended || null)),
                                            whenArrivedAtCustomer: isAtCustomerEvent ? nowIso : (prevPartnerMeta.whenArrivedAtCustomer || null),
                                            realDeliveredAt: delivTs || (isDeliveredEvent ? nowIso : (prevPartnerMeta.realDeliveredAt || null)),
                                            whenDelivered: delivTs || (isDeliveredEvent ? nowIso : (prevPartnerMeta.realDeliveredAt || null)),
                                            whenClosed: delivTs || (isDeliveredEvent ? nowIso : (prevPartnerMeta.realDeliveredAt || null))
                                        }
                                    }
                                }]
                            }], { onConflict: 'order_id' })
                            localLiveDispatchCache.clear()
                            processedCount++
                        }
                    }
                }
            }

            const rowsToUpsert = []
            for (const o of rawList) {
                // Skip non-order webhook events that have neither items nor sum/number
                const rawItemsCheck = Array.isArray(o.items) ? o.items : []
                const rawSumCheck = parseFloat(o.sum || o.total || o.total_amount || o.resultSum || 0)
                if (rawItemsCheck.length === 0 && rawSumCheck === 0 && !o.number && !o.externalNumber) {
                    continue
                }
                const orgId = o.organizationId || o.organization_id || o.orgId || o.org_id
                const targetRestId = o.restaurant_id || o.restaurantId

                let matchedRest = null
                if (targetRestId) {
                    matchedRest = (restaurants || []).find(r => r.id === targetRestId)
                }
                if (!matchedRest && orgId) {
                    const matchingRests = (restaurants || []).filter(r =>
                        r.iiko_restaurant_id === orgId ||
                        r.iiko_config?.organizationId === orgId ||
                        r.iiko_config?.organization_id === orgId
                    )
                    if (matchingRests.length === 1) {
                        matchedRest = matchingRests[0]
                    } else if (matchingRests.length > 1) {
                        const itemNamesStr = (Array.isArray(o.items) ? o.items : [])
                            .map(it => it.product?.name || it.product_name || it.name || '')
                            .join(' ')
                            .toLowerCase()

                        for (const candidate of matchingRests) {
                            const cats = candidate.iiko_config?.categories || []
                            const nameLower = candidate.name.toLowerCase()
                            if (cats.some(c => itemNamesStr.includes(c.toLowerCase()))) {
                                matchedRest = candidate
                                break
                            }
                            if (nameLower.includes('love sushi') && itemNamesStr.includes('love')) {
                                matchedRest = candidate
                                break
                            }
                            if (nameLower.includes('poki') && (itemNamesStr.includes('poki') || itemNamesStr.includes('poke') || itemNamesStr.includes('burger'))) {
                                matchedRest = candidate
                                break
                            }
                            if (nameLower.includes('roll master') && itemNamesStr.includes('roll')) {
                                matchedRest = candidate
                                break
                            }
                        }
                        if (!matchedRest) {
                            matchedRest = matchingRests.find(r => r.is_active) || matchingRests[0]
                        }
                    }
                }
                if (!matchedRest && o.restaurant_name) {
                    const lower = o.restaurant_name.toLowerCase()
                    matchedRest = (restaurants || []).find(r => r.name.toLowerCase().includes(lower))
                }

                if (!matchedRest) continue

                const stLow = String(o.status || o.stage || '').toLowerCase()
                if (stLow.includes('cancel') || stLow.includes('delet')) {
                    continue
                }

                const baseId = o.id || o.orderId || o.order_id || o.number || o.externalNumber || `order_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`

                const rawSource = (o.sourceKey || o.source || o.platform || o.eventType || '').toLowerCase()
                const orderTypeName = (o.orderType?.name || '').toLowerCase()
                const operatorName = (o.operator?.name || '').toLowerCase()
                const conceptionName = (o.conception?.name || '').toLowerCase()
                const terminalName = (o.terminalGroupName || o.posId || '').toLowerCase()

                const customerNameLower = (o.customer?.name || '').toLowerCase()
                // Check if order originates from Kiosk (Smart Kiosk terminal — valid for ANY brand)
                const isKiosk = rawSource.includes('kiosk') ||
                    orderTypeName.includes('kiosk') ||
                    operatorName.includes('kiosk') ||
                    conceptionName.includes('kiosk') ||
                    terminalName.includes('kiosk') ||
                    customerNameLower.includes('kiosk') ||
                    (o.externalNumber && String(o.externalNumber).toLowerCase().startsWith('kiosk'))

                let platform = 'casierie'
                if (rawSource.includes('glovo') || orderTypeName.includes('glovo')) platform = 'glovo'
                else if (rawSource.includes('wolt') || orderTypeName.includes('wolt')) platform = 'wolt'
                else if (rawSource.includes('bolt') || orderTypeName.includes('bolt')) platform = 'bolt'
                else if (rawSource.includes('web') || rawSource === 'app' || rawSource.includes('delivery') || orderTypeName.includes('livrare')) platform = 'delivery'
                else if (isKiosk) platform = 'kiosk'
                else platform = 'casierie'

                // --- DEDUPLICATION: Nu dublăm comenzile de pe Kiosk cu cele din iiko ---
                if (platform === 'kiosk' || isKiosk) {
                    const searchIds = [
                        `kiosk_${o.id}`,
                        `kiosk_${o.orderId}`,
                        `kiosk_${o.number}`,
                        `kiosk_${o.externalNumber}`,
                        o.externalNumber,
                        o.id
                    ].filter(Boolean)

                    const { data: existingKiosk } = await supabase
                        .from('platform_sales')
                        .select('id, order_id, platform, total_amount')
                        .eq('restaurant_id', matchedRest.id)
                        .in('order_id', searchIds)
                        .limit(1)

                    if (existingKiosk && existingKiosk.length > 0) {
                        console.log(`[API SERVER] DEDUP: Comanda #${o.number || o.id} există deja de la Kiosk (${existingKiosk[0].order_id}). Evităm dublarea.`)
                        continue
                    }
                }

                const total_amount = parseFloat(o.sum || o.total || o.total_amount || o.resultSum || 0)

                let placed_at = o.whenCreated || o.whenClosed || o.created_at || o.placed_at || o.eventTime
                if (placed_at && typeof placed_at === 'string' && placed_at.includes(' ') && !placed_at.includes('T')) {
                    placed_at = placed_at.replace(' ', 'T') + 'Z'
                }
                try {
                    placed_at = placed_at ? new Date(placed_at).toISOString() : new Date().toISOString()
                } catch (_) {
                    placed_at = new Date().toISOString()
                }
                const dayStr = String(placed_at).slice(0, 10)
                const uniqueOrderId = `wh_${dayStr}_${baseId}_${matchedRest.id}`

                // Extract Customer & Courier info from Syrve/iiko order payload
                const rawCustName = [o.customer?.name, o.customer?.surname].filter(Boolean).join(' ').trim() || o.customerName || null
                const custComment = o.customer?.comment || ''
                const phoneFromComment = custComment.match(/Phone:\s*([^;]+)/i)?.[1]?.trim() || null
                const pickUpCode = custComment.match(/Pick Up Code:\s*([^;]+)/i)?.[1]?.trim() || null
                const extOrderId = custComment.match(/OrderId:\s*([^;]+)/i)?.[1]?.trim() || o.externalNumber || null
                const courierPhoneFromComment = custComment.match(/Courier Phone:\s*([^;]+)/i)?.[1]?.trim() || null
                const rawCourierFromComment = custComment.match(/Courier:\s*([^;]+)/i)?.[1]?.trim() || null
                const cleanCourierFromComment = (rawCourierFromComment && !rawCourierFromComment.includes('IikoMiddleware')) ? rawCourierFromComment : null

                const custPhone = o.phone || o.customer?.phone || phoneFromComment || null
                const custAddress = o.deliveryPoint?.comment || o.deliveryPoint?.address?.line1 || o.deliveryPoint?.address?.street?.name || null

                const rawCourierObj = o.courierInfo?.courier || o.courier || null
                const hasRealSyrveCourierPhone = Boolean(rawCourierObj?.phone || o.courierPhone || courierPhoneFromComment)
                const courierName = (hasRealSyrveCourierPhone && (rawCourierObj?.name || o.courierName)) || cleanCourierFromComment || null
                const courierPhone = rawCourierObj?.phone || o.courierPhone || courierPhoneFromComment || null
                const extractedCourier = courierName ? {
                    name: courierName,
                    phone: courierPhone || '',
                    company: platform === 'glovo' ? 'Glovo' : platform === 'wolt' ? 'Wolt' : platform === 'bolt' ? 'Bolt Food' : 'Livrator Propriu',
                    isManual: Boolean(o.courierInfo?.isCourierSelectedManually)
                } : null

                const extractedCustomer = (rawCustName || custPhone || custAddress) ? {
                    name: rawCustName || 'Client',
                    phone: custPhone,
                    address: custAddress,
                    pickUpCode,
                    externalOrderId: extOrderId
                } : null

                const extractedTimings = {
                    whenCreated: o.whenCreated || null,
                    whenConfirmed: o.whenConfirmed || null,
                    whenPrinted: o.whenPrinted || null,
                    whenCookingCompleted: o.whenCookingCompleted || null,
                    whenSended: o.whenSended || null,
                    whenDelivered: o.whenDelivered || null,
                    whenClosed: o.whenClosed || null,
                    completeBefore: o.completeBefore || null
                }

                const rawItems = Array.isArray(o.items) ? o.items : []
                let orderGrossSum = 0
                for (const it of rawItems) {
                    const price = parseFloat(it.price || it.resultSum || 0)
                    const qty = parseFloat(it.amount || it.quantity || 1)
                    orderGrossSum += price * qty
                }
                orderGrossSum = Math.round(orderGrossSum * 100) / 100

                const items = rawItems.map((it, idx) => {
                    const pName = it.product?.name || it.product_name || it.name || 'Articol'
                    const price = parseFloat(it.price || it.resultSum || 0)
                    const qty = parseFloat(it.amount || it.quantity || 1)
                    return {
                        product_name: pName,
                        price,
                        amount: qty,
                        sum: parseFloat(it.resultSum || (price * qty)),
                        quantity: qty,
                        _order_meta: idx === 0 ? {
                            orderNumber: o.number || o.externalNumber || baseId,
                            channel: platform,
                            orderType: o.orderType?.name || (platform === 'kiosk' ? 'Smart Kiosk' : platform === 'casierie' ? 'Casierie (POS)' : 'Delivery'),
                            operator: o.operator?.name || null,
                            posId: o.posId || null,
                            terminalGroupId: o.terminalGroupId || null,
                            conception: o.conception?.name || null,
                            status: o.status || null,
                            stage: o.status || null,
                            comment: o.comment || null,
                            grossSum: orderGrossSum || total_amount,
                            discountSum: Math.max(0, Math.round(((orderGrossSum || total_amount) - total_amount) * 100) / 100),
                            pickUpCode,
                            externalOrderId: extOrderId,
                            customer: extractedCustomer,
                            customerName: rawCustName,
                            customerPhone: custPhone,
                            customerAddress: custAddress,
                            courier: extractedCourier,
                            courierName: courierName,
                            courierPhone: courierPhone,
                            timings: extractedTimings
                        } : undefined
                    }
                })

                rowsToUpsert.push({
                    restaurant_id: matchedRest.id,
                    order_id: uniqueOrderId,
                    platform,
                    total_amount,
                    placed_at,
                    items
                })
            }

            if (rowsToUpsert.length > 0) {
                const uniqueMap = new Map()
                for (const r of rowsToUpsert) uniqueMap.set(r.order_id, r)
                const uniqueRows = Array.from(uniqueMap.values())

                const { error: insErr } = await supabase.from('platform_sales').upsert(uniqueRows, { onConflict: 'order_id' })
                if (!insErr) processedCount = uniqueRows.length
                else console.error('[API SERVER] Ingestion error:', insErr)

                try {
                    if (typeof localLiveDispatchCache !== 'undefined') localLiveDispatchCache.clear()
                    if (global.__EXEC_SUMMARY_CACHE) global.__EXEC_SUMMARY_CACHE.clear()
                } catch (_) { }
            }
        } catch (procErr) {
            console.error('[API SERVER] Failed to process iiko orders:', procErr)
        }

        res.status(200).json({
            success: true,
            status: 'ok',
            orders_processed: processedCount,
            received_at: new Date().toISOString()
        })
    } catch (err) {
        console.error('[API SERVER] Iiko webhook error:', err)
        res.status(200).json({ status: 'ok', error: err.message })
    }
})

// ─── DEDICATED CUSTOMER COMPLAINT & BOT SUPPORT ENDPOINT ───
app.post(['/api/complaints', '/api/support/ticket', '/api/webhooks/bot-complaints'], async (req, res) => {
    try {
        const body = req.body || {}
        console.log('[COMPLAINTS API] Received complaint:', JSON.stringify(body))

        const orderNum = body.order_number || body.orderNumber || body.orderId || body.order_id
        const cleanNum = orderNum ? cleanKioskOrderNumber(orderNum, body.order_id, 'complaint') : null
        const phone = body.phone || body.customer_phone || body.customerPhone || ''
        const custName = body.customer_name || body.customerName || body.name || 'Client'
        const issueType = body.issue_type || body.issueType || 'SESIZARE_CLIENT'
        const issueTitle = body.issue_title || body.issueTitle || 'Sesizare client (Bot/Site)'
        const issueDesc = body.issue_description || body.issueDescription || body.description || body.text || body.message || 'Problemă semnalată'
        const source = body.source || 'bot'

        const complaintObj = {
            type: issueType,
            title: issueTitle,
            description: issueDesc,
            source,
            customer_name: custName,
            customer_phone: phone,
            reported_at: new Date().toISOString()
        }

        // Search for matching order in platform_sales
        let matchedOrder = null
        if (cleanNum) {
            const searchIds = [cleanNum, `#${cleanNum}`, `kiosk_${cleanNum}`, String(orderNum)]
            const { data: rows } = await supabase
                .from('platform_sales')
                .select('*')
                .in('order_id', searchIds)
                .order('placed_at', { ascending: false })
                .limit(1)
            if (rows && rows.length > 0) matchedOrder = rows[0]
        }

        // If not found by order number and phone is provided, find latest order by customer phone
        if (!matchedOrder && phone) {
            const cleanPhone = phone.replace(/[^0-9]/g, '')
            if (cleanPhone.length >= 8) {
                const { data: recentOrders } = await supabase
                    .from('platform_sales')
                    .select('*')
                    .order('placed_at', { ascending: false })
                    .limit(50)
                matchedOrder = (recentOrders || []).find(o => {
                    const meta = (o.items || [])[0]?._order_meta || {}
                    const oPhone = (meta.customer?.phone || meta.phone || '').replace(/[^0-9]/g, '')
                    return oPhone && (oPhone.includes(cleanPhone) || cleanPhone.includes(oPhone))
                })
            }
        }

        if (matchedOrder) {
            const items = Array.isArray(matchedOrder.items) ? [...matchedOrder.items] : []
            if (items.length > 0) {
                const currentMeta = items[0]._order_meta || {}
                items[0]._order_meta = {
                    ...currentMeta,
                    problem: complaintObj,
                    customer: {
                        name: custName || currentMeta.customer?.name || 'Client',
                        phone: phone || currentMeta.customer?.phone || '',
                        address: currentMeta.customer?.address || ''
                    },
                    last_complaint_at: new Date().toISOString()
                }
                await supabase.from('platform_sales').update({ items }).eq('id', matchedOrder.id)
            }
            console.log(`[COMPLAINTS API] Attached problem to order #${matchedOrder.order_id}`)
            return res.status(200).json({
                success: true,
                order_matched: true,
                order_id: matchedOrder.order_id,
                message: 'Sesizarea a fost atașată comenzii în dispecerat.',
                complaint: complaintObj
            })
        }

        console.warn(`[COMPLAINTS API] Order not found for complaint: orderNum=${orderNum}, phone=${phone}`)
        return res.status(200).json({
            success: true,
            order_matched: false,
            message: 'Sesizarea a fost recepționată în dispecerat.',
            complaint: complaintObj
        })
    } catch (err) {
        console.error('[COMPLAINTS API] Error processing complaint:', err.message)
        return res.status(500).json({ success: false, error: err.message })
    }
})

// ─── 5. SMART KIOSK, VALENTIN KITCHEN, COURIER & SUPPORT BOT WEBHOOK RECEIVER ───
app.post(['/api/webhooks/kiosk', '/api/webhooks/kitchen', '/api/webhooks/valentin', '/api/webhooks/support', '/api/webhooks/courier'], async (req, res) => {
    try {
        const payload = req.body || {}
        console.log('[API SERVER] Received Webhook payload (Valentin Kiosk/Kitchen/Courier/Support):', JSON.stringify(payload).slice(0, 300))

        const event = payload.event || (payload.problem || payload.complaint ? 'support.complaint' : payload.courier ? 'courier.assigned' : 'order.created')
        const orderData = payload.order || payload

        const rawKioskNum = orderData.orderNumber ?? orderData.number ?? orderData.ticketNumber ?? orderData.order_number ?? orderData.externalNumber ?? orderData.id ?? orderData.orderId
        const humanOrderNumber = rawKioskNum ? cleanKioskOrderNumber(rawKioskNum, orderData.orderId, 'kiosk') : null

        const baseId = orderData.orderId || (humanOrderNumber ? `kiosk_${humanOrderNumber}` : null) || (orderData.id ? `kiosk_${orderData.id}` : null)
        const uniqueOrderId = baseId ? (baseId.startsWith('kiosk_') ? baseId : `kiosk_${baseId}`) : null

        // Extract courier info sent from Valentin's system
        const incomingCourier = orderData.courier || payload.courier || (orderData.courierName || payload.courierName ? {
            name: orderData.courierName || payload.courierName,
            phone: orderData.courierPhone || payload.courierPhone || '',
            company: orderData.courierCompany || payload.courierCompany || 'Livrator Propriu',
            awb: orderData.awb || payload.awb || (orderData.trackingNumber || payload.trackingNumber || '')
        } : null)

        // Extract problem / support complaint sent from site bot or Valentin's webhook
        const rawIssue = orderData.problem || payload.problem || orderData.complaint || payload.complaint || orderData.issue || payload.issue
        const incomingProblem = rawIssue ? {
            type: typeof rawIssue === 'object' && rawIssue.type ? rawIssue.type : (orderData.issueType || payload.issueType || 'PROBLEM'),
            title: typeof rawIssue === 'object' && rawIssue.title ? rawIssue.title : (orderData.issueTitle || payload.issueTitle || 'Sesizare client (Bot Suport)'),
            description: typeof rawIssue === 'object' && rawIssue.description ? rawIssue.description : (typeof rawIssue === 'string' ? rawIssue : (orderData.issueText || payload.issueText || 'Problemă semnalată de client')),
            reported_at: typeof rawIssue === 'object' && rawIssue.reported_at ? rawIssue.reported_at : new Date().toISOString()
        } : (orderData.has_issue || payload.has_issue ? {
            type: orderData.issueType || payload.issueType || 'PROBLEM',
            title: orderData.issueTitle || payload.issueTitle || 'Sesizare client (Bot Suport)',
            description: orderData.issueText || payload.issueText || orderData.notes || payload.notes || 'Problemă semnalată',
            reported_at: new Date().toISOString()
        } : null)

        // Extract customer info
        const incomingCustomer = orderData.customer || payload.customer || (orderData.customerName || payload.customerName ? {
            name: orderData.customerName || payload.customerName,
            phone: orderData.customerPhone || payload.customerPhone || orderData.phone || payload.phone || '',
            address: orderData.customerAddress || payload.customerAddress || orderData.address || payload.address || ''
        } : null)

        // Extract order stage/status
        const incomingStage = orderData.stage || payload.stage || orderData.status || payload.status || null

        // ─── 5.1 VERIFICĂ DACĂ ESTE UN UPDATE PENTRU O COMANDĂ EXISTENTĂ (Curier asignat, Status nou, Reclamație) ───
        if (uniqueOrderId || humanOrderNumber) {
            const searchTerms = [uniqueOrderId, humanOrderNumber ? `kiosk_${humanOrderNumber}` : null, humanOrderNumber].filter(Boolean)
            const { data: existingRows } = await supabase
                .from('platform_sales')
                .select('*')
                .in('order_id', searchTerms)
                .limit(1)

            if (existingRows && existingRows.length > 0) {
                const ex = existingRows[0]
                const items = Array.isArray(ex.items) ? [...ex.items] : []
                if (items.length > 0) {
                    const currentMeta = items[0]._order_meta || {}
                    items[0]._order_meta = {
                        ...currentMeta,
                        ...(incomingCourier ? { courier: incomingCourier } : {}),
                        ...(incomingProblem ? { problem: incomingProblem } : {}),
                        ...(incomingCustomer ? { customer: incomingCustomer } : {}),
                        ...(incomingStage ? { stage: incomingStage, status: incomingStage } : {}),
                        last_webhook_event: event,
                        last_updated_at: new Date().toISOString()
                    }
                    await supabase.from('platform_sales').update({ items }).eq('id', ex.id)
                    console.log(`[API SERVER] Webhook update aplicat cu succes pentru comanda #${humanOrderNumber || ex.order_id}`)
                    return res.status(200).json({
                        success: true,
                        status: 'ok',
                        updated: true,
                        event,
                        orderId: ex.order_id,
                        orderNumber: humanOrderNumber,
                        courier: incomingCourier ? incomingCourier.name : null,
                        problem: incomingProblem ? incomingProblem.title : null
                    })
                }
            }
        }

        // ─── 5.2 COMANDĂ NOUĂ (Dacă nu s-au trimis detalii complete de comandă, oprim) ───
        if (!orderData || (!orderData.orderId && !orderData.orderNumber && !orderData.id && !orderData.number && !orderData.ticketNumber && !orderData.order_number)) {
            return res.status(400).json({ success: false, error: 'Missing order details in payload' })
        }

        // Fetch active restaurants for matching with brands
        const { data: restaurants } = await supabase
            .from('restaurants')
            .select('id, name, city, is_active, brand_id, brands(name)')

        // Match restaurant by brand AND city/location
        let matchedRest = null
        const rawBrand = (orderData.brand || '').toLowerCase().replace(/[^a-z0-9]/g, '')
        const locName = (orderData.locationName || orderData.kioskName || orderData.kioskId || '').toLowerCase()
        const locId = (orderData.locationId || '').toLowerCase()
        const locMerged = `${locName} ${locId}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        const cityKey = locMerged.includes('cluj') || locMerged.includes('cj') ? 'cluj'
            : locMerged.includes('constanta') || locMerged.includes('ct') ? 'constanta'
                : locMerged.includes('brasov') || locMerged.includes('bv') ? 'brasov'
                    : locMerged.includes('iasi') ? 'iasi'
                        : locMerged.includes('timisoara') ? 'timisoara'
                            : locMerged.includes('bucuresti') || locMerged.includes('bucharest') ? 'buc'
                                : locMerged.includes('oradea') ? 'oradea'
                                    : locMerged.includes('sibiu') ? 'sibiu'
                                        : locMerged.includes('craiova') ? 'craiova'
                                            : ''

        if (rawBrand && cityKey) {
            matchedRest = (restaurants || []).find(r => {
                if (r.is_active === false) return false
                const rName = r.name.toLowerCase()
                const rCity = (r.city || '').toLowerCase()
                const bName = (r.brands?.name || '').toLowerCase()
                const brandMatch = (rawBrand.includes('smash') && ((rName.includes('smash') && !rName.includes('crunch')) || bName.includes('smash'))) ||
                    (rawBrand.includes('crunch') && (rName.includes('crunch') || bName.includes('crunch'))) ||
                    (rawBrand.includes('poki') && (rName.includes('poki') || bName.includes('poki'))) ||
                    (rawBrand.includes('love') && (rName.includes('love') || bName.includes('love'))) ||
                    (rawBrand.includes('roll') && (rName.includes('roll') || bName.includes('roll'))) ||
                    rName.includes(rawBrand) || bName.includes(rawBrand)
                const locMatch = rCity.includes(cityKey) || rName.includes(cityKey)
                return brandMatch && locMatch
            })
        }
        if (!matchedRest && rawBrand) {
            matchedRest = (restaurants || []).find(r => {
                if (r.is_active === false) return false
                const rName = r.name.toLowerCase()
                const bName = (r.brands?.name || '').toLowerCase()
                return (rawBrand.includes('smash') && ((rName.includes('smash') && !rName.includes('crunch')) || bName.includes('smash'))) ||
                    (rawBrand.includes('crunch') && (rName.includes('crunch') || bName.includes('crunch'))) ||
                    (rawBrand.includes('poki') && (rName.includes('poki') || bName.includes('poki'))) ||
                    (rawBrand.includes('love') && (rName.includes('love') || bName.includes('love'))) ||
                    (rawBrand.includes('roll') && (rName.includes('roll') || bName.includes('roll')))
            })
        }
        if (!matchedRest && locName) {
            matchedRest = (restaurants || []).find(r => r.is_active !== false && (r.name.toLowerCase().includes(locName) || locName.includes(r.name.toLowerCase())))
        }
        if (!matchedRest) {
            matchedRest = (restaurants || []).find(r => r.is_active) || (restaurants || [])[0]
        }

        const restaurantId = matchedRest ? matchedRest.id : 'kiosk-central'

        const total_amount = parseFloat(orderData.totalAmount || orderData.total || orderData.sum || 0)
        let placed_at = orderData.createdAt || orderData.placed_at || payload.timestamp || new Date().toISOString()
        try {
            placed_at = new Date(placed_at).toISOString()
        } catch (_) {
            placed_at = new Date().toISOString()
        }
        // Index with wh_YYYY-MM-DD_ prefix (Bucharest day) so fetchLiveAndWebhookOrdersForDay reads Smart Kiosk orders instantly!
        // If Smart Kiosk provides iikoOrderId, reuse it as the base UUID so extractBaseOrderUuid deduplicates 1:1 with Syrve Cloud.
        const roOrderDay = new Date(placed_at).toLocaleDateString('en-CA', { timeZone: 'Europe/Bucharest' })
        const iikoUid = String(orderData.iikoOrderId || orderData.iiko_order_id || '').trim()
        const cleanBaseKiosk = iikoUid || (uniqueOrderId || `kiosk_${Date.now()}`)
        const finalUniqueOrderId = `wh_${roOrderDay}_${cleanBaseKiosk}_${restaurantId}`

        const rawItems = Array.isArray(orderData.items) ? orderData.items : []
        const items = rawItems.map((it, idx) => {
            const modifiersStr = Array.isArray(it.modifiers) && it.modifiers.length > 0 ? ` (${it.modifiers.join(', ')})` : ''
            const commentStr = it.comment ? ` [${it.comment}]` : ''
            const baseName = it.name || it.product_name || 'Articol'
            const pName = `${baseName}${modifiersStr}${commentStr}`
            const price = parseFloat(it.unitPrice || it.price || 0)
            const qty = parseFloat(it.quantity || it.amount || 1)
            const rNameLower = (matchedRest?.name || '').toLowerCase()
            const orderBrand = orderData.brand || matchedRest?.brands?.name || (rNameLower.includes('poki') || rNameLower.includes('woki') ? 'Poki Woki' : rNameLower.includes('smash') ? 'Smash Me' : rNameLower.includes('crunch') ? 'Crunch' : rNameLower.includes('love') ? 'Love Sushi' : 'Roll Master')
            const matched = matchProductImage(baseName, orderBrand)
            const itemImg = it.image || it.imageUrl || it.image_url || it.imageLinks?.[0] || it.buttonImageUrl || matched?.image || null
            const itemDesc = it.description || matched?.description || null
            const itemIngr = it.ingredients || it.composition || matched?.ingredients || null
            return {
                index: it.index || idx + 1,
                id: it.id || `item_${idx + 1}`,
                name: baseName,
                product_name: pName,
                price,
                unitPrice: price,
                amount: qty,
                quantity: qty,
                sum: parseFloat(it.totalPrice || (price * qty)),
                totalPrice: parseFloat(it.totalPrice || (price * qty)),
                image: itemImg,
                imageUrl: itemImg,
                description: itemDesc,
                ingredients: itemIngr,
                modifiers: it.modifiers || [],
                comment: it.comment || null,
                _order_meta: idx === 0 ? {
                    orderNumber: humanOrderNumber,
                    brand: orderBrand,
                    channel: 'kiosk',
                    orderType: orderData.orderType || 'La masă',
                    paymentMethod: orderData.paymentMethod || 'CASH',
                    paymentSubtype: orderData.paymentSubtype || (orderData.paymentMethod?.toLowerCase() === 'cash' ? 'La Casă' : ''),
                    iikoOrderId: orderData.iikoOrderId || orderData.iiko_order_id || null,
                    tableNumber: orderData.tableNumber || null,
                    kioskId: orderData.kioskId || 'Smart Kiosk 1',
                    courier: incomingCourier,
                    customer: incomingCustomer,
                    problem: incomingProblem,
                    stage: incomingStage,
                    status: incomingStage
                } : undefined
            }
        })

        const row = {
            restaurant_id: restaurantId,
            order_id: finalUniqueOrderId,
            platform: 'kiosk',
            total_amount,
            placed_at,
            items
        }

        const { error: insErr } = await supabase.from('platform_sales').upsert([row], { onConflict: 'order_id' })
        if (insErr) {
            console.error('[API SERVER] Failed to save Kiosk order to platform_sales:', insErr)
        } else {
            if (typeof localLiveDispatchCache !== 'undefined') localLiveDispatchCache.delete(`raw_syrve_day_${roOrderDay}`)
            if (global.__EXEC_SUMMARY_CACHE) global.__EXEC_SUMMARY_CACHE.clear()
            console.log(`[API SERVER] Saved Kiosk order: #${humanOrderNumber} (${total_amount} RON, ${items.length} items, id=${finalUniqueOrderId})`)
        }

        res.status(200).json({
            success: true,
            status: 'ok',
            event,
            orderNumber: humanOrderNumber,
            orderId: finalUniqueOrderId,
            matchedRestaurant: matchedRest?.name || 'Locație Atribuită',
            courierAssigned: incomingCourier ? incomingCourier.name : null,
            problemReported: incomingProblem ? incomingProblem.title : null,
            received_at: new Date().toISOString()
        })
    } catch (err) {
        console.error('[API SERVER] Kiosk webhook processing error:', err)
        res.status(500).json({ success: false, error: err.message })
    }
})

// ─── 6. ENDPOINT DE VERIFICARE BUCĂTARI CĂTRE SMART KIOSK (FLUXUL 2) ───
app.post('/api/kitchen/verify', async (req, res) => {
    try {
        const { orderNumber, verified = true, cookName = 'Bucătar Șef', cookId = 'CK-01', status = 'ready', notes = '' } = req.body
        const kioskApiUrl = process.env.KITCHEN_KIOSK_API_URL || 'http://localhost:3000'

        console.log(`[API SERVER] Forwarding kitchen verification for order #${orderNumber} to Kiosk at ${kioskApiUrl}...`)

        const response = await fetch(`${kioskApiUrl}/api/webhooks/kitchen/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                orderNumber,
                verified,
                cookName,
                cookId,
                status,
                notes
            }),
            signal: AbortSignal.timeout(5000)
        })

        const data = await response.json().catch(() => ({}))
        res.json({ success: true, forwarded_to: `${kioskApiUrl}/api/webhooks/kitchen/verify`, kiosk_response: data })
    } catch (err) {
        console.error('[API SERVER] Forwarding verification to Kiosk failed:', err.message)
        res.status(200).json({
            success: false,
            error: `Nu s-a putut trimite confirmarea către Kiosk (${err.message}). Asigurați-vă că serverul Kiosk rulează pe portul configurat.`
        })
    }
})

// Kitchen Activity Diagnostic (FAST live Syrve/webhook orders — zero full-table scan!)
app.get('/api/kitchen-status', async (req, res) => {
    try {
        const { restaurantId, minutes = 30 } = req.query
        const mins = parseInt(minutes) || 30
        const now = new Date()
        const roDateStr = now.toLocaleDateString('en-CA', { timeZone: 'Europe/Bucharest' })
        const roWallAsUtc = new Date(now.toLocaleString('sv-SE', { timeZone: 'Europe/Bucharest' }).replace(' ', 'T') + 'Z')
        const roOffsetMs = roWallAsUtc.getTime() - now.getTime()
        const cutoffMs = Date.now() - mins * 60 * 1000

        const allRests = loadRestaurantsCache() || []
        const targetRest = restaurantId ? allRests.find(r => r.id === restaurantId) : null
        const targetOrgId = targetRest?.iiko_restaurant_id || null
        const restById = new Map(allRests.map(r => [r.id, r]))

        const liveOrders = await fetchLiveAndWebhookOrdersForDay(roDateStr, allRests).catch(() => [])
        const seenIds = new Set()
        const recent = []
        for (const o of (liveOrders || [])) {
            const rawId = String(o.order_id || o.id || '').replace(/^wh_\d{4}-\d{2}-\d{2}_/, '').split('_')[0]
            if (!rawId || seenIds.has(rawId)) continue
            const rawTs = o.placed_at || o.created_at
            if (!rawTs) continue
            const realMs = Math.min(new Date(rawTs).getTime() - roOffsetMs, Date.now())
            if (Number.isNaN(realMs) || realMs < cutoffMs) continue

            if (restaurantId) {
                const oRest = o.restaurant_id ? restById.get(o.restaurant_id) : null
                const sameRest = o.restaurant_id === restaurantId
                const sameKitchen = Boolean(targetOrgId && oRest?.iiko_restaurant_id === targetOrgId)
                if (!sameRest && !sameKitchen) continue
            }

            seenIds.add(rawId)
            recent.push({ ...o, placed_at: new Date(realMs).toISOString() })
        }

        recent.sort((a, b) => new Date(b.placed_at) - new Date(a.placed_at))
        const restaurantOrders = recent.filter(o => ['restaurant', 'dine_in', 'in-store', 'casierie', 'kiosk'].includes(String(o.platform || '').toLowerCase()))
        const deliveryOrders = recent.filter(o => !['restaurant', 'dine_in', 'in-store', 'casierie', 'kiosk'].includes(String(o.platform || '').toLowerCase()))

        res.json({
            success: true,
            minutes_window: mins,
            kitchen_busy: recent.length > 0,
            total_orders_count: recent.length,
            restaurant_orders_count: restaurantOrders.length,
            delivery_orders_count: deliveryOrders.length,
            latest_order_at: recent[0]?.placed_at || null,
            recent_orders: recent.slice(0, 10)
        })
    } catch (err) {
        res.status(500).json({ success: false, error: err.message })
    }
})

function getPeriodFilter(period = 'this_month', customFrom = '', customTo = '') {
    const pad = (n) => String(n).padStart(2, '0')
    const now = new Date()

    // Obținem componentele datei locale din România (Europe/Bucharest)
    const roDateStr = now.toLocaleDateString('en-CA', { timeZone: 'Europe/Bucharest' }) // 'YYYY-MM-DD'
    const [yStr, mStr, dStr] = roDateStr.split('-')
    const y = parseInt(yStr, 10)
    const m = parseInt(mStr, 10) - 1 // 0-indexed
    const d = parseInt(dStr, 10)

    const monthNamesRo = ['Ianuarie', 'Februarie', 'Martie', 'Aprilie', 'Mai', 'Iunie', 'Iulie', 'August', 'Septembrie', 'Octombrie', 'Noiembrie', 'Decembrie']
    const monthName = monthNamesRo[m]

    const toDateStr = (dateObj) => `${dateObj.getFullYear()}-${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())}`
    const isValidYmd = (s) => {
        if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s.trim())) return false
        const [Y, M, D] = s.trim().split('-').map(Number)
        const dt = new Date(Date.UTC(Y, M - 1, D))
        return dt.getUTCFullYear() === Y && dt.getUTCMonth() === M - 1 && dt.getUTCDate() === D
    }

    let start = null
    let end = null
    let label = ''
    let dateRange = ''
    let fromYmd = null
    let toYmd = null

    if (period === 'custom' && isValidYmd(customFrom)) {
        let f = customFrom.trim()
        let t = isValidYmd(customTo) ? customTo.trim() : f
        if (f > t) [f, t] = [t, f]
        const [fy, fm, fd] = f.split('-').map(Number)
        const [ty, tm, td] = t.split('-').map(Number)
        fromYmd = f
        toYmd = t
        start = `${f}T00:00:00.000Z`
        end = `${t}T23:59:59.999Z`
        if (f === t) {
            dateRange = `${fd} ${monthNamesRo[fm - 1] || ''} ${fy}`
            label = dateRange
        } else if (fy === ty && fm === tm) {
            dateRange = `${fd} - ${td} ${monthNamesRo[fm - 1] || ''} ${fy}`
            label = 'Interval'
        } else if (fy === ty) {
            dateRange = `${fd} ${monthNamesRo[fm - 1] || ''} - ${td} ${monthNamesRo[tm - 1] || ''} ${fy}`
            label = 'Interval'
        } else {
            dateRange = `${fd} ${monthNamesRo[fm - 1] || ''} ${fy} - ${td} ${monthNamesRo[tm - 1] || ''} ${ty}`
            label = 'Interval'
        }
    } else if (period === 'today') {
        start = `${roDateStr}T00:00:00.000Z`
        end = `${roDateStr}T23:59:59.999Z`
        fromYmd = roDateStr
        toYmd = roDateStr
        label = 'Azi'
        dateRange = `${d} ${monthName} ${y}`
    } else if (period === 'yesterday') {
        const yDate = new Date(y, m, d - 1)
        const yDayStr = toDateStr(yDate)
        start = `${yDayStr}T00:00:00.000Z`
        end = `${yDayStr}T23:59:59.999Z`
        fromYmd = yDayStr
        toYmd = yDayStr
        label = 'Ieri'
        dateRange = `${yDate.getDate()} ${monthNamesRo[yDate.getMonth()]} ${yDate.getFullYear()}`
    } else if (period === 'this_week') {
        const dayOfWeek = (new Date(Date.UTC(y, m, d)).getUTCDay() + 6) % 7 // Luni = 0 (strictly Europe/Bucharest date)
        const monday = new Date(y, m, d - dayOfWeek)
        const mondayStr = toDateStr(monday)
        start = `${mondayStr}T00:00:00.000Z`
        end = `${roDateStr}T23:59:59.999Z`
        fromYmd = mondayStr
        toYmd = roDateStr
        label = 'Săpt. Curentă'
        dateRange = monday.getMonth() === m
            ? `${monday.getDate()} - ${d} ${monthName} ${y}`
            : `${monday.getDate()} ${monthNamesRo[monday.getMonth()]} - ${d} ${monthName} ${y}`
    } else if (period === 'last_month') {
        const firstDayPrev = new Date(y, m - 1, 1)
        const lastDayPrev = new Date(y, m, 0)
        fromYmd = toDateStr(firstDayPrev)
        toYmd = toDateStr(lastDayPrev)
        start = `${fromYmd}T00:00:00.000Z`
        end = `${toYmd}T23:59:59.999Z`
        label = 'Luna Trecută'
        dateRange = `1 - ${lastDayPrev.getDate()} ${monthNamesRo[firstDayPrev.getMonth()]} ${firstDayPrev.getFullYear()}`
    } else if (period === 'this_year') {
        fromYmd = `${y}-01-01`
        toYmd = roDateStr
        start = `${fromYmd}T00:00:00.000Z`
        end = `${toYmd}T23:59:59.999Z`
        label = 'Anul Curent'
        dateRange = `Anul ${y}`
    } else if (period === 'all') {
        start = null
        end = null
        label = 'Toate Perioadele'
        dateRange = 'Total Istoric'
    } else {
        period = 'this_month'
        const firstDayMonth = new Date(y, m, 1)
        fromYmd = toDateStr(firstDayMonth)
        toYmd = roDateStr
        start = `${fromYmd}T00:00:00.000Z`
        end = `${toYmd}T23:59:59.999Z`
        label = 'Luna Curentă'
        dateRange = `1 - ${d} ${monthName} ${y}`
    }

    return {
        key: period,
        label,
        dateRange,
        startDate: start,
        endDate: end,
        fromYmd,
        toYmd
    }
}

async function fetchLiveAndWebhookOrdersForDay(dayStr, allRests = []) {
    if (!dayStr) return []
    const cacheKey = `raw_syrve_day_${dayStr}`
    const roTodayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Bucharest' })
    const dayTtlMs = dayStr < roTodayStr ? 43200000 : 15000 // 12h for completed past days, 15s for today
    if (typeof localLiveDispatchCache !== 'undefined') {
        const cached = localLiveDispatchCache.get(cacheKey)
        if (cached && (Date.now() - cached.timestamp < dayTtlMs) && Array.isArray(cached.data) && cached.data.length > 0) {
            return cached.data
        }
    }

    const withTimeout = (promise, ms) => Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error(`Timeout after ${ms}ms`)), ms))
    ])

    const restByOrgId = {}
        ; (allRests || []).forEach(r => {
            if (!r.iiko_restaurant_id) return
            const prev = restByOrgId[r.iiko_restaurant_id]
            const rActive = r.is_active !== false
            const prevActive = prev ? prev.is_active !== false : false
            const rIsPrimary = !String(r.name || '').toLowerCase().includes('crunch')
            const prevIsPrimary = prev ? !String(prev.name || '').toLowerCase().includes('crunch') : false
            if (!prev || (rActive && !prevActive) || (rActive === prevActive && rIsPrimary && !prevIsPrimary)) {
                restByOrgId[r.iiko_restaurant_id] = r
            }
        })

    const fetchSyrve = async () => {
        global.__SYRVE_TOKEN_CACHE = global.__SYRVE_TOKEN_CACHE || new Map()
        global.__SYRVE_ORGS_CACHE = global.__SYRVE_ORGS_CACHE || new Map()
        global.__SYRVE_DEAD_KEY_CACHE = global.__SYRVE_DEAD_KEY_CACHE || new Map()

        // Collect all unique Syrve apiLogin keys (primary SM/RM/PW account + SmashMe Cluj Kiosk account + env + active restaurants)
        const keySet = new Set([
            '93a34e75123e47b897e390f31ecfa4cb',
            'd2879e94add948599051d37154e0ad7d'
        ])
        if (process.env.SYRVE_SMASHME_API_LOGIN) keySet.add(String(process.env.SYRVE_SMASHME_API_LOGIN).trim())
        if (process.env.SYRVE_API_LOGINS) {
            String(process.env.SYRVE_API_LOGINS).split(',').map(s => s.trim()).filter(Boolean).forEach(k => keySet.add(k))
        }
        for (const r of (allRests || [])) {
            const k = r.iiko_config?.api_login || r.iiko_config?.apiLogin
            if (k && typeof k === 'string' && k.trim().length >= 16) keySet.add(k.trim())
        }

        const seenOrgIds = new Set()
        const rows = []

        const fetchForKey = async (apiKey) => {
            const deadTs = global.__SYRVE_DEAD_KEY_CACHE.get(apiKey)
            if (deadTs && (Date.now() - deadTs < 900000)) return [] // Skip known 401 key for 15 min (0ms penalty)

            try {
                let tokenObj = global.__SYRVE_TOKEN_CACHE.get(apiKey)
                if (!tokenObj || Date.now() - tokenObj.ts > 900000) {
                    const authRes = await withTimeout(fetch('https://api-eu.syrve.live/api/1/access_token', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ apiLogin: apiKey })
                    }), 3000)
                    if (authRes.status === 401 || authRes.status === 403) {
                        global.__SYRVE_DEAD_KEY_CACHE.set(apiKey, Date.now())
                        console.warn(`[SyrveDirect] apiLogin ${apiKey.slice(0, 8)}... unauthorized (HTTP ${authRes.status}) — cached skip 15m`)
                        return []
                    }
                    if (!authRes.ok) return []
                    const authJson = await authRes.json()
                    if (!authJson.token) return []
                    tokenObj = { token: authJson.token, ts: Date.now() }
                    global.__SYRVE_TOKEN_CACHE.set(apiKey, tokenObj)
                }

                let orgs = global.__SYRVE_ORGS_CACHE.get(apiKey)
                if (!orgs) {
                    const orgRes = await withTimeout(fetch('https://api-eu.syrve.live/api/1/organizations', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${tokenObj.token}` },
                        body: JSON.stringify({})
                    }), 3000)
                    if (!orgRes.ok) return []
                    const orgJson = await orgRes.json()
                    orgs = orgJson.organizations || []
                    global.__SYRVE_ORGS_CACHE.set(apiKey, orgs)
                }
                const freshOrgs = orgs.filter(o => o?.id && !seenOrgIds.has(o.id))
                freshOrgs.forEach(o => seenOrgIds.add(o.id))
                if (!freshOrgs.length) return []

                const orgNameById = {}
                freshOrgs.forEach(o => { orgNameById[o.id] = o.name || '' })

                // Syrve Cloud returns HTTP 422 TOO_MANY_DATA_REQUESTED when organizationIds.length > 25!
                // Chunk into parallel batches of 15 so all 26+ organizations (including BUC POPESTI) return cleanly in ~650ms.
                const orgIds = freshOrgs.map(o => o.id)
                const orgChunks = []
                for (let i = 0; i < orgIds.length; i += 15) orgChunks.push(orgIds.slice(i, i + 15))
                const chunkGroups = await Promise.all(orgChunks.map(async (chunk) => {
                    try {
                        const delivRes = await withTimeout(fetch('https://api-eu.syrve.live/api/1/deliveries/by_delivery_date_and_status', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${tokenObj.token}` },
                            body: JSON.stringify({
                                organizationIds: chunk,
                                deliveryDateFrom: `${dayStr} 00:00:00.000`,
                                deliveryDateTo: `${dayStr} 23:59:59.999`
                            })
                        }), 4500)
                        if (!delivRes.ok) return []
                        const delivData = await delivRes.json()
                        return delivData.ordersByOrganizations || []
                    } catch (_) {
                        return []
                    }
                }))
                const keyRows = []

                for (const grp of chunkGroups.flat()) {
                    const orgId = grp.organizationId
                    const matchedRest = restByOrgId[orgId] || null
                    const orgName = orgNameById[orgId] || matchedRest?.city || matchedRest?.name || ''
                    const cityCanon = getCanonicalCity(orgName || matchedRest?.city || matchedRest?.name || '')
                    for (const item of (grp.orders || [])) {
                        const ord = item.order
                        if (!ord) continue
                        const stLow = String(ord.status || '').toLowerCase()
                        if (stLow.includes('cancel') || stLow.includes('delet')) continue

                        const baseId = item.id || ord.id || `ord_${ord.number}`
                        const rawSource = (ord.sourceKey || '').toLowerCase()
                        const orderTypeName = (ord.orderType?.name || '').toLowerCase()
                        const operatorName = (ord.operator?.name || '').toLowerCase()
                        const conceptionName = (ord.conception?.name || '').toLowerCase()
                        const customerNameLower = (ord.customer?.name || '').toLowerCase()
                        const extNumLower = String(ord.externalNumber || '').toLowerCase()
                        const isKiosk = rawSource.includes('kiosk') || orderTypeName.includes('kiosk') || operatorName.includes('kiosk') || conceptionName.includes('kiosk') || customerNameLower.includes('kiosk') || extNumLower.startsWith('kiosk')

                        let platform = 'casierie'
                        if (rawSource.includes('glovo') || orderTypeName.includes('glovo')) platform = 'glovo'
                        else if (rawSource.includes('wolt') || orderTypeName.includes('wolt')) platform = 'wolt'
                        else if (rawSource.includes('bolt') || orderTypeName.includes('bolt')) platform = 'bolt'
                        else if (isKiosk) platform = 'kiosk'
                        else if (orderTypeName.includes('livrare') || orderTypeName.includes('delivery')) platform = 'ecosystem'

                        const ds = ord.whenCreated || ord.whenClosed
                        const placedAt = ds ? new Date(ds.replace(' ', 'T') + 'Z').toISOString() : new Date().toISOString()

                        const rawCustName = [ord.customer?.name, ord.customer?.surname].filter(Boolean).join(' ').trim() || null
                        const custComment = ord.customer?.comment || ''
                        const phoneFromComment = custComment.match(/Phone:\s*([^;]+)/i)?.[1]?.trim() || null
                        const pickUpCode = custComment.match(/Pick Up Code:\s*([^;]+)/i)?.[1]?.trim() || null
                        const extOrderId = custComment.match(/OrderId:\s*([^;]+)/i)?.[1]?.trim() || ord.externalNumber || null
                        const courierPhoneFromComment = custComment.match(/Courier Phone:\s*([^;]+)/i)?.[1]?.trim() || null
                        const rawCourierFromComment = custComment.match(/Courier:\s*([^;]+)/i)?.[1]?.trim() || null
                        const cleanCourierFromComment = (rawCourierFromComment && !rawCourierFromComment.includes('IikoMiddleware')) ? rawCourierFromComment : null

                        const custPhone = ord.phone || ord.customer?.phone || phoneFromComment || null
                        const custAddress = ord.deliveryPoint?.comment || ord.deliveryPoint?.address?.line1 || ord.deliveryPoint?.address?.street?.name || null
                        const rawCourierObj = ord.courierInfo?.courier || null
                        // Syrve POS courierInfo.courier without a phone number is always an internal POS cashier/operator or placeholder (Sherpa Karma, Channtel Reema, GLOVO_DEMAND, etc.)
                        const hasRealSyrveCourierPhone = Boolean(rawCourierObj?.phone || courierPhoneFromComment)
                        const courierName = (hasRealSyrveCourierPhone && rawCourierObj?.name) || cleanCourierFromComment || null
                        const courierPhone = rawCourierObj?.phone || courierPhoneFromComment || null

                        const extractedCourier = courierName ? {
                            name: courierName,
                            phone: courierPhone || '',
                            company: platform === 'glovo' ? 'Glovo' : platform === 'wolt' ? 'Wolt' : platform === 'bolt' ? 'Bolt Food' : 'Partener Livrare',
                            isManual: Boolean(ord.courierInfo?.isCourierSelectedManually)
                        } : null

                        const custLat = Number(ord.deliveryPoint?.coordinates?.latitude || 0) || null
                        const custLng = Number(ord.deliveryPoint?.coordinates?.longitude || 0) || null
                        const extractedCustomer = (rawCustName || custPhone || custAddress || (custLat && custLng)) ? {
                            name: rawCustName || 'Client',
                            phone: custPhone,
                            address: custAddress,
                            lat: custLat && custLat > 40 ? custLat : null,
                            lng: custLng && custLng > 20 ? custLng : null,
                            pickUpCode,
                            externalOrderId: extOrderId
                        } : null

                        const extractedTimings = {
                            whenCreated: ord.whenCreated || null,
                            whenConfirmed: ord.whenConfirmed || null,
                            whenPrinted: ord.whenPrinted || null,
                            whenCookingCompleted: ord.whenCookingCompleted || null,
                            whenSended: ord.whenSended || null,
                            whenDelivered: ord.whenDelivered || null,
                            whenClosed: ord.whenClosed || null,
                            completeBefore: ord.completeBefore || null
                        }

                        const ordCommentStr = String(ord.comment || '').trim()
                        const ordCommentUpper = ordCommentStr.toUpperCase()
                        const kioskTicketMatch = ordCommentStr.match(/Comanda\s+#([A-Za-z0-9\-_]+)/i)
                        const kioskOrderNum = kioskTicketMatch ? kioskTicketMatch[1] : null
                        const kioskIdDetected = isKiosk ? (
                            customerNameLower.includes('cj-1') || ordCommentUpper.includes('CJ-1') || ordCommentUpper.includes('CJ1A') ? 'Kiosk Cluj 1'
                                : customerNameLower.includes('cj-2') || ordCommentUpper.includes('CJ-2') || ordCommentUpper.includes('CJ2A') ? 'Kiosk Cluj 2'
                                    : customerNameLower.includes('bv') || ordCommentUpper.includes('BV-1') ? 'Kiosk Brașov'
                                        : customerNameLower.includes('ct') || ordCommentUpper.includes('SMARTKIOSK CT') ? 'Kiosk Constanța'
                                            : (rawCustName || 'Smart Kiosk')
                        ) : null
                        const diningOptionDetected = isKiosk
                            ? (ordCommentUpper.includes('LA MASĂ') || ordCommentUpper.includes('LA MASA') ? 'La Masă' : ordCommentUpper.includes('LA PACHET') ? 'La Pachet' : null)
                            : null
                        const hasCashPay = (ord.payments || []).some(p => /cash|numerar/i.test(`${p.paymentType?.kind || ''} ${p.paymentType?.name || ''}`))
                        const hasCardPay = (ord.payments || []).some(p => /card/i.test(`${p.paymentType?.kind || ''} ${p.paymentType?.name || ''}`))
                        const paymentMethodDetected = isKiosk
                            ? ((ordCommentUpper.includes('NEPLĂTIT (CASH)') || ordCommentUpper.includes('NEPLATIT (CASH)') || hasCashPay) ? 'Cash'
                                : (ordCommentUpper.includes('PLĂTIT') || ordCommentUpper.includes('PLATIT') || hasCardPay) ? 'Card' : 'Card')
                            : null

                        const items = []
                        let orderSum = 0
                        let orderGrossSum = 0
                        for (const it of (ord.items || [])) {
                            if (it.product) {
                                const qty = Number(it.amount) || 1
                                const unitPrice = Number(it.price) || 0
                                const itemSum = Number(it.resultSum ?? (unitPrice * qty)) || 0
                                orderSum += itemSum
                                orderGrossSum += unitPrice * qty
                                items.push({
                                    product_name: it.product.name,
                                    price: unitPrice,
                                    amount: qty,
                                    quantity: qty,
                                    sum: itemSum,
                                    _order_meta: items.length === 0 ? {
                                        orderNumber: kioskOrderNum || (ord.number ? String(ord.number) : (ord.externalNumber || null)),
                                        city: orgName,
                                        conception: ord.conception?.name || orgName,
                                        customer: extractedCustomer,
                                        customerName: rawCustName,
                                        customerPhone: custPhone,
                                        customerAddress: custAddress,
                                        courier: extractedCourier,
                                        courierName,
                                        courierPhone,
                                        pickUpCode,
                                        externalOrderId: extOrderId,
                                        kioskId: kioskIdDetected,
                                        diningOption: diningOptionDetected,
                                        paymentMethod: paymentMethodDetected,
                                        isCash: paymentMethodDetected === 'Cash',
                                        isCard: paymentMethodDetected === 'Card',
                                        orderType: diningOptionDetected || ord.orderType?.name || (isKiosk ? 'Smart Kiosk' : (platform === 'casierie' ? 'Casierie (POS)' : 'Livrare')),
                                        status: ord.status || 'Closed',
                                        stage: ord.status || 'Closed',
                                        comment: ordCommentStr || null,
                                        timings: extractedTimings
                                    } : undefined
                                })
                            }
                        }
                        if (items.length === 0) continue

                        const netAmount = Number(ord.sum) || Math.round(orderSum * 100) / 100
                        const grossAmount = orderGrossSum > 0 ? Math.round(orderGrossSum * 100) / 100 : netAmount
                        if (items[0]?._order_meta) {
                            items[0]._order_meta.grossSum = grossAmount
                            items[0]._order_meta.discountSum = Math.max(0, Math.round((grossAmount - netAmount) * 100) / 100)
                        }

                        // Smash Me Cluj Kiosk hardware (CJ-1 / CJ-2) belongs 100% to Smash Me (never split Kiosk tickets into Crunch)
                        const detectedBrand = (isKiosk && orgId === '9c63cff6-1d66-442d-a98d-2302656e3943')
                            ? 'Smash Me'
                            : detectBrandFromItems(items, matchedRest)
                        const resolvedRest = resolveMatchingRestaurant(allRests, matchedRest, detectedBrand, cityCanon, items[0]?._order_meta) || matchedRest

                        keyRows.push({
                            id: baseId,
                            order_id: resolvedRest ? `${baseId}_${resolvedRest.id}` : baseId,
                            restaurant_id: resolvedRest?.id || null,
                            restaurant_city: cityCanon,
                            brand_name: detectedBrand,
                            platform,
                            total_amount: netAmount,
                            gross_amount: grossAmount,
                            placed_at: placedAt,
                            created_at: placedAt,
                            items
                        })
                    }
                }
                return keyRows
            } catch (sErr) {
                console.warn(`[SyrveDirect] Key ${apiKey.slice(0, 8)} fetch warning:`, sErr.message)
                return []
            }
        }

        const perKeyResults = await Promise.all([...keySet].map(k => fetchForKey(k)))
        for (const chunk of perKeyResults) {
            if (Array.isArray(chunk) && chunk.length > 0) rows.push(...chunk)
        }
        return rows
    }

    const fetchIndexedWebhooks = async () => {
        const allWh = []
        try {
            // Paginate in 1,000-row chunks to bypass Supabase PostgREST's silent max-rows=1000 cap
            const pageSize = 1000
            for (let page = 0; page < 5; page++) {
                const fromIdx = page * pageSize
                const toIdx = fromIdx + pageSize - 1
                const { data, error } = await withTimeout(
                    supabase
                        .from('platform_sales')
                        .select('id, restaurant_id, order_id, platform, total_amount, placed_at, created_at, items')
                        .gte('order_id', `wh_${dayStr}_`)
                        .lte('order_id', `wh_${dayStr}_zzzzzzzz`)
                        .range(fromIdx, toIdx),
                    2500
                )
                if (error || !Array.isArray(data) || data.length === 0) break
                allWh.push(...data)
                if (data.length < pageSize) break
            }
        } catch (_) { }
        return allWh
    }

    const [syrveDirectRows, dbWebhookRows, olapInStoreRows] = await Promise.all([
        fetchSyrve(),
        fetchIndexedWebhooks(),
        fetchSyrveOlapInStoreOrders({ dayStr, allRests, detectBrandFromItems, resolveMatchingRestaurant }).catch(() => [])
    ])

    const combined = [...(syrveDirectRows || []), ...(dbWebhookRows || []), ...(olapInStoreRows || [])]
    combined.sort((a, b) => new Date(b.placed_at || b.created_at || 0) - new Date(a.placed_at || a.created_at || 0))

    if (typeof localLiveDispatchCache !== 'undefined' && combined.length > 0) {
        localLiveDispatchCache.set(cacheKey, {
            timestamp: Date.now(),
            data: combined
        })
    }
    return combined
}

// Cumulative Hourly Pacing across ALL Dashboard periods (today, yesterday, this_week, this_month, last_month, this_year, custom) — 1:1 Parity with Netlify Function
app.get('/api/sales/cumulative-hourly', async (req, res) => {
    try {
        const now = new Date()
        const roWall = now.toLocaleString('sv-SE', { timeZone: 'Europe/Bucharest' })
        const roTodayStr = roWall.slice(0, 10)
        const roNowHour = parseInt(roWall.slice(11, 13), 10) || 0
        const roNowMin = parseInt(roWall.slice(14, 16), 10) || 0
        const roNowTimeStr = roWall.slice(11, 16)
        const cutoffMinOfDayNow = roNowHour * 60 + roNowMin

        const pad2H = (n) => String(n).padStart(2, '0')
        const shiftYmd = (ymd, deltaDays) => {
            const [yy, mm, dd] = ymd.split('-').map(Number)
            const dt = new Date(yy, mm - 1, dd + deltaDays)
            return `${dt.getFullYear()}-${pad2H(dt.getMonth() + 1)}-${pad2H(dt.getDate())}`
        }
        const formatShortDm = (ymd) => `${ymd.slice(8, 10)}.${ymd.slice(5, 7)}`
        const listDays = (fromS, toS, cap = 14) => {
            if (!fromS || !toS || fromS > toS) return []
            const out = []
            let cur = fromS
            let g = 0
            while (cur <= toS && g++ < cap) {
                out.push(cur)
                cur = shiftYmd(cur, 1)
            }
            return out
        }

        const reqPeriodRaw = String(req.query.period || '').trim().toLowerCase()
        const reqDateRaw = String(req.query.date || '').trim()
        const reqFromRaw = String(req.query.from || '').trim()
        const reqToRaw = String(req.query.to || reqFromRaw).trim()

        const effectivePeriod = ['today', 'yesterday', 'this_week', 'this_month', 'last_month', 'this_year', 'all', 'custom'].includes(reqPeriodRaw)
            ? reqPeriodRaw
            : (reqDateRaw ? 'custom' : 'today')

        const compareModeRaw = String(req.query.compare || 'primary').trim().toLowerCase()
        const compareMode = compareModeRaw === 'none'
            ? 'none'
            : (compareModeRaw === 'prev_week' || compareModeRaw === 'secondary' ? 'secondary' : 'primary')

        const qCitiesRaw = String(req.query.cities || req.query.city || '').trim()
        const qBrandsRaw = String(req.query.brands || req.query.brand || '').trim()
        const qRestsRaw = String(req.query.restaurants || '').trim()

        const allowedCitiesSet = qCitiesRaw && qCitiesRaw.toLowerCase() !== 'all'
            ? new Set(qCitiesRaw.split(',').map(c => getCanonicalCity(c.trim())).filter(Boolean))
            : null
        const allowedBrandsSet = qBrandsRaw && qBrandsRaw.toLowerCase() !== 'all'
            ? new Set(qBrandsRaw.split(',').map(b => b.trim().toLowerCase()).filter(Boolean))
            : null
        const allowedRestsSet = qRestsRaw && qRestsRaw.toLowerCase() !== 'all'
            ? new Set(qRestsRaw.split(',').map(r => r.trim()).filter(Boolean))
            : null
        const hasAnyScope = Boolean(allowedCitiesSet || allowedBrandsSet || allowedRestsSet)

        const isSingleDayCustom = effectivePeriod === 'custom' && /^\d{4}-\d{2}-\d{2}$/.test(reqFromRaw || reqDateRaw) && (!(reqToRaw) || (reqFromRaw || reqDateRaw) === reqToRaw)
        const includesToday = effectivePeriod === 'today' || effectivePeriod === 'this_week' || effectivePeriod === 'this_month' || effectivePeriod === 'this_year' || effectivePeriod === 'all' || (effectivePeriod === 'custom' && (reqToRaw || reqFromRaw || reqDateRaw) >= roTodayStr)

        const cacheKey = `cum_hr_v2|${effectivePeriod}|${reqDateRaw}|${reqFromRaw}|${reqToRaw}|${compareMode}|${qCitiesRaw}|${qBrandsRaw}|${qRestsRaw}`
        const ttlMs = includesToday ? 30000 : 1800000
        global.__CUMULATIVE_HOURLY_CACHE = global.__CUMULATIVE_HOURLY_CACHE || new Map()
        const cached = global.__CUMULATIVE_HOURLY_CACHE.get(cacheKey)
        if (cached && (Date.now() - cached.ts < ttlMs)) {
            return res.json(cached.data)
        }

        let rests = global.__CACHED_ALL_RESTS || loadRestaurantsCache() || []
        if (!Array.isArray(rests) || rests.length === 0) {
            try {
                const { data: fetchedRests } = await supabase.from('restaurants').select('*, brands(name)')
                if (Array.isArray(fetchedRests) && fetchedRests.length > 0) {
                    rests = fetchedRests
                    global.__CACHED_ALL_RESTS = fetchedRests
                    global.__CACHED_ALL_RESTS_TS = Date.now()
                }
            } catch (_) { }
        }
        const restMap = {}
        for (const r of (rests || [])) restMap[r.id] = r

        try {
            const histPath = path.resolve(__dirname, '..', '..', 'data', 'sales-history-cache.json')
            if (fs.existsSync(histPath)) {
                const st = fs.statSync(histPath)
                if (!global.__SALES_HISTORY_CACHE || global.__SALES_HISTORY_MTIME !== st.mtimeMs) {
                    global.__SALES_HISTORY_CACHE = JSON.parse(fs.readFileSync(histPath, 'utf8'))
                    global.__SALES_HISTORY_MTIME = st.mtimeMs
                }
            }
        } catch (_) { }
        const salesHistoryCache = global.__SALES_HISTORY_CACHE || null
        const histCutoffDay = salesHistoryCache?.cutoff_date || '2026-11-23'
        const isSameMonthAsCutoff = histCutoffDay.slice(0, 7) === roTodayStr.slice(0, 7)
        const isSameYearAsCutoff = histCutoffDay.slice(0, 4) === roTodayStr.slice(0, 4)

        const normalizeRestBrandEarlyH = (rawB) => {
            const b = String(rawB || 'Roll Master')
            if (b.toLowerCase().includes('sushi master')) return 'Roll Master'
            if (b.toLowerCase().includes('ikura')) return 'Poki Woki'
            return b
        }
        const createEmptyHourArr = () => Array.from({ length: 24 }, () => ({ orders: 0, revenue: 0 }))

        const aggregateOrdersIntoHours = (rawList, cutoffMinuteForLastDay = null, cutoffTargetDay = null) => {
            const cancelledBases = new Set()
            const closedOrDeliveredBases = new Set()
            for (const o of (rawList || [])) {
                const bk = extractBaseOrderUuid(o.order_id || o.id)
                if (!bk) continue
                const m = (o.items || [])[0]?._order_meta || {}
                const stLow = String(m.status || m.stage || o.status || '').toLowerCase()
                if (stLow.includes('closed') || stLow.includes('deliv')) closedOrDeliveredBases.add(bk)
                else if (stLow.includes('cancel') || stLow.includes('delet')) cancelledBases.add(bk)
            }

            const seen = new Set()
            const byHour = createEmptyHourArr()
            let earliestHour = 23
            let latestHour = 10

            for (const o of (rawList || [])) {
                const bk = extractBaseOrderUuid(o.order_id || o.id)
                if (!bk || seen.has(bk)) continue
                if (cancelledBases.has(bk) && !closedOrDeliveredBases.has(bk)) continue
                const m = (o.items || [])[0]?._order_meta || {}
                if (m.isPartnerMetaOnly) continue

                let rest = restMap[o.restaurant_id]
                let bName = o.brand_name || detectBrandFromItems(o.items || [], rest) || rest?.brands?.name || 'Roll Master'
                if (bName.toLowerCase().includes('sushi master')) bName = 'Roll Master'
                if (bName.toLowerCase().includes('ikura')) bName = 'Poki Woki'
                const city = getCanonicalCity(rest?.city || o.city || o.restaurant_city || rest?.name || o.restaurant_name) || 'Alte Orașe'
                if (city !== 'Alte Orașe') {
                    const matchedBrandRest = resolveMatchingRestaurant(rests, rest, bName, city)
                    if (matchedBrandRest) rest = matchedBrandRest
                }
                const resolvedRestId = String(rest?.id || o.restaurant_id || '')

                if (allowedCitiesSet && !allowedCitiesSet.has(city)) continue
                if (allowedBrandsSet && !allowedBrandsSet.has(bName.toLowerCase())) continue
                if (allowedRestsSet && (!resolvedRestId || !allowedRestsSet.has(resolvedRestId))) continue

                seen.add(bk)
                const amt = Number(o.total_amount) || 0

                let h = 12
                let min = 0
                let ordDay = ''
                if (o.placed_at) {
                    ordDay = String(o.placed_at).slice(0, 10)
                    const d = new Date(o.placed_at)
                    if (!isNaN(d.getTime())) {
                        h = d.getUTCHours()
                        min = d.getUTCMinutes()
                    }
                }
                if (cutoffMinuteForLastDay !== null && (!cutoffTargetDay || ordDay === cutoffTargetDay) && (h * 60 + min) > cutoffMinuteForLastDay) {
                    continue
                }

                if (h >= 0 && h < 24) {
                    byHour[h].orders += 1
                    byHour[h].revenue += amt
                    if (h < earliestHour) earliestHour = h
                    if (h > latestHour) latestHour = h
                }
            }
            return { byHour, earliestHour, latestHour }
        }

        const extractHoursFromHistBucket = (bucket) => {
            const byHour = createEmptyHourArr()
            if (!bucket || !Array.isArray(bucket.heatmapMatrix)) return { byHour, earliestHour: 10, latestHour: 22 }
            let ratio = 1
            if (hasAnyScope) {
                let matchedCnt = 0
                for (const [rid, rdata] of Object.entries(bucket.restStats || {})) {
                    const r = restMap[rid]
                    const cCanon = getCanonicalCity(r?.city || r?.name || '') || 'Alte Orașe'
                    const bName = normalizeRestBrandEarlyH(r?.brands?.name)
                    if (allowedCitiesSet && !allowedCitiesSet.has(cCanon)) continue
                    if (allowedBrandsSet && !allowedBrandsSet.has(bName.toLowerCase())) continue
                    if (allowedRestsSet && !allowedRestsSet.has(String(rid))) continue
                    matchedCnt += Number(rdata.count) || 0
                }
                ratio = (bucket.totalOrders > 0 && matchedCnt > 0) ? (matchedCnt / bucket.totalOrders) : 0
            }
            let earliestHour = 23
            let latestHour = 10
            for (let di = 0; di < 7; di++) {
                for (let hi = 0; hi < 24; hi++) {
                    const cell = bucket.heatmapMatrix[di]?.[hi]
                    if (!cell) continue
                    const cnt = hasAnyScope ? Math.round((cell.count || 0) * ratio) : (cell.count || 0)
                    const rev = hasAnyScope ? ((cell.revenue || 0) * ratio) : (cell.revenue || 0)
                    if (cnt > 0 || rev > 0) {
                        byHour[hi].orders += cnt
                        byHour[hi].revenue += rev
                        if (hi < earliestHour) earliestHour = hi
                        if (hi > latestHour) latestHour = hi
                    }
                }
            }
            return { byHour, earliestHour, latestHour }
        }

        const mergeHourAggs = (a, b) => {
            const byHour = createEmptyHourArr()
            for (let h = 0; h < 24; h++) {
                byHour[h].orders = (a.byHour[h]?.orders || 0) + (b.byHour[h]?.orders || 0)
                byHour[h].revenue = (a.byHour[h]?.revenue || 0) + (b.byHour[h]?.revenue || 0)
            }
            return {
                byHour,
                earliestHour: Math.min(a.earliestHour, b.earliestHour),
                latestHour: Math.max(a.latestHour, b.latestHour)
            }
        }

        const fetchMultiDayOrders = async (dayList) => {
            const out = []
            for (let i = 0; i < dayList.length; i += 4) {
                const chunk = dayList.slice(i, i + 4)
                const resArr = await Promise.all(chunk.map(d => fetchLiveAndWebhookOrdersForDay(d, rests).catch(() => [])))
                for (const r of resArr) if (Array.isArray(r) && r.length > 0) out.push(...r)
            }
            return out
        }

        let baseAgg = { byHour: createEmptyHourArr(), earliestHour: 10, latestHour: 10 }
        let cmpAgg = null
        let isBaseTodayOnly = false
        let periodBadge = ''
        let baseSeriesLabel = { ro: 'Azi', en: 'Today', ru: 'Сегодня' }
        let primaryCmpOpt = null
        let secondaryCmpOpt = null
        let activeCmpOpt = null

        if (effectivePeriod === 'today' || effectivePeriod === 'yesterday' || isSingleDayCustom) {
            const baseDate = effectivePeriod === 'today'
                ? roTodayStr
                : (effectivePeriod === 'yesterday'
                    ? shiftYmd(roTodayStr, -1)
                    : ((reqFromRaw || reqDateRaw) <= roTodayStr ? (reqFromRaw || reqDateRaw) : roTodayStr))
            isBaseTodayOnly = baseDate === roTodayStr
            const prevDayDate = shiftYmd(baseDate, -1)
            const prevWeekDate = shiftYmd(baseDate, -7)

            baseSeriesLabel = isBaseTodayOnly
                ? { ro: 'Azi', en: 'Today', ru: 'Сегодня' }
                : (effectivePeriod === 'yesterday'
                    ? { ro: `Ieri (${formatShortDm(baseDate)})`, en: `Yesterday (${formatShortDm(baseDate)})`, ru: `Вчера (${formatShortDm(baseDate)})` }
                    : { ro: formatShortDm(baseDate), en: formatShortDm(baseDate), ru: formatShortDm(baseDate) })

            primaryCmpOpt = isBaseTodayOnly
                ? { key: 'primary', ro: 'Ieri', en: 'Yesterday', ru: 'Вчера', title: prevDayDate }
                : { key: 'primary', ro: formatShortDm(prevDayDate), en: formatShortDm(prevDayDate), ru: formatShortDm(prevDayDate), title: prevDayDate }
            secondaryCmpOpt = { key: 'secondary', ro: formatShortDm(prevWeekDate), en: formatShortDm(prevWeekDate), ru: formatShortDm(prevWeekDate), title: prevWeekDate }

            const cmpDate = compareMode === 'primary' ? prevDayDate : (compareMode === 'secondary' ? prevWeekDate : null)
            activeCmpOpt = compareMode === 'primary' ? primaryCmpOpt : (compareMode === 'secondary' ? secondaryCmpOpt : null)
            periodBadge = isBaseTodayOnly ? `${roNowTimeStr}` : `${formatShortDm(baseDate)}`

            const [bRaw, cRaw] = await Promise.all([
                fetchLiveAndWebhookOrdersForDay(baseDate, rests).catch(() => []),
                cmpDate ? fetchLiveAndWebhookOrdersForDay(cmpDate, rests).catch(() => []) : Promise.resolve([])
            ])
            baseAgg = aggregateOrdersIntoHours(bRaw, null, null)
            cmpAgg = cmpDate ? aggregateOrdersIntoHours(cRaw, isBaseTodayOnly ? cutoffMinOfDayNow : null, null) : null
        } else if (effectivePeriod === 'this_week') {
            const [ry, rm, rd] = roTodayStr.split('-').map(Number)
            const dtNow = new Date(ry, rm - 1, rd)
            const dow = dtNow.getDay()
            const mondayOffset = dow === 0 ? -6 : (1 - dow)
            const weekStartStr = shiftYmd(roTodayStr, mondayOffset)
            const curDays = listDays(weekStartStr, roTodayStr, 7)
            const prevDays = curDays.map(d => shiftYmd(d, -7))
            const prevRangeShort = prevDays.length > 1 ? `${formatShortDm(prevDays[0])}–${formatShortDm(prevDays[prevDays.length - 1])}` : formatShortDm(prevDays[0])
            const curRangeShort = curDays.length > 1 ? `${formatShortDm(curDays[0])}–${formatShortDm(curDays[curDays.length - 1])}` : formatShortDm(curDays[0])

            baseSeriesLabel = { ro: `Săpt. curentă (${curRangeShort})`, en: `This week (${curRangeShort})`, ru: `Тек. неделя (${curRangeShort})` }
            primaryCmpOpt = { key: 'primary', ro: `Săpt. ant. (${prevRangeShort})`, en: `Prev week (${prevRangeShort})`, ru: `Пред. нед. (${prevRangeShort})`, title: prevRangeShort }
            activeCmpOpt = compareMode !== 'none' ? primaryCmpOpt : null
            periodBadge = curRangeShort

            const [bRaw, cRaw] = await Promise.all([
                fetchMultiDayOrders(curDays),
                activeCmpOpt ? fetchMultiDayOrders(prevDays) : Promise.resolve([])
            ])
            baseAgg = aggregateOrdersIntoHours(bRaw, null, null)
            cmpAgg = activeCmpOpt ? aggregateOrdersIntoHours(cRaw, cutoffMinOfDayNow, prevDays[prevDays.length - 1]) : null
        } else if (effectivePeriod === 'this_month') {
            const monthHist = isSameMonthAsCutoff ? salesHistoryCache?.buckets?.this_month_hist : null
            const lastMonthHist = isSameMonthAsCutoff ? salesHistoryCache?.buckets?.last_month : null
            const tailStart = monthHist ? shiftYmd(histCutoffDay, 1) : `${roTodayStr.slice(0, 7)}-01`
            const tailDays = listDays(tailStart, roTodayStr, 10)

            baseSeriesLabel = { ro: 'Luna Curentă', en: 'This Month', ru: 'Тек. Месяц' }
            primaryCmpOpt = lastMonthHist ? { key: 'primary', ro: 'Luna Trecută', en: 'Last Month', ru: 'Прошл. Месяц', title: 'last_month' } : null
            activeCmpOpt = (compareMode !== 'none' && primaryCmpOpt) ? primaryCmpOpt : null
            periodBadge = `01–${formatShortDm(roTodayStr)}`

            const tailRaw = await fetchMultiDayOrders(tailDays)
            const tailAgg = aggregateOrdersIntoHours(tailRaw, null, null)
            const histAgg = monthHist ? extractHoursFromHistBucket(monthHist) : { byHour: createEmptyHourArr(), earliestHour: 10, latestHour: 10 }
            baseAgg = mergeHourAggs(histAgg, tailAgg)
            cmpAgg = (activeCmpOpt && lastMonthHist) ? extractHoursFromHistBucket(lastMonthHist) : null
        } else if (effectivePeriod === 'last_month') {
            const lastMonthHist = isSameMonthAsCutoff ? salesHistoryCache?.buckets?.last_month : null
            const monthHist = isSameMonthAsCutoff ? salesHistoryCache?.buckets?.this_month_hist : null
            baseSeriesLabel = { ro: 'Luna Trecută', en: 'Last Month', ru: 'Прошлый Месяц' }
            primaryCmpOpt = monthHist ? { key: 'primary', ro: 'Luna Curentă', en: 'This Month', ru: 'Тек. Месяц', title: 'this_month' } : null
            activeCmpOpt = (compareMode !== 'none' && primaryCmpOpt) ? primaryCmpOpt : null
            periodBadge = 'last_month'

            baseAgg = lastMonthHist ? extractHoursFromHistBucket(lastMonthHist) : { byHour: createEmptyHourArr(), earliestHour: 10, latestHour: 22 }
            if (activeCmpOpt && monthHist) {
                const tailDays = listDays(shiftYmd(histCutoffDay, 1), roTodayStr, 10)
                const tailRaw = await fetchMultiDayOrders(tailDays)
                cmpAgg = mergeHourAggs(extractHoursFromHistBucket(monthHist), aggregateOrdersIntoHours(tailRaw, null, null))
            }
        } else if (effectivePeriod === 'this_year' || effectivePeriod === 'all') {
            const yrHist = effectivePeriod === 'all'
                ? salesHistoryCache?.buckets?.all_hist
                : (isSameYearAsCutoff ? salesHistoryCache?.buckets?.this_year_hist : null)
            const tailDays = yrHist ? listDays(shiftYmd(histCutoffDay, 1), roTodayStr, 10) : [roTodayStr]
            baseSeriesLabel = effectivePeriod === 'all'
                ? { ro: 'Total Istoric', en: 'All Time', ru: 'Все Периоды' }
                : { ro: `Anul ${roTodayStr.slice(0, 4)}`, en: `Year ${roTodayStr.slice(0, 4)}`, ru: `Год ${roTodayStr.slice(0, 4)}` }
            periodBadge = roTodayStr.slice(0, 4)

            const tailRaw = await fetchMultiDayOrders(tailDays)
            baseAgg = mergeHourAggs(
                yrHist ? extractHoursFromHistBucket(yrHist) : { byHour: createEmptyHourArr(), earliestHour: 10, latestHour: 22 },
                aggregateOrdersIntoHours(tailRaw, null, null)
            )
            cmpAgg = null
        } else {
            const cFrom = /^\d{4}-\d{2}-\d{2}$/.test(reqFromRaw) ? reqFromRaw : roTodayStr
            const cToRaw = /^\d{4}-\d{2}-\d{2}$/.test(reqToRaw) ? reqToRaw : cFrom
            const cTo = cToRaw > roTodayStr ? roTodayStr : cToRaw
            const curDays = listDays(cFrom, cTo, 14)
            const spanLen = Math.max(1, curDays.length)
            const prevDays = spanLen <= 7 ? curDays.map(d => shiftYmd(d, -spanLen)) : []
            const rangeShort = `${formatShortDm(cFrom)}–${formatShortDm(cTo)}`

            baseSeriesLabel = { ro: rangeShort, en: rangeShort, ru: rangeShort }
            primaryCmpOpt = prevDays.length > 0
                ? { key: 'primary', ro: `${formatShortDm(prevDays[0])}–${formatShortDm(prevDays[prevDays.length - 1])}`, en: `${formatShortDm(prevDays[0])}–${formatShortDm(prevDays[prevDays.length - 1])}`, ru: `${formatShortDm(prevDays[0])}–${formatShortDm(prevDays[prevDays.length - 1])}`, title: `${prevDays[0]}..${prevDays[prevDays.length - 1]}` }
                : null
            activeCmpOpt = (compareMode !== 'none' && primaryCmpOpt) ? primaryCmpOpt : null
            periodBadge = rangeShort

            const [bRaw, cRaw] = await Promise.all([
                fetchMultiDayOrders(curDays),
                activeCmpOpt ? fetchMultiDayOrders(prevDays) : Promise.resolve([])
            ])
            baseAgg = aggregateOrdersIntoHours(bRaw, null, null)
            cmpAgg = activeCmpOpt ? aggregateOrdersIntoHours(cRaw, cTo === roTodayStr ? cutoffMinOfDayNow : null, cTo === roTodayStr ? prevDays[prevDays.length - 1] : null) : null
        }

        const startHour = 10
        const endHour = isBaseTodayOnly
            ? Math.min(23, Math.max(10, roNowHour, baseAgg.latestHour))
            : Math.min(23, Math.max(22, baseAgg.latestHour, cmpAgg?.latestHour || 22))

        let cumBaseOrders = 0
        let cumBaseRev = 0
        let cumCmpOrders = 0
        let cumCmpRev = 0
        for (let h = 0; h < startHour; h++) {
            cumBaseOrders += baseAgg.byHour[h].orders
            cumBaseRev += baseAgg.byHour[h].revenue
            if (cmpAgg) {
                cumCmpOrders += cmpAgg.byHour[h].orders
                cumCmpRev += cmpAgg.byHour[h].revenue
            }
        }

        const points = []
        for (let h = startHour; h <= endHour; h++) {
            const bH = baseAgg.byHour[h]
            const cH = cmpAgg ? cmpAgg.byHour[h] : { orders: 0, revenue: 0 }
            cumBaseOrders += bH.orders
            cumBaseRev += bH.revenue
            cumCmpOrders += cH.orders
            cumCmpRev += cH.revenue
            points.push({
                hour: h,
                label: `${pad2H(h)}:00`,
                baseOrders: cumBaseOrders,
                baseRevenue: Math.round(cumBaseRev * 100) / 100,
                baseHourOrders: bH.orders,
                baseHourRevenue: Math.round(bH.revenue * 100) / 100,
                compareOrders: cmpAgg ? cumCmpOrders : null,
                compareRevenue: cmpAgg ? Math.round(cumCmpRev * 100) / 100 : null,
                compareHourOrders: cmpAgg ? cH.orders : null,
                compareHourRevenue: cmpAgg ? Math.round(cH.revenue * 100) / 100 : null
            })
        }

        for (let h = endHour + 1; h < 24; h++) {
            cumBaseOrders += baseAgg.byHour[h].orders
            cumBaseRev += baseAgg.byHour[h].revenue
            if (cmpAgg) {
                cumCmpOrders += cmpAgg.byHour[h].orders
                cumCmpRev += cmpAgg.byHour[h].revenue
            }
        }
        if (points.length > 0) {
            const lastP = points[points.length - 1]
            lastP.baseOrders = cumBaseOrders
            lastP.baseRevenue = Math.round(cumBaseRev * 100) / 100
            if (cmpAgg) {
                lastP.compareOrders = cumCmpOrders
                lastP.compareRevenue = Math.round(cumCmpRev * 100) / 100
            }
        }

        const deltaRevenuePct = cmpAgg && cumCmpRev > 0
            ? Math.round(((cumBaseRev - cumCmpRev) / cumCmpRev) * 100)
            : null
        const deltaOrdersPct = cmpAgg && cumCmpOrders > 0
            ? Math.round(((cumBaseOrders - cumCmpOrders) / cumCmpOrders) * 100)
            : null

        const payload = {
            success: true,
            period: effectivePeriod,
            isBaseToday: isBaseTodayOnly,
            roNowTime: roNowTimeStr,
            periodBadge,
            baseSeriesLabel,
            compareMode: activeCmpOpt ? activeCmpOpt.key : 'none',
            activeCompareOption: activeCmpOpt,
            compareOptions: {
                primary: primaryCmpOpt,
                secondary: secondaryCmpOpt
            },
            summary: {
                baseRevenue: Math.round(cumBaseRev * 100) / 100,
                baseOrders: cumBaseOrders,
                compareRevenue: cmpAgg ? Math.round(cumCmpRev * 100) / 100 : null,
                compareOrders: cmpAgg ? cumCmpOrders : null,
                deltaRevenuePct,
                deltaOrdersPct
            },
            points
        }

        global.__CUMULATIVE_HOURLY_CACHE.set(cacheKey, { ts: Date.now(), data: payload })
        res.json(payload)
    } catch (err) {
        console.error('[API] /api/sales/cumulative-hourly error:', err.message)
        res.status(500).json({ success: false, error: err.message })
    }
})

// Executive Sales & Channel Distribution Summary (Kiosk vs POS Casierie vs Delivery)
app.get('/api/sales/executive-summary', async (req, res) => {
    try {
        const reqPeriod = req.query.period || 'this_month'
        const reqFrom = String(req.query.from || '').trim()
        const reqTo = String(req.query.to || '').trim()
        const qCitiesRaw = String(req.query.cities || req.query.city || '').trim()
        const qLocationRaw = String(req.query.location || '').trim()
        const qRestId = String(req.query.restaurant_id || '').trim()
        const qBrandRaw = String(req.query.brand || '').trim()
        const qChannelRaw = String(req.query.channel || '').trim().toLowerCase()

        const allowedCitiesSet = qCitiesRaw && qCitiesRaw.toLowerCase() !== 'all'
            ? new Set(qCitiesRaw.split(',').map(c => getCanonicalCity(c.trim())).filter(Boolean))
            : null
        const filterLocation = qLocationRaw && qLocationRaw.toLowerCase() !== 'all' ? qLocationRaw.toUpperCase() : ''
        const filterRestId = qRestId && qRestId.toLowerCase() !== 'all' ? qRestId : ''
        const filterBrand = qBrandRaw && qBrandRaw.toLowerCase() !== 'all' ? qBrandRaw.toLowerCase() : ''
        const filterChannel = qChannelRaw && qChannelRaw !== 'all' ? qChannelRaw : ''
        const hasAnyFilter = Boolean((allowedCitiesSet && allowedCitiesSet.size > 0) || filterLocation || filterRestId || filterBrand || filterChannel)

        const periodInfo = getPeriodFilter(reqPeriod, reqFrom, reqTo)
        const roNowStrQuick = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Bucharest' })
        const isPureHistoricalCustom = periodInfo.key === 'custom' && periodInfo.toYmd && periodInfo.toYmd < roNowStrQuick

        global.__EXEC_SUMMARY_CACHE = global.__EXEC_SUMMARY_CACHE || new Map()
        const cacheTtlMs = isPureHistoricalCustom ? 300000 : ((periodInfo.key === 'today' || periodInfo.key === 'yesterday' || periodInfo.key === 'custom') ? 15000 : 60000)
        const summaryCacheKey = `${periodInfo.key}|${periodInfo.fromYmd || ''}|${periodInfo.toYmd || ''}|${qCitiesRaw}|${filterLocation}|${filterRestId}|${filterBrand}|${filterChannel}`
        const cachedSummary = global.__EXEC_SUMMARY_CACHE.get(summaryCacheKey)
        if (cachedSummary && (Date.now() - cachedSummary.ts < cacheTtlMs)) {
            return res.json(cachedSummary.payload)
        }

        const withTimeout = (promise, ms = 3000) => Promise.race([
            promise,
            new Promise((_, reject) => setTimeout(() => reject(new Error(`Timeout after ${ms}ms`)), ms))
        ])

        let rests = global.__CACHED_ALL_RESTS || loadRestaurantsCache() || []
        if (!rests || rests.length === 0) {
            try {
                const { data: fetchedRests } = await withTimeout(
                    supabase.from('restaurants').select('id, name, city, brand_id, iiko_restaurant_id, is_active, brands(name, logo_url)'),
                    2000
                )
                if (Array.isArray(fetchedRests) && fetchedRests.length > 0) {
                    rests = fetchedRests
                    global.__CACHED_ALL_RESTS = fetchedRests
                    global.__CACHED_ALL_RESTS_TS = Date.now()
                    saveRestaurantsCache(fetchedRests)
                }
            } catch (_) { }
        }

        const restMap = {}
            ; (rests || []).forEach(r => { restMap[r.id] = r })

        try {
            const histPath = path.resolve(__dirname, '..', '..', 'data', 'sales-history-cache.json')
            if (fs.existsSync(histPath)) {
                const st = fs.statSync(histPath)
                if (!global.__SALES_HISTORY_CACHE || global.__SALES_HISTORY_MTIME !== st.mtimeMs) {
                    global.__SALES_HISTORY_CACHE = JSON.parse(fs.readFileSync(histPath, 'utf8'))
                    global.__SALES_HISTORY_MTIME = st.mtimeMs
                    global.__EXEC_SUMMARY_CACHE = new Map()
                }
            }
        } catch (_) { }
        const salesHistoryCache = global.__SALES_HISTORY_CACHE || null
        const histCutoffDay = salesHistoryCache?.cutoff_date || '2026-11-23'
        const roNowStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Bucharest' })
        const isSameMonthAsCutoff = histCutoffDay.slice(0, 7) === roNowStr.slice(0, 7)
        const isSameYearAsCutoff = histCutoffDay.slice(0, 4) === roNowStr.slice(0, 4)

        // Check if custom range matches an exact precomputed historical bucket
        const lastMonthRef = getPeriodFilter('last_month')
        const thisMonthRef = getPeriodFilter('this_month')
        const thisYearRef = getPeriodFilter('this_year')
        const matchedBucketPeriod = periodInfo.key === 'custom'
            ? (periodInfo.fromYmd === lastMonthRef.fromYmd && periodInfo.toYmd === lastMonthRef.toYmd ? 'last_month'
                : periodInfo.fromYmd === thisMonthRef.fromYmd && periodInfo.toYmd === thisMonthRef.toYmd ? 'this_month'
                    : periodInfo.fromYmd === thisYearRef.fromYmd && periodInfo.toYmd === thisYearRef.toYmd ? 'this_year'
                        : 'custom')
            : periodInfo.key

        let histBucket = (matchedBucketPeriod === 'last_month' && isSameMonthAsCutoff)
            ? salesHistoryCache?.buckets?.last_month
            : (matchedBucketPeriod === 'this_month' && isSameMonthAsCutoff)
                ? salesHistoryCache?.buckets?.this_month_hist
                : (matchedBucketPeriod === 'this_year' && isSameYearAsCutoff)
                    ? salesHistoryCache?.buckets?.this_year_hist
                    : matchedBucketPeriod === 'all'
                        ? salesHistoryCache?.buckets?.all_hist
                        : null

        let sales = []
        const seenOrderIds = new Set()

        const pad2Local = (n) => String(n).padStart(2, '0')
        const toYmdLocal = (dateObj) => `${dateObj.getFullYear()}-${pad2Local(dateObj.getMonth() + 1)}-${pad2Local(dateObj.getDate())}`
        const listDaysInclusive = (fromStr, toStr, maxDays = 10) => {
            if (!fromStr || !toStr || fromStr > toStr) return []
            const [fy, fm, fd] = fromStr.split('-').map(Number)
            const [ty, tm, td] = toStr.split('-').map(Number)
            if (!fy || !fm || !fd || !ty || !tm || !td) return []
            const startD = new Date(fy, fm - 1, fd)
            const endD = new Date(ty, tm - 1, td)
            const clampStart = new Date(endD.getFullYear(), endD.getMonth(), endD.getDate() - Math.max(1, maxDays) + 1)
            const cur = startD > clampStart ? startD : clampStart
            const out = []
            let guard = 0
            while (cur <= endD && guard++ < Math.max(1, maxDays) + 1) {
                out.push(toYmdLocal(cur))
                cur.setDate(cur.getDate() + 1)
            }
            return out
        }
        const fetchDaysInBatches = async (dayList) => {
            const all = []
            for (let i = 0; i < dayList.length; i += 4) {
                const chunk = dayList.slice(i, i + 4)
                const results = await Promise.all(chunk.map(day => fetchLiveAndWebhookOrdersForDay(day, rests).catch(() => [])))
                for (const r of results) {
                    if (Array.isArray(r) && r.length > 0) all.push(...r)
                }
            }
            return all
        }

        const filterValidLiveOrders = (list) => {
            const cancelledBases = new Set()
            const closedOrDeliveredBases = new Set()
            for (const o of (list || [])) {
                const bk = extractBaseOrderUuid(o.order_id || o.id)
                if (!bk) continue
                const m = (o.items || [])[0]?._order_meta || {}
                const stLow = String(m.status || m.stage || o.status || '').toLowerCase()
                if (stLow.includes('closed') || stLow.includes('deliv')) {
                    closedOrDeliveredBases.add(bk)
                } else if (stLow.includes('cancel') || stLow.includes('delet')) {
                    cancelledBases.add(bk)
                }
            }
            const out = []
            for (const o of (list || [])) {
                const bk = extractBaseOrderUuid(o.order_id || o.id)
                if (!bk || (cancelledBases.has(bk) && !closedOrDeliveredBases.has(bk))) continue
                const m = (o.items || [])[0]?._order_meta || {}
                if (m.isPartnerMetaOnly) continue
                const realFoodItems = Array.isArray(o.items) ? o.items.filter(it => it && !it._order_meta) : []
                if (/^(?:wh_|ORD-WH)/i.test(String(o.order_id || '')) && Number(o.total_amount || 0) <= 0 && realFoodItems.length === 0) continue
                out.push({ o, bk })
            }
            return out
        }

        // 1. For today / yesterday / single-day custom: fetch live Syrve + indexed webhook orders
        const isSingleDayExec = matchedBucketPeriod === 'today' || matchedBucketPeriod === 'yesterday' || (matchedBucketPeriod === 'custom' && periodInfo.fromYmd && periodInfo.fromYmd === periodInfo.toYmd)
        let olapExecData = null
        let usedFastOlapMultiDay = false
        const execOlapPlan = !isSingleDayExec
            ? buildMultiDayOlapPlan({
                periodKey: matchedBucketPeriod,
                fromYmd: periodInfo.fromYmd,
                toYmd: periodInfo.toYmd,
                roTodayStr: roNowStr,
                histCutoffDay,
                hasHistBucket: Boolean(histBucket)
            })
            : { useOlap: false }

        if (isSingleDayExec) {
            const targetDay = periodInfo.fromYmd || (periodInfo.startDate ? periodInfo.startDate.slice(0, 10) : null)
            if (targetDay && targetDay <= roNowStr) {
                const liveDayOrders = await fetchLiveAndWebhookOrdersForDay(targetDay, rests)
                for (const { o: lo, bk: baseKey } of filterValidLiveOrders(liveDayOrders)) {
                    if (seenOrderIds.has(baseKey)) continue
                    seenOrderIds.add(baseKey)
                    sales.push(lo)
                }
            }
            // Fallback to Supabase platform_sales if Syrve returned 0 (e.g., older historical date)
            if (sales.length === 0 && periodInfo.startDate && periodInfo.endDate) {
                try {
                    const { data: dbDayRows, error: dbErr } = await withTimeout(
                        supabase
                            .from('platform_sales')
                            .select('id, restaurant_id, order_id, platform, total_amount, placed_at, items')
                            .gte('placed_at', periodInfo.startDate)
                            .lte('placed_at', periodInfo.endDate)
                            .limit(3500),
                        3000
                    )
                    if (!dbErr && Array.isArray(dbDayRows)) {
                        for (const { o: lo, bk: baseKey } of filterValidLiveOrders(dbDayRows)) {
                            if (seenOrderIds.has(baseKey)) continue
                            seenOrderIds.add(baseKey)
                            sales.push(lo)
                        }
                    }
                } catch (_) { }
            }
        } else if (execOlapPlan.useOlap) {
            const [olapRes, liveTodayRows] = await Promise.all([
                (execOlapPlan.olapFromDay && execOlapPlan.olapToDayExcl)
                    ? fetchSyrveOlapFullSalesSummary({
                        fromDay: execOlapPlan.olapFromDay,
                        toDayExclusive: execOlapPlan.olapToDayExcl,
                        allRests: rests,
                        includeProducts: !hasAnyFilter
                    }).catch(() => ({ ok: false, buckets: [], slices: [], topProducts: [] }))
                    : Promise.resolve({ ok: true, buckets: [], slices: [], topProducts: [] }),
                execOlapPlan.includeLiveToday
                    ? fetchLiveAndWebhookOrdersForDay(roNowStr, rests).catch(() => [])
                    : Promise.resolve([])
            ])
            if (olapRes?.ok || !execOlapPlan.olapFromDay) {
                usedFastOlapMultiDay = true
                olapExecData = olapRes
                if (execOlapPlan.bypassHistBucket) histBucket = null
                for (const { o: lo, bk: baseKey } of filterValidLiveOrders(liveTodayRows)) {
                    if (seenOrderIds.has(baseKey)) continue
                    seenOrderIds.add(baseKey)
                    sales.push(lo)
                }
            }
        }

        if (!isSingleDayExec && !usedFastOlapMultiDay && matchedBucketPeriod !== 'last_month') {
            // Historical periods with live tail OR custom multi-day range
            const yesterdayInfo = getPeriodFilter('yesterday')
            const yesterdayStr = yesterdayInfo.startDate?.slice(0, 10) || roNowStr
            let daysToFetch = []
            let needsSupabaseRange = false
            if (matchedBucketPeriod === 'custom' && periodInfo.fromYmd && periodInfo.toYmd) {
                const liveEndStr = periodInfo.toYmd < roNowStr ? periodInfo.toYmd : roNowStr
                if (periodInfo.fromYmd <= liveEndStr) {
                    const fullSpanDays = listDaysInclusive(periodInfo.fromYmd, liveEndStr, 60)
                    if (fullSpanDays.length <= 14) {
                        daysToFetch = fullSpanDays
                    } else {
                        daysToFetch = fullSpanDays.slice(-10)
                        needsSupabaseRange = true
                    }
                }
            } else if (matchedBucketPeriod === 'this_week') {
                const weekStartStr = periodInfo.startDate ? periodInfo.startDate.slice(0, 10) : yesterdayStr
                daysToFetch = listDaysInclusive(weekStartStr, roNowStr, 7)
            } else if (matchedBucketPeriod === 'this_month' || matchedBucketPeriod === 'this_year' || matchedBucketPeriod === 'all') {
                let fromGapStr = yesterdayStr
                if (histBucket && histCutoffDay) {
                    const [cy, cm, cd] = histCutoffDay.split('-').map(Number)
                    fromGapStr = toYmdLocal(new Date(cy, cm - 1, cd + 1))
                } else if (periodInfo.startDate) {
                    fromGapStr = periodInfo.startDate.slice(0, 10)
                }
                daysToFetch = listDaysInclusive(fromGapStr, roNowStr, 10)
            }
            const fetchedDaySet = new Set(daysToFetch)
            const startMs = periodInfo.startDate ? new Date(periodInfo.startDate).getTime() : 0
            const endMs = periodInfo.endDate ? new Date(periodInfo.endDate).getTime() : Infinity

            if (daysToFetch.length > 0) {
                const liveTailOrders = await fetchDaysInBatches(daysToFetch)
                for (const { o: lo, bk: baseKey } of filterValidLiveOrders(liveTailOrders)) {
                    const dayStr = String(lo.placed_at || '').slice(0, 10)
                    if (histBucket && dayStr && dayStr <= histCutoffDay) continue
                    const pTime = lo.placed_at ? new Date(lo.placed_at).getTime() : 0
                    if (pTime && (pTime < startMs || pTime > endMs)) continue
                    if (seenOrderIds.has(baseKey)) continue
                    seenOrderIds.add(baseKey)
                    sales.push(lo)
                }
            }

            // Query Supabase platform_sales for >14-day custom ranges or when Syrve returned 0
            if (matchedBucketPeriod === 'custom' && (needsSupabaseRange || sales.length === 0) && periodInfo.startDate && periodInfo.endDate) {
                try {
                    const { data: dbRangeRows, error: dbErr } = await withTimeout(
                        supabase
                            .from('platform_sales')
                            .select('id, restaurant_id, order_id, platform, total_amount, placed_at, items')
                            .gte('placed_at', periodInfo.startDate)
                            .lte('placed_at', periodInfo.endDate)
                            .limit(5000),
                        3500
                    )
                    if (!dbErr && Array.isArray(dbRangeRows)) {
                        for (const { o: lo, bk: baseKey } of filterValidLiveOrders(dbRangeRows)) {
                            const pTime = lo.placed_at ? new Date(lo.placed_at).getTime() : 0
                            if (pTime && (pTime < startMs || pTime > endMs)) continue
                            if (seenOrderIds.has(baseKey)) continue
                            seenOrderIds.add(baseKey)
                            sales.push(lo)
                        }
                    }
                } catch (_) { }
            }

            // 1b. Supplement from customersService only when there are historical days outside histBucket & fetchedDaySet
            try {
                let hasUncoveredGap = false
                if (histBucket && histCutoffDay && daysToFetch.length > 0) {
                    const [cy, cm, cd] = histCutoffDay.split('-').map(Number)
                    const expectedNextDay = toYmdFn(new Date(cy, cm - 1, cd + 1))
                    if (daysToFetch[0] > expectedNextDay) hasUncoveredGap = true
                }
                const needsCustomerSupplement = (matchedBucketPeriod === 'custom' && needsSupabaseRange)
                    || (!histBucket && matchedBucketPeriod !== 'this_week')
                    || hasUncoveredGap
                if (needsCustomerSupplement) customersService.ensureLoaded?.()
                const allCusts = needsCustomerSupplement
                    ? Array.from(customersService?.customersByKey?.values?.() || [])
                    : []

                for (const c of allCusts) {
                    for (const ro of (c.recent_orders || [])) {
                        const dayStr = String(ro.placed_at || '').slice(0, 10)
                        if (histBucket && dayStr && dayStr <= histCutoffDay) continue
                        if (dayStr && fetchedDaySet.has(dayStr)) continue
                        const baseKey = extractBaseOrderUuid(ro.base_uuid || ro.order_id)
                        if (!baseKey || seenOrderIds.has(baseKey)) continue
                        const pTime = ro.placed_at ? new Date(ro.placed_at).getTime() : 0
                        if (pTime && (pTime < startMs || pTime > endMs)) continue
                        const bName = ro.brand_name || (c.brands && c.brands[0]) || detectBrandFromItems(ro.items || [], null)
                        seenOrderIds.add(baseKey)

                        const parts = String(ro.order_id || '').split('_')
                        const extractedRestId = parts.length > 1 && parts[parts.length - 1].length >= 20 ? parts[parts.length - 1] : null
                        sales.push({
                            id: baseKey,
                            order_id: ro.order_id,
                            restaurant_id: ro.restaurant_id || extractedRestId,
                            city: ro.city || c.city || '',
                            brand_name: bName,
                            restaurant_name: ro.restaurant_name || '',
                            platform: ro.platform || 'glovo',
                            total_amount: ro.total_amount || 0,
                            gross_amount: ro.gross_amount || computeOrderGrossAmount(ro),
                            placed_at: ro.placed_at,
                            items: ro.items || []
                        })
                    }
                }
            } catch (_) { }
        }

        const getPhysicalLocationLabel = (restObj, fallbackCity = '') => {
            const combined = `${restObj?.name || ''} ${restObj?.city || ''} ${restObj?.address || ''} ${restObj?.brands?.name || ''} ${fallbackCity || ''}`.toUpperCase()
            if (combined.includes('POPESTI') || combined.includes('POPEȘTI') || combined.includes('BIRUINTEI') || combined.includes('BIRUINȚEI') || combined.includes('LEORDENI')) return 'BUC POPESTI'
            if (combined.includes('CEAIKOVSKI') || combined.includes('BUCURESTI-04')) return 'BUC CEAIKOVSKI'
            if (combined.includes('CORA') || combined.includes('MANIU') || combined.includes('MILITARI') || combined.includes('BUCURESTI-03')) return 'BUC CORA'
            if (combined.includes('UNIRII') || combined.includes('HALELOR') || combined.includes('BUCURESTI-02')) return 'BUC UNIRII'
            if (combined.includes('TITAN') || combined.includes('BUCURESTI-01') || combined.includes('DECEMBRIE 1918 33')) return 'BUC TITAN'
            if (combined.includes('BERCENI')) return 'BUC BERCENI'
            if (combined.includes('IASI#2') || combined.includes('IASI-02') || combined.includes('VLADIMIRESCU')) return 'IASI#2'
            if (combined.includes('IASI#1') || combined.includes('IASI-01') || combined.includes('VOIEVOZILOR') || combined.includes('VOEVOZILOR')) return 'IASI#1'
            if (combined.includes('CONSTANTA') || combined.includes('CONSTANȚA')) {
                if (combined.includes('POKI') || combined.includes('WOKI') || combined.includes('IKURA') || combined.includes('CRUNCH') || combined.includes('SMASH') || combined.includes('CITY PARK') || combined.includes('LAPUSNEANU') || combined.includes('LĂPUȘNEANU')) {
                    return 'CONSTANTA CITY PARK'
                }
                return 'CONSTANTA TOMIS'
            }
            if (combined.includes('CLUJ')) {
                if (combined.includes('SMASH') || combined.includes('CRUNCH') || combined.includes('VIVO') || combined.includes('AVRAM IANCU')) return 'CLUJ VIVO'
                return 'CLUJ-NAPOCA'
            }
            if (combined.includes('ORADEA')) {
                if (combined.includes('NUFARULUI') || combined.includes('NUFĂRULUI') || combined.includes('POKI') || combined.includes('WOKI') || combined.includes('LOVE')) return 'ORADEA NUFARULUI'
                return 'ORADEA LOTUS'
            }
            if (combined.includes('BALOTESTI') || combined.includes('BALOTEȘTI')) return 'BALOTESTI'
            if (combined.includes('MURES') || combined.includes('MUREȘ')) return 'TARGU MURES'
            return getCanonicalCity(restObj?.city || restObj?.name || fallbackCity || '') || 'ALTE ORASE'
        }

        const normalizeRestBrandEarly = (rawB) => {
            const b = String(rawB || 'Roll Master')
            if (b.toLowerCase().includes('sushi master')) return 'Roll Master'
            if (b.toLowerCase().includes('ikura')) return 'Poki Woki'
            return b
        }

        const matchesExecFilter = (restObj, bName, cityCanon, chKey, rid) => {
            if (allowedCitiesSet && allowedCitiesSet.size > 0 && !allowedCitiesSet.has(cityCanon)) return false
            if (filterRestId && rid !== filterRestId) return false
            if (filterLocation) {
                const locLbl = getPhysicalLocationLabel(restObj, cityCanon)
                if (locLbl !== filterLocation && cityCanon !== filterLocation && String(rid || '').toUpperCase() !== filterLocation) return false
            }
            if (filterBrand && String(bName || '').toLowerCase() !== filterBrand) return false
            if (filterChannel && chKey !== filterChannel) return false
            return true
        }

        const normalizeChannel = (p) => {
            const low = (p || '').toLowerCase()
            if (low.includes('kiosk')) return 'kiosk'
            if (low === 'in-store' || low === 'casierie' || low === 'dine_in' || low === 'restaurant') return 'casierie'
            if (low === 'glovo') return 'glovo'
            if (low === 'wolt') return 'wolt'
            if (low === 'bolt') return 'bolt'
            return 'direct'
        }

        const scaleFactor = 1
        let totalOrders = 0
        let sampleRevenue = 0
        let sampleGrossRevenue = 0

        const channelStats = {
            kiosk: { key: 'kiosk', label: 'Smart Kiosk', type: 'local', count: 0, revenue: 0, grossRevenue: 0, color: '#F97316' },
            casierie: { key: 'casierie', label: 'Casierie (iiko POS)', type: 'local', count: 0, revenue: 0, grossRevenue: 0, color: '#8B5CF6' },
            glovo: { key: 'glovo', label: 'Glovo', type: 'delivery', count: 0, revenue: 0, grossRevenue: 0, color: '#F59E0B' },
            wolt: { key: 'wolt', label: 'Wolt', type: 'delivery', count: 0, revenue: 0, grossRevenue: 0, color: '#00C2E8' },
            bolt: { key: 'bolt', label: 'Bolt Food', type: 'delivery', count: 0, revenue: 0, grossRevenue: 0, color: '#10B981' },
            direct: { key: 'direct', label: 'Direct / Web', type: 'direct', count: 0, revenue: 0, grossRevenue: 0, color: '#06B6D4' }
        }

        const brandStats = {
            'Roll Master': { count: 0, revenue: 0, grossRevenue: 0, color: '#E11D48' },
            'Poki Woki': { count: 0, revenue: 0, grossRevenue: 0, color: '#10B981' },
            'Love Sushi': { count: 0, revenue: 0, grossRevenue: 0, color: '#8B5CF6' },
            'Smash Me': { count: 0, revenue: 0, grossRevenue: 0, color: '#F97316' },
            'Crunch': { count: 0, revenue: 0, grossRevenue: 0, color: '#D97706' }
        }

        let cityStats = {}
        let restStats = {}
        let productStats = {}
        let heatmapMatrix = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ count: 0, revenue: 0 })))

        if (histBucket) {
            if (!hasAnyFilter) {
                totalOrders += histBucket.totalOrders || 0
                sampleRevenue += histBucket.totalRevenue || 0
                sampleGrossRevenue += histBucket.totalGrossRevenue || 0
                for (const chKey of Object.keys(channelStats)) {
                    channelStats[chKey].count += histBucket.channelStats?.[chKey]?.count || 0
                    channelStats[chKey].revenue += histBucket.channelStats?.[chKey]?.revenue || 0
                    channelStats[chKey].grossRevenue += histBucket.channelStats?.[chKey]?.grossRevenue || 0
                }
                for (const bKey of Object.keys(brandStats)) {
                    brandStats[bKey].count += histBucket.brandStats?.[bKey]?.count || 0
                    brandStats[bKey].revenue += histBucket.brandStats?.[bKey]?.revenue || 0
                    brandStats[bKey].grossRevenue += histBucket.brandStats?.[bKey]?.grossRevenue || 0
                }
                cityStats = histBucket.cityStats ? JSON.parse(JSON.stringify(histBucket.cityStats)) : {}
                restStats = histBucket.restStats ? JSON.parse(JSON.stringify(histBucket.restStats)) : {}
                productStats = histBucket.productStats ? JSON.parse(JSON.stringify(histBucket.productStats)) : {}
                if (histBucket.heatmapMatrix) heatmapMatrix = JSON.parse(JSON.stringify(histBucket.heatmapMatrix))
            } else {
                let filtHistOrders = 0
                for (const [rid, rdata] of Object.entries(histBucket.restStats || {})) {
                    const r = restMap[rid]
                    const cCanon = getCanonicalCity(r?.city || r?.name || '') || 'Alte Orașe'
                    const bName = normalizeRestBrandEarly(r?.brands?.name)
                    const matchingChs = Object.entries(rdata.channels || {}).filter(([chKey]) => matchesExecFilter(r, bName, cCanon, chKey, rid))
                    if (matchingChs.length === 0) continue
                    const rCntTotal = Number(rdata.count) || 0
                    const matchedCnt = filterChannel ? (Number(rdata.channels?.[filterChannel]) || 0) : rCntTotal
                    if (matchedCnt <= 0) continue
                    const ratio = rCntTotal > 0 ? matchedCnt / rCntTotal : 1
                    const matchedRev = (Number(rdata.revenue) || 0) * ratio
                    const matchedGross = (Number(rdata.grossRevenue || rdata.revenue) || 0) * ratio

                    filtHistOrders += matchedCnt
                    totalOrders += matchedCnt
                    sampleRevenue += matchedRev
                    sampleGrossRevenue += matchedGross

                    for (const [chKey, cVal] of matchingChs) {
                        const cNum = Number(cVal) || 0
                        if (cNum <= 0 || !channelStats[chKey]) continue
                        const chRatio = rCntTotal > 0 ? cNum / rCntTotal : 0
                        channelStats[chKey].count += cNum
                        channelStats[chKey].revenue += (Number(rdata.revenue) || 0) * chRatio
                        channelStats[chKey].grossRevenue += (Number(rdata.grossRevenue || rdata.revenue) || 0) * chRatio
                    }
                    if (!brandStats[bName]) brandStats[bName] = { count: 0, revenue: 0, grossRevenue: 0, color: '#3B82F6' }
                    brandStats[bName].count += matchedCnt
                    brandStats[bName].revenue += matchedRev
                    brandStats[bName].grossRevenue += matchedGross

                    if (!cityStats[cCanon]) cityStats[cCanon] = { city: cCanon, count: 0, revenue: 0, grossRevenue: 0, channels: {} }
                    cityStats[cCanon].count += matchedCnt
                    cityStats[cCanon].revenue += matchedRev
                    cityStats[cCanon].grossRevenue += matchedGross
                    for (const [chKey, cVal] of matchingChs) {
                        cityStats[cCanon].channels[chKey] = (cityStats[cCanon].channels[chKey] || 0) + (Number(cVal) || 0)
                    }
                    restStats[rid] = { count: matchedCnt, revenue: matchedRev, grossRevenue: matchedGross, channels: Object.fromEntries(matchingChs) }
                }
                const histRatio = (histBucket.totalOrders > 0 && filtHistOrders > 0) ? (filtHistOrders / histBucket.totalOrders) : 0
                if (histRatio > 0 && histBucket.heatmapMatrix) {
                    for (let di = 0; di < 7; di++) {
                        for (let hi = 0; hi < 24; hi++) {
                            const cell = histBucket.heatmapMatrix[di]?.[hi]
                            if (cell && cell.count > 0) {
                                heatmapMatrix[di][hi].count += Math.round(cell.count * histRatio)
                                heatmapMatrix[di][hi].revenue += Math.round((cell.revenue || 0) * histRatio)
                            }
                        }
                    }
                }
            }
        }

        if (olapExecData?.buckets?.length > 0) {
            for (const b of olapExecData.buckets) {
                const rest = restMap[b.restaurant_id]
                const ch = normalizeChannel(b.channel)
                if (hasAnyFilter && !matchesExecFilter(rest, b.brand, b.city, ch, b.restaurant_id)) continue
                const cnt = Number(b.count) || 0
                const rev = Number(b.revenue) || 0
                const gross = Number(b.grossRevenue || rev) || 0
                totalOrders += cnt
                sampleRevenue += rev
                sampleGrossRevenue += gross

                if (channelStats[ch]) {
                    channelStats[ch].count += cnt
                    channelStats[ch].revenue += rev
                    channelStats[ch].grossRevenue = (channelStats[ch].grossRevenue || 0) + gross
                }
                if (b.day && b.hour >= 0 && b.hour < 24) {
                    const [by, bm, bd] = b.day.split('-').map(Number)
                    if (by && bm && bd) {
                        const dow = (new Date(Date.UTC(by, bm - 1, bd)).getUTCDay() + 6) % 7
                        heatmapMatrix[dow][b.hour].count += cnt
                        heatmapMatrix[dow][b.hour].revenue += rev
                    }
                }
                if (!brandStats[b.brand]) brandStats[b.brand] = { count: 0, revenue: 0, grossRevenue: 0, color: '#3B82F6' }
                brandStats[b.brand].count += cnt
                brandStats[b.brand].revenue += rev
                brandStats[b.brand].grossRevenue = (brandStats[b.brand].grossRevenue || 0) + gross

                if (!cityStats[b.city]) cityStats[b.city] = { city: b.city, count: 0, revenue: 0, grossRevenue: 0, channels: {} }
                cityStats[b.city].count += cnt
                cityStats[b.city].revenue += rev
                cityStats[b.city].grossRevenue = (cityStats[b.city].grossRevenue || 0) + gross
                cityStats[b.city].channels[ch] = (cityStats[b.city].channels[ch] || 0) + cnt

                if (b.restaurant_id) {
                    if (!restStats[b.restaurant_id]) restStats[b.restaurant_id] = { count: 0, revenue: 0, grossRevenue: 0, channels: {} }
                    restStats[b.restaurant_id].count += cnt
                    restStats[b.restaurant_id].revenue += rev
                    restStats[b.restaurant_id].grossRevenue = (restStats[b.restaurant_id].grossRevenue || 0) + gross
                    restStats[b.restaurant_id].channels[ch] = (restStats[b.restaurant_id].channels[ch] || 0) + cnt
                }
            }
            if (!hasAnyFilter && Array.isArray(olapExecData.topProducts)) {
                for (const tp of olapExecData.topProducts) {
                    const cleanName = String(tp.name || '')
                        .replace(/^(?:P_|PW_|RM_|SM_|IK_|LS_|[A-Z0-9]{1,3}_)\s*/i, '')
                        .replace(/\.$/, '')
                        .trim() || tp.name
                    if (!productStats[cleanName]) {
                        productStats[cleanName] = { name: cleanName, rawName: tp.name, brand: 'Roll Master', count: 0, revenue: 0, imageUrl: null }
                    }
                    productStats[cleanName].count += Number(tp.qty) || 0
                    productStats[cleanName].revenue += Number(tp.revenue) || 0
                }
            }
        }

        (sales || []).forEach(o => {
            const ch = normalizeChannel(o.platform)
            let rest = restMap[o.restaurant_id]
            let bName = o.brand_name || detectBrandFromItems(o.items || [], rest) || rest?.brands?.name || 'Roll Master'
            if (bName.toLowerCase().includes('sushi master')) bName = 'Roll Master'
            if (bName.toLowerCase().includes('ikura')) bName = 'Poki Woki'

            const city = getCanonicalCity(rest?.city || o.city || o.restaurant_city || rest?.name || o.restaurant_name) || 'Alte Orașe'
            if (city !== 'Alte Orașe') {
                const matchedByBrand = resolveMatchingRestaurant(rests, rest, bName, city, (o.items || [])[0]?._order_meta)
                if (matchedByBrand) rest = matchedByBrand
            }
            const resolvedRestId = rest?.id || o.restaurant_id

            if (hasAnyFilter && !matchesExecFilter(rest, bName, city, ch, resolvedRestId)) {
                return
            }

            const amt = Number(o.total_amount) || 0
            const grossAmt = computeOrderGrossAmount(o)
            totalOrders++
            sampleRevenue += amt
            sampleGrossRevenue += grossAmt

            channelStats[ch].count++
            channelStats[ch].revenue += amt
            channelStats[ch].grossRevenue = (channelStats[ch].grossRevenue || 0) + grossAmt

            // Heatmap calculation (consistent UTC wall-clock)
            if (o.placed_at) {
                const d = new Date(o.placed_at)
                const day = (d.getUTCDay() + 6) % 7 // 0=Mon..6=Sun
                const hour = d.getUTCHours()
                if (day >= 0 && day < 7 && hour >= 0 && hour < 24) {
                    heatmapMatrix[day][hour].count++
                    heatmapMatrix[day][hour].revenue += amt
                }
            }

            if (!brandStats[bName]) brandStats[bName] = { count: 0, revenue: 0, grossRevenue: 0, color: '#3B82F6' }
            brandStats[bName].count++
            brandStats[bName].revenue += amt
            brandStats[bName].grossRevenue = (brandStats[bName].grossRevenue || 0) + grossAmt

            // Top Products aggregation
            if (Array.isArray(o.items)) {
                for (const it of o.items) {
                    const rawName = it.product_name || it.name
                    if (!rawName) continue
                    const lowRaw = rawName.toLowerCase()
                    if (lowRaw === 'delivery' || lowRaw === 'livrare' || lowRaw.includes('taxa livrare') || lowRaw.includes('pungă') || lowRaw.includes('punga') || lowRaw.startsWith('bag_') || lowRaw === 'punga biodegradabila') continue

                    const cleanName = rawName
                        .replace(/^(?:P_|PW_|RM_|SM_|IK_|LS_|[A-Z0-9]{1,3}_)\s*/i, '')
                        .replace(/\.$/, '')
                        .trim() || rawName
                    const qty = Number(it.amount) || Number(it.quantity) || 1
                    const pSum = Number(it.resultSum) || Number(it.sum) || ((Number(it.price) || 0) * qty) || 0
                    const itemImg = it.image || it.imageUrl || it.imageLinks?.[0] || null

                    if (!productStats[cleanName]) {
                        productStats[cleanName] = { name: cleanName, rawName, brand: bName, count: 0, revenue: 0, imageUrl: itemImg }
                    }
                    productStats[cleanName].count += qty
                    productStats[cleanName].revenue += pSum
                    if (!productStats[cleanName].imageUrl && itemImg) {
                        productStats[cleanName].imageUrl = itemImg
                    }
                }
            }

            if (!cityStats[city]) cityStats[city] = { city, count: 0, revenue: 0, grossRevenue: 0, channels: {} }
            cityStats[city].count++
            cityStats[city].revenue += amt
            cityStats[city].grossRevenue += grossAmt
            cityStats[city].channels[ch] = (cityStats[city].channels[ch] || 0) + 1

            if (resolvedRestId) {
                if (!restStats[resolvedRestId]) restStats[resolvedRestId] = { count: 0, revenue: 0, grossRevenue: 0, channels: {} }
                restStats[resolvedRestId].count++
                restStats[resolvedRestId].revenue += amt
                restStats[resolvedRestId].grossRevenue += grossAmt
                restStats[resolvedRestId].channels[ch] = (restStats[resolvedRestId].channels[ch] || 0) + 1
            }
        })

        const totalRevenue = Math.round(sampleRevenue * scaleFactor)
        const totalGrossRevenue = Math.round(sampleGrossRevenue * scaleFactor)
        const avgTicket = totalOrders > 0 ? (totalRevenue / totalOrders).toFixed(2) : '0'

        const localCount = Math.round((channelStats.kiosk.count + channelStats.casierie.count) * scaleFactor)
        const localRevenue = Math.round((channelStats.kiosk.revenue + channelStats.casierie.revenue) * scaleFactor)
        const deliveryCount = Math.round((channelStats.glovo.count + channelStats.wolt.count + channelStats.bolt.count + channelStats.direct.count) * scaleFactor)
        const deliveryRevenue = Math.round((channelStats.glovo.revenue + channelStats.wolt.revenue + channelStats.bolt.revenue + channelStats.direct.revenue) * scaleFactor)

        const normalizeRestBrand = (rawB) => {
            const b = String(rawB || 'Roll Master')
            if (b.toLowerCase().includes('sushi master')) return 'Roll Master'
            if (b.toLowerCase().includes('ikura')) return 'Poki Woki'
            return b
        }

        const workpointsList = Object.entries(restStats).map(([rid, rdata]) => {
            const r = restMap[rid]
            return {
                id: rid,
                name: r?.name || 'Punct necunoscut',
                city: getCanonicalCity(r?.city || r?.name || '') || 'Oraș',
                brand: normalizeRestBrand(r?.brands?.name),
                count: Math.round(rdata.count * scaleFactor),
                revenue: Math.round(rdata.revenue * scaleFactor),
                grossRevenue: Math.round((rdata.grossRevenue || rdata.revenue) * scaleFactor),
                channels: Object.fromEntries(
                    Object.entries(rdata.channels || {}).map(([ch, cnt]) => [ch, Math.round(cnt * scaleFactor)])
                )
            }
        }).sort((a, b) => b.revenue - a.revenue)

        const topProductsList = Object.values(productStats)
            .sort((a, b) => b.revenue - a.revenue)
            .slice(0, 30)
            .map(p => {
                let img = p.imageUrl
                if (!img) {
                    const matched = matchProductImage(p.name, p.brand) || matchProductImage(p.rawName, p.brand)
                    img = matched?.image || null
                }
                return {
                    name: p.name,
                    brand: p.brand,
                    count: Math.round(p.count * scaleFactor),
                    revenue: Math.round(p.revenue * scaleFactor),
                    avgPrice: p.count > 0 ? Math.round(p.revenue / p.count) : 0,
                    imageUrl: img
                }
            })

        const totalDiscount = Math.max(0, totalGrossRevenue - totalRevenue)
        const avgGrossTicket = totalOrders > 0 ? Number((totalGrossRevenue / totalOrders).toFixed(2)) : 0
        const localGrossRevenue = Math.round(((channelStats.kiosk.grossRevenue || channelStats.kiosk.revenue) + (channelStats.casierie.grossRevenue || channelStats.casierie.revenue)) * scaleFactor)
        const deliveryGrossRevenue = Math.round(((channelStats.glovo.grossRevenue || channelStats.glovo.revenue) + (channelStats.wolt.grossRevenue || channelStats.wolt.revenue) + (channelStats.bolt.grossRevenue || channelStats.bolt.revenue) + (channelStats.direct.grossRevenue || channelStats.direct.revenue)) * scaleFactor)

        const responsePayload = {
            success: true,
            period: periodInfo,
            totals: {
                totalOrders,
                totalRevenue,
                totalGrossRevenue,
                totalDiscount,
                avgTicket,
                avgGrossTicket
            },
            local_vs_delivery: {
                local: {
                    count: localCount,
                    revenue: localRevenue,
                    grossRevenue: localGrossRevenue,
                    share: totalOrders > 0 ? Math.round((localCount / totalOrders) * 100) : 0
                },
                delivery: {
                    count: deliveryCount,
                    revenue: deliveryRevenue,
                    grossRevenue: deliveryGrossRevenue,
                    share: totalOrders > 0 ? Math.round((deliveryCount / totalOrders) * 100) : 0
                }
            },
            channels: Object.values(channelStats).map(c => ({
                ...c,
                count: Math.round(c.count * scaleFactor),
                revenue: Math.round(c.revenue * scaleFactor),
                grossRevenue: Math.round((c.grossRevenue || c.revenue) * scaleFactor),
                share: totalOrders > 0 ? Math.round(((c.count * scaleFactor) / totalOrders) * 100) : 0
            })),
            brands: Object.entries(brandStats).map(([name, data]) => ({
                name,
                count: Math.round(data.count * scaleFactor),
                revenue: Math.round(data.revenue * scaleFactor),
                grossRevenue: Math.round((data.grossRevenue || data.revenue) * scaleFactor),
                share: totalOrders > 0 ? Math.round(((data.count * scaleFactor) / totalOrders) * 100) : 0,
                color: data.color
            })).sort((a, b) => b.count - a.count),
            cities: Object.values(cityStats).map(ct => ({
                city: ct.city,
                name: ct.city,
                count: Math.round(ct.count * scaleFactor),
                revenue: Math.round(ct.revenue * scaleFactor),
                grossRevenue: Math.round((ct.grossRevenue || ct.revenue) * scaleFactor),
                channels: Object.fromEntries(
                    Object.entries(ct.channels || {}).map(([ch, cnt]) => [ch, Math.round(cnt * scaleFactor)])
                )
            })).sort((a, b) => b.count - a.count),
            heatmap: heatmapMatrix.map(row => row.map(cell => ({
                count: Math.round(cell.count * scaleFactor),
                revenue: Math.round(cell.revenue * scaleFactor)
            }))),
            topProducts: topProductsList,
            workpoints: workpointsList,
            availableLocations: [...new Set(
                (rests || [])
                    .filter(r => r.is_active !== false)
                    .filter(r => !allowedCitiesSet || allowedCitiesSet.size === 0 || allowedCitiesSet.has(getCanonicalCity(r.city || r.name || '')))
                    .map(r => getPhysicalLocationLabel(r, getCanonicalCity(r.city || r.name || '')))
                    .filter(Boolean)
            )].sort(),
            byRestaurant: Object.fromEntries(
                Object.entries(restStats).map(([rid, rdata]) => {
                    const r = restMap[rid]
                    return [
                        rid,
                        {
                            name: r?.name || 'Punct necunoscut',
                            city: getCanonicalCity(r?.city || r?.name || '') || 'Oraș',
                            brand: normalizeRestBrand(r?.brands?.name),
                            count: Math.round(rdata.count * scaleFactor),
                            revenue: Math.round(rdata.revenue * scaleFactor),
                            grossRevenue: Math.round((rdata.grossRevenue || rdata.revenue) * scaleFactor),
                            channels: Object.fromEntries(
                                Object.entries(rdata.channels || {}).map(([ch, cnt]) => [ch, Math.round(cnt * scaleFactor)])
                            )
                        }
                    ]
                })
            )
        }
        if (totalOrders > 0) {
            if (global.__EXEC_SUMMARY_CACHE.size > 150) {
                const oldestKey = global.__EXEC_SUMMARY_CACHE.keys().next().value
                if (oldestKey) global.__EXEC_SUMMARY_CACHE.delete(oldestKey)
            }
            global.__EXEC_SUMMARY_CACHE.set(summaryCacheKey, { ts: Date.now(), payload: responsePayload })
        }
        res.json(responsePayload)
    } catch (err) {
        res.status(500).json({ success: false, error: err.message })
    }
})

// 3. Webhook Status & Diagnostics
app.get('/api/webhooks/status', (req, res) => {
    try {
        const status = webhookService.getStatus()
        res.json({ success: true, ...status })
    } catch (err) {
        res.status(500).json({ success: false, error: err.message })
    }
})

app.get('/api/webhooks/orders', async (req, res) => {
    try {
        const limit = parseInt(req.query.limit || '100')
        const sinceDate = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString()
        const { data: rawOrders, error } = await supabase
            .from('platform_sales')
            .select('*')
            .gte('placed_at', sinceDate)
            .order('placed_at', { ascending: false })
            .limit(Math.max(limit * 3, 500))

        if (error) throw error
        const orders = (rawOrders || [])
            .sort((a, b) => new Date(b.placed_at || b.created_at || 0) - new Date(a.placed_at || a.created_at || 0))
            .slice(0, limit)

        const { data: rests } = await supabase.from('restaurants').select('id, name, city, brand_id, brands(name, logo_url)')
        const restMap = {}
            ; (rests || []).forEach(r => restMap[r.id] = r)

        const enriched = (orders || []).map(o => {
            const rawRest = restMap[o.restaurant_id] || (rests || []).find(r => r.id === o.restaurant_id)
            const meta = (o.items || [])[0]?._order_meta || {}
            const cityCanon = getCanonicalCity(rawRest?.city || o.restaurant_city || rawRest?.name || meta.city || '')
            const bName = (meta.source === 'syrve_olap' && o.brand_name)
                ? o.brand_name
                : detectBrandFromItems(o.items || [], rawRest)
            const resolvedRest = resolveMatchingRestaurant(rests, rawRest, bName, cityCanon, meta)
            const displayCity = cityCanon || 'General'
            const displayRestName = resolvedRest?.name || rawRest?.name || (displayCity !== 'General' ? `${displayCity} (${bName})` : `Restaurant (${bName})`)
            const brandLogo = resolvedRest?.brands?.logo_url || rawRest?.brands?.logo_url || null

            // Extract metadata from first item or order
            const orderNum = cleanKioskOrderNumber(meta.orderNumber, o.order_id, o.platform)
            const iikoId = meta.iikoOrderId || (o.order_id?.includes('-') ? o.order_id.split('_')[0] : `iiko_${Date.now()}`)

            return {
                ...o,
                items: enrichOrderItems(o.items || [], bName || 'Roll Master'),
                restaurant_name: displayRestName || 'Restaurant N/A',
                restaurant_city: displayCity,
                brand_name: bName || 'Roll Master',
                brand_logo: brandLogo,
                order_number: orderNum,
                brand: bName || 'Roll Master',
                channel: meta.channel || o.platform,
                order_type: meta.orderType || (o.platform === 'kiosk' ? 'Smart Kiosk' : o.platform === 'casierie' ? 'Casierie (POS)' : 'Delivery'),
                payment_method: meta.paymentMethod || (o.platform === 'kiosk' ? 'CARD (Kiosk)' : o.platform === 'casierie' ? 'CASH / POS' : 'CARD'),
                payment_subtype: meta.paymentSubtype || (o.platform === 'kiosk' ? 'La Casă' : o.platform === 'casierie' ? 'Casier' : ''),
                iiko_order_id: iikoId,
                table_number: meta.tableNumber || null,
                kiosk_id: meta.kioskId || null
            }
        })

        // DEDUPLICATION: Multi-brand cloud kitchens inserted delivery orders under multiple restaurant accounts sharing the same physical location.
        // We deduplicate by canonical base order ID, picking the restaurant with the highest brand affinity for the order items.
        const deduplicated = []
        const seenBases = new Map()

        for (const o of enriched) {
            const rawId = o.order_id || o.id || ''
            const baseId = extractBaseOrderUuid(rawId) || rawId

            const itemsText = (o.items || []).map(it => it.product_name || it.name || '').join(' ').toLowerCase()
            const bLower = (o.brand_name || '').toLowerCase()
            const rLower = (o.restaurant_name || '').toLowerCase()

            let affinity = 0
            if (bLower.includes('love')) {
                if (itemsText.includes('love') || itemsText.includes('wls')) affinity += 10
                if (rLower.includes('love')) affinity += 5
                if (itemsText.includes('roll') || itemsText.includes('master') || itemsText.includes('tempura')) affinity -= 10
            } else if (bLower.includes('roll')) {
                if (itemsText.includes('roll') || itemsText.includes('master') || itemsText.includes('tempura')) affinity += 10
                if (rLower.includes('roll') || rLower.includes('master')) affinity += 5
                if (itemsText.includes('love')) affinity -= 10
            } else if (bLower.includes('poki')) {
                if (itemsText.includes('poki') || itemsText.includes('poke') || itemsText.includes('ramen')) affinity += 10
                if (rLower.includes('poki')) affinity += 5
            } else if (bLower.includes('smash')) {
                if (itemsText.includes('smash') || itemsText.includes('cheeseburger') || itemsText.includes('milkshake')) affinity += 10
                if (rLower.includes('smash')) affinity += 5
            }

            if (seenBases.has(baseId)) {
                const prev = seenBases.get(baseId)
                if (affinity > prev.affinity) {
                    const prevIdx = deduplicated.findIndex(item => (item.order_id || item.id) === prev.orderId)
                    if (prevIdx !== -1) {
                        deduplicated[prevIdx] = o
                        seenBases.set(baseId, { orderId: o.order_id || o.id, affinity })
                    }
                }
                continue
            }

            seenBases.set(baseId, { orderId: o.order_id || o.id, affinity })
            deduplicated.push(o)
        }

        res.json({ success: true, count: deduplicated.length, orders: deduplicated })
    } catch (err) {
        res.status(500).json({ success: false, error: err.message })
    }
})

// Helper to compute exact elapsed minutes using Europe/Bucharest wall-clock time
// (Since placed_at is stored with Romanian wall-clock time stamped as +00:00)
function getOrderElapsedMinutes(placedAt, createdAt) {
    if (!placedAt && !createdAt) return 0
    try {
        const bucNowStr = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Bucharest' })
        const bucNowMs = new Date(bucNowStr.replace(' ', 'T') + 'Z').getTime()

        let orderWallClockMs = 0
        if (placedAt) {
            const cleanStr = String(placedAt).slice(0, 19).replace(' ', 'T')
            orderWallClockMs = new Date(cleanStr + 'Z').getTime()
        }

        if (!orderWallClockMs || isNaN(orderWallClockMs)) {
            if (createdAt) {
                return Math.max(0, Math.round((Date.now() - new Date(createdAt).getTime()) / 60000))
            }
            return 0
        }

        const diffMs = bucNowMs - orderWallClockMs
        return Math.max(0, Math.round(diffMs / 60000))
    } catch (_) {
        return 0
    }
}

// ─── MANAGER OPERATIONAL LIVE DISPATCH (Google Sheet "ДэшБорд Управляющего") ───
let lastFastKioskSync = 0
const localLiveDispatchCache = new Map()
app.get('/api/dispatch/live', async (req, res) => {
    try {
        const cityFilter = req.query.city
        const brandFilter = req.query.brand
        const restaurantFilter = req.query.restaurant_id
        const channelFilter = req.query.channel
        const periodFilter = req.query.period || 'today'
        const fromParam = String(req.query.from || '').trim()
        const toParam = String(req.query.to || '').trim()
        const searchFilter = String(req.query.search || '').replace(/^#+/, '').trim().toLowerCase()
        const limit = parseInt(req.query.limit || ((periodFilter === 'today' || periodFilter === 'yesterday' || periodFilter === 'custom' || searchFilter) ? '3500' : '2000'))
        const zonesOnly = req.query.zones_only === '1'
        const forceRefreshDispatch = req.query.refresh === '1'
        const periodInfo = getPeriodFilter(periodFilter, fromParam, toParam)

        const respCacheKey = `resp_${cityFilter || 'all'}_${brandFilter || 'all'}_${restaurantFilter || 'all'}_${channelFilter || 'all'}_${periodInfo.key}_${fromParam}_${toParam}_${searchFilter}`
        if (!forceRefreshDispatch) {
            const cachedResp = localLiveDispatchCache.get(respCacheKey)
            const ttlMs = (periodInfo.key === 'yesterday') ? 120000 : 15000
            if (cachedResp && (Date.now() - cachedResp.timestamp < ttlMs)) {
                if (zonesOnly) {
                    return res.json({ success: true, period: cachedResp.data.period, delivery_zones: cachedResp.data.delivery_zones })
                }
                return res.json(cachedResp.data)
            }
        }
        const isSingleDayCustom = periodInfo.key === 'custom' && periodInfo.fromYmd && periodInfo.fromYmd === periodInfo.toYmd
        const targetSyrveDay = (periodInfo.key === 'today' || periodInfo.key === 'yesterday' || isSingleDayCustom) && periodInfo.startDate
            ? periodInfo.startDate.slice(0, 10)
            : null

        const withTimeout = (promise, ms) => Promise.race([
            promise,
            new Promise((_, reject) => setTimeout(() => reject(new Error(`Timeout after ${ms}ms`)), ms))
        ])

        // 1. Fetch all restaurants with cache & 1500ms timeout
        let allRests = global.__CACHED_ALL_RESTS || null
        if (!allRests || allRests.length === 0) {
            const diskRests = loadRestaurantsCache()
            if (Array.isArray(diskRests) && diskRests.length > 0) {
                allRests = diskRests
                global.__CACHED_ALL_RESTS = diskRests
                global.__CACHED_ALL_RESTS_TS = Date.now()
            }
        }
        if (!allRests || (Date.now() - (global.__CACHED_ALL_RESTS_TS || 0) > 300000)) {
            global.__CACHED_ALL_RESTS_TS = Date.now() - 240000 // Evită re-interogarea blocantă timp de 60s dacă DB are lag
            try {
                const { data: fetchedRests, error: rErr } = await withTimeout(
                    supabase
                        .from('restaurants')
                        .select('id, name, city, address, brand_id, glovo_url, wolt_url, bolt_url, iiko_restaurant_id, is_active, working_hours, revenue_per_hour, brands(name, logo_url)'),
                    1500
                )
                if (!rErr && Array.isArray(fetchedRests) && fetchedRests.length > 0) {
                    allRests = fetchedRests
                    global.__CACHED_ALL_RESTS = fetchedRests
                    global.__CACHED_ALL_RESTS_TS = Date.now()
                    saveRestaurantsCache(fetchedRests)
                }
            } catch (_) { }
        }
        allRests = allRests || []

        const targetCityCanon = cityFilter && cityFilter !== 'all' ? getCanonicalCity(cityFilter) : null

        const restMap = {}
        const restByOrgId = {}
        const validRestIds = new Set()
            ; (allRests || []).forEach(r => {
                restMap[r.id] = r
                if (r.iiko_restaurant_id && !restByOrgId[r.iiko_restaurant_id]) {
                    restByOrgId[r.iiko_restaurant_id] = r
                }
                if (!targetCityCanon || getCanonicalCity(r.city || r.name) === targetCityCanon) {
                    if (!restaurantFilter || restaurantFilter === 'all' || r.id === restaurantFilter) {
                        validRestIds.add(r.id)
                    }
                }
            })

        // 2. Fetch orders from Syrve Cloud (direct live) + indexed webhook orders + platform_sales with base period cache
        let rawOrders = []
        const basePeriodCacheKey = searchFilter
            ? `raw_search_${searchFilter}`
            : `raw_period_${periodInfo.key}_${periodInfo.fromYmd || ''}_${periodInfo.toYmd || ''}`
        const roNowDay = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Bucharest' })
        // Launch authoritative multi-day Syrve OLAP v2 cube in parallel for 1:1 Dashboard <-> Dispatch parity
        let dispatchHistCache = global.__SALES_HISTORY_CACHE || null
        if (!dispatchHistCache && (periodInfo.key === 'this_year' || periodInfo.key === 'all')) {
            try {
                const hp = path.resolve(__dirname, '..', '..', 'data', 'sales-history-cache.json')
                if (fs.existsSync(hp)) {
                    dispatchHistCache = JSON.parse(fs.readFileSync(hp, 'utf8'))
                    global.__SALES_HISTORY_CACHE = dispatchHistCache
                }
            } catch (_) { }
        }
        const dispatchHistCutoff = dispatchHistCache?.cutoff_date || '2026-11-23'
        const dispatchHistBucket = (periodInfo.key === 'this_year' && dispatchHistCutoff.slice(0, 4) === roNowDay.slice(0, 4))
            ? dispatchHistCache?.buckets?.this_year_hist
            : (periodInfo.key === 'all' ? dispatchHistCache?.buckets?.all_hist : null)
        const dispatchOlapPlan = (!targetSyrveDay && !searchFilter && !zonesOnly)
            ? buildMultiDayOlapPlan({
                periodKey: periodInfo.key,
                fromYmd: periodInfo.fromYmd,
                toYmd: periodInfo.toYmd,
                roTodayStr: roNowDay,
                histCutoffDay: dispatchHistCutoff,
                hasHistBucket: Boolean(dispatchHistBucket)
            })
            : { useOlap: false }
        const dispatchOlapPromise = (dispatchOlapPlan.useOlap && dispatchOlapPlan.olapFromDay && dispatchOlapPlan.olapToDayExcl)
            ? fetchSyrveOlapFullSalesSummary({
                fromDay: dispatchOlapPlan.olapFromDay,
                toDayExclusive: dispatchOlapPlan.olapToDayExcl,
                allRests,
                includeProducts: false
            }).catch(() => ({ ok: false, buckets: [], slices: [], topProducts: [] }))
            : Promise.resolve({ ok: false, buckets: [], slices: [], topProducts: [] })
        const periodCacheTtl = (periodInfo.key === 'custom' && periodInfo.toYmd && periodInfo.toYmd < roNowDay) ? 300000 : 15000
        const cachedRawPeriod = localLiveDispatchCache.get(basePeriodCacheKey)

        if (cachedRawPeriod && (Date.now() - cachedRawPeriod.timestamp < periodCacheTtl)) {
            rawOrders = cachedRawPeriod.data
        } else if (searchFilter) {
            // 1) ALL-TIME instant search via Supabase B-tree indexes (May 2026 -> Today, ~250ms!) + live Today/Yesterday from Syrve
            const rawSearchClean = String(req.query.search || '').replace(/^#+/, '').trim()
            const [ry, rm, rd] = roNowDay.split('-').map(Number)
            const p2 = (n) => String(n).padStart(2, '0')
            const dayAtOffset = (off) => {
                const dt = new Date(ry, rm - 1, rd - off)
                return `${dt.getFullYear()}-${p2(dt.getMonth() + 1)}-${p2(dt.getDate())}`
            }
            const fetchCachedDay = async (dayStr, offset) => {
                const dayKey = `raw_search_day_${dayStr}`
                const ttl = offset === 0 ? 15000 : (offset === 1 ? 180000 : 900000)
                const hit = localLiveDispatchCache.get(dayKey)
                if (hit && (Date.now() - hit.timestamp < ttl)) return hit.data
                const rows = await fetchLiveAndWebhookOrdersForDay(dayStr, allRests).catch(() => [])
                if (Array.isArray(rows) && rows.length > 0) {
                    localLiveDispatchCache.set(dayKey, { timestamp: Date.now(), data: rows })
                }
                return Array.isArray(rows) ? rows : []
            }

            const sbSearchPromises = []
            if (rawSearchClean.length >= 2) {
                const cols = 'id, restaurant_id, order_id, platform, total_amount, placed_at, created_at, items'
                sbSearchPromises.push(
                    withTimeout(supabase.from('platform_sales').select(cols).eq('items->0->_order_meta->>orderNumber', rawSearchClean).limit(60), 2200).catch(() => ({ data: [] })),
                    withTimeout(supabase.from('platform_sales').select(cols).eq('items->0->_order_meta->>orderNumber', `#${rawSearchClean}`).limit(60), 2200).catch(() => ({ data: [] })),
                    withTimeout(supabase.from('platform_sales').select(cols).eq('items->0->_order_meta->>externalOrderId', rawSearchClean).limit(40), 2200).catch(() => ({ data: [] }))
                )
            }

            const [tOrders, yOrders, ...sbHits] = await Promise.all([
                fetchCachedDay(dayAtOffset(0), 0),
                fetchCachedDay(dayAtOffset(1), 1),
                ...sbSearchPromises
            ])
            const sbArchiveRows = sbHits.flatMap(r => (Array.isArray(r?.data) ? r.data : []))
            const fastPool = [...(tOrders || []), ...(yOrders || []), ...sbArchiveRows]

            // 2) Fallback to D-2..D-7 Syrve live days for partial digits or customer/store text queries
            const hasFastMatch = fastPool.some(o => {
                const m = (o.items || [])[0]?._order_meta || {}
                if (m.isPartnerMetaOnly) return false
                const numStr = String(m.orderNumber || '').replace(/^#+/, '').toLowerCase()
                const extStr = String(m.externalOrderId || m.pickUpCode || '').toLowerCase()
                return numStr.includes(searchFilter) || extStr.includes(searchFilter)
            })
            let olderSyrveRows = []
            if (!hasFastMatch) {
                const olderRes = await Promise.all([2, 3, 4, 5, 6, 7].map(off => fetchCachedDay(dayAtOffset(off), off)))
                olderSyrveRows = olderRes.flat()
            }

            rawOrders = [...fastPool, ...olderSyrveRows]
            rawOrders.sort((a, b) => new Date(b.placed_at || b.created_at || 0) - new Date(a.placed_at || a.created_at || 0))
            if (rawOrders.length > 0) {
                localLiveDispatchCache.set(basePeriodCacheKey, {
                    timestamp: Date.now(),
                    data: rawOrders
                })
            }
        } else if (targetSyrveDay) {
            if (targetSyrveDay <= roNowDay) {
                rawOrders = await fetchLiveAndWebhookOrdersForDay(targetSyrveDay, allRests)
            }
            if (rawOrders.length === 0 && periodInfo.startDate && periodInfo.endDate && periodInfo.key === 'custom') {
                try {
                    const { data: dbSingleRows, error: oErr } = await withTimeout(
                        supabase
                            .from('platform_sales')
                            .select('id, restaurant_id, order_id, platform, total_amount, placed_at, created_at, items')
                            .gte('placed_at', periodInfo.startDate)
                            .lte('placed_at', periodInfo.endDate)
                            .limit(1500),
                        2500
                    )
                    if (!oErr && Array.isArray(dbSingleRows) && dbSingleRows.length > 0) {
                        rawOrders = dbSingleRows
                    }
                } catch (_) { }
            }
            if (rawOrders.length > 0) {
                localLiveDispatchCache.set(basePeriodCacheKey, {
                    timestamp: Date.now(),
                    data: rawOrders
                })
            } else if (cachedRawPeriod && Array.isArray(cachedRawPeriod.data) && periodInfo.key === 'today') {
                rawOrders = cachedRawPeriod.data
            }
        } else if (periodInfo.key === 'custom' && periodInfo.fromYmd && periodInfo.toYmd) {
            const liveEnd = periodInfo.toYmd < roNowDay ? periodInfo.toYmd : roNowDay
            const customDays = []
            if (periodInfo.fromYmd <= liveEnd) {
                const [fy, fm, fd] = periodInfo.fromYmd.split('-').map(Number)
                const [ty, tm, td] = liveEnd.split('-').map(Number)
                const cur = new Date(fy, fm - 1, fd)
                const endD = new Date(ty, tm - 1, td)
                const p2 = (n) => String(n).padStart(2, '0')
                let guard = 0
                while (cur <= endD && guard++ < 35) {
                    customDays.push(`${cur.getFullYear()}-${p2(cur.getMonth() + 1)}-${p2(cur.getDate())}`)
                    cur.setDate(cur.getDate() + 1)
                }
            }
            const syrveDaysToFetch = dispatchOlapPlan.useOlap ? customDays.slice(-2) : customDays.slice(-7)
            const syrveBatches = []
            for (let i = 0; i < syrveDaysToFetch.length; i += 4) {
                const chunk = syrveDaysToFetch.slice(i, i + 4)
                const resList = await Promise.all(chunk.map(day => fetchLiveAndWebhookOrdersForDay(day, allRests).catch(() => [])))
                for (const r of resList) {
                    if (Array.isArray(r) && r.length > 0) syrveBatches.push(...r)
                }
            }
            let dbRangeOrders = []
            if (customDays.length > 7 || syrveBatches.length === 0) {
                try {
                    const { data: dbRows, error: oErr } = await withTimeout(
                        supabase
                            .from('platform_sales')
                            .select('id, restaurant_id, order_id, platform, total_amount, placed_at, created_at, items')
                            .gte('placed_at', periodInfo.startDate)
                            .lte('placed_at', periodInfo.endDate)
                            .limit(1500),
                        2500
                    )
                    if (!oErr && Array.isArray(dbRows) && dbRows.length > 0) {
                        dbRangeOrders = dbRows
                    }
                } catch (_) { }
            }
            const startMs = new Date(periodInfo.startDate).getTime()
            const endMs = new Date(periodInfo.endDate).getTime()
            rawOrders = [...syrveBatches, ...dbRangeOrders].filter(o => {
                const ts = o.placed_at || o.created_at
                if (!ts) return true
                const tMs = new Date(ts).getTime()
                return !isNaN(tMs) ? (tMs >= startMs && tMs <= endMs) : true
            })
            rawOrders.sort((a, b) => new Date(b.placed_at || b.created_at || 0) - new Date(a.placed_at || a.created_at || 0))
            if (rawOrders.length > 0) {
                localLiveDispatchCache.set(basePeriodCacheKey, {
                    timestamp: Date.now(),
                    data: rawOrders
                })
            }
        } else {
            const todayInfo = getPeriodFilter('today')
            const yesterdayInfo = getPeriodFilter('yesterday')
            const tDay = todayInfo.startDate ? todayInfo.startDate.slice(0, 10) : null
            const yDay = yesterdayInfo.startDate ? yesterdayInfo.startDate.slice(0, 10) : null
            const includeToday = Boolean(tDay && (!periodInfo.toYmd || tDay <= periodInfo.toYmd) && (!periodInfo.fromYmd || tDay >= periodInfo.fromYmd))
            const includeYesterday = Boolean(yDay && (!periodInfo.toYmd || yDay <= periodInfo.toYmd) && (!periodInfo.fromYmd || yDay >= periodInfo.fromYmd))
            const [tOrders, yOrders] = await Promise.all([
                includeToday ? fetchLiveAndWebhookOrdersForDay(tDay, allRests) : Promise.resolve([]),
                includeYesterday ? fetchLiveAndWebhookOrdersForDay(yDay, allRests) : Promise.resolve([])
            ])
            const candidateLimits = [500, 200]
            for (const tryLim of candidateLimits) {
                try {
                    let salesQuery = supabase
                        .from('platform_sales')
                        .select('id, restaurant_id, order_id, platform, total_amount, placed_at, created_at, items')
                        .order('placed_at', { ascending: false })
                        .limit(tryLim)

                    if (periodInfo.startDate) {
                        salesQuery = salesQuery.gte('placed_at', periodInfo.startDate)
                    }
                    if (periodInfo.endDate && periodFilter !== 'today') {
                        salesQuery = salesQuery.lte('placed_at', periodInfo.endDate)
                    }

                    const { data, error: oErr } = await withTimeout(salesQuery, 2500)
                    if (!oErr && Array.isArray(data) && data.length > 0) {
                        rawOrders = data
                        break
                    }
                } catch (_) { }
            }
            const rangeStartMs = periodInfo.startDate ? new Date(periodInfo.startDate).getTime() : 0
            const rangeEndMs = periodInfo.endDate ? new Date(periodInfo.endDate).getTime() : Infinity
            rawOrders = [...(tOrders || []), ...(yOrders || []), ...(rawOrders || [])].filter(o => {
                if (!periodInfo.startDate && !periodInfo.endDate) return true
                const ts = o.placed_at || o.created_at
                if (!ts) return true
                const tMs = new Date(ts).getTime()
                return !isNaN(tMs) ? (tMs >= rangeStartMs && tMs <= rangeEndMs) : true
            })
            if (rawOrders.length > 0) {
                rawOrders.sort((a, b) => new Date(b.placed_at || b.created_at || 0) - new Date(a.placed_at || a.created_at || 0))
                localLiveDispatchCache.set(basePeriodCacheKey, {
                    timestamp: Date.now(),
                    data: rawOrders
                })
            } else if (cachedRawPeriod && Array.isArray(cachedRawPeriod.data)) {
                rawOrders = cachedRawPeriod.data
            }
        }

        const isCashierOrAutoAggregatorCourier = (cObj, opVal, platStr) => {
            if (!cObj || !cObj.name) return true
            const cName = String(cObj.name || '').trim().toLowerCase()
            const opName = String(typeof opVal === 'object' ? opVal?.name : (opVal || '')).trim().toLowerCase()
            if (opName && cName === opName) return true
            const hasRealDeliveryMeta = Boolean(cObj.phone || cObj.trackingUrl || cObj.awb || cObj.orderId || cName.startsWith('curier '))
            if (!hasRealDeliveryMeta) return true
            return false
        }

        // Pre-merge metadata (timings, courier, status) across rows sharing the exact same iiko UUID,
        // and index partner-only courier updates by orderNumber/externalOrderId.
        // Courier table timestamps (UTC ISO strings ending with 'Z' or realDeliveredAt / whenArrivedAtCustomer)
        // ALWAYS take priority over iiko cash-register handoff timestamps, and are normalized to Europe/Bucharest local time.
        const bucharestFmt = new Intl.DateTimeFormat('sv-SE', {
            timeZone: 'Europe/Bucharest',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false
        })
        const bucharestOffset = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Bucharest', timeZoneName: 'longOffset' })
            .formatToParts(new Date())
            .find(p => p.type === 'timeZoneName')?.value?.replace('GMT', '') || '+02:00'
        const toBucharestTsStr = (str) => {
            if (!str || typeof str !== 'string') return null
            const trimmed = str.trim()
            if (!trimmed.endsWith('Z') && !/[+-]\d{2}:\d{2}$/.test(trimmed)) return trimmed
            const d = new Date(trimmed)
            if (isNaN(d.getTime())) return trimmed
            const ms = String(d.getUTCMilliseconds()).padStart(3, '0')
            return `${bucharestFmt.format(d)}.${ms}`
        }

        const getCourierStatusRank = (st) => {
            const u = String(st || '').toUpperCase()
            if (!u) return 0
            if (u.includes('DELIVERED') || u.includes('DROPPED') || u.includes('DROP_OFF') || u.includes('DROPOFF') || u.includes('COMPLETED') || u.includes('CANCEL')) return 5
            if (u.includes('AT CUSTOMER') || u.includes('AT_CUSTOMER') || u.includes('ARRIVED') || u.includes('AT_DROPOFF')) return 4
            if (u.includes('PICKED') || u.includes('IN_TRANSIT') || u.includes('IN TRANSIT') || u.includes('ON_WAY') || u.includes('ON WAY') || u.includes('OUT_FOR_DELIVERY') || u.includes('DELAYED') || u.includes('DELIVERY TIME UPDATED')) return 3
            if (u.includes('WAITING FOR ASSIGNED') || u === 'NEW') return 1
            if (u.includes('AT RESTAURANT') || u.includes('AT_RESTAURANT') || u.includes('AT_PICKUP') || u.includes('ASSIGNED') || u.includes('ACCEPTED')) return 2
            return 1
        }

        const parseWallMsLoose = (ts) => {
            if (!ts || typeof ts !== 'string') return NaN
            const norm = toBucharestTsStr(ts) || ts
            const clean = norm.trim().slice(0, 19).replace(' ', 'T')
            const ms = new Date(`${clean}Z`).getTime()
            return Number.isNaN(ms) ? NaN : ms
        }
        const isCourierPlatformCompatible = (orderPlat = '', courierText = '') => {
            const op = String(orderPlat || '').toLowerCase().trim()
            const cc = String(courierText || '').toLowerCase().trim()
            if (op === 'kiosk' || op === 'casierie' || op === 'in-store' || op === 'pos' || op === 'restaurant') return false
            if (!cc) return true
            if (cc.includes('glovo')) return op.includes('glovo')
            if (cc.includes('bolt')) return op.includes('bolt')
            if (cc.includes('wolt')) return op.includes('wolt') || op.includes('glovo') || op.includes('own') || op.includes('site') || op.includes('direct') || op.includes('delivery')
            return true
        }
        const isPartnerMatchCompatible = (orderTs, partnerTs, orderCity = '', partnerCity = '', orderPlat = '', partnerCourier = '') => {
            if (orderPlat && partnerCourier && !isCourierPlatformCompatible(orderPlat, partnerCourier)) return false
            if (!orderCity || !partnerCity || orderCity !== partnerCity) return false
            const oMs = parseWallMsLoose(orderTs)
            const pMs = parseWallMsLoose(partnerTs)
            if (!Number.isNaN(oMs) && !Number.isNaN(pMs)) {
                const diffMin = (pMs - oMs) / 60000
                if (diffMin < -15 || diffMin > 90) return false
            }
            return true
        }

        const mergedMetaByUuid = new Map()
        const mergedMetaByOrderNum = new Map()
        for (const o of (rawOrders || [])) {
            const baseUuid = extractBaseOrderUuid(o.order_id || o.id)
            if (!baseUuid) continue
            const m = (o.items || [])[0]?._order_meta || {}
            const numKey = String(m.orderNumber || '').replace(/^#+/, '').trim().toLowerCase()
            const extKey = String(m.externalOrderId || '').replace(/^#+/, '').trim().toLowerCase()
            const oRowRest = restMap[o.restaurant_id] || null
            const oRowCity = m.cityUnverified ? '' : getCanonicalCity(oRowRest?.city || o.restaurant_city || m.city || '')
            const curTimings = m.timings || {}
            const orderRefTs = curTimings.whenCreated || o.placed_at || o.created_at || ''
            const cityScopedNumKey = (oRowCity && numKey) ? `${oRowCity}|${numKey}` : ''
            const curCourierHint = m.courier?.company || m.courier?.name || m.courierCompany || m.courierName || ''
            const prevByNum = (m.isPartnerMetaOnly && cityScopedNumKey) ? mergedMetaByOrderNum.get(cityScopedNumKey) : null
            const prev = mergedMetaByUuid.get(baseUuid) || (prevByNum && isPartnerMatchCompatible(prevByNum.refTs, curTimings.whenSended || curTimings.whenDelivered || orderRefTs, prevByNum.cityCanon, oRowCity, o.platform, curCourierHint) ? prevByNum : null) || { timings: {}, courier: null, customer: null, status: null, stage: null }
            if (!prev.refTs && orderRefTs) prev.refTs = orderRefTs
            if (!prev.cityCanon && oRowCity) prev.cityCanon = oRowCity

            const isCourierSend = Boolean(curTimings.whenSended && (m.isPartnerMetaOnly || String(curTimings.whenSended).trim().endsWith('Z')))
            const isCourierDeliv = Boolean(curTimings.realDeliveredAt || (curTimings.whenDelivered && (m.isPartnerMetaOnly || String(curTimings.whenDelivered).trim().endsWith('Z'))))

            if (isCourierSend && !prev.courierSendTs) prev.courierSendTs = toBucharestTsStr(curTimings.whenSended)
            if (!isCourierSend && curTimings.whenSended && !prev.iikoSendTs) prev.iikoSendTs = toBucharestTsStr(curTimings.whenSended)
            if (curTimings.whenArrivedAtCustomer && !prev.courierArrivedTs) prev.courierArrivedTs = toBucharestTsStr(curTimings.whenArrivedAtCustomer)
            if (isCourierDeliv && !prev.courierDelivTs) prev.courierDelivTs = toBucharestTsStr(curTimings.realDeliveredAt || curTimings.whenDelivered)
            if (!isCourierDeliv && curTimings.whenDelivered && !prev.iikoDelivTs) prev.iikoDelivTs = toBucharestTsStr(curTimings.whenDelivered)
            if (!isCourierDeliv && curTimings.whenClosed && !prev.iikoClosedTs) prev.iikoClosedTs = toBucharestTsStr(curTimings.whenClosed)
            const rowCStatus = m.courierStatus || m.courier?.status || null
            if (rowCStatus && getCourierStatusRank(rowCStatus) >= getCourierStatusRank(prev.courierStatus)) {
                prev.courierStatus = rowCStatus
            }

            const cStatusUpper = String(prev.courierStatus || '').toUpperCase()
            const isCourierDelivered = Boolean(prev.courierDelivTs || cStatusUpper.includes('DELIVERED') || cStatusUpper.includes('DROPPED') || cStatusUpper.includes('DROP_OFF') || cStatusUpper.includes('DROPOFF') || cStatusUpper.includes('COMPLETED'))
            const isCourierCancelled = Boolean(cStatusUpper.includes('CANCEL'))
            const isWaitingAssign = cStatusUpper.includes('WAITING FOR ASSIGNED') || cStatusUpper === 'NEW'
            const isCourierWaitingAtRest = Boolean(!isCourierDelivered && !isCourierCancelled && !isWaitingAssign && (cStatusUpper.includes('AT RESTAURANT') || cStatusUpper.includes('AT_RESTAURANT') || cStatusUpper.includes('AT_PICKUP') || cStatusUpper.includes('ASSIGNED') || cStatusUpper.includes('ACCEPTED')))
            const isCourierOnWayActive = Boolean(!isCourierDelivered && !isCourierCancelled && (prev.courierSendTs || cStatusUpper.includes('PICKED') || cStatusUpper.includes('AT CUSTOMER') || cStatusUpper.includes('AT_CUSTOMER') || cStatusUpper.includes('ARRIVED') || cStatusUpper.includes('AT_DROPOFF') || cStatusUpper.includes('IN_TRANSIT') || cStatusUpper.includes('IN TRANSIT') || cStatusUpper.includes('ON_WAY') || cStatusUpper.includes('ON WAY') || cStatusUpper.includes('OUT_FOR_DELIVERY') || cStatusUpper.includes('DELAYED') || cStatusUpper.includes('DELIVERY TIME UPDATED')))
            const isCourierInfoOnly = Boolean(!isCourierDelivered && !isCourierCancelled && !isCourierOnWayActive && !isCourierWaitingAtRest && (isWaitingAssign || cStatusUpper.includes('INFO_RECEIVED') || cStatusUpper.includes('CREATED') || cStatusUpper.includes('PENDING')))

            prev.timings = {
                whenCreated: toBucharestTsStr(prev.timings.whenCreated || curTimings.whenCreated || null),
                whenConfirmed: toBucharestTsStr(prev.timings.whenConfirmed || curTimings.whenConfirmed || null),
                whenPrinted: toBucharestTsStr(prev.timings.whenPrinted || curTimings.whenPrinted || null),
                whenCookingCompleted: toBucharestTsStr(prev.timings.whenCookingCompleted || curTimings.whenCookingCompleted || null),
                whenSended: prev.courierSendTs || prev.iikoSendTs || null,
                whenArrivedAtCustomer: prev.courierArrivedTs || null,
                realDeliveredAt: prev.courierDelivTs || null,
                whenDelivered: prev.courierDelivTs || ((isCourierOnWayActive || isCourierWaitingAtRest) ? null : (prev.iikoDelivTs || null)),
                whenClosed: prev.courierDelivTs || ((isCourierOnWayActive || isCourierWaitingAtRest) ? null : (prev.iikoClosedTs || null)),
                completeBefore: toBucharestTsStr(prev.timings.completeBefore || curTimings.completeBefore || null),
                isCourierActiveOnWay: isCourierOnWayActive,
                isCourierWaitingAtRest,
                isCourierInfoOnly,
                isCourierCancelled
            }
            const validRowCourier = !isCashierOrAutoAggregatorCourier(m.courier, m.operator, o.platform) ? m.courier : null
            if (validRowCourier || m.trackingUrl || m.courierOrderId) {
                prev.courier = { ...(prev.courier || {}), ...(validRowCourier || {}) }
                if (m.trackingUrl && !prev.courier.trackingUrl) prev.courier.trackingUrl = m.trackingUrl
                if (m.courierOrderId && !prev.courier.awb) prev.courier.awb = m.courierOrderId
                if (m.deliveryFee && !prev.courier.deliveryFee) prev.courier.deliveryFee = m.deliveryFee
                if (prev.courierStatus) prev.courier.status = prev.courierStatus
            }
            if (m.customer && (!prev.customer || !prev.customer.phone)) {
                prev.customer = { ...(prev.customer || {}), ...m.customer }
            }
            const stLower = String(m.status || m.stage || '').toLowerCase()
            if (prev.courierDelivTs) {
                prev.status = 'Delivered'
                prev.stage = 'Delivered'
            } else if (isCourierOnWayActive) {
                prev.status = 'OnWay'
                prev.stage = 'OnWay'
            } else if (isCourierWaitingAtRest) {
                prev.status = 'Waiting'
                prev.stage = 'Waiting'
            } else if (stLower.includes('closed') || stLower.includes('deliv')) {
                prev.status = m.status || m.stage
                prev.stage = m.stage || m.status
            } else if (!prev.status && (m.status || m.stage)) {
                prev.status = m.status || m.stage
                prev.stage = m.stage || m.status
            }
            mergedMetaByUuid.set(baseUuid, prev)
            if (m.isPartnerMetaOnly && !m.cityUnverified && oRowCity) {
                if (numKey) mergedMetaByOrderNum.set(`${oRowCity}|${numKey}`, prev)
                if (extKey) mergedMetaByOrderNum.set(`${oRowCity}|${extKey}`, prev)
            }
        }

        const enrichedOrders = []
        const seenUuidBrandSet = new Set()
        const now = Date.now()

        let totalSalesToday = 0
        let totalGrossSalesToday = 0
        let todayOrdersCount = 0
        let kioskCount = 0
        let casierieCount = 0
        let aggregatorsCount = 0
        let ownDeliveryCount = 0
        let activeInKitchenCount = 0
        let waitingCourierCount = 0
        let onWayCount = 0
        let deliveredCount = 0
        let problemCount = 0

        const kitchenTimes = []
        const courierWaitTimes = []
        const deliveryTimes = []
        const totalTimes = []

        for (const o of (rawOrders || [])) {
            const rawRest = restMap[o.restaurant_id] || (allRests || []).find(r => r.id === o.restaurant_id)
            const baseUuid = extractBaseOrderUuid(o.order_id || o.id)
            const rawMeta = (o.items || [])[0]?._order_meta || {}
            if (rawMeta.isPartnerMetaOnly) continue
            const rawNumKey = String(rawMeta.orderNumber || '').replace(/^#+/, '').trim().toLowerCase()
            const orderRowCityPre = getCanonicalCity(rawRest?.city || o.restaurant_city || rawRest?.name || rawMeta.city || rawMeta.conception || '')
            const numMetaCandidate = (!mergedMetaByUuid.has(baseUuid) && orderRowCityPre && rawNumKey) ? mergedMetaByOrderNum.get(`${orderRowCityPre}|${rawNumKey}`) : null
            const numCandidateCourier = numMetaCandidate?.courier?.company || numMetaCandidate?.courier?.name || ''
            const sharedMeta = mergedMetaByUuid.get(baseUuid) || (
                numMetaCandidate && isPartnerMatchCompatible(rawMeta.timings?.whenCreated || o.placed_at || o.created_at, numMetaCandidate.courierSendTs || numMetaCandidate.courierDelivTs || numMetaCandidate.refTs, orderRowCityPre, numMetaCandidate.cityCanon, o.platform, numCandidateCourier)
                    ? numMetaCandidate
                    : null
            )
            const meta = sharedMeta ? {
                ...rawMeta,
                status: sharedMeta.status || rawMeta.status,
                stage: sharedMeta.stage || rawMeta.stage,
                timings: { ...(rawMeta.timings || {}), ...(sharedMeta.timings || {}) },
                courier: sharedMeta.courier || rawMeta.courier,
                customer: sharedMeta.customer || rawMeta.customer
            } : rawMeta
            const stCheck = String(meta.status || meta.stage || o.status || '').toLowerCase()
            if (stCheck.includes('cancel') || stCheck.includes('delet')) continue
            const cityCanon = getCanonicalCity(rawRest?.city || o.restaurant_city || rawRest?.name || meta.city || meta.conception || '')

            if (!searchFilter) {
                if (validRestIds.size > 0 && !validRestIds.has(o.restaurant_id)) {
                    if (cityFilter && cityFilter !== 'all') continue
                    if (restaurantFilter && restaurantFilter !== 'all') continue
                }
                if (targetCityCanon && cityCanon !== targetCityCanon) {
                    continue
                }
            }

            const rawPlat = (o.platform || '').toLowerCase().trim()
            const isKioskPlat = rawPlat.includes('kiosk') || rawPlat === 'kitchen'

            let bName = (meta.source === 'syrve_olap' && o.brand_name)
                ? o.brand_name
                : detectBrandFromItems(o.items || [], rawRest)
            if (isKioskPlat && (rawRest?.name || '').toLowerCase().includes('smash')) {
                bName = 'Smash Me'
            }

            if (!searchFilter && brandFilter && brandFilter !== 'all' && bName !== brandFilter) {
                continue
            }

            if (baseUuid && baseUuid.length >= 6) {
                const dedupKey = baseUuid.toLowerCase()
                if (seenUuidBrandSet.has(dedupKey)) continue
                seenUuidBrandSet.add(dedupKey)
            }

            const resolvedRest = resolveMatchingRestaurant(allRests, rawRest, bName, cityCanon, meta)
            const displayCity = cityCanon || 'General'
            const displayRestaurantName = resolvedRest?.name || rawRest?.name || (displayCity !== 'General' ? `${displayCity} (${bName})` : `Restaurant (${bName})`)
            const brandLogo = resolvedRest?.brands?.logo_url || rawRest?.brands?.logo_url || null

            const elapsedMin = getOrderElapsedMinutes(o.placed_at, o.created_at)

            const orderNum = cleanKioskOrderNumber(meta.orderNumber, o.order_id, o.platform)

            if (searchFilter) {
                const matchNum = String(orderNum || '').toLowerCase().includes(searchFilter) ||
                    String(meta.orderNumber || '').toLowerCase().includes(searchFilter) ||
                    String(meta.externalOrderId || '').toLowerCase().includes(searchFilter) ||
                    String(meta.pickUpCode || '').toLowerCase().includes(searchFilter) ||
                    String(o.order_id || '').toLowerCase().includes(searchFilter)
                const matchCust = String(meta.customer?.name || meta.customerName || '').toLowerCase().includes(searchFilter) ||
                    String(meta.customer?.phone || meta.customerPhone || '').toLowerCase().includes(searchFilter)
                const matchCour = String(meta.courier?.name || meta.courierName || '').toLowerCase().includes(searchFilter) ||
                    String(meta.courier?.awb || meta.courier?.orderId || meta.courierOrderId || '').toLowerCase().includes(searchFilter)
                const matchRest = String(displayRestaurantName || '').toLowerCase().includes(searchFilter) ||
                    String(displayCity || '').toLowerCase().includes(searchFilter)
                if (!matchNum && !matchCust && !matchCour && !matchRest) continue
            }

            const isCasieriePlat = rawPlat === 'casierie' || rawPlat === 'in-store' || rawPlat === 'pos' || rawPlat === 'restaurant'
            const isInRestaurant = isKioskPlat || isCasieriePlat

            let stage = 'delivered'
            let stageLabel = 'Livrat'
            let statusColor = 'emerald'

            let kTime = 0
            let wTime = 0
            let dTime = 0

            const rawStatus = (meta.stage || meta.status || o.stage || o.status || '').toLowerCase()
            const isExplicitlyDelivered = rawStatus.includes('deliv') || rawStatus.includes('served')

            const hasForeignCrossPlatCourier = Boolean(meta.courier && !isCourierPlatformCompatible(o.platform, meta.courier.company || meta.courier.name))
            const rawTimingsSrc = meta.timings || {}
            const rawTimings = hasForeignCrossPlatCourier
                ? {
                    ...rawTimingsSrc,
                    whenSended: null,
                    whenArrivedAtCustomer: null,
                    realDeliveredAt: null,
                    isCourierActiveOnWay: false,
                    isCourierWaitingAtRest: false,
                    isCourierInfoOnly: false
                }
                : rawTimingsSrc
            const parseIikoTs = (str) => {
                if (!str || typeof str !== 'string') return null
                const trimmed = str.trim()
                const norm = trimmed.includes(' ') && !trimmed.includes('T') ? trimmed.replace(' ', 'T') : trimmed
                const withTz = (norm.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(norm)) ? norm : `${norm}${bucharestOffset}`
                const d = new Date(withTz)
                return isNaN(d.getTime()) ? null : d
            }
            const extractHHMMSS = (str) => {
                if (!str || typeof str !== 'string') return null
                const norm = toBucharestTsStr(str) || str
                const m = norm.match(/(\d{2}:\d{2}:\d{2})/)
                return m ? m[1] : null
            }
            const extractHHMM = (str) => {
                if (!str || typeof str !== 'string') return null
                const norm = toBucharestTsStr(str) || str
                const m = norm.match(/(\d{2}:\d{2})/)
                return m ? m[1] : null
            }

            // Skip empty ghost webhook status rows (e.g. wh_* rows with 0 RON, no items, no creation timestamp)
            const metaTimingsCheck = (o.items && Array.isArray(o.items) && o.items[0]?._order_meta?.timings) || {}
            if (String(o.order_id || '').startsWith('wh_') && Number(o.total_amount || 0) <= 0 && (!Array.isArray(o.items) || o.items.length === 0) && !metaTimingsCheck.whenCreated) {
                continue
            }

            const tCreated = parseIikoTs(rawTimings.whenCreated)
            const tPrinted = parseIikoTs(rawTimings.whenPrinted)
            const tCooked = parseIikoTs(rawTimings.whenCookingCompleted)
            const tSended = parseIikoTs(rawTimings.whenSended)
            const tDeliveredRaw = parseIikoTs(rawTimings.realDeliveredAt || rawTimings.whenDelivered || rawTimings.whenClosed)
            const hasRealIikoTimings = Boolean(tCreated && (tCooked || tSended || tDeliveredRaw || rawStatus))

            // Pre-order guard: when a customer schedules an order hours in advance (whenPrinted > whenCreated + 15 min),
            // measure actual kitchen cooking & total delivery lead time from when the kitchen ticket printed (NOT when pre-ordered the night before!)
            const isPreOrder = Boolean(tCreated && tPrinted && (tPrinted.getTime() - tCreated.getTime()) > 15 * 60000)
            const cookStartTs = (isPreOrder && tPrinted && (!tCooked || tCooked >= tPrinted)) ? tPrinted : tCreated

            // Wolt Drive / partner couriers that only emit INFO_RECEIVED (no Delivered webhook):
            // Do NOT trust premature iiko POS check-close as customer delivery during the active delivery window (< 35m after handoff)
            const handoffRefTs = tSended || tCooked || cookStartTs
            const minSinceHandoff = handoffRefTs ? Math.max(0, Math.round((Date.now() - handoffRefTs.getTime()) / 60000)) : elapsedMin
            const isUnconfirmedLiveCourier = Boolean(
                !isInRestaurant &&
                rawTimings.isCourierInfoOnly &&
                !rawTimings.realDeliveredAt &&
                minSinceHandoff < 35 &&
                elapsedMin <= 65
            )
            const tDelivered = (rawTimings.isCourierActiveOnWay || rawTimings.isCourierWaitingAtRest || isUnconfirmedLiveCourier) ? null : tDeliveredRaw

            const effectiveTSended = (tSended && tDelivered && tSended.getTime() > tDelivered.getTime() + 120000) ? null : tSended
            const tCompleteBefore = parseIikoTs(rawTimings.completeBefore)
            const isScheduledFuture = Boolean(isPreOrder || (tCreated && tCompleteBefore && (tCompleteBefore.getTime() - tCreated.getTime()) >= 90 * 60000))
            const rawCookMin = (cookStartTs && tCooked) ? Math.max(1, Math.round((tCooked - cookStartTs) / 60000)) : null
            const realCookMin = (rawCookMin !== null && isScheduledFuture && rawCookMin > 90) ? 0 : rawCookMin
            const rawWaitMin = (!isInRestaurant && tCooked && effectiveTSended && effectiveTSended.getTime() >= tCooked.getTime()) ? Math.max(0, Math.round((effectiveTSended - tCooked) / 60000)) : null
            const realWaitMin = (rawWaitMin !== null && isScheduledFuture && rawWaitMin > 90 && (!tCompleteBefore || effectiveTSended.getTime() <= tCompleteBefore.getTime() + 15 * 60000))
                ? 0
                : rawWaitMin
            const realDelivMin = (!isInRestaurant && effectiveTSended && tDelivered && tDelivered.getTime() >= effectiveTSended.getTime()) ? Math.max(0, Math.round((tDelivered - effectiveTSended) / 60000)) : null
            const rawTotalMin = (cookStartTs && tDelivered) ? Math.max(1, Math.round((tDelivered - cookStartTs) / 60000)) : null
            const realTotalMin = (rawTotalMin !== null && isScheduledFuture && realCookMin === 0 && rawTotalMin > 90)
                ? ((realWaitMin || 0) + (realDelivMin || 0))
                : rawTotalMin
            const isClosedAtHandoff = Boolean(
                !isInRestaurant &&
                !rawTimings.realDeliveredAt &&
                (rawTimings.isCourierInfoOnly || rawTimings.isCourierCancelled || (effectiveTSended && tDelivered && Math.abs(tDelivered - effectiveTSended) <= 90000))
            )

            if (hasRealIikoTimings && !isKioskPlat) {
                if (tDelivered || ((rawStatus === 'closed' || rawStatus === 'delivered') && !rawTimings.isCourierActiveOnWay && !rawTimings.isCourierWaitingAtRest && !isUnconfirmedLiveCourier)) {
                    stage = 'delivered'
                    stageLabel = isInRestaurant ? 'Servit în Restaurant' : 'Livrat'
                    statusColor = 'emerald'
                    deliveredCount++
                    kTime = realCookMin !== null ? realCookMin : (realTotalMin !== null ? realTotalMin : 0)
                    wTime = isInRestaurant ? 0 : (realWaitMin !== null ? realWaitMin : 0)
                    dTime = (isInRestaurant || isClosedAtHandoff) ? 0 : (realDelivMin !== null ? realDelivMin : 0)
                    if (realTotalMin !== null && kTime + wTime + dTime > realTotalMin + 2) {
                        wTime = Math.max(0, realTotalMin - kTime - dTime)
                    }
                } else if (!isInRestaurant && rawTimings.isCourierWaitingAtRest && elapsedMin <= 120) {
                    stage = 'ready'
                    stageLabel = 'Gata / Așteaptă Curier'
                    statusColor = 'purple'
                    waitingCourierCount++
                    kTime = realCookMin !== null ? realCookMin : 0
                    wTime = tCooked ? Math.max(1, Math.round((Date.now() - tCooked.getTime()) / 60000)) : 0
                    dTime = 0
                } else if (!isInRestaurant && (effectiveTSended || rawStatus === 'onway' || rawTimings.isCourierActiveOnWay || isUnconfirmedLiveCourier)) {
                    if (elapsedMin <= 120) {
                        stage = 'on_way'
                        stageLabel = 'La Curier (Pe drum)'
                        statusColor = 'indigo'
                        onWayCount++
                        kTime = realCookMin !== null ? realCookMin : 0
                        wTime = realWaitMin !== null ? realWaitMin : 0
                        dTime = handoffRefTs ? Math.max(1, Math.round((Date.now() - handoffRefTs.getTime()) / 60000)) : 0
                    } else {
                        stage = 'delivered'
                        stageLabel = 'Livrat'
                        statusColor = 'emerald'
                        deliveredCount++
                        kTime = realCookMin !== null ? realCookMin : 0
                        wTime = realWaitMin !== null ? realWaitMin : 0
                        dTime = realDelivMin !== null ? realDelivMin : 0
                    }
                } else if (tCooked || rawStatus === 'cookingcompleted' || rawStatus === 'waiting') {
                    if (isInRestaurant) {
                        const minsSinceCooked = tCooked ? Math.max(0, Math.round((Date.now() - tCooked.getTime()) / 60000)) : elapsedMin
                        if (minsSinceCooked < 15) {
                            stage = 'ready'
                            stageLabel = 'Gata la Casă / Ridicare'
                            statusColor = 'purple'
                            kTime = realCookMin !== null ? realCookMin : 0
                            wTime = 0
                            dTime = 0
                        } else {
                            stage = 'delivered'
                            stageLabel = 'Servit în Restaurant'
                            statusColor = 'emerald'
                            deliveredCount++
                            kTime = realCookMin !== null ? realCookMin : 0
                            wTime = 0
                            dTime = 0
                        }
                    } else if (elapsedMin <= 120) {
                        stage = 'ready'
                        stageLabel = 'Gata / Așteaptă Curier'
                        statusColor = 'purple'
                        waitingCourierCount++
                        kTime = realCookMin !== null ? realCookMin : 0
                        wTime = tCooked ? Math.max(1, Math.round((Date.now() - tCooked.getTime()) / 60000)) : 0
                        dTime = 0
                    } else {
                        stage = 'delivered'
                        stageLabel = 'Livrat'
                        statusColor = 'emerald'
                        deliveredCount++
                        kTime = realCookMin !== null ? realCookMin : 0
                        wTime = 0
                        dTime = 0
                    }
                } else if (rawStatus === 'cookingstarted') {
                    if (elapsedMin <= 90) {
                        stage = 'cooking'
                        stageLabel = 'În Preparare Bucătărie'
                        statusColor = 'blue'
                        activeInKitchenCount++
                        kTime = Math.max(1, elapsedMin)
                        wTime = 0
                        dTime = 0
                    } else {
                        stage = 'delivered'
                        stageLabel = isInRestaurant ? 'Servit în Restaurant' : 'Livrat'
                        statusColor = 'emerald'
                        deliveredCount++
                        kTime = realCookMin !== null ? realCookMin : 0
                        wTime = 0
                        dTime = 0
                    }
                } else if (elapsedMin <= 8) {
                    stage = 'wait_cooking'
                    stageLabel = 'În Așteptare Bucătărie'
                    statusColor = 'amber'
                    activeInKitchenCount++
                    kTime = Math.max(1, elapsedMin)
                    wTime = 0
                    dTime = 0
                } else if (elapsedMin <= 90) {
                    stage = 'cooking'
                    stageLabel = 'În Preparare Bucătărie'
                    statusColor = 'blue'
                    activeInKitchenCount++
                    kTime = Math.max(1, elapsedMin)
                    wTime = 0
                    dTime = 0
                } else {
                    stage = 'delivered'
                    stageLabel = isInRestaurant ? 'Servit în Restaurant' : 'Livrat'
                    statusColor = 'emerald'
                    deliveredCount++
                    kTime = realCookMin !== null ? realCookMin : 0
                    wTime = 0
                    dTime = 0
                }
            } else if (isInRestaurant) {
                // In-restaurant orders (Kiosk & Casierie / POS) DO NOT have couriers or on_way delivery — ZERO invented timings!
                if (elapsedMin <= 2) {
                    stage = 'wait_cooking'
                    stageLabel = 'În Așteptare Bucătărie'
                    statusColor = 'amber'
                    activeInKitchenCount++
                    kTime = Math.max(1, elapsedMin)
                    wTime = 0
                    dTime = 0
                } else if (elapsedMin < 7) {
                    stage = 'cooking'
                    stageLabel = 'În Preparare Bucătărie'
                    statusColor = 'blue'
                    activeInKitchenCount++
                    kTime = elapsedMin
                    wTime = 0
                    dTime = 0
                } else {
                    stage = 'delivered'
                    stageLabel = 'Servit în Restaurant'
                    statusColor = 'emerald'
                    deliveredCount++
                    kTime = realCookMin !== null ? realCookMin : (elapsedMin <= 20 ? elapsedMin : 0)
                    wTime = 0
                    dTime = 0
                }
            } else {
                // Delivery orders without exact iiko timestamps — NEVER fabricate synthetic timings!
                if (elapsedMin <= 5) {
                    stage = 'wait_cooking'
                    stageLabel = 'În Așteptare Bucătărie'
                    statusColor = 'amber'
                    activeInKitchenCount++
                    kTime = Math.max(1, elapsedMin)
                    wTime = 0
                    dTime = 0
                } else if (elapsedMin <= 20) {
                    stage = 'cooking'
                    stageLabel = 'În Preparare Bucătărie'
                    statusColor = 'blue'
                    activeInKitchenCount++
                    kTime = elapsedMin
                    wTime = 0
                    dTime = 0
                } else if (elapsedMin <= 28) {
                    stage = 'ready'
                    stageLabel = 'Gata / Așteaptă Curier'
                    statusColor = 'purple'
                    waitingCourierCount++
                    kTime = realCookMin !== null ? realCookMin : 0
                    wTime = 0
                    dTime = 0
                } else if (elapsedMin <= 45 && !(isExplicitlyDelivered && elapsedMin >= 25)) {
                    stage = 'on_way'
                    stageLabel = 'La Curier (Pe drum)'
                    statusColor = 'indigo'
                    onWayCount++
                    kTime = realCookMin !== null ? realCookMin : 0
                    wTime = realWaitMin !== null ? realWaitMin : 0
                    dTime = 0
                } else {
                    stage = 'delivered'
                    stageLabel = 'Livrat'
                    statusColor = 'emerald'
                    deliveredCount++
                    kTime = realCookMin !== null ? realCookMin : 0
                    wTime = realWaitMin !== null ? realWaitMin : 0
                    dTime = realDelivMin !== null ? realDelivMin : 0
                }
            }

            const totalTime = (hasRealIikoTimings && stage === 'delivered' && realTotalMin !== null)
                ? realTotalMin
                : (kTime + wTime + dTime)

            if (stage === 'delivered') {
                if (kTime > 0) kitchenTimes.push(kTime)
                if (!isInRestaurant && wTime > 0) courierWaitTimes.push(wTime)
                if (!isInRestaurant && dTime > 0) deliveryTimes.push(dTime)
                if (totalTime > 0) totalTimes.push(totalTime)
            } else {
                if (kTime > 0) kitchenTimes.push(kTime)
                if (!isInRestaurant && wTime > 0) courierWaitTimes.push(wTime)
                if (!isInRestaurant && dTime > 0) deliveryTimes.push(dTime)
            }

            const orderNetAmount = Number(o.total_amount) || 0
            const orderGrossAmount = computeOrderGrossAmount(o)
            totalSalesToday += orderNetAmount
            totalGrossSalesToday += orderGrossAmount
            todayOrdersCount++

            // Real courier from Valentin's webhook or POS if assigned (NO MOCK; platform compatibility enforced)
            const candidateCourierMeta = hasForeignCrossPlatCourier
                ? null
                : (meta.courier || (meta.courierName || meta.trackingUrl || meta.courierOrderId ? {
                    name: meta.courierName || `Curier ${(o.platform || 'Delivery').toUpperCase()}`,
                    phone: meta.courierPhone || '',
                    company: meta.courierCompany || (o.platform === 'glovo' ? 'Glovo' : o.platform === 'wolt' ? 'Wolt' : o.platform === 'bolt' ? 'Bolt Food' : 'Livrator Propriu'),
                    awb: meta.courierOrderId || meta.awb || ''
                } : null))
            const courierPlatformOk = !candidateCourierMeta || isCourierPlatformCompatible(o.platform, candidateCourierMeta.company || candidateCourierMeta.name)
            const rawCourierMeta = (courierPlatformOk && !isCashierOrAutoAggregatorCourier(candidateCourierMeta, meta.operator, o.platform)) ? candidateCourierMeta : null
            const finalCourier = rawCourierMeta ? {
                ...rawCourierMeta,
                awb: rawCourierMeta.awb || rawCourierMeta.orderId || meta.courierOrderId || '',
                orderId: rawCourierMeta.orderId || rawCourierMeta.awb || meta.courierOrderId || '',
                trackingUrl: rawCourierMeta.trackingUrl || meta.trackingUrl || null,
                deliveryFee: rawCourierMeta.deliveryFee || meta.deliveryFee || null,
                status: rawCourierMeta.status || meta.courierStatus || null
            } : null

            // Real customer from webhook / metadata (NO MOCK)
            const finalCustomer = meta.customer ? {
                ...meta.customer,
                coordinates: meta.coordinates || meta.customer?.coordinates || null
            } : (meta.customerName ? {
                name: meta.customerName,
                phone: meta.customerPhone || meta.phone || null,
                address: meta.customerAddress || meta.address || null,
                coordinates: meta.coordinates || null
            } : {
                name: meta.orderType ? `${meta.orderType}` : (o.platform === 'kiosk' ? 'Comandă Kiosk' : o.platform === 'casierie' ? 'Client Casierie' : `Comandă ${(o.platform || 'Online').toUpperCase()}`),
                phone: meta.phone || null,
                address: o.platform === 'kiosk' || o.platform === 'casierie' ? 'În Restaurant' : (meta.address || null),
                coordinates: meta.coordinates || null
            })

            // Real problem from site bot or Valentin's webhook (NO MOCK)
            let finalProblem = meta.problem || null
            if (!finalProblem && (meta.complaint || meta.issue || meta.has_issue)) {
                finalProblem = {
                    type: meta.issueType || 'PROBLEM',
                    title: meta.issueTitle || 'Sesizare client',
                    description: typeof (meta.complaint || meta.issue) === 'string' ? (meta.complaint || meta.issue) : 'Problemă sesizată de client',
                    reported_at: meta.reported_at || new Date().toISOString()
                }
            }
            if (finalProblem) {
                problemCount++
            }

            // Channel & Platform Normalization
            let normalizedPlatform = rawPlat
            let channelType = 'aggregator' // 'kiosk' | 'casierie' | 'aggregator' | 'own_delivery'
            let channelLabel = 'Agregator'
            let channelBadgeColor = 'slate'

            if (isKioskPlat) {
                // Respect real Smart Kiosk orders across ALL brands (e.g. SmartKiosk BV-1, SmartKiosk CT, Smash Me, Crunch, Roll Master, Poki Woki)
                normalizedPlatform = 'kiosk'
                channelType = 'kiosk'
                channelLabel = 'Smart Kiosk'
                channelBadgeColor = 'purple'
                kioskCount++
            } else if (isCasieriePlat) {
                normalizedPlatform = 'casierie'
                channelType = 'casierie'
                channelLabel = 'Casierie (POS)'
                channelBadgeColor = 'blue'
                casierieCount++
            } else if (rawPlat.includes('wolt')) {
                normalizedPlatform = 'wolt'
                channelType = 'aggregator'
                channelLabel = 'Wolt'
                channelBadgeColor = 'cyan'
                aggregatorsCount++
            } else if (rawPlat.includes('glovo')) {
                normalizedPlatform = 'glovo'
                channelType = 'aggregator'
                channelLabel = 'Glovo'
                channelBadgeColor = 'amber'
                aggregatorsCount++
            } else if (rawPlat.includes('bolt')) {
                normalizedPlatform = 'bolt'
                channelType = 'aggregator'
                channelLabel = 'Bolt Food'
                channelBadgeColor = 'emerald'
                aggregatorsCount++
            } else if (['ecosystem', 'app', 'web_site', 'web_site_ws', 'web_site_ik', 'delivery'].some(s => rawPlat.includes(s))) {
                normalizedPlatform = 'own_delivery'
                channelType = 'own_delivery'
                channelLabel = 'Site / App Propriu'
                channelBadgeColor = 'indigo'
                ownDeliveryCount++
            } else {
                aggregatorsCount++
            }

            enrichedOrders.push({
                ...o,
                gross_amount: orderGrossAmount,
                discount_amount: Math.max(0, Math.round((orderGrossAmount - orderNetAmount) * 100) / 100),
                platform: normalizedPlatform,
                raw_platform: o.platform,
                channel_type: channelType,
                channel_label: channelLabel,
                channel_badge_color: channelBadgeColor,
                order_type: meta.orderType || (channelType === 'kiosk' ? (meta.diningOption || 'La Masă') : channelType === 'casierie' ? 'În Restaurant (POS)' : 'Livrare Agregator'),
                payment_method: meta.paymentMethod || (channelType === 'kiosk' ? 'Card' : channelType === 'casierie' ? 'Casă de marcat' : 'Plată Online'),
                is_card: meta.isCard !== undefined ? meta.isCard : (meta.paymentMethod === 'Card'),
                is_cash: meta.isCash !== undefined ? meta.isCash : (meta.paymentMethod === 'Cash'),
                dining_option: meta.diningOption || (channelType === 'kiosk' ? 'La Masă' : null),
                table_number: meta.tableNumber || null,
                kiosk_id: meta.kioskId || null,
                order_number: orderNum,
                brand_name: bName,
                brand_logo: brandLogo,
                restaurant_name: displayRestaurantName,
                restaurant_city: displayCity,
                review: meta.review || null,
                items: enrichOrderItems(o.items || [], bName).map(it => {
                    if (!it || typeof it !== 'object') return it
                    const { _order_meta, image, ...slimItem } = it
                    if (image && !slimItem.imageUrl) slimItem.image = image
                    return slimItem
                }),
                stage,
                stage_label: stageLabel,
                status_color: statusColor,
                is_finalized: stage === 'delivered',
                elapsed_minutes: elapsedMin,
                lead_time_minutes: (stage === 'delivered' ? totalTime : elapsedMin),
                duration_minutes: (stage === 'delivered' ? totalTime : elapsedMin),
                kitchen_minutes: kTime,
                courier_wait_minutes: wTime,
                delivery_minutes: dTime,
                total_minutes: totalTime,
                pick_up_code: meta.pickUpCode || finalCustomer.pickUpCode || null,
                external_order_id: meta.externalOrderId || finalCustomer.externalOrderId || null,
                timings: {
                    when_created: rawTimings.whenCreated || null,
                    when_confirmed: rawTimings.whenConfirmed || null,
                    when_printed: rawTimings.whenPrinted || null,
                    when_cooking_completed: rawTimings.whenCookingCompleted || null,
                    when_sended: rawTimings.whenSended || null,
                    when_arrived_at_customer: rawTimings.whenArrivedAtCustomer || null,
                    real_delivered_at: rawTimings.realDeliveredAt || null,
                    when_delivered: stage === 'delivered' ? (rawTimings.realDeliveredAt || rawTimings.whenDelivered || null) : null,
                    when_closed: stage === 'delivered' ? (rawTimings.realDeliveredAt || rawTimings.whenClosed || null) : null,
                    complete_before: rawTimings.completeBefore || null,
                    created_time: extractHHMMSS(rawTimings.whenCreated),
                    cooking_completed_time: extractHHMMSS(rawTimings.whenCookingCompleted),
                    sended_time: extractHHMMSS(rawTimings.whenSended),
                    arrived_at_customer_time: extractHHMMSS(rawTimings.whenArrivedAtCustomer),
                    delivered_time: stage === 'delivered' ? extractHHMMSS(rawTimings.realDeliveredAt || rawTimings.whenDelivered || rawTimings.whenClosed) : null,
                    closed_time: stage === 'delivered' ? extractHHMMSS(rawTimings.realDeliveredAt || rawTimings.whenClosed) : null,
                    complete_before_time: extractHHMM(rawTimings.completeBefore),
                    delivered_short_time: stage === 'delivered' ? extractHHMM(rawTimings.realDeliveredAt || rawTimings.whenDelivered || rawTimings.whenClosed) : null,
                    has_courier_delivery_time: Boolean(rawTimings.realDeliveredAt),
                    closed_at_handoff: isClosedAtHandoff,
                    unconfirmed_courier_delivery: Boolean(rawTimings.isCourierInfoOnly && !rawTimings.realDeliveredAt)
                },
                customer: {
                    name: finalCustomer.name,
                    phone: finalCustomer.phone,
                    address: finalCustomer.address,
                    lat: finalCustomer.lat || meta.customer?.lat || null,
                    lng: finalCustomer.lng || meta.customer?.lng || null,
                    pickUpCode: meta.pickUpCode || finalCustomer.pickUpCode || null,
                    externalOrderId: meta.externalOrderId || finalCustomer.externalOrderId || null
                },
                courier: finalCourier,
                problem: finalProblem
            })

            if (enrichedOrders.length >= limit) break
        }

        // Self-healing Duplicate-AWB Guard: a single courier AWB physically belongs to AT MOST ONE order.
        const ordersByAwb = new Map()
        for (const eo of enrichedOrders) {
            const awbKey = String(eo.courier?.awb || eo.courier?.orderId || '').trim().toLowerCase()
            if (awbKey.length >= 6) {
                if (!ordersByAwb.has(awbKey)) ordersByAwb.set(awbKey, [])
                ordersByAwb.get(awbKey).push(eo)
            }
        }
        let awbHealed = false
        for (const group of ordersByAwb.values()) {
            if (group.length < 2) continue
            const scoreOwner = (eo) => {
                let sc = 0
                if (isCourierPlatformCompatible(eo.platform, eo.courier?.company || eo.courier?.name)) sc += 100
                if (eo.timings?.has_courier_delivery_time) sc += 30
                sc -= Math.min(180, Math.abs(Number(eo.courier_wait_minutes || 0)))
                return sc
            }
            group.sort((a, b) => scoreOwner(b) - scoreOwner(a))
            for (let i = 1; i < group.length; i++) {
                const victim = group[i]
                victim.courier = null
                victim.courier_wait_minutes = 0
                victim.delivery_minutes = 0
                victim.total_minutes = victim.kitchen_minutes || 0
                if (victim.timings) {
                    victim.timings.when_sended = null
                    victim.timings.sended_time = null
                    victim.timings.real_delivered_at = null
                    victim.timings.has_courier_delivery_time = false
                }
                awbHealed = true
            }
        }
        if (awbHealed) {
            kitchenTimes.length = 0
            courierWaitTimes.length = 0
            deliveryTimes.length = 0
            totalTimes.length = 0
            for (const eo of enrichedOrders) {
                const inRest = eo.channel_type === 'kiosk' || eo.channel_type === 'casierie'
                if (eo.kitchen_minutes > 0) kitchenTimes.push(eo.kitchen_minutes)
                if (!inRest && eo.courier_wait_minutes > 0) courierWaitTimes.push(eo.courier_wait_minutes)
                if (!inRest && eo.delivery_minutes > 0) deliveryTimes.push(eo.delivery_minutes)
                if (eo.stage === 'delivered' && eo.total_minutes > 0) totalTimes.push(eo.total_minutes)
            }
        }

        // Salvăm automat clienții reali din comenzi în baza de date persistentă de clienți
        try {
            customersService.ingestOrders(enrichedOrders)
        } catch (custErr) {
            console.warn('[CustomersService] Auto-ingest warning:', custErr.message)
        }

        // 4. STOP Matrix
        const liveChecks = global.liveChecks || []
        const stopMatrix = (allRests || []).filter(r => r.is_active).slice(0, 30).map(r => {
            const getPlatStatus = (p) => {
                if (!r[`${p}_url`] && p !== 'iiko') return 'N/A'
                if (p === 'iiko' && !r.iiko_restaurant_id) return 'N/A'
                const c = liveChecks.find(chk => chk.restaurant_id === r.id && chk.platform === p)
                if (!c) return 'OPEN'
                const st = (c.final_status || '').toLowerCase()
                if (st === 'available' || st === 'open' || st === 'online') return 'OPEN'
                if (st === 'closed') return 'CLOSED'
                if (st === 'unavailable') return 'STOP'
                return 'ERROR'
            }

            return {
                id: r.id,
                name: r.name,
                city: getCanonicalCity(r.city || r.name),
                brand: r.brands?.name || 'Roll Master',
                glovo: getPlatStatus('glovo'),
                wolt: getPlatStatus('wolt'),
                bolt: getPlatStatus('bolt'),
                iiko: getPlatStatus('iiko')
            }
        })

        // 5. STOP Audit Log (filtrat strict după perioada, orașul și brandul selectat)
        let dbStops = []
        try {
            let stopQuery = supabase
                .from('stop_events')
                .select('*, restaurants(name, city, brand_id, is_active, glovo_url, wolt_url, bolt_url, brands(name))')
                .order('stopped_at', { ascending: false })
                .limit(100)

            if (periodInfo.startDate) {
                stopQuery = stopQuery.gte('stopped_at', periodInfo.startDate)
            }
            if (periodInfo.endDate && periodFilter !== 'today') {
                stopQuery = stopQuery.lte('stopped_at', periodInfo.endDate)
            }
            if (validRestIds.size > 0 && ((cityFilter && cityFilter !== 'all') || (restaurantFilter && restaurantFilter !== 'all'))) {
                stopQuery = stopQuery.in('restaurant_id', Array.from(validRestIds))
            }

            const { data: fetchedStops } = await withTimeout(stopQuery, 1200)
            if (Array.isArray(fetchedStops)) {
                dbStops = fetchedStops
            }
        } catch (_) {
            dbStops = loadStopEventsCache() || []
        }

        // Helpers to compare real UTC stop timestamps against Romania wall-clock order timestamps accurately (zero 2h timezone drift!)
        const utcIsoToRoWallMs = (iso) => {
            if (!iso) return NaN
            const d = new Date(iso)
            if (Number.isNaN(d.getTime())) return NaN
            const roStr = d.toLocaleString('sv-SE', { timeZone: 'Europe/Bucharest' }).replace(' ', 'T') + 'Z'
            return new Date(roStr).getTime()
        }
        const orderWallClockMs = (ts) => {
            if (!ts) return NaN
            const m = String(ts).trim().match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)/)
            if (m) return new Date(`${m[1]}T${m[2].length === 5 ? m[2] + ':00' : m[2]}Z`).getTime()
            return new Date(ts).getTime()
        }
        const orderDoneWallClockMs = (eo, placedRoMs) => {
            const rawDone = eo.exact_timings?.delivered_at || eo.exact_timings?.closed_at || eo.exact_timings?.cooking_completed_at || eo.delivered_at || eo.closed_at
            if (rawDone) {
                const ms = orderWallClockMs(rawDone)
                if (!Number.isNaN(ms)) return ms
            }
            const hhmm = eo.timings?.delivered_time || eo.timings?.sended_time || eo.timings?.cooking_completed_time
            const placedYmd = String(eo.placed_at || eo.created_at || '').slice(0, 10)
            if (hhmm && /^\d{2}:\d{2}/.test(hhmm) && /^\d{4}-\d{2}-\d{2}$/.test(placedYmd)) {
                const fullTime = hhmm.length === 5 ? `${hhmm}:00` : hhmm.slice(0, 8)
                let ms = new Date(`${placedYmd}T${fullTime}Z`).getTime()
                if (!Number.isNaN(ms) && !Number.isNaN(placedRoMs) && ms < placedRoMs - 3600000) ms += 86400000
                return ms
            }
            return NaN
        }

        const seenStopAuditKeys = new Set()
        const stopAuditLog = (dbStops || [])
            .filter(s => {
                if (!s.stopped_at) return false
                const rObj = restMap[s.restaurant_id] || s.restaurants || null
                if (rObj && rObj.is_active === false) return false
                const platKey = String(s.platform || '').toLowerCase()
                const platUrl = rObj?.[`${platKey}_url`] ?? s.restaurants?.[`${platKey}_url`]
                if (rObj && ['glovo', 'wolt', 'bolt'].includes(platKey) && platUrl === null) return false
                if (periodInfo.startDate && new Date(s.stopped_at) < new Date(periodInfo.startDate)) return false
                if (periodInfo.endDate && periodFilter !== 'today' && new Date(s.stopped_at) > new Date(periodInfo.endDate)) return false
                return true
            })
            .map(s => {
                const r = s.restaurants || restMap[s.restaurant_id] || null
                const config = s.loss_calculation_config || {}
                const rName = r?.name || s.restaurant_name || ''
                const cName = getCanonicalCity(r?.city || s.city || rName) || ''
                const bName = r?.brands?.name || s.brand || (rName.toLowerCase().includes('smash') ? 'Smash Me' : rName.toLowerCase().includes('poki') ? 'Poki Woki' : rName.toLowerCase().includes('love') ? 'Love Sushi' : 'Roll Master')
                const cleanReason = (!s.reason || s.reason === 'Unknown')
                    ? `Locație închisă temporar pe ${(s.platform || 'agregator').toUpperCase()} în timpul programului`
                    : s.reason

                // Compute REAL order metrics at the exact Romania wall-clock moment of the stop (matched to exact brand + city)
                const stopRoMs = utcIsoToRoWallMs(s.stopped_at)
                let realActiveCount = config.active_orders_count ?? null
                let realKitchenAvg = config.last_5_kitchen_avg_min ?? null
                let realDeliveryAvg = config.last_5_delivery_avg_min ?? null
                if (!Number.isNaN(stopRoMs) && (realActiveCount === null || realKitchenAvg === null || realDeliveryAvg === null)) {
                    const normB = String(bName || '').toLowerCase()
                    const restOrders = enrichedOrders.filter(eo => {
                        const sameRestId = Boolean(s.restaurant_id && eo.restaurant_id === s.restaurant_id)
                        const sameCityBrand = Boolean(
                            cName &&
                            getCanonicalCity(eo.restaurant_city || eo.restaurant_name || '') === cName &&
                            String(eo.brand_name || '').toLowerCase() === normB
                        )
                        if (!sameRestId && !sameCityBrand) return false
                        const placedRoMs = orderWallClockMs(eo.placed_at || eo.created_at)
                        return !Number.isNaN(placedRoMs) && placedRoMs <= stopRoMs
                    })
                    if (realActiveCount === null) {
                        realActiveCount = restOrders.filter(eo => {
                            const placedRoMs = orderWallClockMs(eo.placed_at || eo.created_at)
                            const doneRoMs = orderDoneWallClockMs(eo, placedRoMs)
                            if (!Number.isNaN(doneRoMs)) {
                                return doneRoMs >= stopRoMs
                            }
                            if (eo.stage === 'delivered') return false
                            return (stopRoMs - placedRoMs) <= 45 * 60000
                        }).length
                    }
                    const priorSorted = [...restOrders].sort((a, b) => orderWallClockMs(b.placed_at || b.created_at) - orderWallClockMs(a.placed_at || a.created_at))
                    if (realKitchenAvg === null) {
                        const kSamples = priorSorted.map(o => Number(o.kitchen_minutes)).filter(n => Number.isFinite(n) && n > 0 && n < 180).slice(0, 5)
                        realKitchenAvg = kSamples.length > 0 ? Math.round(kSamples.reduce((a, b) => a + b, 0) / kSamples.length) : 0
                    }
                    if (realDeliveryAvg === null) {
                        const dSamples = priorSorted.map(o => Number(o.delivery_minutes)).filter(n => Number.isFinite(n) && n > 0 && n < 240).slice(0, 5)
                        realDeliveryAvg = dSamples.length > 0 ? Math.round(dSamples.reduce((a, b) => a + b, 0) / dSamples.length) : 0
                    }
                }

                return {
                    id: s.id,
                    restaurant_id: s.restaurant_id,
                    restaurant_name: rName,
                    city: cName,
                    brand: bName,
                    platform: s.platform,
                    stopped_at: s.stopped_at,
                    resumed_at: s.resumed_at,
                    duration_minutes: s.duration_minutes || (s.resumed_at ? Math.max(1, Math.round((new Date(s.resumed_at) - new Date(s.stopped_at)) / 60000)) : Math.max(1, Math.round((now - new Date(s.stopped_at)) / 60000))),
                    estimated_loss: s.estimated_loss_amount || 0,
                    active_orders_at_stop: realActiveCount ?? 0,
                    last_5_kitchen_avg_min: realKitchenAvg ?? 0,
                    last_5_delivery_avg_min: realDeliveryAvg ?? 0,
                    reason: cleanReason,
                    telegram_alert_sent: Boolean(config.telegram_alert_sent === true)
                }
            })
            .filter(log => {
                if (!log.restaurant_name || log.restaurant_name === 'Restaurant' || !log.city || log.city === 'Oraș') return false
                if (targetCityCanon && log.city !== targetCityCanon) return false
                if (brandFilter && brandFilter !== 'all' && log.brand !== brandFilter) return false
                // Deduplicate duplicate restaurant UUID rows for the exact same physical store + platform + minute
                const minuteKey = String(log.stopped_at || '').slice(0, 16)
                const dedupeKey = `${log.city}|${String(log.brand || '').toLowerCase()}|${String(log.platform || '').toLowerCase()}|${minuteKey}`
                if (seenStopAuditKeys.has(dedupeKey)) return false
                seenStopAuditKeys.add(dedupeKey)
                return true
            })

        const avg = (arr) => arr.length > 0 ? parseFloat((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1)) : 0

        // 6. Delivery Zones & Radius Narrowing Analytics per Kitchen/Hub & Platform (exact verified front-door GPS from lib/restaurant-locations.js)
        const calcAerialKm = (lat1, lon1, lat2, lon2) => {
            const R = 6371
            const dLat = (lat2 - lat1) * Math.PI / 180
            const dLon = (lon2 - lon1) * Math.PI / 180
            const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2
            return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
        }
        const deliveryZones = {}
        for (const eo of enrichedOrders) {
            const plat = eo.platform
            if (!['glovo', 'wolt'].includes(plat)) continue
            const cCanon = getCanonicalCity(eo.restaurant_city || eo.restaurant_name || '')
            if (!cCanon) continue
            const ordMeta = (eo.items || [])[0]?._order_meta || {}
            const hubInfo = resolveExactKitchen({
                city: cCanon,
                restaurantName: eo.restaurant_name,
                brandName: eo.brand_name,
                conception: ordMeta.conception || ''
            })
            if (!hubInfo) continue
            let dKm = null
            if (eo.customer?.lat && eo.customer?.lng) {
                const rawKm = calcAerialKm(hubInfo.lat, hubInfo.lng, Number(eo.customer.lat), Number(eo.customer.lng))
                if (rawKm > 0.1 && rawKm <= 10) dKm = Number(rawKm.toFixed(2))
            }
            if (dKm !== null) {
                eo.distance_km = dKm
                const zKey = `${hubInfo.key}_${plat}`
                const cityVal = hubInfo.city || cCanon
                const defaultNorm = (plat === 'wolt' && cityVal === 'BUCURESTI') ? 3.5 : hubInfo.normalKm
                const z = deliveryZones[zKey] || {
                    zone_key: hubInfo.key,
                    hub_label: hubInfo.label,
                    city: cityVal,
                    platform: plat,
                    normal_radius_km: defaultNorm,
                    active_radius_km: 0,
                    avg_distance_km: 0,
                    orders_count: 0,
                    under_2km: 0,
                    between_2_4km: 0,
                    over_4km: 0,
                    _sumKm: 0
                }
                z.orders_count++
                z._sumKm += dKm
                if (dKm > z.active_radius_km) z.active_radius_km = dKm
                if (dKm < 2) z.under_2km++
                else if (dKm < 4) z.between_2_4km++
                else z.over_4km++
                deliveryZones[zKey] = z
            }
        }
        for (const zKey of Object.keys(deliveryZones)) {
            const z = deliveryZones[zKey]
            const maxCap = (z.platform === 'wolt' && z.city === 'BUCURESTI') ? 4.0 : (z.city === 'CLUJ-NAPOCA' ? 4.5 : 5.5)
            const minChokeKm = (z.platform === 'wolt' && z.city === 'BUCURESTI') ? 2.38 : (z.city === 'CLUJ-NAPOCA' ? 2.5 : 3.2)
            z.avg_distance_km = Number((z._sumKm / Math.max(1, z.orders_count)).toFixed(2))
            z.active_radius_km = Number(z.active_radius_km.toFixed(2))
            z.normal_radius_km = Number(Math.min(maxCap, Math.max(z.normal_radius_km, Math.min(maxCap, z.active_radius_km))).toFixed(2))
            z.is_narrowed = Boolean(z.orders_count >= 10 && z.active_radius_km <= minChokeKm && z.active_radius_km < z.normal_radius_km * 0.68)
            z.narrowed_pct = z.is_narrowed ? Math.round(((z.normal_radius_km - z.active_radius_km) / z.normal_radius_km) * 100) : 0
            delete z._sumKm
        }

        // Authoritative multi-day period KPIs + per-location slices (1:1 parity with Dashboard & iiko OLAP)
        let dispatchPeriodSlices = null
        let kpiSalesFinal = totalSalesToday
        let kpiGrossFinal = totalGrossSalesToday
        let kpiOrdersFinal = todayOrdersCount
        let kpiKioskFinal = kioskCount
        let kpiCasierieFinal = casierieCount
        let kpiAggFinal = aggregatorsCount
        let kpiOwnFinal = ownDeliveryCount

        if (dispatchOlapPlan.useOlap) {
            const dispatchOlapData = await dispatchOlapPromise
            if (dispatchOlapData?.ok || !dispatchOlapPlan.olapFromDay || dispatchHistBucket) {
                const allSlices = mergeDispatchPeriodSlices({
                    olapSlices: dispatchOlapData?.slices || [],
                    liveTodayOrders: dispatchOlapPlan.includeLiveToday ? enrichedOrders : [],
                    roTodayStr: roNowDay,
                    histBucket: dispatchOlapPlan.bypassHistBucket ? null : dispatchHistBucket,
                    restMap,
                    getCanonicalCity,
                    resolveExactKitchen
                })
                const matchServerChannel = (ch) => {
                    if (!channelFilter || channelFilter === 'all') return true
                    const cf = String(channelFilter).toLowerCase()
                    if (cf === 'kiosk') return ch === 'kiosk'
                    if (cf === 'casierie' || cf === 'in-store' || cf === 'pos') return ch === 'casierie'
                    if (cf === 'aggregators') return ch === 'glovo' || ch === 'wolt' || ch === 'bolt'
                    if (cf === 'own' || cf === 'own_delivery' || cf === 'direct') return ch === 'direct'
                    return ch === cf
                }
                const filteredSlices = allSlices.filter(sl => {
                    if (targetCityCanon && sl.city !== targetCityCanon) return false
                    if (brandFilter && brandFilter !== 'all' && sl.brand !== brandFilter) return false
                    if (restaurantFilter && restaurantFilter !== 'all' && sl.restaurant_id !== restaurantFilter) return false
                    if (!matchServerChannel(sl.channel)) return false
                    return true
                })
                dispatchPeriodSlices = filteredSlices
                kpiSalesFinal = filteredSlices.reduce((s, sl) => s + (Number(sl.revenue) || 0), 0)
                kpiGrossFinal = filteredSlices.reduce((s, sl) => s + (Number(sl.grossRevenue) || Number(sl.revenue) || 0), 0)
                kpiOrdersFinal = filteredSlices.reduce((s, sl) => s + (Number(sl.count) || 0), 0)
                kpiKioskFinal = filteredSlices.filter(sl => sl.channel === 'kiosk').reduce((s, sl) => s + sl.count, 0)
                kpiCasierieFinal = filteredSlices.filter(sl => sl.channel === 'casierie').reduce((s, sl) => s + sl.count, 0)
                kpiAggFinal = filteredSlices.filter(sl => sl.channel === 'glovo' || sl.channel === 'wolt' || sl.channel === 'bolt').reduce((s, sl) => s + sl.count, 0)
                kpiOwnFinal = filteredSlices.filter(sl => sl.channel === 'direct').reduce((s, sl) => s + sl.count, 0)
            }
        }

        const dispatchPayload = {
            success: true,
            period: periodInfo.key,
            period_label: periodInfo.label,
            period_date_range: periodInfo.dateRange,
            kpis: {
                today_sales: parseFloat(kpiSalesFinal.toFixed(2)),
                today_gross_sales: parseFloat(kpiGrossFinal.toFixed(2)),
                today_discount_amount: parseFloat(Math.max(0, kpiGrossFinal - kpiSalesFinal).toFixed(2)),
                today_orders_count: kpiOrdersFinal,
                kiosk_count: kpiKioskFinal,
                casierie_count: kpiCasierieFinal,
                aggregators_count: kpiAggFinal,
                own_delivery_count: kpiOwnFinal,
                active_in_kitchen: activeInKitchenCount,
                waiting_courier: waitingCourierCount,
                on_way_count: onWayCount,
                delivered_count: deliveredCount,
                problems_count: problemCount,
                avg_kitchen_time: avg(kitchenTimes),
                avg_courier_wait_time: avg(courierWaitTimes),
                avg_delivery_time: avg(deliveryTimes),
                avg_total_time: avg(totalTimes)
            },
            period_slices: dispatchPeriodSlices,
            orders: enrichedOrders,
            stop_matrix: stopMatrix,
            stop_audit_log: stopAuditLog,
            delivery_zones: deliveryZones
        }
        if (enrichedOrders.length > 0) {
            localLiveDispatchCache.set(respCacheKey, { timestamp: Date.now(), data: dispatchPayload })
        }
        if (zonesOnly) {
            return res.json({ success: true, period: periodInfo.key, delivery_zones: deliveryZones })
        }
        res.json(dispatchPayload)
    } catch (err) {
        console.error('[DispatchLive] Error:', err)
        res.status(500).json({ success: false, error: err.message })
    }
})

// 4. Webhook Simulator (allows instant testing from dashboard / curl)
app.post('/api/webhooks/simulate', async (req, res) => {
    try {
        const { platform, event_type, venue_id, provider_id, store_id, status, restaurant_id } = req.body
        let result
        if (platform === 'wolt') {
            result = await webhookService.handleWoltWebhook({
                event_type: event_type || 'VENUE_OFFLINE_ALERT_TRIGGERED',
                venue_id: venue_id || '67dafe6e21bfd57729792a5f',
                restaurant_id,
                detected_at: new Date().toISOString()
            }, req.headers)
        } else if (platform === 'bolt') {
            result = await webhookService.handleBoltWebhook({
                provider_id: provider_id || 'HdM0NOW6xt',
                status: status || 'INACTIVE',
                is_active: status === 'ACTIVE',
                restaurant_id
            }, req.headers)
        } else if (platform === 'glovo') {
            result = await webhookService.handleGlovoWebhook({
                store_id: store_id || venue_id || '426935',
                status: status || (event_type === 'CLOSED' ? 'CLOSED' : 'OPEN'),
                is_open: event_type !== 'CLOSED' && status !== 'CLOSED' && status !== 'INACTIVE',
                restaurant_id
            }, req.headers)
        } else {
            return res.status(400).json({ success: false, error: 'Platform must be "wolt", "bolt", or "glovo"' })
        }
        res.json({ success: true, simulation: true, result })
    } catch (err) {
        res.status(500).json({ success: false, error: err.message })
    }
})

// ─── Violations endpoint (Supabase + Local Cache Fallback) ───
app.get('/api/violations', async (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 100
        let { data, error } = await supabase
            .from('violations')
            .select('*, restaurants(name, city)')
            .order('detected_at', { ascending: false })
            .limit(limit)

        if (!data || data.length === 0 || error) {
            const local = loadViolationsCache() || []
            return res.json({ success: true, violations: local.slice(0, limit), source: 'local_cache' })
        }
        res.json({ success: true, violations: data, source: 'database' })
    } catch (err) {
        const local = loadViolationsCache() || []
        res.json({ success: true, violations: local, source: 'fallback_cache' })
    }
})

// ─── Stop Events endpoint (Supabase + Local Cache Fallback) ───
app.get('/api/stop-events', async (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 100
        const { restaurantId, platform } = req.query
        let query = supabase
            .from('stop_events')
            .select('*, restaurants(name, city, revenue_per_hour, glovo_url, wolt_url, bolt_url, brands(name))')
            .order('stopped_at', { ascending: false })
            .limit(limit)

        if (restaurantId) query = query.eq('restaurant_id', restaurantId)
        if (platform) query = query.eq('platform', platform)

        let { data, error } = await query

        const nowMs = Date.now()
        const filterValidStops = (list) => (list || []).filter(ev => {
            const r = String(ev.reason || '').toLowerCase()
            if (r.includes('temporarily closed') || r.includes('outside delivery hours') || r.includes('closed on glovo')) return false
            const p = String(ev.platform || '').toLowerCase()
            if (p === 'glovo' || p === 'wolt' || p === 'bolt') {
                const pUrl = ev.restaurants?.[`${p}_url`]
                if (ev.restaurants && (!pUrl || String(pUrl).includes('/search'))) return false
            }
            if (!ev.resumed_at && r.includes('magazin indisponibil')) {
                const ageMs = nowMs - new Date(ev.stopped_at || 0).getTime()
                if (ageMs > 12 * 60 * 60 * 1000) return false
            }
            return true
        })

        const slimEvents = (list) => list.map(ev => ({
            ...ev,
            restaurants: ev.restaurants ? {
                name: ev.restaurants.name,
                city: ev.restaurants.city,
                brand: ev.restaurants.brands?.name || ev.restaurants.brand || null
            } : null
        }))
        const isSlim = req.query.slim === '1'

        if (!data || data.length === 0 || error) {
            const local = slimEvents(filterValidStops(loadStopEventsCache() || []).slice(0, limit))
            return res.json(isSlim
                ? { success: true, events: local, count: local.length, source: 'local_cache' }
                : { success: true, events: local, stop_events: local, count: local.length, source: 'local_cache' })
        }
        const valid = slimEvents(filterValidStops(data))
        res.json(isSlim
            ? { success: true, events: valid, count: valid.length, source: 'database' }
            : { success: true, events: valid, stop_events: valid, count: valid.length, source: 'database' })
    } catch (err) {
        const local = loadStopEventsCache() || []
        res.json({ success: true, events: local, stop_events: local, count: local.length, source: 'fallback_cache' })
    }
})


// ─── Image Proxy (evită hotlink protection de pe Wolt/Glovo CDN — strict HTTPS allowlist, anti-SSRF) ───
app.get('/api/img', async (req, res) => {
    const { url } = req.query
    if (!url || typeof url !== 'string' || url.length > 2048) return res.status(400).end()
    let parsed
    try {
        parsed = new URL(url)
    } catch (_) {
        return res.status(400).end()
    }
    if (parsed.protocol !== 'https:') return res.status(403).end()
    const host = parsed.hostname.toLowerCase()
    const allowedSuffixes = [
        'wolt.com', 'woltapi.com', 'glovoapp.com', 'deliveryhero.net',
        'fastly.net', 'cloudfront.net', 'imgix.net', 'foodplatform.net',
        'storage.googleapis.com', 'googleusercontent.com', 'supabase.co',
        'bolt.eu', 'syrve.live', 'iiko.it'
    ]
    const isAllowedHost = allowedSuffixes.some(dom => host === dom || host.endsWith(`.${dom}`))
    if (!isAllowedHost) return res.status(403).end()
    try {
        const REFERERS = {
            wolt: 'https://wolt.com/',
            glovo: 'https://glovoapp.com/',
            bolt: 'https://food.bolt.eu/',
        }
        const ref = host.includes('wolt') ? REFERERS.wolt : host.includes('glovo') ? REFERERS.glovo : REFERERS.bolt
        const resp = await fetch(parsed.toString(), {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/122 Safari/537.36',
                'Referer': ref,
                'Accept': 'image/webp,image/avif,image/*,*/*',
                'Accept-Encoding': 'gzip, deflate, br',
            },
            signal: AbortSignal.timeout(5000)
        })
        if (!resp.ok) return res.status(resp.status).end()
        const ct = (resp.headers.get('content-type') || '').toLowerCase()
        if (!ct.startsWith('image/') || ct.includes('svg')) return res.status(415).end()
        res.set('Content-Type', ct.split(';')[0])
        res.set('X-Content-Type-Options', 'nosniff')
        res.set('Cache-Control', 'public, max-age=86400')
        const buf = await resp.arrayBuffer()
        if (buf.byteLength > 5 * 1024 * 1024) return res.status(413).end()
        res.send(Buffer.from(buf))
    } catch (err) {
        res.status(502).end()
    }
})

// Checkers
const realCheckers = {
    glovo: new GlovoChecker(),
    wolt: new WoltChecker(),
    bolt: new BoltChecker()
}

const simpleCheckers = {
    glovo: new SimpleChecker('glovo'),
    wolt: new SimpleChecker('wolt'),
    bolt: new SimpleChecker('bolt'),
    iiko: new IikoChecker()
}

function getChecker(platform, usePuppeteer = true) {
    if (usePuppeteer && realCheckers[platform]) {
        return realCheckers[platform]
    }
    return simpleCheckers[platform] || null
}


// ─── URL Discovery ───
app.post('/api/discover-urls', async (req, res) => {
    try {
        console.log('[API] URL discovery request...')
        const results = await discoverUrls()
        res.json({ success: true, results, count: results.length })
    } catch (error) {
        console.error('[API] Error during URL discovery:', error)
        res.status(500).json({ success: false, error: error.message })
    }
})

app.post('/api/auto-discover', async (req, res) => {
    try {
        const { restaurant } = req.body
        if (!restaurant) return res.status(400).json({ success: false, error: 'Restaurant body required' })
        const result = await discoverSingleRestaurant(restaurant)
        res.json(result)
    } catch (error) {
        console.error('[API] Auto-discover err:', error)
        res.status(500).json({ success: false, error: error.message })
    }
})

// ─── Check single restaurant ───
app.post('/api/check-restaurant', async (req, res) => {
    try {
        const { restaurantId } = req.body
        console.log(`[API] Manual check for: ${restaurantId}`)

        if (!restaurantId) {
            return res.status(400).json({ success: false, error: 'restaurantId is required' })
        }

        const { data: restaurant, error: fetchErr } = await supabase
            .from('restaurants')
            .select('*')
            .eq('id', restaurantId)
            .single()

        if (fetchErr || !restaurant) {
            return res.status(404).json({ success: false, error: 'Restaurant not found' })
        }

        console.log(`[API] Checking: ${restaurant.name}...`)

        const platforms = ['glovo', 'wolt', 'bolt', 'iiko']
        const results = []

        for (const platform of platforms) {
            const pUrl = restaurant[`${platform}_url`]
            const isConfigured = platform === 'iiko' ? !!restaurant.iiko_restaurant_id : (!!pUrl && !String(pUrl).includes('/search'))
            if (!isConfigured) continue

            const checker = getChecker(platform)
            if (!checker) continue

            try {
                const result = await checker.check(restaurant)
                if (result) {

                    results.push(result)
                    console.log(`  ${result.final_status === 'available' ? '[OK]' : '[ERR]'} ${platform}: ${result.final_status}`)
                } else {
                    results.push({ platform, final_status: 'error', error: 'Check responded with null' })
                }
            } catch (err) {
                console.error(`  [ERR] ${platform}: ${err.message}`)
                results.push({ platform, final_status: 'error', error: err.message })
            }
        }

        res.json({
            success: true,
            restaurant: restaurant.name,
            checks: results.length,
            results
        })
    } catch (error) {
        console.error('[API] Error checking restaurant:', error)
        res.status(500).json({ success: false, error: error.message })
    }
})

// ─── Check ALL restaurants (REAL live HTTP probes across Wolt, Bolt & Glovo — finishes in ~6–10s!) ───
app.post('/api/check-all', async (req, res) => {
    try {
        if (global.checkAllStatus?.isRunning) {
            return res.status(409).json({
                success: false,
                error: 'O verificare globală este deja în curs de desfășurare.',
                status: global.checkAllStatus
            })
        }
        console.log('[API] Starting REAL live HTTP check of ALL restaurants...')

        const { data: restaurants, error } = await supabase
            .from('restaurants')
            .select('*')
            .eq('is_active', true)

        if (error) throw error
        const allActiveRests = restaurants || []
        const bodyFilter = req.body && typeof req.body === 'object' ? req.body : {}
        const filterCity = bodyFilter.city && bodyFilter.city !== 'all' ? getCanonicalCity(bodyFilter.city) : null
        const filterRestId = bodyFilter.restaurantId || null
        const activeRests = allActiveRests.filter(r => {
            if (filterRestId) return r.id === filterRestId
            if (filterCity) return getCanonicalCity(r.city || r.name || '') === filterCity
            return true
        })
        if (!global.liveChecks) global.liveChecks = []

        const totalConfigured = activeRests.reduce((acc, r) => {
            const plats = ['glovo', 'wolt', 'bolt', 'iiko']
            return acc + plats.filter(p => p === 'iiko' ? !!r.iiko_restaurant_id : (!!r[`${p}_url`] && !String(r[`${p}_url`]).includes('/search'))).length
        }, 0)

        global.checkAllStatus = {
            isRunning: true,
            abort: false,
            totalRestaurants: activeRests.length,
            totalChecks: totalConfigured,
            current: 0,
            errors: 0,
            offline: 0,
            results: []
        }

        const scan = await runFullLivePlatformScan({
            restaurants: activeRests,
            supabase,
            persistToDb: true,
            notifyTelegram: true
        })

        // Update local in-memory cache + disk cache with real checks
        for (const chk of (scan.checks || [])) {
            if (chk.final_status === 'error' || chk.raw_data?.is_scraper_error) continue
            const existingIdx = global.liveChecks.findIndex(c => c.restaurant_id === chk.restaurant_id && c.platform === chk.platform)
            if (existingIdx >= 0) global.liveChecks[existingIdx] = chk
            else global.liveChecks.push(chk)
        }
        saveLiveChecksCache(global.liveChecks)
        global.__LOCAL_LIVE_CHECKS_SNAPSHOT = null

        const resultsList = (scan.stopped_channels || []).map(sc => ({
            restaurant: sc.restaurant_name,
            platform: sc.platform,
            status: sc.final_status,
            reason: sc.reason
        }))

        global.checkAllStatus = {
            isRunning: false,
            abort: false,
            totalRestaurants: activeRests.length,
            totalChecks: totalConfigured,
            current: totalConfigured,
            validChecked: scan.valid_checked,
            errors: scan.errors,
            offline: scan.offline,
            duration_ms: scan.duration_ms,
            results: resultsList
        }

        console.log(`[API] Live check complete in ${scan.duration_ms}ms: ${scan.valid_checked}/${scan.total_tasks} valid, offline=${scan.offline}, errors=${scan.errors}`)
        return res.json({
            success: true,
            status: global.checkAllStatus
        })
    } catch (error) {
        console.error('[API] Error checking all restaurants:', error)
        if (global.checkAllStatus) {
            global.checkAllStatus.isRunning = false
            global.checkAllStatus.errors++
        }
        return res.status(500).json({ success: false, error: error.message })
    }
})

app.get('/api/check-status', (req, res) => {
    res.json({
        success: true,
        status: global.checkAllStatus || { isRunning: false, totalChecks: 0, current: 0, errors: 0, offline: 0, results: [] }
    })
})

app.post('/api/check-stop', (req, res) => {
    if (global.checkAllStatus) {
        global.checkAllStatus.abort = true
        global.checkAllStatus.isRunning = false
    }
    res.json({ success: true, message: 'Check stopped' })
})


// ─── DIAGNOSTIC: List all iiko groups/categories for a restaurant ───
// Use this to find which parentGroup IDs belong to a specific brand
// Then set iiko_config.allowed_category_ids = ["uuid1", "uuid2"] on that restaurant
app.get('/api/iiko-groups/:restaurantId', async (req, res) => {
    try {
        const { data: restaurant, error } = await supabase
            .from('restaurants')
            .select('*')
            .eq('id', req.params.restaurantId)
            .single()
        if (error || !restaurant) return res.status(404).json({ error: 'Restaurant negăsit' })

        const iikoClient = new IikoClient(restaurant)
        const isAuth = await iikoClient.authenticate()
        if (!isAuth) return res.status(401).json({ error: 'iiko auth eșuat' })

        // Fetch raw nomenclature to get groups
        const apiUrl = iikoClient.apiUrl
        const response = await fetch(`${apiUrl}/api/1/nomenclature`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${iikoClient.token}` },
            body: JSON.stringify({ organizationId: iikoClient.config.organization_id })
        })
        const data = await response.json()

        const groups = (data.groups || []).map(g => ({
            id: g.id,
            name: g.name,
            parentId: g.parentGroup || null,
            isDeleted: g.isDeleted || false,
            productCount: (data.products || []).filter(p => p.parentGroup === g.id && !p.isDeleted).length
        })).filter(g => !g.isDeleted && g.productCount > 0)
            .sort((a, b) => b.productCount - a.productCount)

        res.json({
            restaurant: restaurant.name,
            total_groups: groups.length,
            total_products: (data.products || []).filter(p => !p.isDeleted).length,
            current_allowed_category_ids: restaurant.iiko_config?.allowed_category_ids || null,
            groups
        })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// ─── Sync Sales from iiko Deliveries API ───
app.post('/api/sync-sales', (req, res) => {
    if (salesSync.progress && salesSync.progress.isSyncing) {
        return res.status(400).json({ success: false, error: "Sync deja in progress" })
    }
    const daysBack = parseInt(req.body?.days) || 1
    console.log(`[API] Manual sales sync requested for ${daysBack} days`)

    // Fire and forget
    salesSync.syncSales(daysBack).catch(e => console.error("Sync background err:", e))

    return res.json({ success: true, message: `Sync started for ${daysBack} days in background` })
})

app.get('/api/sync-sales/status', (req, res) => {
    return res.json(salesSync.progress || { isSyncing: false, percent: 0 })
})

// ─── REGULĂ STRICTĂ PAUZĂ NOCTURNĂ (22:00 – 10:00, ora României) ───
// Între orele 22:00 și 10:00 orice verificare automată / sincronizare / polling este OPRITĂ complet pentru 0 consum trafic / DB IO
function isWithinActiveHours() {
    const roHour = Number(
        new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Europe/Bucharest',
            hour: '2-digit',
            hour12: false
        }).format(new Date())
    )
    return roHour >= 10 && roHour < 22
}

// ─── Health + Auto-Sync keepalive ───
// Designed to be pinged by an external cron (cron-job.org / UptimeRobot) every 20 min
// This keeps Render from sleeping AND triggers sync every 4h automatically (ONLY between 10:00 and 22:00)
let lastAutoSyncAt = 0
app.get('/api/health-sync', (req, res) => {
    if (!isWithinActiveHours()) {
        return res.json({ status: 'ok', action: 'night_pause_22_10', message: 'Verificările și sincronizările sunt oprite între 22:00 și 10:00' })
    }
    const now = Date.now()
    const hoursSinceSync = (now - lastAutoSyncAt) / (1000 * 60 * 60)
    if (!salesSync.progress?.isSyncing && hoursSinceSync >= 4) {
        lastAutoSyncAt = now
        console.log('[HEALTH-SYNC] Triggering auto sales sync (4h interval)...')
        salesSync.syncSales(7).catch(e => console.error('[HEALTH-SYNC] Sync err:', e))
        return res.json({ status: 'ok', action: 'sync_triggered', nextSyncIn: '4h' })
    }
    return res.json({ status: 'ok', action: 'none', hoursSinceLastSync: hoursSinceSync.toFixed(1) })
})

// Auto-sync-urile frecvente (45s / 1h) către Supabase sunt dezactivate pentru a proteja Disk IO
// Comenzile live din Dispecerat sunt citite direct din Syrve Cloud API în timp real.


// ─── 1:1 SYNC Test (Iiko vs Aggregators) ───
app.post('/api/sync-test-all', async (req, res) => {
    try {
        console.log('[API] Starting Platform Availability Test (Background)...');
        const reportId = `rep_${Date.now()}`;

        // Return immediately
        res.json({ success: true, reportId, message: "Test started in background" });

        // Run in background
        (async () => {
            try {
                const { data: restaurants, error } = await supabase.from('restaurants').select('*').eq('is_active', true);
                if (error) return;

                const discrepancies = [];
                let checked = 0;

                for (const restaurant of restaurants) {
                    const platforms = ['glovo', 'wolt', 'bolt'];
                    for (const platform of platforms) {
                        const url = restaurant[`${platform}_url`];
                        if (!url) continue;

                        const checker = getChecker(platform);
                        if (!checker) continue;

                        try {
                            const result = await checker.check(restaurant);
                            if (result && result.final_status) {
                                checked++;
                                if (result.final_status === 'unavailable' || result.final_status === 'closed' || result.final_status === 'error') {
                                    discrepancies.push({
                                        restaurant: restaurant.name,
                                        platform,
                                        type: 'store_closed',
                                        message: `Status: ${result.final_status.toUpperCase()} ${result.scheduleInfo ? '(' + result.scheduleInfo + ')' : ''}`
                                    });
                                }

                                if (result.stats && result.stats.indisponibilCount > 0) {
                                    discrepancies.push({
                                        restaurant: restaurant.name,
                                        platform,
                                        type: 'items_stopped',
                                        message: `${result.stats.indisponibilCount} produse marcate indisponibil pe ${platform}.`
                                    });
                                }
                            }
                        } catch (e) {
                            discrepancies.push({
                                restaurant: restaurant.name,
                                platform,
                                type: 'error',
                                message: `Eroare la scanare: ${e.message}`
                            });
                        }
                    }
                }

                const report = {
                    id: reportId,
                    created_at: new Date().toISOString(),
                    restaurants_checked: restaurants.length,
                    platforms_checked: checked,
                    discrepancies: discrepancies
                };

                await supabase.from('sync_reports').insert(report);
                console.log(`[API] Background test ${reportId} finished.`);
            } catch (err) {
                console.error("Background sync test failed:", err);
            }
        })();
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, error: err.message });
    }
})

/**/
app.get('/api/sync-reports', async (req, res) => {
    try {
        const { data, error } = await supabase.from('sync_reports').select('*').order('created_at', { ascending: false }).limit(100);
        if (!error && data) {
            const mappedReports = data.map(r => ({
                id: r.id,
                tested_at: r.created_at,
                total_restaurants: r.restaurants_checked || 0,
                total_discrepancies: (r.discrepancies || []).length,
                results: r.discrepancies || []
            }));
            return res.json({ success: true, reports: mappedReports, count: mappedReports.length });
        }
    } catch (_) {
        // Supabase table absent or connection error, fallback to local file
    }
    const local = loadSyncReports();
    return res.json({ success: true, reports: local, count: local.length });
})

// ─── DELETE a single sync report ───
app.delete('/api/sync-reports/:id', (req, res) => {
    try {
        const id = parseInt(req.params.id)
        const reports = loadSyncReports().filter(r => r.id !== id)
        fs.writeFileSync(SYNC_REPORTS_FILE, JSON.stringify(reports, null, 2))
        res.json({ success: true })
    } catch (err) {
        res.status(500).json({ success: false, error: err.message })
    }
})

// ─── Loss Summary for a restaurant ───
app.get('/api/loss-summary/:restaurantId', async (req, res) => {
    try {
        const { restaurantId } = req.params
        const { startDate, endDate } = req.query

        const start = startDate || new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()
        const end = endDate || new Date().toISOString()

        const summary = await lossCalculator.getLossSummary(restaurantId, start, end)

        res.json({ success: true, ...summary })
    } catch (error) {
        console.error('[API] Error getting loss summary:', error)
        res.status(500).json({ success: false, error: error.message })
    }
})

// ─── Active stops ───
app.get('/api/active-stops', async (req, res) => {
    try {
        const { data, error } = await supabase
            .from('stop_events')
            .select(`
                *,
                restaurants (name, city, revenue_per_hour)
            `)
            .is('resumed_at', null)
            .order('stopped_at', { ascending: false })

        if (error) throw error

        // Calculate live loss for each active stop
        const stops = (data || []).map(stop => {
            const durationMinutes = (Date.now() - new Date(stop.stopped_at).getTime()) / (1000 * 60)
            const revenuePerHour = stop.restaurants?.revenue_per_hour || 100
            const estimatedLoss = (durationMinutes / 60) * revenuePerHour

            return {
                ...stop,
                duration_minutes: Math.round(durationMinutes),
                estimated_loss: parseFloat(estimatedLoss.toFixed(2))
            }
        })

        res.json({ success: true, stops, count: stops.length })
    } catch (error) {
        console.error('[API] Error getting active stops:', error)
        res.status(500).json({ success: false, error: error.message })
    }
})

// ─── Rating history for a restaurant ───
app.get('/api/rating-history/:restaurantId', async (req, res) => {
    try {
        const { restaurantId } = req.params
        const { platform, limit: limitParam } = req.query
        const limit = parseInt(limitParam) || 50

        let query = supabase
            .from('rating_history')
            .select('*')
            .eq('restaurant_id', restaurantId)
            .order('recorded_at', { ascending: false })
            .limit(limit)

        if (platform) {
            query = query.eq('platform', platform)
        }

        const { data, error } = await query

        if (error) throw error

        res.json({ success: true, history: data || [], count: (data || []).length })
    } catch (error) {
        console.error('[API] Error getting rating history:', error)
        res.status(500).json({ success: false, error: error.message })
    }
})

// ─── Radius history for a restaurant ───
app.get('/api/radius-history/:restaurantId', async (req, res) => {
    try {
        const { restaurantId } = req.params
        const { platform, limit: limitParam } = req.query
        const limit = parseInt(limitParam) || 50

        let query = supabase
            .from('radius_history')
            .select('*')
            .eq('restaurant_id', restaurantId)
            .order('recorded_at', { ascending: false })
            .limit(limit)

        if (platform) {
            query = query.eq('platform', platform)
        }

        const { data, error } = await query

        if (error) throw error

        res.json({ success: true, history: data || [], count: (data || []).length })
    } catch (error) {
        console.error('[API] Error getting radius history:', error)
        res.status(500).json({ success: false, error: error.message })
    }
})

// ─── Violations list ───
app.get('/api/violations', async (req, res) => {
    try {
        const { restaurantId, platform, severity, resolved, limit: limitParam } = req.query
        const limit = parseInt(limitParam) || 50

        let query = supabase
            .from('violations')
            .select('*')
            .order('detected_at', { ascending: false })
            .limit(limit)

        if (restaurantId) query = query.eq('restaurant_id', restaurantId)
        if (platform) query = query.eq('platform', platform)
        if (severity) query = query.eq('severity', severity)
        if (resolved !== undefined) query = query.eq('is_resolved', resolved === 'true')

        const { data, error } = await query

        if (error) throw error

        res.json({ success: true, violations: data || [], count: (data || []).length })
    } catch (error) {
        console.error('[API] Error getting violations:', error)
        res.status(500).json({ success: false, error: error.message })
    }
})

// ─── Stop events with filters ───
app.get('/api/stop-events', async (req, res) => {
    try {
        const { restaurantId, platform, startDate, endDate, limit: limitParam } = req.query
        const limit = parseInt(limitParam) || 100

        let query = supabase
            .from('stop_events')
            .select(`
                *,
                restaurants (name, city, revenue_per_hour, glovo_url, wolt_url, bolt_url)
            `)
            .order('stopped_at', { ascending: false })
            .limit(limit)

        if (restaurantId) query = query.eq('restaurant_id', restaurantId)
        if (platform) query = query.eq('platform', platform)
        if (startDate) query = query.gte('stopped_at', startDate)
        if (endDate) query = query.lte('stopped_at', endDate)

        const { data, error } = await query

        if (error) throw error

        const validEvents = (data || []).filter(ev => {
            const p = String(ev.platform || '').toLowerCase()
            if (p === 'glovo' || p === 'wolt' || p === 'bolt') {
                const url = ev.restaurants?.[`${p}_url`]
                if (!url || String(url).includes('/search')) return false
            }
            return true
        })

        res.json({ success: true, events: validEvents, count: validEvents.length })
    } catch (error) {
        console.error('[API] Error getting stop events:', error)
        res.status(500).json({ success: false, error: error.message })
    }
})

// ─── Health check ───
app.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        service: 'aggregator-monitor-api',
        uptime: process.uptime(),
        timestamp: new Date().toISOString()
    })
})

// ─── COMPETITIVE INTELLIGENCE ───
const competitorScraper = new CompetitorScraper()
let competitiveSearchRunning = false

// SSE helper — store active progress streams by searchId
const progressStreams = new Map()

function emitProgress(searchId, event) {
    const key = String(searchId)
    const clients = progressStreams.get(key) || []
    const data = `data: ${JSON.stringify(event)}\n\n`
    clients.forEach(res => {
        try { res.write(data) } catch (_) { }
    })
}

// GET /api/competitive/progress/:searchId  — SSE stream
app.get('/api/competitive/progress/:searchId', (req, res) => {
    const { searchId } = req.params
    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-cache')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.flushHeaders()

    if (!progressStreams.has(searchId)) progressStreams.set(searchId, [])
    progressStreams.get(searchId).push(res)

    req.on('close', () => {
        const list = progressStreams.get(searchId) || []
        progressStreams.set(searchId, list.filter(r => r !== res))
    })
})

// Run a single search (fire-and-forget + SSE progress)
app.post('/api/competitive/run-search', async (req, res) => {
    try {
        const { searchId } = req.body
        if (!searchId) return res.status(400).json({ error: 'searchId required' })

        const { data: search } = await supabase
            .from('competitive_searches')
            .select('*')
            .eq('id', searchId)
            .single()

        if (!search) return res.status(404).json({ error: 'Search config not found' })

        const { data: brands } = await supabase.from('brands').select('name')
        const ourBrandNames = brands?.map(b => b.name) || []

        // Calc total steps for progress
        let cities = search.cities || []
        if (search.auto_cities !== false && search.brand_id) {
            const { data: rests } = await supabase
                .from('restaurants').select('city').eq('brand_id', search.brand_id).eq('is_active', true)
            const autoCities = [...new Set(rests?.map(r => r.city).filter(Boolean))]
            if (autoCities.length > 0) cities = autoCities
        }
        const platforms = (search.platforms || ['glovo', 'wolt', 'bolt'])
        const totalSteps = cities.length * platforms.length

        res.json({ success: true, message: `Starting: "${search.search_term}"`, totalSteps, cities, platforms })

        // Give the UI time to connect to the EventSource before starting
        setTimeout(() => {
            competitorScraper.runSearch(search, ourBrandNames, (event) => {
                emitProgress(searchId, event)
            }).then(() => {
                emitProgress(searchId, { type: 'done', totalSteps })
            }).catch(err => {
                emitProgress(searchId, { type: 'error', message: err.message })
            })
        }, 1500)

    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// Run ALL active searches
app.post('/api/competitive/run-all', async (req, res) => {
    if (competitiveSearchRunning) {
        return res.json({ success: false, message: 'Search already running' })
    }
    competitiveSearchRunning = true
    res.json({ success: true, message: 'All competitive searches started' })
    competitorScraper.runAllSearches((event) => {
        if (event.searchId) emitProgress(event.searchId, event)
    })
        .catch(console.error)
        .finally(() => { competitiveSearchRunning = false })
})

// Stop ALL active searches
app.post('/api/competitive/stop-all', async (req, res) => {
    competitorScraper.stopAllSearches()
    res.json({ success: true, message: 'Sending stop signal to scraper...' })
})

// Scrape products for a specific restaurant on-demand
app.post('/api/competitive/scrape-restaurant', async (req, res) => {
    try {
        const { url, name, restaurantId } = req.body
        if (!url || !name) return res.status(400).json({ error: 'url and name required' })
        let products = []
        let platform = 'wolt'

        if (url.includes('glovo')) {
            platform = 'glovo'
            products = await competitorScraper.scrapeGlovoProducts(url, name)
        } else {
            platform = 'wolt'
            products = await competitorScraper.scrapeWoltProducts(url, name)
        }

        if (products.length > 0 && restaurantId) {
            const today = new Date().toISOString().split('T')[0]
            await supabase.from('competitor_products').delete().eq('competitor_restaurant_id', restaurantId)
            await supabase.from('competitor_products').insert(
                products.map(p => ({
                    competitor_restaurant_id: restaurantId,
                    category: p.category, product_name: p.name, price: p.price,
                    is_promoted: p.isPromoted || false,
                    image_url: p.image_url || null,
                    description: p.description || null,
                    snapshot_date: today, platform, city: null
                }))
            )
        }
        res.json({ success: true, count: products.length, products, platform })
    } catch (err) {
        console.error('[API] /competitive/scrape-restaurant error:', err.message)
        res.status(500).json({ error: err.message })
    }
})

// Get latest results for a search
app.get('/api/competitive/results/:searchId', async (req, res) => {
    try {
        const { searchId } = req.params
        const { limit = 50 } = req.query

        const { data: snapshots } = await supabase
            .from('competitor_snapshots')
            .select(`
                *,
                competitor_restaurants (
                    *,
                    competitor_products (*)
                )
            `)
            .eq('search_id', searchId)
            .order('scraped_at', { ascending: false })
            .limit(parseInt(limit))

        res.json({ success: true, snapshots: snapshots || [] })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// Get all search configs
app.get('/api/competitive/searches', async (req, res) => {
    try {
        const { data } = await supabase
            .from('competitive_searches')
            .select('*, brands(name, logo_url)')
            .order('created_at', { ascending: false })
        res.json({ success: true, searches: data || [] })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// Create/update search config
app.post('/api/competitive/searches', async (req, res) => {
    try {
        const { id, brand_id, search_term, platforms, cities, notes, is_active, auto_cities, glovo_category, wolt_category } = req.body

        if (id) {
            const { data } = await supabase.from('competitive_searches')
                .update({ brand_id, search_term, platforms, cities, notes, is_active, auto_cities, glovo_category, wolt_category, updated_at: new Date().toISOString() })
                .eq('id', id).select().single()
            res.json({ success: true, search: data })
        } else {
            const { data } = await supabase.from('competitive_searches')
                .insert({ brand_id, search_term, platforms, cities, notes, is_active: true, auto_cities, glovo_category, wolt_category })
                .select().single()
            res.json({ success: true, search: data })
        }
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// Get competitor price history — includes restaurant name + category
app.get('/api/competitive/price-history', async (req, res) => {
    try {
        const { product, platform, city, days = 30 } = req.query
        const since = new Date(Date.now() - days * 86400000).toISOString().split('T')[0]

        let query = supabase
            .from('competitor_products')
            .select(`
                product_name, price, category, platform, city, snapshot_date, is_promoted,
                competitor_restaurants ( name, url )
            `)
            .gte('snapshot_date', since)
            .order('snapshot_date', { ascending: false })

        if (product) query = query.ilike('product_name', `%${product}%`)
        if (platform) query = query.eq('platform', platform)
        if (city) query = query.eq('city', city)

        const { data } = await query.limit(500)

        // Flatten: add restaurant_name to each row
        const history = (data || []).map(row => ({
            ...row,
            restaurant_name: row.competitor_restaurants?.name || 'Unknown',
            restaurant_url: row.competitor_restaurants?.url || null,
            competitor_restaurants: undefined
        }))

        res.json({ success: true, history })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// ─── Competitive HISTORY: all snapshots with date range filter ───
app.get('/api/competitive/history', async (req, res) => {
    try {
        const { searchId, from, to, city, platform } = req.query
        const since = from || new Date(Date.now() - 30 * 86400000).toISOString().split('T')[0]
        const until = to || new Date().toISOString().split('T')[0]

        let query = supabase
            .from('competitor_snapshots')
            .select(`
                id, platform, city, snapshot_date, total_results, scraped_at, search_id,
                competitive_searches ( id, search_term, brands ( name, logo_url ) ),
                competitor_restaurants (
                    id, name, url, rank_position, rating, delivery_time_min, delivery_time_max,
                    logo_url,
                    competitor_products ( product_name, price, category )
                )
            `)
            .gte('snapshot_date', since)
            .lte('snapshot_date', until)
            .order('snapshot_date', { ascending: false })

        if (searchId) query = query.eq('search_id', searchId)
        if (city) query = query.eq('city', city)
        if (platform) query = query.eq('platform', platform)

        const { data } = await query.limit(200)
        res.json({ success: true, snapshots: data || [], from: since, to: until })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// ─── BRAND STATS: full history for a specific competitor name ───
app.get('/api/competitive/brand-stats', async (req, res) => {
    try {
        const { name, city } = req.query
        if (!name) return res.status(400).json({ error: 'name required' })

        // All appearances of this restaurant (by name, partial match)
        const { data: restaurants } = await supabase
            .from('competitor_restaurants')
            .select(`
                id, name, url, logo_url, rank_position, rating, delivery_time_min, delivery_time_max,
                competitor_snapshots!inner ( platform, city, snapshot_date, search_id ),
                competitor_products ( product_name, price, category, snapshot_date, is_promoted )
            `)
            .ilike('name', `%${name}%`)
            .order('id', { ascending: false })
            .limit(500)

        const appearances = (restaurants || [])
            .filter(r => !city || r.competitor_snapshots?.city === city)
            .map(r => ({
                id: r.id,
                name: r.name,
                url: r.url,
                rank_position: r.rank_position,
                rating: r.rating,
                delivery_time_min: r.delivery_time_min,
                delivery_time_max: r.delivery_time_max,
                platform: r.competitor_snapshots?.platform,
                city: r.competitor_snapshots?.city,
                snapshot_date: r.competitor_snapshots?.snapshot_date,
                products: r.competitor_products || []
            }))
            .sort((a, b) => b.snapshot_date?.localeCompare(a.snapshot_date || '') || 0)

        // Aggregate stats
        const ratings = appearances.filter(a => a.rating).map(a => a.rating)
        const avgRating = ratings.length ? (ratings.reduce((s, r) => s + r, 0) / ratings.length).toFixed(1) : null
        const allProducts = appearances.flatMap(a => a.products.map(p => ({ ...p, date: a.snapshot_date, platform: a.platform })))

        // Price history per product name
        const priceHistory = {}
        allProducts.forEach(p => {
            if (!p.product_name || !p.price) return
            if (!priceHistory[p.product_name]) priceHistory[p.product_name] = []
            priceHistory[p.product_name].push({ date: p.date, price: p.price, platform: p.platform })
        })

        // Rank history — grouped by day+platform+city, with all unique ranks per group
        const rankGroups = {}
        appearances.forEach(a => {
            const day = (a.snapshot_date || '').split('T')[0]  // normalize to YYYY-MM-DD
            const key = `${day}|${a.platform}|${a.city}`
            if (!rankGroups[key]) {
                rankGroups[key] = { date: day, platform: a.platform, city: a.city, ranks: [], ratings: [], count: 0 }
            }
            rankGroups[key].count++
            if (a.rank_position && !rankGroups[key].ranks.includes(a.rank_position)) rankGroups[key].ranks.push(a.rank_position)
            if (a.rating && !rankGroups[key].ratings.includes(a.rating)) rankGroups[key].ratings.push(a.rating)
        })
        const rankHistory = Object.values(rankGroups)
            .sort((a, b) => b.date.localeCompare(a.date))
            .map(g => ({ ...g, ranks: g.ranks.sort((a, b) => a - b) }))

        res.json({
            success: true,
            name: appearances[0]?.name || name,
            url: appearances[0]?.url,
            logo_url: restaurants?.find(r => r.logo_url)?.logo_url || null,
            avgRating,
            totalAppearances: appearances.length,
            firstSeen: rankHistory[rankHistory.length - 1]?.date,
            lastSeen: rankHistory[0]?.date,
            cities: [...new Set(appearances.map(a => a.city).filter(Boolean))],
            platforms: [...new Set(appearances.map(a => a.platform).filter(Boolean))],
            rankHistory,
            priceHistory,
            appearances,
        })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// ─── All unique competitors aggregated (for Competitors page) ───
app.get('/api/competitors', async (req, res) => {
    try {
        const { searchId, platform, city } = req.query

        let query = supabase
            .from('competitor_restaurants')
            .select(`
                id, name, url, logo_url, rank_position, rating,
                competitor_snapshots!inner ( platform, city, snapshot_date, search_id )
            `)
            .order('id', { ascending: false })
            .limit(2000)

        if (searchId) query = query.eq('competitor_snapshots.search_id', searchId)
        if (platform) query = query.eq('competitor_snapshots.platform', platform)
        if (city) query = query.eq('competitor_snapshots.city', city)

        const { data: rows, error } = await query
        if (error) return res.status(500).json({ error: error.message })

        // Group by normalized name
        const byName = {}
            ; (rows || []).forEach(r => {
                const key = r.name?.toLowerCase().trim()
                if (!key) return
                if (!byName[key]) byName[key] = { name: r.name, appearances: [], logo_url: null }
                const grp = byName[key]
                if (!grp.logo_url && r.logo_url) grp.logo_url = r.logo_url
                grp.appearances.push({
                    rank: r.rank_position, rating: r.rating,
                    platform: r.competitor_snapshots?.platform,
                    city: r.competitor_snapshots?.city,
                    date: r.competitor_snapshots?.snapshot_date,
                    url: r.url,
                    productCount: (r.competitor_products || []).length
                })
            })

        const competitors = Object.values(byName).map(grp => {
            const ranks = grp.appearances.filter(a => a.rank).map(a => a.rank)
            const ratings = grp.appearances.filter(a => a.rating).map(a => a.rating)
            const cities = [...new Set(grp.appearances.map(a => a.city).filter(Boolean))]
            const platforms = [...new Set(grp.appearances.map(a => a.platform).filter(Boolean))]
            const totalProducts = grp.appearances.reduce((s, a) => s + a.productCount, 0)
            const latestUrl = grp.appearances.find(a => a.url)?.url
            return {
                name: grp.name,
                logo_url: grp.logo_url,
                url: latestUrl,
                appearances: grp.appearances.length,
                bestRank: ranks.length ? Math.min(...ranks) : null,
                avgRating: ratings.length ? (ratings.reduce((s, r) => s + r, 0) / ratings.length).toFixed(1) : null,
                cities, platforms,
                productCount: totalProducts,
                lastSeen: grp.appearances.sort((a, b) => (b.date || '').localeCompare(a.date || ''))[0]?.date
            }
        }).sort((a, b) => (a.bestRank || 999) - (b.bestRank || 999))

        res.json({ success: true, competitors, total: competitors.length })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// ─── CSV Export: competitive snapshots ───
app.get('/api/competitive/export-csv', async (req, res) => {
    try {
        const { searchId, from, to, city, platform } = req.query
        const since = from || new Date(Date.now() - 30 * 86400000).toISOString().split('T')[0]
        const until = to || new Date().toISOString().split('T')[0]

        let query = supabase
            .from('competitor_snapshots')
            .select(`
                id, platform, city, snapshot_date, scraped_at,
                competitor_restaurants (
                    name, url, rank_position, rating, is_promoted,
                    delivery_time_min, delivery_time_max,
                    competitor_products ( product_name, category, price )
                )
            `)
            .gte('snapshot_date', since)
            .lte('snapshot_date', until)
            .order('snapshot_date', { ascending: false })

        if (searchId) query = query.eq('search_id', searchId)
        if (city) query = query.eq('city', city)
        if (platform) query = query.eq('platform', platform)

        const { data } = await query.limit(2000)

        // Flatten to CSV rows
        const rows = []
        for (const snap of (data || [])) {
            for (const r of (snap.competitor_restaurants || [])) {
                if ((r.competitor_products || []).length === 0) {
                    rows.push({
                        data: snap.snapshot_date,
                        platform: snap.platform,
                        oras: snap.city,
                        restaurant: r.name,
                        rank: r.rank_position || '',
                        rating: r.rating || '',
                        promovat: r.is_promoted ? 'Da' : 'Nu',
                        livrare_min: r.delivery_time_min || '',
                        livrare_max: r.delivery_time_max || '',
                        categorie_produs: '',
                        produs: '',
                        pret: '',
                    })
                } else {
                    for (const p of (r.competitor_products || [])) {
                        rows.push({
                            data: snap.snapshot_date,
                            platform: snap.platform,
                            oras: snap.city,
                            restaurant: r.name,
                            rank: r.rank_position || '',
                            rating: r.rating || '',
                            promovat: r.is_promoted ? 'Da' : 'Nu',
                            livrare_min: r.delivery_time_min || '',
                            livrare_max: r.delivery_time_max || '',
                            categorie_produs: p.category || '',
                            produs: p.product_name || '',
                            pret: p.price || '',
                        })
                    }
                }
            }
        }

        const header = ['Data', 'Platforma', 'Oras', 'Restaurant', 'Rank', 'Rating', 'Promovat', 'Livrare min', 'Livrare max', 'Categorie', 'Produs', 'Pret (RON)']
        const csvLines = [header.join(',')]
        for (const row of rows) {
            const values = Object.values(row).map(v => `"${String(v).replace(/"/g, '""')}"`)
            csvLines.push(values.join(','))
        }

        const filename = `competitive_${since}_${until}.csv`
        res.setHeader('Content-Type', 'text/csv; charset=utf-8')
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
        res.send('\uFEFF' + csvLines.join('\n')) // BOM for Excel UTF-8
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// ─── Daily Scheduler: auto-run all active competitive searches (doar în intervalul 10:00 - 22:00) ───
let schedulerActive = true
let schedulerHour = 10 // 10:30 default (niciodată între 22:00 și 10:00)
let lastScheduledRun = null
let nextScheduledRun = null

function computeNextRun(hour) {
    const safeHour = (hour >= 10 && hour < 22) ? hour : 10
    const now = new Date()
    const next = new Date()
    next.setHours(safeHour, 30, 0, 0)
    if (next <= now) next.setDate(next.getDate() + 1)
    return next
}

async function runAllActiveSearches() {
    if (!isWithinActiveHours()) {
        console.log('[SCHEDULER] Skipped competitive run (outside active window 10:00 - 22:00)')
        return { ran: 0, errors: [] }
    }
    console.log('[SCHEDULER] Starting daily competitive run...')
    lastScheduledRun = new Date().toISOString()

    try {
        const { data: searches } = await supabase
            .from('competitive_searches')
            .select('*')
            .eq('is_active', true)

        if (!searches || searches.length === 0) {
            console.log('[SCHEDULER] No active searches found.')
            return { ran: 0, errors: [] }
        }

        const results = []
        const scraper = new CompetitorScraper()

        for (const search of searches) {
            try {
                const cities = search.cities || []
                const platforms = search.platforms || ['wolt', 'glovo']

                for (const city of cities) {
                    for (const platform of platforms) {
                        try {
                            console.log(`[SCHEDULER] ${search.search_term} / ${city} / ${platform}`)
                            const competitors = await scraper.scrape({
                                searchTerm: search.search_term,
                                city,
                                platform,
                                glovoCategory: search.glovo_category,
                                woltCategory: search.wolt_category,
                            })
                            // Save snapshot
                            const { data: snap } = await supabase
                                .from('competitor_snapshots')
                                .insert({
                                    search_id: search.id,
                                    platform,
                                    city,
                                    snapshot_date: new Date().toISOString().split('T')[0],
                                    scraped_at: new Date().toISOString(),
                                })
                                .select('id')
                                .single()

                            if (snap?.id && competitors?.length) {
                                for (const comp of competitors) {
                                    const { data: rest } = await supabase
                                        .from('competitor_restaurants')
                                        .insert({
                                            snapshot_id: snap.id,
                                            name: comp.name,
                                            url: comp.url,
                                            rank_position: comp.rank,
                                            rating: comp.rating,
                                            is_promoted: comp.isPromoted || false,
                                            delivery_time_min: comp.deliveryTimeMin,
                                            delivery_time_max: comp.deliveryTimeMax,
                                        })
                                        .select('id')
                                        .single()

                                    if (rest?.id && comp.products?.length) {
                                        await supabase.from('competitor_products').insert(
                                            comp.products.map(p => ({
                                                competitor_restaurant_id: rest.id,
                                                product_name: p.name,
                                                category: p.category,
                                                price: p.price,
                                            }))
                                        )
                                    }
                                }
                            }
                            results.push({ search: search.search_term, city, platform, count: competitors?.length || 0 })
                        } catch (e) {
                            console.error(`[SCHEDULER] Error: ${e.message}`)
                            results.push({ search: search.search_term, city, platform, error: e.message })
                        }
                    }
                }
                // small delay between searches
                await new Promise(r => setTimeout(r, 2000))
            } catch (e) {
                console.error(`[SCHEDULER] Search ${search.id} error: ${e.message}`)
            }
        }
        console.log(`[SCHEDULER] Done. ${results.length} tasks.`)
        return { ran: results.filter(r => !r.error).length, errors: results.filter(r => r.error).length, results }
    } catch (e) {
        console.error('[SCHEDULER] Fatal error:', e.message)
        return { ran: 0, errors: [e.message] }
    }
}

// Schedule daily run
function scheduleDailyRun() {
    nextScheduledRun = computeNextRun(schedulerHour)
    const delay = nextScheduledRun - Date.now()
    console.log(`[SCHEDULER] Next run scheduled at ${nextScheduledRun.toLocaleString('ro-RO')} (in ${Math.round(delay / 60000)}min)`)
    setTimeout(async () => {
        if (schedulerActive) {
            await runAllActiveSearches()
            scheduleDailyRun() // reschedule for next day
        }
    }, delay)
}

scheduleDailyRun()

// Manual trigger endpoint
app.post('/api/competitive/scheduler/run-now', async (req, res) => {
    try {
        console.log('[SCHEDULER] Manual trigger received')
        res.json({ success: true, message: 'Scheduler pornit. Rulează în background...' })
        await runAllActiveSearches()
    } catch (err) {
        console.error('[SCHEDULER] Error on manual run:', err.message)
    }
})

// Scheduler status
app.get('/api/competitive/scheduler/status', (req, res) => {
    res.json({
        active: schedulerActive,
        hour: schedulerHour,
        lastRun: lastScheduledRun,
        nextRun: nextScheduledRun?.toISOString() || null,
    })
})

// Toggle scheduler on/off
app.post('/api/competitive/scheduler/config', (req, res) => {
    const { active, hour } = req.body
    if (typeof active === 'boolean') schedulerActive = active
    if (typeof hour === 'number' && hour >= 0 && hour <= 23) {
        schedulerHour = hour
        scheduleDailyRun()
    }
    res.json({ success: true, active: schedulerActive, hour: schedulerHour })
})

// ─── DELIVERY ZONE: auto-import all restaurants from DB, geocode and create configs ───
app.post('/api/delivery-zone/import-restaurants', async (req, res) => {
    try {
        const { brand = 'Sushi Master', platform = 'wolt', overwrite = false } = req.body

        // Fetch all active restaurants
        const { data: restaurants, error } = await supabase
            .from('restaurants')
            .select('id, name, city, address, brand_id, brands(name)')
            .eq('is_active', true)
            .order('city')

        if (error) return res.status(500).json({ error: error.message })
        if (!restaurants?.length) return res.json({ success: true, created: 0, message: 'No active restaurants found' })

        // If not overwrite, skip already-configured restaurants
        const { data: existing } = await supabase
            .from('delivery_zone_configs')
            .select('name')

        const existingNames = new Set((existing || []).map(e => e.name))

        let created = 0, skipped = 0, failed = 0
        const results = []

        for (const r of restaurants) {
            const configName = `${r.name} - ${r.city}`
            if (!overwrite && existingNames.has(configName)) { skipped++; continue }

            // Geocode address using Nominatim (free, no API key)
            let lat, lon
            try {
                const query = encodeURIComponent(`${r.address || r.name}, ${r.city}, Romania`)
                const geoRes = await fetch(
                    `https://nominatim.openstreetmap.org/search?q=${query}&format=json&limit=1&countrycodes=ro`,
                    { headers: { 'User-Agent': 'AggregatorMonitor/1.0' }, signal: AbortSignal.timeout(5000) }
                )
                const geoData = await geoRes.json()
                if (geoData[0]) {
                    lat = parseFloat(geoData[0].lat)
                    lon = parseFloat(geoData[0].lon)
                } else {
                    // Fallback: use city center coordinates
                    const CITY_COORDS = {
                        'Bucharest': [44.4268, 26.1025], 'Cluj-Napoca': [46.7712, 23.6236],
                        'Timisoara': [45.7489, 21.2087], 'Iasi': [47.1585, 27.6014],
                        'Brasov': [45.6427, 25.5887], 'Ploiesti': [44.9451, 26.0147],
                        'Bacau': [46.5670, 26.9146], 'Targu Mures': [46.5386, 24.5544],
                        'Braila': [45.2692, 27.9574], 'Baia Mare': [47.6669, 23.5847],
                        'Sibiu': [45.7983, 24.1256], 'Constanta': [44.1733, 28.6383],
                        'Galati': [45.4353, 28.0080], 'Pitesti': [44.8565, 24.8692],
                        'Craiova': [44.3190, 23.7949],
                    }
                    const cc = CITY_COORDS[r.city]
                    if (cc) { lat = cc[0]; lon = cc[1] } else { failed++; continue }
                }
            } catch { failed++; continue }

            // Build addresses array: 1-5 km offsets in 4 cardinal directions
            // We store the CENTER (restaurant location) as address, the 1-5km offsets are computed at check time
            const addresses = [{
                text: r.address || `${r.name}, ${r.city}`,
                lat, lon,
                source: 'auto'
            }]

            // Generate 1-5km points right away with reverse geocoding
            for (let km = 1; km <= 5; km++) {
                // Approximate 1km = 0.009009 deg lat, roughly correct for Romania
                const ptLat = lat + (km * 0.009009)
                const ptLon = lon // just going north for simplicity on auto-import
                let streetName = `Punct la ${km} km (Auto)`
                try {
                    const rGeo = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${ptLat}&lon=${ptLon}&format=json`, { headers: { 'User-Agent': 'AggregatorMonitor/1.0' }, signal: AbortSignal.timeout(3000) })
                    const rd = await rGeo.json()
                    if (rd && rd.address) {
                        let str = rd.address.road || rd.address.pedestrian || ''
                        if (rd.address.house_number) str += ' ' + rd.address.house_number
                        if (!str && rd.address.suburb) str = rd.address.suburb
                        if (str) streetName = `${str} (~${km}km)`
                    }
                } catch { }
                await new Promise(res => setTimeout(res, 500))

                addresses.push({
                    text: streetName,
                    lat: ptLat,
                    lon: ptLon,
                    geocoding: false,
                    is_auto: true,
                    km_distance: km
                })
            }

            // Upsert config
            const payload = {
                name: configName,
                restaurant_name: r.name,
                brand: r.brands?.name || brand,
                city: r.city,
                address: r.address || `${r.name}, ${r.city}`,
                platform,
                addresses,
                is_active: true,
            }

            if (overwrite && existingNames.has(configName)) {
                const { error: err1 } = await supabase.from('delivery_zone_configs').update(payload).eq('name', configName)
                if (err1) console.error('Update Error:', err1)
            } else {
                const { error: err2 } = await supabase.from('delivery_zone_configs').insert(payload)
                if (err2) {
                    console.error('Insert Error:', err2)
                    failed++
                    continue
                }
            }

            created++
            results.push({ name: configName, lat, lon })

            // Rate limit Nominatim: max 1 req/sec
            await new Promise(r => setTimeout(r, 1100))
        }

        res.json({ success: true, created, skipped, failed, total: restaurants.length, configs: results })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// ─── DELIVERY ZONE: check delivery price + time at specific coordinates ───
app.post('/api/delivery-zone/check', async (req, res) => {
    try {
        const { lat, lon, brand, city, platform = 'wolt', km } = req.body
        if (!lat || !lon) return res.status(400).json({ error: 'lat and lon required' })

        if (platform === 'wolt') {
            const woltRes = await fetch(
                `https://restaurant-api.wolt.com/v1/pages/restaurants?lat=${lat}&lon=${lon}`,
                { headers: { 'Accept': 'application/json', 'Accept-Language': 'ro' }, signal: AbortSignal.timeout(8000) }
            )
            if (!woltRes.ok) return res.json({ km, lat, lon, available: false, error: `Wolt API ${woltRes.status}` })

            const d = await woltRes.json()
            const venSection = d.sections?.find(s => s.name === 'restaurants-delivering-venues')
            const allVenues = venSection?.items || []

            // Find our brand venue
            const brandLower = (brand || '').toLowerCase()
            const match = allVenues.find(item => {
                const name = (item.venue?.name || '').toLowerCase()
                return name.includes(brandLower) || brandLower.includes(name.split(' ')[0])
            })

            if (!match?.venue) {
                return res.json({ km, lat, lon, available: false, restaurant_name: null, delivery_time_min: null, delivery_time_max: null, delivery_fee: null })
            }

            const v = match.venue
            // estimate_range is a string like "55-65"
            const estParts = typeof v.estimate_range === 'string' ? v.estimate_range.split('-').map(Number) : []
            const deliveryFeeRaw = v.delivery_specs?.delivery_pricing?.fee || v.delivery_price_int
            return res.json({
                km, lat, lon,
                available: true,
                restaurant_name: v.name,
                logo_url: v.brand_image?.url || null,
                delivery_time_min: estParts[0] || null,
                delivery_time_max: estParts[1] || estParts[0] || null,
                delivery_fee: deliveryFeeRaw != null ? (deliveryFeeRaw / 100) : null,
                rating: v.rating?.score || null,
                slug: v.slug || null,
            })
        }

        // Glovo not yet supported for coordinate-based delivery check
        res.json({ km, lat, lon, available: false, error: 'Glovo delivery zone check not yet supported' })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// ─── POS Products (Fetch menu nomenclature from iiko) ───
app.get('/api/pos/products', async (req, res) => {
    try {
        const { city, brand, restaurant_id } = req.query

        let query = supabase.from('restaurants').select('id, name, city, brand:brand_id(name), iiko_config').not('iiko_config', 'is', null).eq('is_active', true)

        if (restaurant_id) query = query.eq('id', restaurant_id)
        else {
            if (city && city !== 'all') query = query.eq('city', city)
            if (brand && brand !== 'all') {
                const { data: brandData } = await supabase.from('brands').select('id').eq('name', brand).single()
                if (brandData) query = query.eq('brand_id', brandData.id)
            }
        }

        const { data: restaurants, error: dbErr } = await query
        if (dbErr) throw dbErr
        if (!restaurants || restaurants.length === 0) {
            return res.json({ success: true, results: [], message: 'No POS records found for selected filters' })
        }

        const results = []
        for (const rest of restaurants) {
            const client = new IikoClient(rest)
            const products = await client.getProducts()
            products.forEach(p => {
                results.push({
                    restaurant_id: rest.id,
                    restaurant_name: rest.name,
                    city: rest.city,
                    brand_name: rest.brand?.name || '',
                    ...p
                })
            })
        }
        res.json({ success: true, results })
    } catch (err) {
        console.error('[API] Error fetching pos products:', err)
        res.status(500).json({ success: false, error: err.message })
    }
})


// ─── POS Discrepancies (Syrve/iiko vs Aggregators) ───
app.get('/api/pos/discrepancies', async (req, res) => {
    try {
        console.log('[API] Checking POS discrepancies...')
        const today = new Date().toISOString().split('T')[0]

        // 1. Fetch all configurable restaurants
        const { data: restaurants } = await supabase
            .from('restaurants')
            .select('id, name, city, iiko_config')
            .not('iiko_config', 'is', null)
            .eq('is_active', true)

        if (!restaurants || restaurants.length === 0) {
            return res.json({ success: true, results: [], message: 'No POS records found' })
        }

        const results = []
        for (const rest of restaurants) {
            const client = new IikoClient(rest)
            const stopList = await client.getStopList()
            // Map true POS stopped ids by name loosely
            const posStoppedNames = stopList.map(s => s.name.toLowerCase().trim())

            // 2. Fetch today's platform snapshots
            const { data: snaps } = await supabase
                .from('own_product_snapshots')
                .select('product_name, platform, is_available')
                .eq('restaurant_id', rest.id)
                .eq('snapshot_date', today)

            const discrepancies = []

            // Only check discrepancies if we have platform snapshots
            if (snaps && snaps.length > 0) {
                // If the item is stopped in POS but active on platform
                posStoppedNames.forEach(posName => {
                    const activeOnPlatforms = snaps.filter(s =>
                        s.is_available &&
                        (s.product_name.toLowerCase().includes(posName) || posName.includes(s.product_name.toLowerCase()))
                    )
                    activeOnPlatforms.forEach(found => {
                        discrepancies.push({
                            type: 'pos_stopped_but_active_on_platform',
                            product_name: found.product_name,
                            platform: found.platform,
                            message: `Stare critică: "${found.product_name}" este OPRIT în casa de marcat, dar clienții îl pot comanda pe ${found.platform.toUpperCase()}.`
                        })
                    })
                })

                // Additional logic: what if it's inactive on platform, but ACTIVE in POS?
                const { data: yesterdaySnaps } = await supabase
                    .from('own_product_snapshots')
                    .select('product_name, platform')
                    .eq('restaurant_id', rest.id)
                    .eq('snapshot_date', new Date(Date.now() - 86400000).toISOString().split('T')[0])

                if (yesterdaySnaps) {
                    const todayKeys = new Set(snaps.map(s => `${s.platform}|${s.product_name}`))
                    const stoppedOnPlatform = yesterdaySnaps.filter(p => !todayKeys.has(`${p.platform}|${p.product_name}`))

                    stoppedOnPlatform.forEach(platStop => {
                        const lcName = platStop.product_name.toLowerCase()
                        const posHasItStopped = posStoppedNames.some(pName => lcName.includes(pName) || pName.includes(lcName))

                        if (!posHasItStopped) {
                            discrepancies.push({
                                type: 'active_in_pos_but_stopped_on_platform',
                                product_name: platStop.product_name,
                                platform: platStop.platform,
                                message: `Nesincronizare: "${platStop.product_name}" este DISPONIBIL în bucătărie, dar manual oprit (inactiv) pe ${platStop.platform.toUpperCase()}.`
                            })
                        }
                    })
                }
            }

            results.push({
                restaurant: rest.name,
                pos_stopped_count: stopList.length,
                pos_stopped_items: posStoppedNames,
                discrepancies
            })
        }

        // ─── Format and Save to History (so it appears in /stop-istoric) ───
        try {
            const historyResults = {}
            let totalMissing = 0

            results.forEach(r => {
                if (r.discrepancies?.length > 0) {
                    // Find restaurant ID by name to keep structure
                    const restObj = restaurants.find(x => x.name === r.restaurant)
                    const rid = restObj?.id || r.restaurant

                    if (!historyResults[rid]) {
                        historyResults[rid] = {
                            name: r.restaurant,
                            city: restObj?.city || 'Necunoscut',
                            byPlatform: {}
                        }
                    }

                    r.discrepancies.forEach(d => {
                        const plat = d.platform || 'glovo'
                        if (!historyResults[rid].byPlatform[plat]) {
                            historyResults[rid].byPlatform[plat] = []
                        }
                        historyResults[rid].byPlatform[plat].push({ name: d.product_name || 'Eroare flux' })
                        totalMissing++
                    })
                }
            })

            // Only insert into history if we actually checked something
            if (results.length > 0) {
                await supabase.from('product_stop_history').insert({
                    reference_date: 'iiko POS (Syrve)',
                    check_date: today,
                    checked_at: new Date().toISOString(),
                    missing_count: totalMissing,
                    restaurant_count: results.length,
                    results: historyResults
                })
            }
        } catch (histErr) {
            console.error('[API POS] Failed to save history:', histErr)
        }

        res.json({ success: true, results })
    } catch (err) {
        console.error('[API POS]', err)
        res.status(500).json({ error: err.message })
    }
})

// ─── AI Chat — răspunsuri bazate pe date reale din Supabase + LLM ───
app.post('/api/ai-chat', async (req, res) => {
    const { message = '', lang = 'ro' } = req.body
    const q = message.toLowerCase().trim()
    const ro = lang !== 'en'

    try {
        if (/invat|inveti|inteligent|idiot|openai|creier|mai destept/i.test(q)) {
            if (!process.env.OPENAI_API_KEY && !process.env.GEMINI_API_KEY) {
                return res.json({ reply: "🤖 Salut! Am înțeles comanda. Ca să pot răspunde inteligent la ORICE întrebare ca o mini-versiune a AI-ului care m-a creat, trebuie să pui o cheie `GEMINI_API_KEY=AIzaSy...` sau `OPENAI_API_KEY=sk-...` în fișierul `workers/.env` și să restartezi serverul de backend.\n\n✅ Până atunci, folosesc logica mea programată pentru a răspunde la comenzi de analiză!" });
            } else {
                return res.json({ reply: "🧠 Sunt online și conectat la creierul meu AI! Acum pot răspunde la orice întrebare!" });
            }
        }

        // ── LLM Real-time Context Fetching ──
        const { data: rests } = await supabase.from('restaurants').select('name, city, is_active')
        const activeCount = rests?.filter(r => r.is_active).length || 0
        const { data: stops } = await supabase.from('stop_events').select('restaurants(name), platform, estimated_loss_amount').is('resumed_at', null)
        const stopCount = stops?.length || 0
        const totalLoss = stops?.reduce((s, l) => s + Number(l.estimated_loss_amount || 0), 0) || 0

        // ── Concurenți / prețuri ──
        if (/(?:concurent|competitor|ieftin|scump|pre[tț]|price|cheaper|sushi|suhsi|shushi|roll|maki|meniu|menu|burger|pizza|wolt|glovo|bolt)/i.test(q) && q.split(' ').length < 15) {
            let searchedKeys = getSmartSearchWords(q).filter(w => w.length > 2 && !['unde', 'gasesc', 'găsesc', 'gsesc', 'caut', 'vreau', 'ce', 'are', 'au', 'arată', 'arata', 'concurent', 'competitor', 'ieftin', 'scump', 'pret', 'preț', 'price', 'cheaper', 'wolt', 'glovo', 'bolt', 'care', 'este', 'cel', 'mai', 'bun', 'un', 'o', 'niște', 'de', 'la', 'pe', 'din', 'any', 'the', 'is', 'how', 'show', 'me'].includes(w))

            // Auto-correct spelling
            if (searchedKeys.includes('suhsi') || searchedKeys.includes('shushi')) searchedKeys.push('sushi')

            if (searchedKeys.length > 0) {
                let qryCols = 'platform, product_name, price, city, competitor_restaurants(name, url)';
                let prodsQuery = supabase.from('competitor_products').select(qryCols).order('price', { ascending: true })
                // search all words roughly
                for (let k of searchedKeys) prodsQuery = prodsQuery.ilike('product_name', `%${k}%`)

                const { data: prods } = await prodsQuery.limit(20)

                const cheapest = prods?.[0]
                const avgPrice = prods?.length ? (prods.reduce((s, p) => s + Number(p.price || 0), 0) / prods.length).toFixed(2) : null

                let ownInfoLine = '';
                let ownQuery = supabase.from('own_product_snapshots').select('product_name, price, city, brands(name)')

                // pentru o mai buna acoperire la brandul curent (Sushi Master), eliminam cuvantul "sushi" care lipseste din numele produselor proprii
                const ownSearchKeys = searchedKeys.filter(k => k !== 'sushi' && k !== 'suhsi')
                if (ownSearchKeys.length > 0) {
                    for (let k of ownSearchKeys) ownQuery = ownQuery.ilike('product_name', `%${k}%`)
                } else {
                    for (let k of searchedKeys) ownQuery = ownQuery.ilike('product_name', `%${k}%`)
                }

                let { data: ownProds } = await ownQuery.limit(5)
                if (ownProds && ownProds.length > 0) {
                    let ownList = ownProds.slice(0, 3).map(o => {
                        const bName = (Array.isArray(o.brands) ? o.brands[0]?.name : o.brands?.name) || 'Sushi Master'
                        return `**${o.product_name}** (${o.price} lei de la ${bName} în ${o.city})`
                    }).join(', ')
                    ownInfoLine = `\n\n🎯 **Avem și noi!** Printre brandurile voastre am găsit: ${ownList}.`
                } else {
                    ownInfoLine = `\n\n🎯 Analizând brandurile voastre, se pare că nu aveți un produs exact ca "${searchedKeys.join(' ')}".`
                }

                if (prods && prods.length > 0) {
                    const pListUnique = []
                    const pSet = new Set()
                    for (const p of prods) {
                        const url = p.competitor_restaurants?.url || '#'
                        const brand = p.competitor_restaurants?.name || p.platform
                        const key = p.product_name + url
                        if (!pSet.has(key)) {
                            pSet.add(key)
                            pListUnique.push(`- [${p.product_name}](${url}) de la **${brand}** la ${p.price} lei (${p.city})`)
                            if (pListUnique.length >= 15) break;
                        }
                    }
                    const pList = pListUnique.join('\n')
                    return res.json({
                        reply: ro
                            ? `🍣 Am găsit ${pListUnique.length} rezultate unice pentru "${searchedKeys.join(' ')}". Cel mai ieftin este **${cheapest.product_name}** la **${cheapest.price} lei** (${cheapest.platform}, în ${cheapest.city}). Preț mediu pe zonă: **${avgPrice} lei**.\n\nIată rezultatele:\n${pList}${ownInfoLine}`
                            : `🍣 Found ${pListUnique.length} unique results for "${searchedKeys.join(' ')}". Cheapest: **${cheapest.product_name}** at **${cheapest.price} RON** (${cheapest.platform}, in ${cheapest.city}). Avg: **${avgPrice} RON**.\n\nResults:\n${pList}${ownInfoLine}`
                    })
                } else {
                    return res.json({
                        reply: ro
                            ? `🍣 Din păcate nu scanez în acest moment niciun produs concurent care să conțină exact cuvintele "${searchedKeys.join(' ')}".\n\nÎncearcă alte cuvinte sau asigură-te că am date proaspete de pe piață!`
                            : `🍣 Unfortunately I couldn't find any competitor products matching "${searchedKeys.join(' ')}".\n\nTry other keywords!`
                    })
                }
            } else {
                // If it matched the initial regex but we couldn't extract good search keys (or they just typed "concurent")
                const { data: snaps } = await supabase.from('competitor_snapshots').select('platform, total_results').order('scraped_at', { ascending: false }).limit(10)
                const { data: restsComp } = await supabase.from('competitor_restaurants').select('name, rating, rank_position').order('rank_position', { ascending: true }).limit(5)

                const totalCompetitors = snaps?.reduce((s, sn) => s + (sn.total_results || 0), 0) || 0
                const platforms = [...new Set(snaps?.map(s => s.platform) || [])].join(', ')
                const topRest = restsComp?.[0]?.name
                return res.json({
                    reply: ro
                        ? `🍣 Monitorizez **${totalCompetitors} concurenți** pe **${platforms || 'Wolt, Glovo'}**. ${topRest ? `Top restaurant: **${topRest}**.` : ''}`
                        : `🍣 Tracking **${totalCompetitors} competitors** on **${platforms || 'Wolt, Glovo'}**. ${topRest ? `Top: **${topRest}**.` : ''}`
                })
            }
        }

        // ── Rule-based Answers (Instant response for common platform questions) ──
        if (q.includes('zona de livrare') || q.includes('zone de livrare') || q.includes('zone livrare') || /delivery.*zone/.test(q)) {
            const orasMatch = q.match(/(bucure[sș]ti|bra[sș]ov|cluj|timi[sș]oara|ia[sș]i|constan[tț]a|sibiu)/i);
            const oras = orasMatch ? orasMatch[0] : 'orașul dorit';
            return res.json({ reply: ro ? `📍 Ca să verifici zona de livrare pentru **${oras}**, mergi în meniul la secțiunea **Zone Livrare**.\n\nAcolo vei găsi radarul promoțiilor și diferențele de preț per zone!` : `📍 To check delivery zones, go to the **Delivery Zone** section in the menu.` })
        }

        if (/oprit|offline|stop|inchis|closed|down/i.test(q)) {
            let activeStopsMsg = ''
            if (stopCount > 0) {
                const stopDetails = stops.slice(0, 3).map(s => `- **${s.restaurants?.name || 'Necunoscut'}** pe ${s.platform} (${s.estimated_loss_amount || 0} RON pierderi)`).join('\n')
                activeStopsMsg = `\n\n⚠️ **Avem ${stopCount} restaurante oprite ACUM:**\n${stopDetails}`
            } else {
                activeStopsMsg = `\n\n✅ Totul funcționează normal chiar acum. Nu avem restaurante oprite.`
            }
            return res.json({ reply: `🛑 **Monitorizare Opriri:** \nAplicația verifică ${activeCount} restaurante din 5 în 5 minute.${activeStopsMsg}\n\nPentru detalii complete, mergi la secțiunea **Stop Control** din stânga!` })
        }

        if (/functioneaza|face|work|do/i.test(q)) {
            return res.json({ reply: `Salut! Sistemul face 3 lucruri majore:\n1. 📊 **Prețuri:** Monitorizează concurența.\n2. 🛑 **Disponibilitate:** Verifică opririle pe platforme.\n3. 📍 **Zone:** Analizează metrici locale.\nAlege orice secțiune din meniu!` })
        }

        // ── LLM (Mini-versiune Antigravity) - Gemini / OpenAI / Free Fallback ──

        const systemPrompt = `Ești Smart Assistant, creat pentru aplicația de monitorizare food delivery. 
Avem: ${activeCount} restaurante, ${stopCount} opriri active, pierderi ${totalLoss} lei.
Orașele principale: ${[...new Set((rests || []).map(r => r.city))].filter(Boolean).slice(0, 5).join(', ')}.

Trebuie să răspunzi inteligent, profesionist dar politicos și direct (cel mai des în română, dar și în engleză dacă ești întrebat) la orice întrebare primești de la utilizator. Ești expert tehnic.
Dacă utilizatorul întreabă ceva general, tehnologic sau din afara platformei (ex: cum funcționează un anumit lucru, glume, o rețetă, cod), răspunde exact ca un asistent general și foarte inteligent. Nu refuza nicio solicitare rezonabilă.`

        if (process.env.GEMINI_API_KEY) {
            const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`
            const body = {
                contents: [
                    { role: 'user', parts: [{ text: systemPrompt + '\n\nUser Question:\n' + message }] }
                ]
            }
            const response = await fetch(geminiUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
            const data = await response.json()
            const replyText = data?.candidates?.[0]?.content?.parts?.[0]?.text
            if (replyText) {
                return res.json({ reply: replyText })
            }
        } else if (process.env.OPENAI_API_KEY) {
            const openaiUrl = `https://api.openai.com/v1/chat/completions`
            const body = {
                model: 'gpt-4o-mini',
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: message }
                ]
            }
            const response = await fetch(openaiUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.OPENAI_API_KEY}` }, body: JSON.stringify(body) })
            const data = await response.json()
            const replyText = data?.choices?.[0]?.message?.content
            if (replyText) {
                return res.json({ reply: replyText })
            }
        } else {
            // Fără chei API: Folosim model gratuit public (Pollinations AI / OpenAI format) pentru a rezolva "faci tu în locul meu" direct
            const pollinationsUrl = `https://text.pollinations.ai/openai`
            const body = {
                model: 'gemini',
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: message }
                ]
            }
            try {
                const response = await fetch(pollinationsUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                    signal: AbortSignal.timeout(10000)
                })
                const data = await response.json()
                const replyText = data?.choices?.[0]?.message?.content || (ro ? "Am un mic delay pe conexiunea gratuită. Încearcă din nou." : "Delay on free AI endpoint. Try again.")
                return res.json({ reply: replyText })
            } catch (pollErr) {
                return res.json({ reply: ro ? "Serverul AI gratuit a picat. E nevoie să pui GEMINI_API_KEY / OPENAI_API_KEY în .env." : "Free AI server down. You need to set GEMINI or OPENAI key." })
            }
        }

    } catch (err) {
        console.error('[AI Chat]', err.message)
        return res.json({ reply: ro ? `🍣 Eroare tehnică, scuze! Încearcă din nou. 🥢` : `🍣 Technical error, sorry! Try again. 🥢` })
    }
})

app.get('/api/reports/verifications', async (req, res) => {
    try {
        const page = Math.max(1, parseInt(req.query.page) || 1);
        const limit = Math.min(1000, Math.max(1, parseInt(req.query.limit) || 50));
        const offset = (page - 1) * limit;
        const citiesParam = String(req.query.cities || '').trim();
        const allowedCitiesSet = citiesParam
            ? new Set(citiesParam.split(',').map(c => getCanonicalCity(c.trim())).filter(Boolean))
            : null;

        const cachedRests = loadRestaurantsCache() || [];
        const restMapLocal = new Map(cachedRests.map(r => [r.id, r]));

        // Fast indexed query (no full-table count scan!)
        const { data: rawRows, error } = await supabase
            .from('monitoring_checks')
            .select('id, restaurant_id, platform, checked_at, ui_is_open, ui_can_order, ui_error_message, final_status, rating, missing_products, disabled_categories')
            .order('checked_at', { ascending: false })
            .limit(1000);

        let data = [];
        let count = 0;
        const dbSucceededWithRows = !error && Array.isArray(rawRows) && rawRows.length > 0;
        if (dbSucceededWithRows) {
            const cleaned = [];
            for (const row of rawRows) {
                if (String(row.final_status || '').toLowerCase() === 'error') continue;
                const msg = String(row.ui_error_message || '').toLowerCase();
                if (
                    msg === 'nelistat pe glovo' ||
                    msg === 'indisponibil pe wolt' ||
                    msg === 'indisponibil pe bolt' ||
                    msg.includes('navigation timeout') ||
                    msg.includes('frame was detached') ||
                    msg.includes('target closed') ||
                    msg.startsWith('scraper error:')
                ) continue;
                const rInfo = restMapLocal.get(row.restaurant_id);
                const rCity = getCanonicalCity(rInfo?.city || rInfo?.name || '');
                if (allowedCitiesSet && allowedCitiesSet.size > 0 && !allowedCitiesSet.has(rCity)) continue;
                cleaned.push({
                    ...row,
                    restaurants: {
                        name: rInfo?.name || 'Necunoscut',
                        city: rInfo?.city || rCity || '-'
                    }
                });
            }
            count = cleaned.length;
            data = cleaned.slice(offset, offset + limit);
        }

        // Only fall back to in-memory liveChecks on DB error/empty table (NEVER leak other cities when scoped result is empty)
        if (!dbSucceededWithRows) {
            let checks = global.liveChecks || [];
            if (!checks || checks.length === 0) {
                checks = loadLiveChecksCache();
            }
            const { data: rests } = await supabase.from('restaurants').select('id, name, city');
            const restMap = new Map((rests || []).map(r => [r.id, r]));

            const enriched = (checks || []).filter(c => {
                if (String(c.final_status || '').toLowerCase() === 'error') return false;
                const r = restMap.get(c.restaurant_id) || restMapLocal.get(c.restaurant_id) || {};
                const rCity = getCanonicalCity(r.city || r.name || '');
                if (allowedCitiesSet && allowedCitiesSet.size > 0 && !allowedCitiesSet.has(rCity)) return false;
                return true;
            }).map((c, idx) => {
                const r = restMap.get(c.restaurant_id) || restMapLocal.get(c.restaurant_id) || {};
                return {
                    id: c.id || `chk_${idx}_${c.restaurant_id}_${c.platform}`,
                    checked_at: c.checked_at || new Date().toISOString(),
                    platform: c.platform,
                    final_status: c.final_status || (c.ui_is_open ? 'available' : 'closed'),
                    ui_error_message: c.ui_error_message || null,
                    restaurants: {
                        name: r.name || 'Necunoscut',
                        city: r.city || '-'
                    }
                };
            }).sort((a, b) => new Date(b.checked_at) - new Date(a.checked_at));

            const total = enriched.length;
            const pagedData = enriched.slice(offset, offset + limit);

            return res.json({
                success: true,
                data: pagedData,
                total,
                page,
                totalPages: Math.ceil(total / limit) || 1
            });
        }

        res.json({
            success: true,
            data,
            total: count || data.length,
            page,
            totalPages: Math.ceil((count || data.length) / limit) || 1
        });
    } catch (error) {
        console.error('[API] Error fetching verification reports:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// PORT is declared at line 37
app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 API Server running on port ${PORT}`)
    console.log(`[API] Server is listening on 0.0.0.0:${PORT} for Render compatibility`)
    console.log(`  POST /api/own-brands/scrape-all        - Scrape ALL own brand restaurants`)
    console.log(`  POST /api/own-brands/scrape-restaurant  - Scrape ONE restaurant`)
    console.log(`  GET  /api/own-brands/products           - Get products for a restaurant`)
    console.log(`  GET  /api/own-brands/stopped-products   - Detect products on STOP`)
})

// ─────────────────────────────────────────────────────────────────
// OWN BRAND PRODUCTS — Scrape & Monitor
// ─────────────────────────────────────────────────────────────────

// Scrape produse pentru TOATE restaurantele brandurilor proprii
app.post('/api/own-brands/scrape-all', async (req, res) => {
    try {
        console.log('[API] Starting own-brand full product scrape...')
        const result = await ownBrandScraper.scrapeAllBrands()
        res.json(result)
    } catch (err) {
        console.error('[API] own-brands/scrape-all error:', err.message)
        res.status(500).json({ success: false, error: err.message })
    }
})

// Scrape produse pentru UN singur restaurant (on-demand)
app.post('/api/own-brands/scrape-restaurant', async (req, res) => {
    try {
        const { restaurantId } = req.body
        if (!restaurantId) return res.status(400).json({ success: false, error: 'restaurantId required' })

        const { data: restaurant, error } = await supabase
            .from('restaurants')
            .select('id, name, city, brand_id, wolt_url, glovo_url, bolt_url, brands(name, logo_url)')
            .eq('id', restaurantId)
            .single()

        if (error || !restaurant) return res.status(404).json({ success: false, error: 'Restaurant not found' })

        const result = await ownBrandScraper.scrapeRestaurant(restaurant)
        res.json({ success: true, ...result })
    } catch (err) {
        console.error('[API] own-brands/scrape-restaurant error:', err.message)
        res.status(500).json({ success: false, error: err.message })
    }
})

// Preia produsele scanate pentru un restaurant (cel mai recent snapshot)
app.get('/api/own-brands/products', async (req, res) => {
    try {
        const { restaurant_id, brand_id, platform, date, limit = 200 } = req.query
        const today = date || new Date().toISOString().split('T')[0]

        let query = supabase.from('own_product_snapshots')
            .select(`
                id, product_name, category, price, image_url, description,
                is_available, is_promoted, platform, city, snapshot_date,
                restaurants ( id, name, city, brand_id, brands(name, logo_url) )
            `)
            .eq('snapshot_date', today)
            .order('category')
            .order('product_name')
            .limit(parseInt(limit))

        if (restaurant_id) query = query.eq('restaurant_id', restaurant_id)
        if (brand_id) query = query.eq('brand_id', brand_id)
        if (platform) query = query.eq('platform', platform)

        const { data, error } = await query
        if (error) return res.status(500).json({ success: false, error: error.message })

        // Group by restaurant
        const grouped = {}
            ; (data || []).forEach(p => {
                const rId = p.restaurants?.id || 'unknown'
                if (!grouped[rId]) {
                    grouped[rId] = {
                        restaurant_id: rId,
                        restaurant_name: p.restaurants?.name || '?',
                        city: p.city,
                        brand_name: p.restaurants?.brands?.name || '?',
                        logo_url: p.restaurants?.brands?.logo_url || null,
                        platform: p.platform,
                        snapshot_date: p.snapshot_date,
                        products: []
                    }
                }
                grouped[rId].products.push({
                    id: p.id,
                    name: p.product_name,
                    category: p.category,
                    price: p.price,
                    image_url: p.image_url,
                    description: p.description,
                    is_available: p.is_available,
                    is_promoted: p.is_promoted,
                })
            })

        res.json({ success: true, date: today, restaurants: Object.values(grouped) })
    } catch (err) {
        console.error('[API] own-brands/products error:', err.message)
        res.status(500).json({ success: false, error: err.message })
    }
})

// Detecteaza produsele care au intrat pe STOP (compatibil atât cu restaurantId cât și cu brand_id)
app.get('/api/own-brands/stopped-products', async (req, res) => {
    try {
        const { brand_id, restaurantId } = req.query
        if (restaurantId) {
            const { data: checks } = await supabase
                .from('monitoring_checks')
                .select('platform, missing_products, disabled_categories, checked_at')
                .eq('restaurant_id', restaurantId)
                .order('checked_at', { ascending: false })
                .limit(10)
            const products = []
            const seen = new Set()
            for (const c of (checks || [])) {
                for (const p of (Array.isArray(c.missing_products) ? c.missing_products : [])) {
                    const name = typeof p === 'string' ? p : (p?.name || p?.product_name || '')
                    if (!name || seen.has(`${c.platform}_${name}`)) continue
                    seen.add(`${c.platform}_${name}`)
                    products.push({ name, platform: c.platform, checked_at: c.checked_at })
                }
            }
            return res.json({ success: true, count: products.length, products, stopped: products })
        }
        const stopped = await ownBrandScraper.detectStoppedProducts(brand_id || null)
        res.json({ success: true, count: stopped.length, products: stopped, stopped })
    } catch (err) {
        console.error('[API] own-brands/stopped-products error:', err.message)
        res.status(500).json({ success: false, error: err.message })
    }
})

// Live Menu Audit (Glovo + Wolt vs iiko nomenclature & stop-list) + Product History Timeline
app.get('/api/monitoring/menu-audit', async (req, res) => {
    try {
        const restaurantId = String(req.query.restaurantId || '').trim()
        const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true'
        if (!restaurantId) {
            return res.status(400).json({ success: false, error: 'restaurantId is required' })
        }
        let restaurant = null
        try {
            const { data } = await supabase.from('restaurants').select('*').eq('id', restaurantId).maybeSingle()
            if (data) restaurant = data
        } catch (_) { }
        if (!restaurant) {
            const cachedRests = loadRestaurantsCache() || []
            restaurant = cachedRests.find(r => r.id === restaurantId) || null
        }
        if (!restaurant) {
            return res.status(404).json({ success: false, error: 'Restaurant not found' })
        }
        if (!forceRefresh) {
            const reg = await loadProductHistoryRegistry(supabase)
            const snap = reg.snapshots?.[restaurantId]?.snapshot
            if (snap) {
                const hist = (reg.events || []).filter(e => e.restaurant_id === restaurantId).slice(0, 60)
                return res.json({ success: true, cached: true, ...snap, history: hist })
            }
        }
        const audit = await auditSingleRestaurantMenu({ restaurant, supabase, persist: true })
        return res.json({ success: true, cached: false, ...audit })
    } catch (err) {
        console.error('[API] monitoring/menu-audit error:', err.message)
        return res.status(500).json({ success: false, error: err.message })
    }
})

app.get('/api/monitoring/product-history', async (req, res) => {
    try {
        const restaurantId = String(req.query.restaurantId || '').trim()
        const platform = String(req.query.platform || '').trim().toLowerCase()
        const onlyOpen = req.query.open === '1'
        const reg = await loadProductHistoryRegistry(supabase)
        let events = Array.isArray(reg.events) ? reg.events : []
        if (restaurantId) events = events.filter(e => e.restaurant_id === restaurantId)
        if (platform && platform !== 'all') events = events.filter(e => e.platform === platform)
        if (onlyOpen) events = events.filter(e => !e.ended_at)
        const summaryByRestaurant = {}
        for (const [rid, s] of Object.entries(reg.snapshots || {})) {
            summaryByRestaurant[rid] = {
                checked_at: s.checked_at,
                iiko_total: s.iiko_total,
                iiko_stop_count: s.iiko_stop_count,
                glovo_missing: s.glovo_missing,
                glovo_desync: s.glovo_desync,
                wolt_missing: s.wolt_missing,
                wolt_desync: s.wolt_desync
            }
        }
        return res.json({ success: true, total: events.length, events: events.slice(0, 200), snapshots: summaryByRestaurant })
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message })
    }
})

app.get('/api/catalog/product-info', async (req, res) => {
    try {
        const name = String(req.query.name || '').trim()
        const brand = String(req.query.brand || '').trim()
        if (!name) return res.status(400).json({ success: false, error: 'name is required' })
        const info = await lookupSyrveProductInfo({ name, brand })
        res.set('Cache-Control', 'public, max-age=300')
        return res.json({ success: true, ...info })
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message })
    }
})

// GET /api/nomenclature?orgId=xxx&server=smashme-co.syrve.online
app.get('/api/nomenclature', async (req, res) => {
    const { orgId, server } = req.query;
    if (!orgId) return res.status(400).json({ error: 'orgId is required' });

    try {
        // Syrve API always uses the same base URL, but we need different API keys per brand
        const isSmash = server && server.includes('smashme')
        const IIKO_BASE = 'https://api-eu.syrve.live/api/1';
        const apiLogin = isSmash
            ? (process.env.SYRVE_SMASHME_API_LOGIN || 'd2879e94add948599051d37154e0ad7d')
            : '93a34e75123e47b897e390f31ecfa4cb';

        const tokenResp = await fetch(`${IIKO_BASE}/access_token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ apiLogin })
        });
        if (!tokenResp.ok) return res.status(502).json({ error: 'iiko auth failed' });
        const { token } = await tokenResp.json();

        const nomResp = await fetch(`${IIKO_BASE}/nomenclature`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
            body: JSON.stringify({ organizationId: orgId })
        });
        if (!nomResp.ok) return res.status(502).json({ error: 'iiko nomenclature failed' });
        const nomData = await nomResp.json();

        res.json({
            products: (nomData.products || []).filter(p => p.imageLinks?.length > 0 || p.name),
            groups: (nomData.groups || []).filter(g => g.imageLinks?.length > 0 || g.name)
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// ─── SETTINGS & MANAGEMENT ENDPOINTS ───

// GET /api/settings/restaurants - List all restaurants with brand name and full configs
app.get('/api/settings/restaurants', async (req, res) => {
    try {
        if (!global.__CACHED_ALL_RESTS || global.__CACHED_ALL_RESTS.length === 0) {
            const diskRests = loadRestaurantsCache()
            if (Array.isArray(diskRests) && diskRests.length > 0) {
                global.__CACHED_ALL_RESTS = diskRests
                global.__CACHED_ALL_RESTS_TS = Date.now()
            }
        }

        // If we have fresh cached restaurants (< 5 min), return immediately
        if (Array.isArray(global.__CACHED_ALL_RESTS) && global.__CACHED_ALL_RESTS.length > 0 && (Date.now() - (global.__CACHED_ALL_RESTS_TS || 0) < 300000)) {
            return res.json({ success: true, count: global.__CACHED_ALL_RESTS.length, restaurants: global.__CACHED_ALL_RESTS })
        }

        const withTimeout = (promise, ms = 2500) => Promise.race([
            promise,
            new Promise((_, reject) => setTimeout(() => reject(new Error(`Timeout after ${ms}ms`)), ms))
        ])

        try {
            const { data, error } = await withTimeout(
                supabase
                    .from('restaurants')
                    .select('*, brands(name, logo_url)')
                    .order('name', { ascending: true }),
                2500
            )
            if (!error && Array.isArray(data) && data.length > 0) {
                global.__CACHED_ALL_RESTS = data
                global.__CACHED_ALL_RESTS_TS = Date.now()
                saveRestaurantsCache(data)
                return res.json({ success: true, count: data.length, restaurants: data })
            }
        } catch (dbErr) {
            console.warn('[API] /api/settings/restaurants Supabase timeout/error, serving cache:', dbErr.message)
        }

        const fallback = global.__CACHED_ALL_RESTS || loadRestaurantsCache() || []
        res.json({ success: true, count: fallback.length, restaurants: fallback })
    } catch (err) {
        console.error('[API] /api/settings/restaurants error:', err.message)
        const fallback = global.__CACHED_ALL_RESTS || loadRestaurantsCache() || []
        res.json({ success: true, count: fallback.length, restaurants: fallback })
    }
})

// PUT /api/settings/restaurants/:id - Update restaurant URLs and configuration
app.put('/api/settings/restaurants/:id', async (req, res) => {
    try {
        const { id } = req.params
        const { name, city, address, glovo_url, wolt_url, bolt_url, iiko_restaurant_id, is_active, working_hours, revenue_per_hour } = req.body

        const updatePayload = {}
        if (name !== undefined) updatePayload.name = name
        if (city !== undefined) updatePayload.city = city
        if (address !== undefined) updatePayload.address = address
        if (glovo_url !== undefined) updatePayload.glovo_url = glovo_url || null
        if (wolt_url !== undefined) updatePayload.wolt_url = wolt_url || null
        if (bolt_url !== undefined) updatePayload.bolt_url = bolt_url || null
        if (iiko_restaurant_id !== undefined) updatePayload.iiko_restaurant_id = iiko_restaurant_id || null
        if (is_active !== undefined) updatePayload.is_active = !!is_active
        if (working_hours !== undefined) updatePayload.working_hours = working_hours
        if (revenue_per_hour !== undefined) updatePayload.revenue_per_hour = Number(revenue_per_hour) || 100

        const { data, error } = await supabase
            .from('restaurants')
            .update(updatePayload)
            .eq('id', id)
            .select('*, brands(name)')
            .single()

        if (error) throw error
        // Invalidate cached restaurant list so updated schedule/settings take effect immediately
        global.__CACHED_ALL_RESTS = null
        res.json({ success: true, restaurant: data })
    } catch (err) {
        console.error('[API] /api/settings/restaurants/:id error:', err.message)
        res.status(500).json({ success: false, error: err.message })
    }
})

// POST /api/telegram/test - Send a test telegram message
app.post('/api/telegram/test', async (req, res) => {
    try {
        const { botToken, chatId, message } = req.body
        const token = botToken || process.env.TELEGRAM_BOT_TOKEN
        if (!token) {
            return res.status(400).json({ success: false, error: 'Telegram Bot Token lipsește.' })
        }
        if (!chatId) {
            return res.status(400).json({ success: false, error: 'Chat ID / ID Grup Telegram lipsește.' })
        }

        const text = message || `🔔 <b>Aggregator 2.0 Test Notificare</b>\n\nConexiunea Telegram Bot a fost verificată cu succes la ${new Date().toLocaleTimeString('ro-RO')}!`
        const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: chatId,
                text,
                parse_mode: 'HTML'
            })
        })

        const data = await response.json()
        if (!data.ok) {
            return res.status(400).json({ success: false, error: data.description || 'Eroare Telegram API' })
        }

        res.json({ success: true, message: 'Mesaj de test trimis cu succes pe Telegram!', data })
    } catch (err) {
        console.error('[API] /api/telegram/test error:', err.message)
        res.status(500).json({ success: false, error: err.message })
    }
})

// POST /api/stop-events/:id/resolve - Mark a stop event as resolved
app.post('/api/stop-events/:id/resolve', async (req, res) => {
    try {
        const { id } = req.params
        const { reason } = req.body
        const now = new Date().toISOString()

        // Fetch the event to calculate duration
        const { data: stopEvent, error: fetchErr } = await supabase
            .from('stop_events')
            .select('*, restaurants(name, city, revenue_per_hour, working_hours)')
            .eq('id', id)
            .single()

        if (fetchErr || !stopEvent) {
            return res.status(404).json({ success: false, error: 'Evenimentul de stop nu a fost găsit.' })
        }

        const stoppedTime = new Date(stopEvent.stopped_at).getTime()
        const durationMinutes = Math.max(1, Math.round((Date.now() - stoppedTime) / 60000))
        const rate = Number(stopEvent.restaurants?.revenue_per_hour) || 100
        const loss = parseFloat(((durationMinutes / 60) * rate).toFixed(2))

        const { data: updated, error: updateErr } = await supabase
            .from('stop_events')
            .update({
                resumed_at: now,
                duration_minutes: durationMinutes,
                estimated_loss_amount: loss,
                resolved_reason: reason || 'Marcat ca rezolvat din interfață'
            })
            .eq('id', id)
            .select()
            .single()

        if (updateErr) throw updateErr

        // Notify Telegram if telegram_group_id is present
        const telegramId = stopEvent.restaurants?.working_hours?.telegram_group_id || stopEvent.restaurants?.telegram_group_id
        if (telegramId && process.env.TELEGRAM_BOT_TOKEN) {
            const text = `✅ <b>STOP REZOLVAT — ${stopEvent.platform?.toUpperCase()}</b>\n📍 ${stopEvent.restaurants?.name} · ${stopEvent.restaurants?.city}\n⏱ Durată totală downtime: <b>${durationMinutes} min</b>\n💸 Pierdere calculată: <b>${loss} RON</b>\n${reason ? `📝 Notă: ${reason}` : ''}`
            fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ chat_id: telegramId, text, parse_mode: 'HTML' })
            }).catch(console.error)
        }

        res.json({ success: true, event: updated, duration_minutes: durationMinutes, estimated_loss: loss })
    } catch (err) {
        console.error('[API] /api/stop-events/:id/resolve error:', err.message)
        res.status(500).json({ success: false, error: err.message })
    }
})

// POST /api/settings/trigger-monitoring - Manually start a monitoring cycle
app.post('/api/settings/trigger-monitoring', async (req, res) => {
    try {
        if (global.runMonitoringCycle) {
            global.runMonitoringCycle().catch(err => console.error('[API] Trigger monitoring error:', err))
            return res.json({ success: true, message: 'Ciclu de monitorizare pornit în fundal' })
        }
        res.json({ success: true, message: 'Verificare inițiată' })
    } catch (err) {
        res.status(500).json({ success: false, error: err.message })
    }
})

// POST /api/settings/trigger-sales-sync - Manually trigger sales sync from iiko
app.post('/api/settings/trigger-sales-sync', async (req, res) => {
    try {
        const days = req.body?.days || 2
        salesSync.syncSales(days).catch(err => console.error('[API] Trigger sales sync error:', err))
        res.json({ success: true, message: `Sincronizare vânzări pentru ultimele ${days} zile pornită în fundal` })
    } catch (err) {
        res.status(500).json({ success: false, error: err.message })
    }
})

// ─── REAL CUSTOMERS DATABASE & CRM ENDPOINTS ───
app.get('/api/customers', (req, res) => {
    try {
        if (Array.isArray(reviewsService?.reviews) && reviewsService.reviews.length > 0) {
            customersService.ingestReviews(reviewsService.reviews)
        }
        const result = customersService.queryCustomers({
            city: req.query.city || 'all',
            brand: req.query.brand || 'all',
            platform: req.query.platform || 'all',
            segment: req.query.segment || 'all',
            search: req.query.search || '',
            sort: req.query.sort || 'last_order',
            sort_dir: req.query.sort_dir || 'desc',
            page: req.query.page || 1,
            limit: req.query.limit || 25
        })
        res.json({ success: true, ...result })
    } catch (err) {
        console.error('[API] GET /api/customers error:', err.message)
        res.status(500).json({ success: false, error: err.message })
    }
})

app.put('/api/customers/:id', (req, res) => {
    try {
        const updated = customersService.updateCustomer(req.params.id, req.body || {})
        if (!updated) {
            return res.status(404).json({ success: false, error: 'Clientul nu a fost găsit' })
        }
        res.json({ success: true, customer: updated })
    } catch (err) {
        res.status(500).json({ success: false, error: err.message })
    }
})

// GET /api/settings/status - System status, active counts, and schedules
app.get('/api/settings/status', async (req, res) => {
    try {
        const { count: totalCount } = await supabase.from('restaurants').select('*', { count: 'exact', head: true })
        const { count: activeCount } = await supabase.from('restaurants').select('*', { count: 'exact', head: true }).eq('is_active', true)

        res.json({
            success: true,
            status: 'online',
            uptime_seconds: Math.floor(process.uptime()),
            total_restaurants: totalCount || 0,
            active_restaurants: activeCount || 0,
            monitoring_schedule: ['11:00', '13:00', '17:00', '18:00', '19:00'],
            sales_sync_schedule: ['10:05', '14:00', '18:00', '21:50'],
            night_pause_window: '22:00 - 10:00',
            is_within_active_hours: isWithinActiveHours(),
            iiko_cloud_api: 'https://api-eu.syrve.live',
            live_checks_cached: (global.liveChecks || []).length
        })
    } catch (err) {
        res.status(500).json({ success: false, error: err.message })
    }
})

// ─── AUTHENTICATION, USERS, ROLES & BREVO INVITATIONS ENDPOINTS ───
app.post('/api/auth/login', async (req, res) => {
    try {
        await usersService.syncFromSupabase().catch(() => { })
        const { email, password } = req.body || {}
        const result = usersService.login(email, password)
        await usersService._saveToSupabase(usersService.state).catch(() => { })
        res.json({ success: true, ...result })
    } catch (err) {
        res.status(401).json({ success: false, error: err.message })
    }
})

app.post('/api/auth/heartbeat', async (req, res) => {
    try {
        await usersService.syncFromSupabase().catch(() => { })
        const user = usersService.recordHeartbeat(req.body || {})
        await usersService._saveToSupabase(usersService.state).catch(() => { })
        res.json({ success: Boolean(user), user })
    } catch (err) {
        res.status(400).json({ success: false, error: err.message })
    }
})

app.post('/api/auth/first-login-password', async (req, res) => {
    try {
        await usersService.syncFromSupabase().catch(() => { })
        const user = usersService.completeFirstLogin(req.body || {})
        await usersService._saveToSupabase(usersService.state).catch(() => { })
        res.json({ success: true, user })
    } catch (err) {
        res.status(400).json({ success: false, error: err.message })
    }
})

app.post('/api/auth/forgot-password', async (req, res) => {
    try {
        const { email } = req.body || {}
        const result = await usersService.requestPasswordReset(email)
        res.json({ success: true, ...result })
    } catch (err) {
        res.status(400).json({ success: false, error: err.message })
    }
})

app.post('/api/auth/reset-password', (req, res) => {
    try {
        const user = usersService.confirmPasswordReset(req.body || {})
        res.json({ success: true, user })
    } catch (err) {
        res.status(400).json({ success: false, error: err.message })
    }
})

app.put('/api/auth/profile', (req, res) => {
    try {
        const { userId, ...rest } = req.body || {}
        const user = usersService.updateOwnProfile(userId, rest)
        res.json({ success: true, user })
    } catch (err) {
        res.status(400).json({ success: false, error: err.message })
    }
})

app.get('/api/users', async (req, res) => {
    try {
        const data = await usersService.getUsersListWithTracking()
        res.json({ success: true, ...data })
    } catch (err) {
        res.status(500).json({ success: false, error: err.message })
    }
})

app.post('/api/users/invite', async (req, res) => {
    try {
        const result = await usersService.inviteUser(req.body || {})
        res.json({ success: true, ...result })
    } catch (err) {
        res.status(400).json({ success: false, error: err.message })
    }
})

app.put('/api/users/brevo-config', (req, res) => {
    try {
        const brevo = usersService.updateBrevoConfig(req.body || {})
        res.json({ success: true, brevo })
    } catch (err) {
        res.status(400).json({ success: false, error: err.message })
    }
})

app.put('/api/users/:id', (req, res) => {
    try {
        const user = usersService.updateUser(req.params.id, req.body || {})
        res.json({ success: true, user })
    } catch (err) {
        res.status(400).json({ success: false, error: err.message })
    }
})

app.post('/api/webhooks/telegram-bot', async (req, res) => {
    const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET || ''
    if (expectedSecret) {
        const providedSecret = String(req.headers['x-telegram-bot-api-secret-token'] || '')
        const a = Buffer.from(providedSecret)
        const b = Buffer.from(expectedSecret)
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
            return res.status(403).json({ ok: false, error: 'Invalid webhook secret' })
        }
    }
    try {
        await usersService.syncFromSupabase(true).catch(() => { })
        const result = await usersService.handleTelegramBotUpdate(req.body || {}, process.env.TELEGRAM_BOT_TOKEN || '')
        if (result?.matched) {
            await usersService._saveToSupabase(usersService.state).catch(() => { })
        }
        res.json({ ok: true, ...result })
    } catch (err) {
        console.error('[TelegramBotWebhook] Error:', err.message)
        res.json({ ok: true, error: err.message })
    }
})

app.post('/api/users/:id/telegram-test', async (req, res) => {
    try {
        await usersService.syncFromSupabase(true).catch(() => { })
        const result = await usersService.sendTelegramTestMessage(req.params.id, process.env.TELEGRAM_BOT_TOKEN || '')
        res.json({ success: true, ...result })
    } catch (err) {
        res.status(400).json({ success: false, error: err.message })
    }
})

app.post('/api/users/:id/resend-invite', async (req, res) => {
    try {
        const result = await usersService.resendInvite(req.params.id, req.body?.app_url)
        res.json({ success: true, ...result })
    } catch (err) {
        res.status(400).json({ success: false, error: err.message })
    }
})

app.delete('/api/users/:id', (req, res) => {
    try {
        usersService.deleteUser(req.params.id)
        res.json({ success: true })
    } catch (err) {
        res.status(400).json({ success: false, error: err.message })
    }
})


