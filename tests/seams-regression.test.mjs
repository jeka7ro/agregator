import test from 'node:test'
import assert from 'node:assert/strict'
import { getProductImage } from '../src/lib/productImages.js'
import { maskCustomerName, maskPhone } from '../src/lib/orderUtils.js'
import { isRestaurantWorkingNow, isScheduledHoursMessage, doesUserMatchRestaurantStop } from '../lib/live-platform-checkers.js'
import { resolveExactKitchen } from '../lib/restaurant-locations.js'
import { parseGoogleBusinessEmail, repairReviewCityAndBranch } from '../lib/google-reviews-parser.js'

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

test('Seam 3 (Live Monitoring Safe Window): default 11:10-20:45 RO, Sibiu 11:30-21:05 & schedule messages', () => {
  const defaultStore = { name: 'BUC UNIRII (Poki Woki)', working_hours: {} }
  assert.equal(isRestaurantWorkingNow(defaultStore, new Date('2026-12-07T08:50:00Z')).isOpen, false) // 10:50 RO
  assert.equal(isRestaurantWorkingNow(defaultStore, new Date('2026-12-07T09:15:00Z')).isOpen, true)  // 11:15 RO
  assert.equal(isRestaurantWorkingNow(defaultStore, new Date('2026-12-07T18:50:00Z')).isOpen, false) // 20:50 RO (Bolt cutoff)

  const sibiu = { name: 'SIBIU (Roll Master)', working_hours: { start: '11:30', end: '21:05' } }
  assert.equal(isRestaurantWorkingNow(sibiu, new Date('2026-12-07T09:25:00Z')).isOpen, false) // 11:25 RO
  assert.equal(isRestaurantWorkingNow(sibiu, new Date('2026-12-07T09:45:00Z')).isOpen, true)  // 11:45 RO
  assert.equal(isRestaurantWorkingNow(sibiu, new Date('2026-12-07T18:50:00Z')).isOpen, false) // 20:50 RO

  assert.equal(isScheduledHoursMessage('Deschide la 12:00'), true)
  assert.equal(isScheduledHoursMessage('Open until 22:30'), true)
  assert.equal(isScheduledHoursMessage('Closing at 21:15'), true)
  assert.equal(isScheduledHoursMessage('Închis temporar'), false)
  assert.equal(isScheduledHoursMessage('Momentan nu acceptă comenzi'), false)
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
})
