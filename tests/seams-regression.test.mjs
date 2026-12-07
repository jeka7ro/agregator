import test from 'node:test'
import assert from 'node:assert/strict'
import { getProductImage } from '../src/lib/productImages.js'
import { maskCustomerName, maskPhone } from '../src/lib/orderUtils.js'
import { isRestaurantWorkingNow, isScheduledHoursMessage } from '../lib/live-platform-checkers.js'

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
