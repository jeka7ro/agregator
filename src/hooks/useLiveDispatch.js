import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { getApiUrl, fetchJsonDedup } from '../lib/api'
import { useAuth } from '../lib/AuthContext'
import { getCanonicalCity } from '../lib/orderUtils'
import { getBrandInfo } from '../components/BrandAvatar'

const DEFAULT_KPIS = {
  today_sales: 0,
  today_orders_count: 0,
  kiosk_count: 0,
  casierie_count: 0,
  aggregators_count: 0,
  own_delivery_count: 0,
  active_in_kitchen: 0,
  waiting_courier: 0,
  on_way_count: 0,
  delivered_count: 0,
  problems_count: 0,
  avg_kitchen_time: 0,
  avg_courier_wait_time: 0,
  avg_delivery_time: 0,
  avg_total_time: 0
}

function getInitialState(period, scopeKey = 'all') {
  try {
    if (typeof window !== 'undefined' && period === 'today') {
      const cached = sessionStorage.getItem(`dispatch_cache_today_v4_${scopeKey}`)
      if (cached) {
        const parsed = JSON.parse(cached)
        if (parsed && Array.isArray(parsed.orders) && parsed.orders.length > 0) {
          return {
            period: parsed.period || 'today',
            period_label: parsed.period_label || 'Azi',
            period_date_range: parsed.period_date_range || '',
            kpis: parsed.kpis || DEFAULT_KPIS,
            period_slices: null,
            orders: parsed.orders,
            stop_matrix: parsed.stop_matrix || [],
            stop_audit_log: parsed.stop_audit_log || []
          }
        }
      }
    }
  } catch (_) {}

  return {
    period: 'today',
    period_label: 'Azi',
    period_date_range: '',
    kpis: { ...DEFAULT_KPIS },
    period_slices: null,
    orders: [],
    stop_matrix: [],
    stop_audit_log: []
  }
}

export function useLiveDispatch({ city = 'all', brand = 'all', restaurantId = 'all', channel = 'all', period = 'today', customFrom = '', customTo = '', autoRefreshSeconds = 300 } = {}) {
  const { user, canAccessCity, canAccessBrand, canAccessRestaurant } = useAuth()
  const scopeKey = useMemo(() => {
    if (!user || user.role === 'admin') return 'admin'
    const c = (user.allowed_cities || ['all']).join(',')
    const b = (user.allowed_brands || ['all']).join(',')
    const r = (user.allowed_restaurants || ['all']).join(',')
    return `${c}|${b}|${r}`
  }, [user?.role, user?.allowed_cities, user?.allowed_brands, user?.allowed_restaurants])
  const [data, setData] = useState(() => getInitialState(period, scopeKey))
  const [loading, setLoading] = useState(() => data.orders.length === 0)
  const [lastUpdated, setLastUpdated] = useState(() => new Date())
  const [isAutoRefreshEnabled, setIsAutoRefreshEnabled] = useState(true)
  const [nextRefreshAt, setNextRefreshAt] = useState(() => Date.now() + autoRefreshSeconds * 1000)
  const timerRef = useRef(null)
  const isFetchingRef = useRef(false)
  const fetchDataRef = useRef(null)
  const isMountedRef = useRef(true)
  const reqIdRef = useRef(0)
  const lastFilterKeyRef = useRef('')

  useEffect(() => {
    isMountedRef.current = true
    return () => { isMountedRef.current = false }
  }, [])

  const fetchData = useCallback(async (silent = false, forceRefresh = false) => {
    setNextRefreshAt(Date.now() + autoRefreshSeconds * 1000)

    if (isFetchingRef.current && silent) return
    const reqId = ++reqIdRef.current
    isFetchingRef.current = true
    const currentFilterKey = `${city}|${brand}|${restaurantId}|${channel}|${period}|${customFrom}|${customTo}`

    try {
      if (!silent) setLoading(true)

      const params = new URLSearchParams()
      if (city && city !== 'all') params.set('city', city)
      if (brand && brand !== 'all') params.set('brand', brand)
      if (restaurantId && restaurantId !== 'all') params.set('restaurant_id', restaurantId)
      if (channel && channel !== 'all') params.set('channel', channel)
      if (period && period !== 'all') params.set('period', period)
      if (period === 'custom' && customFrom) {
        params.set('from', customFrom)
        if (customTo) params.set('to', customTo)
      }
      const fetchLimit = (period === 'today' || period === 'yesterday' || period === 'custom') ? '3500' : '2500'
      params.set('limit', fetchLimit)
      if (forceRefresh) {
        params.set('refresh', '1')
        params.set('_t', String(Date.now()))
      }

      const json = await fetchJsonDedup(getApiUrl(`/api/dispatch/live?${params.toString()}`), {
        ttlMs: (period === 'yesterday' || period === 'last_month') ? 120000 : (period === 'today' ? 12000 : 45000),
        force: forceRefresh,
        timeoutMs: 20000
      })
      if (!isMountedRef.current || reqId !== reqIdRef.current) return
      if (json && json.success) {
        const incomingOrders = Array.isArray(json.orders) ? json.orders : []
        const isSameFilter = lastFilterKeyRef.current === currentFilterKey
        lastFilterKeyRef.current = currentFilterKey

        setData(prev => {
          // Only guard against transient empty polling glitches for the exact same filter selection
          if (silent && isSameFilter && incomingOrders.length === 0 && prev.orders.length > 10 && period === 'today' && prev.period === 'today') {
            return prev
          }

          const nextData = {
            period: json.period || period,
            period_label: json.period_label || '',
            period_date_range: json.period_date_range || '',
            kpis: json.kpis || DEFAULT_KPIS,
            period_slices: Array.isArray(json.period_slices) ? json.period_slices : null,
            orders: (silent && isSameFilter && incomingOrders.length === 0 && period === 'today' && prev.period === 'today') ? prev.orders : incomingOrders,
            stop_matrix: json.stop_matrix || prev.stop_matrix || [],
            stop_audit_log: json.stop_audit_log || prev.stop_audit_log || []
          }

          if (
            period === 'today' &&
            incomingOrders.length > 0 &&
            (!city || city === 'all') &&
            (!brand || brand === 'all') &&
            (!restaurantId || restaurantId === 'all') &&
            (!channel || channel === 'all')
          ) {
            try {
              sessionStorage.setItem(`dispatch_cache_today_v4_${scopeKey}`, JSON.stringify(nextData))
            } catch (_) {}
          }

          return nextData
        })
        setLastUpdated(new Date())
      }
    } catch (err) {
      if (!isMountedRef.current || reqId !== reqIdRef.current) return
      console.warn('[useLiveDispatch] Error fetching dispatch data:', err)
      setLastUpdated(new Date())
    } finally {
      if (reqId === reqIdRef.current) {
        isFetchingRef.current = false
        if (isMountedRef.current) setLoading(false)
      }
    }
  }, [city, brand, restaurantId, channel, period, customFrom, customTo, autoRefreshSeconds, scopeKey])

  fetchDataRef.current = fetchData

  useEffect(() => {
    fetchData(false)
    return () => {
      reqIdRef.current += 1
    }
  }, [fetchData])

  useEffect(() => {
    if (timerRef.current) clearInterval(timerRef.current)
    if (!isAutoRefreshEnabled || autoRefreshSeconds <= 0) {
      return
    }

    setNextRefreshAt(Date.now() + autoRefreshSeconds * 1000)

    timerRef.current = setInterval(() => {
      // Nu consuma resurse când tab-ul este în fundal sau în pauza nocturnă 22:00 - 10:00
      if (typeof document !== 'undefined' && document.hidden) return
      try {
        const roHour = Number(
          new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Europe/Bucharest',
            hour: '2-digit',
            hour12: false
          }).format(new Date())
        )
        if (roHour >= 22 || roHour < 10) return
      } catch (_) {}

      setNextRefreshAt(Date.now() + autoRefreshSeconds * 1000)
      if (fetchDataRef.current) {
        fetchDataRef.current(true)
      }
    }, autoRefreshSeconds * 1000)

    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
    }
  }, [isAutoRefreshEnabled, autoRefreshSeconds])

  const scopedOrders = useMemo(() => {
    const raw = data.orders || []
    if (!user || user.role === 'admin') return raw
    const allC = (user.allowed_cities || ['all']).includes('all')
    const allB = (user.allowed_brands || ['all']).includes('all')
    const allR = (user.allowed_restaurants || ['all']).includes('all')
    if (allC && allB && allR) return raw

    return raw.filter(ord => {
      const ordCity = getCanonicalCity(ord.restaurant_city || ord.city || ord.restaurant_name || '')
      const ordBrand = ord.brand_name || ord.brand || getBrandInfo({ name: ord.restaurant_name, brand: ord.brand_name })?.name || ''
      if (!allC && !canAccessCity(ordCity || ord.restaurant_city || ord.restaurant_name)) return false
      if (!allB && !canAccessBrand(ordBrand || ord.restaurant_name)) return false
      if (!allR && ord.restaurant_id && !canAccessRestaurant(ord.restaurant_id)) return false
      return true
    })
  }, [data.orders, user, canAccessCity, canAccessBrand, canAccessRestaurant])

  const scopedStopMatrix = useMemo(() => {
    const raw = data.stop_matrix || []
    if (!user || user.role === 'admin') return raw
    const allC = (user.allowed_cities || ['all']).includes('all')
    const allB = (user.allowed_brands || ['all']).includes('all')
    const allR = (user.allowed_restaurants || ['all']).includes('all')
    if (allC && allB && allR) return raw

    return raw.filter(st => {
      const stCity = getCanonicalCity(st.city || st.restaurant_city || st.restaurant_name || st.name || '')
      const stBrand = st.brand || st.brand_name || getBrandInfo({ name: st.restaurant_name || st.name, brand: st.brand })?.name || ''
      if (!allC && !canAccessCity(stCity || st.city || st.restaurant_name || st.name)) return false
      if (!allB && !canAccessBrand(stBrand || st.restaurant_name || st.name)) return false
      if (!allR && st.restaurant_id && !canAccessRestaurant(st.restaurant_id)) return false
      return true
    })
  }, [data.stop_matrix, user, canAccessCity, canAccessBrand, canAccessRestaurant])

  const scopedStopAuditLog = useMemo(() => {
    const raw = data.stop_audit_log || []
    if (!user || user.role === 'admin') return raw
    const allC = (user.allowed_cities || ['all']).includes('all')
    const allB = (user.allowed_brands || ['all']).includes('all')
    const allR = (user.allowed_restaurants || ['all']).includes('all')
    if (allC && allB && allR) return raw

    return raw.filter(log => {
      const logCity = getCanonicalCity(log.city || log.restaurant_city || log.restaurant_name || '')
      const logBrand = log.brand || log.brand_name || getBrandInfo({ name: log.restaurant_name, brand: log.brand })?.name || ''
      if (!allC && !canAccessCity(logCity || log.city || log.restaurant_name)) return false
      if (!allB && !canAccessBrand(logBrand || log.restaurant_name)) return false
      if (!allR && log.restaurant_id && !canAccessRestaurant(log.restaurant_id)) return false
      return true
    })
  }, [data.stop_audit_log, user, canAccessCity, canAccessBrand, canAccessRestaurant])

  const scopedKpis = useMemo(() => {
    if (!user || user.role === 'admin') return data.kpis
    const allC = (user.allowed_cities || ['all']).includes('all')
    const allB = (user.allowed_brands || ['all']).includes('all')
    const allR = (user.allowed_restaurants || ['all']).includes('all')
    if (allC && allB && allR) return data.kpis

    const list = scopedOrders || []
    let todaySales = 0
    let todayGrossSales = 0
    let kioskCount = 0
    let casierieCount = 0
    let aggregatorsCount = 0
    let ownDeliveryCount = 0
    let activeInKitchen = 0
    let waitingCourier = 0
    let onWayCount = 0
    let deliveredCount = 0
    let problemsCount = 0
    let kSum = 0, kCnt = 0
    let wSum = 0, wCnt = 0
    let dSum = 0, dCnt = 0
    let tSum = 0, tCnt = 0

    list.forEach(o => {
      const net = Number(o.total_amount || 0)
      const gross = Number(o.gross_amount || o.total_amount || 0)
      todaySales += net
      todayGrossSales += gross >= net ? gross : net
      const ch = String(o.channel_type || '').toLowerCase()
      const pl = String(o.platform || '').toLowerCase()
      if (ch === 'kiosk' || pl === 'kiosk') kioskCount++
      else if (ch === 'casierie' || pl === 'casierie' || pl === 'in-store') casierieCount++
      else if (ch === 'own_delivery') ownDeliveryCount++
      else aggregatorsCount++

      if (o.stage === 'wait_cooking' || o.stage === 'cooking') activeInKitchen++
      else if (o.stage === 'ready') waitingCourier++
      else if (o.stage === 'on_way') onWayCount++
      else if (o.stage === 'delivered') deliveredCount++

      if (o.has_problem || o.sla_breached || o.problem) problemsCount++

      if (Number(o.kitchen_minutes) > 0) { kSum += Number(o.kitchen_minutes); kCnt++ }
      if (Number(o.courier_wait_minutes) > 0) { wSum += Number(o.courier_wait_minutes); wCnt++ }
      if (Number(o.delivery_minutes) > 0) { dSum += Number(o.delivery_minutes); dCnt++ }
      if (Number(o.total_minutes || o.lead_time_minutes) > 0) { tSum += Number(o.total_minutes || o.lead_time_minutes); tCnt++ }
    })

    const roundedNet = Math.round(todaySales * 100) / 100
    const roundedGross = Math.round(todayGrossSales * 100) / 100
    const roundedDiscount = Math.max(0, Math.round((roundedGross - roundedNet) * 100) / 100)

    return {
      ...data.kpis,
      today_sales: roundedNet,
      today_gross_sales: roundedGross,
      today_discount_amount: roundedDiscount,
      today_orders_count: list.length,
      kiosk_count: kioskCount,
      casierie_count: casierieCount,
      aggregators_count: aggregatorsCount,
      own_delivery_count: ownDeliveryCount,
      active_in_kitchen: activeInKitchen,
      waiting_courier: waitingCourier,
      on_way_count: onWayCount,
      delivered_count: deliveredCount,
      problems_count: problemsCount,
      avg_kitchen_time: kCnt > 0 ? Number((kSum / kCnt).toFixed(1)) : 0,
      avg_courier_wait_time: wCnt > 0 ? Number((wSum / wCnt).toFixed(1)) : 0,
      avg_delivery_time: dCnt > 0 ? Number((dSum / dCnt).toFixed(1)) : 0,
      avg_total_time: tCnt > 0 ? Number((tSum / tCnt).toFixed(1)) : 0
    }
  }, [data.kpis, scopedOrders, user])

  const scopedPeriodSlices = useMemo(() => {
    const raw = data.period_slices
    if (!Array.isArray(raw)) return null
    if (!user || user.role === 'admin') return raw
    const allC = (user.allowed_cities || ['all']).includes('all')
    const allB = (user.allowed_brands || ['all']).includes('all')
    const allR = (user.allowed_restaurants || ['all']).includes('all')
    if (allC && allB && allR) return raw

    return raw.filter(sl => {
      const slCity = getCanonicalCity(sl.city || sl.restaurant_name || '')
      const slBrand = sl.brand || getBrandInfo({ name: sl.restaurant_name, brand: sl.brand })?.name || ''
      if (!allC && !canAccessCity(slCity || sl.city || sl.restaurant_name)) return false
      if (!allB && !canAccessBrand(slBrand || sl.restaurant_name)) return false
      if (!allR && sl.restaurant_id && !canAccessRestaurant(sl.restaurant_id)) return false
      return true
    })
  }, [data.period_slices, user, canAccessCity, canAccessBrand, canAccessRestaurant])

  return {
    kpis: scopedKpis,
    orders: scopedOrders,
    periodSlices: scopedPeriodSlices,
    stopMatrix: scopedStopMatrix,
    stopAuditLog: scopedStopAuditLog,
    period: data.period,
    dataPeriod: data.period,
    periodLabel: data.period_label,
    periodDateRange: data.period_date_range,
    loading,
    lastUpdated,
    fetchData,
    isAutoRefreshEnabled,
    setIsAutoRefreshEnabled,
    nextRefreshAt,
    secondsUntilRefresh: autoRefreshSeconds
  }
}
