import { createClient } from '@supabase/supabase-js'
import restaurantsCacheStatic from '../../data/restaurants-cache.json'
import platformStoreMapStatic from '../../data/platform-store-map.json'
import {
  auditSingleRestaurantMenu,
  loadProductHistoryRegistry,
  saveProductHistoryRegistry,
  normalizeDishName
} from '../../lib/menu-audit.js'
import crypto from 'crypto'

const getEnv = (key) => (typeof Netlify !== 'undefined' && Netlify.env?.get?.(key)) || process.env[key] || ''

export default async function handler() {
  const roHour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Bucharest',
      hour: '2-digit',
      hour12: false
    }).format(new Date())
  )
  if (roHour < 11 || roHour >= 21) {
    return new Response(JSON.stringify({ skipped: true, roHour }), { status: 200 })
  }

  const supabaseUrl = getEnv('SUPABASE_URL') || getEnv('VITE_SUPABASE_URL')
  const supabaseKey = getEnv('SUPABASE_SERVICE_KEY') || getEnv('SUPABASE_SERVICE_ROLE_KEY') || getEnv('VITE_SUPABASE_ANON_KEY')
  const supabase = (supabaseUrl && supabaseKey) ? createClient(supabaseUrl, supabaseKey) : null
  if (!supabase) {
    return new Response(JSON.stringify({ error: 'Supabase not configured' }), { status: 500 })
  }

  let restaurants = Array.isArray(restaurantsCacheStatic)
    ? restaurantsCacheStatic.filter(r => r && r.is_active !== false)
    : []
  try {
    const { data } = await supabase.from('restaurants').select('*').eq('is_active', true)
    if (Array.isArray(data) && data.length > 0) restaurants = data
  } catch (_) { }

  const startMs = Date.now()
  const deadlineMs = startMs + 21000
  const reg = await loadProductHistoryRegistry(supabase)

  // Prioritize restaurants with the oldest/missing menu snapshot first so every branch rotates smoothly!
  const sorted = [...restaurants].sort((a, b) => {
    const ta = reg.snapshots?.[a.id]?.checked_at ? new Date(reg.snapshots[a.id].checked_at).getTime() : 0
    const tb = reg.snapshots?.[b.id]?.checked_at ? new Date(reg.snapshots[b.id].checked_at).getTime() : 0
    return ta - tb
  })

  let scanned = 0
  const reconcile = (rest, platform, missingItems, desyncItems, checkedAt) => {
    const nowMs = new Date(checkedAt).getTime()
    const activeKeys = new Set()
    const ensureOpen = (name, category, eventType) => {
      const key = `${rest.id}|${platform}|${eventType}|${normalizeDishName(name)}`
      activeKeys.add(key)
      if (!reg.events.find(e => !e.ended_at && e._key === key)) {
        reg.events.unshift({
          id: `ph_${crypto.randomBytes(4).toString('hex')}`,
          _key: key,
          restaurant_id: rest.id,
          restaurant_name: rest.name,
          city: rest.city || '',
          platform,
          product_name: name,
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
    for (const ev of reg.events) {
      if (!ev.ended_at && ev.restaurant_id === rest.id && ev.platform === platform && !activeKeys.has(ev._key)) {
        ev.ended_at = checkedAt
        ev.duration_minutes = Math.max(1, Math.round((nowMs - new Date(ev.started_at).getTime()) / 60000))
      }
    }
  }

  // Scan in gentle batches of 4 (~12-18s total, zero rate-limits)
  for (let i = 0; i < sorted.length; i += 4) {
    if (Date.now() > deadlineMs) break
    const batch = sorted.slice(i, i + 4)
    const results = await Promise.all(batch.map(r =>
      auditSingleRestaurantMenu({ restaurant: r, storeMap: platformStoreMapStatic, supabase: null, persist: false }).catch(() => null)
    ))
    for (let j = 0; j < batch.length; j++) {
      const rest = batch[j]
      const snap = results[j]
      if (!snap || snap.iiko?.total_dishes <= 0) continue
      scanned++
      const ts = snap.checked_at
      if (snap.platforms?.glovo?.ok) {
        reconcile(rest, 'glovo', snap.platforms.glovo.missing_on_platform, snap.platforms.glovo.iiko_stop_desync, ts)
      }
      if (snap.platforms?.wolt?.ok) {
        reconcile(rest, 'wolt', snap.platforms.wolt.missing_on_platform, snap.platforms.wolt.iiko_stop_desync, ts)
      }
      reg.snapshots[rest.id] = {
        checked_at: ts,
        iiko_total: snap.iiko.total_dishes,
        iiko_stop_count: snap.iiko.stop_list_count,
        glovo_missing: snap.platforms?.glovo?.ok ? snap.platforms.glovo.missing_on_platform.length : null,
        glovo_desync: snap.platforms?.glovo?.ok ? snap.platforms.glovo.iiko_stop_desync.length : null,
        wolt_missing: snap.platforms?.wolt?.ok ? snap.platforms.wolt.missing_on_platform.length : null,
        wolt_desync: snap.platforms?.wolt?.ok ? snap.platforms.wolt.iiko_stop_desync.length : null,
        snapshot: snap
      }
    }
  }

  if (scanned > 0) {
    await saveProductHistoryRegistry(supabase, reg, sorted[0]?.id)
  }

  return new Response(JSON.stringify({
    ok: true,
    scanned,
    total_restaurants: sorted.length,
    open_product_events: reg.events.filter(e => !e.ended_at).length,
    duration_ms: Date.now() - startMs
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

// 5 daytime menu audits/day (11:15, 13:15, 15:15, 17:15, 19:15 RO -> 09:15, 11:15, 13:15, 15:15, 17:15 UTC) — ~150 runs/mo (0 EUR!)
export const config = {
  schedule: '15 9,11,13,15,17 * * *'
}
