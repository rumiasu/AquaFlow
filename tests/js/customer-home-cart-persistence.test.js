const assert = require('assert'), path = require('path')
const { loadPage, createWx, armWatchdog, ROOT } = require('./harness')
const { STORAGE_KEYS: K } = require('../../miniapp-user/utils/storage-keys')
const done = armWatchdog(30000), tests = []
const test = (name, run) => tests.push({ name, run })
function loadApp(wx) {
  let app
  global.wx = wx; global.getApp = () => app
  global.__wxConfig = { envVersion: 'develop' }
  wx.getDeviceInfo = () => ({ platform: 'devtools' })
  global.App = config => { app = config }
  const filename = path.join(ROOT, 'miniapp-user/app.js')
  delete require.cache[require.resolve(filename)]; require(filename)
  return app
}
function login(t, id) {
  t.app.setLoginInfo('synthetic-access', 'synthetic-refresh', { nickname: 'synthetic' })
  t.wx.setStorageSync(K.CUSTOMER_ID, id)
}
function fixture(options = {}) {
  const wx = createWx(), app = loadApp(wx), t = { wx, app }
  login(t, 7)
  const products = options.products || [{ id: 10, category: 1, price: 20, deposit: 40 }, { id: 11, category: 2, price: 8 }]
  const page = loadPage('miniapp-user/pages/home/index.js', { wx, app, stubs: {
    'api/product': { getStationProducts: async () => ({ code: 0, data: products }) },
    'api/order': { getOrders: options.getOrders || (async () => ({ code: 0, data: [] })), getOrderDetail: async () => ({ code: 0, data: null }) },
    'api/address': { getAddresses: async () => ({ code: 0, data: [] }) },
    'api/barrel': { getBarrelSummary: async () => ({ code: 0, data: {} }), getBarrelSummaryByType: async () => ({ code: 0, data: [] }) },
    'api/station': { getStationStatus: async () => ({ code: 0, data: {} }) },
    'api/payment': { getQuote: async () => ({ code: 0, data: { independentRights: false } }) }
  } })
  page.setData({ isLogin: true, loading: false, catalogState: 'ready', currentStationId: 1, products, cart: app.getCart(1) })
  return Object.assign(t, { page })
}
const change = (page, id, type) => page.onCartQtyChange({ currentTarget: { dataset: { id, type } } })
test('quantity promotions apply at the highest reached product threshold and never pool unrelated products', () => {
  const tiers = [{minQty:10,unitPrice:14.5}, {minQty:20,unitPrice:13}]
  const t = fixture({products:[10,11].map(id => ({id, price:16, effectivePrice:16, category:2, promotionActive:true, promotionTiers:tiers}))})
  for (const [qty, price] of [[6,16],[10,14.5],[19,14.5],[20,13],[9,16]]) {
    t.page.setData({cart:{10:qty,11:4}})
    t.page.refreshDerived(undefined,false)
    const [first, second] = t.page.data.productsView
    assert.equal(Number(first.priceText),price); assert.match(first.tierText,/满10瓶.*满20瓶/)
    assert.equal(first.priceIsPromotional,qty >= 10); assert.equal(second.priceIsPromotional,false)
    assert.equal(Number(t.page.data.total.waterText),qty * price + 4 * 16)
  }
})
test('home pools only participating disposable products and keeps per-product prices and counting units', () => {
  const product = (id, category, group, name, low, lower) => ({id, category, name, effectivePrice:20, promotionActive:true,
    promotionGroupId:group,promotionGroupName:'本站任选',promotionTiers:[{minQty:10,unitPrice:low},{minQty:20,unitPrice:lower}]})
  const t = fixture({products:[product(1,2,'A','一次性桶甲',16,14),product(2,2,'A','一次性桶乙',15,13),
    product(3,2,'B','一次性桶丙',8,6), product(4,1,'A','循环桶',5,4)]})
  for (const [a,b,x,y] of [[5,4,20,20],[6,4,16,15],[12,8,14,13],[5,4,20,20]]) {
    t.page.setData({cart:{1:a,2:b,3:1,4:2}}); t.page.refreshDerived(undefined,false)
    const rows = t.page.data.productsView
    assert.deepStrictEqual(rows.map(p => Number(p.priceText)),[x,y,20,20])
    assert.match(rows[0].tierText,/满10桶/); assert.equal(rows[3].tierText,'')
    assert.equal(Number(t.page.data.total.waterText),a*x + b*y + 60)
  }
  t.page.data.products[1].name = '箱装水'
  t.page.refreshDerived(undefined,false)
  assert.match(t.page.data.productsView[0].tierText,/满10件 ¥16\/桶/)
  assert.match(t.page.data.productsView[1].tierText,/满10件 ¥15\/箱/)
})
function restart(t) { const app = loadApp(t.wx); app.onLaunch(); return app }

test('home mixed ticket link works without a single-ticket offer and rejects a different station', () => {
  const t = fixture({products:[{id:10,category:1,ticketEnabled:0,hasTicketPackages:false,promotionGroupId:'A',
    promotionTiers:[{minQty:10,unitPrice:16}],effectivePrice:20}]})
  t.page.refreshDerived(undefined,false)
  const e = { currentTarget:{dataset:{id:10}} }
  assert.equal(t.page.data.productsView[0].canBrowseTickets,true)
  t.page.onProductTickets(e)
  assert.equal(t.wx.__calls.nav[0].url,'/pages/ticket/index?stationId=1&purchase=1&productId=10')
  t.wx.setStorageSync('selectedStation',{id:2})
  t.page.onProductTickets(e); assert.equal(t.wx.__calls.nav.length,1)
})

test('station promotion uses the loaded retail price and links to that exact product without changing the cart', () => {
  const t = fixture({products:[{id:10,price:20}, {id:11,category:1,name:'测试桶',promotionActive:true,effectivePrice:13.5,price:13.5}]})
  const jumps = []
  t.wx.pageScrollTo = options => jumps.push(options.selector)
  t.page.refreshDerived(undefined, false)
  assert.equal(t.page.data.featuredPromotion.priceText, t.page.data.productsView[1].priceText)
  t.page.onFindPromotion()
  assert.deepEqual(jumps,['#catalog-product-11']); assert.deepEqual(t.app.getCart(1),{})
  t.page.setData({ products:[{id:11,price:20,effectivePrice:20,promotionActive:false}] })
  t.page.refreshDerived(undefined,false); t.page.onFindPromotion()
  assert.equal(t.page.data.featuredPromotion,null); assert.equal(jumps.length,1)
})

test('add survives immediate cold restart without an onHide callback', () => {
  const t = fixture(); change(t.page, 10, 'add')
  assert.equal(t.page.data.total.count, 1); assert.deepStrictEqual(restart(t).getCart(1), { 10: 1 })
})
test('minus survives immediate cold restart', () => {
  const t = fixture(); t.app.setCartQty(1, 10, 3); change(t.page, 10, 'minus')
  assert.deepStrictEqual(restart(t).getCart(1), { 10: 2 })
})
test('removing the last selected unit cannot reappear after restart', () => {
  const t = fixture(); t.app.setCartQty(1, 10, 1); change(t.page, 10, 'minus')
  assert.equal(t.page.data.total.count, 0); assert.deepStrictEqual(restart(t).getCart(1), {})
})
test('buy again opens real confirmation by original order ID without replacing or adding to the saved cart', () => {
  const t = fixture(); t.app.setCartQty(1, 11, 4)
  t.page.setData({ againOrder: { id: 81, items: [{ productId: 10, quantity: 2 }, { productId: 99, quantity: 9 }] } })
  t.page.onAgainTap()
  assert.deepStrictEqual(t.wx.__calls.nav, [{ type: 'navigateTo', url: '/pages/order/create?reorderId=81&stationId=1' }])
  assert.deepStrictEqual(restart(t).getCart(1), { 11: 4 })
})
test('buy again ignores an absent original identity and suppresses taps while navigation is unresolved', () => {
  const t = fixture(); t.page.setData({ againOrder: { items: [{ productId: 10, quantity: 2 }] } })
  t.page.onAgainTap(); assert.equal(t.wx.__calls.nav.length, 0)
  const pending = []; t.wx.navigateTo = o => pending.push(o)
  t.page.setData({ againOrder: { id: 81 } }); t.page.onAgainTap(); t.page.onAgainTap()
  assert.equal(pending.length, 1)
  pending[0].fail(); pending[0].complete()
  assert.ok(t.wx.__calls.toast.some(o => o.title.includes('失败')))
  t.page.onAgainTap(); assert.equal(pending.length, 2)
})

test('shop buy-now handoff persists during loadData before backgrounding', async () => {
  const t = fixture(); t.page._pendingProductId = 10; await t.page.loadData()
  assert.equal(t.page._pendingProductId, null); assert.deepStrictEqual(restart(t).getCart(1), { 10: 1 })
})
test('unavailable buy-now handoff never adds an absent product', async () => {
  const t = fixture(); t.page._pendingProductId = 99; await t.page.loadData()
  assert.deepStrictEqual(restart(t).getCart(1), {})
})
test('a failed save keeps the latest visible and in-memory selection and the prior stored draft', () => {
  const t = fixture(); t.app.setCartQty(1, 10, 2)
  const original = t.wx.setStorageSync
  t.wx.setStorageSync = (key, value) => { if (key.startsWith(K.CART_PREFIX)) throw new Error('synthetic quota'); original(key, value) }
  change(t.page, 10, 'add')
  assert.equal(t.page.data.cart[10], 3); assert.equal(t.app.getCart(1)[10], 3)
  assert.equal(t.wx.getStorageSync(K.CART_PREFIX + '7').stations['1']['10'], 2)
})
test('different stations retain their own latest selections on restart', () => {
  const t = fixture(); change(t.page, 10, 'add'); t.page.setData({ currentStationId: 2, cart: t.app.getCart(2) }); t.page.refreshDerived(undefined, false)
  change(t.page, 11, 'add'); change(t.page, 11, 'add')
  const cold = restart(t); assert.deepStrictEqual(cold.getCart(1), { 10: 1 }); assert.deepStrictEqual(cold.getCart(2), { 11: 2 })
})
test('new customer cannot inherit the old home selection and the returning customer restores theirs', () => {
  const t = fixture(); change(t.page, 10, 'add'); login(t, 8)
  assert.deepStrictEqual(t.app.getCart(1), {}); login(t, 7); assert.deepStrictEqual(t.app.getCart(1), { 10: 1 })
})
test('persisted selection contains IDs and quantities and excludes prices and rights', () => {
  const t = fixture(); change(t.page, 10, 'add')
  assert.deepStrictEqual(t.wx.getStorageSync(K.CART_PREFIX + '7'), { version: 1, owner: '7', stations: { 1: { 10: 1 } } })
})
test('restored quantities use current product prices rather than saved historical amounts', async () => {
  const t = fixture(); change(t.page, 10, 'add'); const cold = restart(t)
  global.getApp = () => cold
  t.page.setData({ products: [{ id: 10, category: 2, price: 27 }], cart: cold.getCart(1) })
  await t.page.refreshDerived(); assert.equal(t.page.data.total.waterText, '27')
})
test('guest home offers no selectable product list or cart migration', () => {
  const t = fixture(); change(t.page, 10, 'add'); t.app.clearLoginInfo(); t.page.onShow()
  assert.equal(t.page.data.state, 'guest'); assert.deepStrictEqual(t.page.data.products, [])
  assert.deepStrictEqual(t.app.getCart(1), {}); login(t, 8); assert.deepStrictEqual(t.app.getCart(1), {})
})
test('late home load cannot apply buy-now handoff after customer changes', async () => {
  let resolve; const waiting = new Promise(r => { resolve = r })
  const t = fixture({ getOrders: () => waiting }); t.page._pendingProductId = 10
  const initial = t.page.loadData(); login(t, 8); resolve({ code: 0, data: [] }); await initial
  assert.deepStrictEqual(t.app.getCart(1), {}); assert.ok(!t.wx.getStorageSync(K.CART_PREFIX + '8'))
})
test('poster failure preserves current product identity, zero price and saved selection', () => {
  const fs = require('fs'), { parseWxml, renderElements } = require('./wxml-tree')
  const t = fixture(); change(t.page, 10, 'add')
  const before = JSON.stringify({ cart: t.page.data.cart, total: t.page.data.total })
  t.page.onPosterArtError(); t.page.onPosterProductImageError()
  assert.equal(JSON.stringify({ cart: t.page.data.cart, total: t.page.data.total }), before)
  const tree = parseWxml(fs.readFileSync(path.join(ROOT, 'miniapp-user/pages/home/index.wxml'), 'utf8'))
  const poster = tree.children.find(n => n.tag === 'template' && n.attrs.name === 'station-product-poster')
  const nodes = renderElements(poster, { artFailed: t.page.data.posterArtFailed,
    productImageFailed: t.page.data.posterProductImageFailed,
    product: { name: '当前目录商品', spec: '12L', priceText: '0.00', quantityUnit: '桶', imageUrl: '/bad.jpg' }
  }, { includeText: true })
  assert.ok(!nodes.some(n => n.className === 'poster-art-image'))
  assert.ok(nodes.some(n => n.className === 'poster-fallback-icon'))
  assert.ok(nodes.some(n => n.text.includes('新增押金在确认页核算')))
  // The scene no longer duplicates the SKU; verify the real product row instead.
  const find = node => (node.attrs && node.attrs.class === 'prod') ? node : (node.children || []).map(find).find(Boolean)
  const row = find(tree); assert.ok(row)
  const attrs = { ...row.attrs }; delete attrs['wx:for']; delete attrs['wx:key']
  const item = { id: 10, name: '当前目录商品', spec: '12L', priceText: '0.00', quantityUnit: '桶', imageUrl: '/bad.jpg', qtyDraft: 1 }
  const product = renderElements({ tag: '#root', children: [{ ...row, attrs }] }, { item, loading: false, catalogState: 'ready' }, { includeText: true })
  assert.ok(product.some(n => n.tag === 'image' && n.attrs.src === '{{item.imageUrl}}'))
  assert.ok(product.some(n => n.text === '当前目录商品'))
  assert.ok(product.some(n => n.text === '¥0.00'))
})

test('fresh product load permits retrying the current product photo after an earlier failure', async () => {
  const t = fixture(); t.page.onPosterProductImageError(); await t.page.loadData()
  assert.equal(t.page.data.posterProductImageFailed, false)
})
;(async () => {
  let passed = 0, failed = 0
  for (const t of tests) {
    try { await t.run(); passed++; console.log('PASS ' + t.name) }
    catch (e) { failed++; console.error('FAIL ' + t.name + ' [' + e.name + ']') }
  }
  console.log(`customer home cart persistence: ${passed} passed, ${failed} failed`)
  if (failed) process.exitCode = 1; else console.log('AQUAFLOW_SUITE_OK ' + passed)
})().catch(() => { process.exitCode = 1 }).finally(done)
