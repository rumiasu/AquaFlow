'use strict'
const assert = require('node:assert/strict')
const { loadPage, createApp, createWx, armWatchdog } = require('./harness')
const { createNavigator } = require('../../miniapp-delivery/utils/navigation')
const done = armWatchdog(), tests = []
const test = (name, run) => tests.push({ name, run })

function fixture(response = { orderId: 99, canLocateDispatch: true }, get) {
  const wx = createWx(), dialogs = [], feedback = [], writes = []
  const app = createApp({ _loginGeneration: 1, globalData: { isLogin: true,
    userInfo: { staffId: 8, stationId: 1, role: 'STATION_MANAGER', bindStatus: 'BOUND' } } })
  let page
  const navigation = createNavigator({ wx, pages: () => [page],
    session: () => JSON.stringify([app._loginGeneration, app.globalData.userInfo]),
    feedback: options => feedback.push(options) })
  page = loadPage('miniapp-delivery/pages/station-mgmt/place-order/index.js', { app, wx, stubs: {
    'utils/navigation': navigation,
    'utils/business-dialog': { showBusinessModal: options => dialogs.push(options) },
    'utils/request': { get, post: async (url, body) => {
      writes.push({ url, body })
      return { code: 0, data: typeof response === 'function' ? await response(writes.length) : response }
    } }
  } })
  page.setData({ stationId: 1, customer: { id: 7 }, addressId: 8,
    cartLines: [{ productId: 9, quantity: 2 }], selectedMethod: 2, quote: { barrelPurchases: [] } })
  return { wx, app, page, dialogs, feedback, writes }
}

function taskPage(t) {
  const page = loadPage('miniapp-delivery/pages/coordination/index.js', { app: t.app, wx: t.wx,
    stubs: { 'utils/tabbar': { syncTabBar() {} } } })
  for (const method of ['loadStationStatus', 'loadStationPending', 'loadTodo', 'loadAllData', 'onOpenGuide']) page[method] = () => {}
  page.setData({ activeTab: 'approval' })
  return page
}

test('successful phone order keeps warnings and opens its exact detail without another write', async () => {
  const t = fixture({ orderId: 99, warnings: ['合成缺货提示'] })
  await t.page.doCreate(false)
  const dialog = t.dialogs[0]
  assert.equal(dialog.confirmText, '查看订单'); assert.equal(dialog.showCancel, false)
  assert(dialog.content.includes('付款状态')); assert(dialog.content.includes('付款状态与配送安排可在订单详情查看'))
  assert(dialog.content.includes('合成缺货提示'))
  dialog.success({ confirm: true })
  assert.deepEqual(t.wx.__calls.nav, [{ type: 'redirectTo', url: '/pages/order/detail?id=99' }])
  assert.equal(t.writes.length, 1); assert.equal(t.writes[0].body.source, 1)
})

test('task choice selects pending deliveries once and never accepts or collects the order', async () => {
  const t = fixture(); await t.page.doCreate(false)
  assert.equal(t.dialogs[0].showCancel, true); assert.equal(t.dialogs[0].cancelText, '去派单')
  t.dialogs[0].success({ cancel: true })
  assert.deepEqual(t.wx.__calls.nav, [{ type: 'switchTab', url: '/pages/coordination/index' }])
  const tasks = taskPage(t); tasks.onShow()
  assert.equal(tasks.data.activeTab, 'pending'); assert.equal(tasks._dispatchFocus.id, '99'); assert.equal(t.app.globalData.orderDispatchIntent, undefined)
  tasks.setData({ activeTab: 'approval' }); tasks.onShow(); assert.equal(tasks.data.activeTab, 'approval')
  assert.equal(t.writes.length, 1); assert.equal(t.writes[0].url, '/api/orders/create')
})

test('task intent cannot select a tab after another login or station change', async () => {
  for (const change of [t => { t.app._loginGeneration++ }, t => { t.app.globalData.userInfo.stationId = 2 }]) {
    const t = fixture(); await t.page.doCreate(false); t.dialogs[0].success({ cancel: true }); change(t)
    const tasks = taskPage(t); tasks.onShow(); assert.equal(tasks.data.activeTab, 'approval')
    assert.equal(t.app.globalData.orderDispatchIntent, undefined)
  }
})

test('leaving or changing identity dismisses both success destinations', async () => {
  for (const choice of [{ confirm: true }, { cancel: true }]) {
    for (const change of [t => t.page.onHide(), t => { t.app._loginGeneration++ }, t => { t.app.globalData.userInfo.stationId = 2 }]) {
      const t = fixture(); await t.page.doCreate(false); change(t); t.dialogs[0].success(choice)
      assert.equal(t.wx.__calls.nav.length, 0); assert.equal(t.app.globalData.orderDispatchIntent, undefined)
    }
  }
})

test('unknown order and shortage confirmation never offer a successful delivery handoff', async () => {
  for (const response of [{}, { needConfirm: true, shortages: [] }]) {
    const t = fixture(response); await t.page.doCreate(false)
    assert.notEqual(t.dialogs[0].title, '下单成功'); assert.notEqual(t.dialogs[0].cancelText, '去派单')
    assert.equal(t.wx.__calls.nav.length, 0); assert.equal(t.app.globalData.orderDispatchIntent, undefined)
  }
})

const shortage = { needConfirm: true, shortages: [{ productId: 9, productName: '桶装水', requested: 2, stock: 1 }] }
test('declining a shortage lets the manager edit the order and submit a fresh request', async () => {
  const t = fixture(attempt => attempt === 1 ? shortage : { orderId: 99 })
  await t.page.onSubmit()
  t.dialogs[0].success({ cancel: true })
  t.page.setData({ cartLines: [{ productId: 9, quantity: 1 }], quote: { barrelPurchases: [] } })
  await t.page.onSubmit()
  assert.equal(t.page.data.unknownOrder, false)
  assert.equal(t.writes.length, 2)
  assert.equal(t.writes[1].body.items[0].quantity, 1)
  assert.notEqual(t.writes[1].body.idempotencyKey, t.writes[0].body.idempotencyKey)
  assert.equal(t.writes[1].body.confirmShortage, undefined)
  assert.equal(t.dialogs[1].title, '下单成功')
})

test('shortage approval is bound to the same visible draft and confirms only the original request', async () => {
  for (const change of [t => t.page.onHide(), t => { t.app._loginGeneration++ }, t => t.page.onChangeAddress()]) {
    const t = fixture(shortage)
    await t.page.onSubmit()
    change(t)
    await t.dialogs[0].success({ confirm: true })
    assert.equal(t.writes.length, 1)
  }
  const t = fixture(attempt => attempt === 1 ? shortage : { orderId: 99 })
  await t.page.onSubmit()
  await t.dialogs[0].success({ confirm: true })
  await t.dialogs[0].success({ confirm: true })
  assert.equal(t.writes.length, 2)
  assert.deepEqual(t.writes[1].body, { ...t.writes[0].body, confirmShortage: true })
})

test('a station change drops old customer and address read responses', async () => {
  const t = fixture(undefined, async url => ({
    data: url.endsWith('/addresses') ? [{ id: 8, name: '原收件人', phone: '13800000001' }] : [{ id: 7, name: '原客户' }]
  }))
  const customerRead = t.page.loadCustomers()
  const addressRead = t.page.pickCustomer({ id: 7 })
  t.app._loginGeneration++
  t.app.globalData.userInfo = { staffId: 9, stationId: 2, role: 'STATION_MANAGER' }
  await Promise.all([customerRead, addressRead])
  assert.deepEqual(t.page.data.customers, [])
  assert.deepEqual(t.page.data.addresses, [])
})

test('failed navigation can retry the destination without submitting the order again', async () => {
  const t = fixture(); await t.page.doCreate(false)
  const switchTab = t.wx.switchTab
  t.wx.switchTab = options => options.fail({ errMsg: 'switchTab:fail' })
  t.dialogs[0].success({ cancel: true }); assert.equal(t.feedback.length, 1)
  t.wx.switchTab = switchTab; t.feedback[0].retry()
  assert.deepEqual(t.wx.__calls.nav, [{ type: 'switchTab', url: '/pages/coordination/index' }])
  assert.equal(t.writes.length, 1)
  const tasks = taskPage(t); tasks.onShow(); assert.equal(tasks.data.activeTab, 'pending')
})

test('reference order, paid status and driver note come from the correct customer and original order', async () => {
  const addresses = [{ id: 8, detail: '东巷 401' }], calls = []
  const t = fixture({ orderId: 99, canLocateDispatch: false }, async url => {
    calls.push(url)
    if (url.endsWith('customerId=51')) return { data: [{ id: 51, name: '李师傅' }] }
    if (url.endsWith('/addresses')) return { data: addresses }
    return { data: [{ orderId: 4, addressId: 8, addressSnapshot: '东巷 401', productId: 9, quantity: 2 }] }
  })
  const p = t.page
  p.setData({ presetCustomerId: 51, customer: null, cartLines: [], products: [{ id: 9, name: '纯净水', effectivePrice: '15.25', salePrice: 20, price: 24 }] })
  await p.loadCustomers(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(p.data.customer.id, 51); assert(calls.includes('/api/manager/order-assist/customers?customerId=51'))
  await p.onRepeatLastOrder()
  assert.equal(p.data.addressId, 8); assert.equal(p.data.totalQty, 2); assert.equal(p.data.quote, null)
  assert.equal(p.data.cartLines[0].priceText, '售价 ¥15.25')
  p.onSpecialNote({ detail: { value: '送前打电话' } })
  p.setData({ selectedMethod: 1, quote: { barrelPurchases: [] } })
  await p.doCreate(false)
  assert.equal(t.writes[0].body.specialNote, '送前打电话'); assert.equal(t.dialogs[0].showCancel, false)
  t.dialogs[0].success({ cancel:true }); assert.equal(t.wx.__calls.nav.length, 0)
})

test('choosing an address manually releases the previous-order reader and ignores its late result', async () => {
  let release
  const t = fixture(undefined, () => new Promise(resolve => { release = resolve }))
  t.page.setData({ step: 2, addresses: [{ id: 8, detail: '东巷' }], cartLines: [] })
  const read = t.page.onRepeatLastOrder()
  t.page.onPickAddress({ currentTarget: { dataset: { id: 8 } } })
  t.page.onChangeAddress()
  assert.equal(t.page.data.repeatLoading, false)
  release({ data: [] })
  await read
  assert.equal(t.page.data.repeatMessage, '')
})

test('returning while a phone order is being placed keeps one write and one result', async () => {
  let release
  const t = fixture(() => new Promise(resolve => { release = resolve }))
  const send = t.page.doCreate(false)
  t.page.onHide()
  t.page.onShow()
  await t.page.onRetryOriginal()
  assert.equal(t.page.data.submitting, true)
  assert.equal(t.writes.length, 1)
  release({ orderId: 99, canLocateDispatch: false })
  await send
  assert.equal(t.dialogs.length, 1)
  assert.equal(t.page.data.submitting, false)
})

test('dialog lifecycle dismissal never acts as the delivery-task choice, even before page onHide', async () => {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
  for (const hidden of [true, false]) {
    const t = fixture(); await t.page.doCreate(false)
    let definition
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../miniapp-delivery/components/BusinessDialog/index.js'), 'utf8'),
      { wx: t.wx, Component: value => { definition = value } })
    const component = { data: { ...definition.data }, setData(patch) { Object.assign(this.data, patch) } }
    for (const [key, fn] of Object.entries(definition.methods)) component[key] = fn.bind(component)
    definition.lifetimes.attached.call(component)
    const shown = component.open(t.dialogs[0])
    if (hidden) definition.pageLifetimes.hide.call(component)
    else component.onCancel()
    await shown
    assert.equal(t.wx.__calls.nav.length, hidden ? 0 : 1)
    assert.equal(t.writes.length, 1)
  }
})

;(async () => {
  for (const t of tests) { await t.run(); console.log('PASS ' + t.name) }
  done(); console.log('AQUAFLOW_SUITE_OK ' + tests.length)
})().catch(error => { done(); console.error(error); process.exitCode = 1 })
