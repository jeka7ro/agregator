import React, { useState, useEffect, useMemo, useRef } from 'react'
import {
  Users,
  UserPlus,
  ShieldCheck,
  Search,
  X,
  Edit2,
  Trash2,
  Send,
  KeyRound,
  CheckCircle2,
  AlertCircle,
  Clock,
  MapPin,
  Store,
  LayoutGrid,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Mail,
  Copy,
  Check,
  Upload,
  Eye,
  EyeOff,
  SlidersHorizontal,
  UserCheck,
  Lock
} from 'lucide-react'
import { useTheme } from '../lib/ThemeContext'
import { useLanguage } from '../lib/LanguageContext'
import { useAuth, ROLE_META } from '../lib/AuthContext'
import { getApiUrl, fetchJsonDedup, clearApiDedupCache } from '../lib/api'
import { getCanonicalCity } from '../lib/orderUtils'
import { supabase } from '../lib/supabaseClient'
import UserAvatar, { compressAvatarImage } from '../components/UserAvatar'
import BrandAvatar, { cleanRestaurantName } from '../components/BrandAvatar'

const AUTHORITATIVE_BRANDS = ['Roll Master', 'Poki Woki', 'Love Sushi', 'Smash Me', 'Crunch']

const DEFAULT_CITIES = [
  'BUCURESTI',
  'IASI',
  'CONSTANTA',
  'CLUJ-NAPOCA',
  'TIMISOARA',
  'BRASOV',
  'GALATI',
  'CRAIOVA',
  'PLOIESTI',
  'ORADEA',
  'SIBIU',
  'BACAU',
  'SUCEAVA',
  'PITESTI',
  'ARAD',
  'TARGU MURES'
]

const ALL_MODULES = [
  { key: 'dashboard', labelRo: 'Dashboard', labelRu: 'Дашборд', labelEn: 'Dashboard' },
  { key: 'dispatch', labelRo: 'Dispecerat Live', labelRu: 'Диспетчерская', labelEn: 'Live Dispatch' },
  { key: 'couriers-map', labelRo: 'Harta Curieri', labelRu: 'Карта курьеров', labelEn: 'Couriers Map' },
  { key: 'customers', labelRo: 'Clienți CRM', labelRu: 'Клиенты CRM', labelEn: 'Customers CRM' },
  { key: 'monitoring', labelRo: 'Monitorizare', labelRu: 'Мониторинг', labelEn: 'Monitoring' },
  { key: 'reputation', labelRo: 'Recenzii & Rating', labelRu: 'Отзывы и Рейтинг', labelEn: 'Reviews & Rating' },
  { key: 'alerts', labelRo: 'Alerte', labelRu: 'Алерты', labelEn: 'Alerts' },
  { key: 'reports', labelRo: 'Rapoarte', labelRu: 'Отчеты', labelEn: 'Reports' },
  { key: 'users', labelRo: 'Utilizatori & Roluri', labelRu: 'Пользователи и Роли', labelEn: 'Users & Roles' },
  { key: 'settings', labelRo: 'Setări Sistem', labelRu: 'Настройки', labelEn: 'Settings' }
]

function randomPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789'
  let out = ''
  for (let i = 0; i < 8; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length))
  }
  return `${out}!`
}

export default function UsersManagement() {
  const { isDark } = useTheme()
  const { language } = useLanguage()
  const tr = (ro, en, ru) => (language === 'ru' ? ru : language === 'en' ? en : ro)
  const { user: currentUser, switchUserDirect } = useAuth()
  const fileInputRef = useRef(null)

  const [users, setUsers] = useState([])
  const [restaurants, setRestaurants] = useState([])
  const [brevoStatus, setBrevoStatus] = useState({
    hasApiKey: false,
    maskedApiKey: '',
    senderEmail: 'jeka7ro@gmail.com',
    senderName: 'GetApp.FooD',
    enabled: true
  })
  const [loading, setLoading] = useState(true)
  const [toast, setToast] = useState(null)

  // Filters, Search, Sort & Pagination
  const [roleFilter, setRoleFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [sortCol, setSortCol] = useState('created_at')
  const [sortDir, setSortDir] = useState('desc')
  const [currentPage, setCurrentPage] = useState(1)
  const [rowsPerPage, setRowsPerPage] = useState(15)

  // Invite / Edit Modal State
  const [isUserModalOpen, setIsUserModalOpen] = useState(false)
  const [editingUser, setEditingUser] = useState(null)
  const [formFirstName, setFormFirstName] = useState('')
  const [formLastName, setFormLastName] = useState('')
  const [formEmail, setFormEmail] = useState('')
  const [formPhone, setFormPhone] = useState('')
  const [formRole, setFormRole] = useState('operational')
  const [formAvatarUrl, setFormAvatarUrl] = useState('')
  const [formTempPassword, setFormTempPassword] = useState('')
  const [formMustChangePass, setFormMustChangePass] = useState(true)
  const [formSendBrevoEmail, setFormSendBrevoEmail] = useState(true)
  const [formStatus, setFormStatus] = useState('active')
  const [formPages, setFormPages] = useState(ROLE_META.operational.defaultPages)
  const [formCities, setFormCities] = useState(['all'])
  const [formBrands, setFormBrands] = useState(['all'])
  const [formRestaurants, setFormRestaurants] = useState(['all'])
  const [formTelegramUsername, setFormTelegramUsername] = useState('')
  const [formTelegramAlertsEnabled, setFormTelegramAlertsEnabled] = useState(false)
  const [telegramBot, setTelegramBot] = useState({ username: 'GetAppFoodAlertsBot', configured: true })
  const [testingTelegramId, setTestingTelegramId] = useState(null)
  const [copiedTgLink, setCopiedTgLink] = useState(false)
  const [savingUser, setSavingUser] = useState(false)
  const [copiedId, setCopiedId] = useState(null)

  // Brevo Modal State
  const [isBrevoModalOpen, setIsBrevoModalOpen] = useState(false)
  const [brevoApiKeyInput, setBrevoApiKeyInput] = useState('')
  const [brevoSenderEmailInput, setBrevoSenderEmailInput] = useState('')
  const [brevoSenderNameInput, setBrevoSenderNameInput] = useState('')
  const [savingBrevo, setSavingBrevo] = useState(false)

  // Delete Confirmation Modal
  const [deleteTargetUser, setDeleteTargetUser] = useState(null)

  const showToast = (type, text) => {
    setToast({ type, text })
    setTimeout(() => {
      setToast(prev => (prev?.text === text ? null : prev))
    }, 4500)
  }

  const fetchAll = async (force = false) => {
    setLoading(true)
    try {
      if (force) clearApiDedupCache('/api/users')
      const [uRes, rApiRes] = await Promise.all([
        fetchJsonDedup(getApiUrl('/api/users'), { ttlMs: 15000, force }).catch(() => null),
        fetchJsonDedup(getApiUrl('/api/settings/restaurants'), { ttlMs: 60000, force }).catch(() => null)
      ])
      if (uRes?.success) {
        setUsers(uRes.users || [])
        if (uRes.telegramBot?.username) {
          setTelegramBot(uRes.telegramBot)
        }
        if (uRes.brevo) {
          setBrevoStatus(uRes.brevo)
          setBrevoSenderEmailInput(uRes.brevo.senderEmail || 'jeka7ro@gmail.com')
          setBrevoSenderNameInput(uRes.brevo.senderName || 'GetApp.FooD')
        }
      }
      if (rApiRes?.success && Array.isArray(rApiRes.restaurants) && rApiRes.restaurants.length > 0) {
        setRestaurants(rApiRes.restaurants.map(r => ({ ...r, brand: r.brands?.name || r.brand || '' })))
      } else {
        const rRes = await supabase.from('restaurants').select('id, name, brand_id, city, is_active, brands(name)').order('name')
        if (Array.isArray(rRes?.data)) {
          setRestaurants(rRes.data.map(r => ({ ...r, brand: r.brands?.name || '' })))
        }
      }
    } catch (_) {}
    setLoading(false)
  }

  useEffect(() => {
    fetchAll()
  }, [])

  const availableCities = useMemo(() => {
    const set = new Set(DEFAULT_CITIES.map(c => getCanonicalCity(c) || c))
    for (const r of restaurants) {
      const canon = getCanonicalCity(r.city || r.name || '')
      if (canon && canon !== 'NECUNOSCUT') set.add(canon)
    }
    return Array.from(set).sort()
  }, [restaurants])

  // KPIs
  const kpis = useMemo(() => {
    const total = users.length
    const active = users.filter(u => u.status === 'active' && !u.must_change_password).length
    const invited = users.filter(u => u.status === 'invited' || u.must_change_password).length
    const adminsAndSup = users.filter(u => u.role === 'admin' || u.role === 'supervisor').length
    const opsAndMkt = users.filter(u => u.role === 'operational' || u.role === 'marketing').length
    const managers = users.filter(u => u.role === 'restaurant_manager').length
    return { total, active, invited, adminsAndSup, opsAndMkt, managers }
  }, [users])

  // Filtering & Sorting
  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    const list = users.filter(u => {
      if (roleFilter !== 'all' && u.role !== roleFilter) return false
      if (statusFilter === 'active' && (u.status !== 'active' || u.must_change_password)) return false
      if (statusFilter === 'invited' && !u.must_change_password && u.status !== 'invited') return false
      if (statusFilter === 'blocked' && u.status !== 'blocked') return false
      if (q) {
        const hay = `${u.first_name || ''} ${u.last_name || ''} ${u.email || ''} ${u.phone || ''} ${u.role || ''} ${(u.allowed_cities || []).join(' ')} ${(u.allowed_brands || []).join(' ')}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })

    list.sort((a, b) => {
      const dir = sortDir === 'asc' ? 1 : -1
      if (sortCol === 'name') {
        return dir * String(a.full_name || '').localeCompare(String(b.full_name || ''))
      }
      if (sortCol === 'role') {
        return dir * String(a.role || '').localeCompare(String(b.role || ''))
      }
      if (sortCol === 'cities') {
        const ca = (a.allowed_cities || []).includes('all') ? 999 : (a.allowed_cities || []).length
        const cb = (b.allowed_cities || []).includes('all') ? 999 : (b.allowed_cities || []).length
        return dir * (ca - cb)
      }
      if (sortCol === 'brands') {
        const ba = (a.allowed_brands || []).includes('all') ? 999 : (a.allowed_brands || []).length
        const bb = (b.allowed_brands || []).includes('all') ? 999 : (b.allowed_brands || []).length
        return dir * (ba - bb)
      }
      if (sortCol === 'modules') {
        const ma = (a.allowed_pages || []).length
        const mb = (b.allowed_pages || []).length
        return dir * (ma - mb)
      }
      if (sortCol === 'status') {
        return dir * String(a.status || '').localeCompare(String(b.status || ''))
      }
      if (sortCol === 'last_login') {
        return dir * (new Date(a.last_login_at || 0).getTime() - new Date(b.last_login_at || 0).getTime())
      }
      return dir * (new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime())
    })

    return list
  }, [users, roleFilter, statusFilter, searchQuery, sortCol, sortDir])

  // Pagination calculations
  const effectivePerPage = rowsPerPage === 'all' ? Math.max(filteredUsers.length, 1) : Number(rowsPerPage)
  const totalPages = Math.max(1, Math.ceil(filteredUsers.length / effectivePerPage))
  const safePage = Math.min(currentPage, totalPages)
  const startIndex = (safePage - 1) * effectivePerPage
  const paginatedUsers = filteredUsers.slice(startIndex, startIndex + effectivePerPage)

  // Totals for tfoot (Page Totals + General Filtered Totals)
  const totals = useMemo(() => {
    const countCities = (u) => (u.allowed_cities || []).includes('all') ? availableCities.length : (u.allowed_cities || []).length
    const countBrands = (u) => (u.allowed_brands || []).includes('all') ? AUTHORITATIVE_BRANDS.length : (u.allowed_brands || []).length
    const countModules = (u) => (u.allowed_pages || []).includes('all') ? ALL_MODULES.length : (u.allowed_pages || []).length

    const pageCities = paginatedUsers.reduce((acc, u) => acc + countCities(u), 0)
    const genCities = filteredUsers.reduce((acc, u) => acc + countCities(u), 0)

    const pageBrands = paginatedUsers.reduce((acc, u) => acc + countBrands(u), 0)
    const genBrands = filteredUsers.reduce((acc, u) => acc + countBrands(u), 0)

    const pageModules = paginatedUsers.reduce((acc, u) => acc + countModules(u), 0)
    const genModules = filteredUsers.reduce((acc, u) => acc + countModules(u), 0)

    const pageActive = paginatedUsers.filter(u => u.status === 'active' && !u.must_change_password).length
    const genActive = filteredUsers.filter(u => u.status === 'active' && !u.must_change_password).length

    return {
      pageCities,
      genCities,
      pageBrands,
      genBrands,
      pageModules,
      genModules,
      pageActive,
      genActive
    }
  }, [paginatedUsers, filteredUsers, availableCities.length])

  const handleSort = (col) => {
    if (sortCol === col) {
      setSortDir(prev => (prev === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortCol(col)
      setSortDir('asc')
    }
  }

  const openInviteModal = () => {
    setEditingUser(null)
    setFormFirstName('')
    setFormLastName('')
    setFormEmail('')
    setFormPhone('')
    setFormRole('operational')
    setFormAvatarUrl('')
    setFormTempPassword(randomPassword())
    setFormMustChangePass(true)
    setFormSendBrevoEmail(true)
    setFormStatus('invited')
    setFormPages(ROLE_META.operational.defaultPages)
    setFormCities(['all'])
    setFormBrands(['all'])
    setFormRestaurants(['all'])
    setFormTelegramUsername('')
    setFormTelegramAlertsEnabled(false)
    setCopiedTgLink(false)
    setIsUserModalOpen(true)
  }

  const openEditModal = (u) => {
    setEditingUser(u)
    setFormFirstName(u.first_name || '')
    setFormLastName(u.last_name || '')
    setFormEmail(u.email || '')
    setFormPhone(u.phone || '')
    setFormRole(u.role || 'operational')
    setFormAvatarUrl(u.avatar_url || '')
    setFormTempPassword(u.temp_password_hint || '')
    setFormMustChangePass(Boolean(u.must_change_password))
    setFormSendBrevoEmail(false)
    setFormStatus(u.status || 'active')
    setFormPages(Array.isArray(u.allowed_pages) && u.allowed_pages.length > 0 ? u.allowed_pages : ROLE_META[u.role]?.defaultPages || ['dashboard'])
    setFormCities(Array.isArray(u.allowed_cities) && u.allowed_cities.length > 0 ? u.allowed_cities : ['all'])
    setFormBrands(Array.isArray(u.allowed_brands) && u.allowed_brands.length > 0 ? u.allowed_brands : ['all'])
    setFormRestaurants(Array.isArray(u.allowed_restaurants) && u.allowed_restaurants.length > 0 ? u.allowed_restaurants : ['all'])
    setFormTelegramUsername(u.telegram_username ? `@${String(u.telegram_username).replace(/^@+/, '')}` : '')
    setFormTelegramAlertsEnabled(Boolean(u.telegram_alerts_enabled))
    setCopiedTgLink(false)
    setIsUserModalOpen(true)
  }

  const handleRoleSelect = (roleKey) => {
    setFormRole(roleKey)
    const defPages = ROLE_META[roleKey]?.defaultPages || ['dashboard']
    setFormPages([...defPages])
  }

  const toggleItemInList = (list, setList, item) => {
    if (item === 'all') {
      setList(['all'])
      return
    }
    const withoutAll = list.filter(x => x !== 'all')
    if (withoutAll.includes(item)) {
      const next = withoutAll.filter(x => x !== item)
      setList(next.length === 0 ? ['all'] : next)
    } else {
      setList([...withoutAll, item])
    }
  }

  const toggleModulePage = (pageKey) => {
    if (formPages.includes('all')) {
      const expanded = ALL_MODULES.map(m => m.key).filter(k => k !== pageKey)
      setFormPages(expanded.length > 0 ? expanded : [pageKey])
      return
    }
    if (formPages.includes(pageKey)) {
      if (formPages.length <= 1) return
      setFormPages(formPages.filter(p => p !== pageKey))
    } else {
      setFormPages([...formPages, pageKey])
    }
  }

  const handleModalPhotoUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const dataUrl = await compressAvatarImage(file)
      setFormAvatarUrl(dataUrl)
    } catch (err) {
      showToast('error', err.message)
    }
  }

  const handleSaveUser = async (e) => {
    e.preventDefault()
    if (!formEmail.trim() || !formEmail.includes('@')) {
      showToast('error', tr('Introdu o adresă de email validă.', 'Please enter a valid email address.', 'Введите корректный email.'))
      return
    }
    if (!formFirstName.trim()) {
      showToast('error', tr('Introdu prenumele utilizatorului.', 'Please enter the user first name.', 'Введите имя пользователя.'))
      return
    }

    setSavingUser(true)
    try {
      if (editingUser) {
        const res = await fetch(getApiUrl(`/api/users/${encodeURIComponent(editingUser.id)}`), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            first_name: formFirstName.trim(),
            last_name: formLastName.trim(),
            email: formEmail.trim(),
            phone: formPhone.trim(),
            role: formRole,
            avatar_url: formAvatarUrl,
            status: formStatus,
            must_change_password: formMustChangePass,
            temp_password: formTempPassword.trim() || undefined,
            allowed_pages: formPages,
            allowed_cities: formCities,
            allowed_brands: formBrands,
            allowed_restaurants: formRestaurants,
            telegram_username: formTelegramUsername.trim(),
            telegram_alerts_enabled: formTelegramAlertsEnabled
          })
        })
        const data = await res.json()
        if (!res.ok || !data.success) throw new Error(data.error || tr('Eroare la actualizare.', 'Update error.', 'Ошибка обновления.'))
        showToast('success', tr('Utilizatorul și permisiunile au fost actualizate!', 'User and permissions updated successfully!', 'Пользователь успешно обновлен!'))
      } else {
        const res = await fetch(getApiUrl('/api/users/invite'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            first_name: formFirstName.trim(),
            last_name: formLastName.trim(),
            email: formEmail.trim(),
            phone: formPhone.trim(),
            role: formRole,
            avatar_url: formAvatarUrl,
            temp_password: formTempPassword.trim(),
            must_change_password: formMustChangePass,
            send_email: formSendBrevoEmail,
            allowed_pages: formPages,
            allowed_cities: formCities,
            allowed_brands: formBrands,
            allowed_restaurants: formRestaurants,
            telegram_username: formTelegramUsername.trim(),
            telegram_alerts_enabled: formTelegramAlertsEnabled,
            invited_by: currentUser?.full_name || 'Super Admin',
            app_url: `${window.location.origin}/login`
          })
        })
        const data = await res.json()
        if (!res.ok || !data.success) throw new Error(data.error || tr('Eroare la invitarea utilizatorului.', 'Error inviting user.', 'Ошибка приглашения пользователя.'))
        if (data.emailStatus?.sent) {
          showToast('success', tr(
            `Invitație trimisă pe email către ${data.user.email} (Parolă temp: ${data.tempPassword})`,
            `Invitation sent via email to ${data.user.email} (Temp pass: ${data.tempPassword})`,
            `Приглашение отправлено на ${data.user.email} (Пароль: ${data.tempPassword})`
          ))
        } else {
          showToast('info', tr(
            `Utilizator creat! Parolă temporară: ${data.tempPassword}`,
            `User created! Temporary password: ${data.tempPassword}`,
            `Пользователь создан! Временный пароль: ${data.tempPassword}`
          ))
        }
      }
      setIsUserModalOpen(false)
      fetchAll(true)
    } catch (err) {
      showToast('error', err.message)
    } finally {
      setSavingUser(false)
    }
  }

  const handleResendInvite = async (u) => {
    try {
      const res = await fetch(getApiUrl(`/api/users/${encodeURIComponent(u.id)}/resend-invite`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_url: `${window.location.origin}/login` })
      })
      const data = await res.json()
      if (!res.ok || !data.success) throw new Error(data.error || tr('Eroare la retrimiterea invitației.', 'Error resending invitation.', 'Ошибка повторной отправки приглашения.'))
      if (data.emailStatus?.sent) {
        showToast('success', tr(
          `Invitația a fost retrimisă pe email către ${u.email} (Parolă temp: ${data.tempPassword})`,
          `Invitation resent via email to ${u.email} (Temp pass: ${data.tempPassword})`,
          `Приглашение повторно отправлено на ${u.email} (Пароль: ${data.tempPassword})`
        ))
      } else {
        showToast('info', tr(
          `Parolă temporară regenerată: ${data.tempPassword}`,
          `Temporary password regenerated: ${data.tempPassword}`,
          `Временный пароль сгенерирован: ${data.tempPassword}`
        ))
      }
      fetchAll(true)
    } catch (err) {
      showToast('error', err.message)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTargetUser) return
    try {
      const res = await fetch(getApiUrl(`/api/users/${encodeURIComponent(deleteTargetUser.id)}`), {
        method: 'DELETE'
      })
      const data = await res.json()
      if (!res.ok || !data.success) throw new Error(data.error || tr('Eroare la ștergere.', 'Delete error.', 'Ошибка удаления.'))
      showToast('success', tr(
        `Contul ${deleteTargetUser.full_name} a fost șters.`,
        `Account ${deleteTargetUser.full_name} has been deleted.`,
        `Аккаунт ${deleteTargetUser.full_name} удален.`
      ))
      setDeleteTargetUser(null)
      fetchAll(true)
    } catch (err) {
      showToast('error', err.message)
    }
  }

  const handleSaveBrevoConfig = async (e) => {
    e.preventDefault()
    setSavingBrevo(true)
    try {
      const res = await fetch(getApiUrl('/api/users/brevo-config'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiKey: brevoApiKeyInput.trim() || undefined,
          senderEmail: brevoSenderEmailInput.trim(),
          senderName: brevoSenderNameInput.trim(),
          enabled: true
        })
      })
      const data = await res.json()
      if (!res.ok || !data.success) throw new Error(data.error || 'Error')
      setBrevoStatus(data.brevo)
      setBrevoApiKeyInput('')
      setIsBrevoModalOpen(false)
      showToast('success', tr('Configurația Brevo Email a fost salvată cu succes!', 'Brevo Email configuration saved successfully!', 'Настройки Brevo сохранены!'))
    } catch (err) {
      showToast('error', err.message)
    } finally {
      setSavingBrevo(false)
    }
  }

  const copyCredentials = (u) => {
    const pass = u.temp_password_hint || tr('(parolă personalizată de utilizator)', '(custom password set by user)', '(личный пароль пользователя)')
    const text = `Get App — Access Credentials:\nURL: ${window.location.origin}/login\nEmail: ${u.email}\nPassword: ${pass}`
    navigator.clipboard?.writeText(text)
    setCopiedId(u.id)
    showToast('success', tr(
      `Datele de logare pentru ${u.full_name} au fost copiate în clipboard!`,
      `Login credentials for ${u.full_name} copied to clipboard!`,
      `Данные для входа ${u.full_name} скопированы в буфер обмена!`
    ))
    setTimeout(() => setCopiedId(null), 2000)
  }

  const handleCopyTelegramLink = (userObj) => {
    const botHandle = telegramBot?.username || 'GetAppFoodAlertsBot'
    const link = userObj?.id
      ? `https://t.me/${botHandle}?start=${encodeURIComponent(userObj.id)}`
      : `https://t.me/${botHandle}`
    navigator.clipboard?.writeText(link)
    setCopiedTgLink(true)
    showToast('success', tr(
      `Linkul de activare Telegram (${link}) a fost copiat! Trimite-l utilizatorului să apese «Start».`,
      `Telegram activation link (${link}) copied! Send it to the user to press «Start».`,
      `Ссылка активации Telegram (${link}) скопирована! Отправьте пользователю, чтобы он нажал «Старт».`
    ))
    setTimeout(() => setCopiedTgLink(false), 2500)
  }

  const handleTestUserTelegram = async (userObj) => {
    if (!userObj?.id) return
    setTestingTelegramId(userObj.id)
    try {
      const res = await fetch(getApiUrl(`/api/users/${encodeURIComponent(userObj.id)}/telegram-test`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      })
      const data = await res.json()
      if (!res.ok || !data.success) throw new Error(data.error || tr('Eroare trimitere test Telegram.', 'Telegram test error.', 'Ошибка отправки теста в Telegram.'))
      showToast('success', tr(
        `Mesaj de test trimis în privat pe Telegram către ${userObj.full_name}!`,
        `Private Telegram test message sent to ${userObj.full_name}!`,
        `Тестовое сообщение отправлено в личку Telegram для ${userObj.full_name}!`
      ))
    } catch (err) {
      showToast('error', err.message)
    } finally {
      setTestingTelegramId(null)
    }
  }

  return (
    <div className="space-y-4">
      {/* Toast Notification */}
      {toast && (
        <div className={`fixed bottom-5 right-5 z-[9995] max-w-md px-4 py-3 rounded-2xl border shadow-xl text-xs font-bold flex items-center gap-2.5 transition-all ${
          toast.type === 'error'
            ? 'bg-rose-600 border-rose-500 text-white'
            : toast.type === 'info'
              ? 'bg-slate-900 border-slate-700 text-white'
              : 'bg-emerald-600 border-emerald-500 text-white'
        }`}>
          {toast.type === 'error' ? <AlertCircle size={16} className="shrink-0" /> : <CheckCircle2 size={16} className="shrink-0" />}
          <span className="leading-snug">{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} className="ml-auto opacity-80 hover:opacity-100 cursor-pointer">
            <X size={14} />
          </button>
        </div>
      )}

      {/* ─── 1. HEADER & ACȚIUNI PRINCIPALE ─── */}
      <div className={`px-5 py-4 rounded-2xl border flex flex-wrap items-center justify-between gap-3 ${
        isDark ? 'bg-slate-900/90 border-slate-800' : 'bg-white border-slate-200 shadow-xs'
      }`}>
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-500 flex items-center justify-center shrink-0">
            <ShieldCheck size={20} />
          </div>
          <div>
            <h1 className="text-base sm:text-lg font-extrabold tracking-tight leading-tight">
              {tr('Utilizatori, Roluri de Acces & Invitații', 'Users, Access Roles & Invitations', 'Пользователи, Роли и Приглашения')}
            </h1>
            <p className="text-xs text-slate-400">
              {tr(
                'Control granular pe orașe, branduri, puncte de lucru și invitații pe email',
                'Granular access control by city, brand, location and email invitations',
                'Управление правами доступа по городам, брендам, ресторанам и приглашения по email'
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={openInviteModal}
            className="apple-btn-primary !h-9 !px-4"
          >
            <UserPlus size={14} />
            <span>{tr('Invită Utilizator Nou', 'Invite New User', 'Пригласить пользователя')}</span>
          </button>
        </div>
      </div>

      {/* ─── 2. KPI CARDS ─── */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {[
          {
            label: tr('Total Utilizatori', 'Total Users', 'Всего аккаунтов'),
            value: kpis.total,
            sub: `${kpis.active} ${tr('activi', 'active', 'активных')}`,
            color: 'text-emerald-600 dark:text-emerald-400'
          },
          {
            label: tr('Invitați (1-a Logare)', 'Invited (1st Sign-In)', 'Ожидают 1-го входа'),
            value: kpis.invited,
            sub: tr('Schimbă parola la login', 'Changes password on login', 'Смена пароля при входе'),
            color: 'text-slate-900 dark:text-white'
          },
          {
            label: 'Admin & Supervisor',
            value: kpis.adminsAndSup,
            sub: tr('Control extins / regional', 'Full / Regional control', 'Полный / Региональный'),
            color: 'text-slate-900 dark:text-white'
          },
          {
            label: tr('Operațional & Marketing', 'Operations & Marketing', 'Операционный и Маркетинг'),
            value: kpis.opsAndMkt,
            sub: tr('Dispecerat Live & CRM', 'Live Dispatch & CRM', 'Диспетчерская и CRM'),
            color: 'text-slate-900 dark:text-white'
          },
          {
            label: tr('Manageri Restaurant', 'Restaurant Managers', 'Менеджеры точек'),
            value: kpis.managers,
            sub: tr('Acces per locație/oraș', 'Location / City access', 'Доступ по точкам'),
            color: 'text-slate-900 dark:text-white'
          }
        ].map((card, i) => (
          <div
            key={i}
            className={`px-4 py-3 rounded-2xl border ${
              isDark ? 'bg-slate-900/90 border-slate-800' : 'bg-white border-slate-200 shadow-2xs'
            }`}
          >
            <div className="text-[11px] font-bold text-slate-400 truncate">{card.label}</div>
            <div className={`text-xl font-extrabold mt-0.5 tabular-nums ${card.color}`}>{card.value}</div>
            <div className="text-[10px] text-slate-400 truncate mt-0.5">{card.sub}</div>
          </div>
        ))}
      </div>

      {/* ─── 3. FILTRE ROLURI (DROP LIST), STATUS & BARA DE CĂUTARE PE 1 SINGUR RÂND ─── */}
      <div className={`px-3.5 py-2.5 rounded-2xl border flex items-center justify-between gap-2 flex-nowrap overflow-x-auto ${
        isDark ? 'bg-slate-900/90 border-slate-800' : 'bg-white border-slate-200 shadow-2xs'
      }`}>
        <div className="flex items-center gap-2 flex-nowrap shrink-0">
          {/* Selector Rol în Drop List */}
          <div className="flex items-center gap-1.5 shrink-0">
            <ShieldCheck size={14} className="text-emerald-500 shrink-0" />
            <select
              value={roleFilter}
              onChange={(e) => {
                setRoleFilter(e.target.value)
                setCurrentPage(1)
              }}
              className={`h-8 px-3 rounded-full text-xs font-bold border outline-none cursor-pointer transition-colors ${
                isDark
                  ? 'bg-slate-800 border-slate-700 text-white hover:border-slate-600'
                  : 'bg-slate-50 border-slate-200 text-slate-800 hover:border-slate-300'
              }`}
            >
              <option value="all">{tr(`Toate Rolurile (${users.length})`, `All Roles (${users.length})`, `Все роли (${users.length})`)}</option>
              <option value="admin">Super Admin ({users.filter(u => u.role === 'admin').length})</option>
              <option value="supervisor">Supervisor ({users.filter(u => u.role === 'supervisor').length})</option>
              <option value="operational">{tr('Operațional', 'Operations', 'Операционный')} ({users.filter(u => u.role === 'operational').length})</option>
              <option value="marketing">Marketing & CRM ({users.filter(u => u.role === 'marketing').length})</option>
              <option value="restaurant_manager">{tr('Manager Restaurant', 'Restaurant Manager', 'Менеджер ресторана')} ({users.filter(u => u.role === 'restaurant_manager').length})</option>
            </select>
          </div>

          <div className="h-4 w-px bg-slate-200 dark:bg-slate-800 shrink-0" />

          {/* Filtre Status — Apple Segmented Control */}
          <div className="apple-segmented">
            {[
              { key: 'all', label: tr('Toți', 'All', 'Все статусы'), count: users.length },
              { key: 'active', label: tr('Activi', 'Active', 'Активные'), count: kpis.active },
              { key: 'invited', label: tr('Invitați', 'Invited', 'Приглашенные'), count: kpis.invited }
            ].map(tab => {
              const active = statusFilter === tab.key
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => {
                    setStatusFilter(tab.key)
                    setCurrentPage(1)
                  }}
                  className={`apple-segment !h-[26px] ${active ? 'apple-segment-active' : ''}`}
                >
                  <span>{tab.label}</span>
                  <span className="text-[10.5px] tabular-nums opacity-70">
                    {tab.count}
                  </span>
                </button>
              )
            })}
          </div>
        </div>

        {/* Search input with counter {filtered} / {total} and X button (h-8) */}
        <div className="relative w-64 shrink-0">
          <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value)
              setCurrentPage(1)
            }}
            placeholder={tr('Caută nume, email, oraș, brand...', 'Search name, email, city, brand...', 'Поиск имени, email, города...')}
            className={`h-8 w-full pl-8 pr-16 rounded-full text-xs font-medium border outline-none transition-colors ${
              isDark
                ? 'bg-slate-800 border-slate-700 text-white placeholder-slate-500 focus:border-emerald-500'
                : 'bg-slate-50 border-slate-200 text-slate-800 placeholder-slate-400 focus:border-emerald-500 focus:bg-white'
            }`}
          />
          <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
            <span className="text-[10px] tabular-nums font-bold text-slate-400">
              {filteredUsers.length}/{users.length}
            </span>
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ─── 4. TABEL STANDARD SMARTDEVIZE (CU NR, SORTARE, TRUNCATE, TFOOT Σ + GEN, PAGINARE) ─── */}
      <div className={`rounded-2xl border overflow-hidden ${
        isDark ? 'bg-slate-900/90 border-slate-800' : 'bg-white border-slate-200 shadow-xs'
      }`}>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className={`border-b text-[11px] font-extrabold uppercase tracking-wider select-none whitespace-nowrap ${
                isDark ? 'bg-slate-800/70 border-slate-800 text-slate-400' : 'bg-slate-50 border-slate-200 text-slate-500'
              }`}>
                <th className="py-2.5 px-2 w-8 text-center">#</th>
                <th
                  onClick={() => handleSort('name')}
                  className="py-2.5 px-2 cursor-pointer hover:text-emerald-500 transition-colors"
                >
                  <div className="flex items-center gap-1">
                    <span>{tr('Utilizator', 'User', 'Пользователь')}</span>
                    <span className="text-[10px]">{sortCol === 'name' ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}</span>
                  </div>
                </th>
                <th
                  onClick={() => handleSort('role')}
                  className="py-2.5 px-2 cursor-pointer hover:text-emerald-500 transition-colors"
                >
                  <div className="flex items-center gap-1">
                    <span>{tr('Rol', 'Role', 'Роль')}</span>
                    <span className="text-[10px]">{sortCol === 'role' ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}</span>
                  </div>
                </th>
                <th
                  onClick={() => handleSort('cities')}
                  className="py-2.5 px-2 cursor-pointer hover:text-emerald-500 transition-colors"
                >
                  <div className="flex items-center gap-1">
                    <span>{tr('Orașe', 'Cities', 'Города')}</span>
                    <span className="text-[10px]">{sortCol === 'cities' ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}</span>
                  </div>
                </th>
                <th
                  onClick={() => handleSort('brands')}
                  className="py-2.5 px-2 cursor-pointer hover:text-emerald-500 transition-colors"
                >
                  <div className="flex items-center gap-1">
                    <span>{tr('Branduri', 'Brands', 'Бренды')}</span>
                    <span className="text-[10px]">{sortCol === 'brands' ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}</span>
                  </div>
                </th>
                <th
                  onClick={() => handleSort('modules')}
                  className="py-2.5 px-2 text-center cursor-pointer hover:text-emerald-500 transition-colors"
                >
                  <div className="flex items-center justify-center gap-1">
                    <span>{tr('Module', 'Modules', 'Модули')}</span>
                    <span className="text-[10px]">{sortCol === 'modules' ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}</span>
                  </div>
                </th>
                <th
                  onClick={() => handleSort('status')}
                  className="py-2.5 px-2 cursor-pointer hover:text-emerald-500 transition-colors"
                >
                  <div className="flex items-center gap-1">
                    <span>{tr('Status', 'Status', 'Статус')}</span>
                    <span className="text-[10px]">{sortCol === 'status' ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}</span>
                  </div>
                </th>
                <th
                  onClick={() => handleSort('last_login')}
                  className="py-2.5 px-2 cursor-pointer hover:text-emerald-500 transition-colors"
                >
                  <div className="flex items-center gap-1">
                    <span>{tr('Email & Cont Deschis', 'Email & Account Opened', 'Email и Вход')}</span>
                    <span className="text-[10px]">{sortCol === 'last_login' ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}</span>
                  </div>
                </th>
                <th className="py-2.5 px-2 text-right">
                  {tr('Acțiuni', 'Actions', 'Действия')}
                </th>
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {paginatedUsers.map((u, idx) => {
                const roleMeta = ROLE_META[u.role] || ROLE_META.operational
                const roleLabel = language === 'ru' ? roleMeta.labelRu : language === 'en' ? roleMeta.labelEn : roleMeta.labelRo
                const allCities = (u.allowed_cities || []).includes('all')
                const allBrands = (u.allowed_brands || []).includes('all')
                const userBrandsList = allBrands ? AUTHORITATIVE_BRANDS : (u.allowed_brands || []).filter(Boolean)
                const modCount = (u.allowed_pages || []).includes('all') ? ALL_MODULES.length : (u.allowed_pages || []).length
                const isCurrent = currentUser?.id === u.id

                return (
                  <tr
                    key={u.id}
                    onClick={() => openEditModal(u)}
                    className={`transition-colors cursor-pointer ${
                      isDark ? 'hover:bg-slate-800/50' : 'hover:bg-slate-50/90'
                    }`}
                  >
                    {/* Col 1: Nr (#) */}
                    <td className="py-2 px-2 w-8 text-center tabular-nums text-[11px] text-slate-400">
                      {startIndex + idx + 1}
                    </td>

                    {/* Col 2: Utilizator (Single-line compact) */}
                    <td className="py-2 !px-2 max-w-[165px]">
                      <div className="flex items-center gap-2 min-w-0">
                        <UserAvatar user={u} size={28} showOnlineDot={u.status === 'active' && !u.must_change_password} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1 truncate">
                            <span className="font-extrabold text-slate-900 dark:text-white truncate">
                              {u.full_name}
                            </span>
                            {isCurrent && (
                              <span className="px-1.5 py-0.2 rounded-full text-[9px] font-extrabold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 shrink-0">
                                {tr('TU', 'YOU', 'ВЫ')}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 truncate">{u.email}</div>
                        </div>
                      </div>
                    </td>

                    {/* Col 3: Rol */}
                    <td className="py-2 !px-2 whitespace-nowrap">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border whitespace-nowrap shrink-0 ${roleMeta.badgeClass}`}>
                        <ShieldCheck size={11} />
                        <span>{roleLabel}</span>
                      </span>
                    </td>

                    {/* Col 4: Orașe Permise (Single-line truncate) */}
                    <td className="py-2 !px-2 max-w-[115px]">
                      {allCities ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 whitespace-nowrap">
                          <MapPin size={10} className="text-emerald-600" />
                          <span>{tr(`Toate (${availableCities.length})`, `All (${availableCities.length})`, `Все (${availableCities.length})`)}</span>
                        </span>
                      ) : (
                        <div className="truncate font-semibold text-slate-700 dark:text-slate-300 text-[11px]" title={(u.allowed_cities || []).join(', ')}>
                          <span className="tabular-nums text-slate-500 font-bold mr-1">
                            {(u.allowed_cities || []).length}:
                          </span>
                          {(u.allowed_cities || []).join(', ')}
                        </div>
                      )}
                    </td>

                    {/* Col 5: Branduri Permise — AVATARE LOGO BRAND ÎN LOC DE TEXT */}
                    <td className="py-2 !px-1.5 whitespace-nowrap">
                      <div
                        className="inline-flex items-center gap-1"
                        title={allBrands ? tr('Toate brandurile (5)', 'All brands (5)', 'Все бренды (5)') : userBrandsList.join(', ')}
                      >
                        <div className="flex items-center -space-x-1">
                          {userBrandsList.map(brandName => (
                            <div
                              key={brandName}
                              title={brandName}
                              className="rounded-full ring-2 ring-white dark:ring-slate-900 shrink-0"
                            >
                              <BrandAvatar brand={brandName} size={22} className="rounded-full" />
                            </div>
                          ))}
                        </div>
                        {allBrands && (
                          <span className="text-[10px] tabular-nums font-bold text-slate-400 ml-1">
                            ({AUTHORITATIVE_BRANDS.length})
                          </span>
                        )}
                      </div>
                    </td>

                    {/* Col 6: Module */}
                    <td className="py-2 px-2 text-center whitespace-nowrap">
                      <span className="px-2 py-0.5 rounded-full text-[11px] tabular-nums font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                        {modCount}/{ALL_MODULES.length}
                      </span>
                    </td>

                    {/* Col 7: Status & Parolă (Compact, fără text lung) */}
                    <td className="py-2 px-2 whitespace-nowrap">
                      <div className="flex flex-col items-start gap-1">
                        {u.status === 'blocked' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800 whitespace-nowrap">
                            <Lock size={10} />
                            <span>{tr('Blocat', 'Blocked', 'Блок.')}</span>
                          </span>
                        ) : u.must_change_password ? (
                          <span
                            title={tr('Invitație trimisă — schimbă parola la prima logare', 'Invitation sent — changes password on first sign-in', 'Приглашен — смена пароля при 1-м входе')}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700 whitespace-nowrap"
                          >
                            <KeyRound size={10} className="text-amber-600" />
                            <span>{tr('Invitat', 'Invited', 'Приглашен')}</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800 whitespace-nowrap">
                            <CheckCircle2 size={10} />
                            <span>{tr('Activ', 'Active', 'Активен')}</span>
                          </span>
                        )}
                        {u.telegram_alerts_enabled && (
                          u.telegram_chat_id ? (
                            <span
                              title={tr(
                                `Alerte STOP active în privat pe Telegram${u.telegram_username ? ` (@${u.telegram_username})` : ''}`,
                                `Private Telegram STOP alerts active${u.telegram_username ? ` (@${u.telegram_username})` : ''}`,
                                `Личные Telegram-алерты СТОП активны${u.telegram_username ? ` (@${u.telegram_username})` : ''}`
                              )}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 whitespace-nowrap"
                            >
                              <Send size={9} />
                              <span>TG{u.telegram_username ? ` @${u.telegram_username}` : ''}</span>
                            </span>
                          ) : (
                            <span
                              title={tr(
                                `Așteaptă /start pe @${telegramBot.username}`,
                                `Waiting for /start on @${telegramBot.username}`,
                                `Ожидает /start в @${telegramBot.username}`
                              )}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/25 whitespace-nowrap"
                            >
                              <Clock size={9} />
                              <span>{tr('TG · Așteaptă Start', 'TG · Pending Start', 'TG · Ждёт Старт')}</span>
                            </span>
                          )
                        )}
                      </div>
                    </td>

                    {/* Col 8: Status Email Live (Brevo) & Deschidere Cont */}
                    <td className="py-2 px-2 whitespace-nowrap text-[11px]">
                      {(() => {
                        const et = u.email_tracking || {}
                        const fmtShort = (iso) => {
                          if (!iso) return ''
                          const d = new Date(iso)
                          if (isNaN(d.getTime())) return ''
                          return d.toLocaleString('ro-RO', {
                            day: '2-digit',
                            month: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit'
                          })
                        }
                        const emailBadge = et.stage === 'clicked' ? (
                          <span
                            title={tr(
                              `A deschis emailul și a apăsat pe link la ${fmtShort(et.clicked_at)} (Trimis: ${fmtShort(et.sent_at)}, Livrat: ${fmtShort(et.delivered_at)})`,
                              `Opened email and clicked link at ${fmtShort(et.clicked_at)}`,
                              `Открыл письмо и перешел по ссылке в ${fmtShort(et.clicked_at)}`
                            )}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800"
                          >
                            <CheckCircle2 size={10} />
                            <span>{tr('Click în Email', 'Email Clicked', 'Перешел из письма')} · {fmtShort(et.clicked_at)}</span>
                          </span>
                        ) : et.stage === 'opened' ? (
                          <span
                            title={tr(
                              `Email deschis de destinatar la ${fmtShort(et.opened_at)} (Livrat în inbox: ${fmtShort(et.delivered_at)})`,
                              `Email opened at ${fmtShort(et.opened_at)}`,
                              `Письмо открыто в ${fmtShort(et.opened_at)}`
                            )}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-50 text-sky-700 border border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800"
                          >
                            <Eye size={10} />
                            <span>{tr('Email Deschis', 'Email Opened', 'Письмо открыто')} · {fmtShort(et.opened_at)}</span>
                          </span>
                        ) : et.stage === 'delivered' ? (
                          <span
                            title={tr(
                              `Email primit în Inbox la ${fmtShort(et.delivered_at)} (Trimis la ${fmtShort(et.sent_at)}). Încă nu a fost deschis.`,
                              `Email delivered to Inbox at ${fmtShort(et.delivered_at)}. Not opened yet.`,
                              `Доставлено во Входящие в ${fmtShort(et.delivered_at)}. Пока не открыто.`
                            )}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800"
                          >
                            <Mail size={10} />
                            <span>{tr('Primit în Inbox', 'Delivered to Inbox', 'Доставлено на почту')} · {fmtShort(et.delivered_at)}</span>
                          </span>
                        ) : et.stage === 'bounced' ? (
                          <span
                            title={et.bounce_reason || 'Bounce'}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800"
                          >
                            <AlertCircle size={10} />
                            <span>{tr('Email Respins', 'Email Bounced', 'Ошибка почты')}</span>
                          </span>
                        ) : et.sent_at ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800">
                            <Send size={10} />
                            <span>{tr('Email Trimis', 'Email Sent', 'Отправлено')} · {fmtShort(et.sent_at)}</span>
                          </span>
                        ) : null

                        return (
                          <div className="flex flex-col items-start gap-0.5">
                            {emailBadge}
                            {u.last_login_at ? (() => {
                              const isOnlineNow = (Date.now() - new Date(u.last_login_at).getTime()) < 10 * 60 * 1000
                              return isOnlineNow ? (
                                <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold text-emerald-600 dark:text-emerald-400">
                                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0"></span>
                                  <span>{tr('Activ acum ·', 'Online now ·', 'Онлайн сейчас ·')} {fmtShort(u.last_login_at)}</span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[10.5px] font-bold text-emerald-600 dark:text-emerald-400">
                                  <CheckCircle2 size={10} />
                                  <span>{tr('Ultimul acces:', 'Last active:', 'Был в сети:')} {fmtShort(u.last_login_at)}</span>
                                </span>
                              )
                            })() : (
                              <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-400">
                                <Clock size={10} />
                                <span>{tr('Nu a deschis încă contul', 'Account not opened yet', 'Еще не входил в аккаунт')}</span>
                              </span>
                            )}
                          </div>
                        )
                      })()}
                    </td>

                    {/* Col 9: Acțiuni */}
                    <td className="py-2 !px-2 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => switchUserDirect(u)}
                          title={tr('Testează aplicația cu acest cont/rol', 'Test platform as this user/role', 'Протестировать вход под этой ролью')}
                          className="px-2 py-1 rounded-full text-[10px] font-bold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer flex items-center gap-1 whitespace-nowrap shrink-0"
                        >
                          <UserCheck size={11} />
                          <span>Test</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => copyCredentials(u)}
                          title={tr('Copiază datele de logare', 'Copy login credentials', 'Скопировать доступы')}
                          className={`p-1 rounded-full border transition-colors cursor-pointer ${
                            isDark ? 'border-slate-700 hover:bg-slate-800 text-slate-300' : 'border-slate-200 hover:bg-slate-100 text-slate-600'
                          }`}
                        >
                          {copiedId === u.id ? <Check size={12} className="text-emerald-600" /> : <Copy size={12} />}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleResendInvite(u)}
                          title={tr('Retrimite invitația pe email', 'Resend invitation email', 'Отправить приглашение на email повторно')}
                          className={`p-1 rounded-full border transition-colors cursor-pointer ${
                            isDark ? 'border-slate-700 hover:bg-slate-800 text-slate-300' : 'border-slate-200 hover:bg-slate-100 text-slate-600'
                          }`}
                        >
                          <Send size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(u)}
                          title={tr('Editează rol și limite de acces', 'Edit role & access scope', 'Редактировать права')}
                          className={`p-1 rounded-full border transition-colors cursor-pointer ${
                            isDark ? 'border-slate-700 hover:bg-slate-800 text-slate-300' : 'border-slate-200 hover:bg-slate-100 text-slate-600'
                          }`}
                        >
                          <Edit2 size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTargetUser(u)}
                          title={tr('Șterge utilizator', 'Delete user', 'Удалить аккаунт')}
                          className={`p-1 rounded-full border transition-colors cursor-pointer ${
                            isDark ? 'border-slate-700 hover:bg-rose-950/50 text-slate-400 hover:text-rose-400' : 'border-slate-200 hover:bg-rose-50 text-slate-500 hover:text-rose-600'
                          }`}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}

              {paginatedUsers.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-400 font-medium">
                    {tr('Niciun utilizator găsit pentru filtrele selectate.', 'No users found for the selected filters.', 'Пользователи по выбранным фильтрам не найдены.')}
                  </td>
                </tr>
              )}
            </tbody>

            {/* ─── 5. RÂND DE TOTALURI TFOOT (Σ Total Pagină + Gen: Total General) ─── */}
            <tfoot>
              <tr className={`border-t font-extrabold text-[11px] ${
                isDark ? 'bg-slate-800/80 border-slate-700 text-slate-200' : 'bg-slate-50 border-slate-200 text-slate-800'
              }`}>
                <td className="py-2.5 px-2 text-center tabular-nums text-emerald-600 dark:text-emerald-400">Σ</td>
                <td className="py-2.5 px-3" colSpan={2}>
                  <div>
                    {tr('Total Pagină:', 'Page Total:', 'Итого на странице:')}{' '}
                    <span className="text-emerald-600 dark:text-emerald-400">{paginatedUsers.length}</span>{' '}
                    <span className="text-slate-400 font-normal">
                      ({tr(`din ${filteredUsers.length} total`, `of ${filteredUsers.length} total`, `из ${filteredUsers.length} всего`)})
                    </span>
                  </div>
                </td>
                <td className="py-2.5 px-3">
                  <div>{totals.pageCities} {tr('orașe', 'cities', 'гор.')}</div>
                  <div className="text-[10px] text-slate-400 font-semibold">{tr('Gen:', 'All:', 'Всего:')} {totals.genCities} {tr('orașe', 'cities', 'гор.')}</div>
                </td>
                <td className="py-2.5 px-3">
                  <div>{totals.pageBrands} {tr('branduri', 'brands', 'бренд.')}</div>
                  <div className="text-[10px] text-slate-400 font-semibold">{tr('Gen:', 'All:', 'Всего:')} {totals.genBrands} {tr('branduri', 'brands', 'бренд.')}</div>
                </td>
                <td className="py-2.5 px-3 text-center">
                  <div>{totals.pageModules} {tr('mod.', 'mod.', 'мод.')}</div>
                  <div className="text-[10px] text-slate-400 font-semibold">{tr('Gen:', 'All:', 'Всего:')} {totals.genModules} {tr('mod.', 'mod.', 'мод.')}</div>
                </td>
                <td className="py-2.5 px-3" colSpan={3}>
                  <div>{totals.pageActive} {tr('activi pe pagină', 'active on page', 'активных на стр.')}</div>
                  <div className="text-[10px] text-slate-400 font-semibold">{tr('Gen:', 'All:', 'Всего:')} {totals.genActive} {tr('activi în total', 'active total', 'активных всего')}</div>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>

        {/* ─── 6. FOOTER STANDARD DE PAGINARE & SELECTOR RÂNDURI ─── */}
        <div className={`px-4 py-2.5 border-t flex flex-wrap items-center justify-between gap-3 text-xs ${
          isDark ? 'bg-slate-900 border-slate-800 text-slate-300' : 'bg-white border-slate-200 text-slate-600'
        }`}>
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-bold text-slate-400">
              {tr('Rânduri:', 'Rows:', 'Строк:')}
            </span>
            <select
              value={rowsPerPage}
              onChange={(e) => {
                const v = e.target.value === 'all' ? 'all' : Number(e.target.value)
                setRowsPerPage(v)
                setCurrentPage(1)
              }}
              className={`px-2.5 py-1 rounded-full text-xs font-bold border outline-none cursor-pointer ${
                isDark ? 'bg-slate-800 border-slate-700 text-white' : 'bg-slate-50 border-slate-200 text-slate-800'
              }`}
            >
              {[10, 15, 25, 50, 100].map(n => (
                <option key={n} value={n}>{n}</option>
              ))}
              <option value="all">{tr('Toți', 'All', 'Все')}</option>
            </select>
          </div>

          <div className="text-[11px] font-bold">
            {tr('Total:', 'Total:', 'Всего:')} <span className="font-extrabold text-emerald-600 dark:text-emerald-400">{filteredUsers.length}</span>{' '}
            {tr('înregistrări', 'records', 'записей')} ({kpis.active} {tr('activi', 'active', 'активных')})
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[11px] font-semibold text-slate-400">
              {tr(`Pagina ${safePage} din ${totalPages}`, `Page ${safePage} of ${totalPages}`, `Страница ${safePage} из ${totalPages}`)}
            </span>
            <button
              type="button"
              aria-label="Pagina anterioară"
              disabled={safePage <= 1}
              onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
              className={`w-7 h-7 rounded-full border flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 ${
                isDark ? 'border-slate-700 hover:bg-slate-800 text-white' : 'border-slate-200 hover:bg-slate-100 text-slate-700'
              }`}
            >
              <ChevronLeft size={14} />
            </button>
            <button
              type="button"
              aria-label="Pagina următoare"
              disabled={safePage >= totalPages}
              onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
              className={`w-7 h-7 rounded-full border flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 ${
                isDark ? 'border-slate-700 hover:bg-slate-800 text-white' : 'border-slate-200 hover:bg-slate-100 text-slate-700'
              }`}
            >
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
      </div>

      {/* ─── MODAL 1: INVITĂ / EDITEAZĂ UTILIZATOR & LIMITE DE ACCES ─── */}
      {isUserModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[9990] apple-sheet-backdrop flex items-center justify-center p-4 animate-in fade-in duration-150"
          onClick={() => setIsUserModalOpen(false)}
        >
          <div
            className="apple-sheet w-full max-w-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Liquid Glass Header */}
            <div className="apple-sheet-header px-5 py-3.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <UserAvatar
                  user={{
                    first_name: formFirstName || 'U',
                    last_name: formLastName || 'N',
                    email: formEmail,
                    role: formRole,
                    avatar_url: formAvatarUrl
                  }}
                  size={38}
                />
                <div className="min-w-0">
                  <h3 className="text-[15px] font-semibold tracking-tight leading-tight text-slate-900 dark:text-white truncate">
                    {editingUser
                      ? tr(`Editare Rol & Acces: ${editingUser.full_name}`, `Edit Role & Access: ${editingUser.full_name}`, `Редактировать доступ: ${editingUser.full_name}`)
                      : tr('Invită Utilizator Nou', 'Invite New User', 'Пригласить нового пользователя')}
                  </h3>
                  <p className="text-[12px] text-slate-500 dark:text-slate-400 truncate">
                    {tr(
                      'Setează rolul, orașele permise, brandurile, locațiile și parola de acces',
                      'Configure role, allowed cities, brands, modules and access password',
                      'Настройте роль, разрешенные города, бренды и модули'
                    )}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleModalPhotoUpload}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="apple-btn-secondary !h-8 !px-3"
                >
                  <Upload size={12} />
                  <span>{tr('Poză', 'Photo', 'Фото')}</span>
                </button>
                {formAvatarUrl && (
                  <button
                    type="button"
                    onClick={() => setFormAvatarUrl('')}
                    className="apple-btn-secondary !h-8 !px-2.5 !text-rose-600 dark:!text-rose-400"
                  >
                    {tr('Șterge', 'Remove', 'Удалить')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setIsUserModalOpen(false)}
                  aria-label="Close"
                  className="apple-sheet-close"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            <form onSubmit={handleSaveUser} className="p-6 space-y-4 max-h-[82vh] overflow-y-auto custom-scrollbar">
              {/* ─── TRASEU LIVE INVITAȚIE EMAIL & DESCHIDERE CONT (DOAR LA EDITARE / VERIFICARE USER EXISTENT) ─── */}
              {editingUser && (() => {
                const et = editingUser.email_tracking || {}
                const fmtFull = (iso) => {
                  if (!iso) return null
                  const d = new Date(iso)
                  if (isNaN(d.getTime())) return null
                  return d.toLocaleString('ro-RO', {
                    day: '2-digit',
                    month: '2-digit',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit'
                  })
                }
                const steps = [
                  {
                    title: tr('1. Email Trimis', '1. Email Sent', '1. Письмо отправлено'),
                    done: Boolean(et.sent_at || et.delivered_at),
                    time: fmtFull(et.sent_at || editingUser.created_at),
                    waitLabel: tr('Netrimis', 'Not sent', 'Не отправлено')
                  },
                  {
                    title: tr('2. Primit în Inbox', '2. Delivered to Inbox', '2. Доставлено на почту'),
                    done: Boolean(et.delivered_at || et.opened_at || et.clicked_at),
                    time: fmtFull(et.delivered_at),
                    waitLabel: et.stage === 'bounced' ? tr('Respins de server', 'Bounced', 'Ошибка доставки') : tr('În curs de livrare...', 'Delivering...', 'Доставляется...')
                  },
                  {
                    title: tr('3. Email Deschis / Click', '3. Email Opened / Clicked', '3. Письмо открыто / Клик'),
                    done: Boolean(et.opened_at || et.clicked_at),
                    time: fmtFull(et.clicked_at || et.opened_at),
                    waitLabel: tr('Nu a deschis încă emailul', 'Email not opened yet', 'Еще не открыл письмо')
                  },
                  {
                    title: tr('4. Cont Deschis (Logat)', '4. Account Opened (Signed In)', '4. Вход в аккаунт'),
                    done: Boolean(editingUser.last_login_at),
                    time: fmtFull(editingUser.last_login_at),
                    waitLabel: tr('Nu s-a logat încă în cont', 'Has not signed in yet', 'Еще не вошел в аккаунт')
                  }
                ]
                return (
                  <div className={`p-3.5 rounded-2xl border ${
                    isDark ? 'bg-slate-800/60 border-slate-700/80' : 'bg-emerald-50/50 border-emerald-200/80'
                  }`}>
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                        {tr('Status Live Invitație Email & Activare Cont (Brevo)', 'Live Email Invite & Account Activation Status', 'Статус приглашения по Email и входа в аккаунт')}
                      </span>
                      {editingUser.temp_password_hint && editingUser.must_change_password && (
                        <span className="text-[11px] font-bold text-slate-500 dark:text-slate-300">
                          {tr('Parolă temporară:', 'Temp password:', 'Временный пароль:')}{' '}
                          <code className="px-1.5 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-extrabold text-emerald-600 dark:text-emerald-400">
                            {editingUser.temp_password_hint}
                          </code>
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                      {steps.map((st, sIdx) => (
                        <div
                          key={sIdx}
                          className={`p-2 rounded-xl border ${
                            st.done
                              ? isDark ? 'bg-emerald-950/30 border-emerald-800/70' : 'bg-white border-emerald-200'
                              : isDark ? 'bg-slate-900/60 border-slate-800' : 'bg-white/70 border-slate-200'
                          }`}
                        >
                          <div className="flex items-center gap-1 text-[10px] font-bold text-slate-400">
                            {st.done ? (
                              <CheckCircle2 size={11} className="text-emerald-500 shrink-0" />
                            ) : (
                              <Clock size={11} className="text-amber-500 shrink-0" />
                            )}
                            <span className="truncate">{st.title}</span>
                          </div>
                          <div className={`mt-1 text-[11px] font-extrabold tabular-nums ${
                            st.done ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400 font-semibold'
                          }`}>
                            {st.done ? st.time : st.waitLabel}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )
              })()}

              {/* Grid Simetric 2 Coloane (Toate câmpurile h-9 identice) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    {tr('PRENUME *', 'FIRST NAME *', 'ИМЯ (PRENUME) *')}
                  </label>
                  <input
                    type="text"
                    value={formFirstName}
                    onChange={(e) => setFormFirstName(e.target.value)}
                    placeholder={tr('Ex: Alexandru', 'E.g. Alexander', 'Напр: Александр')}
                    className={`h-9 w-full px-3 rounded-xl border text-xs font-semibold outline-none transition-colors ${
                      isDark ? 'bg-slate-800 border-slate-700 text-white focus:border-emerald-500' : 'bg-slate-50 border-slate-200 text-slate-900 focus:border-emerald-500 focus:bg-white'
                    }`}
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    {tr('NUME DE FAMILIE', 'LAST NAME', 'ФАМИЛИЯ (NUME)')}
                  </label>
                  <input
                    type="text"
                    value={formLastName}
                    onChange={(e) => setFormLastName(e.target.value)}
                    placeholder={tr('Ex: Moraru', 'E.g. Moraru', 'Напр: Морару')}
                    className={`h-9 w-full px-3 rounded-xl border text-xs font-semibold outline-none transition-colors ${
                      isDark ? 'bg-slate-800 border-slate-700 text-white focus:border-emerald-500' : 'bg-slate-50 border-slate-200 text-slate-900 focus:border-emerald-500 focus:bg-white'
                    }`}
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    {tr('EMAIL (PENTRU LOGARE & INVITAȚIE) *', 'EMAIL (FOR SIGN-IN & INVITE) *', 'EMAIL (ДЛЯ ВХОДА И ПРИГЛАШЕНИЯ) *')}
                  </label>
                  <input
                    type="email"
                    value={formEmail}
                    onChange={(e) => setFormEmail(e.target.value)}
                    placeholder="user@getapp.ro"
                    className={`h-9 w-full px-3 rounded-xl border text-xs font-semibold outline-none transition-colors ${
                      isDark ? 'bg-slate-800 border-slate-700 text-white focus:border-emerald-500' : 'bg-slate-50 border-slate-200 text-slate-900 focus:border-emerald-500 focus:bg-white'
                    }`}
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    {tr('TELEFON', 'PHONE NUMBER', 'ТЕЛЕФОН')}
                  </label>
                  <input
                    type="text"
                    value={formPhone}
                    onChange={(e) => setFormPhone(e.target.value)}
                    placeholder="+407..."
                    className={`h-9 w-full px-3 rounded-xl border text-xs font-semibold outline-none transition-colors ${
                      isDark ? 'bg-slate-800 border-slate-700 text-white focus:border-emerald-500' : 'bg-slate-50 border-slate-200 text-slate-900 focus:border-emerald-500 focus:bg-white'
                    }`}
                  />
                </div>

                {/* Rol de Acces în Drop List (h-9) */}
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    {tr('ROL DE ACCES (DROP LIST) *', 'ACCESS ROLE (DROPDOWN) *', 'РОЛЬ ДОСТУПА (ВЫПАДАЮЩИЙ СПИСОК) *')}
                  </label>
                  <select
                    value={formRole}
                    onChange={(e) => handleRoleSelect(e.target.value)}
                    className={`h-9 w-full px-3 rounded-xl border text-xs font-bold outline-none cursor-pointer transition-colors ${
                      isDark ? 'bg-slate-800 border-slate-700 text-white focus:border-emerald-500' : 'bg-slate-50 border-slate-200 text-slate-900 focus:border-emerald-500 focus:bg-white'
                    }`}
                  >
                    {Object.values(ROLE_META).map(r => (
                      <option key={r.key} value={r.key}>
                        {language === 'ru' ? r.labelRu : language === 'en' ? r.labelEn : r.labelRo}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Parolă Temporară de Invitație cu buton Generează integrat (h-9) */}
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    {editingUser
                      ? tr('PAROLĂ TEMPORARĂ (RESETARE)', 'TEMPORARY PASSWORD (RESET)', 'ВРЕМЕННЫЙ ПАРОЛЬ (СБРОС)')
                      : tr('PAROLĂ TEMPORARĂ DE INVITAȚIE *', 'INVITATION TEMPORARY PASSWORD *', 'ВРЕМЕННЫЙ ПАРОЛЬ ПРИГЛАШЕНИЯ *')}
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      value={formTempPassword}
                      onChange={(e) => setFormTempPassword(e.target.value)}
                      placeholder="Ex: GetApp26!"
                      className={`h-9 w-full pl-3 pr-24 rounded-xl border tabular-nums text-xs font-bold outline-none transition-colors ${
                        isDark ? 'bg-slate-800 border-slate-700 text-emerald-400 focus:border-emerald-500' : 'bg-slate-50 border-slate-200 text-emerald-700 focus:border-emerald-500 focus:bg-white'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setFormTempPassword(randomPassword())}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 h-6 px-2 rounded-lg text-[10px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/25 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw size={10} />
                      <span>{tr('Generează', 'Generate', 'Сгенер.')}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Row 3: Allowed Modules / Pages (Toate butoanele h-7 uniforme) */}
              <div className={`p-3.5 rounded-2xl border ${
                isDark ? 'bg-slate-800/40 border-slate-800' : 'bg-slate-50/80 border-slate-200/80'
              }`}>
                <div className="flex items-center justify-between mb-2.5">
                  <span className="text-xs font-extrabold flex items-center gap-1.5">
                    <LayoutGrid size={13} className="text-emerald-500" />
                    <span>
                      {tr(
                        `Pagini & Module Permise în Meniu (${formPages.length}/${ALL_MODULES.length})`,
                        `Allowed Menu Pages & Modules (${formPages.length}/${ALL_MODULES.length})`,
                        `Разрешенные разделы меню (${formPages.length}/${ALL_MODULES.length})`
                      )}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setFormPages(ALL_MODULES.map(m => m.key))}
                    className={`h-7 px-3 rounded-full text-[11px] font-bold border inline-flex items-center justify-center cursor-pointer transition-all ${
                      formPages.length === ALL_MODULES.length
                        ? 'bg-emerald-600 border-emerald-600 text-white'
                        : isDark ? 'bg-slate-900 border-slate-700 text-slate-300' : 'bg-white border-slate-200 text-slate-700'
                    }`}
                  >
                    {tr('Toate Modulele', 'All Modules', 'Все модули')}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {ALL_MODULES.map(mod => {
                    const checked = formPages.includes(mod.key) || formPages.includes('all')
                    return (
                      <button
                        key={mod.key}
                        type="button"
                        onClick={() => toggleModulePage(mod.key)}
                        className={`h-7 px-3 rounded-full text-[11px] font-bold border inline-flex items-center justify-center whitespace-nowrap transition-all cursor-pointer ${
                          checked
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : isDark
                              ? 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                              : 'bg-white border-slate-200 text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {language === 'ru' ? mod.labelRu : language === 'en' ? mod.labelEn : mod.labelRo}
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Row 4: Allowed Cities (Toate butoanele h-7 uniforme) */}
              <div className={`p-3.5 rounded-2xl border ${
                isDark ? 'bg-slate-800/40 border-slate-800' : 'bg-slate-50/80 border-slate-200/80'
              }`}>
                <div className="flex items-center justify-between mb-2.5">
                  <span className="text-xs font-extrabold flex items-center gap-1.5">
                    <MapPin size={13} className="text-emerald-500" />
                    <span>{tr('Limita de Acces pe Orașe', 'City Access Scope', 'Ограничение доступа по городам')}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setFormCities(['all'])}
                    className={`h-7 px-3 rounded-full text-[11px] font-bold border inline-flex items-center justify-center cursor-pointer transition-all ${
                      formCities.includes('all')
                        ? 'bg-emerald-600 border-emerald-600 text-white'
                        : isDark ? 'bg-slate-900 border-slate-700 text-slate-300' : 'bg-white border-slate-200 text-slate-700'
                    }`}
                  >
                    {tr('Toate Orașele', 'All Cities', 'Все города')}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto custom-scrollbar">
                  {availableCities.map(city => {
                    const active = !formCities.includes('all') && formCities.includes(city)
                    return (
                      <button
                        key={city}
                        type="button"
                        onClick={() => toggleItemInList(formCities, setFormCities, city)}
                        className={`h-7 px-3 rounded-full text-[11px] font-bold border inline-flex items-center justify-center whitespace-nowrap transition-all cursor-pointer ${
                          active
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : isDark
                              ? 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                              : 'bg-white border-slate-200 text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {city}
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Row 5: Allowed Brands (Toate butoanele h-7 uniforme) */}
              <div className={`p-3.5 rounded-2xl border ${
                isDark ? 'bg-slate-800/40 border-slate-800' : 'bg-slate-50/80 border-slate-200/80'
              }`}>
                <div className="flex items-center justify-between mb-2.5">
                  <span className="text-xs font-extrabold flex items-center gap-1.5">
                    <Store size={13} className="text-emerald-500" />
                    <span>{tr('Limita de Acces pe Branduri', 'Brand Access Scope', 'Ограничение доступа по брендам')}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setFormBrands(['all'])}
                    className={`h-7 px-3 rounded-full text-[11px] font-bold border inline-flex items-center justify-center cursor-pointer transition-all ${
                      formBrands.includes('all')
                        ? 'bg-emerald-600 border-emerald-600 text-white'
                        : isDark ? 'bg-slate-900 border-slate-700 text-slate-300' : 'bg-white border-slate-200 text-slate-700'
                    }`}
                  >
                    {tr('Toate Brandurile', 'All Brands', 'Все бренды')}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {AUTHORITATIVE_BRANDS.map(brand => {
                    const active = !formBrands.includes('all') && formBrands.includes(brand)
                    return (
                      <button
                        key={brand}
                        type="button"
                        onClick={() => toggleItemInList(formBrands, setFormBrands, brand)}
                        className={`h-7 px-3 rounded-full text-[11px] font-bold border inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-all cursor-pointer ${
                          active
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : isDark
                              ? 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
                              : 'bg-white border-slate-200 text-slate-700 hover:text-slate-900'
                        }`}
                      >
                        <BrandAvatar brand={brand} size={15} className="rounded-full" />
                        <span>{brand}</span>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Row 5b: Alerte STOP Private pe Telegram (per utilizator, filtrate pe oraș/brand) */}
              {(() => {
                const cleanInputTg = formTelegramUsername.trim().replace(/^https?:\/\/(?:t\.me|telegram\.me)\//i, '').replace(/^@+/, '').toLowerCase()
                const savedTg = String(editingUser?.telegram_username || '').replace(/^@+/, '').toLowerCase()
                const isLinked = Boolean(editingUser?.telegram_chat_id && (!cleanInputTg || cleanInputTg === savedTg))
                return (
                  <div className={`p-3.5 rounded-2xl border ${
                    isDark ? 'bg-slate-800/40 border-slate-800' : 'bg-slate-50/80 border-slate-200/80'
                  }`}>
                    <div className="flex items-center justify-between gap-3 mb-2.5">
                      <span className="text-xs font-extrabold flex items-center gap-1.5 min-w-0">
                        <Send size={13} className="text-emerald-500 shrink-0" />
                        <span className="truncate">
                          {tr('Alerte STOP pe Telegram (Privat)', 'Private Telegram STOP Alerts', 'Личные уведомления СТОП в Telegram')}
                        </span>
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={formTelegramAlertsEnabled}
                        aria-label={tr('Activează alertele STOP pe Telegram', 'Enable Telegram STOP alerts', 'Включить Telegram-уведомления о стопах')}
                        onClick={() => setFormTelegramAlertsEnabled(prev => !prev)}
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer touch-manipulation ${
                          formTelegramAlertsEnabled
                            ? 'bg-[#047857]'
                            : isDark ? 'bg-slate-700' : 'bg-slate-300'
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
                            formTelegramAlertsEnabled ? 'translate-x-6' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-end">
                      <div className="min-w-0">
                        <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                          {tr('@USERNAME TELEGRAM', 'TELEGRAM @USERNAME', '@USERNAME В TELEGRAM')}
                        </label>
                        <input
                          type="text"
                          value={formTelegramUsername}
                          onChange={(e) => setFormTelegramUsername(e.target.value)}
                          placeholder="@sergiu_sm"
                          className={`h-9 w-full px-3 rounded-xl border text-base sm:text-xs font-semibold outline-none transition-colors ${
                            isDark ? 'bg-slate-900 border-slate-700 text-white focus:border-emerald-500' : 'bg-white border-slate-200 text-slate-900 focus:border-emerald-500'
                          }`}
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-2 min-w-0 sm:justify-end">
                        {isLinked ? (
                          <>
                            <span className="inline-flex items-center gap-1 px-2.5 h-9 rounded-xl text-[11px] font-bold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                              <CheckCircle2 size={12} />
                              <span>{tr('Conectat', 'Connected', 'Подключён')}</span>
                            </span>
                            <button
                              type="button"
                              disabled={testingTelegramId === editingUser?.id}
                              onClick={() => handleTestUserTelegram(editingUser)}
                              className={`h-9 px-3 rounded-xl text-[11px] font-bold border inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 ${
                                isDark
                                  ? 'bg-slate-900 border-slate-700 text-slate-200 hover:bg-slate-800'
                                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              <Send size={11} className="text-emerald-500" />
                              <span>{testingTelegramId === editingUser?.id ? tr('Se trimite...', 'Sending...', 'Отправка...') : tr('Trimite Test', 'Send Test', 'Тест')}</span>
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleCopyTelegramLink(editingUser)}
                            className={`h-9 px-3 rounded-xl text-[11px] font-bold border inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                              copiedTgLink
                                ? 'bg-emerald-600 border-emerald-600 text-white'
                                : isDark
                                  ? 'bg-slate-900 border-slate-700 text-slate-200 hover:bg-slate-800'
                                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                            }`}
                          >
                            {copiedTgLink ? <Check size={12} /> : <Copy size={12} className="text-emerald-500" />}
                            <span>
                              {copiedTgLink
                                ? tr('Link copiat!', 'Link copied!', 'Ссылка скопирована!')
                                : tr(`Copiază link @${telegramBot.username}`, `Copy @${telegramBot.username} link`, `Ссылка @${telegramBot.username}`)}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>

                    <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      {tr(
                        `Primește în privat exclusiv stopurile din orașele și brandurile selectate mai sus. Utilizatorul apasă o singură dată «Start» pe @${telegramBot.username} și se conectează automat.`,
                        `Receives private alerts strictly for the cities and brands selected above. User presses «Start» once on @${telegramBot.username} to auto-link.`,
                        `Получает в личку только стопы по выбранным выше городам и брендам. Пользователь нажимает «Старт» один раз в @${telegramBot.username} для автопривязки.`
                      )}
                    </p>
                  </div>
                )
              })()}

              {/* Row 6: Checkboxes & Status */}
              <div className={`px-4 py-3 rounded-2xl border flex flex-wrap items-center justify-between gap-3 ${
                isDark ? 'bg-slate-800/40 border-slate-800' : 'bg-slate-50 border-slate-200/80'
              }`}>
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-2 text-xs font-bold cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={formMustChangePass}
                      onChange={(e) => setFormMustChangePass(e.target.checked)}
                      className="rounded accent-emerald-600 w-4 h-4 cursor-pointer"
                    />
                    <span>
                      {tr(
                        'Obligă schimbarea parolei la prima logare',
                        'Require password change on first sign-in',
                        'Обязательная смена пароля при первом входе'
                      )}
                    </span>
                  </label>

                  {!editingUser && (
                    <label className="flex items-center gap-2 text-xs font-bold cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={formSendBrevoEmail}
                        onChange={(e) => setFormSendBrevoEmail(e.target.checked)}
                        className="rounded accent-emerald-600 w-4 h-4 cursor-pointer"
                      />
                      <span>
                        {tr(
                          'Trimite invitația pe email',
                          'Send invitation via email',
                          'Отправить приглашение на email'
                        )}
                      </span>
                    </label>
                  )}
                </div>

                {editingUser && (
                  <select
                    value={formStatus}
                    onChange={(e) => setFormStatus(e.target.value)}
                    className={`h-8 px-3 rounded-full border text-xs font-bold outline-none cursor-pointer ${
                      isDark ? 'bg-slate-900 border-slate-700 text-white' : 'bg-white border-slate-200 text-slate-900'
                    }`}
                  >
                    <option value="active">{tr('Status: Activ', 'Status: Active', 'Статус: Активен')}</option>
                    <option value="invited">{tr('Status: Invitat', 'Status: Invited', 'Статус: Ожидает входа')}</option>
                    <option value="blocked">{tr('Status: Blocat', 'Status: Blocked', 'Статус: Заблокирован')}</option>
                  </select>
                )}
              </div>

              {/* Modal Footer (Butoane h-9 uniforme) */}
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setIsUserModalOpen(false)}
                  className={`h-9 px-5 rounded-full text-xs font-bold border inline-flex items-center justify-center cursor-pointer ${
                    isDark ? 'border-slate-700 text-slate-300 hover:bg-slate-800' : 'border-slate-200 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {tr('Anulează', 'Cancel', 'Отмена')}
                </button>
                <button
                  type="submit"
                  disabled={savingUser}
                  className="h-9 px-5 rounded-full text-xs font-extrabold bg-emerald-600 hover:bg-emerald-500 text-white inline-flex items-center justify-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50"
                >
                  {editingUser ? <CheckCircle2 size={14} /> : <Send size={14} />}
                  <span>
                    {savingUser
                      ? tr('Se salvează...', 'Saving...', 'Сохранение...')
                      : editingUser
                        ? tr('Salvează Modificările', 'Save Changes', 'Сохранить изменения')
                        : tr('Creează Cont & Trimite Invitația', 'Create Account & Send Invite', 'Создать и отправить приглашение')}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ─── MODAL 3: CONFIRMARE ȘTERGERE UTILIZATOR (FĂRĂ NATIVE CONFIRM) ─── */}
      {deleteTargetUser && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[9995] apple-sheet-backdrop flex items-center justify-center p-4 animate-in fade-in duration-150"
          onClick={() => setDeleteTargetUser(null)}
        >
          <div
            className="apple-sheet w-full max-w-sm p-6 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-12 h-12 rounded-2xl bg-rose-500/12 text-rose-500 flex items-center justify-center mx-auto mb-3">
              <Trash2 size={22} />
            </div>
            <h3 className="text-[15px] font-semibold tracking-tight text-slate-900 dark:text-white">{tr('Ștergi acest utilizator?', 'Delete this user?', 'Удалить пользователя?')}</h3>
            <p className="text-[12.5px] text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
              {tr(
                `Contul ${deleteTargetUser.full_name} (${deleteTargetUser.email}) nu se va mai putea autentifica în platformă.`,
                `Account ${deleteTargetUser.full_name} (${deleteTargetUser.email}) will no longer be able to sign in.`,
                `Аккаунт ${deleteTargetUser.full_name} (${deleteTargetUser.email}) больше не сможет войти в систему.`
              )}
            </p>
            <div className="flex items-center justify-center gap-2 mt-5">
              <button
                type="button"
                onClick={() => setDeleteTargetUser(null)}
                className="apple-btn-secondary !h-9 !px-4"
              >
                {tr('Anulează', 'Cancel', 'Отмена')}
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                className="h-9 px-5 rounded-full text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white shadow-xs cursor-pointer transition-colors"
              >
                {tr('Șterge Contul', 'Delete Account', 'Удалить аккаунт')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

