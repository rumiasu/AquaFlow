'use strict'
const assert = require('node:assert/strict')
const { loadPage, createApp, createWx } = require('./harness')
const tests = []
const check = (label, run) => tests.push([label, run])
const d = () => { let resolve; const p = new Promise(r => resolve = r); return { p, resolve } }
const tab = index => ({ currentTarget: { dataset: { index } } })
const event = orderId => ({ detail: { orderId } })
const row = (id, status = 1, fields = {}) => ({ id, status, canRepay: true, canCancel: true, amount: 18, paymentMethod: 1, ...fields })

function orderFixture() {
  let rows = Array.from({ length: 60 }, (_, i) => row(i + 1)), fail, gate
  const wx = createWx()
  const app = createApp({ globalData: { isLogin: true, customerId: 9 } })
  const reads = [], scroll = [], writes = []
  wx.pageScrollTo = options => scroll.push(options)
  wx.stopPullDownRefresh = () => {}
  const page = loadPage('miniapp-user/pages/order/list.js', { wx, app, stubs: {
    'api/order': {
      getOrders: async q => {
        reads.push({ ...q })
        if (gate) await gate
        if (fail) throw fail
        const f = q.status === undefined ? rows : rows.filter(o => o.status === q.status)
        return { code: 0, data: f.slice((q.page - 1) * q.pageSize, q.page * q.pageSize) }
      },
      createPayment: async body => { writes.push(body); return { data: { status: 0 } } }
    }
  } })
  const f = { page, app, wx, reads, scroll, writes,
    setRows: x => { rows = x }, rows: () => [...rows], setFailure: x => { fail = x }, wait: x => { gate = x },
    loadThree: async () => { await page.onShow(); await page.onReachBottom(); await page.onReachBottom() },
    open: id => { page.onDetailOpen(event(id)); page.onHide() }
  }
  return f
}

check('existing notice stack returns to the exact previous list once; failed back does not redirect', () => {
  const wx = createWx()
  let pending
  wx.navigateBack = o => { wx.__calls.nav.push({ type: 'back', delta: o.delta }); pending = o }
  const p = loadPage('miniapp-user/pages/home/notice.js', { wx })
  global.getCurrentPages = () => [{ route: 'pages/notice/index' }, { route: 'pages/home/notice' }]
  p.onReturnToList(); p.onReturnToList()
  assert.deepEqual(wx.__calls.nav,[{ type: 'back', delta: 1 }])
  pending.fail()
  assert.deepEqual(wx.__calls.nav,[{ type: 'back', delta: 1 }])
  p.onReturnToList()
  assert.equal(wx.__calls.nav.length, 2)
  assert.equal(wx.__calls.nav[1].type, 'back')
})

check('standalone/shared notice redirects once and failed redirect does not back elsewhere', () => {
  const wx = createWx()
  let pending
  wx.redirectTo = o => { wx.__calls.nav.push(o.url); pending = o }
  const p = loadPage('miniapp-user/pages/home/notice.js', { wx })
  global.getCurrentPages = () => [{ route: 'pages/home/notice' }]
  p.onReturnToList(); p.onReturnToList()
  assert.deepEqual(wx.__calls.nav, ['/pages/notice/index'])
  pending.fail(); assert.deepEqual(wx.__calls.nav, ['/pages/notice/index'])
  p.onReturnToList(); assert.equal(wx.__calls.nav.length, 2)
})

check('rapid announcement taps open one detail and navigation failure unlocks retry', () => {
  const wx = createWx()
  let pending
  wx.navigateTo = o => { wx.__calls.nav.push(o.url); pending = o }
  const p = loadPage('miniapp-user/pages/notice/index.js', { wx })
  const tap = { currentTarget: { dataset: { id: 9 } } }
  p.onNoticeTap(tap); p.onNoticeTap(tap)
  assert.deepEqual(wx.__calls.nav, ['/pages/home/notice?id=9'])
  pending.fail(); p.onNoticeTap(tap)
  assert.equal(wx.__calls.nav.length, 2)
})

check('return from page three preserves 60 rows, depth and native scroll; duplicate detail tap opens once', async () => {
  const f = orderFixture()
  await f.loadThree()
  f.page.onDetailOpen(event(49)); f.page.onDetailOpen(event(49)); f.page.onHide()
  assert.equal(f.wx.__calls.nav.length, 1)
  await f.page.onShow()
  assert.deepEqual(f.reads.map(x => x.page), [1,2,3,1,2,3])
  assert.equal(f.page.data.page, 3)
  assert.equal(f.page.data.orders[48].id, 49)
  assert.equal(f.page.data.orders.length, 60)
  assert.equal(f.scroll.length, 0)
  assert.equal(f.page.data.actionsSuspended, false)
})

check('a newer row above the tapped order restores its anchor without losing loaded pages', async () => {
  const f = orderFixture(); await f.loadThree(); f.open(49)
  f.setRows([row(99), ...f.rows()]); await f.page.onShow()
  assert.equal(f.page.data.page, 3)
  assert.deepEqual(f.scroll.map(s => s.selector), ['#history-order-49'])
})

check('changed status leaves active filter; refreshed actions do not accept old price or order', async () => {
  const f = orderFixture(); await f.page.onShow(); await f.page.onTabChange(tab(1)); await f.page.onReachBottom()
  const tap49 = row(24)
  f.open(24)
  f.setRows(f.rows().map(o => o.id === 24 ? row(24, 2) : o.id === 25 ? row(25, 1, { amount: 23 }) : o))
  const hold = d(); f.wait(hold.p)
  const refreshed = f.page.onShow()
  assert.equal(f.page.data.actionsSuspended, true)
  await f.page.onPay({ detail: { order: tap49 } })
  assert.equal(f.writes.length, 0)
  hold.resolve(); await refreshed
  f.wait(null)
  assert.equal(f.page.data.currentTab, 1); assert.equal(f.page.data.page, 2)
  assert(!f.page.data.orders.some(o => o.id === 24))
  assert.deepEqual(f.scroll.map(s => s.selector), ['#history-order-25'])
  await f.page.onPay({ detail: { order: row(25) } })
  assert.equal(f.writes.length, 0)
  assert.equal(f.page.data.orders.find(o => o.id === 25).amount, 23)
})

check('failed recheck preserves depth as read-only and retry checks the same depth', async () => {
  const f = orderFixture(); await f.loadThree(); f.open(49)
  f.setFailure(new Error('synthetic network failure')); await f.page.onShow()
  assert.equal(f.page.data.page, 3); assert.equal(f.page.data.orders.length, 60)
  assert(f.page.data.actionsSuspended); assert.match(f.page.data.loadError,/重新查询/)
  await f.page.onPay({ detail: { order: row(49) } })
  assert.equal(f.writes.length, 0)
  f.setFailure(null); await f.page.onRetry()
  assert.equal(f.page.data.page, 3); assert(!f.page.data.actionsSuspended)
})

check('authorization failure clears old orders instead of keeping visible financial data', async () => {
  const f = orderFixture(); await f.loadThree(); f.open(49)
  f.setFailure(Object.assign(new Error('denied'), { code: 403 })); await f.page.onShow()
  assert.equal(f.page.data.page, 0); assert.deepEqual(f.page.data.orders, [])
  assert(f.page.data.actionsSuspended)
})

check('sign-in change while away performs ordinary first-page load and does not show old rows', async () => {
  const f = orderFixture(); await f.loadThree(); f.open(49)
  f.app.globalData.customerId = 10
  f.setRows([row(90, 1)])
  await f.page.onShow()
  assert.deepEqual(f.page.data.orders, [row(90)])
  assert.equal(f.page.data.page, 1)
  assert.equal(f.reads.length, 4)
})

check('explicit pull-to-refresh keeps the normal page-one behavior', async () => {
  const f = orderFixture(); await f.loadThree(); f.open(49); await f.page.onShow()
  await f.page.onPullDownRefresh()
  assert.equal(f.page.data.page, 1); assert.equal(f.reads.at(-1).page, 1)
})

check('a newer filter wins over a delayed return refresh and stops old page reads', async () => {
  const f = orderFixture(); await f.loadThree(); f.open(49)
  const hold = d(); f.wait(hold.p)
  const old = f.page.onShow()
  f.wait(null); f.setRows([row(90, 2)])
  await f.page.onTabChange(tab(2))
  hold.resolve(); await old
  assert.equal(f.page.data.currentTab, 2); assert.deepEqual(f.page.data.orders, [row(90, 2)])
  assert.equal(f.reads.length, 5)
})

const waitTurn = () => new Promise(resolve => setImmediate(resolve))
function addressFixture(mode = 'shop', hasAddress = true, saveOverride) {
  const wx = createWx()
  const app = createApp({ globalData: { isLogin: true, customerId: 9 } })
  const old = { id: 1, name: '旧地址', phone: '13000000001', detail: '测试社区旧址1栋101', isDefault: 1 }
  const next = { id: 2, name: '收件人', phone: '13000000002', detail: '测试社区新址2栋202', isDefault: 0 }
  const rows = hasAddress ? [old] : [], saves = [], quotes = [], money = []
  const stubs = {
    'api/address': {
      getAddresses: async () => ({ code: 0, data: rows.slice() }),
      createAddress: async payload => {
        saves.push(payload)
        if (saveOverride) return saveOverride()
        rows.push({ ...next }); return { code: 0, data: { id: 2 } }
      }
    },
    'api/order': { createOrder: order => money.push(order), createPayment: payment => money.push(payment) }
  }
  const load = name => loadPage('miniapp-user/pages/' + name, { app, wx, stubs })
  const page = load('order/create.js')
  const { stationStorage } = require('../../miniapp-user/utils/storage')
  const station = id => stationStorage.set({ id, name: '测试水站' })
  station(11)
  page.loadItemsProducts = () => { page.setData({ products: [{ id: 15 }], productsLoading: false }) }
  page.loadBarrel = page.loadStationStatus = () => {}
  page.loadCheckoutTemplate = page.loadReorder = () => {}
  page.refreshQuote = async () => { if (page.data.address) quotes.push([page.data.address.id, page.data.stationId, page.data.items[0].quantity]) }
  const choice = { stationId: '11', productId: '15', quantity: '2' }
  if (mode === 'home') Object.assign(choice, { source: '3', cartOrigin: '1', items: encodeURIComponent(JSON.stringify([{ productId: 15, quantity: 2 }])) })
  if (mode === 'shop') Object.assign(choice, { shopCheckout: '1' })
  if (mode === 'repeat') Object.assign(choice, { reorderId: '40', shopCheckout: '1' })
  if (mode === 'template') Object.assign(choice, { templateId: '5', shopCheckout: '1' })
  if (mode === 'ticket') Object.assign(choice, { source: 'ticket', shopCheckout: '1' })
  page.onLoad(choice)
  const addressEditor = () => {
    const url = wx.__calls.nav.at(-1).url
    const match = /firstCheckout=(\d+)/.exec(url)
    assert(match)
    page.onHide()
    const p = load('address/edit.js')
    p.onLoad({ firstCheckout: match[1] }); p.onShow()
    Object.assign(p.data.formData, { ...next, isDefault: true })
    return p
  }
  return { wx, page, app, old, next, rows, saves, quotes, money, station, addressEditor }
}

for (const mode of ['home', 'shop']) check(mode + ': existing address shortcut saves once, preserves default, re-reads saved ID and quotes original order', async () => {
  const f = addressFixture(mode)
  await waitTurn()
  assert.equal(f.page.data.hasExistingOrderAddresses, true)
  assert.equal(f.page.data.address.id, 1)
  f.page.onAddAddressForOrder(); f.page.onAddAddressForOrder()
  f.page.onAddressTap()
  assert.equal(f.wx.__calls.nav.length, 1)
  const e = f.addressEditor()
  assert.equal(e.data.checkoutSource, 'shop')
  await e.onSubmit(); e.onUnload()
  f.page.onShow(); await waitTurn()
  assert.deepEqual(f.saves.map(value => value.isDefault), [0])
  assert.equal(f.page.data.address.id, 2)
  assert.deepEqual(f.quotes.at(-1), [2,11,2])
  assert.deepEqual(f.rows.map(row => row.isDefault), [1,0])
  assert.equal(f.money.length, 0)
  assert.deepEqual(f.wx.__calls.nav.map(n => n.type), ['navigateTo','navigateBack'])
})

check('normal address card still opens the original picker; empty shop still uses the approved first-address flow', async () => {
  const current = addressFixture('shop'); await waitTurn()
  current.page.onAddressTap()
  current.page.onAddAddressForOrder()
  assert.equal(current.wx.__calls.nav.length,1)
  assert.equal(current.wx.__calls.nav[0].url,'/pages/address/list?from=order')
  const empty = addressFixture('shop', false); await waitTurn()
  assert.equal(empty.page.data.hasExistingOrderAddresses, false)
  empty.page.onAddressTap()
  assert.match(empty.wx.__calls.nav[0].url,/^\/pages\/address\/edit\?firstCheckout=/)
  empty.addressEditor().onUnload()
})

check('repeat, template, ticket and unscoped checkout do not acquire the new action', async () => {
  for (const mode of ['repeat','template','ticket','unscoped']) {
    const f = addressFixture(mode)
    if (mode === 'repeat' || mode === 'template') await f.page.loadAddress()
    await waitTurn()
    assert.equal(f.page.data.hasExistingOrderAddresses, false, mode)
    f.page.onAddAddressForOrder()
    assert.equal(f.wx.__calls.nav.length, 0, mode)
  }
})

check('pending ID, uncertain submit and submission in progress do not open a new address editor', async () => {
  for(const blocked of [{pendingOrderId:40},{submitState:'unknown'},{submitting:true}]) {
    const f = addressFixture(); await waitTurn()
    assert(f.page.data.hasExistingOrderAddresses)
    f.page.setData(blocked)
    f.page.onAddAddressForOrder()
    assert.equal(f.wx.__calls.nav.length, 0)
  }
})

check('station, items or pending order changed while the editor was open: no handoff or fresh order', async () => {
  for (const change of [f => f.station(22), f => f.page.data.items[0].quantity++, f => f.page.data.pendingOrderId = 50]) {
    const f = addressFixture(); await waitTurn()
    f.page.onAddAddressForOrder()
    const e = f.addressEditor()
    await e.onSubmit(); e.onUnload()
    change(f)
    f.page.onShow(); await waitTurn()
    assert.match(f.page.data.checkoutOriginError,/订单条件已变化/)
    assert(!f.quotes.some(x => x[0] === 2))
    assert.equal(f.money.length,0)
  }
})

check('a missing saved-address ID never silently falls back to old default', async () => {
  const f = addressFixture(); await waitTurn()
  f.page.onAddAddressForOrder(); const p = f.addressEditor()
  await p.onSubmit(); p.onUnload()
  f.rows.pop()
  f.page.onShow(); await waitTurn()
  assert.equal(f.page.data.address, null)
  assert.match(f.page.data.addressChoiceHint,/重新选择/)
  assert(!f.quotes.some(x => x[0] === 2))
})

check('cancelling existing-address add or losing its save receipt does not apply it', async () => {
  const f = addressFixture('shop', true, () => ({ code: 0, data: {} }))
  await waitTurn()
  f.page.onAddAddressForOrder(); f.addressEditor().onUnload()
  f.page.onShow(); await waitTurn()
  assert.equal(f.saves.length, 0); assert.equal(f.page.data.address.id, 1)
  f.page.onAddAddressForOrder()
  const e = f.addressEditor()
  await e.onSubmit()
  assert.equal(e.data.saveSucceeded, false)
  assert(!f.wx.__calls.nav.some(x => x.type === 'navigateBack'))
  e.onUnload(); f.page.onShow(); await waitTurn()
  assert.equal(f.page.data.address.id, 1)
  assert(!f.quotes.some(x => x[0] === 2))
})

;(async () => {
  for (const [name, run] of tests) { await run(); console.log('PASS ' + name) }
  console.log('AQUAFLOW_SUITE_OK ' + tests.length)
})().catch(e => { console.error(e); process.exitCode = 1 })
