const { showBusinessModal } = require('../../../utils/business-dialog')
const navigation = require('../../../utils/navigation')
const { retailOffer, promotionGroupCounts } = require('../../../utils/quantity-promotion')
const { itemUnit } = require('../../../utils/order-item-view')
// ⚠️ 直接用 utils/request，不引 api/station-mgmt.js 与 config/api.js：
// 那两个文件正被另一个工作流（商品图片库）改动，共用会让两边未提交的改动纠缠在一起。
// 路径常量写在本文件里，理由同上。
const { get, post } = require('../../../utils/request')

const ASSIST = '/api/manager/order-assist'
const PRODUCTS_PATH = '/api/products/sale-by-station'
// 建单复用顾客端同一个端点：它本来就支持员工代客下单，且已带
// 「客户确属本水站」「地址必须属于该客户」两道护栏。**不要再另写建单端点。**
const ORDER_CREATE_PATH = '/api/orders/create'
// 来源：1电话 / 2微信 / 3小程序。站长代录属于"电话叫水"这一类，固定 1。
const SOURCE_PHONE = 1
function ownerKey() {
  const app = getApp(), u = app.globalData.userInfo || {}
  return JSON.stringify([app._loginGeneration || 0, u.staffId || u.id, u.role, u.stationId])
}
function requestActor() {
  const u = getApp().globalData.userInfo || {}
  return [u.staffId || u.id || '', u.stationId || '', u.role || ''].join(':')
}
function requestStorageKey() { return 'staffOrderRequest.v1:' + requestActor() }
function validOriginal(body, station) {
  const positive = n => Number.isSafeInteger(n) && n > 0
  return body && positive(body.customerId) && positive(body.addressId) && body.stationId === station
    && [1, 2, 3].includes(body.paymentMethod) && typeof body.idempotencyKey === 'string' && body.idempotencyKey.length <= 64 && !!body.idempotencyKey.trim()
    && Array.isArray(body.items) && body.items.length > 0 && body.items.every(i => i && positive(i.productId) && positive(i.quantity))
}
// Show this quantity's published price. A missing station price needs a fresh quote.
function catalogPrice(product, quantity = 1, counts) {
  if (!product || product.effectivePrice == null) return null
  const value = retailOffer(product, quantity, counts).displayPrice
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const text = String(value).trim()
  return /^\d+(?:\.\d{1,2})?$/.test(text) && Number.isFinite(Number(text)) ? text : null
}
function priceLabel(price) { return price == null ? '售价待核实' : '售价 ¥' + price }
function productOptionsOf(products) {
  return products.map(p => {
    const price = catalogPrice(p)
    return { id: p.id, name: p.name, spec: p.spec, priceText: priceLabel(price), image: p.imageUrl,
      disabled: !Number.isSafeInteger(Number(p.id)) || Number(p.id) <= 0 }
  })
}
function selectedProduct(products, id) {
  if (id === '' || id === null || id === undefined) return null
  return products.find(p => String(p.id) === String(id)) || null
}
function cartPreview(catalog, lines, selectedId) {
  const quantities = new Map(lines.map(line => [String(line.productId), line.quantity]))
  const counts = promotionGroupCounts(catalog, p => quantities.get(String(p.id)), true)
  const products = catalog.map(p => {
    const selectedQty = quantities.get(String(p.id)) || 0
    const grouped = !!p.promotionGroupId && Number(p.category) === 2
    const group = grouped && counts.get(String(p.promotionGroupId))
    return { ...p, quantityUnit: itemUnit(p), selectedQty, groupQty: group ? group.quantity : 0, groupUnit: group ? group.unit : '',
      groupProgress: retailOffer(p, selectedQty, counts).groupProgress }
  })
  const cartLines = lines.map(line => {
    const p = selectedProduct(products, line.productId), price = catalogPrice(p, line.quantity, counts)
    return { ...line, price, priceText: priceLabel(price), groupProgress: p ? p.groupProgress : '' }
  })
  return { products, cartLines, activeProduct: activeChoice(products, selectedId) }
}
function activeChoice(products, id) {
  const p = selectedProduct(products, id)
  if (!p || !p.promotionGroupId || Number(p.category) !== 2) return p
  return { ...p, peers: products.filter(other => other.id !== p.id && other.promotionGroupId === p.promotionGroupId)
    .map(row => ({ id: row.id, name: row.name, spec: row.spec || '' })) }
}

/**
 * 代客下单（站长）：电话/口头订单当场录进系统。规格见 docs/design/20 §5。
 *
 * ⚠️ 为什么必须有这个页面（不是"锦上添花"）：
 *   本项目的核心资产是**桶账真实** —— 所有桶的流动都过 BarrelLedgerService。
 *   一旦站长在电话里接了单却不录进系统，这批桶的流动就不入库：顾客端看不到、
 *   桶账不更新、对账不平。**这个页面是那个前提的唯一支柱。**
 *
 * ⚠️ 三条口径，改这个页面时必须守住：
 *   1. **金额一律由服务端算**（/api/manager/order-assist/quote 与建单共用同一个实现），
 *      前端只展示并核验明细一致性，不承担定价。
 *   2. **支付方式的选项与文案由服务端下发**（quote 返回的 methods / defaultMethod），
 *      前端禁止自带 1/2/3 映射表 —— 历史上两端各写一套，导致新客下单 100% 失败。
 *   3. 缺货（needConfirm）必须让站长明确确认后才带 confirmShortage 重提；
 *      重提时**复用同一个幂等键**，避免"第一次其实建成功了、重试又建一单"。
 */
const appearance = require('../../../utils/spring-appearance')

Page({
  data: {
    stationId: null,
    // 1 选客户 → 2 选地址 → 3 选商品并试算
    step: 1,
    // [2026-09-30 F-26] 从**客户详情页**「用他下单」带进来的客户 id（`?customerId=`）。
    // 产品裁定：代客下单入口做进客户里、不再单独拎一张卡 ⇒ 站长是在某个客户页上点的，
    // 不该再让他回第 1 步搜一遍。`presetApplied` 保证**只应用一次**：站长手动返回第 1 步
    // 改选别的客户时，不能被反复拽回原来那个。
    presetCustomerId: null,
    presetApplied: false,
    keyword: '',
    customers: [],
    customer: null,
    addresses: [],
    addressId: null,
    addressText: '', specialNote: '', repeatLoading: false, repeatMessage: '',
    products: [],
    productOptions: [], selectedProductId: '', activeProduct: null,
    cartLines: [],
    totalQty: 0,
    methods: [],
    selectedMethod: null,
    quote: null,
    barrelPurchaseConfirmed: false,
    loading: true, customerError: '', productError: '', addressError: '', stationError: '', productsLoading: false, addressesLoading: false,
    quoting: false,
    submitting: false,
    unknownOrder: false, orderRecoveryError: '', orderRecoverySummary: ''
  },

  /**
   * [2026-09-30 F-26] 只认 `?customerId=` —— 那是**客户详情页**「用他下单」的入参。
   * 其它入参一律忽略（本页没有别的入口传参，别在这里顺手扩参）。
   */
  onLoad(options) {
    const raw = options && options.customerId
    const id = raw ? Number(raw) : NaN
    if (Number.isFinite(id) && id > 0) {
      this.setData({ presetCustomerId: id })
    }
  },

  onShow() {
    appearance.show(this)
    this._hidden = false
    const app = getApp()
    if (!app.canAccessStationBusiness()) {
      app.routeByRole(true)
      return
    }
    const user = app.globalData.userInfo || {}, stationId = user.stationId
    const owner = ownerKey()
    if (!stationId) {
      this.setData({ loading: false, stationError: '所属水站尚未核实，请返回客户列表后重新进入' })
      wx.showToast({ title: '未识别到所属水站', icon: 'none' })
      return
    }
    if (this._pageOwner && requestActor() !== this._requestActor && this._originalOrderRequest) {
      this._quoteSeq = (this._quoteSeq || 0) + 1
      this.setData({ stationError: '办理身份已变化，请返回原身份核对原下单请求。', unknownOrder: true,
        customers: [], customer: null, addresses: [], addressId: null, addressText: '', specialNote: '', repeatLoading: false, repeatMessage: '', cartLines: [], quote: null,
        orderRecoverySummary: '' })
      return
    }
    if (this._pageOwner && owner !== this._pageOwner) {
      this._quoteSeq = (this._quoteSeq || 0) + 1
      this.setData({ step: 1, customers: [], customer: null, addresses: [], addressId: null, addressText: '', specialNote: '', repeatLoading: false, repeatMessage: '', products: [], productOptions: [], selectedProductId: '', activeProduct: null, cartLines: [], totalQty: 0, quote: null, methods: [], selectedMethod: null, presetApplied: true })
    }
    this._pageOwner = owner
    this.setData({ stationId, stationError: '' })
    if (this.data.submitting) return
    this.restoreOriginalOrder()
    if (this.data.unknownOrder) { this.setData({ loading: false, productsLoading: false }); return }
    this.loadCustomers()
    this.loadProducts()
    if (this.data.step === 2 && this.data.customer && !this.data.addresses.length) this.onRetryAddresses()
  },

  onRetryCustomers() { return this.loadCustomers() },
  onRetryProducts() { return this.loadProducts() },
  onRetryAddresses() { if (this.data.customer) return this.pickCustomer(this.data.customer) },
  onBackCustomers() { wx.navigateBack({ delta: 1 }) },

  async loadCustomers() {
    const seq = this._customersSeq = (this._customersSeq || 0) + 1
    const owner = ownerKey(), current = () => seq === this._customersSeq && owner === ownerKey()
    this.setData({ loading: true, customerError: '' })
    try {
      const preset = !this.data.presetApplied && this.data.presetCustomerId
      const kw = preset ? '?customerId=' + preset : (this.data.keyword ? '?keyword=' + encodeURIComponent(this.data.keyword) : '')
      const res = await get(ASSIST + '/customers' + kw)
      if (!current()) return
      if (!Array.isArray(res.data)) throw new Error('客户资料尚未读取')
      this.setData({ customers: res.data })
      this.applyPresetCustomer()
    } catch (err) {
      if (!current()) return
      this.setData({ customerError: '客户列表尚未读取，请重试' })
      wx.showToast({ title: err.message || '客户加载失败', icon: 'none' })
    } finally {
      if (current()) this.setData({ loading: false })
    }
  },

  async loadProducts() {
    const seq = this._productsSeq = (this._productsSeq || 0) + 1
    const owner = ownerKey(), current = () => seq === this._productsSeq && owner === ownerKey()
    this.setData({ productsLoading: true, productError: '' })
    try {
      const res = await get(PRODUCTS_PATH + '?stationId=' + this.data.stationId)
      if (!current()) return
      if (!Array.isArray(res.data)) throw new Error('商品资料尚未读取')
      const products = res.data
      const first = products.find(p => Number.isSafeInteger(Number(p.id)) && Number(p.id) > 0)
      const previous = selectedProduct(products, this.data.selectedProductId)
      const active = previous && Number.isSafeInteger(Number(previous.id)) && Number(previous.id) > 0 ? previous : (first || null)
      const preview = cartPreview(products, this.data.cartLines, active && active.id)
      const cartLines = preview.cartLines
      const priceChanged = cartLines.some((line, i) => line.price !== this.data.cartLines[i].price)
      if (priceChanged) this._quoteSeq = (this._quoteSeq || 0) + 1
      this.setData({ ...preview, productOptions: productOptionsOf(products),
        selectedProductId: active ? active.id : '',
        ...(priceChanged ? { quote: null, quoting: false } : {}) })
    } catch (err) {
      if (!current()) return
      this.setData({ productError: '商品列表尚未读取，请重试后选择商品' })
      wx.showToast({ title: err.message || '商品加载失败', icon: 'none' })
    } finally { if (current()) this.setData({ productsLoading: false }) }
  },

  onSelectProduct(e) {
    if (this.data.submitting || this.data.unknownOrder || this.data.stationError || this.data.productError || this.data.productsLoading
      || (this._pageOwner && this._pageOwner !== ownerKey())) return
    const id = (e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || (e.detail && e.detail.id)
    const product = activeChoice(this.data.products, id)
    if (!product || !Number.isSafeInteger(Number(product.id)) || Number(product.id) <= 0) return
    this.setData({ selectedProductId: product.id, activeProduct: product })
  },

  onKeyword(e) {
    this.setData({ keyword: e.detail.value })
  },

  onSearch() {
    this.loadCustomers()
  },

  async onPickCustomer(e) {
    if (this.data.submitting || this.data.unknownOrder) return
    const id = Number(e.currentTarget.dataset.id)
    const customer = this.data.customers.find(c => c.id === id)
    if (!customer) return
    this.pickCustomer(customer)
  },

  onHide() {
    appearance.hide(this)
    this._hidden = true
    if (this.data.repeatLoading) this.setData({ repeatLoading: false })
    this._quoteSeq = (this._quoteSeq || 0) + 1
    if (this._shortageConfirmation) this.finishShortageConfirmation(this._shortageConfirmation, false)
  },
  onUnload() { appearance.hide(this); this.onHide() },
  restoreOriginalOrder() {
    try {
      const saved = wx.getStorageSync(requestStorageKey())
      if (saved == null || saved === '') return
      if (saved.version !== 1 || saved.actor !== requestActor() || !validOriginal(saved.body, this.data.stationId)) throw Error('原下单凭据不完整，请联系本站核对原订单，暂不发送新单')
      this._originalOrderRequest = JSON.parse(JSON.stringify(saved.body)); this._requestActor = saved.actor
      this.idempotencyKey = saved.body.idempotencyKey
      this.setData({ unknownOrder: true, orderRecoveryError: '上次下单结果待核实，请重试原订单，勿重复下单。', orderRecoverySummary: this.originalOrderSummary(saved.body) })
    } catch (error) { this.setData({ unknownOrder: true, orderRecoveryError: error.message || '原下单凭据未读取，请重试核对' }) }
  },
  originalOrderSummary(body) { return '客户 #' + body.customerId + '；' + body.items.map(i => '商品 #' + i.productId + ' ×' + i.quantity).join('；') },
  persistOriginalOrder(body) {
    if (!validOriginal(body, this.data.stationId)) throw Error('原下单内容未能完整核实，本次尚未发送')
    const key = requestStorageKey(), actor = requestActor(), old = wx.getStorageSync(key)
    if (old != null && old !== '' && (old.version !== 1 || old.actor !== actor || JSON.stringify(old.body) !== JSON.stringify(body))) {
      if (old.version === 1 && old.actor === actor && validOriginal(old.body, this.data.stationId)) {
        this._originalOrderRequest = JSON.parse(JSON.stringify(old.body)); this.idempotencyKey = old.body.idempotencyKey; this._requestActor = actor
        this.setData({ unknownOrder: true, orderRecoverySummary: this.originalOrderSummary(old.body) })
      } else this._originalOrderRequest = null
      throw Error('本身份还有一笔原提交待核实，暂不发送新的订单')
    }
    const saved = { version: 1, actor, body: JSON.parse(JSON.stringify(body)) }
    wx.setStorageSync(key, saved)
    if (JSON.stringify(wx.getStorageSync(key)) !== JSON.stringify(saved)) throw Error('原下单凭据未能完整保存，请重试；本次尚未发送')
    this._requestActor = actor
    this.setData({ orderRecoverySummary: this.originalOrderSummary(body) })
  },
  clearOriginalOrderStorage() {
    try {
      const key = requestStorageKey()
      wx.removeStorageSync(key)
      const retained = wx.getStorageSync(key)
      return retained == null || retained === ''
    } catch (_) {
      return false
    }
  },

  /**
   * [2026-09-30 F-26] 把「带客户进来」落到第 2 步。
   *
   * <p>只在**第一次**成功后应用（`presetApplied`），否则站长手动返回第 1 步改客户时会被拽回来。
   * 带进来的客户不在名单里（不属于本站 / 已被删）时**明确告知**并停在第一步 —— 静默停在第一步
   * 会让人以为"点了没反应"（本仓对"点击静默无反应"有过多次事故记录）。</p>
   */
  applyPresetCustomer() {
    if (this.data.presetApplied || !this.data.presetCustomerId) return
    const c = this.data.customers.find(x => x.id === this.data.presetCustomerId)
    this.setData({ presetApplied: true })
    if (!c) {
      this.setData({ customerError: '本站暂时查不到这位客户，可以按姓名或电话查找。' })
      return
    }
    this.pickCustomer(c)
  },

  /** 选定客户后的公共流程（列表点选与「带客户进来」共用，别再写第二份）。 */
  async pickCustomer(customer) {
    this._quoteSeq = (this._quoteSeq || 0) + 1
    const changedCustomer = this.data.customer && String(this.data.customer.id) !== String(customer.id)
    const seq = this._addressesSeq = (this._addressesSeq || 0) + 1
    const owner = ownerKey(), current = () => seq === this._addressesSeq && owner === ownerKey()
    // 换客户要清空下游选择：地址与报价都是"跟着客户走"的
    this.setData({
      customer, addressError: '', addressesLoading: true,
      step: 2,
      addresses: [],
      addressId: null,
      addressText: '',
      quote: null,
      methods: [],
      selectedMethod: null, quoting: false,
      repeatLoading: false, repeatMessage: '',
      ...(changedCustomer ? { specialNote: '', totalQty: 0, ...cartPreview(this.data.products, [], this.data.selectedProductId) } : {})
    })
    try {
      const res = await get(ASSIST + '/customers/' + customer.id + '/addresses')
      if (!current() || !this.data.customer || this.data.customer.id !== customer.id) return
      if (!Array.isArray(res.data)) throw new Error('收货地址尚未读取')
      const addresses = res.data
      this.setData({ addresses })
    } catch (err) {
      if (!current()) return
      this.setData({ addressError: '该客户的收货地址尚未读取，请重试' })
      wx.showToast({ title: err.message || '地址加载失败', icon: 'none' })
    } finally { if (current()) this.setData({ addressesLoading: false }) }
  },

  onPickAddress(e) {
    if (this.data.submitting || this.data.unknownOrder) return
    const id = Number(e.currentTarget.dataset.id)
    const addr = this.data.addresses.find(a => Number(a.id) === id)
    if (!addr) return
    // 摘要里要显示"送到哪"：wxml 里不做字符串拼接，统一在这里拼好
    const addressText = addr
      ? ((addr.name || '') + ' ' + (addr.phone || '') + ' ' + (addr.detail || '')).trim()
      : ''
    this._quoteSeq = (this._quoteSeq || 0) + 1
    this.setData({ addressId: id, addressText, step: 3, quote: null, quoting: false, repeatLoading: false })
  },

  onBackStep() {
    if (this.data.submitting || this.data.unknownOrder) return
    this._quoteSeq = (this._quoteSeq || 0) + 1
    const step = Math.max(1, this.data.step - 1)
    this.setData({ step, quote: null, quoting: false, repeatLoading: false })
  },

  onChangeCustomer() {
    if (this.data.submitting || this.data.unknownOrder) return
    this._quoteSeq = (this._quoteSeq || 0) + 1
    this.setData({ step: 1, quote: null, quoting: false, repeatLoading: false, repeatMessage: '' })
    this.loadCustomers()
  },

  onChangeAddress() {
    if (this.data.submitting || this.data.unknownOrder) return
    this._quoteSeq = (this._quoteSeq || 0) + 1
    this.setData({ step: 2, quote: null, quoting: false, repeatLoading: false })
  },

  onSpecialNote(e) {
    if (!this.data.submitting && !this.data.unknownOrder) this.setData({ specialNote: e.detail.value })
  },

  async onRepeatLastOrder() {
    const { customer, stationId, step, cartLines } = this.data
    if (step !== 2 || !customer || this.data.repeatLoading || this.data.productsLoading || this.data.productError
        || this.data.addressesLoading || this.data.addressError || cartLines.length || this.data.unknownOrder) return
    const owner = ownerKey(), version = this._quoteSeq, addressesSeq = this._addressesSeq
    const current = () => !this._hidden && owner === ownerKey() && version === this._quoteSeq
      && addressesSeq === this._addressesSeq && this.data.step === 2 && this.data.customer === customer
      && this.data.stationId === stationId && !this.data.cartLines.length && !this.data.unknownOrder
    this.setData({ repeatLoading: true, repeatMessage: '' })
    try {
      const result = await get(ASSIST + '/customers/' + customer.id + '/last-order')
      if (!current()) return
      const rows = result.data
      if (!Array.isArray(rows)) throw Error('上次订单暂未读到，请重试。')
      if (!rows.length) { this.setData({ repeatMessage: '还没有在本站送达的订单。请选择地址和商品。' }); return }
      const first = rows[0], quantities = new Map()
      for (const row of rows) {
        const productId = Number(row.productId), qty = Number(row.quantity)
        if (row.orderId !== first.orderId || !Number.isSafeInteger(qty) || qty < 1 || !Number.isSafeInteger(productId) || productId < 1)
          throw Error('上次订单的商品尚未核实，请手动选货。')
        quantities.set(productId, (quantities.get(productId) || 0) + qty)
      }
      const missing = [], lines = []
      for (const [id, quantity] of quantities) {
        const p = selectedProduct(this.data.products, id)
        if (!p) { missing.push(rows.find(r => Number(r.productId) === id).productName || ('商品 #' + id)); continue }
        lines.push({ productId: id, name: p.name, quantity })
      }
      const addr = this.data.addresses.find(a => Number(a.id) === Number(first.addressId)
        && first.addressSnapshot && a.detail === first.addressSnapshot)
      this.setData({ ...cartPreview(this.data.products, lines, this.data.selectedProductId),
        totalQty: lines.reduce((sum, line) => sum + line.quantity, 0), repeatLoading: false, quote: null,
        repeatMessage: [missing.length ? '这次需重选：' + missing.join('、') : '', !addr ? '请核对这次送达的地址。' : ''].filter(Boolean).join(' ') })
      if (addr) this.onPickAddress({ currentTarget: { dataset: { id: addr.id } } })
    } catch (error) {
      if (current()) this.setData({ repeatMessage: error.message || '上次订单暂未读到，请重试。' })
    } finally {
      if (current()) this.setData({ repeatLoading: false })
    }
  },

  /** 购物车加减。数量 0 即从车里移除（不留 0 行，避免提交空明细）。 */
  onQty(e) {
    if (this.data.submitting || this.data.unknownOrder || this.data.stationError || this.data.productError || this.data.productsLoading
      || (this._pageOwner && this._pageOwner !== ownerKey())) return
    const id = Number(e.currentTarget.dataset.id)
    const delta = Number(e.currentTarget.dataset.delta)
    if (!Number.isSafeInteger(id) || id <= 0 || ![-1, 1].includes(delta)) return
    this.mutateCart(id, delta)
  },

  onChooseTier(e) {
    const { activeProduct: product, submitting, unknownOrder, productError, stationError, productsLoading } = this.data
    if (!product || submitting || unknownOrder || productError || stationError || productsLoading
      || (this._pageOwner && this._pageOwner !== ownerKey())) return
    const { id, quantity } = e.currentTarget.dataset
    const target = Number(quantity)
    if (String(id) !== String(product.id) || !Number.isSafeInteger(target) || target < 2
      || !(product.promotionTiers || []).some(t => Number(t.minQty) === target)) return
    if (product.promotionGroupId && Number(product.category) !== 2) return
    const delta = target - (product.promotionGroupId ? product.groupQty : product.selectedQty)
    if (product.promotionGroupId && delta <= 0) return
    if (product.maxPerOrder > 0 && product.selectedQty + delta > product.maxPerOrder) {
      wx.showToast({ title: '超过本款限购，请选其他活动商品', icon: 'none' })
      return
    }
    if (delta) this.mutateCart(Number(id), delta)
  },

  mutateCart(productId, delta) {
    const products = this.data.products
    const p = products.find(x => String(x.id) === String(productId))
    if (!p) return
    const line = this.data.cartLines.find(l => l.productId === productId)
    const current = line ? line.quantity : 0
    const next = current + delta

    let cartLines = this.data.cartLines.filter(l => l.productId !== productId)
    if (next > 0) {
      cartLines.push({
        productId,
        name: p.name,
        // 价格只用于**展示**参考，最终金额一律以服务端试算/建单为准
        quantity: next
      })
    }
    const totalQty = cartLines.reduce((s, l) => s + l.quantity, 0)
    // 数量一变，之前的报价就失效了 —— 宁可让站长重新试算，也不要展示过期金额
    this._quoteSeq = (this._quoteSeq || 0) + 1
    this.setData({ ...cartPreview(products, cartLines, this.data.selectedProductId), totalQty, quote: null, quoting: false })
  },

  /** 服务端试算：金额、配送费/楼层费、门槛提示、以及**由服务端下发的支付方式选项**。 */
  async onQuote() {
    if (this.data.submitting || this.data.unknownOrder) return
    const { customer, addressId, cartLines, selectedMethod } = this.data
    if (!customer) {
      wx.showToast({ title: '请先选择客户', icon: 'none' })
      return
    }
    if (!addressId) {
      wx.showToast({ title: '请先选择收货地址', icon: 'none' })
      return
    }
    if (!cartLines.length) {
      wx.showToast({ title: '请先选择商品', icon: 'none' })
      return
    }

    const seq = this._quoteSeq = (this._quoteSeq || 0) + 1
    const owner = ownerKey(), current = () => seq === this._quoteSeq && owner === ownerKey()
    this.setData({ quoting: true, quote: null, barrelPurchaseConfirmed: false })
    try {
      const body = {
        stationId: this.data.stationId,
        // 首次试算没有已选方式时先探一个值：真正的选项与默认值由响应里的
        // methods / defaultMethod 决定（前端不自带映射表）
        paymentMethod: selectedMethod || 2,
        ticketFeePaymentMethod: selectedMethod === 3 ? this.data.ticketFeePaymentMethod : undefined,
        addressId,
        items: cartLines.map(l => ({ productId: l.productId, quantity: l.quantity }))
      }
      const res = await post(ASSIST + '/quote?customerId=' + customer.id, body)
      if (!current()) return
      const d = res.data || {}
      if (d.independentRights === true && (!Array.isArray(d.barrelPurchases)
        || d.barrelPurchases.some(l => !l || !Number.isInteger(l.productId) || !Number.isInteger(l.quantity) || l.quantity < 1
          || !Number.isFinite(Number(l.unitPrice)) || Number(l.unitPrice) <= 0
          || !Number.isFinite(Number(l.amount)) || Math.abs(Number(l.amount)-Number(l.unitPrice)*l.quantity) > 0.009
          || !cartLines.some(it => it.productId === l.productId && it.quantity >= l.quantity))
        || new Set(d.barrelPurchases.map(l => l.productId)).size !== d.barrelPurchases.length
        || !Number.isFinite(Number(d.extraDeposit || 0))
        || Math.abs(d.barrelPurchases.reduce((s,l) => s+Number(l.amount),0)-Number(d.extraDeposit || 0)) > 0.009))
        throw Error('本次新增押金尚未核实，请重新试算')
      const methods = Array.isArray(d.methods) ? d.methods : []
      const stillOk = methods.some(m => m.id === this.data.selectedMethod && m.enabled !== false)
      const nextMethod = stillOk ? this.data.selectedMethod : (d.defaultMethod || (methods[0] && methods[0].id))
      this.setData({ quote: d, methods, selectedMethod: nextMethod, ticketFeePaymentMethod: d.ticketFeePaymentMethod })
    } catch (err) {
      if (current()) wx.showToast({ title: err.message || '试算失败', icon: 'none' })
    } finally {
      if (current()) this.setData({ quoting: false })
    }
  },

  /** 换支付方式要重新试算：水票/现金的押金与可用性口径不同，金额可能变。 */
  onPickTicketFeeMethod(e) {
    if (this.data.submitting || this.data.unknownOrder) return
    const id = Number(e.currentTarget.dataset.id)
    if (!((this.data.quote && this.data.quote.ticketFeeMethods) || []).some(m => m.id === id && m.enabled)) return
    this.setData({ ticketFeePaymentMethod: id }, () => this.onQuote())
  },
  onPickMethod(e) {
    if (this.data.submitting || this.data.unknownOrder) return
    const id = Number(e.currentTarget.dataset.id)
    const m = this.data.methods.find(x => x.id === id)
    if (!m || m.enabled === false) return
    this.setData({ selectedMethod: id }, () => this.onQuote())
  },

  async onSubmit() {
    if (this.data.submitting || this._hidden || this._shortageConfirmation) return
    const { customer, addressId, cartLines, selectedMethod, quote, stationId } = this.data
    if (!quote) {
      wx.showToast({ title: '请先试算', icon: 'none' })
      return
    }
    if (quote.blocked) {
      // 后端把"起送量/配送范围"配成不接单时会下发 blocked + 原因，这里直接展示，
      // 不要让站长提交后才看到一个失败
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '知道了', title: '本单不能下', content: quote.blockReason || '不满足本站配送条件', showCancel: false })
      return
    }
    if ((quote.barrelPurchases || []).length && !this.data.barrelPurchaseConfirmed) {
      const busy = quote.barrelPurchases.some(l => Number(l.busyRights) > 0)
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  title: '客户确认本次新增押金',
        content: quote.barrelPurchases.map(l => (l.productName || '桶装水') + '：新增 ' + l.quantity + ' 份押金 ¥' + l.amount).join('；')
          + '。请向客户确认与水款一起支付，收齐款项后生效。' + (busy ? '客户也可等待已有容量释放。' : '也可单独办理押金。'),
        confirmText: '已确认', cancelText: busy ? '等待释放' : '返回修改',
        success: r => {
          if (!r.confirm || quote !== this.data.quote) return
          this.setData({ barrelPurchaseConfirmed: true }); this.onSubmit()
        } })
      return
    }
    await this.doCreate(false)
  },

  async doCreate(confirmShortage) {
    if (this.data.submitting || this._hidden || this._shortageConfirmation) return
    if (this._pageOwner && ownerKey() !== this._pageOwner) return
    const replayingUnknown = this.data.unknownOrder === true
    const retained = replayingUnknown && this._originalOrderRequest
    if (replayingUnknown && !retained) { this.restoreOriginalOrder(); return }
    const requestOwner = ownerKey()
    const { customer, addressId, cartLines, selectedMethod, stationId } = retained
      ? { customer: { id: retained.customerId }, addressId: retained.addressId, cartLines: retained.items, selectedMethod: retained.paymentMethod, stationId: retained.stationId }
      : this.data
    // 幂等键在"一次提交动作"内保持稳定：缺货确认后重提必须复用同一个键，
    // 否则"第一次其实建成功了、只是响应丢了"会变成两单。
    if (!this.idempotencyKey) {
      this.idempotencyKey = 'staff-' + customer.id + '-' + Date.now() + '-' +
        Math.floor(Math.random() * 100000)
    }

    this.setData({ submitting: true })
    try {
      const fresh = retained || {
        customerId: customer.id,
        addressId,
        stationId,
        paymentMethod: selectedMethod,
        ticketFeePaymentMethod: selectedMethod === 3 ? this.data.ticketFeePaymentMethod : undefined,
        ...(selectedMethod === 3 ? { ticketFeePaymentMethod: this.data.ticketFeePaymentMethod,
          ticketFeeQuoteAmount: this.data.quote && this.data.quote.ticketFeeAmount,
          ticketDeliveryCreditQuote: this.data.quote && this.data.quote.ticketDeliveryCredit } : {}),
        source: SOURCE_PHONE,
        ...(this.data.specialNote && this.data.specialNote.trim() ? { specialNote: this.data.specialNote.trim() } : {}),
        idempotencyKey: this.idempotencyKey,
        items: cartLines.map(l => ({ productId: l.productId, quantity: l.quantity })),
        barrelPurchases: ((this.data.quote && this.data.quote.barrelPurchases) || []).map(l => ({ productId: l.productId, quantity: l.quantity, unitPrice: Number(l.unitPrice) }))
      }
      if (!this._originalOrderRequest || this._originalOrderRequest.idempotencyKey !== this.idempotencyKey) {
        if (fresh.barrelPurchases.length && !this.data.barrelPurchaseConfirmed) return
        this._originalOrderRequest = fresh
        this._requestActor = requestActor()
      }
      const original = this._originalOrderRequest
      if (original.customerId !== fresh.customerId || original.addressId !== fresh.addressId || original.stationId !== fresh.stationId
        || original.paymentMethod !== fresh.paymentMethod || original.ticketFeePaymentMethod !== fresh.ticketFeePaymentMethod
        || original.specialNote !== fresh.specialNote || JSON.stringify(original.items) !== JSON.stringify(fresh.items))
        throw Error('原下单结果尚待核实，请恢复原客户、地址、商品和支付方式后重试原请求')
      const body = JSON.parse(JSON.stringify(original))
      if (confirmShortage) body.confirmShortage = true

      this.persistOriginalOrder(body)
      this._originalOrderRequest = JSON.parse(JSON.stringify(body))
      const res = await post(ORDER_CREATE_PATH, body)
      if (this._hidden || ownerKey() !== requestOwner) { this.setData({ unknownOrder: true }); return }
      const d = res.data || {}

      if (d.needConfirm) {
        if (this.clearOriginalOrderStorage()) this.showShortageConfirmation(d.shortages, requestOwner)
        else this.setData({ unknownOrder: true, orderRecoveryError: '原下单记录暂未清除，请先核对原请求。' })
        return
      }

      if (!Number.isInteger(d.orderId) || d.orderId <= 0) {
        this.setData({ unknownOrder: true })
        showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '知道了', title: '下单结果待核实', content: '未收到有效订单号，请重试原请求核实，避免重复下单。', showCancel: false })
        return
      }
      const warnings = Array.isArray(d.warnings) ? d.warnings : []
      this.clearOriginalOrderStorage()
      this.setData({ unknownOrder: false, orderRecoveryError: '' })
      const canDispatch = d.canLocateDispatch === true
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083', confirmText: '查看订单', cancelText: '去派单',
        title: '下单成功',
        content: '订单号 ' + d.orderId + '\n付款状态与配送安排可在订单详情查看。'
          + (warnings.length ? '\n\n' + warnings.join('\n') : ''),
        showCancel: canDispatch,
        success: r => {
          if (r.reason === 'dismissed' || this._hidden || ownerKey() !== requestOwner || !getApp().canAccessStationBusiness()) return
          if (r.confirm) navigation.open('/pages/order/detail?id=' + d.orderId, { mode: 'replace', owner: this })
          else if (r.cancel && canDispatch) {
            const app = getApp(), g = app.globalData, u = g.userInfo || {}
            const intent = { id: String(d.orderId), queue: 'pending', generation: app._loginGeneration || 0,
              staffId: u.staffId, stationId: u.stationId, expiresAt: Date.now() + 12000 }
            g.orderDispatchIntent = intent
            if (!navigation.open('/pages/coordination/index', { owner: this }) && g.orderDispatchIntent === intent) delete g.orderDispatchIntent
          }
        }
      })
    } catch (err) {
      if (this._hidden || ownerKey() !== requestOwner) { this.setData({ unknownOrder: !!this._originalOrderRequest }); return }
      const diagnostic = err && (err.originalMessage || err.message)
      const definitelyRejected = !replayingUnknown && err && err.businessRejected === true
        && typeof diagnostic === 'string' && diagnostic.trim() && !/(幂等|已提交过|重复提交|重复请求|请求摘要|内容不同)/.test(diagnostic)
      if (definitelyRejected) { this.clearOriginalOrderStorage(); this._originalOrderRequest = null; this.idempotencyKey = null }
      this.setData({ unknownOrder: !!this._originalOrderRequest })
      if (definitelyRejected && selectedMethod === 3) this.setData({ submitting: false }, () => this.onQuote())
      wx.showToast({ title: err.message || '下单失败', icon: 'none' })
    } finally {
      this.setData({ submitting: false })
    }
  },

  showShortageConfirmation(shortages, owner) {
    // needConfirm 已确认未建单。仅当前弹窗可沿用原请求，返回修改后可按新内容提交。
    const confirmation = this._shortageConfirmation = {
      owner, request: this._originalOrderRequest, quote: this.data.quote,
      quoteSeq: this._quoteSeq, recovering: this.data.unknownOrder
    }
    const lines = (Array.isArray(shortages) ? shortages : [])
      .map(s => (s.productName || ('商品' + s.productId)) + ' 需 ' + s.requested + '，可用 ' + s.stock)
      .join('\n')
    showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
      title: '库存不足',
      content: (lines || '部分商品库存不足') + '\n\n水站备齐后再安排配送。',
      confirmText: '仍然下单',
      cancelText: '返回修改',
      success: r => this.finishShortageConfirmation(confirmation, !!r.confirm),
      fail: () => this.finishShortageConfirmation(confirmation, false)
    })
  },

  finishShortageConfirmation(confirmation, confirmed) {
    if (this._shortageConfirmation !== confirmation) return
    this._shortageConfirmation = null
    if (this._originalOrderRequest !== confirmation.request) return
    const current = !this._hidden && ownerKey() === confirmation.owner
    if (confirmed && current && this._quoteSeq === confirmation.quoteSeq && this.data.quote === confirmation.quote) {
      return this.doCreate(true)
    }
    this._originalOrderRequest = null
    this.idempotencyKey = null
    this.setData({ unknownOrder: false, orderRecoveryError: '', orderRecoverySummary: '' })
    if (current && confirmation.recovering && !this.data.customer) this.onShow()
  },

  onRetryOriginal() { return this.doCreate(false) }
})
