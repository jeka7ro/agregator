import test from 'node:test'
import assert from 'node:assert/strict'
import { getProductImage } from '../src/lib/productImages.js'
import { maskCustomerName, maskPhone } from '../src/lib/orderUtils.js'
import { isRestaurantWorkingNow, isScheduledHoursMessage, isExplicitLivePlatformStop, doesUserMatchRestaurantStop } from '../lib/live-platform-checkers.js'
import { resolveExactKitchen } from '../lib/restaurant-locations.js'
import { parseGoogleBusinessEmail, repairReviewCityAndBranch } from '../lib/google-reviews-parser.js'
import { usersService } from '../workers/src/services/users-service.js'
import { groupOlapRowsToOrders, resolveOlapKitchen, classifyOlapChannelAndBrand, buildMultiDayOlapPlan, mergeDispatchPeriodSlices } from '../lib/syrve-olap-instore.js'

test('Seam 1 (Product Photos): P_ / PW_ sushi & poki dishes never receive Smash Me /7601594/ photos', () => {
  const puiCrunch = getProductImage('P_Pui crunch in sos tom yum cu portocale', 'Roll Master')
  assert.ok(puiCrunch && !puiCrunch.includes('/7601594/'), `Expected non-SmashMe photo, got: ${puiCrunch}`)

  const pwBurger = getProductImage('PW_Burger Ton.', 'Poki Woki')
  assert.ok(pwBurger && !pwBurger.includes('/7601594/'), `Expected sushi burger photo, got: ${pwBurger}`)

  const smashBurger = getProductImage('Double Cheeseburger', 'Smash Me')
  assert.ok(smashBurger && smashBurger.includes('/7601594/'), `Expected SmashMe photo, got: ${smashBurger}`)

  const fee = getProductImage('Garantie SGR 0.50 RON', 'Roll Master')
  assert.ok(fee && fee.startsWith('data:image/svg+xml') && !fee.startsWith('http'), `Expected packaging SVG icon, got: ${fee}`)
})

test('Seam 2 (GDPR Masking): personal names & phones are masked while generic RO/RU/EN labels stay readable', () => {
  assert.equal(maskCustomerName('David T.'), 'D•••• T.')
  assert.equal(maskCustomerName('Bianca'), 'B••••')
  assert.equal(maskCustomerName('Iulia Ionescu'), 'I•••• I••••')
  assert.equal(maskCustomerName('Comandă Glovo'), 'Comandă Glovo')
  assert.equal(maskCustomerName('Заказ Glovo'), 'Заказ Glovo')
  assert.equal(maskCustomerName('Casierie (POS)'), 'Casierie (POS)')
  assert.equal(maskPhone('+40755664045'), '+407 ••• •45')
})

test('Seam 3 (Live Monitoring Safe Window): all-Romania per-city morning schedules (10:25/10:35/11:10), Sibiu 11:30-21:05, Wolt Open-until & morning live stops', () => {
  // 11:00-opening cities stay guarded until 11:10 RO (zero false Glovo pre-opening alarms)
  for (const lateStore of [
    { name: 'BRAILA (Roll Master)', city: 'BRAILA', working_hours: {} },
    { name: 'IASI#2 (Roll Master)', city: 'IASI#2', working_hours: {} },
    { name: 'PITESTI (Poki Woki)', city: 'PITESTI', working_hours: {} },
    { name: 'TARGU MURES (Roll Master)', city: 'TARGU MURES', working_hours: {} },
    { name: 'TULCEA (Roll Master)', city: 'TULCEA', working_hours: {} }
  ]) {
    assert.equal(isRestaurantWorkingNow(lateStore, new Date('2026-12-07T08:50:00Z')).isOpen, false, `${lateStore.name} 10:50 RO`)
    assert.equal(isRestaurantWorkingNow(lateStore, new Date('2026-12-07T09:15:00Z')).isOpen, true, `${lateStore.name} 11:15 RO`)
    assert.equal(isRestaurantWorkingNow(lateStore, new Date('2026-12-07T18:50:00Z')).isOpen, false, `${lateStore.name} 20:50 RO`)
  }

  // Galati opens at 10:30 RO on Glovo -> safe window starts 10:35 RO
  const galatiStore = { name: 'GALATI (Roll Master)', city: 'GALATI', working_hours: {} }
  assert.equal(isRestaurantWorkingNow(galatiStore, new Date('2026-12-21T08:25:00Z')).isOpen, false) // 10:25 RO
  assert.equal(isRestaurantWorkingNow(galatiStore, new Date('2026-12-21T08:35:00Z')).isOpen, true)  // 10:35 RO

  // All other 15 early-opening cities (Bucuresti, Cluj, Timisoara, Brasov, Iasi#1, Oradea, etc.) open 10:00-10:20 -> safe window 10:25 RO
  const bucStore = { name: 'BUC UNIRII (Poki Woki)', city: 'BUC UNIRII', working_hours: {} }
  for (const earlyStore of [
    bucStore,
    { name: 'CLUJ (Roll Master)', city: 'CLUJ', working_hours: {} },
    { name: 'TIMISOARA (Roll Master)', city: 'TIMISOARA', working_hours: {} },
    { name: 'IASI#1 (Roll Master)', city: 'IASI#1', working_hours: {} },
    { name: 'BRASOV (Roll Master)', city: 'BRASOV', working_hours: {} },
    { name: 'ORADEA (Roll Master)', city: 'ORADEA', working_hours: {} }
  ]) {
    assert.equal(isRestaurantWorkingNow(earlyStore, new Date('2026-12-20T08:15:00Z')).isOpen, false, `${earlyStore.name} 10:15 RO`)
    assert.equal(isRestaurantWorkingNow(earlyStore, new Date('2026-12-20T08:25:00Z')).isOpen, true, `${earlyStore.name} 10:25 RO`)
    assert.equal(isRestaurantWorkingNow(earlyStore, new Date('2026-12-20T18:50:00Z')).isOpen, false, `${earlyStore.name} 20:50 RO`)
  }

  const sibiu = { name: 'SIBIU (Roll Master)', working_hours: { start: '11:30', end: '21:05' } }
  assert.equal(isRestaurantWorkingNow(sibiu, new Date('2026-12-07T09:25:00Z')).isOpen, false) // 11:25 RO
  assert.equal(isRestaurantWorkingNow(sibiu, new Date('2026-12-07T09:45:00Z')).isOpen, true)  // 11:45 RO
  assert.equal(isRestaurantWorkingNow(sibiu, new Date('2026-12-07T18:50:00Z')).isOpen, false) // 20:50 RO

  // Pre-opening / closing messages must be suppressed; "Open until 21:15" is an OPEN banner, NOT pre-opening!
  assert.equal(isScheduledHoursMessage('Deschide la 12:00'), true)
  assert.equal(isScheduledHoursMessage('Deschide la 10:10'), true)
  assert.equal(isScheduledHoursMessage('Opens today at 10:15'), true)
  assert.equal(isScheduledHoursMessage('Opens today at 10:30'), true)
  assert.equal(isScheduledHoursMessage('Opens tomorrow at 11:00'), true)
  assert.equal(isScheduledHoursMessage('Closing at 21:15'), true)
  assert.equal(isScheduledHoursMessage('Open until 21:15'), false)
  assert.equal(isScheduledHoursMessage('Închis temporar'), false)
  assert.equal(isScheduledHoursMessage('Momentan nu acceptă comenzi'), false)

  // Explicit live-platform morning STOP detection (10:20 RO): catches real Wolt/Bolt manual stops with 0 pre-opening false alarms
  const sched1020Buc = isRestaurantWorkingNow(bucStore, new Date('2026-12-20T08:20:00Z'))
  assert.equal(isExplicitLivePlatformStop({
    platform: 'wolt',
    final_status: 'unavailable',
    ui_error_message: 'Oprit temporar pe Wolt (STOP)',
    raw_data: { online: false, is_open: true, delivery_is_open: true, scheduleInfo: 'Open until 21:00' }
  }, sched1020Buc, false), true)
  assert.equal(isExplicitLivePlatformStop({
    platform: 'bolt',
    final_status: 'unavailable',
    ui_error_message: 'Momentan nu acceptă comenzi',
    raw_data: { source: 'bolt_availability_api', is_available_for_delivery: false }
  }, sched1020Buc, false), true)

  // Negative controls: Timisoara Wolt pre-opening (delivery_is_open:false), Bolt pre-opening, Glovo morning, evening 20:50 cutoff
  const sched1005Tm = isRestaurantWorkingNow({ name: 'TIMISOARA (Love Sushi)', city: 'TIMISOARA', working_hours: {} }, new Date('2026-12-13T08:05:00Z'))
  assert.equal(isExplicitLivePlatformStop({
    platform: 'wolt',
    final_status: 'closed',
    ui_error_message: 'Opens today at 10:30',
    raw_data: { online: false, is_open: true, delivery_is_open: false, scheduleInfo: 'Opens today at 10:30' }
  }, sched1005Tm, true), false)
  assert.equal(isExplicitLivePlatformStop({
    platform: 'glovo',
    final_status: 'closed',
    ui_error_message: 'Închis temporar',
    raw_data: { open: false }
  }, sched1005Tm, false), false)
  const sched2050Buc = isRestaurantWorkingNow(bucStore, new Date('2026-12-20T18:50:00Z'))
  assert.equal(isExplicitLivePlatformStop({
    platform: 'wolt',
    final_status: 'unavailable',
    ui_error_message: 'Oprit temporar pe Wolt (STOP)',
    raw_data: { online: false, is_open: true, delivery_is_open: true }
  }, sched2050Buc, false), false)
})

test('Seam 4 (Private Scoped Telegram STOP Alerts): strict city/brand/status/toggle isolation', () => {
  const sergiu = {
    id: 'usr_sergiu',
    status: 'active',
    allowed_cities: ['BUCURESTI'],
    allowed_brands: ['Roll Master'],
    allowed_restaurants: ['all'],
    telegram_username: 'sergiu_sm',
    telegram_alerts_enabled: true,
    telegram_chat_id: '111222333'
  }
  const bucRoll = { id: 'r1', name: 'BUC UNIRII (Roll Master)', city: 'București' }
  const bucPoki = { id: 'r2', name: 'BUC UNIRII (Poki Woki)', city: 'București' }
  const clujRoll = { id: 'r3', name: 'CLUJ (Roll Master)', city: 'Cluj-Napoca' }

  assert.equal(doesUserMatchRestaurantStop(sergiu, bucRoll), true)
  assert.equal(doesUserMatchRestaurantStop(sergiu, { id: 'r_pop', name: 'BUC POPESTI (Roll Master)', city: 'BUC POPESTI' }), true)
  assert.equal(doesUserMatchRestaurantStop(sergiu, bucPoki), false)
  assert.equal(doesUserMatchRestaurantStop(sergiu, clujRoll), false)
  assert.equal(doesUserMatchRestaurantStop({ ...sergiu, telegram_alerts_enabled: false }, bucRoll), false)
  assert.equal(doesUserMatchRestaurantStop({ ...sergiu, status: 'blocked' }, bucRoll), false)
  assert.equal(doesUserMatchRestaurantStop({ ...sergiu, telegram_chat_id: null }, bucRoll), false)

  const admin = {
    ...sergiu,
    allowed_cities: ['all'],
    allowed_brands: ['all']
  }
  assert.equal(doesUserMatchRestaurantStop(admin, clujRoll), true)
  assert.equal(doesUserMatchRestaurantStop(admin, bucPoki), true)

  // Anti-hijack guard: admin clicking another user's ?start=<userId> link must NEVER overwrite that user's telegram_chat_id
  const origState = usersService.state
  const origSave = usersService._save
  try {
    usersService._save = () => {}
    usersService.state = {
      users: [
        { id: 'usr_sergiu', email: 'bucuresti@master-roll.ro', full_name: 'Sergiu', status: 'active', telegram_username: 'sergiu_solonenco', telegram_chat_id: '1056859511', telegram_alerts_enabled: true },
        { id: 'usr_admin', email: 'jeka7ro@gmail.com', full_name: 'Eugeniu', status: 'active', telegram_username: 'jeka7ro', telegram_chat_id: '1641990960', telegram_alerts_enabled: false }
      ],
      deletedIds: []
    }
    // Admin clicks Sergiu's deep-link -> must bind to admin's own account, leaving Sergiu's chat_id untouched
    const resAdmin = usersService.linkTelegramUser({ username: 'jeka7ro', chatId: '1641990960', startParam: 'usr_sergiu' })
    assert.equal(resAdmin.user?.id, 'usr_admin')
    assert.equal(usersService.state.users[0].telegram_chat_id, '1056859511', 'Sergiu chat_id must never be overwritten by admin clicking his link')

    // Stranger with different @username clicking Sergiu's link -> must be rejected cleanly
    const resStranger = usersService.linkTelegramUser({ username: 'random_person', chatId: '999999', startParam: 'usr_sergiu' })
    assert.equal(resStranger.matched, false)
    assert.equal(usersService.state.users[0].telegram_chat_id, '1056859511')
  } finally {
    usersService.state = origState
    usersService._save = origSave
  }
})

test('Seam 5 (Multi-Kitchen Separation): Constanta Poki Woki (City Park) stays separate from Roll Master (Tomis 56)', () => {
  const ctaPoki = resolveExactKitchen({ city: 'CONSTANTA', restaurantName: 'CONSTANTA (Poki Woki)', brandName: 'Poki Woki' })
  const ctaCrunch = resolveExactKitchen({ city: 'CONSTANTA', restaurantName: 'CONSTANTA (Crunch)', brandName: 'Crunch' })
  const ctaRoll = resolveExactKitchen({ city: 'CONSTANTA', restaurantName: 'CONSTANTA (Roll Master)', brandName: 'Roll Master' })
  const ctaLove = resolveExactKitchen({ city: 'CONSTANTA', restaurantName: 'CONSTANTA (Love Sushi)', brandName: 'Love Sushi' })

  assert.equal(ctaPoki.key, 'CONSTANTA_CITYPARK')
  assert.equal(ctaCrunch.key, 'CONSTANTA_CITYPARK')
  assert.equal(ctaRoll.key, 'CONSTANTA')
  assert.equal(ctaLove.key, 'CONSTANTA')
  assert.notEqual(ctaPoki.key, ctaRoll.key)
  assert.notEqual(ctaPoki.lat, ctaRoll.lat)

  // Explicit Tomis conception overrides brand keyword
  const ctaTomisExplicit = resolveExactKitchen({ city: 'CONSTANTA', restaurantName: 'CONSTANTA (Ikura Sushi)', brandName: 'Poki Woki', conception: 'Constanta-01 Bd-ul Tomis 56' })
  assert.equal(ctaTomisExplicit.key, 'CONSTANTA')

  // 5th Bucharest physical kitchen (Popești-Leordeni, Str. Biruinței 87) resolves distinctly under BUCURESTI
  const bucPopesti = resolveExactKitchen({ city: 'BUC POPESTI', restaurantName: 'BUC POPESTI (Roll Master)', conception: 'Bucuresti Popesti' })
  assert.equal(bucPopesti.key, 'BUC_POPESTI')
  assert.equal(bucPopesti.city, 'BUCURESTI')
  assert.equal(bucPopesti.label, 'BUC POPESTI')
})

test('Seam 6 (Google Business Email Parser): decodes UTF-8 QP, skips {{ReviewAuthor}}, resolves FID city & produces unique SHA-1 IDs', () => {
  const qpBody = [
    'Felicit=C4=83ri! Ai primit o nou=C4=83 recenzie de 5 stele',
    '',
    'The Iuly',
    '',
    '(Translated by Google) fast delivery, tasty food',
    '',
    '(Original)',
    'livrare rapida, mancare gustoasa',
    '',
    'R=C4=83spunde la recenzie',
    '<https://business.google.com/n/17050885160849376930/reviews/Ci9DQUlRQUNvZENodHljRjlvT21kUlUwTTBaREJVY0doRU5tTnJZWFp3UzA1d2EzYxAB?fid=16893541500125054993&trk=abc>',
    '',
    'Iat=C4=83 o recenzie la care nu ai r=C4=83spuns:',
    '{{ReviewAuthor}} {{ReviewSnippet}}',
    'R=C4=83spunde la recenzie'
  ].join('\r\n')

  const parsedA = parseGoogleBusinessEmail({
    subject: 'The a scris o recenzie pentru Roll Master',
    decodedText: qpBody,
    cleanHtml: '',
    msgId: '<aaa11111111111111111@google.com>',
    emailDateIso: '2026-12-07T21:36:07.000Z'
  })
  const parsedB = parseGoogleBusinessEmail({
    subject: 'The a scris o recenzie pentru Roll Master',
    decodedText: qpBody,
    cleanHtml: '',
    msgId: '<bbb22222222222222222@google.com>',
    emailDateIso: '2026-12-08T10:00:00.000Z'
  })

  assert.equal(parsedA.length, 1, 'Must parse real review and skip {{ReviewAuthor}} template block')
  assert.equal(parsedA[0].customer_name, 'The Iuly')
  assert.equal(parsedA[0].city, 'BUCURESTI')
  assert.equal(parsedA[0].rating, 5)
  assert.match(parsedA[0].comment, /livrare rapida/i)
  assert.ok(parsedA[0].review_url.includes('/maps/reviews/data='))
  assert.notEqual(parsedA[0].id, parsedB[0].id, 'Different @google.com Message-IDs must never collide')

  const repaired = repairReviewCityAndBranch({
    id: 'old1',
    city: 'Roll Master',
    restaurant_name: 'Roll Master (Google Business)',
    review_url: 'https://www.google.com/maps/reviews/data=!4m8!14m7!1m6!2m5!1sX!2m1!1s0x0:0xea71ea7d11460811!3m1!1sY'
  })
  assert.equal(repaired.city, 'BUCURESTI')

  // FID ground-truth heals street-name collisions (Strada Brașov 91 -> GALATI, Calea București 80 -> CRAIOVA)
  const repairedGalati = repairReviewCityAndBranch({
    id: 'gal1',
    city: 'BRASOV',
    restaurant_name: 'Roll Master (Galați)',
    branch_address: 'Strada Brașov 91, Galați',
    review_url: 'https://www.google.com/maps?cid=6473619937314026075&hl=ro'
  })
  assert.equal(repairedGalati.city, 'GALATI')

  const repairedCraiova = repairReviewCityAndBranch({
    id: 'crv1',
    city: 'BUCURESTI',
    restaurant_name: 'Roll Master (Craiova)',
    branch_address: 'Calea București 80, Craiova',
    review_url: 'https://www.google.com/maps?cid=7377397401999471019&hl=ro'
  })
  assert.equal(repairedCraiova.city, 'CRAIOVA')
})

test('Seam 7 (Syrve OLAP In-Store Orders): conception mapping, split-payment merge, 0-RON staff filter & dwell guard', () => {
  // 1. Street-name collision immunity & multi-kitchen separation
  assert.equal(resolveOlapKitchen('Brasov-01 Calea Bucuresti 107').city, 'BRASOV')
  assert.equal(resolveOlapKitchen('Craiova Calea Bucuresti 80').city, 'CRAIOVA')
  assert.equal(resolveOlapKitchen('Galati-01 Brasov 91').city, 'GALATI')
  assert.equal(resolveOlapKitchen('Constanta-01 Bd-ul Tomis 56').orgId, '8ed15b53-e788-411b-8a06-96d0f9ee005a')
  assert.equal(resolveOlapKitchen('Poki Woki Constanta').orgId, '29ba038b-f7b6-4b64-ad1f-aef5ccbd43c4')
  assert.equal(resolveOlapKitchen('Oradea-01 Stefan Octavian Iosif 7').orgId, 'f4742901-905f-4b4c-86ea-ce85dc09a041')
  assert.equal(resolveOlapKitchen('Oradea-02 Nufarul 30').orgId, 'd1cb5d9d-6aeb-4b0c-adf9-5ce8648ce4e1')
  assert.equal(resolveOlapKitchen('Bucuresti Popesti').orgId, 'c62f1a95-ef5e-489d-b5d7-91eee1966863')
  assert.equal(resolveOlapKitchen('Bucuresti Popesti').city, 'BUCURESTI')
  assert.equal(resolveOlapKitchen('Bucuresti Popesti').label, 'BUC POPESTI')
  assert.equal(resolveOlapKitchen('SmashMe Cluj', 'smashme').orgId, '9c63cff6-1d66-442d-a98d-2302656e3943')

  const mockRests = [
    { id: 'r_bv_rm', name: 'BRASOV (Roll Master)', city: 'BRASOV', iiko_restaurant_id: 'adddb5a0-26e5-4d50-b472-1c74726c3f72', is_active: true, brands: { name: 'Roll Master' } },
    { id: 'r_sm_cj', name: 'Smash Me Cluj (Smash Me)', city: 'CLUJ', iiko_restaurant_id: '9c63cff6-1d66-442d-a98d-2302656e3943', is_active: true, brands: { name: 'Smash Me' } }
  ]

  // 2. Split-payment merge (CARD + Numerar on same UniqOrderId) + 0 RON (no payment) skip + >45m dwell guard
  const rawGourmand = [
    // Order 1: Split payment across CARD + Numerar, normal 8 min service
    { 'UniqOrderId.Id': '11111111-aaaa-bbbb-cccc-111111111111', OrderNum: 501, OpenTime: '2026-12-09T14:00:00', CloseTime: '2026-12-09T14:08:00', Conception: 'Brasov-01 Calea Bucuresti 107', PayTypes: 'CARD', OrderType: 'LA PACHET', DishId: 'd1', DishName: 'P_Philadelphia Classic', DishAmountInt: 0.5, DishDiscountSumInt: 30, DiscountSum: 5 },
    { 'UniqOrderId.Id': '11111111-aaaa-bbbb-cccc-111111111111', OrderNum: 501, OpenTime: '2026-12-09T14:00:00', CloseTime: '2026-12-09T14:08:00', Conception: 'Brasov-01 Calea Bucuresti 107', PayTypes: 'Numerar', OrderType: 'LA PACHET', DishId: 'd1', DishName: 'P_Philadelphia Classic', DishAmountInt: 0.5, DishDiscountSumInt: 20, DiscountSum: 0 },
    // Order 2: 0 RON (no payment) staff meal -> must be skipped
    { 'UniqOrderId.Id': '22222222-aaaa-bbbb-cccc-222222222222', OrderNum: 502, OpenTime: '2026-12-09T15:00:00', CloseTime: '2026-12-09T15:02:00', Conception: 'Brasov-01 Calea Bucuresti 107', PayTypes: '(no payment)', OrderType: null, DishId: 'd2', DishName: 'Fanta 0.5', DishAmountInt: 1, DishDiscountSumInt: 0, DiscountSum: 11 },
    // Order 3: 6-hour dine-in table -> must keep revenue but null out fake multi-hour cook timing
    { 'UniqOrderId.Id': '33333333-aaaa-bbbb-cccc-333333333333', OrderNum: 503, OpenTime: '2026-12-09T12:00:00', CloseTime: '2026-12-09T18:10:00', Conception: 'Brasov-01 Calea Bucuresti 107', PayTypes: 'CARD', OrderType: 'Restaurant', DishId: 'd3', DishName: 'P_Set Tokio', DishAmountInt: 1, DishDiscountSumInt: 120, DiscountSum: 0 }
  ]

  const grouped = groupOlapRowsToOrders(rawGourmand, { serverKey: 'gourmand', allRests: mockRests })
  assert.equal(grouped.length, 2, 'Should keep 2 paid orders and drop 0-RON (no payment) staff check')

  const splitOrd = grouped.find(o => o.id === '11111111-aaaa-bbbb-cccc-111111111111')
  assert.equal(splitOrd.platform, 'casierie')
  assert.equal(splitOrd.restaurant_id, 'r_bv_rm')
  assert.equal(splitOrd.restaurant_city, 'BRASOV')
  assert.equal(splitOrd.total_amount, 50)
  assert.equal(splitOrd.gross_amount, 55)
  assert.equal(splitOrd.items.length, 1, 'Split-payment dish rows must merge into 1 dish line')
  assert.equal(splitOrd.items[0]._order_meta.paymentMethod, 'CARD + Numerar')
  assert.equal(splitOrd.items[0]._order_meta.orderType, 'La Pachet')
  assert.equal(splitOrd.items[0]._order_meta.timings.whenCookingCompleted, '2026-12-09T14:08:00')

  const longOrd = grouped.find(o => o.id === '33333333-aaaa-bbbb-cccc-333333333333')
  assert.equal(longOrd.total_amount, 120)
  assert.equal(longOrd.items[0]._order_meta.orderType, 'La Masă')
  assert.equal(longOrd.items[0]._order_meta.timings.whenCookingCompleted, null, '>45m table dwell must not produce fake cook duration')
  assert.equal(longOrd.items[0]._order_meta.timings.whenClosed, null)

  // 3. SmashMe server always resolves to Smash Me Cluj
  const smashOut = groupOlapRowsToOrders([
    { 'UniqOrderId.Id': '44444444-aaaa-bbbb-cccc-444444444444', OrderNum: 69, OpenTime: '2026-12-09T18:51:07', CloseTime: '2026-12-09T18:54:17', Conception: 'SmashMe Cluj', PayTypes: 'Numerar', OrderType: 'Pe loc', DishId: 'ds1', DishName: 'Oklahoma Crunch Dublu', DishAmountInt: 1, DishDiscountSumInt: 34.99, DiscountSum: 0 }
  ], { serverKey: 'smashme', allRests: mockRests })
  assert.equal(smashOut.length, 1)
  assert.equal(smashOut[0].brand_name, 'Smash Me')
  assert.equal(smashOut[0].restaurant_id, 'r_sm_cj')
  assert.equal(smashOut[0].restaurant_city, 'CLUJ-NAPOCA')
})

test('Seam 8 (Multi-Day OLAP Full Sales & Dispatch Parity): channel/brand classifier, exact range plan & zero-overlap slice merge', () => {
  assert.deepEqual(
    classifyOlapChannelAndBrand({ 'Delivery.IsDelivery': 'DELIVERY_ORDER', 'Delivery.SourceKey': 'Glovo', OrderType: 'GLOVO_PW Livrare' }, null, 'gourmand'),
    { channel: 'glovo', brand: 'Poki Woki' }
  )
  assert.deepEqual(
    classifyOlapChannelAndBrand({ 'Delivery.IsDelivery': 'DELIVERY_ORDER', 'Delivery.SourceKey': 'Bolt Food', OrderType: 'BOLT_LS Livrare' }, null, 'gourmand'),
    { channel: 'bolt', brand: 'Love Sushi' }
  )
  assert.deepEqual(
    classifyOlapChannelAndBrand({ 'Delivery.IsDelivery': 'DELIVERY_ORDER', 'Delivery.SourceKey': 'kiosk_cj', OrderType: 'PICKUP' }, null, 'smashme'),
    { channel: 'kiosk', brand: 'Smash Me' }
  )
  assert.deepEqual(
    classifyOlapChannelAndBrand({ 'Delivery.IsDelivery': 'DELIVERY_ORDER', 'Delivery.SourceKey': 'Bolt Food', OrderType: 'Crunch Bolt Livrare' }, null, 'smashme'),
    { channel: 'bolt', brand: 'Crunch' }
  )
  assert.deepEqual(
    classifyOlapChannelAndBrand({ 'Delivery.IsDelivery': 'ORDER_WITHOUT_DELIVERY', 'Delivery.SourceKey': null, OrderType: 'LA PACHET' }, { defaultBrand: 'Poki Woki' }, 'gourmand'),
    { channel: 'casierie', brand: 'Poki Woki' }
  )

  // Range plan: this_month (Dec 1..11) must query OLAP Dec 1..11 (excl) + live Dec 11 (never truncate at 10 days!)
  const monthPlan = buildMultiDayOlapPlan({ periodKey: 'this_month', fromYmd: '2026-12-01', toYmd: '2026-12-11', roTodayStr: '2026-12-11' })
  assert.equal(monthPlan.useOlap, true)
  assert.equal(monthPlan.olapFromDay, '2026-12-01')
  assert.equal(monthPlan.olapToDayExcl, '2026-12-11')
  assert.equal(monthPlan.includeLiveToday, true)

  const lastMonthPlan = buildMultiDayOlapPlan({ periodKey: 'last_month', fromYmd: '2026-11-01', toYmd: '2026-11-30', roTodayStr: '2026-12-11' })
  assert.equal(lastMonthPlan.olapFromDay, '2026-11-01')
  assert.equal(lastMonthPlan.olapToDayExcl, '2026-12-01')
  assert.equal(lastMonthPlan.includeLiveToday, false)

  // Slice merge must ONLY fold today's orders (ignoring yesterday orders already inside olapSlices)
  const merged = mergeDispatchPeriodSlices({
    olapSlices: [{ restaurant_id: 'r1', restaurant_name: 'BRASOV (Roll Master)', city: 'BRASOV', kitchen_key: 'BRASOV', brand: 'Roll Master', channel: 'glovo', count: 100, revenue: 12000, grossRevenue: 14000 }],
    liveTodayOrders: [
      { restaurant_id: 'r1', restaurant_name: 'BRASOV (Roll Master)', restaurant_city: 'BRASOV', brand_name: 'Roll Master', platform: 'glovo', channel_type: 'aggregator', total_amount: 150, gross_amount: 170, placed_at: '2026-12-11T10:30:00.000Z', stage: 'delivered' },
      { restaurant_id: 'r1', restaurant_name: 'BRASOV (Roll Master)', restaurant_city: 'BRASOV', brand_name: 'Roll Master', platform: 'glovo', channel_type: 'aggregator', total_amount: 999, gross_amount: 999, placed_at: '2026-12-10T18:00:00.000Z', stage: 'delivered' }
    ],
    roTodayStr: '2026-12-11'
  })
  assert.equal(merged.length, 1)
  assert.equal(merged[0].count, 101, 'Must add only today order (100 + 1), never double-count yesterday')
  assert.equal(merged[0].revenue, 12150)
})
