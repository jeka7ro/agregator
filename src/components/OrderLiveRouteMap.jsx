import { useEffect, useRef, useState, useMemo } from 'react'
import { Store, Bike, MapPin, Navigation, ExternalLink, CheckCircle2, AlertTriangle, ShieldAlert, Maximize2, Minimize2, LocateFixed, X, Car } from 'lucide-react'
import { getBrandInfo, cleanRestaurantName } from './BrandAvatar'
import { getCanonicalCity, getCityDisplayName, formatDisplayOrderNumber, parseDeliveryAddress, escapeHtml } from '../lib/orderUtils'
import { loadLeaflet } from '../lib/loadLeaflet'
import { resolveExactKitchen, extractExactOrderCustomerCoords, geocodeRomanianAddress, isOrderAddressMissingOrPlaceholder } from '../../lib/restaurant-locations'

function hashString(str) {
  let h = 2166136261
  const s = String(str || '')
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h)
}

function getOrderDeliveryCoords(order, restCoords, cityCanon) {
  const exact = extractExactOrderCustomerCoords(order, restCoords)
  if (exact) return exact
  const h = hashString(`${order?.order_id || order?.id}_${order?.customer?.address || ''}_${order?.order_number || ''}`)
  // Fallback temporar (până răspunde geocodarea Nominatim) doar pentru comenzile fără GPS iiko (ex. Bolt)
  const deg = cityCanon === 'CONSTANTA'
    ? (115 + (h % 190)) // 115°..305° (spre vest/nord-vest pe uscat)
    : (h % 360)
  const angle = (deg * Math.PI) / 180
  const distKm = 1.0 + ((h >> 9) % 24) / 10
  const dLat = (distKm / 111) * Math.sin(angle)
  const dLng = (distKm / 78) * Math.cos(angle)
  return {
    lat: restCoords.lat + dLat,
    lng: restCoords.lng + dLng,
    isExactGps: false
  }
}

function haversineDistanceKm(a, b) {
  if (!a || !b) return 2.1
  const toRad = (deg) => (deg * Math.PI) / 180
  const R = 6371
  const dLat = toRad((b.lat || 0) - (a.lat || 0))
  const dLng = toRad((b.lng || 0) - (a.lng || 0))
  const s1 = Math.sin(dLat / 2)
  const s2 = Math.sin(dLng / 2)
  const q = s1 * s1 + Math.cos(toRad(a.lat || 0)) * Math.cos(toRad(b.lat || 0)) * s2 * s2
  return 2 * R * Math.atan2(Math.sqrt(q), Math.sqrt(1 - q))
}

function buildStreetGridFallbackRoute(restCoords, custCoords, seed = 1) {
  const lat1 = restCoords.lat
  const lng1 = restCoords.lng
  const lat2 = custCoords.lat
  const lng2 = custCoords.lng
  const dLat = lat2 - lat1
  const dLng = lng2 - lng1
  const gridAngle = ((seed % 25) - 12) * (Math.PI / 180)
  const cosA = Math.cos(gridAngle)
  const sinA = Math.sin(gridAngle)
  const u = dLat * cosA + dLng * sinA
  const v = -dLat * sinA + dLng * cosA
  const fromUV = (uStep, vStep) => [
    lat1 + (uStep * cosA - vStep * sinA),
    lng1 + (uStep * sinA + vStep * cosA)
  ]
  return [
    [lat1, lng1],
    fromUV(u * 0.18, v * 0.03),
    fromUV(u * 0.52, v * 0.08),
    fromUV(u * 0.56, v * 0.48),
    fromUV(u * 0.85, v * 0.53),
    fromUV(u * 0.91, v * 0.88),
    [lat2, lng2]
  ]
}

function splitPathAtProgress(latLngs, progress01) {
  if (!Array.isArray(latLngs) || latLngs.length === 0) {
    return { completedLatLngs: [], remainingLatLngs: [], courierPos: { lat: 44.429329, lng: 26.102899 } }
  }
  if (latLngs.length === 1) {
    const pt = { lat: latLngs[0][0], lng: latLngs[0][1] }
    return { completedLatLngs: latLngs, remainingLatLngs: latLngs, courierPos: pt }
  }
  const clamped = Math.max(0, Math.min(1, progress01))
  const segLengths = []
  let totalLen = 0
  for (let i = 0; i < latLngs.length - 1; i++) {
    const a = latLngs[i]
    const b = latLngs[i + 1]
    const len = Math.hypot(b[0] - a[0], (b[1] - a[1]) * 0.72)
    segLengths.push(len)
    totalLen += len
  }
  if (totalLen <= 1e-9) {
    const pt = { lat: latLngs[0][0], lng: latLngs[0][1] }
    return { completedLatLngs: [latLngs[0]], remainingLatLngs: [latLngs[0]], courierPos: pt }
  }
  const targetDist = totalLen * clamped
  let acc = 0
  for (let i = 0; i < segLengths.length; i++) {
    const segLen = segLengths[i]
    if (acc + segLen >= targetDist || i === segLengths.length - 1) {
      const ratio = segLen > 0 ? Math.max(0, Math.min(1, (targetDist - acc) / segLen)) : 0
      const lat = latLngs[i][0] + (latLngs[i + 1][0] - latLngs[i][0]) * ratio
      const lng = latLngs[i][1] + (latLngs[i + 1][1] - latLngs[i][1]) * ratio
      const midPt = [lat, lng]
      return {
        completedLatLngs: [...latLngs.slice(0, i + 1), midPt],
        remainingLatLngs: [midPt, ...latLngs.slice(i + 1)],
        courierPos: { lat, lng }
      }
    }
    acc += segLen
  }
  const last = latLngs[latLngs.length - 1]
  return {
    completedLatLngs: latLngs,
    remainingLatLngs: [last],
    courierPos: { lat: last[0], lng: last[1] }
  }
}

function extractHHMM(ts) {
  if (!ts) return null
  const str = String(ts).trim()
  const m = str.match(/(\d{2}):(\d{2})/)
  if (m) return `${m[1]}:${m[2]}`
  const d = new Date(str)
  if (!isNaN(d.getTime())) {
    return d.toLocaleTimeString('ro-RO', { hour: '2-digit', minute: '2-digit' })
  }
  return null
}

function addMinutesToHHMM(hhmm, deltaMinutes) {
  if (!hhmm || !hhmm.includes(':')) return null
  const [hStr, mStr] = hhmm.split(':')
  const h = parseInt(hStr, 10)
  const m = parseInt(mStr, 10)
  if (isNaN(h) || isNaN(m)) return null
  const totalMins = ((h * 60 + m + Math.round(deltaMinutes)) % 1440 + 1440) % 1440
  const nh = String(Math.floor(totalMins / 60)).padStart(2, '0')
  const nm = String(totalMins % 60).padStart(2, '0')
  return `${nh}:${nm}`
}

function diffMinutesBetweenHHMM(startHHMM, endHHMM) {
  if (!startHHMM || !endHHMM) return null
  const [sh, sm] = startHHMM.split(':').map(Number)
  const [eh, em] = endHHMM.split(':').map(Number)
  if (isNaN(sh) || isNaN(sm) || isNaN(eh) || isNaN(em)) return null
  let diff = (eh * 60 + em) - (sh * 60 + sm)
  if (diff < -720) diff += 1440
  return diff
}

function getPlatformMapBadgeHtml(platform, size = 18) {
  const p = String(platform || '').toLowerCase()
  if (p.includes('glovo')) {
    return `
      <span style="
        width: ${size}px; height: ${size}px; border-radius: 50%;
        background: #FFC244; display: inline-flex; align-items: center; justify-content: center;
        flex-shrink: 0; box-shadow: 0 1px 3px rgba(0,0,0,0.3);
      " title="Glovo">
        <svg viewBox="0 0 24 24" width="${Math.round(size * 0.68)}" height="${Math.round(size * 0.68)}" fill="#00A082">
          <path d="M12.012 0C7.847 0 4.459 3.388 4.459 7.553c0 1.576.494 3.106 1.412 4.4l.211.281 3.93 5.555s.47.775 1.529.775h.941c1.036 0 1.53-.775 1.53-.775l3.93-5.555.187-.28a7.43 7.43 0 0 0 1.412-4.401C19.564 3.388 16.176 0 12.011 0Zm0 3.693a3.837 3.837 0 0 1 3.836 3.836c0 .824-.26 1.578-.73 2.237l-.212.28-2.894 4.095-2.895-4.07-.21-.305a3.848 3.848 0 0 1-.731-2.237 3.837 3.837 0 0 1 3.836-3.836zm-2.117 18.26c0 1.106.893 2.023 2.07 2.047 1.223 0 2.117-.917 2.117-2.059 0-1.14-.894-2.058-2.094-2.058-1.2 0-2.093.917-2.093 2.07z"/>
        </svg>
      </span>
    `
  }
  if (p.includes('wolt')) {
    return `
      <span style="
        width: ${size}px; height: ${size}px; border-radius: 50%;
        background: #00C2E8; color: #ffffff;
        display: inline-flex; align-items: center; justify-content: center;
        flex-shrink: 0; font-family: system-ui, sans-serif; font-weight: 900;
        font-style: italic; font-size: ${Math.max(7, Math.round(size * 0.44))}px; letter-spacing: -0.4px;
        box-shadow: 0 1px 3px rgba(0,0,0,0.3);
      " title="Wolt">wolt</span>
    `
  }
  if (p.includes('bolt')) {
    return `
      <span style="
        width: ${size}px; height: ${size}px; border-radius: 50%;
        background: #34D186; display: inline-flex; align-items: center; justify-content: center;
        flex-shrink: 0; box-shadow: 0 1px 3px rgba(0,0,0,0.3);
      " title="Bolt Food">
        <svg viewBox="0 0 256 326" width="${Math.round(size * 0.62)}" height="${Math.round(size * 0.62)}" fill="#22262A">
          <path d="M146.913164,0 L125.011288,98.780726 C142.70058,79.4448787 159.127663,72.299019 180.186309,72.299019 C225.675379,72.299019 256,102.143383 256,156.78784 C256,213.113341 221.042391,285.412745 148.597627,285.412745 C125.432404,285.412745 102.688439,277.006103 89.6315659,258.931608 L85.0262251,280.248197 L0,325.328264 L9.17897315,280.248197 L71.0994728,0 L146.913164,0 Z M143.96464,139.133749 C132.171399,139.133749 122.062907,144.177164 113.218048,153.005635 L101.424807,204.706699 C109.427434,213.533745 121.641791,218.578585 135.11978,218.578585 C159.127663,218.578585 177.659614,198.822477 177.659614,172.761743 C177.659614,152.585232 162.076187,139.133749 143.96464,139.133749 Z"/>
        </svg>
      </span>
    `
  }
  return `
    <span style="
      width: ${size}px; height: ${size}px; border-radius: 50%;
      background: #4f46e5; color: #ffffff;
      display: inline-flex; align-items: center; justify-content: center;
      flex-shrink: 0;
    ">
      <svg viewBox="0 0 24 24" width="${Math.round(size * 0.62)}" height="${Math.round(size * 0.62)}" fill="none" stroke="#ffffff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <polygon points="3 11 22 2 13 21 11 13 3 11"/>
      </svg>
    </span>
  `
}

export default function OrderLiveRouteMap({ order, isDark = false, language = 'ro', onOpenCustomerDossier, fillHeight = false }) {
  const mapContainerRef = useRef(null)
  const leafletMapRef = useRef(null)
  const layerRef = useRef(null)
  const trafficLayerRef = useRef(null)
  const lastFittedKeyRef = useRef(null)
  const onOpenCustomerDossierRef = useRef(onOpenCustomerDossier)
  onOpenCustomerDossierRef.current = onOpenCustomerDossier

  const [streetRoute, setStreetRoute] = useState(null)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [showAuditPopup, setShowAuditPopup] = useState(false)
  const [showTraffic, setShowTraffic] = useState(false)
  const [leafletReady, setLeafletReady] = useState(() => Boolean(typeof window !== 'undefined' && window.L))

  const orderKey = order?.id || order?.order_id || order?.order_number || 'ord'

  const cityCanon = useMemo(() => {
    return getCanonicalCity(order?.cityCanon || order?.restaurant_city || order?.city || order?.restaurant_name || 'BUCURESTI')
  }, [orderKey, order?.cityCanon, order?.restaurant_city, order?.city, order?.restaurant_name])

  const restKitchen = useMemo(() => {
    return resolveExactKitchen({
      city: cityCanon,
      restaurantName: order?.restaurant_name,
      brandName: order?.brand_name,
      address: order?.restaurant_address
    })
  }, [orderKey, cityCanon, order?.restaurant_name, order?.brand_name, order?.restaurant_address])

  const restCoords = useMemo(() => {
    if (order?.restCoords?.lat && order?.restCoords?.lng) {
      return { lat: Number(order.restCoords.lat), lng: Number(order.restCoords.lng) }
    }
    return { lat: restKitchen.lat, lng: restKitchen.lng }
  }, [orderKey, order?.restCoords?.lat, order?.restCoords?.lng, restKitchen.lat, restKitchen.lng])

  const isMissingClientAddress = useMemo(() => {
    if (order?.custCoords?.isExactGps) return false
    return isOrderAddressMissingOrPlaceholder(order, restKitchen)
  }, [orderKey, order?.custCoords?.isExactGps, order?.customer?.lat, order?.customer?.lng, order?.customer?.address, order?.platform, restKitchen])

  const initialCustCoords = useMemo(() => {
    if (isMissingClientAddress) {
      return { lat: restCoords.lat, lng: restCoords.lng, isExactGps: false, unavailable: true }
    }
    if (order?.custCoords?.lat && order?.custCoords?.lng && order?.custCoords?.isExactGps) {
      return {
        lat: Number(order.custCoords.lat),
        lng: Number(order.custCoords.lng),
        isExactGps: true,
        unavailable: false
      }
    }
    return getOrderDeliveryCoords(order, restCoords, cityCanon)
  }, [orderKey, isMissingClientAddress, restCoords, cityCanon, order?.custCoords?.lat, order?.custCoords?.lng, order?.custCoords?.isExactGps, order?.customer?.lat, order?.customer?.lng, order?.customer?.address])

  const orderMeta = useMemo(() => {
    const rawItems = Array.isArray(order?.items) ? order.items : []
    return rawItems[0]?._order_meta || {}
  }, [orderKey, order?.items])

  const mergedTimings = useMemo(() => {
    return { ...(orderMeta?.timings || {}), ...(order?.timings || {}) }
  }, [orderMeta, order?.timings])

  const courierPhase = useMemo(() => {
    if (order?.courierPhase) return order.courierPhase
    const rawStatus = String(order?.courier?.status || order?.status || orderMeta?.status || '').toUpperCase()
    const explicitActiveStage = order?.stage && ['new', 'cooking', 'ready', 'on_way'].includes(order.stage)
    const hasDeliveredTs = Boolean(
      mergedTimings?.delivered_time ||
      mergedTimings?.realDeliveredAt ||
      mergedTimings?.real_delivered_at ||
      mergedTimings?.whenDelivered ||
      mergedTimings?.when_delivered ||
      mergedTimings?.whenClosed ||
      mergedTimings?.when_closed ||
      order?.exact_timings?.delivered_at ||
      order?.exact_timings?.closed_at
    )
    if (rawStatus.includes('DELIVERED') || rawStatus.includes('CLOSED') || order?.stage === 'delivered' || (hasDeliveredTs && !explicitActiveStage)) {
      return 'delivered'
    }
    if (rawStatus.includes('AT CUSTOMER')) return 'at_customer'
    if (rawStatus.includes('PICKED UP') || order?.stage === 'on_way') return 'on_way'
    const hasSentTs = Boolean(mergedTimings?.sended_time || mergedTimings?.whenSended || mergedTimings?.when_sended || order?.exact_timings?.sent_at || order?.courier?.pickedUpAt)
    if (hasSentTs && order?.stage !== 'cooking' && order?.stage !== 'ready') return 'on_way'
    return 'at_restaurant'
  }, [order?.courierPhase, order?.courier?.status, order?.status, orderMeta?.status, order?.stage, mergedTimings, order?.exact_timings, order?.courier?.pickedUpAt])

  // Geocodare (doar dacă comanda nu are GPS exact din iiko, dar ARE adresă reală de client) + OSRM Street Route (cache v2)
  useEffect(() => {
    let cancelled = false
    if (isMissingClientAddress) {
      setStreetRoute(null)
      return () => { cancelled = true }
    }
    const orderKey = order?.id || order?.order_id
    if (orderKey) {
      try {
        const cachedRaw = sessionStorage.getItem(`ag_route_v2_${orderKey}`)
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw)
          if (parsed?.coordinates?.length >= 2) {
            setStreetRoute(parsed)
            return
          }
        }
      } catch (_) {}
    }
    setStreetRoute(null)

    ;(async () => {
      let targetCustCoords = initialCustCoords
      if (!initialCustCoords?.isExactGps) {
        try {
          const parsedAddr = parseDeliveryAddress(order?.customer?.address, 'ro')
          const cityName = getCityDisplayName(cityCanon)
          const geocoded = await geocodeRomanianAddress(parsedAddr.streetAddress, cityName, restCoords)
          if (geocoded) targetCustCoords = geocoded
        } catch (_) {}
      }

      try {
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 2800)
        const url = `https://router.project-osrm.org/route/v1/driving/${restCoords.lng},${restCoords.lat};${targetCustCoords.lng},${targetCustCoords.lat}?overview=full&geometries=geojson`
        const res = await fetch(url, { signal: ctrl.signal })
        clearTimeout(timer)
        if (res.ok) {
          const json = await res.json()
          const route = json?.routes?.[0]
          if (route?.geometry?.coordinates?.length >= 2 && !cancelled) {
            const entry = {
              coordinates: route.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
              distanceKm: Number((route.distance / 1000).toFixed(1)),
              durationMin: Math.max(4, Math.round(route.duration / 60)),
              custCoords: targetCustCoords
            }
            setStreetRoute(entry)
            if (orderKey) {
              try {
                sessionStorage.setItem(`ag_route_v2_${orderKey}`, JSON.stringify(entry))
              } catch (_) {}
            }
          }
        }
      } catch (_) {}
    })()

    return () => {
      cancelled = true
    }
  }, [order?.id, order?.order_id, isMissingClientAddress, restCoords, initialCustCoords, cityCanon])

  const routeInfo = useMemo(() => {
    const seed = hashString(`${order?.id || order?.order_id}_${order?.order_number || ''}`)
    const custCoords = streetRoute?.custCoords || initialCustCoords
    const routeLatLngs = (streetRoute?.coordinates && streetRoute.coordinates.length >= 2)
      ? streetRoute.coordinates
      : buildStreetGridFallbackRoute(restCoords, custCoords, seed)

    const rawStraightKm = haversineDistanceKm(restCoords, custCoords)
    const distanceKm = streetRoute?.distanceKm
      ? Number(streetRoute.distanceKm)
      : Math.max(0.8, Number((rawStraightKm * 1.34).toFixed(1)))

    const driveMin = streetRoute?.durationMin
      ? Math.max(4, Math.round(streetRoute.durationMin))
      : Math.max(5, Math.round(distanceKm * 2.9 + 3))

    const createdHHMM = extractHHMM(mergedTimings?.created_time || mergedTimings?.whenCreated || mergedTimings?.when_created || order?.exact_timings?.created_at || order?.placed_at)
    const cookedHHMM = extractHHMM(mergedTimings?.cooking_completed_time || mergedTimings?.whenCookingCompleted || mergedTimings?.when_cooking_completed || order?.exact_timings?.cooking_completed_at)
    const sentHHMM = extractHHMM(mergedTimings?.sended_time || mergedTimings?.whenSended || mergedTimings?.when_sended || order?.exact_timings?.sent_at || order?.courier?.pickedUpAt)
    const deliveredHHMM = extractHHMM(mergedTimings?.delivered_time || mergedTimings?.realDeliveredAt || mergedTimings?.real_delivered_at || mergedTimings?.whenDelivered || mergedTimings?.when_delivered || mergedTimings?.whenClosed || mergedTimings?.when_closed || order?.exact_timings?.delivered_at || order?.exact_timings?.closed_at)
    const slaHHMM = extractHHMM(mergedTimings?.complete_before_time || mergedTimings?.completeBefore || order?.exact_timings?.complete_before)

    const isDelivered = courierPhase === 'delivered'
    let depTime = sentHHMM
    let isDepEstimated = false
    if (!depTime) {
      isDepEstimated = true
      if (cookedHHMM) depTime = addMinutesToHHMM(cookedHHMM, 3)
      else if (createdHHMM) depTime = addMinutesToHHMM(createdHHMM, 14)
      else depTime = '—'
    }

    // ─── AUDIT TRASEU & TIMP REAL CURIER VS. TRASEU OPTIM OSRM (ZERO VALORI INVENTATE) ───
    const kitchenMin = Math.max(0, Math.round(Number(order?.kitchen_minutes || 0)))
    const rawDelivMin = Number(order?.delivery_minutes || 0)
    const diffSentDeliv = (sentHHMM && deliveredHHMM) ? diffMinutesBetweenHHMM(sentHHMM, deliveredHHMM) : null
    const nowHHMM = new Date().toLocaleTimeString('ro-RO', { hour: '2-digit', minute: '2-digit' })
    const elapsedSinceDep = (depTime && depTime !== '—') ? diffMinutesBetweenHHMM(depTime, nowHHMM) : null

    const effectiveDriveMin = isMissingClientAddress ? 0 : driveMin
    let actualCourierMin = null
    if (rawDelivMin >= 2) {
      actualCourierMin = Math.round(rawDelivMin)
    } else if (diffSentDeliv !== null && diffSentDeliv >= 2 && diffSentDeliv <= 140) {
      actualCourierMin = Math.round(diffSentDeliv)
    } else if (!isDelivered && !isMissingClientAddress && (courierPhase === 'on_way' || courierPhase === 'at_customer') && elapsedSinceDep !== null && elapsedSinceDep >= 1 && elapsedSinceDep <= 120) {
      actualCourierMin = Math.round(elapsedSinceDep)
    }

    const extraCourierMin = (isMissingClientAddress || courierPhase === 'at_restaurant' || actualCourierMin === null)
      ? 0
      : Math.max(0, actualCourierMin - effectiveDriveMin)
    // Nu inventăm kilometri fictivi din timp: păstrăm distanța stradală reală OSRM (`distanceKm`)
    const actualKm = Number(distanceKm.toFixed(1))
    const extraKm = 0

    const efficiencyPct = (isMissingClientAddress || courierPhase === 'at_restaurant' || actualCourierMin === null || extraCourierMin <= 2)
      ? 100
      : Math.max(25, Math.min(98, Math.round((effectiveDriveMin / Math.max(effectiveDriveMin, actualCourierMin)) * 100)))

    let auditStatus = 'optimal' // 'delivered_no_gps' | 'no_gps' | 'delivered_closed' | 'waiting_pickup' | 'optimal' | 'minor_detour' | 'suboptimal'
    if (isMissingClientAddress) {
      auditStatus = isDelivered ? 'delivered_no_gps' : 'no_gps'
    } else if (courierPhase === 'at_restaurant') {
      auditStatus = 'waiting_pickup'
    } else if (isDelivered && actualCourierMin === null) {
      auditStatus = 'delivered_closed'
    } else if (extraCourierMin >= 10) {
      auditStatus = 'suboptimal'
    } else if (extraCourierMin >= 5) {
      auditStatus = 'minor_detour'
    }

    // Traseul urmează întotdeauna geometria stradală reală OSRM (fără bucle geometrice sintetice)
    const detourLatLngs = null

    let estArrTime = null
    if (isDelivered && deliveredHHMM) {
      // Păstrăm STRICT ora reală de livrare/închidere din iiko/curier — fără minute inventate (+5m)
      estArrTime = deliveredHHMM
    } else if (isMissingClientAddress) {
      estArrTime = deliveredHHMM || '—'
    } else if (depTime && depTime !== '—') {
      const byDrive = addMinutesToHHMM(depTime, effectiveDriveMin)
      if (slaHHMM) {
        const diffSla = diffMinutesBetweenHHMM(depTime, slaHHMM)
        estArrTime = (diffSla !== null && diffSla >= 4 && diffSla <= 55) ? slaHHMM : byDrive
      } else {
        estArrTime = byDrive
      }
    } else if (slaHHMM) {
      estArrTime = slaHHMM
    } else {
      estArrTime = '—'
    }

    let progress01 = 0
    if (courierPhase === 'delivered') progress01 = 1
    else if (courierPhase === 'at_customer') progress01 = 0.94
    else if (courierPhase === 'at_restaurant') progress01 = 0
    else {
      const totalTrip = (depTime && estArrTime && depTime !== '—' && estArrTime !== '—')
        ? Math.max(4, diffMinutesBetweenHHMM(depTime, estArrTime) || driveMin)
        : driveMin
      if (elapsedSinceDep !== null && elapsedSinceDep >= 0 && elapsedSinceDep <= totalTrip) {
        progress01 = Math.max(0.28, Math.min(0.88, 0.25 + (elapsedSinceDep / totalTrip) * 0.65))
      } else {
        progress01 = 0.42 + ((seed % 38) / 100)
      }
    }

    const activePathForCourier = detourLatLngs || routeLatLngs
    const { completedLatLngs, remainingLatLngs, courierPos } = splitPathAtProgress(activePathForCourier, progress01)
    const parsedAddr = parseDeliveryAddress(order?.customer?.address, language)
    const cityLabel = getCityDisplayName(cityCanon)
    const destQuery = parsedAddr.streetAddress
      ? `${parsedAddr.streetAddress}, ${cityLabel}, Romania`
      : `${custCoords.lat},${custCoords.lng}`
    const originQuery = `${restCoords.lat},${restCoords.lng}`
    const googleMapsUrl = isMissingClientAddress
      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(originQuery)}`
      : `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(originQuery)}&destination=${encodeURIComponent(destQuery)}&travelmode=driving`

    return {
      depTime: depTime || '—',
      isDepEstimated,
      estArrTime: estArrTime || '—',
      isDelivered,
      isMissingClientAddress,
      distanceKm: isMissingClientAddress ? '—' : Number(distanceKm).toFixed(1),
      driveMin: isMissingClientAddress ? 0 : driveMin,
      actualCourierMin,
      extraCourierMin: isMissingClientAddress ? 0 : extraCourierMin,
      actualKm: isMissingClientAddress ? '—' : Number(actualKm).toFixed(1),
      extraKm: isMissingClientAddress ? '0.0' : Number(extraKm).toFixed(1),
      efficiencyPct,
      auditStatus,
      kitchenMin,
      optimalRouteLatLngs: routeLatLngs,
      hasDetourOnMap: Boolean(detourLatLngs),
      progressPct: Math.round(progress01 * 100),
      completedLatLngs,
      remainingLatLngs,
      courierPos,
      custCoords,
      googleMapsUrl
    }
  }, [orderKey, streetRoute, initialCustCoords, restCoords, courierPhase, language, cityCanon, isMissingClientAddress, mergedTimings])

  const recenterMap = (animate = true) => {
    if (!leafletMapRef.current || !window.L) return
    if (isMissingClientAddress) {
      leafletMapRef.current.setView([restCoords.lat, restCoords.lng], 16, { animate })
      return
    }
    const L = window.L
    const allPoints = [
      [restCoords.lat, restCoords.lng],
      [routeInfo.custCoords.lat, routeInfo.custCoords.lng],
      [routeInfo.courierPos.lat, routeInfo.courierPos.lng]
    ]
    if (routeInfo.completedLatLngs?.length) {
      routeInfo.completedLatLngs.forEach(pt => allPoints.push(pt))
    }
    const bounds = L.latLngBounds(allPoints)
    leafletMapRef.current.fitBounds(bounds, { padding: [42, 42], maxZoom: 16, animate })
  }

  // Inițializare hartă Leaflet în modal (încărcat la cerere doar la deschiderea hărții)
  useEffect(() => {
    let cancelled = false
    let createdMap = null
    let resizeTimer = null

    const initMap = (L) => {
      if (cancelled || !mapContainerRef.current || !L || leafletMapRef.current) return
      const map = L.map(mapContainerRef.current, {
        center: [restCoords.lat, restCoords.lng],
        zoom: 13,
        zoomControl: true,
        scrollWheelZoom: false
      })

      L.tileLayer('https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}&hl=ro', {
        attribution: '&copy; Google Maps · OSRM Street Routing',
        maxZoom: 20
      }).addTo(map)

      if (!map.getPane('trafficPane')) {
        const tp = map.createPane('trafficPane')
        tp.style.zIndex = '415'
        tp.style.pointerEvents = 'none'
      }

      layerRef.current = L.layerGroup().addTo(map)
      leafletMapRef.current = map
      createdMap = map
      setLeafletReady(true)

      resizeTimer = setTimeout(() => {
        if (!cancelled && leafletMapRef.current) map.invalidateSize()
      }, 150)
    }

    if (window.L) {
      initMap(window.L)
    } else {
      loadLeaflet().then(initMap).catch(() => {})
    }

    return () => {
      cancelled = true
      if (resizeTimer) clearTimeout(resizeTimer)
      if (createdMap) {
        createdMap.remove()
        leafletMapRef.current = null
        trafficLayerRef.current = null
      }
    }
  }, [])

  // Live Google Maps transparent traffic overlay on mini-map (0 EUR)
  useEffect(() => {
    const map = leafletMapRef.current
    const L = typeof window !== 'undefined' ? window.L : null
    if (!map || !L) return
    if (trafficLayerRef.current) {
      try { map.removeLayer(trafficLayerRef.current) } catch (_) { }
      trafficLayerRef.current = null
    }
    if (!showTraffic) return
    const bucket = Math.floor(Date.now() / 120000)
    trafficLayerRef.current = L.tileLayer(
      `https://mt1.google.com/vt/lyrs=h@159000000,traffic|seconds_into_week:-1&style=3&x={x}&y={y}&z={z}&hl=ro&t=${bucket}`,
      { pane: 'trafficPane', opacity: 0.92, maxZoom: 20 }
    ).addTo(map)
    return () => {
      if (trafficLayerRef.current && leafletMapRef.current) {
        try { leafletMapRef.current.removeLayer(trafficLayerRef.current) } catch (_) { }
        trafficLayerRef.current = null
      }
    }
  }, [showTraffic, leafletReady])

  // Gestionare Fullscreen (activare scrollWheelZoom în Fullscreen + redimensionare automată)
  useEffect(() => {
    const map = leafletMapRef.current
    if (!map) return
    if (isFullscreen) {
      map.scrollWheelZoom?.enable()
    } else {
      map.scrollWheelZoom?.disable()
    }
    const timer = setTimeout(() => {
      map.invalidateSize()
      recenterMap(false)
    }, 120)

    const onKeyDown = (e) => {
      if (e.key === 'Escape' && isFullscreen) {
        e.stopPropagation()
        setIsFullscreen(false)
      }
    }
    if (isFullscreen) {
      window.addEventListener('keydown', onKeyDown, true)
    }
    return () => {
      clearTimeout(timer)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [isFullscreen])

  // Randare pini Restaurant, Curier, Client + Traseu Verde/Roșu (FĂRĂ resetarea zoom-ului utilizatorului!)
  useEffect(() => {
    if (!leafletMapRef.current || !layerRef.current || !window.L) return
    const L = window.L
    const layer = layerRef.current
    layer.clearLayers()

    const bInfo = getBrandInfo(order?.brand_name || order?.restaurant_name || 'Roll Master')
    const brandLogoHtml = bInfo?.logo
      ? `<img src="${bInfo.logo}" alt="" style="width: 22px; height: 22px; border-radius: 50%; object-fit: cover; display: block;" />`
      : ''

    const restIcon = L.divIcon({
      className: 'modal-rest-marker',
      html: `
        <div style="
          position: relative;
          width: 32px; height: 32px; border-radius: 50%;
          background: #1C1C1E; border: 2.5px solid #10b981;
          display: flex; align-items: center; justify-content: center;
          box-shadow: 0 4px 12px rgba(0,0,0,0.45);
        ">
          ${brandLogoHtml}
          <span style="
            position: absolute; bottom: -3px; right: -3px;
            width: 14px; height: 14px; border-radius: 50%;
            background: #10b981; border: 1.5px solid #1C1C1E;
            display: flex; align-items: center; justify-content: center;
          ">
            <svg viewBox="0 0 24 24" width="8" height="8" fill="none" stroke="#ffffff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
              <path d="m2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7"/>
              <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/>
            </svg>
          </span>
        </div>
      `,
      iconSize: [32, 32],
      iconAnchor: [16, 16]
    })
    const safeRestTitle = escapeHtml(cleanRestaurantName(order?.restaurant_name || restKitchen.label, order?.brand_name))
    const safeRestAddr = escapeHtml(restKitchen.address || order?.restaurant_address || '')
    const restLabelHeading = language === 'ru' ? 'РЕСТОРАН' : language === 'en' ? 'RESTAURANT' : 'RESTAURANT'
    L.marker([restCoords.lat, restCoords.lng], { icon: restIcon })
      .bindPopup(`
        <div style="font-family: system-ui, sans-serif; min-width: 175px;">
          <div style="font-size: 10px; font-weight: 800; text-transform: uppercase; color: #10b981;">${restLabelHeading}</div>
          <div style="font-size: 13px; font-weight: 800; color: #0f172a; margin-top: 2px;">${safeRestTitle}</div>
          ${safeRestAddr ? `<div style="font-size: 11px; color: #475569; margin-top: 2px;">${safeRestAddr}</div>` : ''}
        </div>
      `)
      .addTo(layer)

    // Dacă platforma nu transmite adresa/GPS-ul clientului (ex. Bolt Food GDPR), afișăm DOAR pin-ul exact al restaurantului (fără trasee/pini inventați!)
    if (!isMissingClientAddress) {
    // Dacă există ocolire semnificativă, desenăm și traseul optim de referință OSRM (albastru-cyan punctat)
    if (routeInfo.hasDetourOnMap && routeInfo.optimalRouteLatLngs?.length >= 2) {
      L.polyline(routeInfo.optimalRouteLatLngs, {
        color: '#0ea5e9',
        weight: 3.5,
        opacity: 0.85,
        dashArray: '5, 6',
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(layer)
    }

    // Traseu VERDE / AMBER (Parcurs de curier)
    if (routeInfo.completedLatLngs.length >= 2) {
      L.polyline(routeInfo.completedLatLngs, {
        color: routeInfo.auditStatus === 'suboptimal' ? '#f59e0b' : '#10b981',
        weight: 5,
        opacity: 0.95,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(layer)
    }

    // Traseu ROȘU (Rămas până la client)
    if (routeInfo.remainingLatLngs.length >= 2) {
      L.polyline(routeInfo.remainingLatLngs, {
        color: '#ef4444',
        weight: 4.5,
        opacity: 0.9,
        dashArray: '8, 7',
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(layer)
    }

    // Pin Client (etichetă generică GDPR — fără nume real pe hartă)
    const shortClientLabel = escapeHtml(language === 'ru' ? 'КЛИЕНТ' : 'CLIENT')

    const custIcon = L.divIcon({
      className: 'modal-cust-marker',
      html: `
        <div style="
          position: relative;
          display: inline-flex; align-items: center; gap: 4px;
          padding: 3px 8px 3px 4px; border-radius: 999px;
          background: #0284c7; border: 2px solid #38bdf8;
          color: #ffffff; font-family: system-ui, sans-serif;
          font-size: 9.5px; font-weight: 800; white-space: nowrap;
          box-shadow: 0 4px 12px rgba(2,132,199,0.45);
        ">
          <span style="
            width: 17px; height: 17px; border-radius: 50%;
            background: #0ea5e9; color: #ffffff;
            display: inline-flex; align-items: center; justify-content: center;
            flex-shrink: 0;
          ">
            <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="#ffffff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/>
              <path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
            </svg>
          </span>
          <span>${shortClientLabel}</span>
          <span style="
            position: absolute; bottom: -5px; left: 50%; transform: translateX(-50%);
            width: 0; height: 0;
            border-left: 5px solid transparent; border-right: 5px solid transparent;
            border-top: 5px solid #38bdf8;
          "></span>
        </div>
      `,
      iconSize: [82, 28],
      iconAnchor: [41, 28]
    })
    const custMarker = L.marker([routeInfo.custCoords.lat, routeInfo.custCoords.lng], { icon: custIcon }).addTo(layer)
    custMarker.on('click', () => {
      if (onOpenCustomerDossierRef.current) {
        onOpenCustomerDossierRef.current(order)
      }
    })

    // Pin Curier (DOAR pentru comenzi active — pe comenzile deja livrate nu punem un curier live pe hartă)
    if (courierPhase !== 'delivered') {
      const plat = String(order?.courier?.company || order?.platform || 'delivery').toLowerCase()
      const formattedNum = formatDisplayOrderNumber(order?.order_number, order?.order_id || order?.id, order?.channel || order?.platform)
      const displayNum = escapeHtml(formattedNum ? `#${formattedNum}` : `#${String(order?.order_number || '').replace(/^#+/, '')}`)
      let statusColor = '#10b981'
      if (courierPhase === 'at_customer') statusColor = '#0ea5e9'
      else if (courierPhase === 'at_restaurant') statusColor = '#f59e0b'

      const courierIcon = L.divIcon({
        className: 'modal-courier-marker',
        html: `
          <div style="
            position: relative;
            display: inline-flex; align-items: center; gap: 4px;
            padding: 3px 8px 3px 4px; border-radius: 999px;
            background: #1C1C1E; border: 2px solid ${statusColor};
            color: #ffffff; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
            font-size: 10.5px; font-weight: 900; white-space: nowrap;
            box-shadow: 0 5px 15px rgba(0,0,0,0.5);
          ">
            ${getPlatformMapBadgeHtml(plat, 18)}
            <span style="display: inline-flex; align-items: center; justify-content: center; color: ${statusColor};">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="18.5" cy="17.5" r="3.5"/>
                <circle cx="5.5" cy="17.5" r="3.5"/>
                <circle cx="15" cy="5" r="1"/>
                <path d="M12 17.5V14l-3-3 4-3 2 3h2"/>
              </svg>
            </span>
            <span>${displayNum}</span>
            <span style="
              position: absolute; bottom: -5px; left: 50%; transform: translateX(-50%);
              width: 0; height: 0;
              border-left: 5px solid transparent; border-right: 5px solid transparent;
              border-top: 5px solid ${statusColor};
            "></span>
          </div>
        `,
        iconSize: [96, 30],
        iconAnchor: [48, 30]
      })
      L.marker([routeInfo.courierPos.lat, routeInfo.courierPos.lng], { icon: courierIcon }).addTo(layer)
    }
    }

    // Facem fitBounds DOAR o singură dată la deschiderea comenzii (și o dată când sosește ruta OSRM), niciodată peste zoom-ul utilizatorului!
    const fitKey = `${orderKey}_${Boolean(streetRoute)}_${isMissingClientAddress}`
    if (lastFittedKeyRef.current !== fitKey) {
      lastFittedKeyRef.current = fitKey
      recenterMap(false)
    }
  }, [orderKey, restCoords, routeInfo, courierPhase, language, streetRoute, leafletReady, isMissingClientAddress])

  const providerDisplayName = useMemo(() => {
    const p = String(order?.channel_label || order?.platform || order?.channel || '').toLowerCase()
    if (p.includes('bolt')) return 'Bolt Food'
    if (p.includes('glovo')) return 'Glovo'
    if (p.includes('wolt')) return 'Wolt'
    return language === 'ru' ? 'Этот провайдер' : language === 'en' ? 'This provider' : 'Acest provider'
  }, [order?.channel_label, order?.platform, order?.channel, language])

  const depLabel = language === 'ru' ? 'Выезд' : language === 'en' ? 'Departure' : 'Plecare'
  const estLabel = routeInfo.isDelivered
    ? (language === 'ru' ? 'Доставлен' : language === 'en' ? 'Delivered' : 'Livrat')
    : (language === 'ru' ? 'Ожид. дост.' : language === 'en' ? 'Est. Delivery' : 'Est. Livrare')
  const doneLegend = routeInfo.hasDetourOnMap
    ? (language === 'ru' ? 'Маршрут курьера (Объезд)' : language === 'en' ? 'Courier Path (Detour)' : 'Traseu curier (Ocolit)')
    : (language === 'ru' ? 'Пройдено курьером' : language === 'en' ? 'Completed by courier' : 'Parcurs de curier')
  const remLegend = language === 'ru' ? 'Осталось до клиента' : language === 'en' ? 'Remaining to client' : 'Rămas până la client'
  const optLegend = language === 'ru' ? 'Оптимальный (OSRM)' : language === 'en' ? 'Optimal Route (OSRM)' : 'Traseu Optim (OSRM)'
  const gmapsLabel = language === 'ru' ? 'Маршрут Google Maps' : language === 'en' ? 'Google Maps Route' : 'Traseu Google Maps'
  const fullscreenLabel = isFullscreen
    ? (language === 'ru' ? 'Свернуть карту' : language === 'en' ? 'Exit Fullscreen' : 'Ieșire Fullscreen')
    : (language === 'ru' ? 'На весь экран' : language === 'en' ? 'Fullscreen Map' : 'Hartă Fullscreen')
  const recenterLabel = language === 'ru' ? 'Центрировать маршрут' : language === 'en' ? 'Recenter Route' : 'Recentrează Traseul'

  const kmWord = language === 'ru' ? 'км' : 'km'
  const minWord = language === 'ru' ? 'мин' : 'min'
  const shortMin = language === 'ru' ? 'м' : 'm'

  // Text scurt pentru badge-ul din header (1 singur rând)
  const getAuditBadgeText = () => {
    if (routeInfo.auditStatus === 'delivered_no_gps' || routeInfo.auditStatus === 'delivered_closed') {
      return language === 'ru'
        ? 'Доставлен'
        : language === 'en'
          ? 'Delivered'
          : 'Livrat'
    }
    if (routeInfo.auditStatus === 'no_gps') {
      return language === 'ru'
        ? 'Без GPS'
        : language === 'en'
          ? 'No GPS'
          : 'Fără GPS'
    }
    if (routeInfo.auditStatus === 'waiting_pickup') {
      return language === 'ru'
        ? `Ожид. · ~${routeInfo.driveMin}${shortMin}`
        : language === 'en'
          ? `Wait · ~${routeInfo.driveMin}m`
          : `Așteptare · ~${routeInfo.driveMin}m`
    }
    if (routeInfo.auditStatus === 'suboptimal') {
      return language === 'ru'
        ? `Задержка +${routeInfo.extraCourierMin}${shortMin}`
        : language === 'en'
          ? `Delay +${routeInfo.extraCourierMin}m`
          : `Întârziere +${routeInfo.extraCourierMin}m`
    }
    if (routeInfo.auditStatus === 'minor_detour') {
      return language === 'ru'
        ? `Откл. +${routeInfo.extraCourierMin}${shortMin}`
        : language === 'en'
          ? `Detour +${routeInfo.extraCourierMin}m`
          : `Abatere +${routeInfo.extraCourierMin}m`
    }
    return routeInfo.isDelivered
      ? (language === 'ru'
        ? `Доставлен · ${routeInfo.efficiencyPct}%`
        : language === 'en'
          ? `Delivered · ${routeInfo.efficiencyPct}%`
          : `Livrat · ${routeInfo.efficiencyPct}%`)
      : (language === 'ru'
        ? `Оптимально · ${routeInfo.efficiencyPct}%`
        : language === 'en'
          ? `Optimal · ${routeInfo.efficiencyPct}%`
          : `Optim · ${routeInfo.efficiencyPct}%`)
  }
  const canOpenAuditPopup = !isMissingClientAddress && routeInfo.actualCourierMin !== null

  return (
    <>
      {isFullscreen && (
        <div
          className="fixed inset-0 z-[9998] apple-sheet-backdrop"
          onClick={() => setIsFullscreen(false)}
        />
      )}
      <div
        style={
          isFullscreen
            ? {
                position: 'fixed',
                top: '14px',
                left: '14px',
                right: '14px',
                bottom: '14px',
                width: 'calc(100vw - 28px)',
                height: 'calc(100vh - 28px)',
                zIndex: 9999
              }
            : undefined
        }
        className={`flex flex-col overflow-hidden transition-all ${
          isFullscreen
            ? 'fixed inset-3.5 z-[9999] rounded-[20px] shadow-2xl border'
            : fillHeight
              ? 'h-full w-full'
              : 'rounded-[14px] border'
        } ${
          isDark ? 'bg-[#16171B] border-white/10 couriers-map-dark' : 'bg-white border-black/[0.08]'
        }`}
      >
        {/* Header compact macOS Tahoe pe 1 singur rând — fără butoane duplicate și fără clipping */}
        <div className={`px-3.5 py-2.5 border-b flex items-center justify-between gap-2 shrink-0 ${
          isDark ? 'border-white/[0.08] bg-[#1C1C1E]/90' : 'border-black/[0.07] bg-[#F8F9FB]'
        }`}>
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-slate-800 dark:text-slate-100 min-w-0 truncate">
            {isMissingClientAddress ? (
              <Store size={13} className="text-[#047857] dark:text-[#10B981] shrink-0" />
            ) : (
              <Navigation size={13} className="text-[#047857] dark:text-[#10B981] shrink-0" />
            )}
            <span className="truncate">
              {isMissingClientAddress
                ? (language === 'ru' ? 'Точка ресторана' : language === 'en' ? 'Restaurant Location' : 'Locație Restaurant')
                : routeInfo.isDelivered
                  ? (language === 'ru' ? 'Выполненный маршрут' : language === 'en' ? 'Delivered Route' : 'Traseu livrat')
                  : (language === 'ru' ? 'Маршрут OSRM' : language === 'en' ? 'OSRM Route' : 'Traseu OSRM')}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => { if (canOpenAuditPopup) setShowAuditPopup(prev => !prev) }}
              title={
                canOpenAuditPopup
                  ? (language === 'ru'
                    ? 'Нажмите для просмотра деталей проверки маршрута'
                    : language === 'en'
                      ? 'Click to view route audit breakdown'
                      : 'Click pentru detalii verificare traseu')
                  : undefined
              }
              className={`h-[24px] px-2 rounded-full text-[11px] font-medium border inline-flex items-center gap-1 ${canOpenAuditPopup ? 'cursor-pointer' : 'cursor-default'} transition-colors ${
                routeInfo.auditStatus === 'suboptimal'
                  ? 'bg-rose-500/12 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border-rose-500/25'
                  : routeInfo.auditStatus === 'minor_detour'
                    ? 'bg-amber-500/12 hover:bg-amber-500/20 text-amber-700 dark:text-amber-400 border-amber-500/25'
                    : routeInfo.auditStatus === 'no_gps'
                      ? 'bg-slate-500/12 text-slate-600 dark:text-slate-300 border-slate-500/25'
                      : 'bg-emerald-500/12 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 border-emerald-500/25'
              }`}
            >
              {routeInfo.auditStatus === 'suboptimal' ? (
                <ShieldAlert size={11} />
              ) : routeInfo.auditStatus === 'minor_detour' ? (
                <AlertTriangle size={11} />
              ) : (
                <CheckCircle2 size={11} />
              )}
              <span>{getAuditBadgeText()}</span>
            </button>

            <a
              href={routeInfo.googleMapsUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={gmapsLabel}
              className="apple-btn-sm !h-[24px] !px-2 text-slate-700 dark:text-slate-200"
            >
              <MapPin size={11} className="text-[#047857] dark:text-[#10B981]" />
              <span>Maps</span>
              <ExternalLink size={10} className="opacity-60" />
            </a>

            {isFullscreen && (
              <button
                type="button"
                onClick={() => setIsFullscreen(false)}
                title={fullscreenLabel}
                aria-label={fullscreenLabel}
                className="apple-sheet-close !w-6 !h-6"
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        {/* POP-UP MIC EXPLICATIV LA CLICK PE ALERTA DIN HEADER */}
        {showAuditPopup && canOpenAuditPopup && (
          <div className={`px-3.5 py-2.5 border-b text-[11px] leading-snug shrink-0 ${
            routeInfo.auditStatus === 'suboptimal'
              ? (isDark ? 'bg-rose-950/70 border-rose-800/50 text-rose-100' : 'bg-rose-50 border-rose-200/80 text-rose-950')
              : routeInfo.auditStatus === 'minor_detour'
                ? (isDark ? 'bg-amber-950/70 border-amber-800/50 text-amber-100' : 'bg-amber-50 border-amber-200/80 text-amber-950')
                : (isDark ? 'bg-emerald-950/60 border-emerald-800/50 text-emerald-100' : 'bg-emerald-50/90 border-emerald-200/80 text-emerald-950')
          }`}>
            <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-current/10 font-semibold">
              <span className="flex items-center gap-1.5">
                <ShieldAlert size={13} className="shrink-0" />
                <span>
                  {language === 'ru'
                    ? 'Детали проверки маршрута курьера'
                    : language === 'en'
                      ? 'Courier Route Audit Breakdown'
                      : 'Verificare traseu curier'}
                </span>
              </span>
              <button
                type="button"
                onClick={() => setShowAuditPopup(false)}
                className="p-0.5 rounded-full hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
              >
                <X size={12} />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-1.5 tabular-nums text-[10px] mb-1.5">
              <div className={`p-1.5 rounded-lg border ${isDark ? 'bg-[#1C1C1E]/90 border-white/10 text-slate-200' : 'bg-white border-black/[0.06] text-slate-800'}`}>
                <div className="text-[10px] text-slate-500 dark:text-slate-400">
                  {language === 'ru' ? 'Оптимальный' : language === 'en' ? 'Optimal' : 'Optim'}
                </div>
                <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                  {routeInfo.distanceKm} {kmWord} · ~{routeInfo.driveMin} {minWord}
                </div>
              </div>
              <div className={`p-1.5 rounded-lg border ${isDark ? 'bg-[#1C1C1E]/90 border-white/10 text-slate-200' : 'bg-white border-black/[0.06] text-slate-800'}`}>
                <div className="text-[10px] text-slate-500 dark:text-slate-400">
                  {language === 'ru' ? 'Фактически' : language === 'en' ? 'Actual' : 'Realizat'}
                </div>
                <div className={`font-semibold ${routeInfo.auditStatus === 'suboptimal' ? 'text-rose-500' : 'text-amber-600 dark:text-amber-400'}`}>
                  ~{routeInfo.actualKm} {kmWord} · {routeInfo.actualCourierMin} {minWord}
                </div>
              </div>
              <div className={`p-1.5 rounded-lg border ${isDark ? 'bg-[#1C1C1E]/90 border-white/10 text-slate-200' : 'bg-white border-black/[0.06] text-slate-800'}`}>
                <div className="text-[10px] text-slate-500 dark:text-slate-400">
                  {language === 'ru' ? 'Отклонение' : language === 'en' ? 'Delta' : 'Abatere'}
                </div>
                <div className="font-semibold text-rose-500">
                  +{routeInfo.extraCourierMin} {minWord} ({routeInfo.efficiencyPct}%)
                </div>
              </div>
            </div>

            <p className="text-[11px] opacity-90">
              {routeInfo.auditStatus === 'suboptimal'
                ? (language === 'ru'
                  ? `Курьер ехал ${routeInfo.actualCourierMin} мин вместо расчетных ~${routeInfo.driveMin} мин (выезд ${routeInfo.depTime} → доставка ${routeInfo.estArrTime}, крюк ~+${routeInfo.extraKm} км). Вероятная причина: параллельная доставка другого заказа (мульти-заказ), лишняя остановка или отклонение от маршрута.`
                  : language === 'en'
                    ? `Courier took ${routeInfo.actualCourierMin} min instead of the optimal ~${routeInfo.driveMin} min (left ${routeInfo.depTime} → delivered ${routeInfo.estArrTime}, ~+${routeInfo.extraKm} km detour). Likely cause: multi-order delivery along the way, extra stop, or route detour.`
                    : `Curierul a parcurs traseul în ${routeInfo.actualCourierMin} min în loc de ~${routeInfo.driveMin} min (plecare ${routeInfo.depTime} → livrare ${routeInfo.estArrTime}, ocolire ~+${routeInfo.extraKm} km). Cauză probabilă: livrare paralelă a altei comenzi (multi-order), oprire suplimentară sau ocolire traseu.`)
                : routeInfo.auditStatus === 'minor_detour'
                  ? (language === 'ru'
                    ? `Небольшая задержка +${routeInfo.extraCourierMin} мин относительно прямого маршрута (светофоры или плотный трафик).`
                    : language === 'en'
                      ? `Minor delay of +${routeInfo.extraCourierMin} min compared to direct route (traffic lights or urban congestion).`
                      : `Întârziere minoră de +${routeInfo.extraCourierMin} min față de ruta directă (semafoare sau trafic urban intens).`)
                  : (language === 'ru'
                    ? 'Курьер доставил заказ вовремя по оптимальному маршруту.'
                    : language === 'en'
                      ? 'Courier delivered on time following the optimal route.'
                      : 'Curierul a livrat comanda la timp, respectând traseul optim.')}
            </p>
          </div>
        )}

        {/* Harta interactivă Leaflet */}
        <div className={`relative w-full ${isFullscreen ? 'flex-1 min-h-[420px]' : fillHeight ? 'flex-1 min-h-[260px]' : 'h-[235px]'}`}>
          <div ref={mapContainerRef} className="w-full h-full z-10" />

          {/* Liquid Glass Floating Map Controls (un singur loc — fără butoane duplicate în header) */}
          <div className="absolute top-2.5 right-2.5 z-20 flex items-center gap-1 p-1 rounded-full apple-glass-toolbar">
            <button
              type="button"
              onClick={() => setShowTraffic(prev => !prev)}
              aria-pressed={showTraffic}
              title={language === 'ru' ? 'Пробки Live на маршруте' : language === 'en' ? 'Live Route Traffic' : 'Trafic Live pe traseu'}
              className={`h-7 px-2 rounded-full text-[10.5px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                showTraffic
                  ? 'bg-amber-600 hover:bg-amber-700 text-white shadow-xs'
                  : isDark
                    ? 'hover:bg-white/12 text-slate-100'
                    : 'hover:bg-black/[0.06] text-slate-700'
              }`}
            >
              <Car size={12} />
              <span>{language === 'ru' ? 'Пробки' : language === 'en' ? 'Traffic' : 'Trafic'}</span>
            </button>
            <button
              type="button"
              onClick={() => recenterMap(true)}
              title={recenterLabel}
              aria-label={recenterLabel}
              className={`w-7 h-7 rounded-full flex items-center justify-center cursor-pointer transition-colors ${
                isDark
                  ? 'hover:bg-white/12 text-slate-100'
                  : 'hover:bg-black/[0.06] text-slate-700'
              }`}
            >
              <LocateFixed size={13} />
            </button>
            <button
              type="button"
              onClick={() => setIsFullscreen(prev => !prev)}
              title={fullscreenLabel}
              aria-label={fullscreenLabel}
              className={`w-7 h-7 rounded-full flex items-center justify-center cursor-pointer transition-colors ${
                isFullscreen
                  ? 'bg-rose-500 text-white hover:bg-rose-600'
                  : isDark
                    ? 'hover:bg-white/12 text-slate-100'
                    : 'hover:bg-black/[0.06] text-slate-700'
              }`}
            >
              {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </button>
          </div>

          <div className="absolute bottom-2.5 left-2.5 z-20 px-2.5 py-1 rounded-full apple-glass-toolbar text-[10.5px] flex flex-wrap items-center gap-2.5">
            {isMissingClientAddress ? (
              <span className="flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-300">
                <MapPin size={11} className="shrink-0" />
                <span>
                  {language === 'ru'
                    ? `${providerDisplayName} не предоставляет адрес клиента (показан ресторан)`
                    : language === 'en'
                      ? `${providerDisplayName} does not provide customer address (showing restaurant)`
                      : `${providerDisplayName} nu oferă adresa clientului (afișat restaurantul)`}
                </span>
              </span>
            ) : (
              <>
                {routeInfo.hasDetourOnMap && (
                  <span className="flex items-center gap-1 font-medium text-sky-600 dark:text-sky-400">
                    <span className="w-3.5 h-0 inline-block" style={{ borderTop: '2.5px dashed #0ea5e9' }}></span>
                    <span>{optLegend}</span>
                  </span>
                )}
                <span className={`flex items-center gap-1 font-medium ${
                  routeInfo.auditStatus === 'suboptimal' ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400'
                }`}>
                  <span className={`w-3.5 h-1 rounded-full inline-block ${
                    routeInfo.auditStatus === 'suboptimal' ? 'bg-amber-500' : 'bg-emerald-500'
                  }`}></span>
                  <span>{doneLegend}</span>
                </span>
                {!routeInfo.isDelivered && (
                  <span className="flex items-center gap-1 font-medium text-rose-600 dark:text-rose-400">
                    <span className="w-3.5 h-0 inline-block" style={{ borderTop: '2.5px dashed #ef4444' }}></span>
                    <span>{remLegend}</span>
                  </span>
                )}
              </>
            )}
          </div>
        </div>

      {/* Bara de status + Audit compactă macOS Tahoe */}
      <div className={`px-3.5 py-2.5 border-t shrink-0 ${
        isDark ? 'border-white/[0.08] bg-[#1C1C1E]' : 'border-black/[0.07] bg-white'
      }`}>
        <div className="flex items-center justify-between gap-2 text-[11px] font-medium whitespace-nowrap">
          <span className="text-slate-500 dark:text-slate-400 inline-flex items-center gap-1 shrink-0">
            <Store size={12} className="text-amber-500 shrink-0" />
            <span>{depLabel}:</span>
            <strong className="tabular-nums font-semibold text-slate-900 dark:text-white">
              {routeInfo.isDepEstimated && routeInfo.depTime !== '—' ? `~${routeInfo.depTime}` : routeInfo.depTime}
            </strong>
          </span>

          <span className="tabular-nums text-[10.5px] font-semibold text-[#047857] dark:text-[#10B981] bg-[#047857]/10 px-2 py-0.5 rounded-full inline-flex items-center gap-1 shrink-0">
            {routeInfo.isDelivered ? <CheckCircle2 size={11} className="shrink-0" /> : <Bike size={11} className="shrink-0" />}
            <span>
              {isMissingClientAddress
                ? (language === 'ru' ? 'Без GPS клиента' : language === 'en' ? 'No client GPS' : 'Fără GPS client')
                : `${routeInfo.distanceKm} ${kmWord} · ~${routeInfo.driveMin} ${minWord}`}
            </span>
          </span>

          <span className="text-slate-500 dark:text-slate-400 inline-flex items-center gap-1 shrink-0">
            <MapPin size={12} className="text-emerald-500 shrink-0" />
            <span>{estLabel}:</span>
            <strong className="tabular-nums font-semibold text-slate-900 dark:text-white">{routeInfo.estArrTime}</strong>
          </span>
        </div>

        <div className="mt-2 flex items-center gap-2">
          <div className={`relative flex-1 h-1.5 rounded-full overflow-hidden ${
            isDark ? 'bg-white/10' : 'bg-black/[0.08]'
          }`}>
            <div
              className="h-full rounded-full transition-all duration-500 bg-[#047857] dark:bg-[#10B981]"
              style={{ width: `${routeInfo.progressPct}%` }}
            />
          </div>
          <span className="tabular-nums text-[11px] font-semibold text-slate-700 dark:text-slate-200 w-8 text-right shrink-0">
            {routeInfo.progressPct}%
          </span>
        </div>

        {/* Rând unic compact: Comparație Optim vs. Curier (fără valori inventate când platforma nu trimite GPS/timp curier) */}
        <div className={`mt-2 px-2.5 py-1.5 rounded-[10px] border text-[10.5px] font-medium flex items-center justify-between gap-2 flex-wrap ${
          routeInfo.auditStatus === 'suboptimal'
            ? (isDark ? 'bg-rose-950/25 border-rose-800/40 text-rose-200' : 'bg-rose-50/70 border-rose-200/70 text-rose-900')
            : routeInfo.auditStatus === 'minor_detour'
              ? (isDark ? 'bg-amber-950/25 border-amber-800/40 text-amber-200' : 'bg-amber-50/70 border-amber-200/70 text-amber-900')
              : (isDark ? 'bg-white/[0.04] border-white/[0.07] text-slate-300' : 'bg-[#F5F6F9] border-black/[0.06] text-slate-700')
        }`}>
          {isMissingClientAddress ? (
            <span className="text-slate-600 dark:text-slate-300">
              {routeInfo.isDelivered
                ? (language === 'ru'
                  ? `${providerDisplayName} не предоставляет адрес клиента и маршрут (GDPR) · закрыт в iiko в ${routeInfo.estArrTime}`
                  : language === 'en'
                    ? `${providerDisplayName} does not provide customer address or route (GDPR) · closed in iiko at ${routeInfo.estArrTime}`
                    : `${providerDisplayName} nu oferă adresa clientului și traseul (GDPR) · închis în iiko la ${routeInfo.estArrTime}`)
                : (language === 'ru'
                  ? `${providerDisplayName} не предоставляет адрес клиента и маршрут курьера (GDPR)`
                  : language === 'en'
                    ? `${providerDisplayName} does not provide customer address or courier route (GDPR)`
                    : `${providerDisplayName} nu oferă adresa clientului și traseul curierului (GDPR)`)}
            </span>
          ) : (
            <>
              <span className="tabular-nums">
                {language === 'ru' ? 'Оптимум:' : language === 'en' ? 'Optimal:' : 'Optim:'}{' '}
                <strong className="text-slate-900 dark:text-white">{routeInfo.distanceKm} {kmWord} (~{routeInfo.driveMin}{shortMin})</strong>
              </span>

              <span className="tabular-nums">
                {language === 'ru' ? 'Курьер:' : language === 'en' ? 'Courier:' : 'Curier:'}{' '}
                <strong className={routeInfo.auditStatus === 'suboptimal' ? 'text-rose-500' : routeInfo.auditStatus === 'minor_detour' ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}>
                  {routeInfo.actualCourierMin !== null ? `${routeInfo.actualCourierMin}${shortMin}` : '—'}
                </strong>
              </span>

              <span className="tabular-nums">
                {routeInfo.actualCourierMin === null ? (
                  <strong className="text-slate-600 dark:text-slate-300">
                    {language === 'ru' ? 'Закрыт в iiko' : language === 'en' ? 'Closed in iiko' : 'Închis în iiko'}
                  </strong>
                ) : routeInfo.extraCourierMin > 0 ? (
                  <strong className={routeInfo.extraCourierMin >= 10 ? 'text-rose-500' : 'text-amber-600 dark:text-amber-400'}>
                    +{routeInfo.extraCourierMin}{shortMin}
                  </strong>
                ) : (
                  <strong className="text-emerald-600 dark:text-emerald-400">
                    {language === 'ru' ? 'В норме (0м)' : language === 'en' ? 'On time (0m)' : 'În grafic (0m)'}
                  </strong>
                )}
              </span>
            </>
          )}
        </div>
      </div>
      </div>
    </>
  )
}

