'use strict'
// Actual Page + shared status behavior; memory APIs and bounded WXML projection.
// No native render, SDK, real network or business writes are exercised.
const assert = require('assert'), fs = require('fs'), path = require('path')
const { loadPage, createWx, createApp, armWatchdog, ROOT } = require('./harness')
const { parseWxml, renderElements } = require('./wxml-tree')
const tests = [], test = (name, run) => tests.push({ name, run }), done = armWatchdog()
const pending = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
const response = (statusText = '营业中') => ({ code: 0, data: { stationId: 11,
  stationName: '合成绑定站甲', operatingStatus: 1, statusText, note: '', customerHint: '' } })
const flush = () => new Promise(resolve => setImmediate(resolve))
const tree = parseWxml(fs.readFileSync(path.join(ROOT, 'miniapp-delivery/pages/home/index.wxml'), 'utf8'))
function fixture(read = async () => response(), options = {}) {
  const wx = createWx(), calls = { status: [], lists: [], routes: [], refreshStops: 0 }
  wx.stopPullDownRefresh = () => { calls.refreshStops++ }
  const app = createApp({ _loginGeneration: 1, _allowed: options.allowed !== false,
    canAccessStationBusiness() { return this._allowed },
    isStationManager() { return this.globalData.userInfo.role === 'STATION_MANAGER' }, routeByRole: x => calls.routes.push(x),
    globalData: { isLogin: true, accessToken: 'synthetic-token', userInfo: { staffId: 1,
      stationId: 11, role: 'STATION_MANAGER', bindStatus: 'BOUND', ...options.user } } })
  const api = {}
  for (const method of ['getAssignedToMe', 'getDeliveringOrders', 'getCompletedToday', 'getDeliveredUnpaid', 'getTransferList', 'getPendingOrders']) {
    api[method] = async () => { calls.lists.push(method); return { code: 0, data: (options.rows || {})[method] || [] } }
  }
  delete require.cache[require.resolve(path.join(ROOT, 'miniapp-delivery/behaviors/stationNavbar'))]
  const page = loadPage('miniapp-delivery/pages/home/index.js', { wx, app, stubs: {
    'api/delivery': api,
    'utils/request': { get: url => { calls.status.push(url); return read(url) } },
    'utils/tabbar': { syncTabBar() {} },
    'utils/setup-reminder': { checkSetupReminder: async () => null }
  } })
  page.setData({ isManager: app.globalData.userInfo.role === 'STATION_MANAGER' })
  return { page, wx, app, calls }
}
function view(t) {
  const elements = renderElements(tree, t.page.data, { includeText: true })
  const texts = elements.map(element => element.text)
  assert(!texts.some(text => /当前水站|合成绑定站甲|缓存站名/.test(text)))
  assert(!elements.some(element => /\b(?:home-station-identity|home-role-chip|spring-lane-photo)\b/.test(element.className)))
  return { texts, elements }
}
const work = { id: 24, status: 2, stationId: 11, deliveryStationId: 11, deliveryStaffId: 1,
  addressSnapshot: '花园路八号', items: [] }

for (const role of ['STATION_MANAGER', 'DELIVERY']) {
  test(role + ' opens an empty delivery queue without a station banner or an extra lookup', async () => {
    const t = fixture(undefined, { user: { role, stationName: '缓存站名' } })
    t.wx.setStorageSync('stationName', '缓存站名')
    t.page.onShow()
    await flush()
    const { texts } = view(t)
    assert(texts.includes(role === 'DELIVERY' ? '还没有派给你的单，等站长分配' : '暂无待配送订单'))
    assert.equal(t.page.data.stationStatusText, '营业中')
    assert.deepStrictEqual(t.calls.status, ['/api/stations/11/status'])
    const lists = ['getAssignedToMe', 'getDeliveringOrders', 'getCompletedToday', 'getDeliveredUnpaid', 'getTransferList']
    if (role === 'STATION_MANAGER') lists.push('getPendingOrders')
    assert.deepStrictEqual(t.calls.lists.slice().sort(), lists.sort())
    t.page.onHide()
  })
  test(role + ' can read an accepted delivery before and after an operating-status failure', async () => {
    const reply = pending()
    const t = fixture(() => reply.promise, { user: { role, stationName: '缓存站名' },
      rows: { getDeliveringOrders: [work] } })
    t.page.onShow()
    await flush()
    t.page.switchTab({ currentTarget: { dataset: { tab: 'delivering' } } })
    assert(view(t).texts.includes(work.addressSnapshot))
    reply.resolve({ code: 1 })
    await flush()
    assert(t.page.data.stationStatusError)
    const { texts } = view(t)
    assert(texts.includes(work.addressSnapshot))
    if (role === 'DELIVERY') assert(texts.includes('营业状态暂未读到，已接订单可继续配送。'))
    t.page.onHide()
  })
}

test('refresh retries the current station status once and maintains a banner-free task page', async () => {
  let fail = true
  const t = fixture(async () => {
    if (fail) throw Error('synthetic offline')
    return response('休息中')
  })
  t.page.onShow()
  await flush()
  assert(t.page.data.stationStatusError)
  fail = false
  t.page.onPullDownRefresh()
  await flush()
  assert.equal(t.page.data.stationStatusError, '')
  assert.equal(t.page.data.stationStatusText, '休息中')
  assert.deepStrictEqual(t.calls.status, ['/api/stations/11/status', '/api/stations/11/status'])
  assert.equal(t.calls.refreshStops, 1)
  view(t)
  t.page.onHide()
})

test('an unapproved employee is routed away without reading status or delivery queues', () => {
  const t = fixture(undefined, { user: { stationId: null }, allowed: false })
  t.page.onShow()
  assert.deepStrictEqual(t.calls.routes, [true])
  assert.deepStrictEqual(t.calls.status, [])
  assert.deepStrictEqual(t.calls.lists, [])
})

test('a late response cannot overwrite status after refreshing the current queue', async () => {
  const a = pending(), b = pending()
  const t = fixture(() => t.calls.status.length === 1 ? a.promise : b.promise)
  t.page.onShow()
  t.page.onPullDownRefresh()
  b.resolve(response('休息中'))
  await flush()
  a.resolve(response('旧状态'))
  await flush()
  assert.equal(t.page.data.stationStatusText, '休息中')
  view(t)
  t.page.onHide()
})

for (const field of ['staffId', 'stationId', 'role', 'bindStatus', 'loginGeneration']) {
  test(field + ' change rejects late operating status', async () => {
    const reply = pending(), t = fixture(() => reply.promise)
    t.page.onShow()
    if (field === 'loginGeneration') t.app._loginGeneration++
    else t.app.globalData.userInfo[field] = 'changed'
    reply.resolve(response('旧状态'))
    await flush()
    assert.equal(t.page.data.stationStatusText, '')
    view(t)
    t.page.onHide()
  })
}
for (const leave of ['onHide', 'onUnload']) {
  test(leave + ' ignores late status', async () => {
    const reply = pending(), t = fixture(() => reply.promise)
    t.page.onShow()
    t.page[leave]()
    reply.resolve(response('旧状态'))
    await flush()
    assert.equal(t.page.data.stationStatusText, '')
  })
}
test('renewing a token for the same account preserves its valid status read', async () => {
  const reply = pending(), t = fixture(() => reply.promise)
  t.page.onShow()
  t.app.globalData.accessToken = 'synthetic-renewed'
  reply.resolve(response('休息中'))
  await flush()
  assert.equal(t.page.data.stationStatusText, '休息中')
  view(t)
  t.page.onHide()
})
;(async () => {
  let failed = 0
  for (const t of tests) { try { await t.run(); console.log('PASS ' + t.name) } catch (e) { failed++; console.error('FAIL ' + t.name + ': ' + e.message) } }
  done(); if (failed) process.exitCode = 1; else console.log('AQUAFLOW_SUITE_OK ' + tests.length)
})().catch(e => { done(); console.error(e); process.exitCode = 1 })
