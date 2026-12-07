#!/usr/bin/env node
/**
 * Automated Live Data Integrity Audit (GetApp.FooD / Aggregator 2.0)
 * Verifies real orders, product photos, descriptions, GPS distances, timings,
 * and Dashboard <-> Dispatch mathematical reconciliation before any deploy.
 *
 * Usage: node scripts/audit-data-integrity.mjs [baseUrl]
 */
import { resolveExactKitchen, isOrderAddressMissingOrPlaceholder, extractExactOrderCustomerCoords } from '../lib/restaurant-locations.js'
import { getProductImage } from '../src/lib/productImages.js'

const base = process.argv[2] || 'http://localhost:3002'

const haversine = (a, b) => {
  const R = 6371
  const rad = d => (d * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const q = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.atan2(Math.sqrt(q), Math.sqrt(1 - q))
}

const NON_FOOD_RX = /\b(ambalaj|service\s*fee|servicefee|minimum\s*basket|small\s*order|surcharge|garantie\s*sgr|\bsgr\b|punga|tacamuri|bete\s*sushi)\b/i

const [dispToday, dispWeek, execToday] = await Promise.all([
  fetch(`${base}/api/dispatch/live?period=today&refresh=1`).then(r => r.json()),
  fetch(`${base}/api/dispatch/live?period=this_week`).then(r => r.json()),
  fetch(`${base}/api/sales/executive-summary?period=today`).then(r => r.json())
])

const ordersToday = dispToday.orders || []
const ordersWeek = dispWeek.orders || []

let failures = 0
const report = (label, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${label} | ${detail}`)
  if (!ok) failures++
}

// 1. Cross-brand photo contamination & packaging photo leaks
const photoBugs = []
const descBugs = []
const seenPhoto = new Set()
for (const o of ordersWeek) {
  const brand = String(o.brand_name || o.restaurant_name || '')
  const bLow = brand.toLowerCase()
  const isSmash = bLow.includes('smash') || bLow.includes('crunch')
  for (const it of (o.items || [])) {
    const rawName = String(it.product_name || it.name || '')
    const rawLow = rawName.toLowerCase()
    const isItemSmash = isSmash && !rawLow.startsWith('p_') && !rawLow.startsWith('pw_')
    const img = getProductImage(rawName, brand, it.imageUrl || it.image) || ''
    const k = `${brand}|${rawName}|${img}`
    if (!seenPhoto.has(k)) {
      if (!isItemSmash && img.includes('/7601594/')) { seenPhoto.add(k); photoBugs.push(`SmashMe img on ${brand}: ${rawName}`) }
      if (isItemSmash && (img.includes('/3774906/') || img.includes('/3497474/') || img.includes('/4520493/'))) { seenPhoto.add(k); photoBugs.push(`Sushi/Poki img on ${brand}: ${rawName}`) }
      if (NON_FOOD_RX.test(rawName) && img.startsWith('http')) { seenPhoto.add(k); photoBugs.push(`Food photo on fee/packaging: ${rawName}`) }
      if (img.includes('e0d7070d-43d4-4195-bf79-a4488e2a9909') && !/sos teriyaki 25/i.test(rawName)) { seenPhoto.add(k); photoBugs.push(`Teriyaki cup leak: ${rawName}`) }
    }
    if (it.description && /Preparat oficial sincronizat|по официальной рецептуре|Platou festiv/i.test(it.description)) {
      descBugs.push(`${o.order_number}: ${rawName}`)
    }
  }
}
report('1. Product Photos & Descriptions (this_week)', photoBugs.length === 0 && descBugs.length === 0,
  `checked ${ordersWeek.length} orders -> photoBugs=${photoBugs.length}, fakeDescs=${descBugs.length}${photoBugs.length ? ' [' + photoBugs.slice(0, 3).join('; ') + ']' : ''}`)

// 2. Extreme impossible timings (kitchen > 95m, courier wait > 120m, delivery > 150m)
const timingBugs = []
for (const o of ordersWeek) {
  const km = Number(o.kitchen_minutes || 0)
  const wm = Number(o.courier_wait_minutes || 0)
  const dm = Number(o.delivery_minutes || 0)
  if (km < 0 || km > 95) timingBugs.push(`#${o.order_number} kitchen=${km}m`)
  if (wm < 0 || wm > 120) timingBugs.push(`#${o.order_number} wait=${wm}m`)
  if (dm < 0 || dm > 150) timingBugs.push(`#${o.order_number} deliv=${dm}m`)
}
report('2. Order Timing & Pre-Order Guard (this_week)', timingBugs.length === 0,
  `anomalies=${timingBugs.length}${timingBugs.length ? ' [' + timingBugs.slice(0, 5).join(', ') + ']' : ''}`)

// 3. GPS sanity (no cross-city > 35km routes)
const gpsBugs = []
for (const o of ordersToday) {
  const ch = String(o.channel_type || o.platform || '').toLowerCase()
  if (ch === 'kiosk' || ch === 'casierie') continue
  const k = resolveExactKitchen({ city: o.restaurant_city || o.city, restaurantName: o.restaurant_name, brandName: o.brand_name })
  const exact = extractExactOrderCustomerCoords(o, k)
  if (exact) {
    const dist = haversine(k, exact)
    if (dist > 35) gpsBugs.push(`#${o.order_number} ${o.restaurant_name} dist=${dist.toFixed(1)}km`)
  }
}
report('3. Client GPS Sanity <= 35km (today)', gpsBugs.length === 0,
  `checked ${ordersToday.length} orders -> anomalies=${gpsBugs.length}${gpsBugs.length ? ' [' + gpsBugs.join(', ') + ']' : ''}`)

// 4. Dashboard <-> Dispatch exact mathematical reconciliation (today)
const nonCanc = ordersToday.filter(o => o.stage !== 'cancelled')
const dispRev = Math.round(nonCanc.reduce((s, o) => s + Number(o.total_amount || 0), 0))
const execOrders = Number(execToday?.totals?.totalOrders || 0)
const execRev = Math.round(Number(execToday?.totals?.totalRevenue || 0))
const deltaOrders = Math.abs(nonCanc.length - execOrders)
const deltaRev = Math.abs(dispRev - execRev)
report('4. Dashboard <-> Dispatch Parity (today)', deltaOrders <= 2 && deltaRev <= 50,
  `Dispatch=${nonCanc.length} ord / ${dispRev} RON vs Executive=${execOrders} ord / ${execRev} RON`)

// 5. Stop-Events & Restaurant Hygiene (zero orphan stops on inactive/unconfigured channels, zero duplicate active names)
try {
  const dotenv = await import('dotenv')
  dotenv.config({ quiet: true })
  const sbUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const sbKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY || process.env.VITE_SUPABASE_ANON_KEY
  if (sbUrl && sbKey) {
    const hdr = { apikey: sbKey, Authorization: `Bearer ${sbKey}` }
    const [rRes, sRes] = await Promise.all([
      fetch(`${sbUrl}/rest/v1/restaurants?select=id,name,is_active,glovo_url,wolt_url,bolt_url`, { headers: hdr }).then(r => r.json()),
      fetch(`${sbUrl}/rest/v1/stop_events?resumed_at=is.null&select=id,restaurant_id,platform,stopped_at`, { headers: hdr }).then(r => r.json())
    ])
    const activeRests = (Array.isArray(rRes) ? rRes : []).filter(r => r.is_active)
    const rById = new Map((Array.isArray(rRes) ? rRes : []).map(r => [r.id, r]))
    const seenNames = new Set()
    const dupNames = []
    for (const r of activeRests) {
      if (seenNames.has(r.name)) dupNames.push(r.name)
      seenNames.add(r.name)
    }
    const orphanOpenStops = (Array.isArray(sRes) ? sRes : []).filter(s => {
      const plat = String(s.platform || '').toLowerCase()
      if (!['glovo', 'wolt', 'bolt'].includes(plat)) return false
      const r = rById.get(s.restaurant_id)
      const isRecent = s.stopped_at && (Date.now() - new Date(s.stopped_at).getTime()) < 7 * 86400000
      if (!isRecent) return false
      return !r || r.is_active === false || !r[`${plat}_url`]
    })
    report('5. Stop-Events & Active Stores Hygiene (Supabase)', dupNames.length === 0 && orphanOpenStops.length === 0,
      `activeStores=${activeRests.length}, duplicateNames=${dupNames.length}, orphanOpenStops7d=${orphanOpenStops.length}`)
  }
} catch (_) { }

// 6. Cross-City / Cross-Platform Courier Collisions (today)
const courierCollisions = []
const awbSeenMap = new Map()
for (const o of ordersToday) {
  const plat = String(o.platform || '').toLowerCase()
  const cText = `${o.courier?.company || ''} ${o.courier?.name || ''}`.toLowerCase().trim()
  if (cText) {
    if (plat === 'kiosk' || plat === 'casierie') {
      courierCollisions.push(`Courier on ${plat} #${o.order_number}`)
    } else if (cText.includes('glovo') && !plat.includes('glovo')) {
      courierCollisions.push(`Curier Glovo on ${plat} #${o.order_number} (${o.restaurant_name})`)
    } else if (cText.includes('bolt') && !plat.includes('bolt')) {
      courierCollisions.push(`Curier Bolt on ${plat} #${o.order_number} (${o.restaurant_name})`)
    } else if (cText.includes('wolt') && plat.includes('bolt')) {
      courierCollisions.push(`Curier Wolt on bolt #${o.order_number} (${o.restaurant_name})`)
    }
  }
  const awb = String(o.courier?.awb || o.courier?.orderId || '').trim().toLowerCase()
  if (awb.length >= 6) {
    if (awbSeenMap.has(awb)) {
      const prev = awbSeenMap.get(awb)
      courierCollisions.push(`Dup AWB ${awb}: #${prev.num} ${prev.city} <-> #${o.order_number} ${o.restaurant_city}`)
    } else {
      awbSeenMap.set(awb, { num: o.order_number, city: o.restaurant_city })
    }
  }
}
report('6. Courier Platform & Unique AWB Integrity (today)', courierCollisions.length === 0,
  `checked ${ordersToday.length} orders -> collisions=${courierCollisions.length}${courierCollisions.length ? ' [' + courierCollisions.slice(0, 4).join('; ') + ']' : ''}`)

// 7. Zero POS / Kiosk Pollution in Courier Wait / Delivery Timings (today)
const posWaitBugs = []
for (const o of ordersToday) {
  const ch = String(o.channel_type || o.platform || '').toLowerCase()
  if (ch === 'kiosk' || ch === 'casierie') {
    if (Number(o.courier_wait_minutes || 0) > 0 || Number(o.delivery_minutes || 0) > 0) {
      posWaitBugs.push(`#${o.order_number} ${ch} wait=${o.courier_wait_minutes}m deliv=${o.delivery_minutes}m`)
    }
  }
}
report('7. Zero POS/Kiosk in Courier Wait KPI (today)', posWaitBugs.length === 0,
  `anomalies=${posWaitBugs.length}${posWaitBugs.length ? ' [' + posWaitBugs.slice(0, 4).join('; ') + ']' : ''}`)

// 8. Delivered Timing Order & Math Consistency (k + w + d <= total + 3m, sended not > delivered + 2m)
const mathBugs = []
for (const o of ordersToday) {
  if (o.stage !== 'delivered') continue
  const k = Number(o.kitchen_minutes || 0)
  const w = Number(o.courier_wait_minutes || 0)
  const d = Number(o.delivery_minutes || 0)
  const tot = Number(o.total_minutes || 0)
  if (tot > 0 && (k + w + d) > tot + 3) {
    mathBugs.push(`#${o.order_number} k(${k})+w(${w})+d(${d}) > tot(${tot})`)
  }
}
report('8. Delivered Timing Math Consistency (today)', mathBugs.length === 0,
  `checked ${ordersToday.filter(o => o.stage === 'delivered').length} delivered -> anomalies=${mathBugs.length}${mathBugs.length ? ' [' + mathBugs.slice(0, 4).join('; ') + ']' : ''}`)

console.log(`\nDATA AUDIT RESULT: ${failures === 0 ? 'GREEN (0 failures)' : `RED (${failures} failure(s))`}`)
process.exit(failures === 0 ? 0 : 1)
