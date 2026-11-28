
'use strict'
// First listing is a UI sequence over the existing APIs, not endpoint integration or a native render test.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path')
const { loadPage, createWx, createApp, armWatchdog, ROOT } = require('./harness')
const { parseWxml, validateConditionalSiblings, renderElements } = require('./wxml-tree')
const done = armWatchdog(), tests = [], test = (name, run) => tests.push({ name, run })
const rel = 'miniapp-delivery/pages/station-mgmt/products/index'
const template = parseWxml(fs.readFileSync(path.join(ROOT, rel + '.wxml'), 'utf8'))
const e = (dataset = {}, value) => ({ currentTarget: { dataset }, detail: { value } })
const copy = value => JSON.parse(JSON.stringify(value))
const unknown = () => Object.assign(Error('simulated lost response'), { requestMayHaveOccurred: true })
function fixture(shared, initial = {}) {
  const wx = shared?.wx || createWx(), app = shared?.app || createApp({ globalData: { isLogin: true,
    userInfo: { staffId: 1, stationId: 11, role: 'STATION_MANAGER' } } })
  const store = shared?.store || {
    row: { id: 9, name: '合成循环桶', spec: '16.8 L', category: 1, status: 1, selected: false,
      enabled: null, quantity: null, pricingConfirmed: null, ownerStationId: null, deposit: 50, price: 12, ...initial },
    receipts: new Map(), events: [], route: 'https://synthetic.invalid', catalogCalls: 0
  }
  const api = {
    getSetupGuide: async () => ({ code: 0, data: { items: [] } }),
    getCatalog: async () => {
      store.catalogCalls++
      if (store.read) return store.read()
      return { code: 0, data: [copy(store.row)] }
    },
    getMySubmissions: async () => ({ code: 0, data: [] }),
    getPresetImages: async () => ({ code: 0, data: [] }),
    selectCatalogProduct: async (id, payload) => {
      store.events.push(['select', id, copy(payload)])
      if (!store.row.selected) Object.assign(store.row, { selected: true, enabled: 0, quantity: 0 })
      return { code: 0, data: { warnings: [] } }
    },
    inboundProducts: async (stationId, items, req) => {
      store.events.push(['inbound', stationId, copy(items), req])
      if (store.inboundBefore) store.inboundBefore()
      assert.equal(store.row.enabled, 0, 'the stock API must never be used to create/publish the row')
      if (!store.receipts.has(req)) {
        store.row.quantity += items[0].quantity
        store.receipts.set(req, { code: 0, data: { status: 'APPLIED', clientRequestId: req, stationId, items: copy(items) } })
      }
      if (store.inboundAfter) return store.inboundAfter(store.receipts.get(req))
      return store.receipts.get(req)
    },
    updateCatalogSetting: async (id, body) => {
      store.events.push(['setting', id, copy(body)])
      assert(store.row.quantity > 0, 'listing requires verified positive real stock')
      Object.assign(store.row, { enabled: body.enabled, salePrice: body.salePrice, pricingConfirmed: 1 })
      if (store.settingAfter) return store.settingAfter()
      return { code: 0, data: { warnings: [] } }
    }
  }
  const page = loadPage(rel + '.js', { wx, app, stubs: {
    'api/station-mgmt': api,
    'config/api': { API: {}, getTransportConfig: () => ({ mode: 'https', baseUrl: store.route }) },
    'utils/request': { get: async () => ({ code: 0, data: [] }) },
    'utils/upload': { uploadDraft: () => 'synthetic-draft', isUploadSessionCurrent: () => true },
    'utils/upload-recovery-page': { wrapUploadRecovery: page => page }
  } })
  page.setData = function (patch, cb) {
    for (const [key, value] of Object.entries(patch)) {
      const keys = key.split('.'); let target = this.data
      for (const part of keys.slice(0, -1)) target = target[part]
      target[keys.at(-1)] = value
    }
    if (cb) cb()
  }
  page.loadPkgRows = async () => {}
  page.setData({ list: [copy(store.row)], stationId: 11, loading: false })
  const open = () => page.onOpenSetting(e({ item: copy(store.row), id: store.row.id }))
  const stock = value => page.onInitialStockInput(e({}, value))
  const price = (value = '13.25') => page.onEditFieldInput(e({ field: 'price' }, value))
  const enable = (value = true) => page.onEditSwitchChange(e({ field: 'enabled' }, value))
  const view = () => renderElements(template, { ...page.data, uploadRecoveryCases: [] }, { includeText: true })
  return { wx, app, store, page, open, stock, price, enable, view }
}
const kinds = t => t.store.events.map(row => row[0])
const kind = (t, name) => t.store.events.filter(row => row[0] === name)
const selected = { selected: true, enabled: 0, quantity: 0, pricingConfirmed: 0 }

test('visible known SKU stays off shelf; one editor exposes the price, separate stock and deliberate listing controls', async () => {
  const t = fixture()
  await t.page.onSelectProduct(e({ id: 9 }))
  assert.deepEqual(t.store.events, [['select', 9, {}]])
  assert.equal(t.page.data.firstListing, true); assert.equal(t.store.row.enabled, 0)
  assert.equal(t.page.data.showEdit, true); assert.equal(t.page.data.productEditorSection, 'pricing')
  assert(t.view().some(n => n.text === '首次上架'))
  assert(t.view().some(n => n.text === '登记初始库存' && n.attrs.bindtap === 'onRecordInitialStock'))
  assert(t.view().some(n => n.attrs.bindchange === 'onEditSwitchChange' && n.attrs['data-field'] === 'enabled'))
  t.price(); await t.page.onSaveEdit()
  assert.deepEqual(kinds(t), ['select'])
  t.enable(); await t.page.onSaveEdit()
  assert.deepEqual(kinds(t), ['select'])
  for (const value of ['', '0', '2.5', '-1', '23oops', '2147483648']) {
    t.stock(value); await t.page.onRecordInitialStock()
  }
  assert.deepEqual(kinds(t), ['select'])
  t.stock('5'); await t.page.onRecordInitialStock()
  assert.deepEqual(kinds(t), ['select', 'inbound'])
  assert.equal(t.store.row.enabled, 0); assert.equal(t.page.data.setting.quantity, 5)
  assert.match(t.page.data.firstListingNotice, /已登记 5/); assert.equal(t.page.data.inboundRecovery, null)
  t.price('0'); await t.page.onSaveEdit(); assert.deepEqual(kinds(t), ['select', 'inbound'])
  t.price(); await t.page.onSaveEdit()
  assert.deepEqual(kinds(t), ['select', 'inbound', 'setting']); assert.equal(t.store.row.enabled, 1)
  assert.equal(kind(t, 'setting')[0][2].salePrice, 13.25)
  assert(!Object.hasOwn(kind(t, 'setting')[0][2], 'quantity')); assert(!Object.hasOwn(kind(t, 'setting')[0][2], 'promotionActive'))
  assert.equal(t.page.data.showEdit, false)
})

test('lost stock reply survives a page restart; original request quantity and key replay, stock increments once', async () => {
  const t = fixture(null, selected); t.open(); t.stock('5')
  t.store.inboundAfter = () => { throw unknown() }
  await t.page.onRecordInitialStock()
  assert.equal(t.store.row.quantity, 5); assert.equal(t.page.data.inboundRecovery.quantity, 5)
  const next = fixture(t); next.open(); next.price(); next.enable(); await next.page.onSaveEdit()
  assert.deepEqual(kinds(next), ['inbound']); assert.equal(next.store.row.enabled, 0)
  next.stock('99'); next.store.inboundAfter = null; await next.page.onRecordInitialStock()
  const calls = kind(next, 'inbound'); assert.equal(calls.length, 2); assert.deepEqual(calls[1], calls[0])
  assert.equal(next.store.row.quantity, 5); assert.equal(next.page.data.inboundRecovery, null)
  await next.page.onSaveEdit()
  assert.deepEqual(kinds(next), ['inbound', 'inbound', 'setting'])
})

test('receipt without a fresh catalog reread remains pending and cannot enable the listing', async () => {
  const t = fixture(null, selected); t.open(); t.stock('5')
  t.store.inboundAfter = receipt => { t.store.read = () => { throw unknown() }; return receipt }
  await t.page.onRecordInitialStock()
  assert.equal(t.store.row.quantity, 5); assert.equal(t.page.data.inboundRecovery.quantity, 5)
  t.price(); t.enable(); await t.page.onSaveEdit(); assert.deepEqual(kinds(t), ['inbound'])
  t.store.read = null; t.store.inboundAfter = null; await t.page.onRecordInitialStock()
  assert.deepEqual(kind(t, 'inbound')[0], kind(t, 'inbound')[1]); assert.equal(t.page.data.setting.quantity, 5)
})

test('freshly discovered stock prevents another initial registration, then confirmed live stock permits listing', async () => {
  const t = fixture(null, selected); t.open(); t.stock('5'); t.store.row.quantity = 8
  await t.page.onRecordInitialStock()
  assert.equal(t.page.data.setting.quantity, 8); assert.deepEqual(kinds(t), [])
  assert(!t.view().some(n => n.text === '登记初始库存'))
  t.price(); t.enable(); await t.page.onSaveEdit(); assert.deepEqual(kinds(t), ['setting'])
})

test('unread or depleted inventory blocks writes even if the local form still showed a positive count', async () => {
  for (const quantity of [null, 0]) {
    const t = fixture(null, { ...selected, quantity: 5 }); t.open(); t.price(); t.enable()
    t.store.row.quantity = quantity; await t.page.onSaveEdit()
    assert.deepEqual(kinds(t), []); assert.match(t.page.data.productSaveError, /核实|确认/)
  }
  const t = fixture(null, { ...selected, quantity: null }); t.open()
  assert(t.view().some(n => n.text === '重新读取库存'))
  t.store.row.quantity = 12; await t.page.onRefreshInitialStock(); assert.equal(t.page.data.setting.quantity, 12)
})

test('backend target or actor change during preflight prevents stock writes', async () => {
  for (const change of [t => t.store.route = 'https://another.invalid', t => t.app.globalData.userInfo.staffId = 2]) {
    const t = fixture(null, selected); t.open(); t.stock('5')
    let release
    t.store.read = () => new Promise(resolve => { release = resolve })
    const pending = t.page.onRecordInitialStock(); change(t); release({ code: 0, data: [copy(t.store.row)] })
    await pending; assert.deepEqual(kinds(t), [])
  }
})

test('same-screen repeated click does not duplicate inventory or falsely claim listing after a lost save reply', async () => {
  const t = fixture(null, selected); t.open(); t.stock('5')
  await Promise.all([t.page.onRecordInitialStock(), t.page.onRecordInitialStock()])
  assert.deepEqual(kinds(t), ['inbound']); assert.equal(t.store.row.quantity, 5)
  t.price(); t.enable(); t.store.settingAfter = () => { throw unknown() }
  await t.page.onSaveEdit()
  assert.equal(t.store.row.enabled, 1); assert.match(t.page.data.productSaveError, /上架结果待核实/)
  assert(!t.wx.__calls.toast.some(o => o.title === '商品已上架'))
  await t.page.onSaveEdit(); assert.deepEqual(kinds(t), ['inbound', 'setting'])
})

test('existing priced SKU keeps quick price; custom items never enter the public initial-stock form', () => {
  const t = fixture(null, { ...selected, enabled: 1, pricingConfirmed: 1, quantity: 12 })
  t.page.onOpenQuickPrice(e({ id: 9 })); assert(t.page.data.quickPrice)
  const own = fixture(null, { ...selected, ownerStationId: 11 }); own.open(); assert.equal(own.page.data.firstListing, false)
})

;(async () => {
  validateConditionalSiblings(template)
  for (const { name, run } of tests) { await run(); console.log('PASS', name) }
  done(); console.log('AQUAFLOW_SUITE_OK', tests.length)
})().catch(err => { done(); console.error(err); process.exitCode = 1 })
