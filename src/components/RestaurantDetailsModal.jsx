import React, { useState, useEffect, useCallback } from 'react'
import { X, Clock, ExternalLink, AlertTriangle, ShieldCheck, ShoppingBag, Database, Send, CheckCircle2, Loader2, Calendar, Flame, RefreshCw, History } from 'lucide-react'
import { useTheme } from '../lib/ThemeContext'
import { useLanguage } from '../lib/LanguageContext'
import BrandAvatar, { cleanRestaurantName } from './BrandAvatar'
import PlatformLogo from './PlatformLogo'
import { getApiUrl } from '../lib/api'
import { supabase } from '../lib/supabaseClient'

export default function RestaurantDetailsModal({ restaurant, isOpen = true, initialTab = 'overview', onClose }) {
  const { isDark } = useTheme()
  const { t, language } = useLanguage()

  const [activeTab, setActiveTab] = useState(initialTab || 'overview')
  const [stops, setStops] = useState([])
  const [loadingStops, setLoadingStops] = useState(false)
  const [kitchenStatus, setKitchenStatus] = useState(null)
  const [loadingKitchen, setLoadingKitchen] = useState(false)

  // Live Menu Audit (Glovo + Wolt vs iiko) & Product History
  const [menuAudit, setMenuAudit] = useState(null)
  const [loadingMenu, setLoadingMenu] = useState(false)
  const [refreshingMenu, setRefreshingMenu] = useState(false)
  const [menuSubTab, setMenuSubTab] = useState('glovo')

  const fetchMenuAudit = useCallback(async (restId, forceRefresh = false) => {
    if (!restId) return
    if (forceRefresh) setRefreshingMenu(true)
    else setLoadingMenu(true)
    try {
      const qs = forceRefresh ? `&refresh=1&_t=${Date.now()}` : ''
      const res = await fetch(getApiUrl(`/api/monitoring/menu-audit?restaurantId=${encodeURIComponent(restId)}${qs}`))
      const data = await res.json()
      if (data?.success) setMenuAudit(data)
    } catch (_) { }
    finally {
      setLoadingMenu(false)
      setRefreshingMenu(false)
    }
  }, [])

  useEffect(() => {
    if (!isOpen || !restaurant) return
    const onKey = (e) => { if (e.key === 'Escape') onClose?.() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isOpen, restaurant, onClose])

  useEffect(() => {
    if (!isOpen || !restaurant?.id) return

    setActiveTab(initialTab || 'overview')
    setMenuAudit(null)
    const hasGlovoUrl = Boolean(restaurant.glovo_url && !String(restaurant.glovo_url).includes('/search'))
    const hasWoltUrl = Boolean(restaurant.wolt_url && !String(restaurant.wolt_url).includes('/search'))
    setMenuSubTab(hasGlovoUrl ? 'glovo' : hasWoltUrl ? 'wolt' : 'iiko_stop')

    // Fetch stops: try API first, fallback to Supabase direct query
    setLoadingStops(true)
    fetch(getApiUrl(`/api/stop-events?restaurantId=${restaurant.id}&limit=20`))
      .then(res => res.json())
      .then(data => {
        if (data.success && data.events) {
          setStops(data.events)
        } else {
          throw new Error('API failed')
        }
      })
      .catch(async () => {
        try {
          const { data, error } = await supabase
            .from('stop_events')
            .select('*')
            .eq('restaurant_id', restaurant.id)
            .order('stopped_at', { ascending: false })
            .limit(20)
          if (!error && data) {
            setStops(data)
          }
        } catch (sbErr) {
          console.error('Supabase stops error:', sbErr)
        }
      })
      .finally(() => setLoadingStops(false))

    // Fetch kitchen activity status (live orders from iiko in the last 30 mins)
    setLoadingKitchen(true)
    fetch(getApiUrl(`/api/kitchen-status?restaurantId=${restaurant.id}&minutes=30`))
      .then(res => res.json())
      .then(data => {
        if (data.success) {
          setKitchenStatus(data)
        } else {
          setKitchenStatus(null)
        }
      })
      .catch(() => setKitchenStatus(null))
      .finally(() => setLoadingKitchen(false))

    if (initialTab === 'menu') {
      fetchMenuAudit(restaurant.id, false)
    }
  }, [isOpen, restaurant?.id, initialTab, fetchMenuAudit])

  // Lazy-load live menu audit when user switches to Menu tab
  useEffect(() => {
    if (isOpen && activeTab === 'menu' && restaurant?.id && !menuAudit && !loadingMenu) {
      fetchMenuAudit(restaurant.id, false)
    }
  }, [isOpen, activeTab, restaurant?.id, menuAudit, loadingMenu, fetchMenuAudit])

  if (!isOpen || !restaurant) return null

  const configuredPlatforms = ['glovo', 'wolt', 'bolt'].filter(p =>
    Boolean(restaurant[`${p}_url`] && !String(restaurant[`${p}_url`]).includes('/search'))
  )
  const configuredMenuPlatforms = configuredPlatforms.filter(p => p === 'glovo' || p === 'wolt')
  const glovoMissingCount = configuredMenuPlatforms.includes('glovo') ? (menuAudit?.platforms?.glovo?.missing_on_platform?.length || 0) : 0
  const woltMissingCount = configuredMenuPlatforms.includes('wolt') ? (menuAudit?.platforms?.wolt?.missing_on_platform?.length || 0) : 0
  const iikoStopCount = menuAudit?.iiko?.stop_list_count || 0
  const totalMenuIssues = glovoMissingCount + woltMissingCount + iikoStopCount

  const cleanedName = cleanRestaurantName(restaurant.name)
  const workingHours = restaurant.working_hours || {}
  const openTime = workingHours.start || '10:00'
  const closeTime = workingHours.end || '22:00'
  const telegramGroup = workingHours.telegram_group_id || restaurant.telegram_group_id || '—'
  const notificationsActive = workingHours.notification_enabled !== false

  const localeCode = language === 'ru' ? 'ru-RU' : language === 'en' ? 'en-US' : 'ro-RO'

  const formatDateTime = (iso) => {
    if (!iso) return '—'
    return new Date(iso).toLocaleString(localeCode, {
      day: '2-digit', month: '2-digit',
      hour: '2-digit', minute: '2-digit'
    })
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      onClick={onClose}
      onKeyDown={(e) => { if (e.key === 'Escape') onClose?.() }}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 apple-sheet-backdrop animate-in fade-in duration-150"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="apple-sheet w-full max-w-3xl flex flex-col max-h-[88vh] overflow-hidden"
      >
        {/* LIQUID GLASS HEADER */}
        <div className="apple-sheet-header px-5 py-3.5 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <BrandAvatar brand={restaurant} size={40} className="rounded-xl shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-[16px] font-semibold tracking-tight leading-snug text-slate-900 dark:text-white truncate">
                  {cleanedName}
                </h3>
                <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold ${
                  restaurant.is_active
                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                    : 'bg-black/[0.06] dark:bg-white/10 text-slate-500 dark:text-slate-400'
                }`}>
                  {restaurant.is_active ? t('common.active') : t('common.inactive')}
                </span>
              </div>
              <p className="text-[12px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                {restaurant.city} · {restaurant.address || t('common.no_address')}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="apple-sheet-close"
          >
            <X size={15} />
          </button>
        </div>

        {/* APPLE SEGMENTED TABS */}
        <div className="px-5 py-2.5 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between shrink-0">
          <div className="apple-segmented">
            <button
              type="button"
              onClick={() => setActiveTab('overview')}
              className={`apple-segment ${activeTab === 'overview' ? 'apple-segment-active' : ''}`}
            >
              <Calendar size={13} />
              <span>{t('details_modal.tab_overview')}</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('stops')}
              className={`apple-segment ${activeTab === 'stops' ? 'apple-segment-active' : ''}`}
            >
              <AlertTriangle size={13} />
              <span>{t('details_modal.tab_stops')}</span>
              {stops.length > 0 && (
                <span className="px-1.5 rounded-full text-[10px] font-semibold tabular-nums bg-amber-500/15 text-amber-700 dark:text-amber-400">
                  {stops.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('menu')}
              className={`apple-segment ${activeTab === 'menu' ? 'apple-segment-active' : ''}`}
            >
              <ShoppingBag size={13} />
              <span>{language === 'ru' ? 'Меню vs iiko' : language === 'en' ? 'Menu vs iiko' : 'Meniu vs iiko'}</span>
              {totalMenuIssues > 0 && (
                <span className="px-1.5 rounded-full text-[10px] font-semibold tabular-nums bg-rose-500/15 text-rose-600 dark:text-rose-400">
                  {totalMenuIssues}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* BODY */}
        <div className="p-5 overflow-y-auto custom-scrollbar flex-1 space-y-4">
          
          {/* TAB 1: OVERVIEW */}
          {activeTab === 'overview' && (
            <div className="space-y-4">
              
              {/* Metrics row */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="apple-inset-card p-3.5">
                  <div className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                    <Clock size={13} className="text-[#047857] dark:text-[#10B981]" /> {t('settings.field_working_hours')}
                  </div>
                  <div className="text-[16px] font-semibold mt-1 text-slate-900 dark:text-white tabular-nums">
                    {openTime} – {closeTime}
                  </div>
                  <div className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium mt-0.5">
                    {t('settings.card_schedules_desc')}
                  </div>
                </div>

                <div className="apple-inset-card p-3.5">
                  <div className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                    <Send size={13} className="text-[#047857] dark:text-[#10B981]" /> Telegram
                  </div>
                  <div className="text-[13px] font-semibold mt-1 text-slate-900 dark:text-white truncate" title={telegramGroup}>
                    {telegramGroup}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1.5">
                    <span className={`w-1.5 h-1.5 rounded-full ${notificationsActive ? 'bg-emerald-500' : 'bg-slate-400'}`}></span>
                    {notificationsActive
                      ? (language === 'ru' ? 'Уведомления активны' : language === 'en' ? 'Alerts Active' : 'Alerte Active')
                      : (language === 'ru' ? 'Отключено' : language === 'en' ? 'Disabled' : 'Dezactivat')}
                  </div>
                </div>

                <div className="apple-inset-card p-3.5">
                  <div className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                    <Database size={13} className="text-[#047857] dark:text-[#10B981]" /> {t('settings.field_revenue_rate')}
                  </div>
                  <div className="text-[16px] font-semibold mt-1 text-slate-900 dark:text-white tabular-nums">
                    {restaurant.revenue_per_hour || 100} RON / h
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {language === 'ru' ? 'Расчёт потерь простоя' : language === 'en' ? 'Downtime loss basis' : 'Calcul downtime financiar'}
                  </div>
                </div>
              </div>

              {/* Diagnostic Bucătărie & Comenzi Live (iiko) */}
              <div className={`p-3.5 rounded-[14px] border transition-all ${
                kitchenStatus?.kitchen_busy
                  ? (isDark ? 'bg-amber-950/20 border-amber-800/40 text-amber-200' : 'bg-amber-50/70 border-amber-200/80 text-amber-900')
                  : 'apple-inset-card text-slate-700 dark:text-slate-300'
              }`}>
                <div className="flex items-center justify-between gap-3 mb-1.5">
                  <div className="flex items-center gap-2">
                    <Flame size={15} className={kitchenStatus?.kitchen_busy ? 'text-amber-500' : 'text-slate-400'} />
                    <span className="text-[12.5px] font-semibold">
                      {language === 'ru'
                        ? 'Активность кухни (последние 30 мин)'
                        : language === 'en'
                          ? 'Kitchen activity diagnostic (last 30 min)'
                          : 'Diagnostic activitate bucătărie (ultimele 30 min)'}
                    </span>
                  </div>
                  <span className={`text-[10.5px] font-semibold px-2.5 py-0.5 rounded-full ${
                    kitchenStatus?.kitchen_busy
                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
                      : 'bg-black/[0.06] dark:bg-white/10 text-slate-600 dark:text-slate-300'
                  }`}>
                    {loadingKitchen
                      ? (language === 'ru' ? 'Проверка...' : language === 'en' ? 'Checking...' : 'Verificare...')
                      : kitchenStatus?.kitchen_busy
                        ? (language === 'ru' ? 'Кухня активна' : language === 'en' ? 'Kitchen active' : 'Bucătărie activă')
                        : (language === 'ru' ? 'Нет недавних заказов' : language === 'en' ? 'No recent orders' : 'Fără comenzi recente')}
                  </span>
                </div>
                <div className="text-[12px]">
                  {loadingKitchen ? (
                    <span className="text-slate-400">
                      {language === 'ru' ? 'Запрашиваем статус заказов iiko...' : language === 'en' ? 'Querying live iiko orders...' : 'Se interoghează starea comenzilor live iiko...'}
                    </span>
                  ) : kitchenStatus?.kitchen_busy ? (
                    <span>
                      {language === 'ru' ? (
                        <>Получено <strong>{kitchenStatus.total_orders_count} заказов</strong> ({kitchenStatus.restaurant_orders_count} зал / касса, {kitchenStatus.delivery_orders_count} доставка). Кухня активно готовит.</>
                      ) : language === 'en' ? (
                        <>Received <strong>{kitchenStatus.total_orders_count} recent orders</strong> ({kitchenStatus.restaurant_orders_count} dine-in / POS, {kitchenStatus.delivery_orders_count} delivery). Kitchen is actively cooking.</>
                      ) : (
                        <>S-au recepționat <strong>{kitchenStatus.total_orders_count} comenzi</strong> recent ({kitchenStatus.restaurant_orders_count} restaurant / casă, {kitchenStatus.delivery_orders_count} livrări). Bucătăria gătește comenzi fizice.</>
                      )}
                    </span>
                  ) : (
                    <span className="text-slate-500 dark:text-slate-400">
                      {language === 'ru'
                        ? 'Нет новых заказов за последние 30 минут (iiko Cloud Webhook активен).'
                        : language === 'en'
                          ? 'No new orders received in the last 30 minutes (iiko Cloud Webhook ready).'
                          : 'Nicio comandă nouă recepționată în ultimele 30 de minute (iiko Cloud Webhook pregătit).'}
                    </span>
                  )}
                </div>
              </div>

              {/* Platform links — afișăm STRICT platformele active pe care operează locația */}
              {configuredPlatforms.length > 0 && (
              <div>
                <h4 className="text-[12px] font-semibold text-slate-600 dark:text-slate-300 mb-2">
                  {t('settings.section_platform_links')}
                </h4>
                <div className={`grid grid-cols-1 ${configuredPlatforms.length === 2 ? 'sm:grid-cols-2' : configuredPlatforms.length >= 3 ? 'sm:grid-cols-3' : ''} gap-2.5`}>
                  {configuredPlatforms.map(platform => {
                    const url = restaurant[`${platform}_url`]
                    return (
                      <div
                        key={platform}
                        className="apple-inset-card px-3.5 py-2.5 flex items-center justify-between gap-2.5"
                      >
                        <div className="flex items-center gap-2">
                          <PlatformLogo platform={platform} size={20} />
                          <span className="text-[12.5px] font-semibold capitalize text-slate-900 dark:text-white">{platform === 'bolt' ? 'Bolt Food' : platform}</span>
                        </div>
                        <a
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="apple-btn-sm text-[#047857] dark:text-[#10B981]"
                        >
                          <span>Link</span>
                          <ExternalLink size={10} />
                        </a>
                      </div>
                    )
                  })}
                </div>
              </div>
              )}

              {/* iiko organization */}
              {restaurant.iiko_restaurant_id && (
                <div className={`p-4 rounded-2xl border flex items-center justify-between gap-3 ${
                  isDark ? 'bg-slate-800/30 border-slate-800' : 'bg-slate-50/70 border-slate-200'
                }`}>
                  <div className="flex items-center gap-3">
                    <PlatformLogo platform="iiko" size={24} />
                    <div>
                      <div className="text-xs font-bold">iiko Cloud ID</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 select-all">
                        {restaurant.iiko_restaurant_id}
                      </div>
                    </div>
                  </div>
                  <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                    <ShieldCheck size={14} /> {language === 'ru' ? 'Синхронизирован' : language === 'en' ? 'Synced' : 'Sincronizat'}
                  </span>
                </div>
              )}

            </div>
          )}

          {/* TAB 2: STOPS */}
          {activeTab === 'stops' && (
            <div>
              {loadingStops ? (
                <div className="py-12 flex justify-center">
                  <Loader2 className="animate-spin text-emerald-600" size={28} />
                </div>
              ) : stops.length === 0 ? (
                <div className="py-12 text-center text-slate-500 dark:text-slate-400 text-xs font-medium">
                  {t('details_modal.no_stops')}
                </div>
              ) : (
                <div className="rounded-2xl border overflow-hidden">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className={`border-b text-[10px] font-bold uppercase tracking-wider ${
                      isDark ? 'bg-slate-800/60 border-slate-800 text-slate-400' : 'bg-slate-50 border-slate-200 text-slate-500'
                    }`}>
                      <tr>
                        <th className="px-4 py-3">{language === 'ru' ? 'Платформа' : language === 'en' ? 'Platform' : 'Platformă'}</th>
                        <th className="px-4 py-3">{language === 'ru' ? 'Начало' : language === 'en' ? 'From' : 'De la'}</th>
                        <th className="px-4 py-3">{language === 'ru' ? 'Окончание' : language === 'en' ? 'Until' : 'Până la'}</th>
                        <th className="px-4 py-3">{language === 'ru' ? 'Длительность' : language === 'en' ? 'Duration' : 'Durată'}</th>
                        <th className="px-4 py-3 text-right">{language === 'ru' ? 'Потери' : language === 'en' ? 'Est. Loss' : 'Pierdere'}</th>
                      </tr>
                    </thead>
                    <tbody className={`divide-y ${isDark ? 'divide-slate-800' : 'divide-slate-100'}`}>
                      {stops.map(s => {
                        const isLive = !s.resumed_at
                        return (
                          <tr key={s.id} className={isDark ? 'hover:bg-slate-800/30' : 'hover:bg-slate-50/50'}>
                            <td className="px-4 py-3 font-bold flex items-center gap-2">
                              <PlatformLogo platform={s.platform} size={16} />
                              <span className="capitalize">{s.platform}</span>
                            </td>
                            <td className="px-4 py-3 tabular-nums">{formatDateTime(s.stopped_at)}</td>
                            <td className="px-4 py-3 tabular-nums">
                              {isLive ? (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-600 dark:bg-rose-950/40 dark:text-rose-400">
                                  {language === 'ru' ? 'Активен' : language === 'en' ? 'Active' : 'Activ'}
                                </span>
                              ) : (
                                formatDateTime(s.resumed_at)
                              )}
                            </td>
                            <td className="px-4 py-3 font-semibold tabular-nums">
                              {s.duration_minutes ? `${s.duration_minutes} ${language === 'ru' ? 'мин' : 'min'}` : '—'}
                            </td>
                            <td className="px-4 py-3 text-right font-bold tabular-nums text-rose-600 dark:text-rose-400">
                              {s.estimated_loss_amount ? `${s.estimated_loss_amount} RON` : '—'}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: LIVE MENU AUDIT (GLOVO + WOLT vs IIKO) & PRODUCT HISTORY */}
          {activeTab === 'menu' && (
            <div className="space-y-4">
              {/* Top Action Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="text-[12px] text-slate-600 dark:text-slate-300">
                  {menuAudit?.checked_at ? (
                    <span className="tabular-nums">
                      {language === 'ru' ? 'Последняя сверка:' : language === 'en' ? 'Last audit:' : 'Ultima verificare:'}{' '}
                      <strong className="text-slate-900 dark:text-white">{formatDateTime(menuAudit.checked_at)}</strong>
                      {menuAudit?.iiko?.root_group && (
                        <span className="ml-2 text-[11px] text-slate-500 dark:text-slate-400">
                          (iiko: {menuAudit.iiko.root_group})
                        </span>
                      )}
                    </span>
                  ) : (
                    <span>
                      {language === 'ru'
                        ? 'Сверка меню Glovo и Wolt с активным каталогом iiko'
                        : language === 'en'
                          ? 'Live menu comparison of Glovo & Wolt against active iiko catalog'
                          : 'Comparație live a meniului Glovo și Wolt față de catalogul activ iiko'}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={loadingMenu || refreshingMenu}
                  onClick={() => fetchMenuAudit(restaurant.id, true)}
                  className="apple-btn-sm text-[#047857] dark:text-[#10B981] disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw size={12} className={(loadingMenu || refreshingMenu) ? 'animate-spin' : ''} />
                  <span>
                    {refreshingMenu
                      ? (language === 'ru' ? 'Сканирование...' : language === 'en' ? 'Scanning...' : 'Se scanează...')
                      : (language === 'ru' ? 'Проверить сейчас' : language === 'en' ? 'Compare live now' : 'Compară live acum')}
                  </span>
                </button>
              </div>

              {loadingMenu && !menuAudit ? (
                <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-500 dark:text-slate-400 text-xs">
                  <Loader2 className="animate-spin text-[#047857] dark:text-[#10B981]" size={26} />
                  <span>
                    {language === 'ru'
                      ? 'Загружаем живые меню iiko, Glovo и Wolt...'
                      : language === 'en'
                        ? 'Fetching live iiko, Glovo & Wolt menus...'
                        : 'Se încarcă meniurile live iiko, Glovo și Wolt...'}
                  </span>
                </div>
              ) : menuAudit ? (
                <>
                  {/* Summary KPI Cards — afișăm STRICT platformele active ale locației (fără N/A pe canale inexistente) */}
                  <div className={`grid grid-cols-1 ${configuredMenuPlatforms.length >= 2 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-2.5`}>
                    <div className="apple-inset-card p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                          <PlatformLogo platform="iiko" size={14} /> iiko (POS)
                        </span>
                        <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold tabular-nums ${
                          iikoStopCount > 0 ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400' : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                        }`}>
                          {iikoStopCount} stop
                        </span>
                      </div>
                      <div className="text-[17px] font-semibold text-slate-900 dark:text-white tabular-nums mt-1">
                        {menuAudit.iiko?.total_dishes ?? 0} <span className="text-[11.5px] font-normal text-slate-500">{language === 'ru' ? 'блюд' : language === 'en' ? 'items' : 'produse'}</span>
                      </div>
                    </div>

                    {configuredMenuPlatforms.map(plat => {
                      const pData = menuAudit.platforms?.[plat]
                      const miss = pData?.missing_on_platform?.length || 0
                      const desync = pData?.iiko_stop_desync?.length || 0
                      return (
                        <div key={plat} className="apple-inset-card p-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5 capitalize">
                              <PlatformLogo platform={plat} size={14} /> {plat}
                            </span>
                            {pData?.ok ? (
                              <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold tabular-nums ${
                                (miss > 0 || desync > 0)
                                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
                                  : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                              }`}>
                                {miss === 0 && desync === 0 ? '100% OK' : `${miss} ${language === 'ru' ? 'нет' : language === 'en' ? 'missing' : 'lipsă'}`}
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-500/12 text-slate-500 dark:text-slate-400">
                                —
                              </span>
                            )}
                          </div>
                          <div className="text-[17px] font-semibold text-slate-900 dark:text-white tabular-nums mt-1">
                            {pData?.ok ? (
                              <>
                                {pData.total_live}{' '}
                                <span className="text-[11.5px] font-normal text-slate-500">
                                  ({pData.coverage_pct}% vs iiko)
                                </span>
                              </>
                            ) : pData?.platform_items_total > 0 ? (
                              <>
                                {pData.platform_items_total}{' '}
                                <span className="text-[11.5px] font-normal text-slate-500">live</span>
                              </>
                            ) : '—'}
                          </div>
                          {!pData?.ok && pData?.error && (
                            <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2">
                              {pData.error}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>

                  {/* Sub-tabs: doar platformele active ale locației + Stop-List iiko + Istoric Produse */}
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {[
                      ...(configuredMenuPlatforms.includes('glovo') ? [{ id: 'glovo', label: 'Glovo vs iiko', count: glovoMissingCount }] : []),
                      ...(configuredMenuPlatforms.includes('wolt') ? [{ id: 'wolt', label: 'Wolt vs iiko', count: woltMissingCount }] : []),
                      { id: 'iiko_stop', label: 'Stop-List iiko', count: iikoStopCount },
                      { id: 'history', label: language === 'ru' ? 'История блюд' : language === 'en' ? 'Product History' : 'Istoric Produse', count: menuAudit.history?.length || 0 }
                    ].map(st => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setMenuSubTab(st.id)}
                        className={`px-3 py-1.5 rounded-full text-[11.5px] font-semibold border transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                          menuSubTab === st.id
                            ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900 dark:border-white'
                            : 'bg-transparent text-slate-600 dark:text-slate-300 border-black/[0.08] dark:border-white/[0.1] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                        }`}
                      >
                        {st.id === 'history' && <History size={12} />}
                        <span>{st.label}</span>
                        {st.count > 0 && (
                          <span className={`px-1.5 rounded-full text-[10px] tabular-nums ${
                            menuSubTab === st.id
                              ? 'bg-white/20 text-current dark:bg-black/15'
                              : 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                          }`}>
                            {st.count}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>

                  {/* Sub-tab content: Glovo or Wolt diff */}
                  {(menuSubTab === 'glovo' || menuSubTab === 'wolt') && (() => {
                    const pData = menuAudit.platforms?.[menuSubTab]
                    if (!pData?.ok) {
                      return (
                        <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                          {pData?.error || (language === 'ru' ? 'Платформа недоступна' : 'Platformă indisponibilă')}
                        </div>
                      )
                    }
                    const missing = pData.missing_on_platform || []
                    const missingCats = pData.missing_categories || []
                    const desyncs = pData.iiko_stop_desync || []
                    return (
                      <div className="space-y-3">
                        {missingCats.length > 0 && (
                          <div className="p-3 rounded-xl border bg-rose-500/10 border-rose-500/25 text-xs text-rose-700 dark:text-rose-300">
                            <strong className="font-semibold">
                              {language === 'ru' ? 'Целые категории отсутствуют:' : language === 'en' ? 'Entire categories missing:' : 'Categorii întregi lipsă:'}
                            </strong>{' '}
                            {missingCats.map(c => `${c.category} (${c.iiko_items_count})`).join(', ')}
                          </div>
                        )}

                        {desyncs.length > 0 && (
                          <div className="p-3 rounded-xl border bg-amber-500/10 border-amber-500/25 text-xs text-amber-800 dark:text-amber-300">
                            <strong className="font-semibold">
                              {language === 'ru' ? 'На стопе в iiko, но ещё продаётся на платформе:' : language === 'en' ? 'Stopped in iiko, still selling on platform:' : 'Oprite în iiko, dar încă active la vânzare:'}
                            </strong>{' '}
                            {desyncs.map(d => d.name).join(', ')}
                          </div>
                        )}

                        {missing.length === 0 ? (
                          <div className="py-10 text-center text-xs font-medium text-emerald-700 dark:text-emerald-400 flex flex-col items-center gap-1.5">
                            <CheckCircle2 size={22} />
                            <span>
                              {language === 'ru'
                                ? `Все активные блюда из iiko присутствуют на ${menuSubTab.toUpperCase()} (100%)`
                                : language === 'en'
                                  ? `All active iiko dishes are live on ${menuSubTab.toUpperCase()} (100%)`
                                  : `Toate produsele active din iiko sunt prezente pe ${menuSubTab.toUpperCase()} (100%)`}
                            </span>
                          </div>
                        ) : (
                          <div className="rounded-2xl border border-black/[0.07] dark:border-white/[0.08] overflow-x-auto">
                            <table className="w-full text-left text-xs border-collapse">
                              <thead className={`border-b text-[10.5px] font-semibold uppercase tracking-wider ${
                                isDark ? 'bg-white/[0.03] border-white/[0.08] text-slate-400' : 'bg-slate-50 border-slate-200 text-slate-500'
                              }`}>
                                <tr>
                                  <th className="px-4 py-2.5">{t('details_modal.product_name')}</th>
                                  <th className="px-4 py-2.5">{t('details_modal.category')}</th>
                                  <th className="px-4 py-2.5 text-right">{language === 'ru' ? 'Цена iiko' : language === 'en' ? 'iiko Price' : 'Preț iiko'}</th>
                                  <th className="px-4 py-2.5 text-right">Status</th>
                                </tr>
                              </thead>
                              <tbody className={`divide-y ${isDark ? 'divide-white/[0.06]' : 'divide-slate-100'}`}>
                                {missing.map((item, idx) => (
                                  <tr key={idx} className={isDark ? 'hover:bg-white/[0.03]' : 'hover:bg-slate-50/60'}>
                                    <td className="px-4 py-2.5 font-semibold text-slate-900 dark:text-white">{item.name}</td>
                                    <td className="px-4 py-2.5 text-slate-500 dark:text-slate-400">{item.category}</td>
                                    <td className="px-4 py-2.5 text-right tabular-nums text-slate-700 dark:text-slate-300">
                                      {item.iiko_price ? `${item.iiko_price} RON` : '—'}
                                    </td>
                                    <td className="px-4 py-2.5 text-right">
                                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-500/12 text-rose-600 dark:text-rose-400 whitespace-nowrap">
                                        {language === 'ru' ? `Нет на ${menuSubTab}` : language === 'en' ? `Missing on ${menuSubTab}` : `Lipsă pe ${menuSubTab}`}
                                      </span>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )
                  })()}

                  {/* Sub-tab: iiko Stop-List */}
                  {menuSubTab === 'iiko_stop' && (
                    <div>
                      {(!menuAudit.iiko?.stop_list || menuAudit.iiko.stop_list.length === 0) ? (
                        <div className="py-10 text-center text-xs font-medium text-emerald-700 dark:text-emerald-400 flex flex-col items-center gap-1.5">
                          <CheckCircle2 size={22} />
                          <span>
                            {language === 'ru'
                              ? 'В стоп-листе iiko нет остановленных блюд'
                              : language === 'en'
                                ? 'No items currently on iiko stop-list'
                                : 'Niciun produs oprit în stop-list-ul iiko'}
                          </span>
                        </div>
                      ) : (
                        <div className="rounded-2xl border border-black/[0.07] dark:border-white/[0.08] overflow-x-auto">
                          <table className="w-full text-left text-xs border-collapse">
                            <thead className={`border-b text-[10.5px] font-semibold uppercase tracking-wider ${
                              isDark ? 'bg-white/[0.03] border-white/[0.08] text-slate-400' : 'bg-slate-50 border-slate-200 text-slate-500'
                            }`}>
                              <tr>
                                <th className="px-4 py-2.5">{t('details_modal.product_name')}</th>
                                <th className="px-4 py-2.5">{t('details_modal.category')}</th>
                                <th className="px-4 py-2.5 text-right">Status iiko</th>
                              </tr>
                            </thead>
                            <tbody className={`divide-y ${isDark ? 'divide-white/[0.06]' : 'divide-slate-100'}`}>
                              {menuAudit.iiko.stop_list.map((p, idx) => (
                                <tr key={idx}>
                                  <td className="px-4 py-2.5 font-semibold text-slate-900 dark:text-white">{p.name}</td>
                                  <td className="px-4 py-2.5 text-slate-500 dark:text-slate-400">{p.category}</td>
                                  <td className="px-4 py-2.5 text-right">
                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-500/12 text-rose-600 dark:text-rose-400">
                                      Stop iiko (0)
                                    </span>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Sub-tab: Istoric Produse (disparitions & reappearances) */}
                  {menuSubTab === 'history' && (
                    <div>
                      {(!menuAudit.history || menuAudit.history.length === 0) ? (
                        <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                          {language === 'ru'
                            ? 'История исчезновений блюд пуста — все блюда были в наличии.'
                            : language === 'en'
                              ? 'No product disappearance history recorded yet.'
                              : 'Niciun incident de produs lipsă înregistrat în istoric.'}
                        </div>
                      ) : (
                        <div className="rounded-2xl border border-black/[0.07] dark:border-white/[0.08] overflow-x-auto">
                          <table className="w-full text-left text-xs border-collapse">
                            <thead className={`border-b text-[10.5px] font-semibold uppercase tracking-wider ${
                              isDark ? 'bg-white/[0.03] border-white/[0.08] text-slate-400' : 'bg-slate-50 border-slate-200 text-slate-500'
                            }`}>
                              <tr>
                                <th className="px-3.5 py-2.5">{language === 'ru' ? 'Платформа' : language === 'en' ? 'Platform' : 'Platformă'}</th>
                                <th className="px-3.5 py-2.5">{t('details_modal.product_name')}</th>
                                <th className="px-3.5 py-2.5">{language === 'ru' ? 'С' : language === 'en' ? 'From' : 'De la'}</th>
                                <th className="px-3.5 py-2.5">{language === 'ru' ? 'До' : language === 'en' ? 'Until' : 'Până la'}</th>
                                <th className="px-3.5 py-2.5 text-right">{language === 'ru' ? 'Длит.' : language === 'en' ? 'Duration' : 'Durată'}</th>
                              </tr>
                            </thead>
                            <tbody className={`divide-y ${isDark ? 'divide-white/[0.06]' : 'divide-slate-100'}`}>
                              {menuAudit.history.map((ev) => (
                                <tr key={ev.id} className={isDark ? 'hover:bg-white/[0.03]' : 'hover:bg-slate-50/60'}>
                                  <td className="px-3.5 py-2.5 font-semibold">
                                    <span className="inline-flex items-center gap-1.5 capitalize">
                                      <PlatformLogo platform={ev.platform} size={14} />
                                      {ev.platform}
                                    </span>
                                  </td>
                                  <td className="px-3.5 py-2.5">
                                    <div className="font-semibold text-slate-900 dark:text-white">{ev.product_name}</div>
                                    <div className="text-[10.5px] text-slate-500 dark:text-slate-400">{ev.category}</div>
                                  </td>
                                  <td className="px-3.5 py-2.5 tabular-nums whitespace-nowrap">{formatDateTime(ev.started_at)}</td>
                                  <td className="px-3.5 py-2.5 tabular-nums whitespace-nowrap">
                                    {!ev.ended_at ? (
                                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-500/12 text-rose-600 dark:text-rose-400">
                                        {language === 'ru' ? 'Сейчас нет' : language === 'en' ? 'Still missing' : 'Lipsă acum'}
                                      </span>
                                    ) : formatDateTime(ev.ended_at)}
                                  </td>
                                  <td className="px-3.5 py-2.5 text-right tabular-nums font-semibold">
                                    {ev.duration_minutes ? `${ev.duration_minutes} min` : '—'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                  {language === 'ru'
                    ? 'Нажмите «Проверить сейчас», чтобы сравнить меню Glovo и Wolt с iiko.'
                    : language === 'en'
                      ? 'Click "Compare live now" to audit Glovo & Wolt menus against iiko.'
                      : 'Apasă „Compară live acum” pentru a verifica produsele Glovo și Wolt față de iiko.'}
                </div>
              )}
            </div>
          )}

        </div>

        {/* FOOTER */}
        <div className={`p-4 px-6 border-t flex items-center justify-end ${isDark ? 'border-slate-800 bg-slate-900/80' : 'border-slate-100 bg-slate-50/80'}`}>
          <button
            onClick={onClose}
            className={`px-5 h-9 rounded-full text-xs font-bold border transition-colors ${
              isDark ? 'border-slate-700 bg-slate-800 hover:bg-slate-700 text-white' : 'border-slate-200 bg-white hover:bg-slate-100 text-slate-800'
            }`}
          >
            {t('common.close')}
          </button>
        </div>

      </div>
    </div>
  )
}
