const { showBusinessModal } = require('../../utils/business-dialog')
const imageDisplay = require('../../behaviors/imageDisplay')
const { wrapUploadRecovery } = require('../../utils/upload-recovery-page')
const { completeOrder, getOrderDetail } = require('../../api/delivery')
const { get } = require('../../utils/request')
const { orderContactName, stockHandoff, inventoryUrl, callStockStation } = require('../../utils/delivery-navigation')
const { itemUnit } = require('../../utils/order-item-view')
const { reportDeliveryProblem } = require('../../utils/delivery-problem')
const writeRecovery = require('../../utils/order-write-recovery')

const REASON_OPTIONS = [
  { key: 'customer_kept', label: '客户留存' },
  { key: 'lost', label: '路上丢失' },
  { key: 'damaged', label: '破损' },
  { key: 'wrong', label: '送错' },
  { key: 'other', label: '其他' }
]

function returnExpectation(raw) {
  if (typeof raw !== 'number' && !(typeof raw === 'string' && /^\d+$/.test(raw))) return null
  const count = Number(raw)
  return Number.isSafeInteger(count) && count >= 0 ? count : null
}

/**
 * [2026-09-27 走查 D02 修] 本单**到底送什么** —— 送货清单**唯一**的数据源。
 *
 * 原来「本次送货」这一段只有客户与金额：商品名**只**出现在下面的回桶行里，而回桶行
 * 只对桶装水画（`barrelItem`），首单（本单新买押金桶）更是整块不画 ——
 * 于是配送员在新押金单 / 纯瓶装水单上看不到任何商品，只能凭记忆与订单号搬货。
 *
 * ⚠️ 三条口径，改这里之前逐条确认：
 *   ① 它**只读** `order.items`，不是回桶行（`data.items`）的拷贝 —— 后者首单恒为空数组；
 *   ② 件数**照实写**商品自己的数量单位（桶 / 瓶 / 台 / 件），
 *      **不**把 `quantity` 一律说成"桶"（`quantity` 是全单总件数，含瓶装水/饮水机）；
 *   ③ 它**不参与**任何提交：回桶该回几桶仍取后端 `suggestedReturnQty`，
 *      前端绝不拿这里的"送出数量"去当默认回桶数（会逼出"少回收"的假异常原因）。
 */
function buildDeliveryItems(order) {
  const rows = (order && order.items) || []
  return rows.map(it => {
    const name = it.productNameSnapshot || it.productName || '未知商品'
    const spec = it.specSnapshot || it.productSpec || ''
    const qty = Number(it.quantity) || 0
    // 单位按商品类别：1 桶装水 / 2 瓶装水 / 3 饮水器（后端 product.category，与 util/BarrelScope 同源）。
    // 认不出的类别退回中性的「件」，**不猜成桶**。
    const unit = itemUnit(it)
    return {
      id: it.id,
      name,
      // Display only: preserve an existing SKU URL, never fetch or invent product art.
      imageUrl: typeof it.imageUrl === 'string' ? it.imageUrl.trim() : '',
      spec,
      qty,
      // wxml 不做拼接与算术：整行文案在这里算好
      qtyText: qty > 0 ? (qty + ' ' + unit) : '',
      metaText: [spec, qty > 0 ? (qty + ' ' + unit) : ''].filter(Boolean).join(' · ')
    }
  })
}

// 配送展示仅认服务端 needCollect 与本单押金凭据事实，不从政策开关或金额推断新旧订单。
function deliveryCompletionView(order, needCollect, collected, collectedChosen) {
  const requiresDepositCollection = needCollect && !!order && order.hasOrderBarrelPurchase === true
  const completionBlocked = requiresDepositCollection && collected !== true
  const deliveredUnpaid = needCollect && !requiresDepositCollection && collected !== true
  let completionTitle = '确认完成配送'
  let completionHint = '核对本单商品与实际交付情况，提交成功后登记配送完成。'
  let completionButtonText = '确认完成'
  if (completionBlocked) {
    completionTitle = '先收齐款项，再交桶'
    completionHint = '本单含新增桶押金，须收齐本单应收款后交桶并登记送达。'
    completionButtonText = '先收齐款项'
  } else if (deliveredUnpaid) {
    completionTitle = collectedChosen ? '登记送达，待收款' : '确认送达'
    completionHint = collectedChosen
      ? '本次仅登记送达，款项仍待收；实际收到钱后再确认收款。'
      : '核对送货、回桶与实际收款情况；本单未收款时可登记送达，款项仍待收。'
    completionButtonText = '确认送达'
  }
  return {
    requiresDepositCollection, completionBlocked, completionTitle, completionHint, completionButtonText,
    cashUncollectedDesc: requiresDepositCollection ? '未收齐，暂不能交桶' : '记为“已送达，待收款”',
    cashUncollectedHint: requiresDepositCollection
      ? '本单含新增桶押金，未收齐本单应收款时不能交桶或登记送达。'
      : '本单仍待收款。',
    collectionChoiceHint: requiresDepositCollection
      ? '本单须收齐应收款后才能交桶，请选择实际收款情况。'
      : '请选择实际收款情况',
    confirmationResultText: deliveredUnpaid
      ? '提交成功后，订单记为「已送达」，仍待收款。实际收到钱后，请再确认收款。'
      : '提交成功后，订单记为「已完成」。',
    successTitle: deliveredUnpaid ? '已送达，待收款' : '配送已完成',
    successSubtitle: deliveredUnpaid ? '款项仍待收，实际收款后再确认收款。' : '本单配送已完成。',
    successButtonText: deliveredUnpaid ? '已送达' : '已完成'
  }
}

// 2026-11-20: /complete only acknowledges the write. 不能根据点击选项判断钱是否到账。
const sameReceiptId = (a, b) => /^[1-9]\d*$/.test(String(a)) && String(a) === String(b)
function ownReceiptOrder(order, id) {
  const app = getApp(), g = app.globalData || {}, u = g.userInfo || {}
  const station = order && (order.deliveryStationId == null ? order.stationId : order.deliveryStationId)
  return !!(g.isLogin && app.canAccessStationBusiness() && order && sameReceiptId(order.id, id)
    && ['STATION_MANAGER', 'manager', 'MANAGER', 'DELIVERY', 'delivery'].includes(u.role)
    && sameReceiptId(order.deliveryStaffId, u.staffId) && sameReceiptId(station, u.stationId))
}

const appearance = require('../../utils/spring-appearance')

Page({
  ...wrapUploadRecovery({
  behaviors: [imageDisplay],
  onDisplayImageError(e) { return imageDisplay.methods.onDisplayImageError.call(this, e) },
  /** 弹窗内容区吞掉点击（wxml 用 catchtap 绑定，此处为空实现，避免未定义方法告警） */
  stopPropagation() {},

  data: {
    orderId: null,
    from: 'detail',
    orderInfo: null,
    orderLoaded: false,
    collectionReceipt: false,
    collectionReading: false,
    canViewCollectionReceipt: false,
    collectionReceiptText: '',
    returnPlanLoading: false,
    orderLoading: false,
    orderLoadError: '',
    /** 回桶核对行 —— **只含桶装水明细**（后端 barrelItem=true），瓶装水/饮水机不进这一块 */
    items: [],
    /**
     * [2026-09-27 走查 D02 修] 本次送货清单（= `order.items` 全量，含瓶装水 / 饮水器 / 混合单）。
     * 与 `items`（回桶行）**不是一回事**：`items` 首单恒为空数组，只靠它会让新押金单看不到商品。
     */
    deliveryItems: [],
    /** 本单有没有要核对回桶的明细；false 时整块不渲染（瓶装水单没有"回桶"这回事） */
    hasBarrelItems: false,
    /** 有押金且有旧桶回收建议时，明确说明默认数不含本单新付押金桶 */
    hasDepositOldBarrelHint: false,
    /** 顶部副标题：没有回桶这件事时不能还说"核对回桶后确认完成" */
    successSubtitle: '核对回桶后确认完成',
    noteText: '',
    // 客户卡（[2026-09-26] 卡片式重排）：这两个值在 loadOrder 里算好，wxml 不做拼接/兜底
    contactPhone: '',
    addressText: '',
    // 送达凭证（原名「签收凭证」，[2026-09-26] 改名）：**客户不一定在现场签收**，
    // 所以不要求签字，照片只证明"水送到了"。上传 type=1（正常送达），与后端 order_image.type 一致。
    photos: [],
    uploading: false,
    // v43：楼层数（选填）+ 楼梯凭证照片（有争议时用；不影响向客户收的楼层费）
    reportedFloor: '',
    floorPhotos: [],
    floorUploading: false,
    /**
     * 楼层块是否展开（[2026-09-26] 产品口径：楼层一般不会"不清楚"，改成**有争议才展开**）。
     * 两种途径展开：① 载入时发现**地址没写清有没有电梯**（见 elevatorUnknown）；② 点「楼梯有争议」。
     */
    floorBlockOpen: false,
    /** 地址有楼层、但 `addressHasElevator` 是空（三态里的"没确认过"，见 utils/address.js） */
    elevatorUnknown: false,
    isCashOnDelivery: false,
    // 本单**是否还要现场收钱**（后端 needCollect 投影：现金单且未付）。
    // 与 isCashOnDelivery 分开：现金单付过款之后就不该再问一次"收了没"（契约 C1）。
    needCollect: false,
    requiresDepositCollection: false,
    completionBlocked: false,
    completionTitle: '确认送达',
    completionHint: '请先加载并核对本单送货、回桶与收款情况。',
    completionButtonText: '确认送达',
    cashUncollectedDesc: '记为“已送达，待收款”',
    cashUncollectedHint: '',
    collectionChoiceHint: '请选择实际收款情况',
    successTitle: '配送已登记',
    successButtonText: '已登记',
    /**
     * [2026-09-27 走查 D01 修] 钱卡上的展示态，**在 js 里算好**（wxml 不做判断与拼接）：
     *   · `collect`   —— 本次要收钱：主数字是「本单尚应收」，红字大字（这是配送员要行动的数）；
     *   · `paid`      —— 已付款/无需收钱：主结论是"已付款，无需收钱"，总额降级成小字（不再用最大红字）；
     *   · `uncollected` —— 钱还没到手但不归本次收（微信/水票未付、已退款等，后端 payStateText 说了算）：
     *                    照实说，并把总额降级 —— 不能让人以为"这单要收这笔钱"。
     * 判据只有一个来源：后端的 `needCollect` + `payStateText`，前端不自己按 1/2/3 推。
     */
    moneyMode: 'collect',
    /** 钱卡主文案（一句话结论） */
    moneyHeadline: '',
    /** 钱卡补充说明（只在它与主结论不同时才有值，空串 = 不渲染那一行） */
    moneySub: '',
    /** true = 钱卡用警示色大字（只有"本次要收的钱"才配） */
    moneyEmphasis: true,
    /**
     * [2026-09-27 走查 D03 修] 提交结果态：idle 未提交 / submitting 提交中 / failed 失败 /
     * unknown 结果未知 / success 已完成。页头的大绿勾与"完成配送"只在 success 出现 ——
     * 原来一进页面就是绿勾 + 「完成配送」，还没提交就已经"完成"了。
     */
    resultState: 'idle',
    /** 结果未知（网络断开/超时，提交可能已经生效）时的可见提示，空串 = 不显示 */
    unknownHint: '',
    // 现场是否已收款：**必须由人明确选择**（null = 还没选）。
    // 原来默认 false（未收款）且预先选中 —— 等于替配送员答了题；反过来默认 true 更糟
    //（把没收到的钱记成已收）。所以两边都不默认，提交前强制表态（契约 C1）。
    collected: null,
    collectedChosen: false,
    partialCashOpen: false, partialCashInput: '', partialCashSent: '', partialCashBusy: false, partialCashRetry: false,
    lastPartialAmount: '', lastPartialStatus: '', partialReadState: '',
    // 备货情况（后端 stockPrep 投影，契约 C4）
    stockPrep: null,
    showStockPrepPrompt: false,
    stockPrepText: '',
    stockAction: { stationId: null, products: [], manage: false, call: false },
    stockPrepRefreshing: false,
    stockPrepError: '',
    // 「更多（选填）」：备注 / 楼层与楼梯凭证（契约 C2：正常路径简短，异常与选填再展开）
    showMore: false,
    // 防连点：提交在途时不再发第二次（服务端有状态 CAS 兜底，但第二次会让已经成功的人看到报错）
    submittingComplete: false,
    checkingCompletion: false,
    showReasonPicker: false,
    currentReasonItemIdx: -1,
    reasonOptions: REASON_OPTIONS
  },

  onLoad(options) {
    if (options.id) {
      this.setData({ orderId: options.id, from: options.from || 'detail' })
      this.loadOrder(options.id)
    } else {
      this.setData({ orderLoadError: '缺少订单编号，请返回订单列表重新进入' })
    }
  },

  onShow() {
    appearance.show(this)
    if (this._completionDestroyed) return
    this._completionHidden = false
    const app = getApp()
    if (this.clearChangedOrderOwner()) return
    if (!app.canAccessStationBusiness()) {
      app.routeByRole(true)
      return
    }
    this.setData({ stockAction: stockHandoff(this.data.orderInfo, app.globalData.userInfo) })
    this.syncCompletionReceipt()
    if (this.data.collectionReceipt) return this.refreshCollectionReceipt()
    this.restorePartialCash()
    if (this.data.partialReadState === 'loading') this.loadPartialReceipt()
    if (this._inventoryReturnContext) {
      if (this.sameCompletionOwner(this._inventoryReturnContext)) return this.refreshStockPrep()
      this._inventoryReturnContext = null
    }
  },

  onHide() { appearance.hide(this); this.invalidateCompletion() },
  onUnload() { appearance.hide(this); this.invalidateCompletion(); this._completionDestroyed = true },
  invalidateCompletion() {
    if (this._completionLoadingFlight) { wx.hideLoading(); this._completionLoadingFlight = null }
    this._completionHidden = true
    this._completionEpoch = (this._completionEpoch || 0) + 1
    this._completionAction = null
    this._collectionRead = null
    this.setData({ checkingCompletion: false, stockPrepRefreshing: false, returnPlanLoading: false,
      ...(this.data.collectionReceipt ? { collectionReading: false, canViewCollectionReceipt: false,
        collectionReceiptText: '', successTitle: '已登记送达', successSubtitle: '收款状态待核实。' } : {}) })
  },

  completionContext() {
    const app = getApp(), g = app.globalData || {}, u = g.userInfo || {}
    return { app, generation: app._loginGeneration || 0, identity: JSON.stringify([!!g.isLogin, u.staffId, u.stationId, u.role, u.bindStatus]),
      epoch: this._completionEpoch || 0, orderId: this.data.orderId, orderVersion: this._orderLoadSeq }
  },
  completionContextCurrent(context) {
    const now = this.completionContext()
    return !this._completionHidden && !this._completionDestroyed && context && context.app === now.app && context.generation === now.generation
      && context.identity === now.identity && context.epoch === now.epoch
      && String(context.orderId) === String(now.orderId) && context.orderVersion === now.orderVersion
  },
  completionActionCurrent(action) {
    return action && this._completionAction === action && !action.used && this.completionContextCurrent(action.context)
  },
  sameCompletionOwner(context) {
    const now = this.completionContext()
    return this.sameCompletionIdentity(context, now) && String(context.orderId) === String(now.orderId)
  },
  sameCompletionIdentity(context, now = this.completionContext()) {
    return context && context.app === now.app && context.generation === now.generation && context.identity === now.identity
  },
  clearChangedOrderOwner() {
    if (!this._orderReadOwner || this.sameCompletionIdentity(this._orderReadOwner)) return false
    this.invalidateCompletion()
    this._orderLoadSeq = (this._orderLoadSeq || 0) + 1
    this._orderReadOwner = null
    this._inventoryReturnContext = null
    this._collectionReceiptOwner = null
    this.setData({ collectionReceipt: false, collectionReading: false, canViewCollectionReceipt: false,
      collectionReceiptText: '', orderId: null, orderInfo: null, orderLoaded: false, orderLoading: false,
      orderLoadError: '登录身份已变化，请返回订单列表。', contactPhone: '', addressText: '',
      partialCashOpen: false, partialCashInput: '', partialCashSent: '', partialCashBusy: false, partialCashRetry: false,
      lastPartialAmount: '', lastPartialStatus: '', partialReadState: '', needCollect: false, collected: null, collectedChosen: false,
      deliveryItems: [], items: [], photos: [], stockPrep: null, showStockPrepPrompt: false,
      stockPrepText: '', stockPrepError: '', stockAction: { stationId: null, products: [], manage: false, call: false }, resultState: 'idle', unknownHint: '' })
    return true
  },
  /** A dispatched request survives leaving; reconcile its receipt only in the original order and identity. */
  syncCompletionReceipt() {
    const receipt = this._completionReceipt
    if (!receipt || this._completionHidden || this._completionDestroyed || !this.sameCompletionOwner(receipt.context)) return
    this._completionReceipt = null
    if (receipt.state === 'success') return this.applyCompletionSuccess(receipt, false)
    this.setData({ resultState: receipt.state, unknownHint: receipt.hint || '' })
  },

  applyCompletionSuccess(receipt, foreground) {
    this._orderLoadSeq = (this._orderLoadSeq || 0) + 1
    const navigationContext = this.completionContext()
    const collectionReceipt = Boolean(receipt.collectionReceipt)
    this._collectionReceiptOwner = collectionReceipt && receipt.ownOrder ? navigationContext : null
    this.setData({ resultState: 'success', showStockPrepPrompt: false, stockPrepText: '',
      collectionReceipt, canViewCollectionReceipt: false, collectionReceiptText: '',
      ...(collectionReceipt ? { successTitle: '已登记送达', successSubtitle: '收款状态待核实。' } : {}) })
    if (collectionReceipt) {
      this.refreshCollectionReceipt()
      return // 未收齐时保留回执，不以倒计时把核实入口带走。
    }
    if (!foreground) return
    wx.showToast({ title: '配送完成！', icon: 'success' })
    setTimeout(() => {
      if (!this.completionContextCurrent(navigationContext) || this.data.resultState !== 'success') return
      if (this.data.from === 'home') wx.switchTab({ url: '/pages/home/index' })
      else wx.navigateBack({ delta: 2 })
    }, 1500)
  },

  onViewCollectionReceipt() {
    if (!this.data.canViewCollectionReceipt) return
    return this.refreshCollectionReceipt(true)
  },

  // 只读原单投影，不走收款命令，也不根据部分上报/整单应收计算未收余额。
  async refreshCollectionReceipt(showStatus = false) {
    const owner = this._collectionReceiptOwner
    if (!this.data.collectionReceipt || this.data.resultState !== 'success' || this._collectionRead
      || this._completionHidden || this._completionDestroyed || !this.sameCompletionOwner(owner)) return
    const context = this.completionContext()
    const read = this._collectionRead = {}
    const current = () => this._collectionRead === read && this.completionContextCurrent(context)
    this.setData({ collectionReading: true })
    let fields = { canViewCollectionReceipt: false, collectionReceiptText: '',
      successTitle: '已登记送达', successSubtitle: '收款状态待核实。' }
    try {
      const res = await getOrderDetail(context.orderId)
      if (!current()) return
      const order = res && [0, 200].includes(res.code) && res.data
      if (ownReceiptOrder(order, context.orderId) && order.hasOrderBarrelPurchase === false) {
        if (order.status === 3 && order.needCollect === true && order.payState === 'PENDING') {
          fields = { canViewCollectionReceipt: !showStatus, collectionReceiptText: showStatus ? '收款状态：待收款' : '',
            successTitle: '已送达，待收款', successSubtitle: '款项仍待收，实际收款后再确认收款。' }
        } else if ((order.status === 3 || order.status === 4) && order.needCollect === false && order.payState === 'PAID') {
          fields = { ...fields, successSubtitle: '收款已确认。' }
        }
      }
    } catch (_) { /* 写入有回执；读不到收款情况仍只能写「待核实」。 */ }
    finally {
      if (current()) {
        this.setData({ ...fields, collectionReading: false })
        this._collectionRead = null
      }
    }
  },

  onRetryOrder() { if (this.data.orderId && !this.data.orderLoading) return this.loadOrder(this.data.orderId) },
  async onRetryReturnPlan() {
    if (!this.data.orderLoaded || this.data.returnPlanLoading || this.clearChangedOrderOwner()) return
    const context = this.completionContext()
    this.setData({ returnPlanLoading: true })
    try {
      const response = await getOrderDetail(context.orderId)
      if (!this.completionContextCurrent(context)) return
      const order = response.data
      if (!order || String(order.id) !== String(context.orderId) || Number(order.status) !== 2 || !Array.isArray(order.items))
        throw new Error('应回桶数暂未读到')
      const plans = new Map(order.items.filter(row => row.barrelItem === true)
        .map(row => [String(row.id), returnExpectation(row.suggestedReturnQty)]))
      const items = this.data.items.map(row => {
        const expected = plans.get(String(row.id))
        return row.expected === null && Number.isSafeInteger(expected) ? { ...row, expected, actual: expected } : row
      })
      this.setData({ items, hasDepositOldBarrelHint: Number(order.depositAmount) > 0 && items.some(row => row.expected > 0) })
      if (items.some(row => row.expected === null)) wx.showToast({ title: '应回桶数仍未读到', icon: 'none' })
    } catch (_) {
      if (this.completionContextCurrent(context)) wx.showToast({ title: '应回桶数未更新', icon: 'none' })
    } finally {
      if (this.completionContextCurrent(context)) this.setData({ returnPlanLoading: false })
    }
  },
  onBackToOrders() { wx.switchTab({ url: '/pages/home/index' }) },

  async loadOrder(id) {
    const loadSeq = (this._orderLoadSeq || 0) + 1
    this._orderLoadSeq = loadSeq
    this._orderReadOwner = this.completionContext()
    // 重载时先隐藏旧提示；迟到响应不能覆盖后一次读取到的订单状态。
    this.setData({ orderLoaded: false, orderLoading: true, orderLoadError: '', checkingCompletion: false, showStockPrepPrompt: false,
      stockPrepText: '', stockPrepError: '', stockPrepRefreshing: false, returnPlanLoading: false })
    try {
      const res = await getOrderDetail(id)
      if (loadSeq !== this._orderLoadSeq || this._completionDestroyed || this.clearChangedOrderOwner()) return
      const order = res.data
      if (!order) throw new Error('订单资料暂未读取，请重新核对')

      const isFirstBarrelOrder = order.firstBarrelOrder === true
      const orderItems = order.items || []
      // 回桶只对**桶装水**成立（判据由后端下发 `barrelItem`，来自 util/BarrelScope 这一个实现）。
      // 以前这里把每条明细都画成回桶行、默认值还等于送出数，两个后果：
      //   · 瓶装水 / 饮水机被提交成"回桶 N" → 桶账的物理上限（占用 0）直接拒掉整笔完成配送，
      //     报错是「回收空桶数(2)超过该客户当前持有数(0)」，配送员看不懂；
      //   · 混合单（桶装水 + 瓶装水）必踩 —— 只要不手动把瓶装水那行改成 0 就提交不了。
      const barrelItems = orderItems.filter(it => it.barrelItem === true)
      // 首次产生押金的单（含桶装水 + 其他商品的混合单）本次没有旧桶可回：
      // 页面虽展示说明，但不创建回桶输入项，也不向完成接口发送回桶明细。
      // 普通混合续购仍由后端 suggestedReturnQty 决定旧桶默认回收数。
      const items = isFirstBarrelOrder ? [] : barrelItems.map(item => {
        // 默认回桶数 = 后端算好的 `suggestedReturnQty`（= 客户手上**已有的旧桶**，
        // 上限「占用 = 权益 + over」且不超过送出桶数）。
        //
        // ⚠️ [2026-09-26 产品口径] **本单新买押金的桶不参与回收**：买桶是买桶、换水是换水，
        // 只有"旧桶换新水"那部分默认回（原话：「新付押金买的桶不需要计入回收，
        // 但是非本次订单产生押金的桶则默认计入回收」）。首单全是新买的押金桶 ⇒ 默认 0；
        // 混合单只默认回客户原本就有的那几个。这个减法**只在后端算**
        // （BarrelService#returnPlanOfOrder），前端不自己推。
        const suggested = returnExpectation(item.suggestedReturnQty)
        return {
          id: item.id,
          productName: item.productNameSnapshot || item.productName || '未知商品',
          brand: item.brandSnapshot || '',
          spec: item.specSnapshot || '',
          /**
           * 本行**送出**桶数 —— 只用于显示「送出 N 桶」。
           * ⚠️ 不要拿它当 `expected`：那是「该回几桶」，本单新买的押金桶不该回，
           * 用送出数当 expected 会立刻触发"少回收 N 桶、请填异常原因"（首单必卡）。
           */
          sentQty: item.quantity || 0,
          /** 该回几桶（后端口径：客户手上的旧桶） */
          expected: suggested,
          /** 实际回桶数，默认 = 该回数；配送员可改（改小要填少桶原因） */
          actual: suggested,
          discrepancy: 0,
          reasons: [],
          reasonQtySum: 0
        }
      })
      const hasDepositOldBarrelHint = !isFirstBarrelOrder
        && Number(order.depositAmount || 0) > 0
        && items.some(item => item.expected > 0)

      // 收款口径一律取**后端投影**（Orders.getNeedCollect / getPayMethodText / getPayStateText）：
      // 前端此前自己按 1/2/3 重算（`pm !== 1 && ps !== 2`），水票未付会被显示成「货到付款」——
      // 与后端 needCollect（要求 payment_method = 2 现金）不是一回事，属"前端自带映射表"（AGENTS §6）。
      const needCollect = order.needCollect === true
      const prep = order.stockPrep || null
      // 只有待配送(1)/配送中(2)仍需备货；保留原投影供核对，不按退款支付态隐藏进行中的订单。
      const needsStockPrep = order.status === 1 || order.status === 2
      const showStockPrepPrompt = needsStockPrep && !!prep && prep.ready !== true

      // [2026-09-27 走查 D01 修] 钱卡文案与配色**在这里定**，wxml 只渲染：
      // 原来无论需不需要收钱，总额一律用 `.money-amount`（56rpx + #FF3B30 红字），
      // 于是"已付款"的单看起来像"还要收 ¥40"，配送员要读小字才知道不用收
      //（实际那行小字里还出现了两次"已付款"：payStateText 与 payHint 都是它）。
      const money = this._moneyView(order, needCollect)

      // 楼层 / 电梯（[2026-09-26]）：`addressHasElevator` 是**三态**（null = 客户没确认过 /
      // 0 = 无电梯 / 1 = 有电梯，见 utils/address.js）。**只有"知道楼层但电梯未知"**才算
      // "客户没写清楚" —— 那种单最容易就楼层补贴扯皮，所以自动把楼层块露出来；
      // 有电梯 / 明确无电梯 / 连楼层都没填的普通单保持收起（产品口径：楼层一般没有不清楚的现象）。
      const floorRaw = order.addressFloor
      const floorKnown = floorRaw !== null && floorRaw !== undefined && floorRaw !== ''
      const liftRaw = order.addressHasElevator
      const liftKnown = liftRaw === 0 || liftRaw === '0' || liftRaw === 1 || liftRaw === '1'
      const elevatorUnknown = floorKnown && !liftKnown

      this.setData({
        orderInfo: order,
        orderLoaded: true, orderLoading: false, orderLoadError: '',
        isFirstBarrelOrder,
        items,
        // 本次送货清单：整单全量明细（与回桶行无关），见 buildDeliveryItems
        deliveryItems: buildDeliveryItems(order),
        hasBarrelItems: items.length > 0,
        hasDepositOldBarrelHint,
        // 首单 / 纯瓶装水单都没有"核对回桶"这一步，副标题不能再说"核对回桶后确认完成"
        ...deliveryCompletionView(order, needCollect, null, false),
        isCashOnDelivery: needCollect,
        needCollect,
        moneyMode: money.mode,
        moneyHeadline: money.headline,
        moneySub: money.sub || '',
        moneyEmphasis: money.emphasis,
        // 重新加载订单 = 回到"还没提交"，不能把上一单的绿勾/未知态带过来
        resultState: 'idle',
        unknownHint: '',
        collected: null,          // 交付事实由人确认，不预选
        collectedChosen: false,
        stockPrep: prep,
        stockAction: stockHandoff(order, getApp().globalData.userInfo),
        showStockPrepPrompt,
        stockPrepText: needsStockPrep ? this._prepText(prep, orderItems) : '',
        // 客户卡上的两个可点动作（[2026-09-26]）：与订单详情页同一套口径 ——
        // 电话取 receiverPhone（订单快照）优先：跨站履约单的 customerPhone 是**刻意置空**的
        //（画像归归属站，见 util/CustomerProfileMask），快照里的收件人电话照常可用。
        contactName: orderContactName(order),
        contactPhone: order.receiverPhone || order.customerPhone || '',
        addressText: order.addressSnapshot || '',
        // 楼层数**默认带出地址里的楼层**（客户填过就省得配送员再输一遍）；
        // 地址没填就留空 —— 有楼层才填，没有就不填（空 = 沿用地址，两边都没有就不补）。
        reportedFloor: floorKnown ? String(floorRaw) : '',
        elevatorUnknown,
        // 电梯未知 → 直接展开楼层块（并让 wxml 说明为什么展开）；否则收起，等"楼梯有争议"再展开
        floorBlockOpen: elevatorUnknown,
        // ⚠️ 楼层块在「更多」里面：只置 floorBlockOpen 而不同时展开「更多」= **等于没展开**
        //    （站长/配送员根本看不到那一块）。只有"电梯未知"这一种自动展开，所以这里只跟着它走；
        //    普通单仍然保持"更多"收起 —— 正常送达只有商品 + 回桶 + 收钱（契约 C2）。
        showMore: elevatorUnknown,
        partialCashOpen: false, partialCashInput: '', partialCashSent: '', partialCashBusy: false, partialCashRetry: false,
        lastPartialAmount: '', lastPartialStatus: '', partialReadState: ''
      }, () => {
        this.restorePartialCash()
        if (needCollect && Number(order.status) === 2 && (order.barrelExceptionId || Number(order.exceptionCount) > 0)) this.loadPartialReceipt()
      })
    } catch (err) {
      if (loadSeq !== this._orderLoadSeq || this._completionDestroyed || this.clearChangedOrderOwner()) return
      this.setData({ orderLoaded: false, orderLoading: false, orderLoadError: '订单未读取，暂不能确认送达。请重新读取，或返回订单列表。' })
      wx.showToast({ title: '加载订单失败', icon: 'none' })
    }
  },

  /**
   * 备货情况文案（后端下发，契约 C4）。
   * 口径是「实物 − 活跃预留」，**不是** inventory.quantity；这里只做展示，
   * 真正拦住"少扣一点先把单结了"的是后端出库前那次校验（提示可能过期）。
   */
  _prepText(prep, orderItems = []) {
    if (!prep) return ''
    if (prep.ready === true) return '本单已备齐'
    const parts = []
    const items = prep.items || []
    items.forEach(it => {
      const item = it.productId == null ? null : orderItems.find(row => String(row.productId) === String(it.productId))
      parts.push(`${it.productName || '商品'} 还缺 ${it.shortage} ${itemUnit(item || it)}`)
    })
    if (prep.itemsWithoutCredential > 0) {
      parts.push('有商品还没登记备货')
    }
    return parts.length ? parts.join('、') : '备货情况待核对'
  },

  async refreshStockPrep() {
    if (!this.data.orderLoaded || !this.data.orderId || this.data.stockPrepRefreshing || this.data.resultState === 'success') return
    const context = this.completionContext()
    this.setData({ stockPrepRefreshing: true, stockPrepError: '' })
    try {
      const res = await getOrderDetail(context.orderId)
      if (!this.completionContextCurrent(context) || this.data.resultState === 'success') return
      const order = res && res.data
      if (!order || String(order.id) !== String(context.orderId) || ![1, 2, 3, 4, 5].includes(order.status)) throw new Error('订单未核实')
      const active = order.status === 1 || order.status === 2
      const prep = order.stockPrep
      if (active && (!prep || typeof prep.ready !== 'boolean')) throw new Error('备货情况未核实')
      this._inventoryReturnContext = null
      if (!active) {
        this.setData({ orderLoaded: false, orderLoadError: '订单状态已变化，请查看原订单。', showStockPrepPrompt: false, stockPrepText: '' })
        return
      }
      this.setData({ orderInfo: { ...this.data.orderInfo, ...order }, stockPrep: prep,
        stockAction: stockHandoff(order, getApp().globalData.userInfo),
        showStockPrepPrompt: !prep.ready, stockPrepText: this._prepText(prep, order.items || []) })
    } catch (_) {
      if (this.completionContextCurrent(context)) this.setData({ stockPrepError: '备货情况未更新' })
    } finally {
      if (this.completionContextCurrent(context)) this.setData({ stockPrepRefreshing: false })
    }
  },

  /**
   * [2026-09-27 走查 D01 修] 钱卡的展示态 —— **本次要不要收钱**必须一眼看出来。
   *
   * 实际表单里已付款的单曾经也把 `totalAmount` 用 56rpx 红字摆在最显眼处，
   * 付款状态却只在小字里（而且小字里"已付款"还印了两遍：payStateText 与 payHint 同值），
   * 配送员得读小字才能判断"这单收不收钱"——这是钱的事实，不该靠小字。
   *
   * 三种形态（判据全部来自后端下发，前端不推）：
   *   · needCollect        → 主结论「本次要收」+ 红字大字（唯一需要行动的那种）；
   *   · 已付款（PAID）      → 主结论「已付款，无需收钱」+ 总额降级成小字；
   *   · 其余（未付/已退款等）→ 照实说 payStateText，总额同样降级 —— 它**不归本次收**，
   *     用红字大字会让人以为要上门收钱（水票/微信未付都不是现金单）。
   */
  _moneyView(order, needCollect) {
    const payState = String(order.payState || '')
    const payStateText = order.payStateText || ''
    const payHint = order.payHint || ''
    if (needCollect) {
      return { mode: 'collect', headline: '本次要收', emphasis: true }
    }
    if (payState === 'PAID') {
      // payHint 与 payStateText 在 PAID 下是同一句（后端都是「已付款」），只留一句，别印两遍
      return { mode: 'paid', headline: payHint || payStateText || '已付款', emphasis: false }
    }
    return {
      mode: 'uncollected',
      headline: payStateText || '钱还没收到',
      // 补充说明只在它与主结论不同的时候才带上（同值时重复渲染没有信息量）
      sub: payHint && payHint !== payStateText ? payHint : '',
      emphasis: false
    }
  },

  onToggleMore() {
    this.setData({ showMore: !this.data.showMore })
  },

  /* ==================== 客户卡上的两个动作（[2026-09-26]） ====================
   * 与订单详情页逐字同源：拨号用 order.receiverPhone || customerPhone，
   * 复制用地址快照优先（客户改了地址也不能导错/抄错）。
   * ⚠️ 在门口点了没反应比没有这个按钮更糟：拿不到值就**不出声地不动作**是不行的，
   *    这里给一句 toast（wxml 上这两行本来也是 wx:if 有值才渲染，正常不会走到）。
   */
  onCallPhone() {
    if (this.clearChangedOrderOwner()) return
    const phone = this.data.contactPhone
    if (!phone) {
      wx.showToast({ title: '这单没有可拨的电话', icon: 'none' })
      return
    }
    wx.makePhoneCall({ phoneNumber: phone, fail: () => {} })
  },

  onCopyAddress() {
    if (this.clearChangedOrderOwner()) return
    const address = this.data.addressText
    if (!address) {
      wx.showToast({ title: '这单没有地址', icon: 'none' })
      return
    }
    wx.setClipboardData({
      data: address,
      success: () => wx.showToast({ title: '地址已复制', icon: 'success' })
    })
  },

  /**
   * 站长从本单跳到既有的「商品与库存」补货（契约 C4）。
   * <p>刻意**不新建页面、不新建入口体系**：只是把人送到既有的那条路上
   * （入库/盘点在那页，权限本来就只开给站长）。普通配送员看不到这个按钮 ——
   * 他既没有入库权限，也不该被引导去做站长的事。</p>
   */
  onCallStockStation() {
    const context = this.completionContext()
    return callStockStation(this.data.orderInfo, getApp().globalData.userInfo, get, () => this.completionContextCurrent(context))
  },

  onGoInventory(e) {
    const app = getApp()
    const globalData = app && app.globalData || {}
    const role = globalData.isLogin && globalData.userInfo ? globalData.userInfo.role : null
    if (role !== 'STATION_MANAGER') {
      wx.showToast({ title: '请让站长补货后再送', icon: 'none' })
      return
    }
    const context = this.completionContext()
    const url = inventoryUrl(this.data.orderInfo, globalData.userInfo, e && e.currentTarget.dataset.id)
    if (!url || !this.completionContextCurrent(context)) return
    this._inventoryReturnContext = context
    wx.navigateTo({ url, fail: () => {
      if (this._inventoryReturnContext === context) this._inventoryReturnContext = null
    } })
  },

  onActualChange(e) {
    const idx = parseInt(e.currentTarget.dataset.idx)
    const raw = e.detail.value
    const parsed = raw === '' ? '' : Number(raw)
    const val = typeof parsed === 'number' && !Number.isFinite(parsed) ? raw : parsed
    this._updateItemActual(idx, val)
  },

  onActualDecrease(e) {
    const idx = parseInt(e.currentTarget.dataset.idx)
    const item = this.data.items[idx]
    this._updateItemActual(idx, Math.max(0, (Number(item.actual) || 0) - 1))
  },

  onActualIncrease(e) {
    const idx = parseInt(e.currentTarget.dataset.idx)
    const item = this.data.items[idx]
    this._updateItemActual(idx, (Number(item.actual) || 0) + 1)
  },

  _updateItemActual(idx, val) {
    const items = [...this.data.items]
    const item = { ...items[idx], actual: val }
    const valid = Number.isSafeInteger(val) && val >= 0 && Number.isSafeInteger(item.expected)
    item.discrepancy = valid ? item.expected - val : null
    if (valid && item.discrepancy <= 0) {
      item.reasons = []
      item.reasonQtySum = 0
    }
    items[idx] = item
    this.setData({ items })
  },

  /** 已填原因按数量合计；不要求补齐未知差额（design/16 C-02）。 */
  _reasonSum(item) {
    return (item.reasons || []).reduce((s, r) => s + (Number(r.qty) || 0), 0)
  },

  _updateReasonOptions() {
    const idx = this.data.currentReasonItemIdx
    if (idx < 0) return
    const item = this.data.items[idx]
    const missing = item.expected - item.actual
    const used = this._reasonSum(item)
    // 闸门按**数量之和**，不再按"原因条数"：原来 1 条原因 × 3 桶就被当成"3 桶配额用完了"，
    // 于是"少 3 桶只勾 1 条原因"在前端就通不过；反过来把一条改成 3 桶后又能再加两条。
    const reasonOptions = REASON_OPTIONS.map(r => ({
      ...r,
      checked: item.reasons.some(reason => reason.key === r.key),
      disabled: !item.reasons.some(reason => reason.key === r.key) && used >= missing
    }))
    this.setData({ reasonOptions })
  },

  onOpenReasonPicker(e) {
    const idx = parseInt(e.currentTarget.dataset.idx)
    this.setData({ showReasonPicker: true, currentReasonItemIdx: idx }, () => {
      this._updateReasonOptions()
    })
  },

  onCloseReasonPicker() {
    this.setData({ showReasonPicker: false, currentReasonItemIdx: -1 })
  },

  onSelectReason(e) {
    const reasonKey = e.currentTarget.dataset.key
    const idx = this.data.currentReasonItemIdx
    if (idx < 0) return

    const items = [...this.data.items]
    const item = items[idx]
    const missing = item.expected - item.actual

    const existingIdx = item.reasons.findIndex(r => r.key === reasonKey)
    if (existingIdx >= 0) {
      item.reasons.splice(existingIdx, 1)
    } else {
      const used = this._reasonSum(item)
      if (used < missing) {
        // 新选一项时**预填当前还没分配的缺口**（不是写死 1 桶）：少 3 桶选"客户留存"
        // 大多是 3 桶，让人再手改三次是白费功夫；数量仍可改（契约 C2）。
        item.reasons.push({ key: reasonKey, qty: missing - used })
      }
    }
    item.reasonQtySum = this._reasonSum(item)
    this.setData({ items }, () => {
      this._updateReasonOptions()
    })
  },

  onReasonQtyChange(e) {
    const { idx, ridx } = e.currentTarget.dataset
    const raw = e.detail.value
    const parsed = raw === '' ? '' : Number(raw)
    const val = typeof parsed === 'number' && !Number.isFinite(parsed) ? raw : parsed
    const items = [...this.data.items]
    items[idx].reasons[ridx].qty = val
    items[idx].reasonQtySum = this._reasonSum(items[idx])
    this.setData({ items }, () => {
      this._updateReasonOptions()
    })
  },

  onRemoveReason(e) {
    const { idx, ridx } = e.currentTarget.dataset
    const items = [...this.data.items]
    items[idx].reasons.splice(ridx, 1)
    items[idx].reasonQtySum = this._reasonSum(items[idx])
    this.setData({ items })
  },

  onSelectCollected(e) {
    if (this.data.partialCashBusy || this.data.partialCashRetry) return
    const val = e.currentTarget.dataset.value === 'true'
    this.setData({ partialCashOpen: false, collected: val, collectedChosen: true,
      ...deliveryCompletionView(this.data.orderInfo, this.data.needCollect, val, true) })
  },

  restorePartialCash() {
    const { orderId, orderLoaded, needCollect } = this.data
    if (!orderId || !orderLoaded || !needCollect || this._completionHidden) return
    const record = writeRecovery.read(orderId)
    const report = writeRecovery.reportPayload(record)
    if (report && report.reasonKey === 'partial_cash') {
      this.setData({ partialCashOpen: true, partialCashRetry: true, partialCashInput: report.note,
        partialCashSent: '', collected: false, collectedChosen: false })
    } else if (!record && this.data.partialCashRetry) {
      this.setData({ partialCashRetry: false })
    }
  },

  onOpenPartialCash() {
    if (this.data.resultState === 'success' || !this.data.orderLoaded || !this.data.needCollect || this.data.partialCashBusy) return
    this.setData({ partialCashOpen: true, collected: false, collectedChosen: !!this.data.partialCashSent,
      ...deliveryCompletionView(this.data.orderInfo, true, false, !!this.data.partialCashSent) })
  },
  async loadPartialReceipt() {
    if (!this.data.needCollect || !this.data.orderLoaded || this._completionHidden) return
    const ctx = this.completionContext(), seq = this._cashReadSeq = (this._cashReadSeq || 0) + 1
    const current = () => seq === this._cashReadSeq && this.completionContextCurrent(ctx)
    this.setData({ partialReadState: 'loading' })
    try {
      const response = await get('/api/delivery/my-problem-receipts', { partialCashOrderId: ctx.orderId })
      if (!current()) return
      if (!response || ![0, 200].includes(response.code) || !Array.isArray(response.data)) throw Error()
      const row = response.data[0]
      const amount = row && String(row.orderId) === String(ctx.orderId)
        && /^部分收款待核实：本单累计实收 ¥(\d+\.\d{2})，应收 ¥\d+(?:\.\d+)?$/.exec(row.staffNote)
      if (row && !amount) throw Error()
      this.setData({ lastPartialAmount: amount ? amount[1] : '', lastPartialStatus: row && row.statusText || '', partialReadState: 'ready' })
    } catch (_) {
      if (current()) this.setData({ partialReadState: 'error' })
    }
  },
  onUsePreviousPartial() {
    if (!this.data.lastPartialAmount || this.data.partialReadState !== 'ready' || this.data.partialCashRetry ||
        this.data.partialCashBusy || this.clearChangedOrderOwner()) return
    this.setData({ partialCashOpen: true, partialCashSent: this.data.lastPartialAmount, collected: false,
      collectedChosen: true, ...deliveryCompletionView(this.data.orderInfo, true, false, true) })
  },
  onPartialCashInput(e) {
    if (!this.data.partialCashBusy && !this.data.partialCashRetry && !this.data.partialCashSent) this.setData({ partialCashInput: e.detail.value })
  },
  async onReportPartialCash() {
    const { orderInfo, partialCashInput, partialCashOpen, partialCashBusy, partialCashSent } = this.data
    if (this.data.resultState === 'success' || !partialCashOpen || partialCashBusy || partialCashSent || !orderInfo || !this.data.needCollect
        || !this.data.orderLoaded || Number(orderInfo.status) !== 2 || this.clearChangedOrderOwner()) return
    const due = Number(orderInfo.collectAmount != null ? orderInfo.collectAmount : (Number(orderInfo.paymentMethod) === 2 ? orderInfo.totalAmount : null))
    const raw = String(partialCashInput).trim()
    const amount = Number(raw)
    if (!/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(raw) || amount <= 0 || !Number.isFinite(due) || amount >= due) {
      wx.showToast({ title: '请填小于应收的实收金额', icon: 'none' }); return
    }
    const context = this.completionContext()
    const current = () => this.completionContextCurrent(context)
    const formatted = amount.toFixed(2)
    if (!this.data.partialCashRetry) {
      if (this.data.partialReadState === 'loading' || this.data.partialReadState === 'error') return
      if (formatted === this.data.lastPartialAmount) { this.onUsePreviousPartial(); return }
    }
    this.setData({ partialCashBusy: true })
    try {
      const receipt = await reportDeliveryProblem(context.orderId, { order: orderInfo, partialAmount: formatted, isCurrent: current })
      if (!current()) return
      if (receipt) this.setData({ partialCashInput: formatted, partialCashSent: formatted, lastPartialAmount: formatted, lastPartialStatus: '',
        partialReadState: 'ready', partialCashRetry: false,
        collected: false, collectedChosen: true, ...deliveryCompletionView(orderInfo, true, false, true) })
      else this.restorePartialCash()
    } finally {
      if (this.sameCompletionOwner(context) && !this._completionDestroyed) this.setData({ partialCashBusy: false })
    }
  },

  onNoteInput(e) {
    this.setData({ noteText: e.detail.value })
  },

  /* ==================== 楼层数 + 楼梯凭证（v43）====================
   * 为什么要有这两样：楼层补贴是给配送员的钱，只有他知道自己爬了几层 ——
   *   ① 楼层数**选填**：有楼层就填、没有就不填；不填时后端沿用客户地址里的楼层；
   *   ② 照片**不强制**（产品决定），但拍一张站得住脚 —— 与客户扯皮时（"你不是说 6 楼吗"）
   *      这是唯一的凭证，站长也可以事后补传。
   * ⚠️ 它不影响向客户收的楼层费 —— 那笔钱在下单时就按地址快照了。
   *
   * [2026-09-26 产品口径] 这一块**从"常显"改成"有争议才展开"**（原注释记的是旧判据
   * "藏进更多里人会跳过不填 = 少拿钱"）。产品原话：「楼层数藏在下面吧……不过楼层我觉得
   * 一般没有不清楚的现象，做成楼梯有争议时触发吧，楼梯凭证也一起」。
   * 兜底（防止"该填而没人提醒"）：地址**没写清有没有电梯**时载入即自动展开并说明原因，
   * 见 loadOrder 里的 elevatorUnknown。**改回常显前先回去读这句产品原话。**
   */
  onFloorInput(e) {
    this.setData({ reportedFloor: e.detail.value })
  },

  /** 「楼梯 / 楼层有争议」→ 展开楼层块（同时把楼梯凭证一起给出来） */
  onOpenFloorDispute() {
    this.setData({ floorBlockOpen: true })
  },

  onAddFloorPhoto() {
    const uploadOrderId = this.data.orderId
    if (this.data.floorPhotos.length >= 3 || this.data.floorUploading) return
    const { upload, chooseImages, isUploadSessionCurrent } = require('../../utils/upload')
    const { API } = require('../../config/api')
    chooseImages({
      count: 3 - this.data.floorPhotos.length,
      sizeType: ['compressed'],
      success: async (res) => {
        if (Number(this.data.orderId) !== Number(uploadOrderId)) return
        this.setData({ floorUploading: true })
        const uploads = res.tempFilePaths.map(p => upload({
          filePath: p, session: res.uploadSession,
          url: API.ORDER_IMAGE_UPLOAD,
          name: 'file',
          // 3 = 楼梯凭证（1 正常送达 / 2 异常），后端 order_image.type 的注释里有
          formData: { orderId: uploadOrderId, type: 3 }
        }).then(r => r.data.url))
        try {
          const urls = await Promise.all(uploads)
          if (!isUploadSessionCurrent(res.uploadSession) || Number(this.data.orderId) !== Number(uploadOrderId)) return
          this.setData({ floorPhotos: Array.from(new Set(this.data.floorPhotos.concat(urls.filter(Boolean)))) })
        } catch (err) {
          this.refreshUploadRecovery()
          if (!isUploadSessionCurrent(res.uploadSession) || Number(this.data.orderId) !== Number(uploadOrderId)) return
          wx.showToast({ title: err.message || '上传失败', icon: 'none' })
        } finally {
          if (isUploadSessionCurrent(res.uploadSession) && Number(this.data.orderId) === Number(uploadOrderId)) this.setData({ floorUploading: false })
        }
      }
    })
  },

  onPreviewFloorPhoto(e) {
    const { index } = e.currentTarget.dataset
    wx.previewImage({ current: this.data.floorPhotos[index], urls: this.data.floorPhotos })
  },

  onRemoveFloorPhoto(e) {
    const { index } = e.currentTarget.dataset
    this.setData({ floorPhotos: this.data.floorPhotos.filter((_, i) => i !== index) })
  },

  onAddPhoto() {
    const uploadOrderId = this.data.orderId
    if (this.data.photos.length >= 3 || this.data.uploading) return
    const { upload, chooseImages, isUploadSessionCurrent } = require('../../utils/upload')
    const { API } = require('../../config/api')
    chooseImages({
      count: 3 - this.data.photos.length,
      sizeType: ['compressed'],
      success: async (res) => {
        if (Number(this.data.orderId) !== Number(uploadOrderId)) return
        this.setData({ uploading: true })
        const uploads = res.tempFilePaths.map(p => upload({
          filePath: p, session: res.uploadSession,
          url: API.ORDER_IMAGE_UPLOAD,
          name: 'file',
          formData: { orderId: uploadOrderId, type: 1 }
        }).then(r => r.data.url))
        try {
          const urls = await Promise.all(uploads)
          if (!isUploadSessionCurrent(res.uploadSession) || Number(this.data.orderId) !== Number(uploadOrderId)) return
          this.setData({ photos: Array.from(new Set(this.data.photos.concat(urls.filter(Boolean)))) })
        } catch (err) {
          this.refreshUploadRecovery()
          if (!isUploadSessionCurrent(res.uploadSession) || Number(this.data.orderId) !== Number(uploadOrderId)) return
          wx.showToast({ title: err.message || '上传失败', icon: 'none' })
        } finally {
          if (isUploadSessionCurrent(res.uploadSession) && Number(this.data.orderId) === Number(uploadOrderId)) this.setData({ uploading: false })
        }
      }
    })
  },

  onPreviewPhoto(e) {
    const { index } = e.currentTarget.dataset
    wx.previewImage({ current: this.data.photos[index], urls: this.data.photos })
  },

  onRemovePhoto(e) {
    const { index } = e.currentTarget.dataset
    this.setData({ photos: this.data.photos.filter((_, i) => i !== index) })
  },

  _canCompleteWithCollection() {
    const view = deliveryCompletionView(this.data.orderInfo, this.data.needCollect, this.data.collected, this.data.collectedChosen)
    if (!view.completionBlocked) return true
    wx.showToast({ title: '请先收齐本单应收款，再确认交桶', icon: 'none' })
    return false
  },

  _validate() {
    if (this.data.needCollect && this.data.partialCashOpen && !this.data.partialCashSent) {
      wx.showToast({ title: '请先把实收金额交给站长', icon: 'none' }); return false
    }
    // 钱的事实必须先被确认（契约 C1）：本单还要收款时，"收了没"不许有默认值。
    if (this.data.needCollect && !this.data.collectedChosen) {
      wx.showToast({ title: '请选择实际收款情况', icon: 'none' })
      return false
    }
    if (!this._canCompleteWithCollection()) return false
    for (let i = 0; i < this.data.items.length; i++) {
      const item = this.data.items[i]
      if (item.expected === null) {
        wx.showToast({ title: '请重新读取应回桶数', icon: 'none' })
        return false
      }
      const missing = item.expected - item.actual
      if (!Number.isInteger(item.actual) || item.actual < 0) {
        wx.showToast({ title: '实回桶数请填非负整数', icon: 'none' })
        return false
      }
      // 2026-10-05：旧“原因须补齐”阻断合法送达；原因选填，只校验人已填写的事实。
      const reasons = item.reasons || []
      if (reasons.some(r => !REASON_OPTIONS.some(option => option.key === r.key)
          || !Number.isInteger(r.qty) || r.qty <= 0)) {
        wx.showToast({ title: '请选择异常原因，数量须为正整数；无需说明可移除', icon: 'none' })
        return false
      }
      const totalReasonQty = this._reasonSum(item)
      if (totalReasonQty > Math.max(0, missing)) {
          wx.showToast({
            title: `${item.productName} 原因合计不能超过少回差额`,
            icon: 'none'
          })
          return false
      }
    }
    return true
  },

  onJumpToCollection() {
    if (!this.data.needCollect || this.data.collectedChosen || this.data.submittingComplete || this.data.checkingCompletion) return
    wx.showToast({ title: '请选择实际收款情况', icon: 'none' })
    if (typeof wx.pageScrollTo === 'function') wx.pageScrollTo({ selector: '#delivery-collection', duration: 200, fail() {} })
  },

  async onConfirmComplete() {
    if (this.clearChangedOrderOwner() || this._completionHidden || this.data.checkingCompletion
      || this.data.submittingComplete || this.completionActionCurrent(this._completionAction)) return
    const action = { context: this.completionContext(), used: false, verifiedRetry: false, stage: 'checking' }
    this._completionAction = action
    if (this.data.resultState === 'unknown' && !await this.verifyCompletionRetry(action)) {
      if (this._completionAction === action) this._completionAction = null
      return
    }
    if (!this.completionActionCurrent(action)) return
    if (!this.data.orderLoaded || !this.data.orderId || !this.data.orderInfo) {
      this._completionAction = null
      wx.showToast({ title: '订单未加载完成', icon: 'none' })
      return
    }
    if (!this._validate()) { this._completionAction = null; return }

    // 回桶数与完成配送共用一次确认；收款仍须在页面上明确选择。
    this._showConfirmDialog(action)
  },

  _showConfirmDialog(action) {
    if (!this._canCompleteWithCollection()) { this._completionAction = null; return }
    if (!this.completionActionCurrent(action)) return
    action.stage = 'confirm'
    const { items, needCollect, collected, orderInfo } = this.data
    const view = deliveryCompletionView(orderInfo, needCollect, collected, this.data.collectedChosen)
    let s = ''
    items.forEach(it => {
      if (it.expected === 0 && it.actual === 0) return   // 首单押金桶：不占摘要
      s += `${it.productName}：应回 ${it.expected} 桶，实回 ${it.actual} 桶`
      if (it.discrepancy !== 0) {
        s += `（${it.discrepancy > 0 ? '少' : '多'}${Math.abs(it.discrepancy)}）`
      }
      s += '\n'
    })
    if (needCollect) {
      // 现金未收时**不许**写成"订单已结清"（契约 C2）：账户上这单还是待收款。
      const collectAmount = orderInfo && (orderInfo.paymentMethod === 3 ? orderInfo.collectAmount : orderInfo.totalAmount)
      const amountText = collectAmount != null ? ` ¥${collectAmount}` : ''
      s += collected ? `✓ 已收款${amountText}` : (this.data.partialCashOpen && this.data.partialCashSent
        ? `实收已报 ¥${this.data.partialCashSent}，本单待核实` : `⚠ 已送达，待收款${amountText}`)
      s += '\n'
      if (orderInfo && orderInfo.depositAmount > 0) s += `含押金 ¥${orderInfo.depositAmount}\n`
    } else if (orderInfo && orderInfo.payStateText) {
      s += `${orderInfo.payStateText}\n`
    }
    // 配送结果遵循后端 completeDelivery：现金未收记为 DELIVERED，已收/已付记为 COMPLETED。
    // 两种结果都会在配送状态 CAS 成功后记计件工钱；本次配送操作没有撤回通道。
    s += '\n' + view.confirmationResultText
    s += '\n计件工钱在配送完成后记账，本次配送操作不能撤回。'

    showBusinessModal({ cancelColor: '#637083',
      title: '确认完成配送',
      content: s.trim(),
      confirmText: '确认完成',
      confirmColor: '#1264D6',
      success: async (res) => {
        if (!this.completionActionCurrent(action) || action.stage !== 'confirm') return
        if (!res.confirm) { this._completionAction = null; return }
        return this._doSubmit(action)
      },
      fail: () => { if (this._completionAction === action) this._completionAction = null }
    })
  },

  onVerifyOriginalOrder() {
    if (!this.data.orderId || this.data.submittingComplete) return
    wx.navigateTo({ url: `/pages/order/detail?id=${this.data.orderId}` })
  },

  async verifyCompletionRetry(action) {
    if (this.data.checkingCompletion || this.data.submittingComplete || !this.completionActionCurrent(action)) return false
    const orderId = action.context.orderId, current = () => this.completionActionCurrent(action)
    this.setData({ checkingCompletion: true })
    try {
      const res = await getOrderDetail(orderId)
      if (!current()) return false
      const order = res && res.data
      if (!order || String(order.id) !== String(orderId)) throw new Error('原订单尚未核实')
      if (Number(order.status) !== 2) {
        showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  title: '请核对原订单', content: [3, 4].includes(Number(order.status)) ? '原订单已送达或已完成，无需重复提交。请打开原订单查看收款与交付记录。' : '原订单当前不是配送中，请打开原订单核对最新状态。', showCancel: false, confirmText: '知道了' })
        return false
      }
      // 核实只授权本次确认；保留未知提示和原输入，最终写入前仍须核对同一会话、页面和订单。
      action.verifiedRetry = true
      return true
    } catch (err) {
      if (current()) wx.showToast({ title: '原订单尚未核实，请稍后重试，勿重复交付', icon: 'none' })
      return false
    } finally { if (current()) this.setData({ checkingCompletion: false }) }
  },

  async _doSubmit(action) {
    if (this.clearChangedOrderOwner() || this._completionHidden || action && !this.completionActionCurrent(action)) return
    // 已打开的旧确认框也不能绕过未知结果核实。
    if (this.data.resultState === 'success' || this.data.resultState === 'unknown' && !(action && action.verifiedRetry)) return
    // 模板禁用与确认摘要之外再守一次，旧弹窗回调或直接触发也不能提交未收齐的新押金单。
    if (!this._canCompleteWithCollection()) { if (this._completionAction === action) this._completionAction = null; return }
    // 防连点（契约：重复点击不重复出库/回桶/计件）。服务端还有状态 CAS 兜底
    // （第二次会拿到"该订单当前状态不可完成配送"），但那会让配送员在**已经成功**之后
    // 看到一个红色报错弹窗——所以闸门放在客户端这里。
    if (this.data.submittingComplete) {
      return
    }
    if (action) { action.used = true; this._completionAction = null }
    const { orderId, items, noteText, collected, needCollect, reportedFloor, orderInfo } = this.data
    const flight = { context: this.completionContext(),
      collectionReceipt: needCollect === true && collected === false && orderInfo && orderInfo.hasOrderBarrelPurchase !== true,
      ownOrder: ownReceiptOrder(orderInfo, orderId) }
    this._completionWriteFlight = flight
    this.setData({ submittingComplete: true, resultState: 'submitting', unknownHint: '' })

    const itemReturns = items.map(it => ({
      orderItemId: it.id,
      productName: it.productName,
      expected: it.expected,
      actual: it.actual,
      reasons: it.reasons.map(r => ({ key: r.key, qty: Number(r.qty) || 0 }))
    }))

    wx.showLoading({ title: '提交中...' })
    this._completionLoadingFlight = flight
    try {
      await completeOrder(orderId, {
        itemReturns,
        note: noteText,
        // 非现金单在服务端本来就不看这个字段；仍显式给 true 是为了不把"未收款"误传给别的方式。
        // 现金单必须是人选过的值（_validate 已保证）。
        collected: needCollect ? collected : true,
        // v43：楼层数选填（有就填、没有不填）。填了才是楼层补贴的依据，
        // 与客户地址里填的不一致时后端会在收益明细里标记出来（防虚报）。
        reportedFloor: reportedFloor === '' || reportedFloor === null ? null : Number(reportedFloor)
      })
      if (this._completionLoadingFlight === flight) { wx.hideLoading(); this._completionLoadingFlight = null }
      // 2026-10-26：晚回执曾在其他页面弹成功并返回两层；请求保留，提示与导航只归原生命周期。
      const receipt = { ...flight, state: 'success' }
      if (!this.completionContextCurrent(flight.context)) {
        this._completionReceipt = receipt
        return
      }
      this.applyCompletionSuccess(receipt, true)
    } catch (err) {
      // 停在原页、保留现场填写的内容，让人按提示改（契约 C3：给能做的下一步，不吞异常）。
      // 服务端文案已按 C3 改成"一句事实 + 订单号"，内部术语只留在后端日志里。
      if (this._completionLoadingFlight === flight) { wx.hideLoading(); this._completionLoadingFlight = null }
      // [2026-09-27 走查 D03 修] 失败与**结果未知**必须分开：
      //   · 网络断开/超时 ⇒ 请求可能已经送到服务端（订单可能已经完成），
      //     这时**不能**显示失败、更不能让人盲目重提交（重复提交虽被 CAS 挡住，但那会给出误导性的报错）；
      //   · 业务拒绝（备货不齐、状态已变）⇒ 服务端明确回了"没做成"，是失败，可以改了再提交。
      // 以请求层的是否可能执行、响应完整性和业务拒绝元数据为准；中文网络文案只兼容旧错误。
      const msg = (err && err.message) || ''
      // 2026-10-22：展示文案不能决定写入结果。服务异常/损坏回执同样可能已经登记，保留核实入口。
      const isNetwork = err && err.requestMayHaveOccurred !== false && !err.businessRejected && (
        err.requestMayHaveOccurred === true || msg.indexOf('网络') === 0 || msg.indexOf('网络超时') >= 0
        || err.malformedResponse || err.sessionChanged || Number(err.statusCode) >= 500 || Number(err.backendCode) >= 500)
      if (!this.completionContextCurrent(flight.context)) {
        this._completionReceipt = { context: flight.context, state: isNetwork ? 'unknown' : 'failed',
          hint: isNetwork ? '原送达提交结果待核实，请打开原订单查看最新状态，勿重复交付。'
            : '原送达提交未能完成：' + (msg || '请核对原订单后重试') }
        return
      }
      if (isNetwork) {
        this.setData({
          resultState: 'unknown',
          unknownHint: '配送结果可能已登记，请核实原订单。已送达或已完成时无需重提；仍在配送中可沿用原内容重试。'
        })
        showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
          title: '送达结果待确认',
          content: '提交结果待核实，请先核实原订单，避免重复交付。',
          showCancel: false,
          confirmText: '知道了'
        })
      } else {
        this.setData({ resultState: 'failed' })
        showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
          title: '没能完成配送',
          content: msg || '提交失败，请检查网络后重试',
          showCancel: false,
          confirmText: '知道了'
        })
      }
    } finally {
      // 成功/失败都要放开闸门，否则失败后连重试都点不动
      if (this._completionWriteFlight === flight) {
        this._completionWriteFlight = null
        if (!this._completionDestroyed && this.sameCompletionOwner(flight.context)) this.setData({ submittingComplete: false })
        this.syncCompletionReceipt()
      }
    }
  }
}, 'order')
})
