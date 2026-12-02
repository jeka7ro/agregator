import { useState, useMemo, useEffect, useRef } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  MapPin,
  Navigation,
  Bike,
  Store,
  RotateCw,
  Search,
  Clock,
  Calendar,
  ExternalLink,
  X,
  ChevronDown,
  Eye,
  EyeOff,
  User,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  ShieldCheck,
  Maximize2,
  Minimize2,
  LocateFixed,
  CloudRain,
  CloudSun,
  Car,
  Droplets,
  Wind
} from 'lucide-react'
import { useTheme } from '../lib/ThemeContext'
import { useLanguage } from '../lib/LanguageContext'
import { loadLeaflet } from '../lib/loadLeaflet'
import { useAuth } from '../lib/AuthContext'
import { useLiveDispatch } from '../hooks/useLiveDispatch'
import { useLiveChecks } from '../hooks/useLiveChecks'
import { useNetworkWeather } from '../hooks/useNetworkWeather'
import BrandAvatar, { getBrandInfo, cleanRestaurantName } from '../components/BrandAvatar'
import PlatformLogo from '../components/PlatformLogo'
import OrderLiveRouteMap from '../components/OrderLiveRouteMap'
import OrderWeatherBadge from '../components/OrderWeatherBadge'
import RefreshCountdown from '../components/RefreshCountdown'
import { WeatherIcon } from '../components/WeatherCitiesStrip'
import { getProductImage } from '../lib/productImages'
import { getCanonicalCity, getCityDisplayName, formatDisplayOrderNumber, parseDeliveryAddress, escapeHtml, isSafeHttpUrl, maskCustomerName, maskPhone, isPersonalCustomerName } from '../lib/orderUtils'
import { CITY_FALLBACK_COORDS, resolveExactKitchen, extractExactOrderCustomerCoords, geocodeRomanianAddress, isOrderAddressMissingOrPlaceholder } from '../../lib/restaurant-locations'

const AUTHORITATIVE_BRANDS = ['Roll Master', 'Poki Woki', 'Love Sushi', 'Smash Me', 'Crunch']

const PERIOD_OPTIONS = [
  { key: 'today', label: 'Azi', labelRu: 'Сегодня', labelEn: 'Today' },
  { key: 'yesterday', label: 'Ieri', labelRu: 'Вчера', labelEn: 'Yesterday' },
  { key: 'this_week', label: 'Săpt.', labelRu: 'Неделя', labelEn: 'Week' },
  { key: 'this_month', label: 'Luna', labelRu: 'Месяц', labelEn: 'Month' }
]

const UI_TEXT = {
  ro: {
    radarBadge: 'RADAR CURIERI LIVE',
    title: 'Harta Curieri & Livrări Live',
    subtitle: 'Monitorizare în timp real pe hartă pentru curierii Glovo, Wolt și Bolt, link-uri de tracking live, AWB și status predare la client.',
    autoRefresh: 'Auto-Refresh (15s)',
    pausedLive: 'Pauză Live',
    refresh: 'Reîmprospătează',
    updated: 'Actualizat:',
    allCities: 'Toate Orașele',
    allBrands: 'Toate Brandurile',
    allLocations: 'Toate Punctele',
    allCouriers: 'Toți Curierii',
    reset: 'Resetează',
    tabAll: 'Toate',
    tabTracking: 'Tracking Live',
    tabAtRest: 'La Restaurant',
    tabOnWay: 'Pe Drum',
    tabAtCustomer: 'La Client',
    tabDelivered: 'Livrate',
    searchPlaceholder: 'Caută #bon, client, AWB...',
    legendStore: 'Punct de Lucru',
    legendAtRest: 'La Restaurant',
    legendOnWay: 'Pe Drum (Picked Up)',
    legendAtCust: 'La Client',
    legendDelivered: 'Livrat',
    panelTitle: 'Curieri & Comenzi pe Hartă',
    deliveriesCount: 'livrări',
    noDeliveries: 'Nicio livrare găsită pentru filtrele selectate.',
    fleetLabel: 'Flotă:',
    deliveryFeeShort: 'Livrare:',
    trackingLiveBtn: 'Tracking Live',
    checkBtn: 'Bon',
    popupLocation: 'Punct de Lucru',
    popupBrand: 'Brand:',
    popupCheck: 'Bon',
    popupPoint: 'Punct:',
    popupCustomer: 'Client:',
    popupStatus: 'Status:',
    popupFee: 'Taxă livrare:',
    popupTrackingBtn: 'Tracking Live Curier',
    modalPlacedAt: 'Plasat la',
    modalTimingsTitle: 'Cronologie Timpi iiko & Curier (Ore Exacte)',
    modalSlaPromised: 'Termen promis (SLA):',
    step1: '1. Comandă Intrată',
    step2: '2. Gata Bucătărie',
    step3: '3. Predată Curier',
    step4: '4. Livrată / Închisă',
    modalCustomerSection: 'Date Client',
    modalCourierSection: 'Date Livrare & Curier',
    courierWord: 'Curier',
    liveStatusLabel: 'Status Live:',
    courierFeeLabel: 'Taxă livrare curier:',
    openLiveMapBtn: 'Deschide Harta Live Glovo/Wolt',
    orderedItemsTitle: 'Articole Comandate',
    orderTotalLabel: 'Total Comandă:',
    statusAtRest: 'LA RESTAURANT',
    statusAssigned: 'CURIER ASIGNAT',
    statusAccepted: 'COMANDĂ ACCEPTATĂ',
    statusOnWay: 'PE DRUM',
    statusAtCust: 'LA CLIENT',
    statusDelivered: 'LIVRAT',
    depTimeLabel: 'Plecare',
    estDeliveryLabel: 'Est. Livrare',
    deliveredAtLabel: 'Livrat',
    googleMapsRouteBtn: 'Traseu Google Maps',
    streetRouteBadge: 'Traseu Stradal',
    minShort: 'min',
    kmShort: 'km',
    legendDoneRoute: 'Parcurs de curier',
    legendRemRoute: 'Rămas până la client',
    showAllOrdersBtn: 'Afișează toate comenzile',
    selectedOrderBadge: 'Comandă izolată pe hartă:',
    tabSuboptimal: 'Întârzieri Curier'
  },
  ru: {
    radarBadge: 'РАДАР КУРЬЕРОВ LIVE',
    title: 'Карта Курьеров и Доставок Live',
    subtitle: 'Мониторинг курьеров Glovo, Wolt и Bolt на карте в реальном времени, трекинг-ссылки, AWB и статусы доставки клиенту.',
    autoRefresh: 'Авто-обновление (15с)',
    pausedLive: 'Пауза Live',
    refresh: 'Обновить',
    updated: 'Обновлено:',
    allCities: 'Все города',
    allBrands: 'Все бренды',
    allLocations: 'Все точки',
    allCouriers: 'Все курьеры',
    reset: 'Сбросить',
    tabAll: 'Все',
    tabTracking: 'Live-трекинг',
    tabAtRest: 'В ресторане',
    tabOnWay: 'В пути',
    tabAtCustomer: 'У клиента',
    tabDelivered: 'Доставлены',
    searchPlaceholder: 'Поиск #чека, клиента, AWB...',
    legendStore: 'Точка (Ресторан)',
    legendAtRest: 'В ресторане',
    legendOnWay: 'В пути (Забрал)',
    legendAtCust: 'У клиента',
    legendDelivered: 'Доставлен',
    panelTitle: 'Курьеры и заказы на карте',
    deliveriesCount: 'доставок',
    noDeliveries: 'Доставки по выбранным фильтрам не найдены.',
    fleetLabel: 'Служба:',
    deliveryFeeShort: 'Доставка:',
    trackingLiveBtn: 'Live-трекинг',
    checkBtn: 'Чек',
    popupLocation: 'Точка (Ресторан)',
    popupBrand: 'Бренд:',
    popupCheck: 'Чек',
    popupPoint: 'Точка:',
    popupCustomer: 'Клиент:',
    popupStatus: 'Статус:',
    popupFee: 'Тариф доставки:',
    popupTrackingBtn: 'Live-трекинг курьера',
    modalPlacedAt: 'Время заказа:',
    modalTimingsTitle: 'Хронология времени iiko и курьера (точное время)',
    modalSlaPromised: 'Обещанный срок (SLA):',
    step1: '1. Заказ принят',
    step2: '2. Готов на кухне',
    step3: '3. Передан курьеру',
    step4: '4. Доставлен / Закрыт',
    modalCustomerSection: 'Данные клиента',
    modalCourierSection: 'Данные доставки и курьера',
    courierWord: 'Курьер',
    liveStatusLabel: 'Live-статус:',
    courierFeeLabel: 'Тариф доставки курьера:',
    openLiveMapBtn: 'Открыть Live-карту Glovo/Wolt',
    orderedItemsTitle: 'Позиции в чеке',
    orderTotalLabel: 'Итого по чеку:',
    statusAtRest: 'В РЕСТОРАНЕ',
    statusAssigned: 'КУРЬЕР НАЗНАЧЕН',
    statusAccepted: 'ПРИНЯТ',
    statusOnWay: 'В ПУТИ',
    statusAtCust: 'У КЛИЕНТА',
    statusDelivered: 'ДОСТАВЛЕН',
    depTimeLabel: 'Выезд',
    estDeliveryLabel: 'Ожид. дост.',
    deliveredAtLabel: 'Доставлен',
    googleMapsRouteBtn: 'Маршрут Google Maps',
    streetRouteBadge: 'По улицам',
    minShort: 'мин',
    kmShort: 'км',
    legendDoneRoute: 'Пройдено курьером',
    legendRemRoute: 'Осталось до клиента',
    showAllOrdersBtn: 'Показать все заказы',
    selectedOrderBadge: 'Заказ на карте:',
    tabSuboptimal: 'Задержки курьера'
  },
  en: {
    radarBadge: 'LIVE COURIERS RADAR',
    title: 'Live Couriers & Delivery Map',
    subtitle: 'Real-time map monitoring for Glovo, Wolt & Bolt couriers, live tracking links, AWB and customer delivery statuses.',
    autoRefresh: 'Auto-Refresh (15s)',
    pausedLive: 'Live Paused',
    refresh: 'Refresh',
    updated: 'Updated:',
    allCities: 'All Cities',
    allBrands: 'All Brands',
    allLocations: 'All Locations',
    allCouriers: 'All Couriers',
    reset: 'Reset',
    tabAll: 'All',
    tabTracking: 'Live Track',
    tabAtRest: 'At Restaurant',
    tabOnWay: 'On Way',
    tabAtCustomer: 'At Customer',
    tabDelivered: 'Delivered',
    searchPlaceholder: 'Search #check, customer, AWB...',
    legendStore: 'Restaurant',
    legendAtRest: 'At Restaurant',
    legendOnWay: 'On the Way (Picked Up)',
    legendAtCust: 'At Customer',
    legendDelivered: 'Delivered',
    panelTitle: 'Couriers & Orders on Map',
    deliveriesCount: 'deliveries',
    noDeliveries: 'No deliveries found for the selected filters.',
    fleetLabel: 'Fleet:',
    deliveryFeeShort: 'Delivery:',
    trackingLiveBtn: 'Live Tracking',
    checkBtn: 'Check',
    popupLocation: 'Restaurant Location',
    popupBrand: 'Brand:',
    popupCheck: 'Check',
    popupPoint: 'Location:',
    popupCustomer: 'Customer:',
    popupStatus: 'Status:',
    popupFee: 'Delivery fee:',
    popupTrackingBtn: 'Live Courier Tracking',
    modalPlacedAt: 'Placed at',
    modalTimingsTitle: 'iiko & Courier Exact Timings',
    modalSlaPromised: 'Promised SLA:',
    step1: '1. Order Received',
    step2: '2. Kitchen Ready',
    step3: '3. Handed to Courier',
    step4: '4. Delivered / Closed',
    modalCustomerSection: 'Customer Details',
    modalCourierSection: 'Delivery & Courier Details',
    courierWord: 'Courier',
    liveStatusLabel: 'Live Status:',
    courierFeeLabel: 'Courier delivery fee:',
    openLiveMapBtn: 'Open Live Glovo/Wolt Map',
    orderedItemsTitle: 'Ordered Items',
    orderTotalLabel: 'Order Total:',
    statusAtRest: 'AT RESTAURANT',
    statusAssigned: 'COURIER ASSIGNED',
    statusAccepted: 'ORDER ACCEPTED',
    statusOnWay: 'ON THE WAY',
    statusAtCust: 'AT CUSTOMER',
    statusDelivered: 'DELIVERED',
    depTimeLabel: 'Departure',
    estDeliveryLabel: 'Est. Delivery',
    deliveredAtLabel: 'Delivered',
    googleMapsRouteBtn: 'Google Maps Route',
    streetRouteBadge: 'Street Route',
    minShort: 'min',
    kmShort: 'km',
    legendDoneRoute: 'Completed by courier',
    legendRemRoute: 'Remaining to client',
    showAllOrdersBtn: 'Show all orders',
    selectedOrderBadge: 'Isolated order:',
    tabSuboptimal: 'Courier Delays'
  }
}

// Coordonate exacte pe orașe și puncte de lucru din România (Single Source of Truth din lib/restaurant-locations.js)
const CITY_COORDS = CITY_FALLBACK_COORDS

const ROMANIA_CENTER = { lat: 45.85, lng: 24.95, zoom: 7 }

function hashString(str) {
  let h = 2166136261
  const s = String(str || '')
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h)
}

function getRestaurantLocation(cityCanon, restName, brandName, restAddress) {
  return resolveExactKitchen({
    city: cityCanon,
    restaurantName: restName,
    brandName,
    address: restAddress
  })
}

function getOrderDeliveryCoords(order, restCoords) {
  const exact = extractExactOrderCustomerCoords(order, restCoords)
  if (exact) return exact
  const h = hashString(`${order.order_id || order.id}_${order.customer?.address || ''}_${order.order_number || ''}`)
  const cityCanon = getCanonicalCity(order.cityCanon || order.restaurant_city || order.city || order.restaurant_name || '')
  const deg = cityCanon === 'CONSTANTA'
    ? (115 + (h % 190)) // Spre interiorul orașului Constanța (niciodată în port / Marea Neagră)
    : (h % 360)
  const angle = (deg * Math.PI) / 180
  const distKm = 0.9 + ((h >> 9) % 28) / 10 // Fallback temporar până răspunde geocodarea Nominatim (doar comenzi fără GPS iiko)
  const dLat = (distKm / 111) * Math.sin(angle)
  const dLng = (distKm / 78) * Math.cos(angle)
  return {
    lat: restCoords.lat + dLat,
    lng: restCoords.lng + dLng,
    isExactGps: false
  }
}

function getCourierLivePosition(order, restCoords, custCoords) {
  const statusUpper = String(order.courier?.status || order.stage || '').toUpperCase()
  if (statusUpper.includes('AT CUSTOMER') || statusUpper.includes('DELIVERED') || order.stage === 'delivered') {
    return custCoords
  }
  if (statusUpper.includes('AT RESTAURANT') || statusUpper.includes('ASSIGNED') || statusUpper.includes('ACCEPTED') || order.stage === 'cooking' || order.stage === 'ready') {
    return {
      lat: restCoords.lat + (custCoords.lat - restCoords.lat) * 0.08,
      lng: restCoords.lng + (custCoords.lng - restCoords.lng) * 0.08
    }
  }
  const h = hashString(order.order_id || order.id)
  const progress = 0.45 + ((h % 35) / 100)
  return {
    lat: restCoords.lat + (custCoords.lat - restCoords.lat) * progress,
    lng: restCoords.lng + (custCoords.lng - restCoords.lng) * progress
  }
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

function getCleanOrderNumber(ord) {
  const formatted = formatDisplayOrderNumber(
    ord?.order_number,
    ord?.order_id || ord?.id,
    ord?.channel || ord?.platform
  )
  if (formatted) return `#${formatted}`
  const fallback = String(ord?.order_number || ord?.order_id || ord?.id || '').replace(/^#+/, '').slice(-5)
  return fallback ? `#${fallback}` : '#—'
}

function formatCourierStatusBadge(ord, ui) {
  const raw = String(ord?.courier?.status || '').toUpperCase().trim()
  if (raw.includes('DELIVERED')) return ui.statusDelivered
  if (raw.includes('AT CUSTOMER')) return ui.statusAtCust
  if (raw.includes('PICKED UP')) return ui.statusOnWay
  if (raw.includes('AT RESTAURANT')) return ui.statusAtRest
  if (raw.includes('ASSIGNED')) return ui.statusAssigned
  if (raw.includes('ACCEPTED') || raw.includes('INFO_RECEIVED')) return ui.statusAccepted

  if (ord?.courierPhase === 'delivered') return ui.statusDelivered
  if (ord?.courierPhase === 'at_customer') return ui.statusAtCust
  if (ord?.courierPhase === 'on_way') return ui.statusOnWay
  return ui.statusAtRest
}

function parseExactTime(ts) {
  if (!ts) return '—'
  const str = String(ts).trim()
  const timeMatch = str.match(/(\d{2}:\d{2}:\d{2})/)
  if (timeMatch) return timeMatch[1]
  const shortMatch = str.match(/(\d{2}:\d{2})/)
  if (shortMatch && str.length <= 8) return `${shortMatch[1]}:00`
  const d = new Date(str)
  if (!isNaN(d.getTime())) {
    return d.toLocaleTimeString('ro-RO', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  }
  return '—'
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

// Construiește un traseu stradal pe caroiajul arterelor urbane (fără linie dreaptă "aeriană")
// ca fallback instantaneu până când OSRM returnează geometria exactă de pe străzi
function buildStreetGridFallbackRoute(restCoords, custCoords, seed = 1) {
  const lat1 = restCoords.lat
  const lng1 = restCoords.lng
  const lat2 = custCoords.lat
  const lng2 = custCoords.lng
  const dLat = lat2 - lat1
  const dLng = lng2 - lng1

  // Rotim ușor axele stradale după unghiul specific fiecărei zone urbane
  const gridAngle = ((seed % 25) - 12) * (Math.PI / 180)
  const cosA = Math.cos(gridAngle)
  const sinA = Math.sin(gridAngle)

  const u = dLat * cosA + dLng * sinA
  const v = -dLat * sinA + dLng * cosA

  const fromUV = (uStep, vStep) => [
    lat1 + (uStep * cosA - vStep * sinA),
    lng1 + (uStep * sinA + vStep * cosA)
  ]

  const firstHorizontal = (seed % 2) === 0
  if (firstHorizontal) {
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
  return [
    [lat1, lng1],
    fromUV(u * 0.04, v * 0.22),
    fromUV(u * 0.09, v * 0.58),
    fromUV(u * 0.48, v * 0.63),
    fromUV(u * 0.54, v * 0.89),
    fromUV(u * 0.88, v * 0.94),
    [lat2, lng2]
  ]
}

// Împarte polilinia stradală la procentul progress01 (0..1) și returnează poziția exactă a curierului PE stradă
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

function computeOrderRouteAndTimeline(ord, streetRouteEntry, language = 'ro') {
  const seed = hashString(`${ord.id}_${ord.order_number || ''}`)
  const restCoords = ord.restCoords
  const custCoords = streetRouteEntry?.custCoords || ord.custCoords
  const routeLatLngs = (streetRouteEntry?.coordinates && streetRouteEntry.coordinates.length >= 2)
    ? streetRouteEntry.coordinates
    : buildStreetGridFallbackRoute(restCoords, custCoords, seed)

  const rawStraightKm = haversineDistanceKm(restCoords, custCoords)
  const distanceKm = streetRouteEntry?.distanceKm
    ? Number(streetRouteEntry.distanceKm)
    : Math.max(0.8, Number((rawStraightKm * 1.34).toFixed(1)))

  const driveMin = streetRouteEntry?.durationMin
    ? Math.max(4, Math.round(streetRouteEntry.durationMin))
    : Math.max(5, Math.round(distanceKm * 2.9 + 3))

  const createdHHMM = extractHHMM(ord.timings?.created_time || ord.exact_timings?.created_at || ord.placed_at)
  const cookedHHMM = extractHHMM(ord.timings?.cooking_completed_time || ord.exact_timings?.cooking_completed_at)
  const sentHHMM = extractHHMM(ord.timings?.sended_time || ord.exact_timings?.sent_at || ord.courier?.pickedUpAt)
  const deliveredHHMM = extractHHMM(ord.timings?.delivered_time || ord.exact_timings?.delivered_at || ord.exact_timings?.closed_at)
  const slaHHMM = extractHHMM(ord.timings?.complete_before_time || ord.exact_timings?.complete_before)

  const isDelivered = ord.courierPhase === 'delivered'
  let depTime = sentHHMM
  let isDepEstimated = false

  if (!depTime) {
    isDepEstimated = true
    if (cookedHHMM) {
      depTime = addMinutesToHHMM(cookedHHMM, 3)
    } else if (createdHHMM) {
      depTime = addMinutesToHHMM(createdHHMM, 14)
    } else {
      depTime = '—'
    }
  }

  // Audit eficiență traseu și timp curier față de traseul stradal optim OSRM (ZERO kilometri/minute inventate)
  const isMissingClientAddress = Boolean(ord.hasClientLocation === false || ord.isMissingClientAddress || ord.custCoords?.unavailable)
  const rawDelivMin = Number(ord.delivery_minutes || 0)
  const diffSentDeliv = (sentHHMM && deliveredHHMM) ? diffMinutesBetweenHHMM(sentHHMM, deliveredHHMM) : null
  const nowHHMM = new Date().toLocaleTimeString('ro-RO', { hour: '2-digit', minute: '2-digit' })
  const elapsedSinceDep = (depTime && depTime !== '—') ? diffMinutesBetweenHHMM(depTime, nowHHMM) : null

  const effectiveDriveMin = isMissingClientAddress ? 0 : driveMin
  let actualCourierMin = null
  if (rawDelivMin >= 2) {
    actualCourierMin = Math.round(rawDelivMin)
  } else if (diffSentDeliv !== null && diffSentDeliv >= 2 && diffSentDeliv <= 140) {
    actualCourierMin = Math.round(diffSentDeliv)
  } else if (!isDelivered && !isMissingClientAddress && (ord.courierPhase === 'on_way' || ord.courierPhase === 'at_customer') && elapsedSinceDep !== null && elapsedSinceDep >= 1 && elapsedSinceDep <= 120) {
    actualCourierMin = Math.round(elapsedSinceDep)
  }

  const extraCourierMin = (isMissingClientAddress || ord.courierPhase === 'at_restaurant' || actualCourierMin === null)
    ? 0
    : Math.max(0, actualCourierMin - effectiveDriveMin)
  const actualKm = Number(distanceKm.toFixed(1))
  const extraKm = 0
  const efficiencyPct = (isMissingClientAddress || ord.courierPhase === 'at_restaurant' || actualCourierMin === null || extraCourierMin <= 2)
    ? 100
    : Math.max(25, Math.min(98, Math.round((effectiveDriveMin / Math.max(effectiveDriveMin, actualCourierMin)) * 100)))

  let auditStatus = 'optimal' // 'no_gps' | 'waiting_pickup' | 'optimal' | 'minor_detour' | 'suboptimal'
  if (isMissingClientAddress) {
    auditStatus = 'no_gps'
  } else if (ord.courierPhase === 'at_restaurant') {
    auditStatus = 'waiting_pickup'
  } else if (extraCourierMin >= 10) {
    auditStatus = 'suboptimal'
  } else if (extraCourierMin >= 5) {
    auditStatus = 'minor_detour'
  }

  let estArrTime = null
  if (isDelivered && deliveredHHMM) {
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

  // Procent progres pe bara de status și pe traseul stradal
  let progress01 = 0
  if (ord.courierPhase === 'delivered') {
    progress01 = 1
  } else if (ord.courierPhase === 'at_customer') {
    progress01 = 0.94
  } else if (ord.courierPhase === 'at_restaurant') {
    progress01 = 0
  } else {
    // Pe drum: interpolăm în timp real față de ora curentă dacă e azi, altfel poziție deterministă pe traseu
    const totalTrip = (depTime && estArrTime && depTime !== '—' && estArrTime !== '—')
      ? Math.max(4, diffMinutesBetweenHHMM(depTime, estArrTime) || driveMin)
      : driveMin
    if (elapsedSinceDep !== null && elapsedSinceDep >= 0 && elapsedSinceDep <= totalTrip) {
      progress01 = Math.max(0.28, Math.min(0.88, 0.25 + (elapsedSinceDep / totalTrip) * 0.65))
    } else {
      progress01 = 0.42 + ((seed % 38) / 100)
    }
  }

  const { completedLatLngs, remainingLatLngs, courierPos } = splitPathAtProgress(routeLatLngs, progress01)

  const parsedAddr = parseDeliveryAddress(ord.customer?.address, language)
  const cityLabel = getCityDisplayName(ord.cityCanon || '')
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
    driveMin: isMissingClientAddress ? 0 : effectiveDriveMin,
    actualCourierMin,
    extraCourierMin,
    actualKm: isMissingClientAddress ? '—' : Number(actualKm).toFixed(1),
    extraKm: isMissingClientAddress ? '0.0' : Number(extraKm).toFixed(1),
    efficiencyPct,
    auditStatus,
    progressPct: Math.round(progress01 * 100),
    progress01,
    routeLatLngs,
    completedLatLngs,
    remainingLatLngs,
    courierPos,
    custCoords,
    googleMapsUrl,
    isRealOsrmRoute: !isMissingClientAddress && Boolean(streetRouteEntry?.coordinates?.length >= 2)
  }
}

export default function CouriersMap() {
  const { isDark } = useTheme()
  const { language } = useLanguage()
  const { user, canAccessCity, canAccessBrand } = useAuth()
  const isAdmin = user?.role === 'admin'
  const navigate = useNavigate()
  const ui = UI_TEXT[language] || UI_TEXT.ro

  const openCustomerDossier = (ord, e) => {
    e?.stopPropagation()
    const ordNum = String(ord?.order_number || '').replace(/^#+/, '').trim()
    const cName = String(ord?.customer?.name || '').trim()
    const cPhone = String(ord?.customer?.phone || '').replace(/[^\d+]/g, '')
    const hasRealPhone = cPhone && !cPhone.includes('000000')
    const query = ordNum
      || (isAdmin && cName && !cName.toLowerCase().includes('nespecificat') && !cName.toLowerCase().includes('client') ? cName : '')
      || (isAdmin && hasRealPhone ? cPhone : '')
    if (query) {
      navigate(`/customers?search=${encodeURIComponent(query)}&open=1`)
    } else {
      navigate('/customers')
    }
  }

  const [searchParams] = useSearchParams()
  const [selectedCity, setSelectedCity] = useState(() => {
    const qCity = searchParams.get('city')
    return qCity ? getCanonicalCity(qCity) || 'all' : 'all'
  })
  const [selectedBrand, setSelectedBrand] = useState('all')
  const [selectedRestaurantId, setSelectedRestaurantId] = useState('all')
  const [selectedFleet, setSelectedFleet] = useState('all') // 'all', 'glovo', 'wolt', 'bolt'
  const [selectedStatusTab, setSelectedStatusTab] = useState('all') // 'all', 'tracking', 'at_restaurant', 'on_way', 'at_customer', 'delivered'
  const [selectedPeriod, setSelectedPeriod] = useState('today')
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedOrderId, setSelectedOrderId] = useState(null)
  const [modalOrder, setModalOrder] = useState(null)
  const [unmaskedOrderIds, setUnmaskedOrderIds] = useState(() => new Set())
  const [modalPiiRevealed, setModalPiiRevealed] = useState(false)

  const toggleUnmaskOrder = (orderId, e) => {
    e?.stopPropagation()
    if (!isAdmin) return
    setUnmaskedOrderIds(prev => {
      const next = new Set(prev)
      if (next.has(orderId)) next.delete(orderId)
      else next.add(orderId)
      return next
    })
  }

  useEffect(() => {
    setModalPiiRevealed(false)
  }, [modalOrder?.id, modalOrder?.order_id])
  const [showRainRadar, setShowRainRadar] = useState(false)
  const [rainRadarTime, setRainRadarTime] = useState(null)
  const [rainRadarLoading, setRainRadarLoading] = useState(false)
  const [showTrafficLayer, setShowTrafficLayer] = useState(false)
  const [showWeatherOnMap, setShowWeatherOnMap] = useState(true)
  const [mapZoomLevel, setMapZoomLevel] = useState(ROMANIA_CENTER.zoom)
  const [mapCenter, setMapCenter] = useState({ lat: ROMANIA_CENTER.lat, lng: ROMANIA_CENTER.lng })
  const { cities: weatherCities } = useNetworkWeather()

  useEffect(() => {
    if (!modalOrder) return
    const onKey = (e) => { if (e.key === 'Escape') setModalOrder(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [modalOrder])
  const [isMapFullscreen, setIsMapFullscreen] = useState(false)
  const [activeAuditPopupId, setActiveAuditPopupId] = useState(null)

  const [isBrandPickerOpen, setIsBrandPickerOpen] = useState(false)
  const brandPickerRef = useRef(null)
  const locationPickerRef = useRef(null)

  const mapContainerRef = useRef(null)
  const leafletMapRef = useRef(null)
  const tileLayerRef = useRef(null)
  const rainRadarLayerRef = useRef(null)
  const trafficLayerRef = useRef(null)
  const weatherLayerRef = useRef(null)
  const markersLayerRef = useRef(null)
  const streetRoutesCacheRef = useRef(new Map())
  const [streetRoutes, setStreetRoutes] = useState({})
  const [visibleSidebarLimit, setVisibleSidebarLimit] = useState(30)
  const [leafletReady, setLeafletReady] = useState(() => Boolean(typeof window !== 'undefined' && window.L))

  const {
    orders,
    loading,
    lastUpdated,
    isAutoRefreshEnabled,
    setIsAutoRefreshEnabled,
    nextRefreshAt,
    fetchData
  } = useLiveDispatch({
    city: 'all',
    brand: 'all',
    restaurantId: 'all',
    channel: 'all',
    period: selectedPeriod
  })

  const { restaurants: liveRestaurants } = useLiveChecks()

  // Close dropdowns on outside click
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (brandPickerRef.current && !brandPickerRef.current.contains(e.target)) {
        setIsBrandPickerOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  // Doar comenzile cu livrare prin curier (Glovo, Wolt, Bolt, Delivery propriu) — fără Kiosk / Casierie pe loc
  const deliveryOrders = useMemo(() => {
    return (orders || [])
      .filter(o => {
        const plat = String(o.platform || '').toLowerCase()
        const ch = String(o.channel_type || '').toLowerCase()
        if (plat === 'kiosk' || plat === 'casierie' || plat === 'in-store' || ch === 'kiosk' || ch === 'casierie') {
          return false
        }
        return true
      })
      .map(o => {
        const orderKey = o.order_id || o.id
        const cityCanon = getCanonicalCity(o.restaurant_city || o.city || o.restaurant_name || '') || 'BUCURESTI'
        const restKitchen = getRestaurantLocation(cityCanon, o.restaurant_name, o.brand_name, o.restaurant_address)
        const restCoords = { lat: restKitchen.lat, lng: restKitchen.lng }
        const hasClientLocation = !isOrderAddressMissingOrPlaceholder(o, restKitchen)
        const custCoords = hasClientLocation
          ? getOrderDeliveryCoords(o, restCoords)
          : { lat: restCoords.lat, lng: restCoords.lng, isExactGps: false, unavailable: true }
        const courierPos = hasClientLocation ? getCourierLivePosition(o, restCoords, custCoords) : restCoords
        const statusUpper = String(o.courier?.status || '').toUpperCase()
        const hasLiveTracking = Boolean(o.courier?.trackingUrl)

        let courierPhase = 'on_way'
        if (statusUpper.includes('DELIVERED') || o.stage === 'delivered') {
          courierPhase = 'delivered'
        } else if (statusUpper.includes('AT CUSTOMER')) {
          courierPhase = 'at_customer'
        } else if (statusUpper.includes('PICKED UP') || o.stage === 'on_way') {
          courierPhase = 'on_way'
        } else {
          courierPhase = 'at_restaurant'
        }

        return {
          ...o,
          id: orderKey,
          cityCanon,
          restKitchenKey: restKitchen.key,
          restAddress: restKitchen.address || o.restaurant_address || '',
          hasClientLocation,
          restCoords,
          custCoords,
          courierPos,
          courierPhase,
          hasLiveTracking
        }
      })
  }, [orders])

  // Lista completă și deduplicată de restaurante (evită dublarea ID-urilor vechi iiko / alias Sushi Master -> 52 reale, nu 84!)
  const allRestaurants = useMemo(() => {
    const byLogicalKey = new Map()
    const seenIds = new Set()
    const makeKey = (name, city, brand) => {
      const c = getCanonicalCity(city || name || '') || ''
      const clean = cleanRestaurantName(name || '', brand || '').toLowerCase().replace(/\s+/g, ' ').trim()
      const b = String(brand || '').toLowerCase().trim()
      return `${c}|${clean}|${b}`
    }
    ;(liveRestaurants || []).forEach(r => {
      if (r && r.id && r.is_active !== false) {
        const brandName = getBrandInfo(r).name
        const lKey = makeKey(r.name, r.city, brandName)
        seenIds.add(String(r.id))
        if (!byLogicalKey.has(lKey)) {
          byLogicalKey.set(lKey, {
            id: r.id,
            name: r.name,
            city: r.city || r.name,
            brand: brandName
          })
        }
      }
    })
    deliveryOrders.forEach(o => {
      const rId = String(o.restaurant_id || o.restaurant_name || '')
      if (!rId || seenIds.has(rId)) return
      const brandName = getBrandInfo(o.brand_name || o.restaurant_name || '').name
      const lKey = makeKey(o.restaurant_name, o.restaurant_city || o.city || o.cityCanon, brandName)
      if (!byLogicalKey.has(lKey)) {
        seenIds.add(rId)
        byLogicalKey.set(lKey, {
          id: o.restaurant_id || o.restaurant_name,
          name: o.restaurant_name,
          city: o.restaurant_city || o.city || o.cityCanon,
          brand: brandName
        })
      }
    })
    return Array.from(byLogicalKey.values())
  }, [liveRestaurants, deliveryOrders])

  const availableCities = useMemo(() => {
    const set = new Set()
    deliveryOrders.forEach(o => { if (o.cityCanon && canAccessCity(o.cityCanon)) set.add(o.cityCanon) })
    allRestaurants.forEach(r => {
      const c = getCanonicalCity(r.city || r.name || '')
      if (c && canAccessCity(c)) set.add(c)
    })
    return ['all', ...Array.from(set).sort()]
  }, [deliveryOrders, allRestaurants, canAccessCity])

  const availableBrands = useMemo(() => {
    return AUTHORITATIVE_BRANDS.filter(b => canAccessBrand(b))
  }, [canAccessBrand])

  useEffect(() => {
    const citiesOnly = availableCities.filter(c => c !== 'all')
    if (citiesOnly.length === 1 && selectedCity !== citiesOnly[0]) {
      setSelectedCity(citiesOnly[0])
    } else if (selectedCity !== 'all' && citiesOnly.length > 0 && !citiesOnly.includes(selectedCity)) {
      setSelectedCity(citiesOnly.length === 1 ? citiesOnly[0] : 'all')
    }
  }, [availableCities, selectedCity])

  useEffect(() => {
    if (availableBrands.length === 1 && selectedBrand !== availableBrands[0]) {
      setSelectedBrand(availableBrands[0])
    } else if (selectedBrand !== 'all' && availableBrands.length > 0 && !availableBrands.includes(selectedBrand)) {
      setSelectedBrand(availableBrands.length === 1 ? availableBrands[0] : 'all')
    }
  }, [availableBrands, selectedBrand])

  const brandCounts = useMemo(() => {
    const counts = { all: 0 }
    availableBrands.forEach(b => { counts[b] = 0 })
    deliveryOrders.forEach(o => {
      if (selectedCity !== 'all' && o.cityCanon !== selectedCity) return
      counts.all++
      const bInfo = getBrandInfo(o.brand_name || o.restaurant_name || '')
      if (counts[bInfo.name] !== undefined) counts[bInfo.name]++
    })
    return counts
  }, [deliveryOrders, selectedCity, availableBrands])

  const filteredRestaurantsForSelector = useMemo(() => {
    return allRestaurants.filter(r => {
      const rCity = getCanonicalCity(r.city || r.name || '')
      if (selectedCity !== 'all' && rCity !== selectedCity) return false
      if (selectedBrand !== 'all') {
        const bInfo = getBrandInfo(r.brand || r.name || '')
        if (bInfo.name !== selectedBrand) return false
      }
      return true
    })
  }, [allRestaurants, selectedCity, selectedBrand])

  // Filtrare comenzi pentru hartă și listă
  const filteredDeliveries = useMemo(() => {
    return deliveryOrders.filter(o => {
      if (selectedCity !== 'all' && o.cityCanon !== selectedCity) return false
      if (selectedBrand !== 'all') {
        const bInfo = getBrandInfo(o.brand_name || o.restaurant_name || '')
        if (bInfo.name !== selectedBrand) return false
      }
      if (selectedRestaurantId !== 'all' && String(o.restaurant_id) !== String(selectedRestaurantId)) return false
      if (selectedFleet !== 'all') {
        const fleet = String(o.courier?.company || o.platform || '').toLowerCase()
        if (!fleet.includes(selectedFleet)) return false
      }
      if (selectedStatusTab === 'tracking' && !o.hasLiveTracking) return false
      if (selectedStatusTab === 'at_restaurant' && o.courierPhase !== 'at_restaurant') return false
      if (selectedStatusTab === 'on_way' && o.courierPhase !== 'on_way') return false
      if (selectedStatusTab === 'at_customer' && o.courierPhase !== 'at_customer') return false
      if (selectedStatusTab === 'delivered' && o.courierPhase !== 'delivered') return false
      if (selectedStatusTab === 'suboptimal') {
        const rInfo = computeOrderRouteAndTimeline(o, streetRoutes[o.id], language)
        if (rInfo.extraCourierMin < 5) return false
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim()
        const cleanNum = getCleanOrderNumber(o).toLowerCase()
        const matchNum = String(o.order_number || '').toLowerCase().includes(q) || cleanNum.includes(q)
        const matchCust = String(o.customer?.name || '').toLowerCase().includes(q) || String(o.customer?.address || '').toLowerCase().includes(q)
        const matchAwb = String(o.courier?.awb || o.courier?.orderId || '').toLowerCase().includes(q)
        const matchCour = String(o.courier?.name || o.courier?.company || '').toLowerCase().includes(q)
        if (!matchNum && !matchCust && !matchAwb && !matchCour) return false
      }
      return true
    })
  }, [deliveryOrders, selectedCity, selectedBrand, selectedRestaurantId, selectedFleet, selectedStatusTab, searchQuery, streetRoutes, language])

  // Statistici pe statusuri pentru tab-uri și KPI cards
  const stats = useMemo(() => {
    const base = deliveryOrders.filter(o => {
      if (selectedCity !== 'all' && o.cityCanon !== selectedCity) return false
      if (selectedBrand !== 'all') {
        const bInfo = getBrandInfo(o.brand_name || o.restaurant_name || '')
        if (bInfo.name !== selectedBrand) return false
      }
      if (selectedRestaurantId !== 'all' && String(o.restaurant_id) !== String(selectedRestaurantId)) return false
      if (selectedFleet !== 'all') {
        const fleet = String(o.courier?.company || o.platform || '').toLowerCase()
        if (!fleet.includes(selectedFleet)) return false
      }
      return true
    })

    return {
      total: base.length,
      tracking: base.filter(o => o.hasLiveTracking).length,
      at_restaurant: base.filter(o => o.courierPhase === 'at_restaurant').length,
      on_way: base.filter(o => o.courierPhase === 'on_way').length,
      at_customer: base.filter(o => o.courierPhase === 'at_customer').length,
      delivered: base.filter(o => o.courierPhase === 'delivered').length,
      suboptimal: base.filter(o => {
        const rInfo = computeOrderRouteAndTimeline(o, streetRoutes[o.id], language)
        return rInfo.extraCourierMin >= 5
      }).length,
      glovo: base.filter(o => String(o.courier?.company || o.platform || '').toLowerCase().includes('glovo')).length,
      wolt: base.filter(o => String(o.courier?.company || o.platform || '').toLowerCase().includes('wolt')).length,
      bolt: base.filter(o => String(o.courier?.company || o.platform || '').toLowerCase().includes('bolt')).length
    }
  }, [deliveryOrders, selectedCity, selectedBrand, selectedRestaurantId, selectedFleet, streetRoutes, language])

  // Inițializare hartă Leaflet cu tile-uri Google Maps Stradal (încărcat la cerere doar pe hartă)
  useEffect(() => {
    let cancelled = false
    let createdMap = null

    const initMap = (L) => {
      if (cancelled || !mapContainerRef.current || !L || leafletMapRef.current) return
      const map = L.map(mapContainerRef.current, {
        center: [ROMANIA_CENTER.lat, ROMANIA_CENTER.lng],
        zoom: ROMANIA_CENTER.zoom,
        zoomControl: true,
        scrollWheelZoom: false
      })

      tileLayerRef.current = L.tileLayer('https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}&hl=ro', {
        attribution: '&copy; Google Maps · OSRM Street Routing',
        maxZoom: 20
      }).addTo(map)

      // Dedicated panes OUTSIDE .leaflet-tile-pane so Dark Mode invert filter NEVER distorts real traffic/radar colors!
      if (!map.getPane('trafficPane')) {
        const tp = map.createPane('trafficPane')
        tp.style.zIndex = '415'
        tp.style.pointerEvents = 'none'
      }
      if (!map.getPane('rainRadarPane')) {
        const rp = map.createPane('rainRadarPane')
        rp.style.zIndex = '420'
        rp.style.pointerEvents = 'none'
      }

      markersLayerRef.current = L.layerGroup().addTo(map)
      weatherLayerRef.current = L.layerGroup().addTo(map)
      const syncViewport = () => {
        setMapZoomLevel(map.getZoom())
        const ctr = map.getCenter()
        if (ctr) setMapCenter({ lat: ctr.lat, lng: ctr.lng })
      }
      map.on('zoomend', syncViewport)
      map.on('moveend', syncViewport)
      leafletMapRef.current = map
      createdMap = map
      setLeafletReady(true)
    }

    if (window.L) {
      initMap(window.L)
    } else {
      loadLeaflet().then(initMap).catch(() => {})
    }

    return () => {
      cancelled = true
      if (createdMap) {
        createdMap.remove()
        leafletMapRef.current = null
        rainRadarLayerRef.current = null
        trafficLayerRef.current = null
        weatherLayerRef.current = null
      }
    }
  }, [])

  // Direct on-map city weather pins (clean Apple-style badges right on the Leaflet map — ZERO top strip clutter!)
  useEffect(() => {
    const layer = weatherLayerRef.current
    const L = typeof window !== 'undefined' ? window.L : null
    if (!layer || !L) return
    layer.clearLayers()

    // Show overview city weather badges directly on map when toggled ON, no single order isolated, and zoom < 11
    if (!showWeatherOnMap || selectedOrderId || mapZoomLevel >= 11) return

    const iconGlyph = (type) => {
      switch (type) {
        case 'storm': return '⛈️'
        case 'snow': return '❄️'
        case 'heavy_rain': return '🌧️'
        case 'rain': return '🌦️'
        case 'fog': return '🌫️'
        case 'cloudy': return '☁️'
        case 'partly_cloudy': return '⛅'
        case 'moon': return '🌙'
        default: return '☀️'
      }
    }

    for (const c of (weatherCities || [])) {
      if (typeof canAccessCity === 'function' && !canAccessCity(c.key)) continue
      if (selectedCity !== 'all' && selectedCity !== c.key) continue
      if (c.temp === null) continue

      const condText = escapeHtml(c.conditionLabel?.[language] || c.conditionLabel?.ro || '')
      const isSevere = c.severity === 'severe'
      const isRain = c.severity === 'rain'
      const bg = isDark ? 'rgba(28,28,30,0.92)' : 'rgba(255,255,255,0.94)'
      const border = isSevere
        ? 'rgba(251,113,133,0.65)'
        : isRain
          ? 'rgba(255,255,255,0.22)'
          : (isDark ? 'rgba(255,255,255,0.18)' : 'rgba(15,23,42,0.16)')
      const textColor = isDark ? '#f5f5f7' : '#1d1d1f'
      const subColor = isSevere ? '#fda4af' : (isDark ? '#aeaeb2' : '#48484a')

      const weatherIcon = L.divIcon({
        className: 'custom-weather-pin',
        html: `
          <div style="
            display:inline-flex; align-items:center; gap:4px;
            padding:3px 7px; border-radius:999px;
            background:${bg}; border:1px solid ${border};
            color:${textColor}; font-family:system-ui,-apple-system,sans-serif;
            font-size:11px; font-weight:700; line-height:1;
            box-shadow:0 3px 10px rgba(0,0,0,0.32);
            white-space:nowrap; backdrop-filter:blur(6px);
            transform:translate(-50%,-135%);
            cursor:pointer;
          ">
            <span style="font-size:11px; line-height:1;">${iconGlyph(c.icon)}</span>
            <span style="font-variant-numeric:tabular-nums;">${c.temp}°</span>
            <span style="font-size:10px; font-weight:600; color:${subColor}; max-width:74px; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(c.label)}</span>
          </div>
        `,
        iconSize: [0, 0],
        iconAnchor: [0, 0]
      })

      const marker = L.marker([c.lat, c.lng], { icon: weatherIcon, zIndexOffset: 900 })
      marker.bindTooltip(
        `<div style="font-family:system-ui,sans-serif;font-size:11px;line-height:1.35;">
          <b>${escapeHtml(c.label)}</b> · <b>${c.temp}°C</b> (${condText})<br/>
          ${language === 'ru' ? 'Ощущается' : language === 'en' ? 'Feels like' : 'Resimțit'}: ${c.feelsLike ?? c.temp}°C · ${language === 'ru' ? 'Ветер' : language === 'en' ? 'Wind' : 'Vânt'}: ${c.wind} km/h${c.precip > 0 ? ` · ${c.precip} mm` : ''}
        </div>`,
        { direction: 'top', offset: [0, -28] }
      )
      marker.on('click', () => {
        setSelectedCity(c.key)
        setSelectedRestaurantId('all')
      })
      marker.addTo(layer)
    }
  }, [weatherCities, showWeatherOnMap, selectedOrderId, selectedCity, mapZoomLevel, isDark, language, leafletReady, canAccessCity])

  // Live RainViewer precipitation radar overlay (0 EUR public API, refreshes every 5 min while active)
  useEffect(() => {
    const map = leafletMapRef.current
    const L = typeof window !== 'undefined' ? window.L : null
    if (!map || !L) return

    const removeRadar = () => {
      if (rainRadarLayerRef.current) {
        try {
          map.removeLayer(rainRadarLayerRef.current)
        } catch (_) { }
        rainRadarLayerRef.current = null
      }
    }

    if (!showRainRadar) {
      removeRadar()
      setRainRadarTime(null)
      setRainRadarLoading(false)
      return
    }

    let cancelled = false
    const loadRadarFrame = async () => {
      setRainRadarLoading(true)
      try {
        const res = await fetch('https://api.rainviewer.com/public/weather-maps.json')
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const json = await res.json()
        const past = json?.radar?.past || []
        const latest = past[past.length - 1]
        if (cancelled || !latest?.path || !json?.host || !leafletMapRef.current) return

        removeRadar()
        const tileUrl = `${json.host}${latest.path}/256/{z}/{x}/{y}/2/1_1.png`
        rainRadarLayerRef.current = L.tileLayer(tileUrl, {
          pane: 'rainRadarPane',
          opacity: 0.62,
          maxNativeZoom: 7,
          maxZoom: 20,
          attribution: '&copy; RainViewer'
        }).addTo(leafletMapRef.current)
        if (latest.time) {
          setRainRadarTime(
            new Date(latest.time * 1000).toLocaleTimeString('ro-RO', { hour: '2-digit', minute: '2-digit' })
          )
        }
      } catch (err) {
        console.warn('[RainRadar] Error loading RainViewer tiles:', err?.message)
      } finally {
        if (!cancelled) setRainRadarLoading(false)
      }
    }

    loadRadarFrame()
    const timer = setInterval(loadRadarFrame, 5 * 60 * 1000)
    return () => {
      cancelled = true
      clearInterval(timer)
      removeRadar()
    }
  }, [showRainRadar, leafletReady])

  // Live Google Maps transparent traffic overlay (0 EUR, separate trafficPane so Dark Mode never inverts green/amber/red!)
  useEffect(() => {
    const map = leafletMapRef.current
    const L = typeof window !== 'undefined' ? window.L : null
    if (!map || !L) return

    const removeTraffic = () => {
      if (trafficLayerRef.current) {
        try {
          map.removeLayer(trafficLayerRef.current)
        } catch (_) { }
        trafficLayerRef.current = null
      }
    }

    if (!showTrafficLayer) {
      removeTraffic()
      return
    }

    const mountTraffic = () => {
      if (!leafletMapRef.current) return
      removeTraffic()
      const bucket = Math.floor(Date.now() / 120000)
      trafficLayerRef.current = L.tileLayer(
        `https://mt1.google.com/vt/lyrs=h@159000000,traffic|seconds_into_week:-1&style=3&x={x}&y={y}&z={z}&hl=ro&t=${bucket}`,
        {
          pane: 'trafficPane',
          opacity: 0.92,
          maxZoom: 20,
          attribution: '&copy; Google Traffic'
        }
      ).addTo(leafletMapRef.current)
    }

    mountTraffic()
    const timer = setInterval(mountTraffic, 2 * 60 * 1000)
    return () => {
      clearInterval(timer)
      removeTraffic()
    }
  }, [showTrafficLayer, leafletReady])

  // Geocodare adresă client + calcul traseu stradal real (OSRM Driving) ON-DEMAND (la click pe comandă + max 3 curieri activi pe drum, cu cache în sessionStorage)
  useEffect(() => {
    let cancelled = false
    const candidates = []

    if (selectedOrderId) {
      const sel = filteredDeliveries.find(o => o.id === selectedOrderId) || deliveryOrders.find(o => o.id === selectedOrderId)
      if (sel) candidates.push(sel)
    }

    // Doar primii max 3 curieri aflați efectiv PE DRUM (on_way / at_customer), restul folosesc calculul matematic instant cu 0 trafic până când se dă click pe ei
    filteredDeliveries.forEach(o => {
      if (candidates.length >= 4) return
      if (o.courierPhase === 'on_way' || o.courierPhase === 'at_customer') {
        if (!candidates.some(c => c.id === o.id)) candidates.push(o)
      }
    })

    const toFetch = []
    for (const o of candidates) {
      if (o.hasClientLocation === false) continue
      if (streetRoutesCacheRef.current.has(o.id)) continue
      try {
        const cachedRaw = sessionStorage.getItem(`ag_route_v2_${o.id}`)
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw)
          if (parsed?.coordinates?.length >= 2) {
            streetRoutesCacheRef.current.set(o.id, parsed)
            setStreetRoutes(prev => ({ ...prev, [o.id]: parsed }))
            continue
          }
        }
      } catch (_) {}
      toFetch.push(o)
    }

    if (toFetch.length === 0) return

    ;(async () => {
      for (const ord of toFetch.slice(0, 4)) {
        if (cancelled) break
        // Marcare provizorie pentru a evita request-uri duplicate
        streetRoutesCacheRef.current.set(ord.id, { pending: true })

        let targetCustCoords = ord.custCoords
        if (!ord.custCoords?.isExactGps) {
          try {
            const parsedAddr = parseDeliveryAddress(ord.customer?.address, 'ro')
            const cityName = getCityDisplayName(ord.cityCanon || '')
            const geocoded = await geocodeRomanianAddress(parsedAddr.streetAddress, cityName, ord.restCoords)
            if (geocoded) targetCustCoords = geocoded
          } catch (_) {
            // Fallback pe coordonatele existente în caz de timeout geocodare
          }
        }

        try {
          const osrmCtrl = new AbortController()
          const osrmTimer = setTimeout(() => osrmCtrl.abort(), 2800)
          const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${ord.restCoords.lng},${ord.restCoords.lat};${targetCustCoords.lng},${targetCustCoords.lat}?overview=full&geometries=geojson`
          const osrmRes = await fetch(osrmUrl, { signal: osrmCtrl.signal })
          clearTimeout(osrmTimer)

          if (osrmRes.ok) {
            const osrmJson = await osrmRes.json()
            const route = osrmJson?.routes?.[0]
            if (route?.geometry?.coordinates?.length >= 2) {
              const latLngs = route.geometry.coordinates.map(([lng, lat]) => [lat, lng])
              const distanceKm = Number((route.distance / 1000).toFixed(1))
              const durationMin = Math.max(4, Math.round(route.duration / 60))
              const entry = {
                coordinates: latLngs,
                distanceKm,
                durationMin,
                custCoords: targetCustCoords
              }
              streetRoutesCacheRef.current.set(ord.id, entry)
              try {
                sessionStorage.setItem(`ag_route_v2_${ord.id}`, JSON.stringify(entry))
              } catch (_) {}
              if (!cancelled) {
                setStreetRoutes(prev => ({ ...prev, [ord.id]: entry }))
              }
              continue
            }
          }
        } catch (_) {
          // Fallback pe traseul stradal urban precalculat
        } finally {
          if (streetRoutesCacheRef.current.get(ord.id)?.pending) {
            streetRoutesCacheRef.current.delete(ord.id)
          }
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [selectedOrderId, filteredDeliveries, deliveryOrders])

  // Zoom automat când utilizatorul selectează un oraș
  useEffect(() => {
    if (!leafletMapRef.current) return
    if (selectedCity === 'all') {
      leafletMapRef.current.flyTo([ROMANIA_CENTER.lat, ROMANIA_CENTER.lng], ROMANIA_CENTER.zoom, { duration: 0.8 })
    } else if (CITY_COORDS[selectedCity]) {
      const c = CITY_COORDS[selectedCity]
      leafletMapRef.current.flyTo([c.lat, c.lng], c.zoom, { duration: 0.8 })
    }
  }, [selectedCity])

  const fitSelectedOrderOnMap = (ord, customRouteEntry, fullscreenFlag = isMapFullscreen) => {
    if (!leafletMapRef.current || !window.L || !ord) return
    if (ord.hasClientLocation === false) {
      leafletMapRef.current.flyTo([ord.restCoords.lat, ord.restCoords.lng], 16, { duration: 0.5 })
      return
    }
    const routeInfo = computeOrderRouteAndTimeline(ord, customRouteEntry || streetRoutes[ord.id], language)
    const pts = [
      [ord.restCoords.lat, ord.restCoords.lng],
      [routeInfo.custCoords.lat, routeInfo.custCoords.lng],
      [routeInfo.courierPos.lat, routeInfo.courierPos.lng],
      ...(routeInfo.routeLatLngs || [])
    ]
    const bounds = window.L.latLngBounds(pts)
    leafletMapRef.current.fitBounds(bounds, {
      padding: fullscreenFlag ? [90, 90] : [60, 60],
      maxZoom: 16,
      animate: true,
      duration: 0.5
    })
  }

  const recenterMainMap = () => {
    if (!leafletMapRef.current) return
    leafletMapRef.current.invalidateSize()
    if (selectedOrderId) {
      const selOrd = filteredDeliveries.find(o => o.id === selectedOrderId) || deliveryOrders.find(o => o.id === selectedOrderId)
      if (selOrd) {
        fitSelectedOrderOnMap(selOrd, streetRoutes[selOrd.id], isMapFullscreen)
        return
      }
    }
    if (selectedCity !== 'all' && CITY_COORDS[selectedCity]) {
      const c = CITY_COORDS[selectedCity]
      leafletMapRef.current.flyTo([c.lat, c.lng], c.zoom, { duration: 0.5 })
    } else {
      leafletMapRef.current.flyTo([ROMANIA_CENTER.lat, ROMANIA_CENTER.lng], ROMANIA_CENTER.zoom, { duration: 0.5 })
    }
  }

  useEffect(() => {
    if (!leafletMapRef.current) return
    const t1 = setTimeout(() => {
      if (leafletMapRef.current) leafletMapRef.current.invalidateSize()
    }, 50)
    const t2 = setTimeout(() => {
      if (leafletMapRef.current) {
        leafletMapRef.current.invalidateSize()
        recenterMainMap()
      }
    }, 220)
    return () => {
      clearTimeout(t1)
      clearTimeout(t2)
    }
  }, [isMapFullscreen])

  // Când o comandă este selectată pe hartă (sau când ruta ei stradală OSRM se încarcă), facem zoom stradal precis pe traseul ei
  useEffect(() => {
    if (!selectedOrderId || !leafletMapRef.current || !window.L) return
    const selOrd = filteredDeliveries.find(o => o.id === selectedOrderId) || deliveryOrders.find(o => o.id === selectedOrderId)
    if (!selOrd) return
    fitSelectedOrderOnMap(selOrd, streetRoutes[selOrd.id], isMapFullscreen)
  }, [selectedOrderId, streetRoutes[selectedOrderId]])

  useEffect(() => {
    if (!isMapFullscreen) return
    const handleEsc = (e) => {
      if (e.key === 'Escape') setIsMapFullscreen(false)
    }
    window.addEventListener('keydown', handleEsc)
    return () => window.removeEventListener('keydown', handleEsc)
  }, [isMapFullscreen])

  // Randare pini și trasee stradale pe hartă
  useEffect(() => {
    if (!leafletMapRef.current || !markersLayerRef.current || !window.L) return
    const L = window.L
    const layer = markersLayerRef.current
    layer.clearLayers()

    // Când utilizatorul selectează o comandă, afișăm pe hartă DOAR acea comandă (fără aglomerație de alți pini)
    const selectedOrderObj = selectedOrderId
      ? (filteredDeliveries.find(o => o.id === selectedOrderId) || deliveryOrders.find(o => o.id === selectedOrderId))
      : null

    const visibleOrders = selectedOrderObj
      ? [selectedOrderObj]
      : filteredDeliveries.slice(0, 150)

    // 1. Pini Restaurante unice (deduplicate per bucătărie fizică pentru a evita suprapunerea pinilor virtuali)
    const seenRests = new Map()
    visibleOrders.forEach(o => {
      const key = o.restKitchenKey || `${o.restaurant_id}_${o.cityCanon}`
      if (!seenRests.has(key)) {
        seenRests.set(key, {
          name: cleanRestaurantName(o.restaurant_name, o.brand_name),
          brand: o.brand_name,
          brands: new Set(o.brand_name ? [o.brand_name] : []),
          address: o.restAddress || '',
          coords: o.restCoords
        })
      } else if (o.brand_name) {
        seenRests.get(key).brands.add(o.brand_name)
      }
    })

    seenRests.forEach(rest => {
      const bInfo = getBrandInfo(rest.brand || rest.name || 'Roll Master')
      const safeRestName = escapeHtml(rest.name || '')
      const safeBrandName = escapeHtml([...(rest.brands || [])].join(', ') || rest.brand || 'Roll Master')
      const safeRestAddr = escapeHtml(rest.address || '')
      const safePopupLocation = escapeHtml(ui.popupLocation)
      const safePopupBrand = escapeHtml(ui.popupBrand)
      const brandLogoHtml = bInfo?.logo
        ? `<img src="${escapeHtml(bInfo.logo)}" alt="${safeBrandName}" style="width: 22px; height: 22px; border-radius: 50%; object-fit: cover; display: block;" />`
        : `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="#10b981" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7"/><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><path d="M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4"/><path d="M2 7h20"/></svg>`

      const restIcon = L.divIcon({
        className: 'custom-rest-marker',
        html: `
          <div style="
            position: relative;
            width: 32px; height: 32px; border-radius: 50%;
            background: #0f172a; border: 2.5px solid #10b981;
            display: flex; align-items: center; justify-content: center;
            box-shadow: 0 4px 12px rgba(0,0,0,0.45);
          " title="${safePopupLocation}: ${safeRestName}${safeRestAddr ? ' · ' + safeRestAddr : ''}">
            ${brandLogoHtml}
            <span style="
              position: absolute; bottom: -3px; right: -3px;
              width: 14px; height: 14px; border-radius: 50%;
              background: #10b981; border: 1.5px solid #0f172a;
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
      L.marker([rest.coords.lat, rest.coords.lng], { icon: restIcon })
        .bindPopup(`
          <div style="font-family: system-ui, sans-serif; min-width: 175px;">
            <div style="font-size: 10px; font-weight: 800; text-transform: uppercase; color: #10b981;">${safePopupLocation}</div>
            <div style="font-size: 13px; font-weight: 800; color: #0f172a; margin-top: 2px;">${safeRestName}</div>
            ${safeRestAddr ? `<div style="font-size: 11px; color: #475569; margin-top: 2px;">${safeRestAddr}</div>` : ''}
            <div style="font-size: 11px; color: #64748b; margin-top: 2px;">${safePopupBrand} <b>${safeBrandName}</b></div>
          </div>
        `)
        .addTo(layer)
    })

    // 2. Pini Curieri + Trasee Stradale (VERDE = parcurs de curier, ROȘU = rămas până la client)
    visibleOrders.forEach(ord => {
      const isSelected = selectedOrderId === ord.id
      const routeInfo = computeOrderRouteAndTimeline(ord, streetRoutes[ord.id], language)
      const plat = String(ord.courier?.company || ord.platform || 'delivery').toLowerCase()
      const displayNum = getCleanOrderNumber(ord)
      const safeDisplayNum = escapeHtml(displayNum)

      let statusColor = '#10b981' // on_way
      if (ord.courierPhase === 'at_customer') statusColor = '#0ea5e9'
      else if (ord.courierPhase === 'at_restaurant') statusColor = '#f59e0b'
      else if (ord.courierPhase === 'delivered') statusColor = '#64748b'

      if (ord.hasClientLocation !== false && (isSelected || ord.courierPhase === 'on_way' || ord.courierPhase === 'at_customer' || ord.courierPhase === 'at_restaurant')) {
        // Segmentul PARCURS deja de la restaurant până la poziția curierului -> VERDE CONTINUU (#10b981)
        if (routeInfo.completedLatLngs.length >= 2) {
          L.polyline(routeInfo.completedLatLngs, {
            color: '#10b981',
            weight: isSelected ? 5.5 : 3.5,
            opacity: isSelected ? 0.98 : 0.85,
            lineCap: 'round',
            lineJoin: 'round'
          }).addTo(layer)
        }
        // Segmentul RĂMAS pe străzi până la adresa clientului -> ROȘU ÎNTRERUPT (#ef4444)
        if (routeInfo.remainingLatLngs.length >= 2) {
          L.polyline(routeInfo.remainingLatLngs, {
            color: '#ef4444',
            weight: isSelected ? 4.5 : 3,
            opacity: isSelected ? 0.92 : 0.75,
            dashArray: '8, 7',
            lineCap: 'round',
            lineJoin: 'round'
          }).addTo(layer)
        }

        // Pin Destinație Client cu iconiță clară de Casă / Client (SVG — etichetă mascată GDPR)
        if (isSelected || ord.courierPhase === 'on_way' || ord.courierPhase === 'at_customer' || ord.courierPhase === 'at_restaurant') {
          const rawClientName = String(ord.customer?.name || '').trim()
          const safeMaskedClientName = escapeHtml(maskCustomerName(rawClientName) || 'Client')
          const shortClientLabel = escapeHtml(language === 'ru' ? 'КЛИЕНТ' : 'CLIENT')

          const custIcon = L.divIcon({
            className: 'custom-cust-marker',
            html: `
              <div style="
                position: relative;
                display: inline-flex; align-items: center; gap: 4px;
                padding: 3px 7px 3px 4px; border-radius: 999px;
                background: ${isSelected ? '#0284c7' : '#0f172a'};
                border: 2px solid #38bdf8;
                color: #ffffff; font-family: system-ui, sans-serif;
                font-size: 9px; font-weight: 800; white-space: nowrap;
                box-shadow: 0 4px 12px rgba(2,132,199,0.45);
                transform: ${isSelected ? 'scale(1.12)' : 'scale(1)'};
              " title="Client: ${safeDisplayNum}">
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
                <span style="letter-spacing: 0.2px;">${shortClientLabel}</span>
                <span style="
                  position: absolute; bottom: -5px; left: 50%; transform: translateX(-50%);
                  width: 0; height: 0;
                  border-left: 5px solid transparent; border-right: 5px solid transparent;
                  border-top: 5px solid #38bdf8;
                "></span>
              </div>
            `,
            iconSize: [74, 28],
            iconAnchor: [37, 28]
          })
          const parsedCustAddr = parseDeliveryAddress(ord.customer?.address, language)
          const custSearchQuery = String(ord.order_number || '').replace(/^#+/, '').trim()
          const dossierBtnLabel = language === 'ru'
            ? 'Открыть досье клиента 360° →'
            : language === 'en'
              ? 'Open 360° Customer Dossier →'
              : 'Deschide Dosar Client 360° →'
          L.marker([routeInfo.custCoords.lat, routeInfo.custCoords.lng], { icon: custIcon })
            .bindPopup(`
              <div style="font-family: system-ui, sans-serif; min-width: 195px;">
                <div style="font-size: 10px; font-weight: 800; text-transform: uppercase; color: #0284c7;">
                  ${escapeHtml(ui.popupCustomer)} (${safeDisplayNum})
                </div>
                <div style="font-size: 13px; font-weight: 800; color: #0f172a; margin-top: 2px;">
                  ${safeMaskedClientName}
                </div>
                ${parsedCustAddr.streetAddress ? `<div style="font-size: 11px; color: #475569; margin-top: 2px;">${escapeHtml(parsedCustAddr.streetAddress)}</div>` : ''}
                ${custSearchQuery ? `<a href="/customers?search=${encodeURIComponent(custSearchQuery)}&open=1" style="
                  display: inline-block; margin-top: 6px; padding: 4px 8px;
                  border-radius: 6px; background: #0284c7; color: #ffffff;
                  font-size: 10px; font-weight: 800; text-decoration: none;
                ">${escapeHtml(dossierBtnLabel)}</a>` : ''}
              </div>
            `)
            .addTo(layer)
        }
      }

      // Pin Curier: Logo original Glovo / Wolt / Bolt + Iconiță vectorială Scuter/Curier + #Bon
      const platformLogoHtml = getPlatformMapBadgeHtml(plat, 18)
      const courierIcon = L.divIcon({
        className: 'custom-courier-marker',
        html: `
          <div style="
            position: relative;
            display: inline-flex; align-items: center; gap: 4px;
            padding: 3px 8px 3px 4px; border-radius: 999px;
            background: ${isSelected ? '#059669' : '#0f172a'};
            border: 2px solid ${statusColor};
            color: #ffffff; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
            font-size: 10.5px; font-weight: 900; white-space: nowrap;
            box-shadow: 0 5px 15px rgba(0,0,0,0.5);
            transform: ${isSelected ? 'scale(1.15)' : 'scale(1)'};
          ">
            ${platformLogoHtml}
            <span style="
              display: inline-flex; align-items: center; justify-content: center;
              color: ${isSelected ? '#ffffff' : statusColor};
            " title="${escapeHtml(ui.courierWord)}">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="18.5" cy="17.5" r="3.5"/>
                <circle cx="5.5" cy="17.5" r="3.5"/>
                <circle cx="15" cy="5" r="1"/>
                <path d="M12 17.5V14l-3-3 4-3 2 3h2"/>
              </svg>
            </span>
            <span>${safeDisplayNum}</span>
            ${ord.hasLiveTracking ? '<span style="width:6px;height:6px;border-radius:50%;background:#38bdf8;display:inline-block;"></span>' : ''}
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

      // Poziționăm curierul STRICT pe traseul stradal la procentul actual
      const marker = L.marker([routeInfo.courierPos.lat, routeInfo.courierPos.lng], { icon: courierIcon }).addTo(layer)
      marker.on('click', () => {
        setSelectedOrderId(ord.id)
      })

      const trackingBtnHtml = isSafeHttpUrl(ord.courier?.trackingUrl)
        ? `<a href="${escapeHtml(ord.courier.trackingUrl)}" target="_blank" rel="noopener noreferrer" style="
            display: inline-block; margin-top: 6px; margin-right: 4px; padding: 4px 8px;
            border-radius: 6px; background: #0284c7; color: #fff;
            font-size: 10px; font-weight: 700; text-decoration: none;
          ">${escapeHtml(ui.popupTrackingBtn)}</a>`
        : ''

      const gmapsBtnHtml = isSafeHttpUrl(routeInfo.googleMapsUrl)
        ? `<a href="${escapeHtml(routeInfo.googleMapsUrl)}" target="_blank" rel="noopener noreferrer" style="
        display: inline-block; margin-top: 6px; padding: 4px 8px;
        border-radius: 6px; background: #059669; color: #fff;
        font-size: 10px; font-weight: 700; text-decoration: none;
      ">${escapeHtml(ui.googleMapsRouteBtn)}</a>`
        : ''

      const parsedPopupAddr = parseDeliveryAddress(ord.customer?.address, language)
      const buildingPopupHtml = parsedPopupAddr.buildingDetails.length > 0
        ? `<div style="font-size: 10px; color: #334155; margin-top: 2px;">${parsedPopupAddr.buildingDetails.map(b => `${escapeHtml(b.label)}: <b>${escapeHtml(b.value)}</b>`).join(' · ')}</div>`
        : ''
      const instrPopupHtml = parsedPopupAddr.instructions
        ? `<div style="font-size: 10px; background: #fef3c7; color: #92400e; padding: 3px 6px; border-radius: 5px; margin-top: 3px; font-weight: 600;">${escapeHtml(parsedPopupAddr.instructions)}</div>`
        : ''

      marker.bindPopup(`
        <div style="font-family: system-ui, sans-serif; min-width: 245px; line-height: 1.4;">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <span style="font-size: 13px; font-weight: 900; color: #0f172a;">${escapeHtml(ui.popupCheck)} ${safeDisplayNum}</span>
            <span style="font-size: 10px; font-weight: 800; padding: 1px 6px; border-radius: 99px; background: #f1f5f9; color: #334155;">
              ${escapeHtml((ord.courier?.company || ord.platform || '').toUpperCase())}
            </span>
          </div>
          <div style="font-size: 11px; color: #475569; margin-top: 3px;">
            <b>${escapeHtml(ui.popupPoint)}</b> ${escapeHtml(cleanRestaurantName(ord.restaurant_name, ord.brand_name))}
          </div>
          <div style="font-size: 11px; color: #475569;">
            <b>${escapeHtml(ui.popupCustomer)}</b> ${escapeHtml(maskCustomerName(ord.customer?.name || '') || '—')}
          </div>
          ${parsedPopupAddr.streetAddress ? `<div style="font-size: 11px; color: #64748b;">${escapeHtml(parsedPopupAddr.streetAddress)}</div>` : ''}
          ${buildingPopupHtml}
          ${instrPopupHtml}
          <div style="margin-top: 6px; padding: 5px 7px; border-radius: 7px; background: #f8fafc; border: 1px solid #e2e8f0;">
            <div style="display:flex; justify-content:space-between; font-size: 10px; font-weight: 800; color: #334155;">
              <span>${escapeHtml(ui.depTimeLabel)}: <b>${routeInfo.isDepEstimated && routeInfo.depTime !== '—' ? '~' : ''}${escapeHtml(routeInfo.depTime)}</b></span>
              <span style="color: ${routeInfo.isMissingClientAddress ? '#d97706' : '#059669'};">${routeInfo.isMissingClientAddress ? escapeHtml(language === 'ru' ? 'Без GPS клиента' : language === 'en' ? 'No client GPS' : 'Fără GPS client') : `${escapeHtml(routeInfo.distanceKm)} ${escapeHtml(ui.kmShort)} · ~${escapeHtml(routeInfo.driveMin)} ${escapeHtml(ui.minShort)} (${Number(routeInfo.progressPct) || 0}%)`}</span>
              <span>${escapeHtml(routeInfo.isDelivered ? ui.deliveredAtLabel : ui.estDeliveryLabel)}: <b>${escapeHtml(routeInfo.estArrTime)}</b></span>
            </div>
            <div style="height: 6px; border-radius: 99px; background: #e2e8f0; margin-top: 4px; overflow: hidden;">
              <div style="width: ${Number(routeInfo.progressPct) || 0}%; height: 100%; background: #10b981; border-radius: 99px;"></div>
            </div>
          </div>
          ${ord.courier?.awb ? `<div style="font-size: 11px; color: #059669; font-weight: 700; margin-top: 3px;">AWB: ${escapeHtml(ord.courier.awb)}</div>` : ''}
          <div style="font-size: 11px; color: #d97706; font-weight: 700;">${escapeHtml(ui.popupStatus)} ${escapeHtml(formatCourierStatusBadge(ord, ui))}</div>
          ${ord.courier?.deliveryFee ? `<div style="font-size: 11px; color: #475569;">${escapeHtml(ui.popupFee)} <b>${escapeHtml(ord.courier.deliveryFee)} RON</b></div>` : ''}
          <div>${trackingBtnHtml}${gmapsBtnHtml}</div>
        </div>
      `)
    })
  }, [filteredDeliveries, deliveryOrders, selectedOrderId, language, streetRoutes, leafletReady])

  const handleSelectOrderCard = (ord) => {
    if (selectedOrderId === ord.id) {
      setSelectedOrderId(null)
      if (leafletMapRef.current) {
        if (selectedCity !== 'all' && CITY_COORDS[selectedCity]) {
          const c = CITY_COORDS[selectedCity]
          leafletMapRef.current.flyTo([c.lat, c.lng], c.zoom, { duration: 0.5 })
        } else {
          leafletMapRef.current.flyTo([ROMANIA_CENTER.lat, ROMANIA_CENTER.lng], ROMANIA_CENTER.zoom, { duration: 0.5 })
        }
      }
      return
    }
    setSelectedOrderId(ord.id)
    fitSelectedOrderOnMap(ord, streetRoutes[ord.id], isMapFullscreen)
  }

  return (
    <div className="space-y-3">
      {/* Dark mode filter for OpenStreetMap tiles without affecting pins or popups */}
      <style>{`
        .couriers-map-dark .leaflet-tile-pane {
          filter: invert(100%) hue-rotate(180deg) brightness(95%) contrast(90%);
        }
      `}</style>

      {/* ─── 1. HEADER & LIVE SYNC BAR ─── */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
        <div>
          <h1 className="text-[18px] font-semibold tracking-[-0.02em] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {ui.title}
          </h1>
          <p className="text-[12px] text-[#515154] dark:text-[#AEAEB2] mt-0.5">
            {ui.subtitle}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[12px] text-[#6E6E73] dark:text-[#8E8E93] font-medium tabular-nums">
            {ui.updated} {lastUpdated.toLocaleTimeString('ro-RO', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
          </span>

          <button
            type="button"
            onClick={() => setIsAutoRefreshEnabled(!isAutoRefreshEnabled)}
            className="apple-btn-secondary tabular-nums"
          >
            <span className={`w-1.5 h-1.5 rounded-full ${isAutoRefreshEnabled ? 'bg-emerald-500' : 'bg-slate-400'}`}></span>
            {isAutoRefreshEnabled ? (
              <>
                <span>{language === 'ru' ? 'Авто (5м)' : 'Auto (5m)'}</span>
                <span className="text-[#6E6E73] dark:text-[#8E8E93] font-semibold text-[11px] tabular-nums">
                  <RefreshCountdown nextRefreshAt={nextRefreshAt} enabled={isAutoRefreshEnabled} language={language} />
                </span>
              </>
            ) : (
              ui.pausedLive
            )}
          </button>

          <button
            type="button"
            onClick={() => fetchData(false, true)}
            disabled={loading}
            className="apple-btn-secondary"
          >
            <RotateCw size={12} className={loading ? 'animate-spin text-[#0A7B5C]' : ''} />
            <span>{ui.refresh}</span>
          </button>
        </div>
      </div>

      {/* ─── 2. BARA DE FILTRE PE ORAȘ, BRAND, PUNCT DE LUCRU ȘI FLOTĂ (RESPONSIVE WRAP — ZERO OVERFLOW) ─── */}
      <div className={`px-3 py-2.5 rounded-2xl border transition-colors relative z-20 ${
        isDark ? 'bg-slate-900 border-white/[0.08]' : 'bg-white border-black/[0.06]'
      }`}>
        <div className="flex items-center gap-2 flex-wrap text-xs">
          {/* Selector Oraș */}
          <div className="flex items-center gap-1 shrink-0">
            <span className="text-slate-400 flex items-center shrink-0">
              <MapPin size={12} />
            </span>
            <select
              value={selectedCity}
              onChange={(e) => {
                setSelectedCity(e.target.value)
                setSelectedRestaurantId('all')
              }}
              disabled={availableCities.filter(c => c !== 'all').length === 1}
              className={`text-xs font-bold rounded-lg px-2.5 py-1 border transition-colors outline-none cursor-pointer ${
                isDark
                  ? 'bg-slate-800 border-slate-700 text-white hover:border-slate-600'
                  : 'bg-slate-50 border-slate-200 text-slate-800 hover:border-slate-300'
              }`}
            >
              {availableCities.filter(c => c !== 'all').length !== 1 && (
                <option value="all">{ui.allCities}</option>
              )}
              {availableCities.filter(c => c !== 'all').map(city => (
                <option key={city} value={city}>{getCityDisplayName(city)}</option>
              ))}
            </select>
          </div>

          {/* Selector Brand cu Avatare Oficiale */}
          <div ref={brandPickerRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => {
                if (availableBrands.length > 1) setIsBrandPickerOpen(!isBrandPickerOpen)
              }}
              className={`text-xs font-bold rounded-lg px-2.5 py-1 border transition-colors outline-none cursor-pointer flex items-center gap-1.5 select-none ${
                selectedBrand !== 'all'
                  ? isDark ? 'bg-slate-800 border-emerald-600 text-white' : 'bg-emerald-50/50 border-emerald-300 text-emerald-900'
                  : isDark
                    ? 'bg-slate-800 border-slate-700 text-white hover:border-slate-600'
                    : 'bg-slate-50 border-slate-200 text-slate-800 hover:border-slate-300'
              }`}
            >
              {selectedBrand !== 'all' ? (
                <BrandAvatar brand={selectedBrand} size={16} className="rounded-full shrink-0" />
              ) : (
                <Store size={12} className="text-slate-400" />
              )}
              <span>{selectedBrand !== 'all' ? selectedBrand : ui.allBrands}</span>
              {selectedBrand !== 'all' && availableBrands.length > 1 ? (
                <span
                  onClick={(e) => {
                    e.stopPropagation()
                    setSelectedBrand('all')
                    setSelectedRestaurantId('all')
                  }}
                  className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-400"
                >
                  <X size={11} />
                </span>
              ) : availableBrands.length > 1 ? (
                <ChevronDown size={11} className="text-slate-400" />
              ) : null}
            </button>

            {isBrandPickerOpen && availableBrands.length > 1 && (
              <div className={`absolute left-0 mt-1 z-50 w-56 rounded-xl shadow-2xl border overflow-hidden flex flex-col ${
                isDark ? 'bg-slate-900 border-slate-700 text-white' : 'bg-white border-slate-200 text-slate-900'
              }`}>
                <div className="p-1 space-y-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedBrand('all')
                      setSelectedRestaurantId('all')
                      setIsBrandPickerOpen(false)
                    }}
                    className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between ${
                      selectedBrand === 'all'
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 font-bold'
                        : isDark ? 'hover:bg-slate-800 text-slate-200' : 'hover:bg-slate-100 text-slate-800'
                    }`}
                  >
                    <span className="font-semibold">{ui.allBrands}</span>
                    <span className="text-[10px] tabular-nums text-slate-400">{brandCounts.all}</span>
                  </button>
                  {availableBrands.map(brandName => (
                    <button
                      key={brandName}
                      type="button"
                      onClick={() => {
                        setSelectedBrand(brandName)
                        setSelectedRestaurantId('all')
                        setIsBrandPickerOpen(false)
                      }}
                      className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between gap-2 ${
                        selectedBrand === brandName
                          ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 font-bold'
                          : isDark ? 'hover:bg-slate-800 text-slate-200' : 'hover:bg-slate-100 text-slate-800'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <BrandAvatar brand={brandName} size={20} className="rounded-full shrink-0" />
                        <span className="font-semibold">{brandName}</span>
                      </div>
                      <span className="text-[10px] tabular-nums text-slate-400">{brandCounts[brandName] || 0}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Selector Punct de Lucru */}
          <div ref={locationPickerRef} className="relative shrink-0">
            <select
              value={selectedRestaurantId}
              onChange={(e) => setSelectedRestaurantId(e.target.value)}
              className={`text-xs font-bold rounded-lg px-2.5 py-1 border transition-colors outline-none cursor-pointer max-w-[230px] ${
                isDark
                  ? 'bg-slate-800 border-slate-700 text-white hover:border-slate-600'
                  : 'bg-slate-50 border-slate-200 text-slate-800 hover:border-slate-300'
              }`}
            >
              <option value="all">{ui.allLocations} ({filteredRestaurantsForSelector.length})</option>
              {filteredRestaurantsForSelector.map(r => (
                <option key={r.id} value={r.id}>
                  {cleanRestaurantName(r.name, r.brand)} ({getCanonicalCity(r.city || r.name || '')})
                </option>
              ))}
            </select>
          </div>

          <div className="h-4 w-px bg-slate-200 dark:bg-slate-800 shrink-0 mx-0.5" />

          {/* Filtru Flotă Curieri — Apple Segmented Control (segmented-controls.md) */}
          <div role="group" className="apple-segmented shrink-0">
            {[
              { id: 'all', label: ui.allCouriers, count: stats.total },
              { id: 'glovo', label: 'Glovo', count: stats.glovo, plat: 'glovo' },
              { id: 'wolt', label: 'Wolt', count: stats.wolt, plat: 'wolt' },
              { id: 'bolt', label: 'Bolt Food', count: stats.bolt, plat: 'bolt' }
            ].map(fl => {
              const active = selectedFleet === fl.id
              return (
                <button
                  key={fl.id}
                  type="button"
                  onClick={() => setSelectedFleet(active && fl.id !== 'all' ? 'all' : fl.id)}
                  className={`apple-segment !h-[26px] !px-2.5 !text-[11px] ${active ? 'apple-segment-active' : ''}`}
                >
                  {fl.plat && <PlatformLogo platform={fl.plat} size={13} />}
                  <span>{fl.label}</span>
                  <span className="text-[10px] tabular-nums text-[#6E6E73] dark:text-[#8E8E93]">
                    {fl.count}
                  </span>
                </button>
              )
            })}
          </div>

          {(selectedCity !== 'all' || selectedBrand !== 'all' || selectedRestaurantId !== 'all' || selectedFleet !== 'all' || selectedStatusTab !== 'all' || searchQuery) && (
            <button
              type="button"
              onClick={() => {
                setSelectedCity('all')
                setSelectedBrand('all')
                setSelectedRestaurantId('all')
                setSelectedFleet('all')
                setSelectedStatusTab('all')
                setSearchQuery('')
              }}
              className="apple-btn-secondary !h-[30px] !px-2.5 !text-[11px] !text-rose-600 dark:!text-rose-400"
            >
              <X size={11} /> {ui.reset}
            </button>
          )}
        </div>
      </div>

      {/* ─── 3. FILTRE STATUS CURIER — Apple Segmented Control & Căutare ─── */}
      <div className="flex items-center justify-between gap-2 flex-wrap pb-0.5">
        <div role="group" className="apple-segmented max-w-full overflow-x-auto">
          {[
            { id: 'all', label: ui.tabAll, count: stats.total },
            { id: 'tracking', label: ui.tabTracking, count: stats.tracking },
            { id: 'at_restaurant', label: ui.tabAtRest, count: stats.at_restaurant },
            { id: 'on_way', label: ui.tabOnWay, count: stats.on_way },
            { id: 'at_customer', label: ui.tabAtCustomer, count: stats.at_customer },
            { id: 'delivered', label: ui.tabDelivered, count: stats.delivered },
            { id: 'suboptimal', label: ui.tabSuboptimal, count: stats.suboptimal, isAlert: true }
          ].map(tab => {
            const active = selectedStatusTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSelectedStatusTab(tab.id)}
                className={`apple-segment !h-[26px] !px-2.5 !text-[11px] ${
                  active ? 'apple-segment-active' : ''
                } ${tab.isAlert && tab.count > 0 && !active ? '!text-rose-600 dark:!text-rose-400' : ''}`}
              >
                {tab.isAlert && <ShieldAlert size={12} className="text-rose-600 dark:text-rose-400" />}
                <span>{tab.label}</span>
                <span className={`text-[10px] tabular-nums ${
                  tab.isAlert && tab.count > 0
                    ? 'text-rose-600 dark:text-rose-400 font-semibold'
                    : 'text-[#6E6E73] dark:text-[#8E8E93]'
                }`}>
                  {tab.count}
                </span>
              </button>
            )
          })}
        </div>

        {/* Căutare rapidă pe același rând (fără buton Fullscreen duplicat — controlul unic stă în capsula Liquid Glass de pe hartă) */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="relative w-56 shrink-0">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" size={13} />
            <input
              type="text"
              placeholder={ui.searchPlaceholder}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className={`w-full pl-8 pr-7 h-8 text-[11.5px] font-medium rounded-full border outline-none ${
                isDark
                  ? 'bg-white/[0.06] border-white/12 text-white placeholder-slate-500 focus:border-[#10B981]'
                  : 'bg-[#F5F6F9] border-black/[0.08] text-slate-900 placeholder-slate-400 focus:bg-white focus:border-[#047857]'
              }`}
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ─── 4. SPLIT VIEW ADAPTAT LAPTOP: HARTA INTERACTIVĂ + LISTA CURIERI LIVE ─── */}
      {isMapFullscreen && (
        <div
          className="fixed inset-0 z-[9985] apple-sheet-backdrop"
          onClick={() => setIsMapFullscreen(false)}
        />
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        {/* Harta Leaflet */}
        <div
          style={
            isMapFullscreen
              ? {
                  position: 'fixed',
                  top: '12px',
                  left: '12px',
                  right: '12px',
                  bottom: '12px',
                  width: 'calc(100vw - 24px)',
                  height: 'calc(100vh - 24px)',
                  zIndex: 9995
                }
              : undefined
          }
          className={`${
            isMapFullscreen
              ? 'fixed inset-3 z-[9995] shadow-2xl'
              : 'relative lg:col-span-8 3xl:col-span-9 h-[calc(100vh-195px)] min-h-[440px] max-h-[1400px]'
          } rounded-2xl border overflow-hidden flex flex-col ${
            isDark ? 'bg-slate-900 border-slate-800 couriers-map-dark' : 'bg-white border-slate-200 shadow-xs'
          }`}
        >
          <div ref={mapContainerRef} className="w-full flex-1 min-h-0 z-10" />

          {/* HUD Meteo Liquid Glass stânga-sus — mereu vizibil când butonul „Meteo / Погода” e activ (pe comandă selectată, oraș selectat, zoom stradal sau rezumat țară) */}
          {showWeatherOnMap && Array.isArray(weatherCities) && weatherCities.length > 0 && (() => {
            const accessibleCities = weatherCities.filter(c =>
              c.temp !== null && (typeof canAccessCity !== 'function' || canAccessCity(c.key))
            )
            if (accessibleCities.length === 0) return null

            let focusedCity = null
            if (selectedOrderId) {
              const selOrd = filteredDeliveries.find(o => o.id === selectedOrderId) || deliveryOrders.find(o => o.id === selectedOrderId)
              const ordCityCanon = getCanonicalCity(selOrd?.cityCanon || selOrd?.restaurant_city || selOrd?.restaurant_name || '')
              focusedCity = accessibleCities.find(c => c.key === ordCityCanon)
                || accessibleCities.find(c => ordCityCanon && (ordCityCanon.includes(c.key) || c.key.includes(ordCityCanon)))
                || null
            }
            if (!focusedCity && selectedCity !== 'all') {
              focusedCity = accessibleCities.find(c => c.key === selectedCity) || null
            }
            if (!focusedCity && mapZoomLevel >= 9 && mapCenter) {
              let best = null
              let bestDist = Infinity
              for (const c of accessibleCities) {
                const d = Math.hypot(c.lat - mapCenter.lat, (c.lng - mapCenter.lng) * 0.72)
                if (d < bestDist) {
                  bestDist = d
                  best = c
                }
              }
              focusedCity = best
            }

            if (focusedCity) {
              const condText = focusedCity.conditionLabel?.[language] || focusedCity.conditionLabel?.ro || ''
              const isSevere = focusedCity.severity === 'severe'
              const isRain = focusedCity.severity === 'rain'
              return (
                <div className={`absolute top-3 left-14 z-20 max-w-[260px] px-3 py-1.5 rounded-2xl apple-glass-toolbar flex items-center gap-2.5 text-xs ${
                  isSevere ? 'ring-1 ring-rose-500/45' : isRain ? 'ring-1 ring-sky-500/40' : ''
                }`}>
                  <WeatherIcon type={focusedCity.icon} size={18} />
                  <div className="leading-tight min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-bold text-slate-900 dark:text-white truncate">{focusedCity.label}</span>
                      <span className={`font-bold tabular-nums shrink-0 ${
                        isSevere ? 'text-rose-600 dark:text-rose-300' : isRain ? 'text-sky-600 dark:text-sky-300' : 'text-[#047857] dark:text-[#34D399]'
                      }`}>
                        {focusedCity.temp}°C
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-[10.5px] text-slate-600 dark:text-slate-300 tabular-nums flex-wrap">
                      <span>{condText}</span>
                      {focusedCity.precip > 0 && (
                        <span className="inline-flex items-center gap-0.5 text-sky-600 dark:text-sky-300 font-semibold">
                          <Droplets size={10} /> {focusedCity.precip} mm
                        </span>
                      )}
                      <span className="inline-flex items-center gap-0.5">
                        <Wind size={10} /> {focusedCity.wind} km/h
                      </span>
                    </div>
                  </div>
                </div>
              )
            }

            // Zoom-out pe toată țara: rezumat compact rețea + pini meteo direct pe orașe
            const temps = accessibleCities.map(c => c.temp)
            const minT = Math.min(...temps)
            const maxT = Math.max(...temps)
            const wetCount = accessibleCities.filter(c => c.severity === 'severe' || c.severity === 'rain').length
            const severeCount = accessibleCities.filter(c => c.severity === 'severe').length
            return (
              <div className="absolute top-3 left-14 z-20 px-3 py-1.5 rounded-2xl apple-glass-toolbar flex items-center gap-2 text-[11.5px]">
                <CloudSun size={15} className="text-[#047857] dark:text-[#34D399] shrink-0" />
                <span className="font-bold tabular-nums text-slate-900 dark:text-white">
                  {minT}°…{maxT}°C
                </span>
                {wetCount > 0 && (
                  <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold tabular-nums ${
                    severeCount > 0
                      ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                      : 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                  }`}>
                    <Droplets size={10} />
                    {wetCount} {language === 'ru' ? 'осадки' : language === 'en' ? 'wet' : 'ploaie/ninsoare'}
                  </span>
                )}
              </div>
            )
          })()}

          {/* Controale Flotante Liquid Glass Dreapta-Sus pe Hartă */}
          <div className="absolute top-3 right-3 z-20 flex items-center gap-2 flex-wrap justify-end">
            {selectedOrderId && (() => {
              const selOrd = filteredDeliveries.find(o => o.id === selectedOrderId) || deliveryOrders.find(o => o.id === selectedOrderId)
              if (!selOrd) return null
              const selRouteInfo = computeOrderRouteAndTimeline(selOrd, streetRoutes[selOrd.id], language)
              return (
                <div className="px-3 py-1.5 rounded-full apple-glass-toolbar text-xs flex items-center gap-2">
                  <span className="font-medium text-slate-500 dark:text-slate-300">
                    {ui.selectedOrderBadge}
                  </span>
                  <span className="font-bold text-[#047857] dark:text-[#34D399] tabular-nums">
                    {getCleanOrderNumber(selOrd)}
                  </span>
                  <span className="hidden sm:inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-300 border-l border-black/10 dark:border-white/15 pl-2">
                    <span>{cleanRestaurantName(selOrd.restaurant_name, selOrd.brand_name)}</span>
                    {selRouteInfo.isMissingClientAddress ? (
                      <span className="text-amber-600 dark:text-amber-400">
                        · {language === 'ru' ? 'Без GPS клиента (платформа скрывает адрес)' : language === 'en' ? 'No client GPS (address hidden by platform)' : 'Fără GPS client (platforma nu trimite adresa)'}
                      </span>
                    ) : (
                      <span className="text-emerald-600 dark:text-emerald-400">· {selRouteInfo.distanceKm} {ui.kmShort} (~{selRouteInfo.driveMin} {ui.minShort})</span>
                    )}
                  </span>
                  <button
                    onClick={() => {
                      setSelectedOrderId(null)
                      if (leafletMapRef.current) {
                        if (selectedCity !== 'all' && CITY_COORDS[selectedCity]) {
                          const c = CITY_COORDS[selectedCity]
                          leafletMapRef.current.flyTo([c.lat, c.lng], c.zoom, { duration: 0.5 })
                        } else {
                          leafletMapRef.current.flyTo([ROMANIA_CENTER.lat, ROMANIA_CENTER.lng], ROMANIA_CENTER.zoom, { duration: 0.5 })
                        }
                      }
                    }}
                    className="apple-btn-primary !h-6 !px-2.5 !text-[11px]"
                  >
                    <X size={11} />
                    <span>{ui.showAllOrdersBtn} ({filteredDeliveries.length})</span>
                  </button>
                </div>
              )
            })()}

            <div className="flex items-center gap-1 p-1 rounded-full apple-glass-toolbar">
              <button
                type="button"
                onClick={() => setShowWeatherOnMap(prev => !prev)}
                aria-pressed={showWeatherOnMap}
                title={language === 'ru' ? 'Погода по городам на карте' : language === 'en' ? 'City Weather on Map' : 'Vremea pe Orașe pe Hartă'}
                className={`h-7 px-2.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  showWeatherOnMap
                    ? 'bg-[#047857] hover:bg-[#065f46] text-white dark:bg-[#10B981] dark:text-slate-950 shadow-xs'
                    : isDark
                      ? 'hover:bg-white/12 text-slate-100'
                      : 'hover:bg-black/[0.06] text-slate-800'
                }`}
              >
                <CloudSun size={13} />
                <span>{language === 'ru' ? 'Погода' : language === 'en' ? 'Weather' : 'Meteo'}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowTrafficLayer(prev => !prev)}
                aria-pressed={showTrafficLayer}
                title={language === 'ru' ? 'Пробки на дорогах Live (Google Traffic)' : language === 'en' ? 'Live Road Traffic (Google Traffic)' : 'Trafic Rutier Live (Google Traffic)'}
                className={`h-7 px-2.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  showTrafficLayer
                    ? 'bg-amber-600 hover:bg-amber-700 text-white shadow-xs'
                    : isDark
                      ? 'hover:bg-white/12 text-slate-100'
                      : 'hover:bg-black/[0.06] text-slate-800'
                }`}
              >
                <Car size={13} />
                <span>{language === 'ru' ? 'Пробки' : language === 'en' ? 'Traffic' : 'Trafic'}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowRainRadar(prev => !prev)}
                aria-pressed={showRainRadar}
                title={language === 'ru' ? 'Радар осадков Live (RainViewer)' : language === 'en' ? 'Live Rain Radar (RainViewer)' : 'Radar Ploaie Live (RainViewer)'}
                className={`h-7 px-2.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  showRainRadar
                    ? 'bg-sky-600 hover:bg-sky-700 text-white shadow-xs'
                    : isDark
                      ? 'hover:bg-white/12 text-slate-100'
                      : 'hover:bg-black/[0.06] text-slate-800'
                }`}
              >
                <CloudRain size={13} className={rainRadarLoading ? 'animate-pulse' : ''} />
                <span>{language === 'ru' ? 'Радар осадков' : language === 'en' ? 'Rain Radar' : 'Radar Ploaie'}</span>
                {showRainRadar && rainRadarTime && (
                  <span className="text-[10px] opacity-90 tabular-nums">{rainRadarTime}</span>
                )}
              </button>

              <button
                type="button"
                onClick={recenterMainMap}
                title={language === 'ru' ? 'Центрировать карту' : language === 'en' ? 'Recenter Map' : 'Recentrează Harta'}
                aria-label="Recenter map"
                className={`w-7 h-7 rounded-full flex items-center justify-center cursor-pointer transition-colors ${
                  isDark ? 'hover:bg-white/12 text-slate-100' : 'hover:bg-black/[0.06] text-slate-700'
                }`}
              >
                <LocateFixed size={14} />
              </button>

              <button
                type="button"
                onClick={() => setIsMapFullscreen(prev => !prev)}
                title={isMapFullscreen ? (language === 'ru' ? 'Свернуть карту (ESC)' : language === 'en' ? 'Exit Fullscreen (ESC)' : 'Ieșire Fullscreen (ESC)') : 'Fullscreen'}
                className={`h-7 px-2.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                  isMapFullscreen
                    ? 'bg-rose-500 hover:bg-rose-600 text-white'
                    : isDark
                      ? 'hover:bg-white/12 text-slate-100'
                      : 'hover:bg-black/[0.06] text-slate-800'
                }`}
              >
                {isMapFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                <span>{isMapFullscreen ? (language === 'ru' ? 'Закрыть' : language === 'en' ? 'Close' : 'Închide') : 'Fullscreen'}</span>
              </button>
            </div>
          </div>

          {/* Legendă Liquid Glass flotantă pe hartă */}
          <div className="absolute bottom-2.5 left-2.5 right-2.5 sm:right-auto z-20 px-3 py-1.5 rounded-full apple-glass-toolbar text-[10.5px] flex flex-wrap items-center gap-2.5">
            <span className="flex items-center gap-1 font-medium">
              <Store size={11} className="text-emerald-500" /> {ui.legendStore}
            </span>
            <span className="flex items-center gap-1 font-medium">
              <Bike size={12} className="text-[#047857] dark:text-[#34D399]" /> {ui.courierWord}
            </span>
            <span className="flex items-center gap-1 font-medium">
              <MapPin size={11} className="text-sky-500" /> {language === 'ru' ? 'Клиент' : 'Client'}
            </span>
            <span className="h-3 w-px bg-black/15 dark:bg-white/15 hidden sm:inline-block" />
            <span className="flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
              <span className="w-4 h-1 rounded-full bg-emerald-500 inline-block"></span>
              <span>{ui.legendDoneRoute}</span>
            </span>
            <span className="flex items-center gap-1 font-medium text-rose-600 dark:text-rose-400">
              <span
                className="w-4 h-0 inline-block"
                style={{ borderTop: '2.5px dashed #ef4444' }}
              ></span>
              <span>{ui.legendRemRoute}</span>
            </span>
            <span className="h-3 w-px bg-black/15 dark:bg-white/15 hidden sm:inline-block" />
            <span className="flex items-center gap-1 font-medium">
              <span className="w-2 h-2 rounded-full bg-amber-500 inline-block"></span> {ui.legendAtRest}
            </span>
            <span className="flex items-center gap-1 font-medium">
              <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block"></span> {ui.legendOnWay}
            </span>
            <span className="flex items-center gap-1 font-medium">
              <span className="w-2 h-2 rounded-full bg-sky-500 inline-block"></span> {ui.legendAtCust}
            </span>
            {showTrafficLayer && (
              <>
                <span className="h-3 w-px bg-black/15 dark:bg-white/15 hidden sm:inline-block" />
                <span className="flex items-center gap-1.5 font-semibold text-amber-700 dark:text-amber-300">
                  <Car size={11} />
                  <span>{language === 'ru' ? 'Пробки:' : language === 'en' ? 'Traffic:' : 'Trafic:'}</span>
                  <span
                    className="w-10 h-1.5 rounded-full inline-block"
                    style={{ background: 'linear-gradient(90deg, #22c55e 0%, #f59e0b 50%, #ef4444 85%, #991b1b 100%)' }}
                  />
                </span>
              </>
            )}
            {showRainRadar && (
              <>
                <span className="h-3 w-px bg-black/15 dark:bg-white/15 hidden sm:inline-block" />
                <span className="flex items-center gap-1.5 font-semibold text-sky-700 dark:text-sky-300">
                  <CloudRain size={11} />
                  <span>{language === 'ru' ? 'Осадки:' : language === 'en' ? 'Rain:' : 'Ploaie:'}</span>
                  <span
                    className="w-10 h-1.5 rounded-full inline-block"
                    style={{ background: 'linear-gradient(90deg, #38bdf8 0%, #22c55e 40%, #f59e0b 75%, #ef4444 100%)' }}
                  />
                </span>
              </>
            )}
          </div>
        </div>

        {/* Panou lateral adaptat exact la înălțimea hărții pe laptop */}
        <div className={`lg:col-span-4 3xl:col-span-3 rounded-2xl border flex flex-col h-[calc(100vh-195px)] min-h-[440px] max-h-[1400px] overflow-hidden ${
          isDark ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200 shadow-xs'
        }`}>
          <div className={`px-3.5 py-2.5 border-b flex items-center justify-between ${
            isDark ? 'border-slate-800 bg-slate-800/40' : 'border-slate-100 bg-slate-50'
          }`}>
            <div className="flex items-center gap-2 font-bold text-xs">
              <Bike size={15} className="text-emerald-500" />
              <span>{ui.panelTitle}</span>
            </div>
            <span className="px-2 py-0.5 rounded-full text-[10px] tabular-nums font-black bg-emerald-500/10 text-emerald-500 border border-emerald-500/20">
              {filteredDeliveries.length} {ui.deliveriesCount}
            </span>
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 space-y-2 custom-scrollbar">
            {filteredDeliveries.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-400">
                {ui.noDeliveries}
              </div>
            ) : (
              <>
              {filteredDeliveries.slice(0, visibleSidebarLimit).map(ord => {
                const isSelected = selectedOrderId === ord.id
                const displayNum = getCleanOrderNumber(ord)
                const statusBadge = formatCourierStatusBadge(ord, ui)
                const routeInfo = computeOrderRouteAndTimeline(ord, streetRoutes[ord.id], language)
                const progressColorClass = ord.courierPhase === 'at_customer'
                  ? 'bg-sky-500'
                  : ord.courierPhase === 'on_way'
                    ? 'bg-emerald-500'
                    : ord.courierPhase === 'at_restaurant'
                      ? 'bg-amber-500'
                      : 'bg-emerald-600'

                return (
                  <div
                    key={ord.id}
                    onClick={() => handleSelectOrderCard(ord)}
                    className={`p-3 rounded-xl border transition-all cursor-pointer ${
                      isSelected
                        ? 'border-emerald-500 bg-emerald-500/5 ring-1 ring-emerald-500/30'
                        : isDark
                          ? 'border-slate-800 bg-slate-800/40 hover:bg-slate-800/80'
                          : 'border-slate-200/80 bg-slate-50/60 hover:bg-slate-100/80'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <PlatformLogo platform={ord.courier?.company?.toLowerCase() || ord.platform} size={18} />
                        <span className="tabular-nums font-black text-xs text-slate-900 dark:text-white">
                          {displayNum}
                        </span>
                        <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                          {cleanRestaurantName(ord.restaurant_name, ord.brand_name)}
                        </span>
                      </div>

                      <span className={`px-2 py-0.5 rounded-full text-[9px] font-extrabold uppercase tracking-wide shrink-0 ${
                        ord.courierPhase === 'at_customer'
                          ? 'bg-sky-500/15 text-sky-700 dark:text-sky-400 border border-sky-500/30'
                          : ord.courierPhase === 'on_way'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30'
                            : ord.courierPhase === 'at_restaurant'
                              ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30'
                              : 'bg-slate-500/15 text-slate-600 dark:text-slate-400 border border-slate-500/30'
                      }`}>
                        {statusBadge}
                      </span>
                    </div>

                    {/* Client & Adresă (mascat GDPR implicit; Admin poate debloca la click) */}
                    {(() => {
                      const rawCardName = ord.customer?.name || ''
                      const isCardRevealed = isAdmin && unmaskedOrderIds.has(ord.id)
                      const shownCardName = rawCardName ? (isCardRevealed ? rawCardName : maskCustomerName(rawCardName)) : '—'
                      const canRevealCard = isAdmin && isPersonalCustomerName(rawCardName)
                      return (
                    <div className="mt-1.5 text-xs text-slate-700 dark:text-slate-300 font-semibold flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1 min-w-0">
                        <button
                          type="button"
                          onClick={(e) => openCustomerDossier(ord, e)}
                          className="truncate text-left hover:text-sky-500 dark:hover:text-sky-400 hover:underline flex items-center gap-1 cursor-pointer min-w-0"
                          title={language === 'ru' ? 'Открыть досье клиента в базе' : language === 'en' ? 'Open customer dossier in CRM' : 'Deschide dosarul clientului în baza de date'}
                        >
                          <User size={11} className="text-sky-500 shrink-0" />
                          <span className="truncate">{shownCardName}</span>
                        </button>
                        {canRevealCard && (
                          <button
                            type="button"
                            onClick={(e) => toggleUnmaskOrder(ord.id, e)}
                            className={`p-0.5 rounded transition-colors cursor-pointer shrink-0 ${
                              isCardRevealed
                                ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'
                                : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                            }`}
                            aria-label={isCardRevealed ? 'Hide customer name' : 'Reveal customer name'}
                            title={isCardRevealed
                              ? (language === 'ru' ? 'Скрыть имя клиента (GDPR)' : language === 'en' ? 'Hide customer name (GDPR)' : 'Ascunde numele clientului (GDPR)')
                              : (language === 'ru' ? 'Показать имя клиента (Админ)' : language === 'en' ? 'Reveal customer name (Admin)' : 'Afișează numele clientului (Admin)')}
                          >
                            {isCardRevealed ? <EyeOff size={11} /> : <Eye size={11} />}
                          </button>
                        )}
                      </div>
                      <span className="tabular-nums font-bold text-emerald-600 dark:text-emerald-400 shrink-0">
                        {Number(ord.total_amount || 0).toFixed(2)} RON
                      </span>
                    </div>
                      )
                    })()}
                    {ord.customer?.address && (() => {
                      const parsedCardAddr = parseDeliveryAddress(ord.customer.address, language)
                      return (
                        <div className="mt-0.5 space-y-1">
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1 truncate" title={parsedCardAddr.streetAddress}>
                            <MapPin size={11} className="text-slate-400 shrink-0" />
                            <span className="truncate">{parsedCardAddr.streetAddress}</span>
                          </div>
                          {parsedCardAddr.buildingDetails.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {parsedCardAddr.buildingDetails.map((b, bIdx) => (
                                <span
                                  key={bIdx}
                                  className={`px-1.5 py-0.2 rounded text-[9px] font-semibold border ${
                                    isDark ? 'bg-slate-900 border-slate-700 text-slate-300' : 'bg-white border-slate-200 text-slate-600'
                                  }`}
                                >
                                  {b.label}: <b>{b.value}</b>
                                </span>
                              ))}
                            </div>
                          )}
                          {parsedCardAddr.instructions && (
                            <div className={`px-2 py-1 rounded-lg text-[10px] font-medium border truncate ${
                              isDark ? 'bg-amber-950/30 border-amber-800/50 text-amber-300' : 'bg-amber-50 border-amber-200 text-amber-800'
                            }`} title={parsedCardAddr.instructions}>
                              {parsedCardAddr.instructions}
                            </div>
                          )}
                        </div>
                      )
                    })()}

                    {/* STATUS BAR: Ora Plecare + Distanță/Timp Traseu Stradal + Procent + Ora Estimativă Livrare */}
                    <div className={`mt-2 px-2 py-1.5 rounded-xl border ${
                      isDark ? 'bg-slate-900/80 border-slate-800' : 'bg-white border-slate-200/80'
                    }`}>
                      <div className="flex items-center justify-between gap-1 text-[9.5px] font-bold whitespace-nowrap">
                        <span className="text-slate-500 dark:text-slate-400 inline-flex items-center gap-0.5 whitespace-nowrap shrink-0">
                          <Store size={10} className="text-amber-500 shrink-0" />
                          <span>{ui.depTimeLabel}:</span>
                          <b className="tabular-nums text-amber-500">
                            {routeInfo.isDepEstimated && routeInfo.depTime !== '—' ? `~${routeInfo.depTime}` : routeInfo.depTime}
                          </b>
                        </span>

                        <span className={`tabular-nums text-[9px] font-extrabold px-1.5 py-0.5 rounded-full border inline-flex items-center gap-0.5 whitespace-nowrap shrink-0 ${
                          routeInfo.isMissingClientAddress
                            ? 'text-amber-600 dark:text-amber-400 bg-amber-500/10 border-amber-500/20'
                            : 'text-emerald-500 bg-emerald-500/10 border-emerald-500/20'
                        }`}>
                          {routeInfo.isMissingClientAddress ? <MapPin size={9} className="shrink-0" /> : <Bike size={9} className="shrink-0" />}
                          <span className="whitespace-nowrap">
                            {routeInfo.isMissingClientAddress
                              ? (language === 'ru' ? 'Без GPS клиента' : language === 'en' ? 'No client GPS' : 'Fără GPS client')
                              : `${routeInfo.distanceKm}${ui.kmShort} · ~${routeInfo.driveMin}${ui.minShort}`}
                          </span>
                        </span>

                        <span className="text-slate-500 dark:text-slate-400 inline-flex items-center gap-0.5 whitespace-nowrap shrink-0">
                          <MapPin size={10} className="text-emerald-500 shrink-0" />
                          <span>{routeInfo.isDelivered ? ui.deliveredAtLabel : ui.estDeliveryLabel}:</span>
                          <b className="tabular-nums text-emerald-500">{routeInfo.estArrTime}</b>
                        </span>
                      </div>

                      {/* Bara vizuală de progres pe traseul stradal */}
                      <div className="mt-1.5 flex items-center gap-2">
                        <div className={`relative flex-1 h-2 rounded-full overflow-hidden ${
                          isDark ? 'bg-slate-800' : 'bg-slate-200'
                        }`}>
                          <div
                            className="h-full rounded-full transition-all duration-500 bg-emerald-500"
                            style={{ width: `${routeInfo.progressPct}%` }}
                          />
                        </div>
                        <span className="tabular-nums text-[10px] font-black text-emerald-600 dark:text-emerald-400 w-8 text-right shrink-0">
                          {routeInfo.progressPct}%
                        </span>
                      </div>

                      {/* Audit Eficiență Traseu & Timp Curier (Optim vs. Realizat) — Clickabil doar când platforma transmite GPS/adresă */}
                      {ord.courierPhase !== 'at_restaurant' && routeInfo.isMissingClientAddress && (
                        <div className={`mt-1.5 pt-1.5 border-t flex items-center justify-between gap-1 text-[10px] font-medium ${
                          isDark ? 'border-slate-800 text-slate-400' : 'border-slate-100 text-slate-500'
                        }`}>
                          <span className="inline-flex items-center gap-1 truncate">
                            <MapPin size={10} className="text-amber-500 shrink-0" />
                            <span className="truncate">
                              {(() => {
                                const pLow = String(ord.platform || ord.courier?.company || '').toLowerCase()
                                const prov = pLow.includes('bolt') ? 'Bolt Food' : pLow.includes('glovo') ? 'Glovo' : pLow.includes('wolt') ? 'Wolt' : (language === 'ru' ? 'Этот провайдер' : language === 'en' ? 'This provider' : 'Acest provider')
                                return language === 'ru'
                                  ? `${prov} не предоставляет адрес клиента (GDPR)`
                                  : language === 'en'
                                    ? `${prov} does not provide customer address (GDPR)`
                                    : `${prov} nu oferă adresa clientului (GDPR)`
                              })()}
                            </span>
                          </span>
                        </div>
                      )}
                      {ord.courierPhase !== 'at_restaurant' && !routeInfo.isMissingClientAddress && (
                        <div className="relative">
                          <div
                            onClick={(e) => {
                              e.stopPropagation()
                              setActiveAuditPopupId(prev => prev === ord.id ? null : ord.id)
                            }}
                            title={
                              language === 'ru'
                                ? 'Нажмите, чтобы увидеть подробности отклонения'
                                : language === 'en'
                                  ? 'Click to view delay / route deviation details'
                                  : 'Click pentru a vedea detaliile întârzierii / abaterii'
                            }
                            className={`mt-1.5 pt-1.5 border-t flex items-center justify-between gap-1 text-[10px] font-bold whitespace-nowrap cursor-pointer select-none group ${
                              isDark ? 'border-slate-800' : 'border-slate-100'
                            }`}
                          >
                            <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md font-extrabold transition-all ${
                              routeInfo.auditStatus === 'suboptimal'
                                ? 'bg-rose-500/15 hover:bg-rose-500/25 text-rose-500 border border-rose-500/30'
                                : routeInfo.auditStatus === 'minor_detour'
                                  ? 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-500 border border-amber-500/30'
                                  : 'bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-500 border border-emerald-500/20'
                            }`}>
                              {routeInfo.auditStatus === 'suboptimal' ? (
                                <ShieldAlert size={10} className="shrink-0" />
                              ) : routeInfo.auditStatus === 'minor_detour' ? (
                                <AlertTriangle size={10} className="shrink-0" />
                              ) : (
                                <CheckCircle2 size={10} className="shrink-0" />
                              )}
                              <span>
                                {routeInfo.auditStatus === 'suboptimal'
                                  ? (language === 'ru'
                                    ? `Задержка курьера +${routeInfo.extraCourierMin}м`
                                    : language === 'en'
                                      ? `Courier delay +${routeInfo.extraCourierMin}m`
                                      : `Întârziere curier +${routeInfo.extraCourierMin}m`)
                                  : routeInfo.auditStatus === 'minor_detour'
                                    ? (language === 'ru'
                                      ? `Отклонение +${routeInfo.extraCourierMin}м`
                                      : language === 'en'
                                        ? `Detour +${routeInfo.extraCourierMin}m`
                                        : `Abatere +${routeInfo.extraCourierMin}m`)
                                    : (language === 'ru'
                                      ? `Оптимально (${routeInfo.efficiencyPct}%)`
                                      : language === 'en'
                                        ? `Optimal (${routeInfo.efficiencyPct}%)`
                                        : `Traseu Optim (${routeInfo.efficiencyPct}%)`)}
                              </span>
                              <ChevronDown
                                size={10}
                                className={`shrink-0 transition-transform ${activeAuditPopupId === ord.id ? 'rotate-180' : ''}`}
                              />
                            </span>

                            {routeInfo.extraCourierMin > 0 && (
                              <span className="tabular-nums text-[9.5px] text-slate-500 dark:text-slate-400">
                                <b className={routeInfo.auditStatus === 'suboptimal' ? 'text-rose-500 underline decoration-dotted' : 'text-amber-500 underline decoration-dotted'}>
                                  ~{routeInfo.actualKm}{ui.kmShort} · {routeInfo.actualCourierMin}{ui.minShort}
                                </b>
                              </span>
                            )}
                          </div>

                          {/* POP-UP MIC EXPLICATIV LA CLICK PE ALERTA ROȘIE / GALBENĂ */}
                          {activeAuditPopupId === ord.id && (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              className={`mt-1.5 p-2.5 rounded-xl border text-[10.5px] leading-snug shadow-lg animate-in fade-in duration-150 ${
                                routeInfo.auditStatus === 'suboptimal'
                                  ? (isDark ? 'bg-rose-950/90 border-rose-500/40 text-rose-100' : 'bg-rose-50 border-rose-200 text-rose-950')
                                  : routeInfo.auditStatus === 'minor_detour'
                                    ? (isDark ? 'bg-amber-950/90 border-amber-500/40 text-amber-100' : 'bg-amber-50 border-amber-200 text-amber-950')
                                    : (isDark ? 'bg-emerald-950/90 border-emerald-500/40 text-emerald-100' : 'bg-emerald-50 border-emerald-200 text-emerald-950')
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-current/15 font-extrabold">
                                <span className="flex items-center gap-1">
                                  <ShieldAlert size={12} className="shrink-0" />
                                  <span>
                                    {language === 'ru'
                                      ? 'Детали проверки маршрута курьера'
                                      : language === 'en'
                                        ? 'Courier Route Audit Breakdown'
                                        : 'Ce nu a fost în regulă pe traseu:'}
                                  </span>
                                </span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setActiveAuditPopupId(null)
                                  }}
                                  className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
                                >
                                  <X size={11} />
                                </button>
                              </div>

                              <div className="grid grid-cols-2 gap-1.5 tabular-nums text-[10px] mb-1.5">
                                <div className={`p-1.5 rounded-lg border ${isDark ? 'bg-slate-900/80 border-slate-800 text-slate-200' : 'bg-white/90 border-slate-200 text-slate-800'}`}>
                                  <div className="text-[9px] font-sans font-bold text-slate-400">
                                    {language === 'ru' ? 'Оптимальный маршрут:' : language === 'en' ? 'Optimal Route:' : 'Traseu Optim (Direct):'}
                                  </div>
                                  <div className="font-extrabold text-emerald-500">
                                    {routeInfo.distanceKm} {ui.kmShort} · ~{routeInfo.driveMin} {ui.minShort}
                                  </div>
                                </div>
                                <div className={`p-1.5 rounded-lg border ${isDark ? 'bg-slate-900/80 border-slate-800 text-slate-200' : 'bg-white/90 border-slate-200 text-slate-800'}`}>
                                  <div className="text-[9px] font-sans font-bold text-slate-400">
                                    {language === 'ru' ? 'Фактически курьер:' : language === 'en' ? 'Actual Courier:' : 'Realizat de Curier:'}
                                  </div>
                                  <div className={`font-extrabold ${routeInfo.auditStatus === 'suboptimal' ? 'text-rose-500' : 'text-amber-500'}`}>
                                    {routeInfo.actualCourierMin !== null
                                      ? `${routeInfo.actualKm} ${ui.kmShort} · ${routeInfo.actualCourierMin} ${ui.minShort}`
                                      : `${routeInfo.actualKm} ${ui.kmShort} · —`}
                                  </div>
                                </div>
                              </div>

                              <div className="space-y-1 text-[10px]">
                                <div className="flex items-center justify-between font-bold">
                                  <span>{language === 'ru' ? 'Потеря времени / Крюк:' : language === 'en' ? 'Time lost / Detour:' : 'Timp pierdut / Ocolire:'}</span>
                                  <span className="tabular-nums font-black text-rose-500">
                                    +{routeInfo.extraCourierMin} {ui.minShort} ({routeInfo.extraKm > 0 ? `+${routeInfo.extraKm} ${ui.kmShort} · ` : ''}{routeInfo.efficiencyPct}%)
                                  </span>
                                </div>
                                <p className="opacity-90 font-medium pt-0.5">
                                  {routeInfo.auditStatus === 'suboptimal'
                                    ? (language === 'ru'
                                      ? `Курьер ехал ${routeInfo.actualCourierMin} мин вместо расчетных ~${routeInfo.driveMin} мин (выезд ${routeInfo.depTime} → доставка ${routeInfo.estArrTime}). Вероятная причина: параллельная доставка другого заказа (мульти-заказ), лишняя остановка или отклонение от маршрута.`
                                      : language === 'en'
                                        ? `Courier took ${routeInfo.actualCourierMin} min instead of the optimal ~${routeInfo.driveMin} min (left ${routeInfo.depTime} → delivered ${routeInfo.estArrTime}). Likely cause: multi-order delivery along the way, extra stop, or route detour.`
                                        : `Curierul a parcurs traseul în ${routeInfo.actualCourierMin} min în loc de ~${routeInfo.driveMin} min (plecare ${routeInfo.depTime} → livrare ${routeInfo.estArrTime}). Cauză probabilă: livrare paralelă a altei comenzi (multi-order), oprire suplimentară sau ocolire traseu.`)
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
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* AWB, Taxă livrare & Butoane */}
                    <div className="mt-2 pt-2 border-t border-slate-200/60 dark:border-slate-700/60 flex items-center justify-between gap-2 whitespace-nowrap">
                      <div className="text-[10px] tabular-nums text-slate-500 dark:text-slate-400 truncate">
                        {ord.courier?.awb ? (
                          <span>AWB: <b className="text-emerald-500">{ord.courier.awb}</b></span>
                        ) : (
                          <span>{ui.fleetLabel} <b>{(ord.courier?.company || ord.platform || '').toUpperCase()}</b></span>
                        )}
                        {ord.courier?.deliveryFee && (
                          <span className="ml-2">• {ui.deliveryFeeShort} <b>{ord.courier.deliveryFee} RON</b></span>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <a
                          href={routeInfo.googleMapsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 text-[10px] font-extrabold transition-colors"
                          title={ui.googleMapsRouteBtn}
                        >
                          <MapPin size={10} />
                          <span>Maps</span>
                          <ExternalLink size={10} />
                        </a>
                        {ord.courier?.trackingUrl && (
                          <a
                            href={ord.courier.trackingUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 text-sky-500 border border-sky-500/30 text-[10px] font-extrabold transition-colors"
                          >
                            <span>{ui.trackingLiveBtn}</span>
                            <ExternalLink size={10} />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            setModalOrder(ord)
                          }}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-200/70 hover:bg-slate-300 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[10px] font-bold cursor-pointer"
                        >
                          <Eye size={10} />
                          <span>{ui.checkBtn}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })}
              {filteredDeliveries.length > visibleSidebarLimit && (
                <button
                  type="button"
                  onClick={() => setVisibleSidebarLimit(n => n + 40)}
                  className="w-full py-2 rounded-xl border border-black/[0.08] dark:border-white/[0.1] bg-black/[0.025] dark:bg-white/[0.04] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] text-xs font-bold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                >
                  {language === 'ru'
                    ? `Показать ещё (${Math.min(40, filteredDeliveries.length - visibleSidebarLimit)} из ${filteredDeliveries.length - visibleSidebarLimit})`
                    : language === 'en'
                      ? `Show more (${Math.min(40, filteredDeliveries.length - visibleSidebarLimit)} of ${filteredDeliveries.length - visibleSidebarLimit})`
                      : `Afișează mai multe (+${Math.min(40, filteredDeliveries.length - visibleSidebarLimit)} din ${filteredDeliveries.length - visibleSidebarLimit})`}
                </button>
              )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* ─── 5. MACOS TAHOE 26 ORDER INSPECTOR SHEET (2-COL WIDE, ZERO SPAȚIU PIERDUT) ─── */}
      {modalOrder && (() => {
        const t1 = modalOrder.timings?.created_time || parseExactTime(modalOrder.exact_timings?.created_at || modalOrder.placed_at)
        const t2 = modalOrder.timings?.cooking_completed_time || parseExactTime(modalOrder.exact_timings?.cooking_completed_at)
        const t3 = modalOrder.timings?.sended_time || parseExactTime(modalOrder.exact_timings?.sent_at)
        const t4 = modalOrder.timings?.delivered_time || parseExactTime(modalOrder.exact_timings?.delivered_at || modalOrder.exact_timings?.closed_at)
        const steps = [
          { label: ui.step1, time: t1 && t1 !== '—' ? t1 : null, dot: 'bg-slate-700 dark:bg-slate-200', color: 'text-slate-900 dark:text-white' },
          { label: ui.step2, time: t2 && t2 !== '—' ? t2 : null, dot: 'bg-[#047857] dark:bg-[#10B981]', color: 'text-[#047857] dark:text-[#10B981]' },
          { label: ui.step3, time: t3 && t3 !== '—' ? t3 : null, dot: 'bg-amber-500', color: 'text-amber-600 dark:text-amber-400' },
          { label: ui.step4, time: t4 && t4 !== '—' ? t4 : null, dot: 'bg-emerald-500', color: 'text-emerald-600 dark:text-emerald-400' }
        ]
        const slaStr = modalOrder.timings?.complete_before_time || parseExactTime(modalOrder.exact_timings?.complete_before)
        return (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 apple-sheet-backdrop animate-in fade-in duration-150"
            onClick={() => setModalOrder(null)}
            onKeyDown={(e) => { if (e.key === 'Escape') setModalOrder(null) }}
            tabIndex={-1}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="apple-sheet w-full max-w-[1040px] max-h-[88vh] flex flex-col overflow-hidden"
            >
              {/* Liquid Glass Sticky Header */}
              <div className="apple-sheet-header px-5 py-3.5 flex items-center justify-between gap-4 shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                  <BrandAvatar brand={modalOrder.brand_name || modalOrder.restaurant_name} size={36} className="rounded-xl shrink-0" />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[16px] font-semibold tracking-tight text-slate-900 dark:text-white">
                        {ui.popupCheck} {getCleanOrderNumber(modalOrder)}
                      </span>
                      <PlatformLogo platform={modalOrder.courier?.company?.toLowerCase() || modalOrder.platform} size={17} />
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#047857]/12 text-[#047857] dark:text-[#10B981]">
                        {formatCourierStatusBadge(modalOrder, ui)}
                      </span>
                    </div>
                    <div className="text-[12px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {cleanRestaurantName(modalOrder.restaurant_name, modalOrder.brand_name)} ({modalOrder.cityCanon})
                      {slaStr && slaStr !== '—' ? ` · ${ui.modalSlaPromised} ${slaStr}` : ''}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3.5 shrink-0">
                  <div className="text-right hidden sm:block">
                    <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 leading-none">{ui.orderTotalLabel}</div>
                    <div className="text-[18px] font-bold tracking-tight tabular-nums text-slate-900 dark:text-white mt-0.5">
                      {Number(modalOrder.total_amount || 0).toFixed(2)} RON
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setModalOrder(null)}
                    aria-label="Close"
                    className="apple-sheet-close"
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>

              {/* 2-Column Split Body */}
              <div className="flex-1 min-h-0 overflow-y-auto lg:overflow-hidden grid grid-cols-1 lg:grid-cols-12">
                <div className="lg:col-span-7 lg:overflow-y-auto p-4 sm:p-5 space-y-3.5 custom-scrollbar">
                  {/* Unified 4-step iiko Timeline */}
                  <div className="apple-inset-card p-3.5">
                    <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-black/[0.06] dark:border-white/[0.07]">
                      <span className="text-[12px] font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                        <Clock size={13} className="text-[#047857] dark:text-[#10B981]" />
                        <span>{ui.modalTimingsTitle}</span>
                      </span>
                      {slaStr && slaStr !== '—' && (
                        <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          {ui.modalSlaPromised} <strong className="font-semibold text-slate-800 dark:text-slate-200">{slaStr}</strong>
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-4 gap-2 pt-3">
                      {steps.map((s, idx) => (
                        <div key={idx} className="min-w-0">
                          <div className="flex items-center gap-1.5 mb-1">
                            <span className={`w-2 h-2 rounded-full shrink-0 ${s.time ? s.dot : 'bg-slate-300 dark:bg-slate-700'}`} />
                            {idx < 3 && (
                              <span className={`h-[1.5px] flex-1 rounded-full ${s.time && steps[idx + 1]?.time ? 'bg-slate-300 dark:bg-slate-600' : 'bg-black/[0.06] dark:bg-white/[0.07]'}`} />
                            )}
                          </div>
                          <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">{s.label}</div>
                          <div className={`text-[12.5px] font-semibold tabular-nums mt-0.5 ${s.time ? s.color : 'text-slate-400 dark:text-slate-600'}`}>
                            {s.time || '—'}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Vremea & Traficul exacte la ora și data comenzii */}
                  <OrderWeatherBadge
                    city={modalOrder.cityCanon || modalOrder.restaurant_city || ''}
                    restaurantName={modalOrder.restaurant_name || modalOrder.customer?.address || ''}
                    timestamp={modalOrder.placed_at || modalOrder.exact_timings?.created_at || modalOrder.created_at}
                    order={modalOrder}
                    peerOrders={deliveryOrders}
                  />

                  {/* Produse din comandă — Grouped Inset List */}
                  <div>
                    <div className="flex items-center justify-between px-1 mb-1.5">
                      <span className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                        {ui.orderedItemsTitle} ({(modalOrder.items || []).length})
                      </span>
                      <span className="text-[12px] font-semibold tabular-nums text-slate-900 dark:text-white sm:hidden">
                        {Number(modalOrder.total_amount || 0).toFixed(2)} RON
                      </span>
                    </div>
                    <div className="apple-inset-card divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                      {(modalOrder.items || []).map((it, idx) => {
                        const rawName = String(it.product_name || it.name || '—').trim()
                        const match = rawName.match(/^([A-Z0-9]{1,3}_)\s*(.+)$/i)
                        const prefix = match ? match[1].replace(/_$/, '') : null
                        const pName = match ? match[2] : rawName
                        const qty = Number(it.quantity || it.amount || 1)
                        const price = Number(it.price || 0)
                        const img = getProductImage(rawName, modalOrder.brand_name)
                        return (
                          <div key={idx} className="px-3 py-2 flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2.5 min-w-0">
                              {img && (
                                <img src={img} alt={pName} className="w-9 h-9 rounded-lg object-cover shrink-0 border border-black/[0.07] dark:border-white/10" />
                              )}
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="text-[12.5px] font-semibold truncate text-slate-900 dark:text-white">{pName}</span>
                                  {prefix && (
                                    <span className="px-1 rounded text-[9.5px] font-medium bg-black/[0.05] dark:bg-white/[0.08] text-slate-500 dark:text-slate-400 shrink-0">
                                      {prefix}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">{qty} × {price.toFixed(2)} RON</div>
                              </div>
                            </div>
                            <div className="tabular-nums font-semibold text-[12.5px] shrink-0 text-slate-900 dark:text-white">
                              {(qty * price).toFixed(2)} RON
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>

                  {/* Date Client & Date Livrare Curier */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
                    {(() => {
                      const rawMCustName = modalOrder.customer?.name || ''
                      const rawMCustPhone = modalOrder.customer?.phone || ''
                      const hasMRealPhone = Boolean(rawMCustPhone && !String(rawMCustPhone).includes('00000000'))
                      const canRevealMPii = isAdmin && (isPersonalCustomerName(rawMCustName) || hasMRealPhone)
                      const isMPiiShown = isAdmin && modalPiiRevealed
                      const displayMCustName = rawMCustName ? (isMPiiShown ? rawMCustName : maskCustomerName(rawMCustName)) : '—'
                      const displayMCustPhone = rawMCustPhone ? (isMPiiShown ? rawMCustPhone : maskPhone(rawMCustPhone)) : ''

                      return (
                    <div className="apple-inset-card p-3.5">
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <span className="text-[11.5px] font-semibold text-slate-500 dark:text-slate-400">{ui.modalCustomerSection}</span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => openCustomerDossier(modalOrder, e)}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#047857] dark:text-[#10B981] hover:underline cursor-pointer"
                          >
                            <User size={11} />
                            <span>{language === 'ru' ? 'Досье 360°' : language === 'en' ? '360° Dossier' : 'Dosar 360°'}</span>
                          </button>
                          {canRevealMPii ? (
                            <button
                              type="button"
                              onClick={() => setModalPiiRevealed(prev => !prev)}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold transition-colors cursor-pointer ${
                                isMPiiShown
                                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                                  : 'bg-black/[0.05] dark:bg-white/[0.08] text-slate-600 dark:text-slate-300 hover:bg-black/[0.09] dark:hover:bg-white/[0.14]'
                              }`}
                              title={isMPiiShown
                                ? (language === 'ru' ? 'Скрыть данные клиента (GDPR)' : language === 'en' ? 'Hide customer data (GDPR)' : 'Ascunde datele clientului (GDPR)')
                                : (language === 'ru' ? 'Показать имя и телефон (только Админ)' : language === 'en' ? 'Reveal name & phone (Admin only)' : 'Afișează nume și telefon (doar Admin)')}
                            >
                              {isMPiiShown ? <EyeOff size={10.5} /> : <Eye size={10.5} />}
                              <span>{isMPiiShown
                                ? (language === 'ru' ? 'Скрыть' : language === 'en' ? 'Hide' : 'Ascunde')
                                : (language === 'ru' ? 'Показать' : language === 'en' ? 'Reveal' : 'Afișează')}</span>
                            </button>
                          ) : (
                            <span
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[9.5px] font-medium bg-black/[0.05] dark:bg-white/[0.08] text-slate-500 dark:text-slate-400"
                              title={language === 'ru' ? 'Защищено GDPR (доступно только Админу)' : language === 'en' ? 'GDPR Protected (Admin only)' : 'Protejat GDPR (acces doar Admin)'}
                            >
                              <ShieldCheck size={9.5} /> GDPR
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => openCustomerDossier(modalOrder, e)}
                        className="font-semibold text-[14px] text-slate-900 dark:text-white hover:text-[#047857] dark:hover:text-[#10B981] text-left cursor-pointer"
                      >
                        {displayMCustName}
                      </button>
                      {displayMCustPhone && (
                        <div className="tabular-nums text-[11.5px] text-slate-500 dark:text-slate-400 mt-1">{displayMCustPhone}</div>
                      )}
                      {modalOrder.customer?.address && (() => {
                        const parsedModalAddr = parseDeliveryAddress(modalOrder.customer.address, language)
                        return (
                          <div className="mt-1.5 space-y-1.5">
                            <div className="text-[11.5px] text-slate-700 dark:text-slate-300 flex items-start gap-1.5">
                              <MapPin size={12} className="text-[#047857] dark:text-[#10B981] shrink-0 mt-0.5" />
                              <span>{parsedModalAddr.streetAddress}</span>
                            </div>
                            {parsedModalAddr.buildingDetails.length > 0 && (
                              <div className="flex flex-wrap gap-1">
                                {parsedModalAddr.buildingDetails.map((b, bIdx) => (
                                  <span
                                    key={bIdx}
                                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium border ${
                                      isDark ? 'bg-[#1C1C1E] border-white/10 text-slate-300' : 'bg-white border-black/[0.08] text-slate-700'
                                    }`}
                                  >
                                    <span className="text-slate-400">{b.label}:</span>
                                    <strong className="tabular-nums text-slate-900 dark:text-white">{b.value}</strong>
                                  </span>
                                ))}
                              </div>
                            )}
                            {parsedModalAddr.instructions && (
                              <div className={`px-2.5 py-1.5 rounded-lg border-l-[3px] border-amber-500 text-[11px] leading-snug ${
                                isDark ? 'bg-amber-950/25 text-amber-200' : 'bg-amber-50/80 text-amber-900'
                              }`}>
                                <div className="font-medium">{parsedModalAddr.instructions}</div>
                              </div>
                            )}
                          </div>
                        )
                      })()}
                    </div>
                      )
                    })()}

                    <div className="apple-inset-card p-3.5">
                      <div className="text-[11.5px] font-semibold text-slate-500 dark:text-slate-400 mb-1.5">{ui.modalCourierSection}</div>
                      <div className="font-semibold text-[13.5px] text-slate-900 dark:text-white flex items-center gap-1.5">
                        <Bike size={14} className="text-emerald-500 shrink-0" />
                        <span className="truncate">{modalOrder.courier?.name || `${ui.courierWord} ${(modalOrder.platform || '').toUpperCase()}`}</span>
                        <span className="text-[11px] font-normal text-slate-400">({modalOrder.courier?.company || modalOrder.platform})</span>
                      </div>
                      {modalOrder.courier?.awb && (
                        <div className="tabular-nums text-[11.5px] font-semibold text-slate-800 dark:text-slate-200 mt-1">AWB: {modalOrder.courier.awb}</div>
                      )}
                      <div className="mt-1 text-[11.5px] text-slate-500 dark:text-slate-400">
                        {ui.liveStatusLabel} <strong className="font-semibold text-amber-600 dark:text-amber-400">{formatCourierStatusBadge(modalOrder, ui)}</strong>
                      </div>
                      {modalOrder.courier?.deliveryFee && (
                        <div className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400 tabular-nums">
                          {ui.courierFeeLabel} <strong className="text-slate-800 dark:text-slate-200">{modalOrder.courier.deliveryFee} RON</strong>
                        </div>
                      )}
                      {modalOrder.courier?.trackingUrl && (
                        <a
                          href={modalOrder.courier.trackingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="apple-btn-sm mt-2 text-[#047857] dark:text-[#10B981]"
                        >
                          <span>{ui.openLiveMapBtn}</span>
                          <ExternalLink size={10} />
                        </a>
                      )}
                    </div>
                  </div>
                </div>

                {/* Right Live Route Map Pane */}
                <div className="lg:col-span-5 border-t lg:border-t-0 lg:border-l border-black/[0.07] dark:border-white/[0.08] flex flex-col min-h-[340px] lg:min-h-0">
                  <OrderLiveRouteMap
                    order={modalOrder}
                    isDark={isDark}
                    language={language}
                    onOpenCustomerDossier={openCustomerDossier}
                    fillHeight
                  />
                </div>
              </div>
            </div>
          </div>
        )
      })()}
    </div>
  )
}
