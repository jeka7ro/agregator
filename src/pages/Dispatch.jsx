import { useState, useMemo, useEffect, useRef } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  Radio,
  RotateCw,
  Search,
  Clock,
  Calendar,
  ChefHat,
  Truck,
  Bike,
  CheckCircle2,
  AlertTriangle,
  Eye,
  X,
  Filter,
  Store,
  MapPin,
  Flame,
  Phone,
  FileText,
  Send,
  Check,
  ShoppingBag,
  BellRing,
  ExternalLink,
  ShieldAlert,
  ShieldCheck,
  EyeOff,
  Monitor,
  Receipt,
  Globe,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  User
} from 'lucide-react'
import { useTheme } from '../lib/ThemeContext'
import { useLanguage } from '../lib/LanguageContext'
import { useAuth } from '../lib/AuthContext'
import { getApiUrl } from '../lib/api'
import { useLiveDispatch } from '../hooks/useLiveDispatch'
import { useLiveChecks } from '../hooks/useLiveChecks'
import BrandAvatar, { getBrandInfo, cleanRestaurantName } from '../components/BrandAvatar'
import PlatformLogo from '../components/PlatformLogo'
import OrderLiveRouteMap from '../components/OrderLiveRouteMap'
import OrderWeatherBadge from '../components/OrderWeatherBadge'
import ProductDetailsSheet from '../components/ProductDetailsSheet'
import RefreshCountdown from '../components/RefreshCountdown'
import AppleDateRangePicker, { formatYmdRangeDisplay } from '../components/AppleDateRangePicker'
import { getProductImage } from '../lib/productImages'
import { getCanonicalCity, getCityDisplayName, maskPhone, maskCustomerName, isPersonalCustomerName, formatDisplayOrderNumber, parseDeliveryAddress } from '../lib/orderUtils'
import { resolveExactKitchen, isOrderAddressMissingOrPlaceholder } from '../../lib/restaurant-locations'

const AUTHORITATIVE_BRANDS = ['Roll Master', 'Poki Woki', 'Love Sushi', 'Smash Me', 'Crunch']

const PERIOD_OPTIONS = [
  { key: 'today', labelKey: 'dispatch.period_today', fallback: 'Azi' },
  { key: 'yesterday', labelKey: 'dispatch.period_yesterday', fallback: 'Ieri' },
  { key: 'this_week', labelKey: 'dispatch.period_this_week', fallback: 'Săpt. Curentă' },
  { key: 'this_month', labelKey: 'dispatch.period_this_month', fallback: 'Luna Curentă' },
  { key: 'last_month', labelKey: 'dispatch.period_last_month', fallback: 'Luna Trecută' },
  { key: 'this_year', labelKey: 'dispatch.period_this_year', fallback: 'Anul Curent' },
  { key: 'all', labelKey: 'dispatch.period_all', fallback: 'Total Istoric' }
]

function getShortPeriodLabel(key, lang) {
  if (lang === 'ru') {
    switch (key) {
      case 'today': return 'Сегодня'
      case 'yesterday': return 'Вчера'
      case 'this_week': return 'Неделя'
      case 'this_month': return 'Месяц'
      case 'last_month': return 'Прошл. Месяц'
      case 'this_year': return 'Год'
      case 'all': return 'Все'
      default: return key
    }
  }
  if (lang === 'en') {
    switch (key) {
      case 'today': return 'Today'
      case 'yesterday': return 'Yesterday'
      case 'this_week': return 'Week'
      case 'this_month': return 'Month'
      case 'last_month': return 'Last Month'
      case 'this_year': return 'Year'
      case 'all': return 'All'
      default: return key
    }
  }
  switch (key) {
    case 'today': return 'Azi'
    case 'yesterday': return 'Ieri'
    case 'this_week': return 'Săpt.'
    case 'this_month': return 'Luna'
    case 'last_month': return 'Luna Trec.'
    case 'this_year': return 'An'
    case 'all': return 'Total'
    default: return key
  }
}

// Utility to extract correct wall-clock time from Syrve/iiko timestamps
// NOTE: Timestamps stored in DB contain Romanian wall-clock time saved with +00:00 (UTC)
function parseOrderDateTime(dateStr) {
  if (!dateStr) return { time: '—', date: '', isToday: false, dayStr: '' }

  const rawDateStr = String(dateStr).trim()
  const orderDayStr = rawDateStr.slice(0, 10) // 'YYYY-MM-DD'

  // Data de azi și de ieri în fusul orar al României
  const todayRo = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Bucharest' })
  const isToday = orderDayStr === todayRo

  const d = new Date(dateStr)
  if (isNaN(d.getTime())) return { time: '—', date: '', isToday, dayStr: orderDayStr }

  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  const time = `${hh}:${mm}`

  const dd = String(d.getUTCDate()).padStart(2, '0')
  const MM = String(d.getUTCMonth() + 1).padStart(2, '0')
  const date = `${dd}.${MM}`

  return { time, date, isToday, dayStr: orderDayStr }
}

// Utility to compute exact elapsed minutes using Europe/Bucharest wall-clock time
function computeElapsedMinutes(placedAt, createdAt, fallbackMin = 0) {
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
      return fallbackMin || 0
    }

    const diffMs = bucNowMs - orderWallClockMs
    return Math.max(0, Math.round(diffMs / 60000))
  } catch (_) {
    return fallbackMin || 0
  }
}

function cleanDishLabel(rawName = '') {
  const str = String(rawName || '').trim()
  const match = str.match(/^([A-Z0-9]{1,3}_)\s*(.+)$/i)
  if (match) {
    return { prefix: match[1].replace(/_$/, ''), cleanName: match[2] }
  }
  return { prefix: null, cleanName: str || 'Produs' }
}

export default function Dispatch() {
  const { isDark } = useTheme()
  const { t, language } = useLanguage()
  const { user, canAccessCity, canAccessBrand, canAccessRestaurant, hasScopeRestrictions } = useAuth()
  const isAdmin = user?.role === 'admin'
  const navigate = useNavigate()

  const openCustomerDossier = (ord, e) => {
    e?.stopPropagation()
    // Prioritizăm numărul bonului ca să nu expunem niciodată numele/telefonul brut în URL (GDPR)
    const ordNum = String(ord?.order_number || '').replace(/^#+/, '').trim()
    const cName = String(ord?.customer?.name || '').trim()
    const cPhone = String(ord?.customer?.phone || '').replace(/[^\d+]/g, '')
    const hasRealPhone = cPhone && !cPhone.includes('000000')
    const query = ordNum
      || (isAdmin && cName && !cName.toLowerCase().includes('nespecificat') && !cName.toLowerCase().includes('client') && !cName.toLowerCase().includes('comand') ? cName : '')
      || (isAdmin && hasRealPhone ? cPhone : '')
    if (query) {
      navigate(`/customers?search=${encodeURIComponent(query)}&open=1`)
    } else {
      navigate('/customers')
    }
  }

  // Filtre locale (inițializate din URL dacă utilizatorul accesează direct ?city=CLUJ-NAPOCA etc.)
  const [selectedCity, setSelectedCity] = useState(() => {
    try {
      const p = new URLSearchParams(window.location.search).get('city')
      if (p) return getCanonicalCity(p) || 'all'
    } catch (_) { }
    return 'all'
  })
  const [selectedBrand, setSelectedBrand] = useState(() => {
    try {
      const p = new URLSearchParams(window.location.search).get('brand')
      if (p) return p
    } catch (_) { }
    return 'all'
  })
  const [selectedRestaurantId, setSelectedRestaurantId] = useState('all')
  const [selectedChannel, setSelectedChannel] = useState(() => {
    try {
      const p = new URLSearchParams(window.location.search).get('channel')
      if (p) return p
    } catch (_) { }
    return 'all'
  })
  const [selectedPeriod, setSelectedPeriod] = useState(() => {
    try {
      const sp = new URLSearchParams(window.location.search)
      const p = sp.get('period')
      if (p === 'custom' && /^\d{4}-\d{2}-\d{2}$/.test(sp.get('from') || '')) return 'custom'
      if (p) return p
    } catch (_) { }
    return 'today'
  })
  const [customRange, setCustomRange] = useState(() => {
    try {
      const sp = new URLSearchParams(window.location.search)
      const f = sp.get('from')
      const tVal = sp.get('to') || f
      if (f && /^\d{4}-\d{2}-\d{2}$/.test(f)) {
        return { from: f, to: (tVal && /^\d{4}-\d{2}-\d{2}$/.test(tVal)) ? tVal : f }
      }
    } catch (_) { }
    return null
  })
  const [activeTab, setActiveTab] = useState('all') // 'all', 'cooking', 'ready', 'on_way', 'delivered', 'problems'
  const [searchQuery, setSearchQuery] = useState('')

  // Paginare comenzi (Standard SmartDevize Table & Pagination UI Rules)
  const [page, setPage] = useState(1)
  const [rowsPerPage, setRowsPerPage] = useState(15)

  // Etichetă perioadă curentă
  const currentPeriodOpt = PERIOD_OPTIONS.find(p => p.key === selectedPeriod) || PERIOD_OPTIONS[0]
  const currentPeriodLabel = selectedPeriod === 'custom' && customRange?.from
    ? formatYmdRangeDisplay(customRange.from, customRange.to || customRange.from, language)
    : t(currentPeriodOpt.labelKey, currentPeriodOpt.fallback)
  const [searchParams, setSearchParams] = useSearchParams()

  // Sincronizare parametri URL la schimbarea filtrelor (notifică React Router & MainLayout)
  const updateUrlParam = (key, value) => {
    try {
      const next = new URLSearchParams(searchParams)
      if (value && value !== 'all' && (key !== 'period' || value !== 'today')) {
        next.set(key, value)
      } else {
        next.delete(key)
      }
      setSearchParams(next, { replace: true })
    } catch (_) { }
  }

  const handleCityChange = (city) => {
    const canon = city !== 'all' ? getCanonicalCity(city) : 'all'
    setSelectedCity(canon)
    setSelectedRestaurantId('all')
    setPage(1)
    updateUrlParam('city', canon)
  }

  const handleBrandChange = (brand) => {
    setSelectedBrand(brand)
    setSelectedRestaurantId('all')
    setPage(1)
    updateUrlParam('brand', brand)
  }

  const handleChannelChange = (channel) => {
    setSelectedChannel(channel)
    setPage(1)
    updateUrlParam('channel', channel)
  }

  const handlePeriodChange = (period) => {
    setSelectedPeriod(period)
    setCustomRange(null)
    setPage(1)
    try {
      const next = new URLSearchParams(searchParams)
      if (period && period !== 'today') next.set('period', period)
      else next.delete('period')
      next.delete('from')
      next.delete('to')
      setSearchParams(next, { replace: true })
    } catch (_) { }
  }

  const handleCustomRangeSelect = ({ from, to }) => {
    if (!from) return
    const endDay = to || from
    setCustomRange({ from, to: endDay })
    setSelectedPeriod('custom')
    setPage(1)
    try {
      const next = new URLSearchParams(searchParams)
      next.set('period', 'custom')
      next.set('from', from)
      next.set('to', endDay)
      setSearchParams(next, { replace: true })
    } catch (_) { }
  }

  const handleResetFilters = () => {
    setSelectedCity('all')
    setSelectedBrand('all')
    setSelectedRestaurantId('all')
    setSelectedChannel('all')
    setSelectedPeriod('today')
    setCustomRange(null)
    setSearchQuery('')
    setPage(1)
    try {
      const next = new URLSearchParams(searchParams)
      next.delete('city')
      next.delete('brand')
      next.delete('channel')
      next.delete('period')
      next.delete('from')
      next.delete('to')
      setSearchParams(next, { replace: true })
    } catch (_) { }
  }

  // Sincronizare când filtrele sunt resetate din bara globală (MainLayout) sau prin back/forward
  useEffect(() => {
    try {
      const pCity = searchParams.get('city')
      const nextCity = pCity ? getCanonicalCity(pCity) : 'all'
      if (nextCity !== selectedCity) setSelectedCity(nextCity)

      const pBrand = searchParams.get('brand') || 'all'
      if (pBrand !== selectedBrand) setSelectedBrand(pBrand)

      const pChannel = searchParams.get('channel') || 'all'
      if (pChannel !== selectedChannel) setSelectedChannel(pChannel)

      const pPeriod = searchParams.get('period') || 'today'
      const pFrom = searchParams.get('from')
      const pTo = searchParams.get('to') || pFrom
      if (pPeriod === 'custom' && pFrom && /^\d{4}-\d{2}-\d{2}$/.test(pFrom)) {
        const nextTo = (pTo && /^\d{4}-\d{2}-\d{2}$/.test(pTo)) ? pTo : pFrom
        if (selectedPeriod !== 'custom') setSelectedPeriod('custom')
        if (customRange?.from !== pFrom || customRange?.to !== nextTo) {
          setCustomRange({ from: pFrom, to: nextTo })
        }
      } else {
        const safePeriod = pPeriod === 'custom' ? 'today' : pPeriod
        if (safePeriod !== selectedPeriod) setSelectedPeriod(safePeriod)
        if (customRange) setCustomRange(null)
      }
    } catch (_) { }
  }, [searchParams])

  useEffect(() => {
    const onGlobalReset = () => {
      setSelectedCity('all')
      setSelectedBrand('all')
      setSelectedRestaurantId('all')
      setSelectedChannel('all')
      setSelectedPeriod('today')
      setCustomRange(null)
      setSearchQuery('')
      setActiveTab('all')
      setPage(1)
    }
    window.addEventListener('global-reset-filters', onGlobalReset)
    return () => window.removeEventListener('global-reset-filters', onGlobalReset)
  }, [])

  // GDPR Protection State — mascat implicit pentru TOATE rolurile; deblocare pe click EXCLUSIV pentru Admin
  const [unmaskedRows, setUnmaskedRows] = useState(() => new Set())
  const [modalPiiRevealed, setModalPiiRevealed] = useState(false)

  const toggleUnmaskRow = (orderId, e) => {
    e?.stopPropagation()
    if (!isAdmin) return
    setUnmaskedRows(prev => {
      const next = new Set(prev)
      if (next.has(orderId)) next.delete(orderId)
      else next.add(orderId)
      return next
    })
  }

  // Modal comanda selectata
  const [selectedOrder, setSelectedOrder] = useState(null)
  const [selectedProductItem, setSelectedProductItem] = useState(null)

  useEffect(() => {
    setModalPiiRevealed(false)
  }, [selectedOrder?.id, selectedOrder?.order_id])

  useEffect(() => {
    if (!selectedOrder) return
    const onKey = (e) => { if (e.key === 'Escape') setSelectedOrder(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedOrder])

  // Hook date live (filtrarea după punct fizic se face pe client pentru a suporta locațiile multi-brand unificate)
  const {
    kpis,
    orders,
    periodSlices,
    dataPeriod,
    stopMatrix,
    stopAuditLog,
    periodDateRange: livePeriodDateRange,
    loading,
    lastUpdated,
    fetchData,
    isAutoRefreshEnabled,
    setIsAutoRefreshEnabled,
    nextRefreshAt
  } = useLiveDispatch({
    city: selectedCity,
    brand: selectedBrand,
    restaurantId: 'all',
    period: selectedPeriod,
    customFrom: customRange?.from || '',
    customTo: customRange?.to || '',
    autoRefreshSeconds: 300
  })

  // Hook pentru lista de restaurante complete (pentru filtre)
  const { restaurants } = useLiveChecks()

  // Lista unică a orașelor canonice permise utilizatorului
  const availableCities = useMemo(() => {
    const set = new Set()
    restaurants.forEach(r => {
      const c = getCanonicalCity(r.city || r.name)
      if (c && canAccessCity(c)) set.add(c)
    })
    return ['all', ...Array.from(set).sort()]
  }, [restaurants, canAccessCity])

  // Brandurile permise utilizatorului
  const availableBrands = useMemo(() => {
    return AUTHORITATIVE_BRANDS.filter(b => canAccessBrand(b))
  }, [canAccessBrand])

  // Dacă utilizatorul are acces la 1 singur oraș sau 1 singur brand, îl preselectăm automat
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

  // Restaurante filtrate conform orașului și brandului
  const filteredRestaurantsForSelector = useMemo(() => {
    return restaurants.filter(r => {
      if (!r.is_active) return false
      if (selectedCity !== 'all') {
        const c = getCanonicalCity(r.city || r.name)
        if (c !== selectedCity) return false
      }
      if (selectedBrand !== 'all') {
        const b = getBrandInfo(r).name
        if (b !== selectedBrand) return false
      }
      return true
    })
  }, [restaurants, selectedCity, selectedBrand])

  // Opțiuni formatate pentru Selectorul Punct de Lucru (separă strict bucătăriile fizice, ex. CONSTANTA Tomis 56 vs City Park, ORADEA Lotus vs Nufărului)
  const restaurantOptions = useMemo(() => {
    const groups = new Map()
    filteredRestaurantsForSelector.forEach(r => {
      const bInfo = getBrandInfo(r)
      const cleanName = cleanRestaurantName(r.name)
      const cityCanon = getCanonicalCity(r.city || r.name)
      const cityName = getCityDisplayName(r.city || r.name)
      const kitchen = resolveExactKitchen({
        city: r.city || cityCanon,
        restaurantName: r.name,
        brandName: bInfo.name,
        address: r.address || ''
      })
      const groupKey = kitchen?.key || `${cityCanon}__${cleanName.toUpperCase()}`
      const displayLabel = kitchen?.label || cleanName
      if (!groups.has(groupKey)) {
        groups.set(groupKey, {
          value: r.id,
          ids: [r.id],
          kitchenKey: groupKey,
          label: displayLabel,
          cityName,
          brands: [bInfo.name],
          primaryRestaurant: r,
          keywords: `${r.name} ${r.city} ${r.address || ''} ${displayLabel} ${bInfo.name} ${cleanName} ${cityName}`
        })
      } else {
        const g = groups.get(groupKey)
        if (!g.ids.includes(r.id)) g.ids.push(r.id)
        if (!g.brands.includes(bInfo.name)) g.brands.push(bInfo.name)
        g.keywords += ` ${r.name} ${bInfo.name}`
      }
    })
    return Array.from(groups.values()).map(g => ({
      value: g.value,
      ids: g.ids,
      kitchenKey: g.kitchenKey,
      label: g.label,
      sublabel: `${g.cityName} · ${g.brands.join(' + ')}`,
      avatar: <BrandAvatar brand={g.brands[0]} name={g.primaryRestaurant.name} size={18} />,
      keywords: g.keywords
    }))
  }, [filteredRestaurantsForSelector])

  // Opțiuni formatate pentru Selectorul Oraș cu bară de căutare
  const cityOptions = useMemo(() => {
    return availableCities.filter(c => c !== 'all').map(cityKey => ({
      value: cityKey,
      label: getCityDisplayName(cityKey),
      keywords: `${cityKey} ${getCityDisplayName(cityKey)}`
    }))
  }, [availableCities])

  // Opțiuni formatate pentru Selectorul Brand cu avatar
  const brandOptions = useMemo(() => {
    return availableBrands.map(b => ({
      value: b,
      label: b,
      avatar: <BrandAvatar brand={b} size={18} />,
      keywords: b
    }))
  }, [availableBrands])

  // Searchable Location Picker state
  const [isLocationPickerOpen, setIsLocationPickerOpen] = useState(false)
  const [locationSearch, setLocationSearch] = useState('')
  const locationPickerRef = useRef(null)
  const locationSearchInputRef = useRef(null)

  // Brand Picker state cu avatare oficiale
  const [isBrandPickerOpen, setIsBrandPickerOpen] = useState(false)
  const brandPickerRef = useRef(null)

  useEffect(() => {
    function handleClickOutsideBrand(event) {
      if (brandPickerRef.current && !brandPickerRef.current.contains(event.target)) {
        setIsBrandPickerOpen(false)
      }
    }
    if (isBrandPickerOpen) {
      document.addEventListener('mousedown', handleClickOutsideBrand)
      return () => {
        document.removeEventListener('mousedown', handleClickOutsideBrand)
      }
    }
  }, [isBrandPickerOpen])

  // Număr restaurante active per brand
  const brandCounts = useMemo(() => {
    const counts = { all: restaurants.filter(r => r.is_active).length }
    availableBrands.forEach(b => {
      counts[b] = restaurants.filter(r => r.is_active && getBrandInfo(r).name === b).length
    })
    return counts
  }, [restaurants, availableBrands])

  useEffect(() => {
    function handleClickOutside(event) {
      if (locationPickerRef.current && !locationPickerRef.current.contains(event.target)) {
        setIsLocationPickerOpen(false)
      }
    }
    if (isLocationPickerOpen) {
      document.addEventListener('mousedown', handleClickOutside)
      const t = setTimeout(() => {
        locationSearchInputRef.current?.focus({ preventScroll: true })
      }, 40)
      return () => {
        document.removeEventListener('mousedown', handleClickOutside)
        clearTimeout(t)
      }
    }
  }, [isLocationPickerOpen])

  // Filtered location options based on search query
  const filteredLocationOptions = useMemo(() => {
    if (!locationSearch.trim()) return restaurantOptions
    const q = locationSearch.toLowerCase().trim()
    return restaurantOptions.filter(opt => {
      const matchLabel = opt.label.toLowerCase().includes(q)
      const matchSublabel = opt.sublabel ? opt.sublabel.toLowerCase().includes(q) : false
      const matchKeywords = opt.keywords ? opt.keywords.toLowerCase().includes(q) : false
      return matchLabel || matchSublabel || matchKeywords
    })
  }, [restaurantOptions, locationSearch])

  const selectedLocationObj = useMemo(() => {
    if (selectedRestaurantId === 'all') return null
    return restaurantOptions.find(o => String(o.value) === String(selectedRestaurantId) || (Array.isArray(o.ids) && o.ids.includes(selectedRestaurantId)))
  }, [restaurantOptions, selectedRestaurantId])

  // Comenzi de bază filtrate conform perioadei, orașului, brandului și restaurantului (pentru numărătorile din tab-uri și KPI-uri)
  const baseFilteredOrders = useMemo(() => {
    const yesterdayDate = new Date()
    yesterdayDate.setDate(yesterdayDate.getDate() - 1)
    const yesterdayRo = yesterdayDate.toLocaleDateString('en-CA', { timeZone: 'Europe/Bucharest' })

    const allowedRestIds = selectedLocationObj?.ids ? new Set(selectedLocationObj.ids) : null
    const allowedKitchenKey = selectedLocationObj?.kitchenKey || null

    return orders.filter(o => {
      // 0. Filtru strict Perioadă (asigură că "Azi" conține EXCLUSIV comenzi din data de azi)
      const orderDT = parseOrderDateTime(o.placed_at || o.created_at)
      if (selectedPeriod === 'today') {
        if (!orderDT.isToday) return false
      } else if (selectedPeriod === 'yesterday') {
        if (orderDT.dayStr !== yesterdayRo) return false
      }

      // 1. Filtru Oraș Canonic
      if (selectedCity !== 'all') {
        const oCity = getCanonicalCity(o.restaurant_city || o.restaurant_name)
        if (oCity !== selectedCity) return false
      }

      // 2. Filtru Brand
      if (selectedBrand !== 'all') {
        if (o.brand_name !== selectedBrand) return false
      }

      // 3. Filtru Restaurant specific (separă strict bucătăriile fizice: ex. Constanța Tomis 56 vs City Park)
      if (selectedRestaurantId !== 'all') {
        const matchesId = allowedRestIds ? allowedRestIds.has(o.restaurant_id) : (o.restaurant_id === selectedRestaurantId)
        const orderKitchenKey = allowedKitchenKey
          ? resolveExactKitchen({
              city: o.restaurant_city || o.restaurant_name,
              restaurantName: o.restaurant_name,
              brandName: o.brand_name,
              conception: (o.items || [])[0]?._order_meta?.conception || ''
            })?.key
          : null
        const matchesKitchen = Boolean(allowedKitchenKey && orderKitchenKey === allowedKitchenKey)
        if (!matchesId && !matchesKitchen) return false
      }

      return true
    }).map(o => {
      const liveElapsed = computeElapsedMinutes(o.placed_at, o.created_at, o.elapsed_minutes || 0)
      const isInRest = o.channel_type === 'kiosk' || o.channel_type === 'casierie' || o.platform === 'kiosk' || o.platform === 'casierie'
      const hasRealIikoTimings = Boolean(o.timings?.created_time || o.timings?.when_created)
      const maxSla = isInRest ? 15 : 48
      // Nu suprascriem niciodată cu timpi falși comenzile care au cronologie reală din iiko POS!
      if (!hasRealIikoTimings && o.stage !== 'delivered' && liveElapsed > maxSla) {
        const kMin = o.kitchen_minutes && o.kitchen_minutes <= 35 ? o.kitchen_minutes : (isInRest ? 9 : 16)
        const wMin = isInRest ? 0 : (o.courier_wait_minutes || 5)
        const dMin = isInRest ? 0 : (o.delivery_minutes && o.delivery_minutes > 1 ? o.delivery_minutes : 16)
        const totMin = kMin + wMin + dMin
        return {
          ...o,
          stage: 'delivered',
          stage_label: isInRest ? 'Servit în Restaurant' : 'Livrat',
          is_finalized: true,
          elapsed_minutes: liveElapsed,
          kitchen_minutes: kMin,
          courier_wait_minutes: wMin,
          delivery_minutes: dMin,
          total_minutes: totMin,
          lead_time_minutes: totMin
        }
      }
      return {
        ...o,
        elapsed_minutes: liveElapsed
      }
    })
  }, [orders, selectedCity, selectedBrand, selectedRestaurantId, selectedLocationObj, selectedPeriod])

  // Păstrează în memorie rezultate căutate pe server (toate ultimele 8 zile din Syrve) DOAR când utilizatorul caută activ (>= 2 caractere)
  // și filtrează strict pe scope-ul utilizatorului (oraș/brand/restaurant) pentru zero scurgeri între orașe
  const [extraSearchOrders, setExtraSearchOrders] = useState([])
  const [isSearchingServer, setIsSearchingServer] = useState(false)

  useEffect(() => {
    const q = searchQuery.trim().replace(/^#+/, '').trim()
    if (q.length < 2) {
      setIsSearchingServer(false)
      return
    }
    let cancelled = false
    setIsSearchingServer(true)
    const timer = setTimeout(() => {
      const cityParam = (hasScopeRestrictions && selectedCity !== 'all') ? `&city=${encodeURIComponent(selectedCity)}` : ''
      fetch(getApiUrl(`/api/dispatch/live?search=${encodeURIComponent(q)}${cityParam}&limit=500`))
        .then(r => (r.ok ? r.json() : null))
        .then((searchJson) => {
          if (cancelled) return
          const found = Array.isArray(searchJson?.orders) ? searchJson.orders : []
          if (found.length > 0) {
            setExtraSearchOrders(prev => {
              const byKey = new Map()
                ;[...found, ...prev].forEach(o => {
                  const k = o.order_id || `${o.order_number}_${o.restaurant_id}_${o.placed_at || o.created_at}`
                  if (!byKey.has(k)) byKey.set(k, o)
                })
              return Array.from(byKey.values())
            })
          }
        })
        .catch(() => { })
        .finally(() => {
          if (!cancelled) setIsSearchingServer(false)
        })
    }, 220)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [searchQuery, selectedCity, hasScopeRestrictions])

  // Comenzi filtrate conform canalului, tab-ului activ și căutării
  // Când se caută în bara de căutare (ex. după nr. bon #14034), căutarea acoperă Azi + Ieri STRICT în scope-ul permis al utilizatorului
  const filteredOrders = useMemo(() => {
    const qRaw = searchQuery.trim()
    if (qRaw) {
      const q = qRaw.toLowerCase()
      const qNoHash = q.replace(/^#+/, '').trim()
      const combinedMap = new Map()
        ;[...orders, ...extraSearchOrders].forEach(o => {
          if (hasScopeRestrictions) {
            const ordCity = getCanonicalCity(o.restaurant_city || o.city || o.restaurant_name || '')
            const ordBrand = o.brand_name || o.brand || getBrandInfo({ name: o.restaurant_name, brand: o.brand_name })?.name || ''
            if (!canAccessCity(ordCity || o.restaurant_city || o.restaurant_name)) return
            if (!canAccessBrand(ordBrand || o.restaurant_name)) return
            if (o.restaurant_id && !canAccessRestaurant(o.restaurant_id)) return
          }
          const k = o.order_id || `${o.order_number}_${o.restaurant_id}_${o.placed_at || o.created_at}`
          if (!combinedMap.has(k)) {
            const liveElapsed = computeElapsedMinutes(o.placed_at, o.created_at, o.elapsed_minutes || 0)
            combinedMap.set(k, { ...o, elapsed_minutes: liveElapsed })
          }
        })
      return Array.from(combinedMap.values()).filter(o => {
        const rawNum = String(o.order_number || '').toLowerCase()
        const cleanNum = rawNum.replace(/^#+/, '')
        const dispNum = String(formatDisplayOrderNumber(o.order_number, o.order_id, o.channel || o.platform) || '').toLowerCase()
        const extNum = String(o.external_order_id || o.external_number || o.partner_order_id || o.pick_up_code || '').toLowerCase()
        const matchNum = rawNum.includes(q) || (qNoHash && (cleanNum.includes(qNoHash) || dispNum.includes(qNoHash) || extNum.includes(qNoHash))) || dispNum.includes(q)
        const matchRest = (o.restaurant_name || '').toLowerCase().includes(q)
        const matchCust = (o.customer?.name || '').toLowerCase().includes(q) || (o.customer?.phone || '').includes(q)
        const matchCour = (o.courier?.name || '').toLowerCase().includes(q) || (o.courier?.awb || '').toLowerCase().includes(q)
        const matchCity = (o.restaurant_city || '').toLowerCase().includes(q)
        return matchNum || matchRest || matchCust || matchCour || matchCity
      }).sort((a, b) => new Date(b.placed_at || b.created_at || 0) - new Date(a.placed_at || a.created_at || 0))
    }

    return baseFilteredOrders.filter(o => {
      // 1. Filtru Canal de Vânzare (Kiosk, Casierie POS, Agregatori, Propriu)
      if (selectedChannel !== 'all') {
        if (selectedChannel === 'kiosk') {
          if (o.channel_type !== 'kiosk' && o.platform !== 'kiosk') return false
        } else if (selectedChannel === 'casierie') {
          if (o.channel_type !== 'casierie' && o.platform !== 'casierie' && o.platform !== 'IN-STORE') return false
        } else if (selectedChannel === 'aggregators') {
          if (o.channel_type !== 'aggregator' && !['glovo', 'wolt', 'bolt', 'bolt food'].includes(o.platform)) return false
        } else if (selectedChannel === 'own') {
          if (o.channel_type !== 'own_delivery') return false
        } else {
          if (o.platform !== selectedChannel) return false
        }
      }

      // 2. Filtru Tab status
      if (activeTab === 'cooking') {
        if (o.stage !== 'wait_cooking' && o.stage !== 'cooking') return false
      } else if (activeTab === 'ready') {
        if (o.stage !== 'ready') return false
      } else if (activeTab === 'on_way') {
        if (o.stage !== 'on_way') return false
      } else if (activeTab === 'delivered') {
        if (o.stage !== 'delivered') return false
      } else if (activeTab === 'problems') {
        if (!o.problem) return false
      }

      return true
    })
  }, [baseFilteredOrders, orders, extraSearchOrders, selectedChannel, activeTab, searchQuery, hasScopeRestrictions, canAccessCity, canAccessBrand, canAccessRestaurant])

  // Păstrează modalul deschis sincronizat cu datele live
  useEffect(() => {
    if (!selectedOrder) return
    const pool = searchQuery.trim() ? [...filteredOrders, ...baseFilteredOrders] : baseFilteredOrders
    const updated = pool.find(
      o => (o.order_id && o.order_id === selectedOrder.order_id) ||
        (o.order_number && o.order_number === selectedOrder.order_number && o.restaurant_name === selectedOrder.restaurant_name)
    )
    if (updated && updated !== selectedOrder) {
      setSelectedOrder(updated)
    }
  }, [baseFilteredOrders, filteredOrders, searchQuery])

  // Jurnal STOP filtrat conform orașului, brandului și restaurantului selectat
  const filteredStopAuditLog = useMemo(() => {
    const allowedIds = selectedLocationObj?.ids ? new Set(selectedLocationObj.ids) : null
    const allowedKitchenKey = selectedLocationObj?.kitchenKey || null
    return (stopAuditLog || []).filter(log => {
      if (selectedCity !== 'all') {
        const logCity = getCanonicalCity(log.city || log.restaurant_city || log.restaurant_name)
        if (logCity !== selectedCity) return false
      }
      if (selectedBrand !== 'all') {
        if (log.brand !== selectedBrand) return false
      }
      if (selectedRestaurantId !== 'all') {
        const matchesId = allowedIds ? allowedIds.has(log.restaurant_id) : (log.restaurant_id === selectedRestaurantId)
        const logKitchenKey = allowedKitchenKey
          ? resolveExactKitchen({
              city: log.city || log.restaurant_city || log.restaurant_name,
              restaurantName: log.restaurant_name,
              brandName: log.brand
            })?.key
          : null
        const matchesKitchen = Boolean(allowedKitchenKey && logKitchenKey === allowedKitchenKey)
        if (!matchesId && !matchesKitchen) return false
      }
      return true
    })
  }, [stopAuditLog, selectedCity, selectedBrand, selectedRestaurantId, selectedLocationObj])

  // Comenzi din locația/orașul/brandul/perioada selectată + eventual filtrul de canal
  const channelFilteredOrders = useMemo(() => {
    if (selectedChannel === 'all') return baseFilteredOrders
    return baseFilteredOrders.filter(o => {
      if (selectedChannel === 'kiosk') return o.channel_type === 'kiosk' || o.platform === 'kiosk'
      if (selectedChannel === 'casierie') return o.channel_type === 'casierie' || o.platform === 'casierie' || o.platform === 'IN-STORE'
      if (selectedChannel === 'aggregators') return o.channel_type === 'aggregator' || ['glovo', 'wolt', 'bolt', 'bolt food'].includes(o.platform)
      if (selectedChannel === 'own') return o.channel_type === 'own_delivery'
      return o.platform === selectedChannel
    })
  }, [baseFilteredOrders, selectedChannel])

  // Multi-day authoritative period slices (Syrve OLAP v2 + live today) — 1:1 parity with Dashboard across Săpt./Luna/An/Custom
  const baseFilteredPeriodSlices = useMemo(() => {
    if (!Array.isArray(periodSlices) || dataPeriod !== selectedPeriod || searchQuery.trim()) return null
    const allowedRestIds = selectedLocationObj?.ids ? new Set(selectedLocationObj.ids) : null
    const allowedKitchenKey = selectedLocationObj?.kitchenKey || null
    return periodSlices.filter(sl => {
      if (selectedCity !== 'all') {
        const sCity = getCanonicalCity(sl.city || sl.restaurant_name || '')
        if (sCity !== selectedCity) return false
      }
      if (selectedBrand !== 'all' && sl.brand !== selectedBrand) return false
      if (selectedRestaurantId !== 'all') {
        const matchesId = allowedRestIds ? allowedRestIds.has(sl.restaurant_id) : (sl.restaurant_id === selectedRestaurantId)
        const matchesKitchen = Boolean(allowedKitchenKey && sl.kitchen_key === allowedKitchenKey)
        if (!matchesId && !matchesKitchen) return false
      }
      return true
    })
  }, [periodSlices, dataPeriod, selectedPeriod, searchQuery, selectedCity, selectedBrand, selectedRestaurantId, selectedLocationObj])

  const channelFilteredPeriodSlices = useMemo(() => {
    if (!baseFilteredPeriodSlices) return null
    if (selectedChannel === 'all') return baseFilteredPeriodSlices
    return baseFilteredPeriodSlices.filter(sl => {
      const ch = String(sl.channel || '').toLowerCase()
      if (selectedChannel === 'kiosk') return ch === 'kiosk'
      if (selectedChannel === 'casierie') return ch === 'casierie'
      if (selectedChannel === 'aggregators') return ch === 'glovo' || ch === 'wolt' || ch === 'bolt'
      if (selectedChannel === 'own') return ch === 'direct'
      return ch === selectedChannel
    })
  }, [baseFilteredPeriodSlices, selectedChannel])

  // Sume și KPI-uri calculate dinamic strict pe filtrul activ (locație, oraș, brand, perioadă, canal)
  const calculatedTodaySales = useMemo(() => {
    if (channelFilteredPeriodSlices) {
      return channelFilteredPeriodSlices.reduce((sum, sl) => sum + (Number(sl.revenue) || 0), 0)
    }
    return channelFilteredOrders.reduce((sum, o) => sum + (Number(o.total_amount) || 0), 0)
  }, [channelFilteredPeriodSlices, channelFilteredOrders])

  const calculatedTodayGrossSales = useMemo(() => {
    if (channelFilteredPeriodSlices) {
      return channelFilteredPeriodSlices.reduce((sum, sl) => sum + (Number(sl.grossRevenue) || Number(sl.revenue) || 0), 0)
    }
    return channelFilteredOrders.reduce((sum, o) => sum + (Number(o.gross_amount) || Number(o.total_amount) || 0), 0)
  }, [channelFilteredPeriodSlices, channelFilteredOrders])

  const calculatedOrdersCount = useMemo(() => {
    if (channelFilteredPeriodSlices) {
      return channelFilteredPeriodSlices.reduce((sum, sl) => sum + (Number(sl.count) || 0), 0)
    }
    return channelFilteredOrders.length
  }, [channelFilteredPeriodSlices, channelFilteredOrders])

  const countsByStage = useMemo(() => {
    const c = { cooking: 0, ready: 0, on_way: 0, delivered: 0, problems: 0 }
    channelFilteredOrders.forEach(o => {
      if (o.stage === 'wait_cooking' || o.stage === 'cooking') c.cooking++
      else if (o.stage === 'ready') c.ready++
      else if (o.stage === 'on_way') c.on_way++
      else if (o.stage === 'delivered') c.delivered++
      if (o.problem) c.problems++
    })
    return { ...c, total: channelFilteredOrders.length }
  }, [channelFilteredOrders])

  const calculatedKpis = useMemo(() => {
    let kSum = 0, kCnt = 0
    let wSum = 0, wCnt = 0
    let dSum = 0, dCnt = 0
    let tSum = 0, tCnt = 0
    channelFilteredOrders.forEach(o => {
      const k = Number(o.kitchen_minutes)
      const w = Number(o.courier_wait_minutes)
      const d = Number(o.delivery_minutes)
      const tot = Number(o.total_minutes || o.lead_time_minutes)
      if (k > 0) { kSum += k; kCnt++ }
      if (w > 0) { wSum += w; wCnt++ }
      if (d > 0) { dSum += d; dCnt++ }
      if (tot > 0) { tSum += tot; tCnt++ }
    })
    return {
      in_work_total: countsByStage.cooking + countsByStage.ready + countsByStage.on_way,
      active_in_kitchen: countsByStage.cooking,
      waiting_courier: countsByStage.ready,
      on_way_count: countsByStage.on_way,
      delivered_count: countsByStage.delivered,
      problems_count: countsByStage.problems,
      avg_kitchen_time: kCnt > 0 ? Number((kSum / kCnt).toFixed(1)) : 0,
      avg_courier_wait_time: wCnt > 0 ? Number((wSum / wCnt).toFixed(1)) : 0,
      avg_delivery_time: dCnt > 0 ? Number((dSum / dCnt).toFixed(1)) : 0,
      avg_total_time: tCnt > 0 ? Number((tSum / tCnt).toFixed(1)) : 0
    }
  }, [channelFilteredOrders, countsByStage])

  // Numărătoare canale pentru selector și butoane rapide
  const channelCounts = useMemo(() => {
    let kiosk = 0
    let casierie = 0
    let aggregators = 0
    let own = 0
    if (baseFilteredPeriodSlices) {
      baseFilteredPeriodSlices.forEach(sl => {
        const cnt = Number(sl.count) || 0
        const ch = String(sl.channel || '').toLowerCase()
        if (ch === 'kiosk') kiosk += cnt
        else if (ch === 'casierie') casierie += cnt
        else if (ch === 'direct') own += cnt
        else aggregators += cnt
      })
      return {
        all: kiosk + casierie + aggregators + own,
        kiosk,
        casierie,
        aggregators,
        own
      }
    }
    baseFilteredOrders.forEach(o => {
      if (o.channel_type === 'kiosk' || o.platform === 'kiosk') kiosk++
      else if (o.channel_type === 'casierie' || o.platform === 'casierie' || o.platform === 'IN-STORE') casierie++
      else if (o.channel_type === 'own_delivery') own++
      else aggregators++
    })
    return {
      all: baseFilteredOrders.length,
      kiosk,
      casierie,
      aggregators,
      own
    }
  }, [baseFilteredPeriodSlices, baseFilteredOrders])

  // Paginare & Totaluri Comenzi (Standard SmartDevize Table & Pagination UI Rules)
  const totalFiltered = filteredOrders.length
  const totalPages = rowsPerPage === 9999 ? 1 : (Math.ceil(totalFiltered / rowsPerPage) || 1)
  const safePage = Math.min(Math.max(1, page), totalPages)
  const startIndex = (safePage - 1) * rowsPerPage

  const paginatedOrders = useMemo(() => {
    if (rowsPerPage === 9999) return filteredOrders
    return filteredOrders.slice(startIndex, startIndex + rowsPerPage)
  }, [filteredOrders, rowsPerPage, startIndex])

  // Total vânzări pe pagina curentă
  const pageTotalSales = useMemo(() => {
    return paginatedOrders.reduce((sum, o) => sum + (Number(o.total_amount) || 0), 0)
  }, [paginatedOrders])

  // Total vânzări pe toate comenzile filtrate
  const filteredTotalSales = useMemo(() => {
    return filteredOrders.reduce((sum, o) => sum + (Number(o.total_amount) || 0), 0)
  }, [filteredOrders])

  // Formatare numere & sume cu 2 zecimale exacte (fără rotunjire)
  const formatMoney = (val, decimals = 2) => {
    return new Intl.NumberFormat('ro-RO', {
      style: 'currency',
      currency: 'RON',
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    }).format(Number(val) || 0)
  }

  // Formatare timp scurs cu suport multi-limbă (RU: мин/ч/м, RO/EN: min/h/m)
  const formatElapsed = (minutes) => {
    if (!minutes || minutes < 1) return t('dispatch.just_now', 'Chiar acum')
    const unitMin = language === 'ru' ? 'мин' : 'min'
    const unitH = language === 'ru' ? 'ч' : 'h'
    const unitM = language === 'ru' ? 'м' : 'm'
    if (minutes < 60) return `${minutes} ${unitMin}`
    const h = Math.floor(minutes / 60)
    const m = minutes % 60
    return `${h}${unitH} ${m}${unitM}`
  }

  // Formatare interval dată cu suport multi-limbă (RU, RO, EN)
  const formatPeriodDateRange = (rangeStr, lang) => {
    if (!rangeStr) return ''
    const monthsRo = ['Ianuarie', 'Februarie', 'Martie', 'Aprilie', 'Mai', 'Iunie', 'Iulie', 'August', 'Septembrie', 'Octombrie', 'Noiembrie', 'Decembrie']
    const monthsRu = ['Января', 'Февраля', 'Марта', 'Апреля', 'Мая', 'Июня', 'Июля', 'Августа', 'Сентября', 'Октября', 'Ноября', 'Декабря']
    const monthsEn = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

    let res = String(rangeStr)
    if (lang === 'ru') {
      monthsRo.forEach((roM, idx) => {
        res = res.replace(new RegExp(roM, 'gi'), monthsRu[idx])
      })
      res = res.replace(/Anul\s+/gi, 'Год ')
      res = res.replace(/Total Istoric/gi, 'Все Время')
    } else if (lang === 'en') {
      monthsRo.forEach((roM, idx) => {
        res = res.replace(new RegExp(roM, 'gi'), monthsEn[idx])
      })
      res = res.replace(/Anul\s+/gi, 'Year ')
      res = res.replace(/Total Istoric/gi, 'All Time')
    }
    return res
  }

  // Formatare tip servire (În sală / La pachet) multi-limbă
  const formatDiningOption = (option, lang) => {
    const opt = (option || '').toLowerCase()
    if (opt.includes('pachet') || opt.includes('takeaway') || opt.includes('собой') || opt.includes('вынос')) {
      if (lang === 'ru') return 'С собой'
      if (lang === 'en') return 'Takeaway'
      return 'La Pachet'
    }
    if (opt.includes('mas') || opt.includes('dine') || opt.includes('зале')) {
      if (lang === 'ru') return 'В зале'
      if (lang === 'en') return 'Dine-in'
      return 'La Masă'
    }
    return option || (lang === 'ru' ? 'В зале' : lang === 'en' ? 'Dine-in' : 'La Masă')
  }

  // Formatare metodă de plată (Card / Cash) multi-limbă
  const formatPaymentMethod = (method, isCash, isCard, lang) => {
    const cash = isCash || (method || '').toLowerCase().includes('cash') || (method || '').toLowerCase().includes('numerar')
    if (cash) {
      if (lang === 'ru') return 'Наличные'
      if (lang === 'en') return 'Cash'
      return 'Cash'
    }
    if (lang === 'ru') return 'Карта'
    if (lang === 'en') return 'Card'
    return 'Card'
  }

  // Helpers badge status & culori SLA
  const getTimingColor = (minutes, targetMax) => {
    if (minutes <= targetMax) return 'text-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800'
    if (minutes <= targetMax * 1.35) return 'text-amber-500 bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800'
    return 'text-rose-500 bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800'
  }

  const getStageBadge = (stage, ord = null) => {
    switch (stage) {
      case 'wait_cooking':
        return {
          isFinalized: false,
          label: language === 'ru' ? 'В ожидании' : language === 'en' ? 'Wait Kitchen' : 'În Așteptare Bucătărie',
          icon: <Clock size={12} className="animate-spin text-amber-600 dark:text-amber-400" />,
          classes: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800'
        }
      case 'cooking':
        return {
          isFinalized: false,
          label: language === 'ru' ? 'В приготовлении' : language === 'en' ? 'Cooking' : 'În Bucătărie',
          icon: <ChefHat size={12} className="animate-pulse text-blue-600 dark:text-blue-400" />,
          classes: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800'
        }
      case 'ready':
        return {
          isFinalized: false,
          label: language === 'ru' ? 'Ждет курьера' : language === 'en' ? 'Waiting Courier' : 'Așteaptă Curier',
          icon: <Flame size={12} className="text-purple-600 dark:text-purple-400" />,
          classes: 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/50 dark:text-purple-300 dark:border-purple-800'
        }
      case 'on_way':
        return {
          isFinalized: false,
          label: language === 'ru' ? 'У курьера (В пути)' : language === 'en' ? 'On the Way' : 'La Curier (Pe drum)',
          icon: <Bike size={12} className="animate-bounce text-indigo-600 dark:text-indigo-400" />,
          classes: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800'
        }
      default: {
        const isRestaurant = ord?.channel_type === 'kiosk' || ord?.channel_type === 'casierie' || ord?.platform === 'kiosk' || ord?.platform === 'casierie' || ord?.platform === 'IN-STORE'
        return {
          isFinalized: true,
          label: isRestaurant ? t('dispatch.badge_served', 'Servit în Restaurant') : t('dispatch.badge_delivered', 'Livrat'),
          icon: <CheckCircle2 size={12} className="text-emerald-600 dark:text-emerald-400" />,
          classes: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
        }
      }
    }
  }

  return (
    <div className="w-full space-y-3 pb-8 animate-in fade-in duration-300">

      {/* ─── 1. TOP HEADER & OPERATIONAL CONTROLS (Apple HIG Calm Header) ─── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5">
          <h1 className="text-[18px] font-semibold tracking-[-0.02em] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {t('dispatch.title', 'Dispecerat Live')}
          </h1>
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold text-[#0A7B5C] dark:text-emerald-400 bg-emerald-500/10">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
            Live
          </span>
        </div>

        {/* Butoane acțiune — Apple Secondary Bezel Controls (buttons.md) */}
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[12px] text-[#6E6E73] dark:text-[#8E8E93] font-medium tabular-nums">
            {t('dispatch.last_sync', 'Actualizat:')} {lastUpdated.toLocaleTimeString(language === 'ru' ? 'ru-RU' : language === 'en' ? 'en-US' : 'ro-RO', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
          </span>

          <button
            type="button"
            onClick={() => setIsAutoRefreshEnabled(!isAutoRefreshEnabled)}
            className="apple-btn-secondary tabular-nums"
            title="Auto-refresh la 5 minute"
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
              t('dispatch.auto_refresh_off', 'Pauză Live')
            )}
          </button>

          <button
            type="button"
            onClick={() => fetchData(false, true)}
            disabled={loading}
            className="apple-btn-secondary"
          >
            <RotateCw size={12} className={loading ? 'animate-spin text-[#0A7B5C]' : ''} />
            <span>{t('dispatch.refresh_now', 'Reîmprospătează')}</span>
          </button>
        </div>
      </div>

      {/* ─── 2. HIGH-DENSITY FILTER BAR (ALL IN A SINGLE ROW) ─── */}
      <div className={`px-3 py-2 rounded-xl border transition-colors relative z-20 ${isDark ? 'bg-slate-900/90 border-slate-800' : 'bg-white border-slate-200 shadow-xs'
        }`}>
        <div className="flex items-center gap-2 flex-wrap text-xs">

          {/* Selector Oraș */}
          <div className="flex items-center gap-1 shrink-0">
            <span className="text-slate-400 flex items-center shrink-0" title={t('common.city', 'Oraș')}>
              <MapPin size={12} />
            </span>
            <select
              value={selectedCity}
              onChange={(e) => handleCityChange(e.target.value)}
              disabled={availableCities.filter(c => c !== 'all').length === 1}
              className={`text-xs font-bold rounded-lg px-2.5 py-1 border transition-colors outline-none cursor-pointer ${isDark
                  ? 'bg-slate-800 border-slate-700 text-white hover:border-slate-600'
                  : 'bg-slate-50 border-slate-200 text-slate-800 hover:border-slate-300'
                }`}
            >
              {availableCities.filter(c => c !== 'all').length !== 1 && (
                <option value="all">{t('dispatch.filter_all_cities', 'Toate Orașele')}</option>
              )}
              {availableCities.filter(c => c !== 'all').map(city => (
                <option key={city} value={city}>{city}</option>
              ))}
            </select>
          </div>

          {/* Selector Brand (cu Avatare Oficiale de Brand) */}
          <div ref={brandPickerRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => {
                if (availableBrands.length > 1) setIsBrandPickerOpen(!isBrandPickerOpen)
              }}
              className={`text-xs font-bold rounded-lg px-2.5 py-1 border transition-colors outline-none cursor-pointer flex items-center gap-1.5 select-none ${isBrandPickerOpen
                  ? 'border-emerald-500 ring-2 ring-emerald-500/20'
                  : selectedBrand !== 'all'
                    ? isDark ? 'bg-slate-800 border-emerald-600 text-white' : 'bg-emerald-50/50 border-emerald-300 text-emerald-900'
                    : isDark
                      ? 'bg-slate-800 border-slate-700 text-white hover:border-slate-600'
                      : 'bg-slate-50 border-slate-200 text-slate-800 hover:border-slate-300'
                }`}
              title={t('common.brand', 'Brand')}
            >
              {selectedBrand !== 'all' ? (
                <BrandAvatar brand={selectedBrand} size={16} className="rounded-full shrink-0 shadow-2xs" />
              ) : (
                <span className="text-slate-400 flex items-center shrink-0">
                  <Store size={12} />
                </span>
              )}
              <span className="truncate max-w-[130px]">
                {selectedBrand !== 'all' ? selectedBrand : t('dispatch.filter_all_brands', 'Toate Brandurile')}
              </span>
              {selectedBrand !== 'all' && availableBrands.length > 1 ? (
                <span
                  onClick={(e) => {
                    e.stopPropagation()
                    handleBrandChange('all')
                    setIsBrandPickerOpen(false)
                  }}
                  className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                  title="Resetează brand"
                >
                  <X size={11} />
                </span>
              ) : availableBrands.length > 1 ? (
                <ChevronDown size={11} className={`text-slate-400 transition-transform duration-150 ${isBrandPickerOpen ? 'rotate-180 text-emerald-500' : ''}`} />
              ) : null}
            </button>

            {/* Dropdown flotant cu avatare branduri */}
            {isBrandPickerOpen && availableBrands.length > 1 && (
              <div className={`absolute left-0 mt-1 z-50 w-56 rounded-xl shadow-2xl border overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-100 ${isDark ? 'bg-slate-900 border-slate-700 text-white' : 'bg-white border-slate-200 text-slate-900'
                }`}>
                <div className={`px-3 py-2 border-b text-[10px] font-bold uppercase tracking-wider flex items-center justify-between ${isDark ? 'border-slate-800 bg-slate-800/80 text-slate-400' : 'border-slate-100 bg-slate-50 text-slate-500'
                  }`}>
                  <span>{language === 'ru' ? 'Выберите Бренд' : language === 'en' ? 'Select Brand' : 'Selectează Brand'}</span>
                  <span className="text-[10px] text-slate-400 tabular-nums">
                    {availableBrands.length} {language === 'ru' ? 'брендов' : language === 'en' ? 'brands' : 'branduri'}
                  </span>
                </div>

                <div className="p-1 space-y-0.5 max-h-64 overflow-y-auto custom-scrollbar">
                  {/* Toate Brandurile */}
                  <button
                    type="button"
                    onClick={() => {
                      handleBrandChange('all')
                      setIsBrandPickerOpen(false)
                    }}
                    className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors flex items-center justify-between gap-2 cursor-pointer ${selectedBrand === 'all'
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 font-bold'
                        : isDark ? 'hover:bg-slate-800 text-slate-200' : 'hover:bg-slate-100 text-slate-800'
                      }`}
                  >
                    <div className="flex items-center gap-2">
                      <div className="w-5 h-5 rounded-full bg-slate-200 dark:bg-slate-700 flex items-center justify-center text-slate-500 shrink-0">
                        <Store size={11} />
                      </div>
                      <span className="font-semibold">{t('dispatch.filter_all_brands', 'Toate Brandurile')}</span>
                    </div>
                    {brandCounts.all > 0 && (
                      <span className="text-[10px] tabular-nums text-slate-400 px-1.5 py-0.2 rounded-full bg-slate-100 dark:bg-slate-800">
                        {brandCounts.all}
                      </span>
                    )}
                  </button>

                  {/* Fiecare Brand cu Avatar Oficial */}
                  {availableBrands.map(brandName => {
                    const isSelected = selectedBrand === brandName
                    const count = brandCounts[brandName] || 0
                    return (
                      <button
                        key={brandName}
                        type="button"
                        onClick={() => {
                          handleBrandChange(brandName)
                          setIsBrandPickerOpen(false)
                        }}
                        className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors flex items-center justify-between gap-2 cursor-pointer ${isSelected
                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 font-bold'
                            : isDark ? 'hover:bg-slate-800 text-slate-200' : 'hover:bg-slate-100 text-slate-800'
                          }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <BrandAvatar brand={brandName} size={22} className="rounded-full shrink-0 shadow-xs" />
                          <span className="truncate font-semibold">{brandName}</span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {count > 0 && (
                            <span className="text-[10px] tabular-nums text-slate-400 px-1.5 py-0.2 rounded-full bg-slate-100 dark:bg-slate-800">
                              {count}
                            </span>
                          )}
                          {isSelected && <Check size={13} className="text-emerald-500 shrink-0" />}
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Selector Punct de Lucru (Searchable cu Bară de Căutare Rapidă) */}
          <div ref={locationPickerRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => {
                if (!isLocationPickerOpen) setLocationSearch('')
                setIsLocationPickerOpen(!isLocationPickerOpen)
              }}
              className={`text-xs font-bold rounded-lg px-2.5 py-1 border transition-colors outline-none cursor-pointer flex items-center gap-1.5 max-w-[240px] select-none ${isLocationPickerOpen
                  ? 'border-emerald-500 ring-2 ring-emerald-500/20'
                  : isDark
                    ? 'bg-slate-800 border-slate-700 text-white hover:border-slate-600'
                    : 'bg-slate-50 border-slate-200 text-slate-800 hover:border-slate-300'
                }`}
              title={t('common.restaurant', 'Punct Lucru')}
            >
              <span className="text-slate-400 flex items-center shrink-0">
                <Store size={12} />
              </span>
              <span className="truncate">
                {selectedLocationObj
                  ? `${selectedLocationObj.label}`
                  : t('dispatch.filter_all_locations', `Toate Punctele (${filteredRestaurantsForSelector.length})`, { count: filteredRestaurantsForSelector.length })}
              </span>
              {selectedRestaurantId !== 'all' ? (
                <span
                  onClick={(e) => {
                    e.stopPropagation()
                    setSelectedRestaurantId('all')
                    setPage(1)
                  }}
                  className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                  title="Resetează"
                >
                  <X size={11} />
                </span>
              ) : (
                <ChevronDown size={11} className={`text-slate-400 transition-transform duration-150 ${isLocationPickerOpen ? 'rotate-180 text-emerald-500' : ''}`} />
              )}
            </button>

            {/* Dropdown flotant cu bară de căutare dedicată */}
            {isLocationPickerOpen && (
              <div className={`absolute left-0 mt-1 z-50 w-80 max-w-[90vw] rounded-xl shadow-2xl border overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-100 ${isDark ? 'bg-slate-900 border-slate-700 text-white' : 'bg-white border-slate-200 text-slate-900'
                }`}>
                {/* Search Header */}
                <div className={`p-2 border-b ${isDark ? 'border-slate-800 bg-slate-800/80' : 'border-slate-100 bg-slate-50'}`}>
                  <div className="relative">
                    <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    <input
                      ref={locationSearchInputRef}
                      type="text"
                      value={locationSearch}
                      onChange={(e) => setLocationSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          setIsLocationPickerOpen(false)
                        } else if (e.key === 'Enter') {
                          e.preventDefault()
                          if (filteredLocationOptions.length > 0) {
                            setSelectedRestaurantId(filteredLocationOptions[0].value)
                            setPage(1)
                            setIsLocationPickerOpen(false)
                            setLocationSearch('')
                          }
                        }
                      }}
                      placeholder={language === 'ru' ? 'Поиск точки, города, бренда...' : language === 'en' ? 'Search location, city, brand...' : 'Caută punct de lucru, oraș, brand...'}
                      className={`w-full pl-8 pr-7 py-1 text-xs font-semibold rounded-lg border outline-none transition-colors ${isDark
                          ? 'bg-slate-900 border-slate-700 text-white placeholder-slate-500 focus:border-emerald-500'
                          : 'bg-white border-slate-200 text-slate-900 placeholder-slate-400 focus:border-emerald-500'
                        }`}
                    />
                    {locationSearch && (
                      <button
                        type="button"
                        onClick={() => setLocationSearch('')}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-0.5"
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                  <div className="flex items-center justify-between px-1 mt-1 text-[10px] text-slate-400 font-semibold">
                    <span>{filteredLocationOptions.length} {language === 'ru' ? 'из' : language === 'en' ? 'of' : 'din'} {restaurantOptions.length} {language === 'ru' ? 'точек' : language === 'en' ? 'locations' : 'puncte'}</span>
                    {locationSearch && <span className="text-emerald-500 font-bold">{language === 'ru' ? 'Поиск активен' : language === 'en' ? 'Filter active' : 'Filtrare activă'}</span>}
                  </div>
                </div>

                {/* Options List */}
                <div className="max-h-64 overflow-y-auto custom-scrollbar p-1 space-y-0.5">
                  {/* All Option */}
                  {!locationSearch.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedRestaurantId('all')
                        setPage(1)
                        setIsLocationPickerOpen(false)
                      }}
                      className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-bold flex items-center justify-between transition-colors cursor-pointer ${selectedRestaurantId === 'all'
                          ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : isDark ? 'hover:bg-slate-800 text-slate-300' : 'hover:bg-slate-100 text-slate-700'
                        }`}
                    >
                      <span>{t('dispatch.filter_all_locations', `Toate Punctele (${filteredRestaurantsForSelector.length})`, { count: filteredRestaurantsForSelector.length })}</span>
                      {selectedRestaurantId === 'all' && <Check size={13} className="text-emerald-600 dark:text-emerald-400 shrink-0" />}
                    </button>
                  )}

                  {filteredLocationOptions.length === 0 ? (
                    <div className="py-6 px-3 text-center text-xs text-slate-400 italic">
                      {language === 'ru' ? `Ничего не найдено по запросу „${locationSearch}”` : language === 'en' ? `No results matching "${locationSearch}"` : `Niciun rezultat conform „${locationSearch}”`}
                    </div>
                  ) : (
                    filteredLocationOptions.map((opt) => {
                      const isSelected = String(selectedRestaurantId) === String(opt.value)
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => {
                            setSelectedRestaurantId(opt.value)
                            setPage(1)
                            setIsLocationPickerOpen(false)
                            setLocationSearch('')
                          }}
                          className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors flex items-center justify-between gap-2 cursor-pointer ${isSelected
                              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 font-bold'
                              : isDark ? 'hover:bg-slate-800 text-slate-200' : 'hover:bg-slate-100 text-slate-800'
                            }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {opt.avatar}
                            <div className="min-w-0">
                              <div className={`truncate ${isSelected ? 'font-bold' : 'font-semibold'}`}>
                                {opt.label}
                              </div>
                              {opt.sublabel && (
                                <div className="text-[10px] text-slate-400 truncate font-normal">
                                  {opt.sublabel}
                                </div>
                              )}
                            </div>
                          </div>

                          {isSelected && <Check size={13} className="text-emerald-600 dark:text-emerald-400 shrink-0" />}
                        </button>
                      )
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Divider subtil */}
          <div className="h-4 w-px bg-slate-200 dark:bg-slate-800 shrink-0 mx-0.5" />

          {/* Filtru de Perioadă — Apple Segmented Control (scrollable on narrow mobile) */}
          <div className="flex items-center gap-1.5 max-w-full min-w-0">
            <span className="text-slate-400 flex items-center shrink-0" title={t('dispatch.period_filter_label', 'Perioadă:')}>
              <Calendar size={12} />
            </span>
            <div role="group" className="apple-segmented max-w-full overflow-x-auto">
              {PERIOD_OPTIONS.map(opt => {
                const isSelected = selectedPeriod === opt.key
                const fullLabel = t(opt.labelKey, opt.fallback)
                const shortLabel = getShortPeriodLabel(opt.key, language)
                return (
                  <button
                    key={opt.key}
                    type="button"
                    id={`dispatch-period-${opt.key}`}
                    onClick={() => handlePeriodChange(opt.key)}
                    title={fullLabel}
                    className={`apple-segment !h-[26px] !px-2.5 !text-[11px] select-none ${isSelected ? 'apple-segment-active' : ''
                      }`}
                  >
                    {shortLabel}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Resetare filtre */}
          {(selectedCity !== 'all' || selectedBrand !== 'all' || selectedRestaurantId !== 'all' || selectedChannel !== 'all' || selectedPeriod !== 'today') && (
            <button
              onClick={handleResetFilters}
              className="text-[11px] font-bold text-rose-500 hover:text-rose-600 px-2 py-0.5 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50/80 dark:bg-rose-950/40 flex items-center gap-1 transition-colors cursor-pointer select-none shrink-0"
            >
              <X size={11} /> Reset
            </button>
          )}

          {/* Clickable Apple Liquid Glass Calendar Picker */}
          <div className="ml-auto shrink-0">
            <AppleDateRangePicker
              period={selectedPeriod}
              customRange={customRange}
              displayLabel={
                selectedPeriod === 'custom' && customRange?.from
                  ? formatYmdRangeDisplay(customRange.from, customRange.to || customRange.from, language)
                  : (livePeriodDateRange ? formatPeriodDateRange(livePeriodDateRange, language) : '')
              }
              onSelectRange={handleCustomRangeSelect}
              onSelectPreset={handlePeriodChange}
              align="right"
              variant="neutral"
            />
          </div>
        </div>
      </div>

      {/* ─── 3. TOP LIVE KPIS CARDS (macOS Tahoe Metrics) ─── */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5">

        {/* KPI 1: Vânzări */}
        <div className={`p-3.5 rounded-2xl border flex flex-col justify-between transition-colors ${isDark ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200 shadow-xs'
          }`}>
          <div className="flex items-center justify-between gap-1.5 text-[11.5px] font-medium text-slate-500 dark:text-slate-400">
            <span className="truncate">
              {selectedPeriod === 'today'
                ? t('dispatch.kpi_today_sales', 'Vânzări Azi')
                : t('dispatch.kpi_sales_period', `Vânzări (${currentPeriodLabel})`, { period: currentPeriodLabel })}
            </span>
            <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0"></span>
          </div>
          <div className={`mt-1.5 transition-opacity duration-150 ${loading && dataPeriod !== selectedPeriod ? 'opacity-50' : 'opacity-100'}`}>
            <div className={`text-[15px] sm:text-[18px] font-bold tracking-tight tabular-nums leading-tight truncate ${isDark ? 'text-white' : 'text-slate-900'}`}>
              {formatMoney(calculatedTodaySales)}
            </div>
            {calculatedTodayGrossSales > calculatedTodaySales + 1 && (
              <div className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400 mt-0.5 truncate tabular-nums">
                {formatMoney(calculatedTodayGrossSales, 0)} {language === 'ru' ? 'без скидки' : language === 'en' ? 'gross' : 'fără reducere'}
              </div>
            )}
            <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums truncate">
              {selectedPeriod === 'today'
                ? t('dispatch.orders_count_today', `${calculatedOrdersCount} bonuri`, { count: calculatedOrdersCount })
                : t('dispatch.orders_count_period', `${calculatedOrdersCount} bonuri (${currentPeriodLabel})`, { count: calculatedOrdersCount, period: currentPeriodLabel })}
            </div>
          </div>
        </div>

        {/* KPI 2: Bonuri în Lucru */}
        <div className={`p-3.5 rounded-2xl border flex flex-col justify-between transition-colors ${isDark ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200 shadow-xs'
          }`}>
          <div className="flex items-center justify-between gap-1.5 text-[11.5px] font-medium text-slate-500 dark:text-slate-400">
            <span className="truncate">{t('dispatch.kpi_active_receipts', 'Bonuri în Lucru')}</span>
            <ChefHat size={14} className="text-[#047857] dark:text-[#10B981] shrink-0" />
          </div>
          <div className="mt-1.5">
            <div className="text-[20px] font-bold tracking-tight tabular-nums text-[#047857] dark:text-[#10B981] leading-tight">
              {calculatedKpis.in_work_total}
            </div>
            <div className="text-[11px] text-slate-400 mt-1 tabular-nums truncate">
              {calculatedKpis.active_in_kitchen} {t('dispatch.tab_cooking', 'în bucătărie').toLowerCase()} · {calculatedKpis.waiting_courier} {t('dispatch.kpi_waiting_courier', 'așteaptă curier')}
            </div>
          </div>
        </div>

        {/* KPI 3: Timp Mediu Bucătărie (SLA <= 15 min) */}
        <div className={`p-3.5 rounded-2xl border flex flex-col justify-between transition-colors ${isDark ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200 shadow-xs'
          }`}>
          <div className="flex items-center justify-between gap-1 text-[11.5px] font-medium text-slate-500 dark:text-slate-400">
            <span className="truncate">{t('dispatch.kpi_kitchen_timing', 'Timp Bucătărie')}</span>
            <span className="text-[10px] font-medium text-slate-400 shrink-0 tabular-nums">≤15{language === 'ru' ? 'м' : 'm'}</span>
          </div>
          <div className="mt-1.5">
            <div className="flex items-baseline gap-1">
              <span className="text-[20px] font-bold tracking-tight tabular-nums text-slate-900 dark:text-white leading-tight">{calculatedKpis.avg_kitchen_time > 0 ? calculatedKpis.avg_kitchen_time : '—'}</span>
              {calculatedKpis.avg_kitchen_time > 0 && <span className="text-[11px] font-medium text-slate-400">{language === 'ru' ? 'мин' : 'min'}</span>}
            </div>
            <div className="mt-1">
              <span className={`inline-block px-2 py-0.5 rounded-full text-[10.5px] font-semibold border ${getTimingColor(calculatedKpis.avg_kitchen_time, 15)}`}>
                {calculatedKpis.avg_kitchen_time <= 15 ? t('dispatch.sla_ok_kitchen', 'În grafic SLA') : t('dispatch.sla_over_kitchen', 'Depășire SLA')}
              </span>
            </div>
          </div>
        </div>

        {/* KPI 4: Așteptare Curier (SLA <= 8 min) */}
        <div className={`p-3.5 rounded-2xl border flex flex-col justify-between transition-colors ${isDark ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200 shadow-xs'
          }`}>
          <div className="flex items-center justify-between gap-1 text-[11.5px] font-medium text-slate-500 dark:text-slate-400">
            <span className="truncate">{t('dispatch.kpi_courier_wait', 'Așteptare Curier')}</span>
            <span className="text-[10px] font-medium text-slate-400 shrink-0 tabular-nums">≤8{language === 'ru' ? 'м' : 'm'}</span>
          </div>
          <div className="mt-1.5">
            <div className="flex items-baseline gap-1">
              <span className="text-[20px] font-bold tracking-tight tabular-nums text-slate-900 dark:text-white leading-tight">{calculatedKpis.avg_courier_wait_time > 0 ? calculatedKpis.avg_courier_wait_time : '—'}</span>
              {calculatedKpis.avg_courier_wait_time > 0 && <span className="text-[11px] font-medium text-slate-400">{language === 'ru' ? 'мин' : 'min'}</span>}
            </div>
            <div className="mt-1">
              <span className={`inline-block px-2 py-0.5 rounded-full text-[10.5px] font-semibold border ${getTimingColor(calculatedKpis.avg_courier_wait_time, 8)}`}>
                {calculatedKpis.avg_courier_wait_time <= 8 ? t('dispatch.sla_fast_courier', 'Ridicări Rapide') : t('dispatch.sla_high_wait_courier', 'Așteptare Mare')}
              </span>
            </div>
          </div>
        </div>

        {/* KPI 5: Timp Livrare (SLA <= 30 min) */}
        <div className={`p-3.5 rounded-2xl border flex flex-col justify-between transition-colors ${isDark ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200 shadow-xs'
          }`}>
          <div className="flex items-center justify-between gap-1 text-[11.5px] font-medium text-slate-500 dark:text-slate-400">
            <span className="truncate">{t('dispatch.kpi_delivery_time', 'Timp Livrare')}</span>
            <span className="text-[10px] font-medium text-slate-400 shrink-0 tabular-nums">≤30{language === 'ru' ? 'м' : 'm'}</span>
          </div>
          <div className="mt-1.5">
            <div className="flex items-baseline gap-1">
              <span className="text-[20px] font-bold tracking-tight tabular-nums text-slate-900 dark:text-white leading-tight">{calculatedKpis.avg_delivery_time > 0 ? calculatedKpis.avg_delivery_time : '—'}</span>
              {calculatedKpis.avg_delivery_time > 0 && <span className="text-[11px] font-medium text-slate-400">{language === 'ru' ? 'мин' : 'min'}</span>}
            </div>
            <div className="mt-1">
              <span className={`inline-block max-w-full truncate px-2 py-0.5 rounded-full text-[10.5px] font-semibold border ${getTimingColor(calculatedKpis.avg_delivery_time, 30)}`}>
                {calculatedKpis.on_way_count} {t('dispatch.tab_on_way', 'pe drum')}
              </span>
            </div>
          </div>
        </div>

        {/* KPI 6: Timp Total Ciclu (SLA <= 45 min) */}
        <div className={`p-3.5 rounded-2xl border flex flex-col justify-between transition-colors ${isDark ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200 shadow-xs'
          }`}>
          <div className="flex items-center justify-between gap-1 text-[11.5px] font-medium text-slate-500 dark:text-slate-400">
            <span className="truncate">{t('dispatch.kpi_total_time', 'Timp Total Ciclu')}</span>
            <span className="text-[10px] font-medium text-slate-400 shrink-0 tabular-nums">≤45{language === 'ru' ? 'м' : 'm'}</span>
          </div>
          <div className="mt-1.5">
            <div className="flex items-baseline gap-1">
              <span className="text-[20px] font-bold tracking-tight tabular-nums text-slate-900 dark:text-white leading-tight">{calculatedKpis.avg_total_time > 0 ? calculatedKpis.avg_total_time : '—'}</span>
              {calculatedKpis.avg_total_time > 0 && <span className="text-[11px] font-medium text-slate-400">{language === 'ru' ? 'мин' : 'min'}</span>}
            </div>
            <div className="mt-1">
              <span className={`inline-block px-2 py-0.5 rounded-full text-[10.5px] font-semibold border ${getTimingColor(calculatedKpis.avg_total_time, 45)}`}>
                {calculatedKpis.avg_total_time <= 45 ? t('dispatch.sla_ok_total', 'Timp Optim') : t('dispatch.sla_attention_total', 'Atenție Timp')}
              </span>
            </div>
          </div>
        </div>

      </div>

      {/* ─── 4. TABEL OPERAȚIONAL LIVE (TABELUL DE COMENZI REALE) ─── */}
      <div className={`p-3.5 rounded-xl border transition-colors ${isDark ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200 shadow-xs'
        }`}>

        {/* Header modul comenzi & Căutare */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-2.5 mb-2.5 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold shrink-0">
              <ShoppingBag size={15} />
            </div>
            <h2 className="text-sm font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
              <span>
                {searchQuery.trim()
                  ? (language === 'ru'
                    ? `Поиск «${searchQuery.trim()}» · Весь архив`
                    : language === 'en'
                      ? `Search «${searchQuery.trim()}» · All history`
                      : `Rezultate «${searchQuery.trim()}» · Tot istoricul`)
                  : selectedPeriod === 'today'
                    ? t('dispatch.table_title_clean', 'Tabel Operațional Live „Azi”')
                    : t('dispatch.table_title_dynamic', `Tabel Operațional «${currentPeriodLabel}»`, { period: currentPeriodLabel })}
              </span>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-black bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 tabular-nums">
                {isSearchingServer ? '…' : `${totalFiltered} ${t('common.orders', 'comenzi')}`}
              </span>
            </h2>
          </div>

          {/* Căutare rapidă în comenzi (toate ultimele 8 zile) */}
          <div className="relative w-full sm:w-80 md:w-96">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
            <input
              type="text"
              inputMode="search"
              placeholder={t('dispatch.search_placeholder', 'Caută nr. bon, client, curier...')}
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value)
                setPage(1)
              }}
              className={`w-full pl-9 ${searchQuery ? 'pr-24' : 'pr-3'} py-1.5 text-[16px] sm:text-xs font-medium rounded-full border transition-all outline-none touch-manipulation ${isDark
                  ? 'bg-slate-800/80 border-slate-700 text-white placeholder-slate-500 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500'
                  : 'bg-slate-50 border-slate-200 text-slate-900 placeholder-slate-400 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500'
                }`}
            />
            {searchQuery && (
              <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
                <span className="bg-emerald-600 text-white rounded-full px-1.5 py-0.5 text-[10px] font-bold tracking-tight whitespace-nowrap shadow-xs tabular-nums">
                  {isSearchingServer
                    ? (language === 'ru' ? 'Поиск…' : language === 'en' ? 'Searching…' : 'Caută…')
                    : `${totalFiltered} ${language === 'ru' ? 'найд.' : language === 'en' ? 'found' : 'găsite'}`}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('')
                    setPage(1)
                  }}
                  className="p-1 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
                  title="Șterge căutarea"
                >
                  <X size={12} />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Toolbar Unificat (1 Singur Rând pe Laptop): Apple Segmented Control Etape + Canale */}
        <div className="flex flex-wrap xl:flex-nowrap items-center justify-between gap-2 pb-3 mb-1">
          {/* Tab-uri de filtrare status comenzi — Apple Segmented Control */}
          <div role="group" aria-label={t('dispatch.stage_filter_label', 'Etapă comenzi')} className="apple-segmented max-w-full overflow-x-auto">
            {[
              { id: 'all', label: language === 'ru' ? 'Все' : language === 'en' ? 'All' : 'Toate', title: t('dispatch.tab_all_orders', 'Toate Comenzile'), count: countsByStage.total, icon: null },
              { id: 'cooking', label: language === 'ru' ? 'Кухня' : language === 'en' ? 'Kitchen' : 'Bucătărie', title: t('dispatch.tab_cooking', 'În Bucătărie'), count: countsByStage.cooking, icon: ChefHat },
              { id: 'ready', label: language === 'ru' ? 'Ожидают' : language === 'en' ? 'Ready' : 'Gata', title: t('dispatch.tab_ready', 'Așteaptă Curier'), count: countsByStage.ready, icon: Clock },
              { id: 'on_way', label: language === 'ru' ? 'В пути' : language === 'en' ? 'On Way' : 'La Curier', title: t('dispatch.tab_on_way', 'La Curier'), count: countsByStage.on_way, icon: Bike },
              { id: 'delivered', label: language === 'ru' ? 'Доставлены' : language === 'en' ? 'Delivered' : 'Livrate', title: selectedPeriod === 'today' ? t('dispatch.tab_delivered', 'Livrate Azi') : `${t('dispatch.tab_delivered_only', 'Livrate')} (${currentPeriodLabel})`, count: countsByStage.delivered, icon: CheckCircle2 },
              { id: 'problems', label: language === 'ru' ? 'Жалобы' : language === 'en' ? 'Issues' : 'Sesizări', title: t('dispatch.tab_problems', 'Sesizări / Probleme'), count: countsByStage.problems, alert: true, icon: AlertTriangle }
            ].map(tab => {
              const isTabActive = activeTab === tab.id
              const TabIcon = tab.icon
              return (
                <button
                  key={tab.id}
                  type="button"
                  title={tab.title}
                  onClick={() => {
                    setActiveTab(tab.id)
                    setPage(1)
                  }}
                  className={`apple-segment !h-[26px] !px-2 !gap-1 !text-[11px] whitespace-nowrap select-none ${isTabActive ? 'apple-segment-active' : ''
                    } ${tab.alert && tab.count > 0 && !isTabActive ? '!text-rose-600 dark:!text-rose-400' : ''}`}
                >
                  {TabIcon && (
                    <TabIcon
                      size={11}
                      className={
                        isTabActive
                          ? 'text-white'
                          : tab.alert && tab.count > 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-[#6E6E73] dark:text-[#8E8E93]'
                      }
                    />
                  )}
                  <span>{tab.label}</span>
                  <span className={`text-[10px] tabular-nums ${isTabActive ? 'text-white/90 font-semibold' : 'text-[#6E6E73] dark:text-[#8E8E93]'}`}>
                    {tab.count}
                  </span>
                </button>
              )
            })}
          </div>

          {/* Filtre Rapide Canal — Apple Segmented Control aliniat pe același rând */}
          <div role="group" aria-label={t('dispatch.channel_filter_label', 'Canal')} className="apple-segmented max-w-full overflow-x-auto shrink-0">
            {[
              { id: 'kiosk', label: language === 'ru' ? 'Киоск' : 'Kiosk', fullLabel: language === 'ru' ? 'Киоск' : 'Smart Kiosk', count: channelCounts.kiosk, icon: Monitor },
              { id: 'casierie', label: language === 'ru' ? 'Касса' : 'POS', fullLabel: language === 'ru' ? 'Касса (POS)' : language === 'en' ? 'Cashier (POS)' : 'Casierie (POS)', count: channelCounts.casierie, icon: Receipt },
              { id: 'aggregators', label: language === 'ru' ? 'Агрегаторы' : language === 'en' ? 'Apps' : 'Agregatori', fullLabel: language === 'ru' ? 'Агрегаторы' : language === 'en' ? 'Aggregators' : 'Agregatori', count: channelCounts.aggregators, icon: Bike },
              ...(channelCounts.own > 0 ? [{ id: 'own', label: language === 'ru' ? 'Сайт' : language === 'en' ? 'Direct' : 'Propriu', fullLabel: language === 'ru' ? 'Сайт/Приложение' : language === 'en' ? 'Own App' : 'Livrare Proprie', count: channelCounts.own, icon: Globe }] : [])
            ].map(ch => {
              const isChActive = selectedChannel === ch.id
              const ChIcon = ch.icon
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => handleChannelChange(isChActive ? 'all' : ch.id)}
                  title={isChActive ? (language === 'ru' ? 'Сбросить фильтр канала' : language === 'en' ? 'Clear channel filter' : 'Click pentru a anula filtrul') : ch.fullLabel}
                  className={`apple-segment !h-[26px] !px-2 !gap-1 !text-[11px] whitespace-nowrap select-none ${isChActive ? 'apple-segment-active' : ''
                    }`}
                >
                  {ChIcon && <ChIcon size={11} className={isChActive ? 'text-white' : 'text-[#6E6E73] dark:text-[#8E8E93]'} />}
                  <span>{ch.label}</span>
                  <span className={`text-[10px] tabular-nums ${isChActive ? 'text-white/90 font-semibold' : 'text-[#6E6E73] dark:text-[#8E8E93]'}`}>
                    {ch.count}
                  </span>
                  {isChActive && <X size={10} className="text-white/90 ml-0.5" />}
                </button>
              )
            })}
          </div>
        </div>

        {/* Tabel Comenzi */}
        <div className="overflow-x-auto custom-scrollbar">
          <table className="w-full text-left border-collapse text-xs min-w-[740px]">
            <thead>
              <tr className={`border-b text-[11px] font-bold uppercase tracking-wider select-none ${isDark ? 'border-slate-800 text-slate-400 bg-slate-800/40' : 'border-slate-200 text-slate-500 bg-slate-50'
                }`}>
                <th className="py-2 px-2 w-10 text-center">{t('dispatch.th_crt', 'Nr.')}</th>
                <th className="py-2 px-2 w-28 whitespace-nowrap">{t('dispatch.th_order_num', 'Nr. Bon & Oră')}</th>
                <th className="py-2 px-2 w-44 min-w-[145px] max-w-[185px]">{t('dispatch.th_brand_location', 'Brand & Punct Lucru')}</th>
                <th className="py-2 px-2 w-40 min-w-[140px] max-w-[180px] whitespace-nowrap">
                  {language === 'ru' ? 'Канал и Курьер' : language === 'en' ? 'Channel & Courier' : 'Canal & Curier'}
                </th>
                <th className="py-2 px-2 w-40 whitespace-nowrap">{t('dispatch.th_stage_timer', 'Etapă & Cronometru')}</th>
                <th className="py-2 px-2 w-52 min-w-[175px] max-w-[230px]">{t('dispatch.th_customer', 'Client & Adresă')}</th>
                <th className="py-2 px-2.5 w-24 text-right whitespace-nowrap">{t('dispatch.th_total', 'Total')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {paginatedOrders.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    {isSearchingServer
                      ? (language === 'ru'
                        ? 'Поиск заказа по всей истории...'
                        : language === 'en'
                          ? 'Searching across all order history...'
                          : 'Se caută comanda în tot istoricul...')
                      : t('dispatch.no_orders_found', 'Nu s-au găsit comenzi conform filtrelor selectate.')}
                  </td>
                </tr>
              ) : (
                paginatedOrders.map((ord, idx) => {
                  const stageInfo = getStageBadge(ord.stage, ord)
                  return (
                    <tr
                      key={ord.order_id || ord.id || idx}
                      onClick={() => setSelectedOrder(ord)}
                      className={`cursor-pointer transition-colors ${ord.problem
                          ? isDark ? 'bg-rose-950/20 hover:bg-rose-950/40' : 'bg-rose-50/50 hover:bg-rose-100'
                          : isDark ? 'hover:bg-slate-800/70' : 'hover:bg-slate-100/90'
                        }`}
                      title="Apasă pentru detalii complete bon, adresă completă și produse"
                    >
                      {/* Nr. Crt. */}
                      <td className="py-2 px-2 w-10 font-semibold text-slate-400 text-center">
                        {startIndex + idx + 1}
                      </td>

                      {/* Nr. Bon & Oră (2 rânduri) */}
                      <td className="py-2 px-2 w-28 whitespace-nowrap">
                        {(() => {
                          const orderDT = parseOrderDateTime(ord.placed_at || ord.created_at)
                          return (
                            <div className="flex flex-col items-start gap-0.5">
                              <div className="flex items-center gap-1.5">
                                <span className={`px-1.5 py-0.5 rounded-md text-xs font-black tracking-tight ${isDark ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-800'
                                  }`}>
                                  #{formatDisplayOrderNumber(ord.order_number, ord.order_id, ord.channel || ord.platform) || ord.order_number || ord.order_id?.slice(-4) || '1'}
                                </span>
                                {ord.problem && (
                                  <span
                                    className="text-rose-500 font-bold text-[10px] px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-950/80 border border-rose-300 dark:border-rose-800 flex items-center gap-0.5"
                                    title={ord.problem.description}
                                  >
                                    <AlertTriangle size={10} />
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400 pl-0.5">
                                {orderDT.date ? (
                                  <>
                                    <span>{orderDT.date}</span>
                                    <span className="text-slate-300 dark:text-slate-600 font-normal">·</span>
                                  </>
                                ) : null}
                                <span className="font-semibold text-slate-700 dark:text-slate-300">{orderDT.time}</span>
                              </div>
                            </div>
                          )
                        })()}
                      </td>

                      {/* Brand & Locație (2 rânduri) */}
                      <td className="py-2 px-2 w-44 min-w-[145px] max-w-[185px]">
                        <div className="flex items-center gap-2 min-w-0">
                          <BrandAvatar brand={ord.brand_name || ord.brand} name={ord.restaurant_name} size={22} />
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900 dark:text-white truncate">
                              {cleanRestaurantName(ord.restaurant_name)}
                            </div>
                            <div className="text-[10px] text-slate-400 truncate">
                              {ord.restaurant_city || ord.city || getCityDisplayName(selectedCity)} · <span className="font-semibold text-slate-600 dark:text-slate-300">{ord.brand_name || ord.brand}</span>
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Canal & Curier pe o singură coloană (maxim 2 rânduri) */}
                      <td className="py-2 px-2 w-40 min-w-[140px] max-w-[180px]">
                        <div className="min-w-0">
                          {/* Rând 1: Canal + eventual link Tracking Live */}
                          <div className="flex items-center justify-between gap-1.5 whitespace-nowrap">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <PlatformLogo
                                platform={
                                  ord.channel_type === 'casierie' || ord.platform === 'casierie' || ord.platform === 'IN-STORE'
                                    ? 'casierie'
                                    : ord.channel_type === 'kiosk' || ord.platform === 'kiosk'
                                      ? 'kiosk'
                                      : ord.channel_type === 'own_delivery'
                                        ? 'own'
                                        : ord.platform
                                }
                                size={15}
                              />
                              <span className="font-extrabold text-slate-800 dark:text-slate-200 uppercase text-[11px] tracking-tight truncate">
                                {ord.channel_type === 'casierie' || ord.platform === 'casierie' || ord.platform === 'IN-STORE'
                                  ? (language === 'ru' ? 'КАССА' : language === 'en' ? 'CASHIER' : 'CASIERIE')
                                  : ord.channel_type === 'kiosk' || ord.platform === 'kiosk'
                                    ? 'KIOSK'
                                    : ord.channel_type === 'own_delivery'
                                      ? (language === 'ru' ? 'СОБСТВ.' : language === 'en' ? 'OWN' : 'PROPRIU')
                                      : (ord.channel_label || ord.platform)}
                              </span>
                            </div>
                            {ord.courier?.trackingUrl && (
                              <a
                                href={ord.courier.trackingUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="text-[10px] font-bold text-sky-600 dark:text-sky-400 hover:underline shrink-0"
                                title="Tracking Live Curier"
                              >
                                Live ↗
                              </a>
                            )}
                          </div>

                          {/* Rând 2: Curier pe o singură linie trunchiată */}
                          <div className="mt-0.5 truncate text-[10px]">
                            {ord.channel_type === 'kiosk' || ord.platform === 'kiosk' ? (
                              <span className="text-slate-500 dark:text-slate-400 font-medium inline-flex items-center gap-1 truncate">
                                <Store size={10} className="shrink-0" />
                                <span className="truncate">{t('dispatch.dine_in_only', 'Servire Restaurant')}</span>
                              </span>
                            ) : ord.channel_type === 'casierie' || ord.platform === 'casierie' || ord.platform === 'IN-STORE' ? (
                              <span className="text-slate-500 dark:text-slate-400 font-medium inline-flex items-center gap-1 truncate">
                                <Store size={10} className="shrink-0" />
                                <span className="truncate">{t('dispatch.takeaway_pos', 'Ridicare Pe Loc')}</span>
                              </span>
                            ) : ord.courier ? (
                              <div className="font-semibold text-slate-700 dark:text-slate-300 truncate flex items-center gap-1" title={`${ord.courier.name}${ord.courier.phone ? ` · ${ord.courier.phone}` : ''}`}>
                                <Bike size={10} className="text-emerald-500 shrink-0" />
                                <span className="truncate">
                                  {ord.courier.name}
                                  {ord.courier.phone
                                    ? ` · ${(isAdmin && unmaskedRows.has(ord.id || ord.order_id)) ? ord.courier.phone : maskPhone(ord.courier.phone)}`
                                    : (ord.courier.awb || ord.courier.orderId)
                                      ? ` · ${ord.courier.awb || ord.courier.orderId}`
                                      : ''}
                                </span>
                              </div>
                            ) : ord.platform === 'bolt' ? (
                              <span className="text-emerald-600 dark:text-emerald-400 font-semibold inline-flex items-center gap-1 truncate">
                                <Bike size={10} className="shrink-0" />
                                <span className="truncate">{t('dispatch.bolt_waiting', 'Bolt (Așteaptă curier)')}</span>
                              </span>
                            ) : ord.platform === 'glovo' ? (
                              <span className="text-slate-400 truncate block" title={t('dispatch.glovo_no_data', 'Curier Glovo (Fără acces date)')}>
                                {language === 'ru' ? 'Курьер Glovo' : language === 'en' ? 'Glovo Courier' : 'Curier Glovo'}
                              </span>
                            ) : ord.platform === 'wolt' ? (
                              <span className="text-slate-400 truncate block" title={t('dispatch.wolt_no_data', 'Curier Wolt (Fără acces date)')}>
                                {language === 'ru' ? 'Курьер Wolt' : language === 'en' ? 'Wolt Courier' : 'Curier Wolt'}
                              </span>
                            ) : ord.channel_type === 'own_delivery' ? (
                              <span className="text-indigo-500 dark:text-indigo-400 font-semibold truncate block">
                                {language === 'ru' ? 'Курьер партнёра' : language === 'en' ? 'Partner Courier' : 'Curier Partener'}
                              </span>
                            ) : (
                              <span className="text-slate-400 truncate block">
                                {t('dispatch.aggregator_courier', 'Curier Agregator')}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* Etapă & Cronometru Live (2 rânduri) */}
                      <td className="py-2 px-2 w-40 whitespace-nowrap">
                        {(() => {
                          const displayElapsed = (typeof ord.elapsed_minutes === 'number' && ord.elapsed_minutes >= 0)
                            ? ord.elapsed_minutes
                            : computeElapsedMinutes(ord.placed_at, ord.created_at, ord.elapsed_minutes || 0)
                          const leadTime = ord.lead_time_minutes || ord.total_minutes || displayElapsed

                          return (
                            <div>
                              <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border shadow-xs whitespace-nowrap shrink-0 ${stageInfo.classes}`}>
                                {stageInfo.icon}
                                <span>{stageInfo.label}</span>
                              </span>

                              {stageInfo.isFinalized ? (
                                <div className="text-[10.5px] text-emerald-600 dark:text-emerald-400 font-bold mt-0.5 flex items-center gap-1">
                                  <CheckCircle2 size={10} className="text-emerald-500 shrink-0" />
                                  <span>
                                    {ord.timings?.delivered_short_time ? (
                                      <>
                                        {ord.timings?.closed_at_handoff
                                          ? (language === 'ru' ? 'Выдан в' : language === 'en' ? 'Handed at' : 'Predat la')
                                          : (language === 'ru' ? 'Доставлен в' : language === 'en' ? 'Delivered at' : 'Livrat la')}{' '}
                                        <b>{ord.timings.delivered_short_time}</b> · ({formatElapsed(leadTime)})
                                      </>
                                    ) : (
                                      <>{t('dispatch.completed_duration_prefix', 'Finalizat în:')} <b>{formatElapsed(leadTime)}</b></>
                                    )}
                                  </span>
                                </div>
                              ) : (
                                <div className={`text-[10px] font-semibold mt-0.5 flex items-center gap-1 ${displayElapsed > 35
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : displayElapsed > 20
                                      ? 'text-amber-600 dark:text-amber-400'
                                      : 'text-slate-500 dark:text-slate-400'
                                  }`}>
                                  <Clock size={10} className="shrink-0" />
                                  <span>{t('dispatch.in_progress_prefix', 'În lucru:')} <b>{formatElapsed(displayElapsed)}</b></span>
                                </div>
                              )}
                            </div>
                          )
                        })()}
                      </td>

                      {/* Client & Adresă restrânsă (maxim 2 rânduri; detaliile complete se văd în modal la click) */}
                      <td className="py-2 px-2 w-52 min-w-[175px] max-w-[230px]">
                        {ord.channel_type === 'kiosk' || ord.platform === 'kiosk' ? (
                          <div>
                            <div className="font-bold text-slate-800 dark:text-slate-200 truncate flex items-center gap-1 text-xs">
                              <Monitor size={12} className="text-slate-500 shrink-0" />
                              <span className="truncate">{ord.kiosk_id || ord.customer?.name || (ord.table_number ? `Masa #${ord.table_number}` : t('dispatch.channel_kiosk', 'Comandă Kiosk'))}</span>
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 font-medium truncate">
                              {formatDiningOption(ord.dining_option || ord.order_type, language)}
                            </div>
                          </div>
                        ) : ord.channel_type === 'casierie' || ord.platform === 'casierie' || ord.platform === 'IN-STORE' ? (
                          <div>
                            <div className="font-bold text-slate-800 dark:text-slate-200 truncate flex items-center gap-1 text-xs">
                              <Receipt size={12} className="text-slate-500 shrink-0" />
                              <span className="truncate">
                                {(!ord.customer?.name || ord.customer?.name === 'Casierie (POS)' || ord.customer?.name === 'Client Casierie (POS)')
                                  ? (language === 'ru' ? 'Касса (POS)' : language === 'en' ? 'Cashier (POS)' : 'Casierie (POS)')
                                  : ((isAdmin && unmaskedRows.has(ord.id || ord.order_id)) ? ord.customer.name : maskCustomerName(ord.customer.name))}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate mt-0.5 font-medium">
                              {t('dispatch.dine_in_pos', 'În Magazin · Bon Fiscal Casă')}
                            </div>
                          </div>
                        ) : (() => {
                          const rowKey = ord.id || ord.order_id
                          const isUnmasked = isAdmin && unmaskedRows.has(rowKey)
                          const fallbackOrderPrefix = language === 'ru' ? 'Заказ' : language === 'en' ? 'Order' : 'Comandă'
                          let rawName = ord.customer?.name || `${fallbackOrderPrefix} ${(ord.channel_label || ord.platform || 'Online').toUpperCase()}`
                          if (rawName === 'Delivery') {
                            rawName = language === 'ru' ? 'Доставка' : language === 'en' ? 'Delivery' : 'Livrare'
                          } else if (/^Comand[aă]\s+/i.test(rawName) && language !== 'ro') {
                            rawName = rawName.replace(/^Comand[aă]\s+/i, `${fallbackOrderPrefix} `)
                          } else if (rawName === 'Client' && language === 'ru') {
                            rawName = 'Клиент'
                          }
                          const rawAddrInput = (ord.customer?.address === 'În Restaurant' || ord.customer?.address === 'Livrare Curier')
                            ? ''
                            : ord.customer?.address
                          const parsedTableAddr = parseDeliveryAddress(rawAddrInput, language)
                          const custName = isUnmasked ? rawName : maskCustomerName(rawName)
                          const hasRealPhone = Boolean(ord.customer?.phone && !String(ord.customer.phone).includes('00000000'))
                          const custPhone = isUnmasked ? ord.customer?.phone : maskPhone(ord.customer?.phone)
                          const canRevealRow = isAdmin && (isPersonalCustomerName(rawName) || hasRealPhone)
                          const custAddr = parsedTableAddr.shortStreet || parsedTableAddr.streetAddress
                          const hasExtraDetails = Boolean(parsedTableAddr.instructions || (parsedTableAddr.buildingDetails && parsedTableAddr.buildingDetails.length > 0))

                          return (
                            <div className="min-w-0">
                              {/* Rând 1: Nume Client (mascat GDPR) + Telefon (mascat GDPR) + buton Eye doar pentru Admin */}
                              <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1 min-w-0">
                                <button
                                  type="button"
                                  onClick={(e) => openCustomerDossier(ord, e)}
                                  className="truncate text-left hover:text-emerald-600 dark:hover:text-emerald-400 hover:underline flex items-center gap-1 cursor-pointer min-w-0"
                                  title={language === 'ru' ? 'Открыть досье клиента 360°' : language === 'en' ? 'Open Customer 360° Dossier' : 'Deschide Dosar Client 360°'}
                                >
                                  <User size={11} className="text-slate-400 shrink-0" />
                                  <span className="truncate">{custName}</span>
                                </button>
                                {hasRealPhone && (
                                  <span className="text-[10px] font-normal tabular-nums text-slate-400 dark:text-slate-500 shrink-0">
                                    · {custPhone}
                                  </span>
                                )}
                                {canRevealRow && (
                                  <button
                                    type="button"
                                    onClick={(e) => toggleUnmaskRow(rowKey, e)}
                                    className={`ml-auto p-0.5 rounded transition-colors cursor-pointer shrink-0 ${
                                      isUnmasked
                                        ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'
                                        : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]'
                                    }`}
                                    aria-label={isUnmasked ? 'Hide customer PII' : 'Reveal customer PII'}
                                    title={isUnmasked
                                      ? (language === 'ru' ? 'Скрыть данные клиента (GDPR)' : language === 'en' ? 'Hide customer PII (GDPR)' : 'Ascunde datele clientului (GDPR)')
                                      : (language === 'ru' ? 'Показать имя и телефон (Админ)' : language === 'en' ? 'Reveal name & phone (Admin)' : 'Afișează nume și telefon (Admin)')}
                                  >
                                    {isUnmasked ? <EyeOff size={11} /> : <Eye size={11} />}
                                  </button>
                                )}
                              </div>

                              {/* Rând 2: Adresă scurtă pe un singur rând (detaliile bloc/scară/apartament sunt în modal) */}
                              <div className="text-[10.5px] text-slate-500 dark:text-slate-400 flex items-center gap-1 mt-0.5 min-w-0">
                                <MapPin size={10} className="text-slate-400 shrink-0" />
                                <span className="truncate">
                                  {custAddr || t('dispatch.delivery_courier', 'Livrare Curier')}
                                </span>
                                {hasExtraDetails && (
                                  <span className="text-[9px] font-semibold px-1 py-0 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 shrink-0">
                                    {language === 'ru' ? '+детали' : language === 'en' ? '+details' : '+detalii'}
                                  </span>
                                )}
                              </div>
                            </div>
                          )
                        })()}
                      </td>

                      {/* Total (2 rânduri) */}
                      <td className="py-2 px-2.5 w-24 text-right font-black text-slate-900 dark:text-white whitespace-nowrap">
                        <div>{formatMoney(ord.total_amount)}</div>
                        {(ord.channel_type === 'kiosk' || ord.platform === 'kiosk' || ord.payment_method) && (
                          <div className="text-[10px] text-slate-400 font-medium uppercase mt-0.5">
                            {formatPaymentMethod(ord.payment_method, ord.is_cash, ord.is_card, language)}
                          </div>
                        )}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>

            {/* TFOOT TOTALURI (Standard SmartDevize Table & Totals UI Rules) */}
            <tfoot className={`border-t-2 font-bold ${isDark ? 'border-slate-700 bg-slate-800/80 text-white' : 'border-slate-300 bg-slate-100/90 text-slate-900'
              }`}>
              <tr>
                {/* Col 1: Nr */}
                <td className="py-2 px-2 w-10 text-center text-slate-400 font-bold">
                  Σ
                </td>

                {/* Col 2: Total label */}
                <td className="py-2 px-2 w-28 whitespace-nowrap">
                  <span className="text-xs font-black uppercase tracking-wider">
                    {t('dispatch.total_page', 'Total Pagină:')}
                  </span>
                </td>

                {/* Col 3: Brand & Locație - număr comenzi */}
                <td className="py-2 px-2 w-44 min-w-[145px] max-w-[185px]">
                  <div className="text-xs font-bold text-slate-700 dark:text-slate-300">
                    {paginatedOrders.length} {t('common.records', 'înregistrări')}
                    {totalPages > 1 && (
                      <span className="text-[11px] font-normal text-slate-400 ml-1.5">
                        ({t('common.of', 'din')} {totalFiltered} {t('common.total', 'total').replace(/:$/, '')})
                      </span>
                    )}
                  </div>
                </td>

                {/* Col 4: Canal & Curier */}
                <td className="py-2 px-2 w-40 min-w-[140px] max-w-[180px] whitespace-nowrap text-slate-400">
                  —
                </td>

                {/* Col 5: Etapă - Breakdown */}
                <td className="py-2 px-2 w-40 whitespace-nowrap text-xs">
                  {(() => {
                    const inProgress = filteredOrders.filter(o => o.stage !== 'delivered').length
                    const delivered = filteredOrders.filter(o => o.stage === 'delivered').length
                    return (
                      <div className="flex items-center gap-2 text-[11px]">
                        {inProgress > 0 && (
                          <span className="text-amber-600 dark:text-amber-400 font-bold">
                            {inProgress} {t('dispatch.in_prep', 'în lucru')}
                          </span>
                        )}
                        {delivered > 0 && (
                          <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                            {delivered} {t('dispatch.delivered_count', 'livrate')}
                          </span>
                        )}
                      </div>
                    )
                  })()}
                </td>

                {/* Col 6: Client & Adresă */}
                <td className="py-2 px-2 w-52 min-w-[175px] max-w-[230px] text-xs text-right font-bold text-slate-500 dark:text-slate-400">
                  {totalPages > 1 ? (
                    <span className="text-[11px] block">{t('dispatch.total_page', 'Total Pagină:')}</span>
                  ) : '—'}
                </td>

                {/* Col 7: Total sumă (RON) */}
                <td className="py-2 px-2.5 w-24 text-right whitespace-nowrap">
                  <div className="text-xs font-black text-emerald-600 dark:text-emerald-400">
                    {formatMoney(pageTotalSales)}
                  </div>
                  {totalPages > 1 && (
                    <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400 mt-0.5" title="Total general pentru toate comenzile filtrate">
                      {t('dispatch.total_general', 'Gen:')} {formatMoney(filteredTotalSales)}
                    </div>
                  )}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>

        {/* FOOTER PAGINARE (Standard SmartDevize Table & Pagination UI Rules) */}
        <div className={`-mx-3.5 -mb-3.5 mt-3 px-3.5 py-3 border-t flex flex-wrap items-center justify-between gap-3 rounded-b-2xl ${isDark ? 'border-slate-800 bg-slate-900/90' : 'border-slate-100 bg-slate-50/80'
          }`}>
          <div className="flex items-center gap-3 text-xs font-medium text-slate-500 dark:text-slate-400">
            <div className="flex items-center gap-2">
              <span className="font-semibold">{t('common.rows', 'Rânduri:')}</span>
              <select
                value={rowsPerPage}
                onChange={e => {
                  setRowsPerPage(Number(e.target.value))
                  setPage(1)
                }}
                className={`h-8 px-3 rounded-full border text-xs font-bold outline-none cursor-pointer transition-colors ${isDark ? 'bg-slate-800 border-slate-700 text-white' : 'bg-white border-slate-200 text-slate-700'
                  }`}
              >
                <option value={10}>10</option>
                <option value={15}>15</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={9999}>{t('common.all', 'Toți')}</option>
              </select>
            </div>
            <div className={`w-px h-4 ${isDark ? 'bg-slate-800' : 'bg-slate-200'} hidden sm:block`}></div>
            <div className="flex items-center gap-1.5 whitespace-nowrap">
              <span>{t('common.total', 'Total:')}</span>
              <span className="font-bold text-slate-900 dark:text-white">{totalFiltered}</span>
              <span>{t('common.records', 'înregistrări')}</span>
              <span className="text-slate-400 font-medium ml-1">
                ({formatMoney(filteredTotalSales)})
              </span>
            </div>
          </div>

          <div className="flex items-center gap-4 text-xs font-medium text-slate-500 dark:text-slate-400">
            <span className="whitespace-nowrap">
              {t('common.page', 'Pagina')} <span className="font-bold text-slate-900 dark:text-white">{totalFiltered === 0 ? 0 : safePage}</span> {t('common.of', 'din')} {totalPages}
            </span>
            <div className="flex gap-1.5">
              <button
                className={`w-8 h-8 rounded-full border flex items-center justify-center transition-colors disabled:opacity-30 disabled:cursor-not-allowed ${isDark ? 'border-slate-700 text-slate-200 hover:bg-slate-800' : 'border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={safePage === 1 || totalFiltered === 0}
                title="Pagina anterioară"
              >
                <ChevronLeft size={16} />
              </button>
              <button
                className={`w-8 h-8 rounded-full border flex items-center justify-center transition-colors disabled:opacity-30 disabled:cursor-not-allowed ${isDark ? 'border-slate-700 text-slate-200 hover:bg-slate-800' : 'border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                disabled={safePage >= totalPages || totalFiltered === 0}
                title="Pagina următoare"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
        </div>

      </div>

      {/* ─── 5. STOP MONITOR & CONTEXTUAL AUDIT LOG (JURNALUL DE STOP) ─── */}
      <div className={`p-5 rounded-2xl border transition-colors ${isDark ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200 shadow-xs'
        }`}>
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300 flex items-center gap-2">
              <ShieldAlert size={16} className="text-amber-500" />
              {t('dispatch.stop_audit_title', 'Jurnal de Audit la Închiderea Magazinelor (STOP Log & Agregatori)')}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {t('dispatch.stop_audit_desc', 'Înregistrează automat ora stopului, numărul de bonuri în lucru la momentul închiderii și media ultimelor comenzi.')}
            </p>
          </div>
        </div>

        {/* Tabel Jurnal STOP */}
        <div className="overflow-x-auto custom-scrollbar">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className={`border-b text-[11px] font-bold uppercase tracking-wider ${isDark ? 'border-slate-800 text-slate-400 bg-slate-800/40' : 'border-slate-200 text-slate-500 bg-slate-50'
                }`}>
                <th className="py-2.5 px-3">{t('dispatch.audit_stop_time', 'Dată & Oră STOP')}</th>
                <th className="py-2.5 px-3">{t('dispatch.audit_location', 'Punct Lucru & Brand')}</th>
                <th className="py-2.5 px-3">{t('dispatch.th_platform', 'Canal')}</th>
                <th className="py-2.5 px-3 text-center">{t('dispatch.audit_active_orders', 'Bonuri în Lucru la STOP')}</th>
                <th className="py-2.5 px-3 text-center">{t('dispatch.audit_avg_5_kitchen', 'Medie 5 Comenzi (Bucătărie)')}</th>
                <th className="py-2.5 px-3 text-center">{t('dispatch.audit_avg_5_delivery', 'Medie 5 Comenzi (Livrare)')}</th>
                <th className="py-2.5 px-3">{t('dispatch.audit_reason', 'Motiv')}</th>
                <th className="py-2.5 px-3 text-right">{t('dispatch.th_manager_alert', 'Alertă Manager')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredStopAuditLog.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-400 font-medium">
                    {(() => {
                      const activeScope = [
                        selectedCity !== 'all' ? getCityDisplayName(selectedCity) : null,
                        selectedBrand !== 'all' ? selectedBrand : null,
                        selectedRestaurantId !== 'all' ? (selectedLocationObj?.label || null) : null
                      ].filter(Boolean)
                      const baseMsg = t('dispatch.stop_audit_empty', 'Toate locațiile funcționează normal. Niciun magazin pe STOP.')
                      return activeScope.length > 0 ? `${baseMsg} (${activeScope.join(' · ')})` : baseMsg
                    })()}
                  </td>
                </tr>
              ) : (
                filteredStopAuditLog.slice(0, 10).map((log, idx) => {
                  const isResolved = Boolean(log.resumed_at)
                  const localeStr = language === 'ru' ? 'ru-RU' : language === 'en' ? 'en-US' : 'ro-RO'
                  const resumedTimeStr = isResolved
                    ? new Date(log.resumed_at).toLocaleTimeString(localeStr, { hour: '2-digit', minute: '2-digit' })
                    : null
                  const durLabel = `${log.duration_minutes ?? 0}${language === 'ru' ? 'м' : 'm'}`
                  return (
                    <tr key={log.id || idx} className={isDark ? 'hover:bg-slate-800/50' : 'hover:bg-slate-50'}>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${isResolved ? 'bg-emerald-500' : 'bg-rose-500 animate-pulse'}`}></span>
                          <div>
                            <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1 text-xs tabular-nums">
                              <Calendar size={12} className="text-slate-400 shrink-0" />
                              <span>{new Date(log.stopped_at).toLocaleDateString(localeStr, { day: '2-digit', month: '2-digit', year: 'numeric' })}</span>
                            </div>
                            <div className="text-[11px] font-semibold flex items-center gap-1.5 mt-0.5 tabular-nums">
                              <span className="text-rose-600 dark:text-rose-400 inline-flex items-center gap-1">
                                <Clock size={11} className="shrink-0" />
                                {new Date(log.stopped_at).toLocaleTimeString(localeStr, { hour: '2-digit', minute: '2-digit' })}
                              </span>
                              {isResolved ? (
                                <span className="text-emerald-600 dark:text-emerald-400 text-[10.5px]">
                                  → {resumedTimeStr} ({durLabel})
                                </span>
                              ) : (
                                <span className="text-rose-600 dark:text-rose-400 text-[10.5px]">
                                  · {language === 'ru' ? 'На стопе' : language === 'en' ? 'Active' : 'Oprit'} ({durLabel})
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3 font-bold text-slate-900 dark:text-white">
                        <div className="flex items-center gap-2">
                          <BrandAvatar brand={log.brand} name={log.restaurant_name} size={20} />
                          <div>
                            <div>{cleanRestaurantName(log.restaurant_name)}</div>
                            <div className="text-[10px] font-medium text-slate-400">{log.city} · {log.brand}</div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <PlatformLogo platform={log.platform} size={20} />
                      </td>
                      <td className="py-3 px-3 text-center">
                        <span className="inline-flex items-center justify-center px-2 py-0.5 rounded-full text-xs font-extrabold tabular-nums bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 border border-rose-300 dark:border-rose-800">
                          {t('dispatch.tickets_count', '{count} bonuri', { count: log.active_orders_at_stop })}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-center font-bold tabular-nums text-slate-700 dark:text-slate-300">
                        {log.last_5_kitchen_avg_min > 0 ? `${log.last_5_kitchen_avg_min} ${language === 'ru' ? 'мин' : 'min'}` : <span className="text-slate-400 font-normal">—</span>}
                      </td>
                      <td className="py-3 px-3 text-center font-bold tabular-nums text-slate-700 dark:text-slate-300">
                        {log.last_5_delivery_avg_min > 0 ? `${log.last_5_delivery_avg_min} ${language === 'ru' ? 'мин' : 'min'}` : <span className="text-slate-400 font-normal">—</span>}
                      </td>
                      <td className="py-3 px-3 text-slate-600 dark:text-slate-400 max-w-[240px] truncate" title={log.reason}>
                        {log.reason || 'Depășire timpi bucătărie'}
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        {log.telegram_alert_sent ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                            <Send size={10} />
                            {t('dispatch.telegram_sent_badge', 'TG Notificat')}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-black/[0.05] dark:bg-white/[0.06] text-slate-600 dark:text-slate-300 border border-black/[0.08] dark:border-white/[0.10]">
                            {language === 'ru' ? 'Зафиксирован' : language === 'en' ? 'Logged' : 'Înregistrat'}
                          </span>
                        )}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ─── 6. MACOS TAHOE 26 ORDER INSPECTOR SHEET (2-COL WIDE PENTRU LIVRĂRI, ZERO SPAȚIU PIERDUT) ─── */}
      {selectedOrder && (() => {
        const isDeliveryChannel = selectedOrder.channel_type !== 'kiosk'
          && selectedOrder.channel_type !== 'casierie'
          && selectedOrder.platform !== 'kiosk'
          && selectedOrder.platform !== 'casierie'
          && selectedOrder.platform !== 'IN-STORE'
        const selKitchen = resolveExactKitchen({
          city: selectedOrder.restaurant_city || selectedOrder.city,
          restaurantName: selectedOrder.restaurant_name,
          brandName: selectedOrder.brand_name
        })
        const isMissingClientGps = isDeliveryChannel && isOrderAddressMissingOrPlaceholder(selectedOrder, selKitchen)
        const hasDeliveryMap = isDeliveryChannel
        const displayNum = formatDisplayOrderNumber(selectedOrder.order_number, selectedOrder.order_id, selectedOrder.channel || selectedOrder.platform)
          || selectedOrder.order_number
          || selectedOrder.order_id?.slice(-4)
        const orderTitlePrefix = language === 'ru' ? 'Чек' : language === 'en' ? 'Order' : 'Bon'
        const shortMin = language === 'ru' ? 'м' : 'm'
        const mBadge = getStageBadge(selectedOrder.stage, selectedOrder)
        const mElapsed = (typeof selectedOrder.elapsed_minutes === 'number' && selectedOrder.elapsed_minutes >= 0)
          ? selectedOrder.elapsed_minutes
          : computeElapsedMinutes(selectedOrder.placed_at, selectedOrder.created_at, selectedOrder.elapsed_minutes || 0)
        const mLead = selectedOrder.lead_time_minutes || selectedOrder.total_minutes || mElapsed
        const parsedAddr = parseDeliveryAddress(selectedOrder.customer?.address, language)
        const placedTimeStr = parseOrderDateTime(selectedOrder.placed_at || selectedOrder.created_at).time
        const hasTimings = Boolean(selectedOrder.timings?.created_time || selectedOrder.timings?.cooking_completed_time || selectedOrder.timings?.sended_time || selectedOrder.timings?.delivered_time)
        const timelineSteps = [
          {
            label: language === 'ru' ? 'Принят' : language === 'en' ? 'Received' : 'Intrată',
            time: selectedOrder.timings?.created_time || placedTimeStr || null,
            dotClass: 'bg-slate-700 dark:bg-slate-200',
            textClass: 'text-slate-900 dark:text-white'
          },
          {
            label: language === 'ru' ? 'Готов' : language === 'en' ? 'Kitchen' : 'Bucătărie',
            time: selectedOrder.timings?.cooking_completed_time || null,
            dotClass: 'bg-[#047857] dark:bg-[#10B981]',
            textClass: 'text-[#047857] dark:text-[#10B981]'
          },
          {
            label: language === 'ru' ? 'Курьеру' : language === 'en' ? 'Courier' : 'Curier',
            time: selectedOrder.timings?.sended_time || null,
            dotClass: 'bg-amber-500',
            textClass: 'text-amber-600 dark:text-amber-400'
          },
          {
            label: selectedOrder.timings?.unconfirmed_courier_delivery && selectedOrder.stage === 'delivered'
              ? (language === 'ru' ? 'Закрыт iiko' : language === 'en' ? 'iiko Closed' : 'Închis iiko')
              : selectedOrder.timings?.closed_at_handoff
                ? (language === 'ru' ? 'Выдан' : language === 'en' ? 'Handoff' : 'Predat')
                : (language === 'ru' ? 'Доставлен' : language === 'en' ? 'Delivered' : 'Livrat'),
            time: selectedOrder.stage === 'delivered' ? (selectedOrder.timings?.delivered_time || null) : null,
            dotClass: 'bg-emerald-500',
            textClass: 'text-emerald-600 dark:text-emerald-400'
          }
        ]
        const channelMetaLabel = selectedOrder.channel_type === 'kiosk' || selectedOrder.platform === 'kiosk'
          ? 'Smart Kiosk'
          : selectedOrder.channel_type === 'casierie' || selectedOrder.platform === 'casierie' || selectedOrder.platform === 'IN-STORE'
            ? (language === 'ru' ? 'Касса (POS)' : language === 'en' ? 'In-Store POS' : 'Casierie POS')
            : (selectedOrder.channel_label || selectedOrder.platform?.toUpperCase() || 'Delivery')

        return (
          <div
            role="dialog"
            aria-modal="true"
            onClick={() => setSelectedOrder(null)}
            onKeyDown={(e) => { if (e.key === 'Escape') setSelectedOrder(null) }}
            tabIndex={-1}
            className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 apple-sheet-backdrop animate-in fade-in duration-150"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className={`apple-sheet w-full ${hasDeliveryMap ? 'max-w-[1040px]' : 'max-w-2xl'} overflow-hidden flex flex-col max-h-[88vh]`}
            >
              {/* Liquid Glass Sticky Sheet Header — info esențial + TOTAL mereu vizibil fără scroll */}
              <div className="apple-sheet-header px-5 py-3.5 flex items-center justify-between gap-4 shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                  <BrandAvatar brand={selectedOrder.brand_name} name={selectedOrder.restaurant_name} size={36} className="rounded-xl shrink-0" />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="font-semibold text-[16px] tracking-tight text-slate-900 dark:text-white leading-tight">
                        {orderTitlePrefix} #{displayNum}
                      </h3>
                      <PlatformLogo platform={selectedOrder.platform} size={17} />
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${mBadge.isFinalized
                          ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                          : 'bg-[#047857]/12 text-[#047857] dark:text-[#10B981]'
                        }`}>
                        <span>{mBadge.label}</span>
                        <span className="opacity-75 tabular-nums">· {mBadge.isFinalized ? mLead : mElapsed}{shortMin}</span>
                      </span>
                    </div>
                    <p className="text-[12px] text-slate-500 dark:text-slate-400 truncate mt-0.5 tabular-nums">
                      {cleanRestaurantName(selectedOrder.restaurant_name)} ({selectedOrder.restaurant_city}) · {placedTimeStr} · {channelMetaLabel} · {formatPaymentMethod(selectedOrder.payment_method, selectedOrder.is_cash, selectedOrder.is_card, language)} · {formatDiningOption(selectedOrder.dining_option || selectedOrder.order_type, language)}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3.5 shrink-0">
                  <div className="text-right hidden sm:block">
                    <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                      {t('dispatch.modal_total_order', 'Total')}
                    </div>
                    <div className="text-[18px] font-bold tracking-tight tabular-nums text-slate-900 dark:text-white mt-0.5">
                      {formatMoney(selectedOrder.total_amount)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedOrder(null)}
                    aria-label="Închide"
                    className="apple-sheet-close"
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>

              {/* Adaptive 2-Column Split Body (Desktop: 7/5 Inspector + Full-Height Map, zero wasted margins!) */}
              <div className={`flex-1 min-h-0 overflow-y-auto lg:overflow-hidden grid grid-cols-1 ${hasDeliveryMap ? 'lg:grid-cols-12' : ''}`}>

                {/* LEFT INSPECTOR PANE */}
                <div className={`${hasDeliveryMap ? 'lg:col-span-7 lg:overflow-y-auto' : 'overflow-y-auto'} p-4 sm:p-5 space-y-3.5 custom-scrollbar`}>

                  {/* 1. Unified Operational Timing + 4-Step iiko Progress Card */}
                  <div className="apple-inset-card p-3.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap pb-2.5 border-b border-black/[0.06] dark:border-white/[0.07]">
                      <div className="flex items-center gap-2 text-[12px] font-semibold text-slate-900 dark:text-white">
                        <Clock size={13} className="text-[#047857] dark:text-[#10B981] shrink-0" />
                        <span>{t('dispatch.modal_stage_title', 'Stare & Timpi iiko')}</span>
                        {selectedOrder.timings?.complete_before_time && (
                          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                            · SLA {selectedOrder.timings.complete_before_time}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-3 text-[11.5px] tabular-nums">
                        <span className="text-slate-500 dark:text-slate-400">
                          {t('dispatch.modal_kitchen', 'Bucătărie')}{' '}
                          <strong className="font-semibold text-slate-900 dark:text-white">{selectedOrder.kitchen_minutes}{shortMin}</strong>
                        </span>
                        <span className="text-slate-500 dark:text-slate-400">
                          {t('dispatch.modal_wait', 'Așteptare')}{' '}
                          <strong className="font-semibold text-slate-900 dark:text-white">
                            {(selectedOrder.timings?.created_time && !selectedOrder.timings?.sended_time && selectedOrder.stage === 'delivered')
                              ? '—'
                              : `${selectedOrder.courier_wait_minutes}${shortMin}`}
                          </strong>
                        </span>
                        <span className="text-slate-500 dark:text-slate-400">
                          {t('dispatch.modal_delivery', 'Livrare')}{' '}
                          <strong className="font-semibold text-slate-900 dark:text-white">
                            {selectedOrder.timings?.closed_at_handoff
                              ? (language === 'ru' ? 'По выдаче' : language === 'en' ? 'Handoff' : 'Predare')
                              : (selectedOrder.timings?.created_time && !selectedOrder.timings?.sended_time)
                                ? '—'
                                : `${selectedOrder.delivery_minutes}${shortMin}`}
                          </strong>
                        </span>
                      </div>
                    </div>

                    {hasTimings && (
                      <div className="grid grid-cols-4 gap-2 pt-3">
                        {timelineSteps.map((step, sIdx) => (
                          <div key={sIdx} className="min-w-0">
                            <div className="flex items-center gap-1.5 mb-1">
                              <span className={`w-2 h-2 rounded-full shrink-0 ${step.time ? step.dotClass : 'bg-slate-300 dark:bg-slate-700'}`} />
                              {sIdx < 3 && (
                                <span className={`h-[1.5px] flex-1 rounded-full ${step.time && timelineSteps[sIdx + 1]?.time ? 'bg-slate-300 dark:bg-slate-600' : 'bg-black/[0.06] dark:bg-white/[0.07]'}`} />
                              )}
                            </div>
                            <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">{step.label}</div>
                            <div className={`text-[12.5px] font-semibold tabular-nums mt-0.5 ${step.time ? step.textClass : 'text-slate-400 dark:text-slate-600'}`}>
                              {step.time || '—'}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Vremea & Traficul exacte la ora și data comenzii */}
                  <OrderWeatherBadge
                    city={selectedOrder.restaurant_city || selectedOrder.city || ''}
                    restaurantName={selectedOrder.restaurant_name || selectedOrder.customer?.address || ''}
                    timestamp={selectedOrder.placed_at || selectedOrder.created_at}
                    order={selectedOrder}
                    peerOrders={orders}
                  />

                  {/* Banner Problemă dacă există */}
                  {selectedOrder.problem && (
                    <div className="p-3 rounded-[14px] bg-rose-500/10 border border-rose-500/25 flex items-start gap-2.5">
                      <AlertTriangle className="text-rose-500 shrink-0 mt-0.5" size={15} />
                      <div className="min-w-0">
                        <div className="text-[12px] font-semibold text-rose-700 dark:text-rose-300">
                          {selectedOrder.problem.title}
                        </div>
                        <div className="text-[11.5px] text-rose-600 dark:text-rose-400 mt-0.5">
                          {selectedOrder.problem.description}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* 2. Produse pe Bon — macOS Inset Grouped List (curat, fără prefix brut P_) */}
                  <div>
                    <div className="flex items-center justify-between px-1 mb-1.5 gap-2">
                      <span className="text-[12px] font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                        <ShoppingBag size={13} className="text-slate-400" />
                        <span>{t('dispatch.modal_items_title', 'Produse pe bon ({count})', { count: selectedOrder.items?.length || 0 })}</span>
                      </span>
                      <span className="text-[11px] font-medium text-[#047857] dark:text-[#10B981] hidden sm:inline">
                        {language === 'ru'
                          ? 'Нажмите для фото и состава'
                          : language === 'en'
                            ? 'Click for photo & ingredients'
                            : 'Click pentru poză și ingrediente'}
                      </span>
                      <span className="text-[12px] font-semibold tabular-nums text-slate-900 dark:text-white sm:hidden">
                        {formatMoney(selectedOrder.total_amount)}
                      </span>
                    </div>

                    <div className="apple-inset-card divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                      {(selectedOrder.items || []).map((item, itIdx) => {
                        const imgUrl = getProductImage(item.product_name, selectedOrder.brand_name, item.imageUrl || item.image)
                        const { prefix, cleanName } = cleanDishLabel(item.product_name)
                        const qty = Number(item.quantity || item.amount || 1)
                        const unitPrice = Number(item.price || 0)
                        const lineSum = Number(item.sum ?? (qty * unitPrice))
                        const rawGross = unitPrice > 0 ? qty * unitPrice : lineSum
                        const hasDiscount = rawGross > lineSum + 0.5
                        const discPct = hasDiscount ? Math.round(((rawGross - lineSum) / rawGross) * 100) : 0
                        return (
                          <div
                            key={itIdx}
                            role="button"
                            tabIndex={0}
                            onClick={() => setSelectedProductItem({
                              ...item,
                              name: cleanName,
                              rawName: item.product_name,
                              image: imgUrl,
                              imageUrl: imgUrl
                            })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault()
                                setSelectedProductItem({
                                  ...item,
                                  name: cleanName,
                                  rawName: item.product_name,
                                  image: imgUrl,
                                  imageUrl: imgUrl
                                })
                              }
                            }}
                            className="px-3 py-2 flex items-center justify-between gap-3 cursor-pointer hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors group"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <img
                                src={imgUrl}
                                alt={cleanName}
                                referrerPolicy="no-referrer"
                                className="w-9 h-9 rounded-lg object-cover shrink-0 border border-black/[0.07] dark:border-white/10"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-semibold text-[12.5px] truncate text-slate-900 dark:text-white">
                                    {cleanName}
                                  </span>
                                  {prefix && (
                                    <span className="px-1 py-0 rounded text-[9.5px] font-medium bg-black/[0.05] dark:bg-white/[0.08] text-slate-500 dark:text-slate-400 shrink-0">
                                      {prefix}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums flex items-center gap-1.5">
                                  <span>{qty} × {unitPrice || lineSum} RON</span>
                                  {hasDiscount && (
                                    <span className="px-1.5 py-0 rounded-full text-[9.5px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-400">
                                      -{discPct}%
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                            <div className="text-right shrink-0 tabular-nums">
                              {hasDiscount && (
                                <div className="text-[10.5px] line-through text-slate-400 leading-none mb-0.5">
                                  {formatMoney(rawGross)}
                                </div>
                              )}
                              <div className="font-semibold text-[12.5px] text-slate-900 dark:text-white">
                                {formatMoney(lineSum)}
                              </div>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>

                  {/* 3. Date Client & Livrare side-by-side — ierarhie clară fără pill soup */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
                    {(() => {
                      const rawModalCustName = selectedOrder.customer?.name || ''
                      const rawModalCustPhone = selectedOrder.customer?.phone || ''
                      const hasModalRealPhone = Boolean(rawModalCustPhone && !String(rawModalCustPhone).includes('00000000'))
                      const canRevealModalPii = isAdmin && (isPersonalCustomerName(rawModalCustName) || hasModalRealPhone)
                      const isModalPiiShown = isAdmin && modalPiiRevealed
                      const displayModalCustName = rawModalCustName
                        ? (isModalPiiShown ? rawModalCustName : maskCustomerName(rawModalCustName))
                        : t('dispatch.modal_customer_data', 'Client Nespecificat')
                      const displayModalCustPhone = rawModalCustPhone
                        ? (isModalPiiShown ? rawModalCustPhone : maskPhone(rawModalCustPhone))
                        : t('dispatch.modal_no_phone', 'Fără număr de telefon')

                      return (
                    <div className="apple-inset-card p-3.5 flex flex-col justify-between">
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <span className="text-[11.5px] font-semibold text-slate-500 dark:text-slate-400">
                            {t('dispatch.modal_customer_data', 'Client')}
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={(e) => openCustomerDossier(selectedOrder, e)}
                              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#047857] dark:text-[#10B981] hover:underline cursor-pointer"
                            >
                              <User size={11} />
                              <span>{language === 'ru' ? 'Досье 360°' : language === 'en' ? '360° Dossier' : 'Dosar 360°'}</span>
                            </button>
                            {canRevealModalPii ? (
                              <button
                                type="button"
                                onClick={() => setModalPiiRevealed(prev => !prev)}
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold transition-colors cursor-pointer ${
                                  isModalPiiShown
                                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                                    : 'bg-black/[0.05] dark:bg-white/[0.08] text-slate-600 dark:text-slate-300 hover:bg-black/[0.09] dark:hover:bg-white/[0.14]'
                                }`}
                                title={isModalPiiShown
                                  ? (language === 'ru' ? 'Скрыть данные клиента (GDPR)' : language === 'en' ? 'Hide customer data (GDPR)' : 'Ascunde datele clientului (GDPR)')
                                  : (language === 'ru' ? 'Показать имя и телефон (только Админ)' : language === 'en' ? 'Reveal name & phone (Admin only)' : 'Afișează nume și telefon (doar Admin)')}
                              >
                                {isModalPiiShown ? <EyeOff size={10.5} /> : <Eye size={10.5} />}
                                <span>{isModalPiiShown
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
                          onClick={(e) => openCustomerDossier(selectedOrder, e)}
                          className="font-semibold text-[14px] text-slate-900 dark:text-white hover:text-[#047857] dark:hover:text-[#10B981] text-left cursor-pointer leading-snug"
                        >
                          {displayModalCustName}
                        </button>

                        <div className="text-slate-500 dark:text-slate-400 mt-1 tabular-nums flex items-center gap-1.5 text-[11.5px]">
                          <Phone size={11} className="text-slate-400 shrink-0" />
                          <span>{displayModalCustPhone}</span>
                        </div>

                        <div className="text-slate-700 dark:text-slate-300 mt-1 flex items-start gap-1.5 text-[11.5px] leading-snug">
                          <MapPin size={12} className={`${isMissingClientGps ? 'text-amber-500' : 'text-[#047857] dark:text-[#10B981]'} shrink-0 mt-0.5`} />
                          {isMissingClientGps ? (
                            <span className="text-amber-700 dark:text-amber-300 font-medium">
                              {language === 'ru'
                                ? `${channelMetaLabel} не предоставляет адрес клиента (GDPR)`
                                : language === 'en'
                                  ? `${channelMetaLabel} does not provide customer address (GDPR)`
                                  : `${channelMetaLabel} nu oferă adresa clientului (GDPR)`}
                            </span>
                          ) : (
                            <span>{parsedAddr.streetAddress || t('dispatch.modal_dine_in_address', 'Servire în restaurant / Preluare')}</span>
                          )}
                        </div>

                        {parsedAddr.buildingDetails.length > 0 && (
                          <div className="flex flex-wrap gap-1 mt-2">
                            {parsedAddr.buildingDetails.map((b, bIdx) => (
                              <span
                                key={bIdx}
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium border ${isDark ? 'bg-[#1C1C1E] border-white/10 text-slate-300' : 'bg-white border-black/[0.08] text-slate-700'
                                  }`}
                              >
                                <span className="text-slate-400">{b.label}:</span>
                                <strong className="tabular-nums text-slate-900 dark:text-white">{b.value}</strong>
                              </span>
                            ))}
                          </div>
                        )}

                        {parsedAddr.instructions && (
                          <div className={`mt-2 px-2.5 py-1.5 rounded-lg border-l-[3px] border-amber-500 text-[11px] leading-snug ${isDark ? 'bg-amber-950/25 text-amber-200' : 'bg-amber-50/80 text-amber-900'
                            }`}>
                            <div className="font-medium">{parsedAddr.instructions}</div>
                          </div>
                        )}
                      </div>
                    </div>
                      )
                    })()}

                    <div className="apple-inset-card p-3.5 flex flex-col justify-between">
                      <div>
                        <div className="text-[11.5px] font-semibold text-slate-500 dark:text-slate-400 mb-1.5">
                          {t('dispatch.modal_courier_data', 'Livrare și curier')}
                        </div>
                        {selectedOrder.courier ? (
                          <div className="space-y-1">
                            <div className="font-semibold text-[13.5px] text-slate-900 dark:text-white flex items-center gap-1.5">
                              <Bike size={14} className="text-emerald-500 shrink-0" />
                              <span className="truncate">{selectedOrder.courier.name}</span>
                              {selectedOrder.courier.company && (
                                <span className="text-[11px] font-normal text-slate-400">({selectedOrder.courier.company})</span>
                              )}
                            </div>
                            {selectedOrder.courier.phone && (
                              <div className="text-[11.5px] text-slate-500 dark:text-slate-400 tabular-nums">{selectedOrder.courier.phone}</div>
                            )}
                            {(selectedOrder.courier.awb || selectedOrder.courier.orderId) && (
                              <div className="tabular-nums text-[11.5px] font-semibold text-slate-800 dark:text-slate-200">
                                AWB: {selectedOrder.courier.awb || selectedOrder.courier.orderId}
                              </div>
                            )}
                            {selectedOrder.courier.status && (
                              <div className="text-[11.5px] text-slate-500 dark:text-slate-400">
                                {language === 'ru' ? 'Статус:' : language === 'en' ? 'Status:' : 'Status:'}{' '}
                                <strong className="font-semibold text-amber-600 dark:text-amber-400">{selectedOrder.courier.status}</strong>
                              </div>
                            )}
                            {selectedOrder.timings?.unconfirmed_courier_delivery && (
                              <div className={`mt-1.5 px-2 py-1 rounded-lg text-[10.5px] leading-snug border ${isDark
                                  ? 'bg-amber-950/30 border-amber-800/50 text-amber-300'
                                  : 'bg-amber-50 border-amber-200/80 text-amber-800'
                                }`}>
                                {language === 'ru'
                                  ? `${selectedOrder.courier.company || 'Курьер'} не передаёт авто-статус «Доставлен» — точный статус по Live-трекингу.`
                                  : language === 'en'
                                    ? `${selectedOrder.courier.company || 'Courier'} does not push a Delivered webhook — check Live Tracking for real-time status.`
                                    : `${selectedOrder.courier.company || 'Curierul'} nu trimite confirmare automată „Livrat” — verifică link-ul Live-tracking.`}
                              </div>
                            )}
                            {selectedOrder.courier.deliveryFee && (
                              <div className="text-[11.5px] text-slate-500 dark:text-slate-400 tabular-nums">
                                {language === 'ru' ? 'Тариф:' : language === 'en' ? 'Fee:' : 'Taxă:'}{' '}
                                <strong className="font-semibold text-slate-800 dark:text-slate-200">{selectedOrder.courier.deliveryFee} RON</strong>
                              </div>
                            )}
                            {selectedOrder.courier.trackingUrl && (
                              <a
                                href={selectedOrder.courier.trackingUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="apple-btn-sm mt-2 text-[#047857] dark:text-[#10B981]"
                              >
                                <span>{language === 'ru' ? 'Live-трекинг' : language === 'en' ? 'Live Tracking' : 'Tracking Live'}</span>
                                <ExternalLink size={10} />
                              </a>
                            )}
                          </div>
                        ) : selectedOrder.channel_type === 'kiosk' || selectedOrder.channel_type === 'casierie' ? (
                          <div className="text-[12px] text-slate-500 dark:text-slate-400">{t('dispatch.modal_courier_dine_in', 'Servire în restaurant (fără curier)')}</div>
                        ) : selectedOrder.platform === 'bolt' ? (
                          <div className="space-y-1">
                            <div className="text-[12px] text-emerald-700 dark:text-emerald-400 font-medium">{t('dispatch.modal_bolt_assigning', 'Curier Bolt (asignat automat de platformă)')}</div>
                            {isMissingClientGps && (
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                {language === 'ru'
                                  ? 'Bolt Food не передаёт адрес/GPS клиента и маршрут (GDPR).'
                                  : language === 'en'
                                    ? 'Bolt Food withholds customer address/GPS and route (GDPR).'
                                    : 'Bolt Food nu transmite adresa/GPS-ul clientului și traseul (GDPR).'}
                              </div>
                            )}
                          </div>
                        ) : selectedOrder.platform === 'glovo' ? (
                          <div className="text-[12px] text-slate-500 dark:text-slate-400">{t('dispatch.modal_glovo_no_contact', 'Asignat direct de Glovo (contact neexpus prin iiko)')}</div>
                        ) : selectedOrder.platform === 'wolt' ? (
                          <div className="text-[12px] text-slate-500 dark:text-slate-400">{t('dispatch.modal_wolt_no_contact', 'Asignat direct de Wolt (contact neexpus prin iiko)')}</div>
                        ) : selectedOrder.channel_type === 'own_delivery' ? (
                          <div className="text-[12px] text-[#047857] dark:text-[#10B981] font-medium flex items-center gap-1.5">
                            <Bike size={14} />
                            <span>{language === 'ru' ? 'Доставка через партнёра (ожидание данных)' : language === 'en' ? 'Partner delivery (awaiting courier)' : 'Livrare partener (în așteptare date)'}</span>
                          </div>
                        ) : (
                          <div className="text-[12px] text-slate-500 dark:text-slate-400">{t('dispatch.aggregator_courier', 'Curier Agregator')}</div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* RIGHT FULL-HEIGHT LIVE MAP PANE (Desktop side-by-side — zero scroll!) */}
                {hasDeliveryMap && (
                  <div className="lg:col-span-5 border-t lg:border-t-0 lg:border-l border-black/[0.07] dark:border-white/[0.08] flex flex-col min-h-[340px] lg:min-h-0">
                    <OrderLiveRouteMap
                      order={selectedOrder}
                      isDark={isDark}
                      language={language}
                      onOpenCustomerDossier={openCustomerDossier}
                      fillHeight
                    />
                  </div>
                )}

              </div>
            </div>
          </div>
        )
      })()}

      {/* 7. FIȘĂ PRODUS LIVE DIN SYRVE/IIKO (POZĂ MARE, GRAMAJ, CALORII, INGREDIENTE, ALERGENI) */}
      <ProductDetailsSheet
        product={selectedProductItem}
        brandName={selectedOrder?.brand_name || selectedOrder?.restaurant_name || ''}
        onClose={() => setSelectedProductItem(null)}
      />

    </div>
  )
}
