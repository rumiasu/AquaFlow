const { captureSubmittedCart, consumeSubmittedCart } = require('../../utils/submitted-cart')
const { showBusinessModal } = require('../../utils/business-dialog')
const { getProductDetail, getStationProducts } = require('../../api/product')
const { getOrderDetail } = require('../../api/order')
const { getAddresses } = require('../../api/address')
const { getBarrelSummary, getBarrelSummaryByType } = require('../../api/barrel')
const { getTicketAccounts } = require('../../api/ticket')
const { createOrder, createPayment } = require('../../api/order')
const { getQuote } = require('../../api/payment')
const { getStationPublicPhone, getStationStatus } = require('../../api/station')
const { getTemplates } = require('../../api/template')
const { submitEnterpriseApply, getMyEnterpriseApplies } = require('../../api/enterprise')
const { stationStorage, payMethodStorage, selectedAddressStorage, deliveryAddressStorage } = require('../../utils/storage')
const { resolveStationId } = require('../../utils/station')
const { getCustomerId, captureSession, isCurrentSession } = require('../../utils/token')
const { simulationAllowed } = require('../../utils/payment-channel')
const firstAddress = require('../../utils/first-checkout-address')
const { formatAddress } = require('../../utils/address')
const { itemUnit } = require('../../utils/order-item-view')
const { retailOffer, promotionGroupCounts } = require('../../utils/quantity-promotion')
const orderIntent = require('../../utils/orderIntent')
const { createOrderResultNavigator } = require('../../utils/order-result-navigation')
const { errorText } = require('./visual')
const appearance = require('../../utils/spring-appearance')
const motion = require('../../utils/spring-motion')
const app = getApp()

function retailLines(products) {
  const groupCounts = promotionGroupCounts(products, p => p.quantity)
  return products.map(product => {
    const quantity = product.quantity
    const offer = retailOffer(product, quantity, groupCounts)
    const subtotal = (Number(offer.displayPrice) || 0) * quantity
    return { ...product, ...offer, subtotal, subtotalText: subtotal.toFixed(2) }
  })
}

// 快捷短语只编辑原备注；按完整分句匹配，避免把“不要放门口”当作已选。
const QUICK_NOTES = ['放门口', '到前电话', '请勿按门铃']
const NOTE_MAX_LENGTH = 140
function quickNoteOptions(note) {
  const clauses = String(note || '').split(/[；;\n]/).map(part => part.trim())
  return QUICK_NOTES.map((label, id) => ({ id, label, selected: clauses.indexOf(label) >= 0 }))
}
function toggleQuickNote(note, phrase) {
  const text = String(note || '')
  const parts = text.split(/([；;\n])/)
  if (parts.some((part, i) => i % 2 === 0 && part.trim() === phrase)) {
    // 从后向前只删除该短语及相邻分隔符，其余自由文字/空格保持原样。
    for (let i = parts.length - 1; i >= 0; i -= 2) {
      if (parts[i].trim() === phrase) parts.splice(i > 0 ? i - 1 : 0, 2)
    }
    return parts.join('')
  }
  return text + (text && !/[；;\n]\s*$/.test(text) ? '；' : '') + phrase
}

// 只清理展示占位值，原始规格和报价/提交字段保持原样。
function specTextOf(value) {
  if (value == null) return ''
  const text = String(value).trim()
  return /^(null|undefined)$/i.test(text) ? '' : text
}

// 同一次报价的不同告知全部保留；完全相同的提示只展示一次。
function checkoutWarningsOf(blocked, blockReason, feeWarnings, ticketShortfallHint) {
  const seen = new Set()
  return [blocked ? blockReason : '', ...feeWarnings, ticketShortfallHint].filter(text => {
    if (typeof text !== 'string' || !text.trim() || seen.has(text.trim())) return false
    seen.add(text.trim())
    return true
  })
}

/**
 * 从建单响应里取**合法订单号**（契约 A1 的硬要求）。
 * <p>形状以实际 API 为准：`OrderCreateResult.orderId` 是 Long ⇒ JSON 里是数字；
 * 兼容服务端可能把它序列化成数字字符串的情况，但**绝不接受**对象 / 空值 / 非法字符串。
 * 旧写法 `orderRes.data?.orderId || orderRes.data || null` 会把整个响应对象当成订单号。</p>
 */
function pickOrderId(data) {
  if (!data || typeof data !== 'object') return null
  const v = data.orderId
  if (typeof v === 'number' && isFinite(v) && v > 0) return v
  if (typeof v === 'string' && /^[0-9]+$/.test(v) && Number(v) > 0) return Number(v)
  return null
}

/** 首发的事务性业务拒绝可确认本次未建单；幂等冲突/重复提交可能已有历史单，不能据此解锁。 */
function isDefiniteFirstOrderRejection(error) {
  const diagnostic = error && (typeof error.originalMessage === 'string' ? error.originalMessage : error.message)
  return !!error && error.businessRejected === true && typeof diagnostic === 'string' && !!diagnostic.trim()
    && !/(幂等|已提交过|重复提交|重复请求|请求摘要|内容不同)/.test(diagnostic)
}

/**
 * 「刚才已经下过一模一样的一单」的保护窗口（毫秒）。
 *
 * <p>[2026-09-26 实测缺陷] 客户在开发者工具里点了 3 下「立即下单」，**成交 3 单**
 * （订单 37/38/39，`request_digest` 完全相同、幂等键三个都不一样，各扣一次库存与押金）。
 * 根因不是"连点没防住"——`submitting` 闸门只管"请求还没回来的那几秒"；而
 * `orderIntent.clear()` 在**建单成功那一刻**就把键清了，于是同一页面上再点一次 =
 * 新键 = 新单（旧用例「成功建单之后：下一次提交是新意图」正是在守护这个行为）。</p>
 *
 * <p>窗口取 10 分钟：比"手滑连点"宽得多，又短于正常复购的间隔。窗口内提交**同一份内容**
 * 时不再静默下单，而是先问一句；选了"再下一单"才换新键（见 {@link #_createOrder}）。</p>
 */
const RECENT_ORDER_WINDOW_MS = 10 * 60 * 1000

/** 「刚刚下过的那一单」在本地的存放键（页面重进后闸门仍要生效，见 _rememberSubmittedOrder）。 */
const RECENT_ORDER_KEY = 'recentOrder.v1'

Page({
  data: {
    appearance: 'light', appearancePreference: 'system', springMotion: 'light', springVisible: false,
    loading: true,
    items: [],
    products: [],
    removedProducts: [],
    productsError: '', productsLoading: false,
    address: null,
    addressText: '',
    checkoutWarnings: [],
    quoteBlockSummary: '',
    quoteBlockDetail: '',
    note: '',
    quickNotes: quickNoteOptions(''),
    barrelByType: [],
    barrelSummary: [],
    stationId: null,
    stationName: '',
    stationNameStationId: null,
    // 金额校准相关
    totalWaterCost: 0,
    // 非桶装押金合计：后端 quote 的 barrelDeposit 键（历史误称）装着它，2026-09-19 起恒为 0，
    // 只用于支付请求的兼容字段（后端会用订单金额重算、丢弃客户端值），页面上不再展示
    totalDeposit: 0,
    extraDepositBuckets: 0,
    extraDepositAmount: 0,
    totalAmount: 0,
    // 水站营业状态提示（软状态）：有值时页面顶部显示横幅，**不阻断下单**
    stationStatusHint: '',
    stationDeliveryHours: null,
    totalWaterCostText: '0.00',
    extraDepositAmountText: '',
    totalAmountText: '0.00',
    // 支付方式：枚举以后端 PayMethod 为准 —— 1=微信 2=现金(货到付款) 3=水票。
    // 历史 bug：这里曾按「1微信 2水票 3货到付款」自造映射，与后端 2/3 恰好相反，
    // 导致默认项（2）被后端判为现金而撞上货到付款授权校验 → 新客户 100% 下单失败；
    // 选"货到付款"(3) 反被当成水票 → 下单即视同已付、无人收款。
    // 现在选项与文案一律由服务端 /api/payments/quote 的 methods 下发，前端不再自带映射。
    // [2026-09-19] 默认值不是写死的 3，而是**上次用过的支付方式**（本地偏好，见 utils/storage.js）；
    // 首次下单没有记录时回到 3（水票），再由 refreshQuote 按后端下发的 enabled 校正。
    selectedMethod: payMethodStorage.get() || 3,
    payMethods: [],
    quoteLoading: false,
    quoteReady: false,
    feeBreakdownReady: false,
    barrelPurchases: [], barrelPurchaseConfirmed: false,
    quoteError: '',
    quoteNeedsStation: false,
    // [2026-09-26] 收款渠道能力（后端 quote 的 wechatPay 原样存下来）：建单成功后要不要对
    // **同一张订单**发起 createPayment，判据是这里的 enabled（= 服务端模拟渠道开着），
    // 前端不按 id===1 猜渠道、也不碰真实 wx.requestPayment。null = 还没报价，按"不可用"处理。
    wechatPay: null,
    // [2026-09-19] 水票抵扣预览（后端 quote 下发，仅当选中水票时有值）：
    // 产品口径「水票支付时不显示计费，只计费除去水票的部分」靠它实现 ——
    // 金额一律后端算，前端只渲染，绝不在前端做抵扣算术。
    ticketPay: null,
    ticketCoverText: '',      // 「水票抵扣 N 张 · ¥X」（仅整单可被票结清时才有值）
    ticketShortfallHint: '',  // 票不足时的一句结论（后端下发）
    payableAmountText: '0.00',// 计费区展示的"这次要付"的金额；真实订单金额看 totalAmountText
    payableAmountLabel: '本次需付',
    isTicketPay: false,       // 当前是否选中水票（决定计费区怎么渲染）
    submitting: false,
    // 幂等键：**一次下单意图 = 一个键**。见 utils/orderIntent.js 的说明：
    // 只有"明确换了站/地址/商品/付款方式"或"这一单已经成功建出来"才换新键；
    // 缺货未确认、超时、响应丢失、点了重试都继续用同一个键（否则重试会变成第二张单）。
    idempotencyKey: '',
    // 刚刚成功建出来的那一单（{orderId, fingerprint, at, paid}）；**购物车没动时**页面据此显示
    // "已下单"态（按钮变「继续支付/查看订单」）。做成业内主流形态的关键：
    // 重复提交不是靠确认框拦，而是**这个状态让"再下一单"没有入口**。
    // 判据见 _pendingOrderForCurrentCart（指纹 = 客户+水站+地址+商品+支付方式）。
    lastSubmittedOrder: null,
    // 原单编号与支付事实投影给 wxml：pendingOrderId 为 null = 正常「立即下单」
    pendingOrderId: null,
    pendingOrderPaid: false,
    pendingOrderPaymentState: 'unknown',
    orderNavigationBusy: false,
    orderNavigationError: '',
    orderNavigationRecoveryStyle: '',
    // ===== 缺货确认（契约 A1）：needConfirm=true 表示**还没建单**，绝不能当成功 =====
    showShortageConfirm: false,
    shortageItems: [],
    shortageText: '',
    // ===== 提交结果三态：'idle' / 'creating' / 'unknown'（服务端可能已建单但响应没回来）=====
    submitState: 'idle',
    unknownResultText: '',
    // 支付方式确认弹窗
    showOfflineConfirm: false,
    // 历史弹窗保持关闭；首次须知在页面内展示。
    showAssetConfirm: false,
    // [2026-10-06] 资产说明常驻折叠条状态（替代原弹窗）
    assetBarExpanded: true,
    // [2026-10-06] 综合确认弹窗（合并缺货/线下支付/配送中桶提醒）
    showUnifiedConfirm: false,
    unifiedConfirmType: '', // 'shortage' | 'offline' | 'inTransit' | 'mixed'
    // 首次资产告知的内容（全部来自 /api/payments/quote，前端不另写资产规则）
    assetNotice: { stationName: '', depositAmount: '0.00', buckets: 0, totalAmountText: '0.00' },
    // 桶与押金说明弹窗
    showAssetDetail: false,
    stationPhone: '',
    // 费用明细弹窗
    showDetailPopup: false,
    // 配送中桶提醒弹窗
    showInTransitReminder: false,
    inTransitReminderAck: false,   // 同一次进入页面只提示一次
    hasInTransitBarrels: false,
    // 企业身份提示（v50）：由服务端在报价里下发（金额达阈值且客户还不是企业身份时才有值），
    // 2026-10-28：提示改为内联入口；仅顾客主动进入时沿用原申请流程，不打断报价。
    enterpriseHint: '', enterpriseEntryError: '',
    // 数据没加载出来时的页面提示（空串 = 全部正常），见 _noteLoadError。
    loadError: '',
    // 收货地址**没加载出来**的原因（空串 = 拉到了）。与"确实没有地址"分开：
    // 两者都让 address 为空，但一句"请选择配送地址"会把接口失败说成用户没设地址。
    addressLoadError: '',
    addressLoading: false,
    hasExistingOrderAddresses: false
  },

  onLoad(options) {
    this._sourceCart = !!options && (options.source === 'cart' || options.cartOrigin === '1')
    if (!app.globalData.isLogin) {
      wx.redirectTo({ url: '/pages/login/index' })
      return
    }
    this._ticketRedemption = options.source === 'ticket' ? captureSession() : null
    if (this._ticketRedemption) {
      if (![options.stationId,options.productId].every(id => /^[1-9]\d*$/.test(String(id)) && Number.isSafeInteger(Number(id)))) {
        this.setData({ loading: false, checkoutOriginError: '水票商品或水站信息不完整，请返回水票明细。' })
        return
      }
      this.setData({ selectedMethod: 3 })
    }
    if (options.templateId != null && ![options.templateId, options.stationId].every(value => Number.isSafeInteger(Number(value)) && Number(value) > 0)) {
      this.setData({ loading: false, checkoutOriginError: '清单或水站信息不完整，请返回重新打开。' })
      return
    }

    // 一次下单意图 = 一个幂等键（提交失败/缺货重提/超时重试都复用）。
    // 键的持久化与比对在 utils/orderIntent.js：**按客户隔离**（换账号不会继承上一位客户的待确认请求），
    // 未决原件先核实；已知原单之后的真实新意图才换键，不能把 unknown 编辑当作安全新单。
    // 这里不再"进页面就生成一个新键"—— 那正是"离页重进 = 新意图 = 又下一单"的根因。
    this.setData({ idempotencyKey: '' })

    // 「刚刚下过的那一单」从本地读回来：不然"跳结果页 → 返回下单页"之后页面实例是新的、
    // "已下单"态就没了 —— 实测那次"点 3 下成交 3 单"正是这个形状。
    // 最近显示受窗口和当前指纹控制；历史成功回执保留供升级核实，不能与 unknown 混同。
    this._restorePendingOrderFromStorage()
    this._restoreOrderRequest()
    // 优先级：URL参数 > 全局临时站点 > 本地存储
    let stationId = null
    if (options.stationId) {
      const parsed = parseInt(options.stationId)
      if (!isNaN(parsed) && parsed > 0) {
        stationId = parsed
      }
    }
    if (!stationId && app.globalData.tempStationId) {
      stationId = app.globalData.tempStationId
    }
    if (!stationId) {
      stationId = stationStorage.getId()
    }
    if (stationId && !this._ticketRedemption) {
      app.globalData.tempStationId = stationId
    }
    this.setData({ stationId })

    if (!stationId || stationId <= 0) {
      this.setData({ loading: false })
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
        title: '请选择服务水站',
        content: '桶、水票和押金按水站分别记录，不能跨站使用。',
        confirmText: '去选站',
        cancelText: '取消',
        success: (res) => {
          if (res.confirm) {
            // [2026-09-18 修] `/pages/home/index` 是 tabBar 页面，**只能用 switchTab**。
            // 原来写 navigateTo，微信会直接 fail（控制台报 "can not navigateTo a tabbar page"）——
            // 用户点了「去选站」什么都不会发生，属"点击静默无反应"那一类（AGENTS §6）。
            wx.switchTab({ url: '/pages/home/index' })
          } else {
            wx.navigateBack()
          }
        }
      })
      return
    }

    if (options.templateId) {
      this._templateCheckout = { id: Number(options.templateId), stationId, session: captureSession() }
      this.loadCheckoutTemplate()
      return
    }
    if (options.reorderId) {
      this.loadReorder(parseInt(options.reorderId))
      return
    }

    let items = []
    if (options.source === 'cart') {
      const cart = app.getCart(stationId) || {}
      Object.keys(cart).forEach(pid => {
        const qty = parseInt(cart[pid]) || 0
        if (qty > 0) items.push({ productId: parseInt(pid), quantity: qty })
      })
    } else if (options.items) {
      try {
        items = JSON.parse(decodeURIComponent(options.items)) || []
      } catch (e) {
        // [2026-09-20 真机联调] 原来 `catch (e) { items = [] }`：跳转参数解析失败时商品清单直接为空，
        // 页面渲染成一张**空白结算页**，提交时再拦一句"请选择商品" —— 把"参数坏了"说成"你没选商品"。
        items = []
        console.error('[OrderCreate] 下单参数 items 解析失败:', e)
        this._noteLoadError('商品清单未能读取，请返回重新选择')
      }
    }
    if (options.productId && items.length === 0) {
      items = [{ productId: parseInt(options.productId), quantity: parseInt(options.quantity) || 1 }]
    }

    const addressId = options.addressId ? parseInt(options.addressId) : null
    this._shopCheckoutSession = options.shopCheckout === '1' && !this._ticketRedemption
      && (options.source === 'cart' || options.productId) ? captureSession() : null
    this._checkoutAddressSession = this._shopCheckoutSession
      || (options.source === '3' && this._sourceCart && !!options.items ? captureSession() : null)
    this._checkoutOnlyAddressId = options.checkoutAddressOnly === '1' && options.source === '3' && this._sourceCart ? addressId : null
    const specialNote = options.specialNote ? decodeURIComponent(options.specialNote) : ''
    this.setData({ items, note: specialNote, quickNotes: quickNoteOptions(specialNote), _preferAddressId: addressId })

    this.loadItemsProducts()
    this.loadAddress(addressId)
    this.loadBarrel()
  },

  onShow() {
    this._addressNavInFlight = false
    appearance.show(this, { nav: true })
    motion.show(this)
    const returning = this._quoteHidden === true
    this._orderNavigationHidden = false
    this._quoteHidden = false
    if (this.data.checkoutOriginError) return
    const originSession = this._ticketRedemption || (this._templateCheckout && this._templateCheckout.session)
    if (originSession && !isCurrentSession(originSession)) {
      this.invalidateQuote()
      this.setData({ items: [], products: [], address: null, addressText: '', note: '', loading: false,
        showUnifiedConfirm: false, showDetailPopup: false, showOfflineConfirm: false, showInTransitReminder: false,
        checkoutOriginError: this._ticketRedemption ? '登录账号已变化，请从水票明细重新订水。' : '登录账号已变化，请重新打开清单。' })
      return
    }
    if (this._templateCheckout && !this._templateReady) {
      if (returning) this.loadCheckoutTemplate()
      return
    }
    if (returning && this.data.stationId) this.loadStationStatus(this.data.stationId)
    // 2026-11-04：缓存地址之外，存活页面里的上一登录地址也不能留给新账号报价。
    if (this._addressSession && !isCurrentSession(this._addressSession)) {
      firstAddress.close(this)
      this._addressBookEmpty = false
      this._checkoutOnlyAddressId = null
      this._addressRequestSeq = (this._addressRequestSeq || 0) + 1
      this._addressNeedsReload = true
      this.invalidateQuote()
      this.setData({ address: null, addressText: '', addressLoadError: '', addressLoading: false, _preferAddressId: null, hasExistingOrderAddresses: false })
    }
    this._addressSession = captureSession()
    if (!this.isCurrentAddressCheckout() && this.data.hasExistingOrderAddresses) this.setData({ hasExistingOrderAddresses: false })
    const resume = firstAddress.take(this, 'shop', this.data.stationId, this.data.items)
    if (resume && (resume.stale || !this.isCurrentAddressCheckout()
      || this.data.submitting || this.data.pendingOrderId || this.data.submitState === 'unknown')) {
      this.invalidateQuote()
      this.setData({ address: null, addressText: '', addressLoading: false, _preferAddressId: null,
        checkoutOriginError: '地址已保存，但订单条件已变化，请返回重新核对。' })
      return
    }
    if (resume) {
      this._checkoutOnlyAddressId = resume.addressId
      this.setData({ _preferAddressId: resume.addressId })
      this.loadAddress(resume.addressId)
      if ((this.data.products || []).length) this.loadBarrel()
      return
    }
    // 后台期间作废的读取/确认，回到同一账号后重新核实，避免停在空白加载态。
    if (this._reorderNeedsReload && this._pendingReorder) {
      this._reorderNeedsReload = false
      const pending = this._pendingReorder
      if (isCurrentSession(pending.session)) this.loadReorder(pending.orderId)
      else this._pendingReorder = null
    }
    const selectedAddress = selectedAddressStorage.take(this._addressSession)
    if (selectedAddress) {
      // 2026-10-11：原先先按旧地址报价再换地址，旧结果可在新地址下恢复可提交；先失效并应用地址。
      this._addressRequestSeq = (this._addressRequestSeq || 0) + 1
      this._addressNeedsReload = false
      this.invalidateQuote()
      this.setData({ address: selectedAddress, addressText: formatAddress(selectedAddress), addressLoadError: '', addressLoading: false })
    }
    if (!selectedAddress && !this.data.addressLoading
      && (this._addressNeedsReload || !this.data.address || this.data.addressLoadError)) {
      this.loadAddress(this.data.address ? this.data.address.id : this.data._preferAddressId)
    }
    if ((this.data.products || []).length) { this.loadBarrel(); this.refreshQuote() }
  },

  onHide() {
    appearance.hide(this)
    motion.hide(this)
    clearTimeout(this._stationHoursTimer)
    this._stationTimingRead = (this._stationTimingRead || 0) + 1
    this._enterpriseLife = (this._enterpriseLife || 0) + 1
    this._invalidateOrderNavigation()
    this._reorderNeedsReload = !!this._pendingReorder
    this._reorderSeq = (this._reorderSeq || 0) + 1
    this._quoteHidden = true
    // 2026-10-22：后台丢弃旧清单回调时也释放读取锁，原清单仍须重新核实。
    this._productsRequestSeq = (this._productsRequestSeq || 0) + 1
    if (this.data.productsLoading) this.setData({ productsLoading: false, productsError: '商品加载已暂停，请重试。', loading: false })
    this.cancelScheduledQuote()
    this._addressNeedsReload = this.data.addressLoading || this._addressNeedsReload
    this._addressRequestSeq = (this._addressRequestSeq || 0) + 1
    this.invalidateQuote()
    this.setData({ quoteLoading: false, addressLoading: false })
  },

  onResize() {
    this._measureOrderRecoveryBar()
  },

  onUnload() {
    firstAddress.close(this)
    this.onHide()
    this._quoteDestroyed = true
    this.cancelScheduledQuote()
    this._quoteRequestSeq = (this._quoteRequestSeq || 0) + 1
  },

  /**
   * 记一条"某项数据没加载出来"的页面提示（页面级 helper，多处失败汇总成顶部一条）。
   *
   * [2026-09-20 真机联调] 本页原来失败一律只 console.warn/error：商品详情缺件、地址拉不到、
   * 桶权益拉不到都表现为"页面上少一块 / 数字是 0"，与真实业务状态无法区分（AGENTS §8.22）。
   * 汇总成一条而不是各处 toast：本页一次会打 4~5 个请求，弱网下连弹几个 toast 会盖住页面。
   * 样式复用 styles/common.wxss 的 .load-error（全局 app.wxss 已 import，不要另写一份）。
   */
  _noteLoadError(text) {
    const cur = this.data.loadError || ''
    if (!text || cur.indexOf(text) >= 0) return
    this.setData({ loadError: cur ? cur + '；' + text : text })
  },

async loadItemsProducts() {
    if (this.data.productsLoading || this.data.submitting) return
    const { items, stationId } = this.data
    const session = captureSession(), seq = this._productsRequestSeq = (this._productsRequestSeq || 0) + 1
    const itemKey = JSON.stringify(items)
    const current = () => seq === this._productsRequestSeq && !this._quoteHidden && !this._quoteDestroyed
      && isCurrentSession(session) && stationId === this.data.stationId && itemKey === JSON.stringify(this.data.items)
    // 2026-10-22：原重试先清错误而保留旧报价，缺件清单会在重读期间被提交。
    this.cancelScheduledQuote()
    this.invalidateQuote()
    this.setData({ productsLoading: true, productsError: '正在核对商品清单…', quoteLoading: false })
    try {
    const products = []
    const priorProducts = [...(this.data.products || []), ...(this.data.removedProducts || [])]
    const priorOrder = new Map(priorProducts.filter(p => p && p.id != null && Number.isFinite(Number(p._checkoutOrder)))
      .map(p => [String(p.id), Number(p._checkoutOrder)]))

    // 1. 必须有选中的服务水站
    let effectiveStationId = stationId
    let effectiveStationName = ''

    if (!effectiveStationId || effectiveStationId <= 0) {
      // 无站点：提示去选择水站
      this.setData({ loading: false, productsError: '请先选择水站，再重新加载商品。' })
      const confirm = await new Promise(resolve => {
        showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
          title: '请选择服务水站',
          content: '桶、水票和押金按水站分别记录，不能跨站使用。',
          confirmText: '去选站',
          cancelText: '取消',
          success: (res) => resolve(res.confirm)
        })
      })
      if (!current()) return
      if (!confirm) {
        wx.navigateBack()
      } else {
        // [2026-09-18 修] 同 :103 —— tabBar 页面必须用 switchTab，navigateTo 必然 fail。
        wx.switchTab({ url: '/pages/home/index' })
      }
      return
}

// 获取站点名称
    if (app.globalData.tempStation && String(app.globalData.tempStation.id) === String(effectiveStationId)) {
      effectiveStationName = app.globalData.tempStation.name || ''
    } else {
      const station = stationStorage.get()
      if (station && station.id === effectiveStationId) {
        effectiveStationName = station.name || ''
      }
    }

    // 加载商品详情
    // [2026-09-20 真机联调] 原来每件商品各自 `catch (e) { console.warn('Load product error:', e.message) }`：
    // 拉不到的**那一件会静默从清单里消失** —— 客户看到"我明明加了 3 样，结算页只剩 2 样"，
    // 与"这件商品本站下架了"完全无法区分；全部失败时页面还照旧提示"请选择商品"（把加载失败
    // 说成"你没选商品"）。已读商品可展示，完整清单核实后才能报价和下单。
    let productFailCount = 0
    let productFailReason = ''
    let itemOrder = 0
    for (const it of items) {
      const checkoutOrder = itemOrder++
      try {
        // 必须带 stationId：本站自定义商品只有该站能读（后端按 owner_station_id 过滤）
        const res = await getProductDetail(it.productId, effectiveStationId)
        if (res && res.data) {
          const d = res.data
          // 后端下发的是**本站有效价**（站级覆盖 → 通用库参考价）。
          // 这里统一映射回 price/deposit：本页下方的小计、桶押金估算、提交快照都沿用旧字段名，
          // 避免"有的地方改了、有的地方没改"又变成双口径（本仓计价双轨的历史事故）。
          const p = {
            ...d,
            _checkoutOrder: priorOrder.has(String(d.id)) ? priorOrder.get(String(d.id)) : checkoutOrder,
            specText: specTextOf(d.spec),
            quantityUnit: itemUnit(d),
            price: d.effectivePrice != null ? d.effectivePrice : d.price,
            deposit: d.effectiveDeposit != null ? d.effectiveDeposit : d.deposit,
            quantity: it.quantity || 1,
            waterTypeId: d.water_type_id
          }
          products.push(p)
        } else {
          // HTTP 200 但没 data（业务失败 / 商品已下架）：同样算一件没加载出来，不能当"加载成功且为空"
          productFailCount++
          productFailReason = errorText(res, productFailReason || '商品信息暂未加载')
          console.warn('[OrderCreate] 商品详情返回空:', it.productId, res && res.message)
        }
      } catch (e) {
        productFailCount++
        productFailReason = errorText(e, productFailReason || '商品信息暂未加载')
        console.warn('[OrderCreate] 商品详情加载失败:', it.productId, e && (e.message || e.errMsg))
      }
    }
    if (!current()) return
    if (productFailCount > 0) {
      this.setData({ productsError: productFailCount + ' 件商品信息尚未核实，请重新读取后再下单。' })
      wx.showToast({ title: '部分商品信息没加载出来', icon: 'none' })
    } else this.setData({ productsError: '' })

    this.setData({ products: retailLines(products), stationName: effectiveStationName, stationNameStationId: effectiveStationId })
    this.loadStationStatus(effectiveStationId)
    this.syncBarrelSummary()
    this.setData({ productsLoading: false })
    if (!productFailCount) this.refreshQuote()
    this.setData({ loading: false })
    } catch (error) {
      if (current()) this.setData({ productsError: errorText(error, '商品清单未能完整加载，请重试。') })
    } finally {
      if (seq === this._productsRequestSeq) this.setData({ productsLoading: false, loading: false,
        ...(!current() ? { productsError: '商品清单已变化，请重新加载。' } : {}) })
    }
  },

  /**
   * 水站营业状态（软状态 v32）：横幅文案由后端下发，前端不做 operatingStatus 1..4 的映射
   * （本仓明文禁止自带映射表）。本页 data 只用到 customerHint，就只取它。
   *
   * [2026-09-20 真机联调 · 补漏] 原来本页**调用了这个方法却从未定义它**（c215b2a 2026-09-17
   * 加营业状态横幅时只加了上面那行调用与 data/wxml 字段，漏了方法本体）。后果不是"少个横幅"：
   * 它抛的是 TypeError，且抛在 `loadItemsProducts()` 的 await 链中段 —— 后面的
   * `syncBarrelSummary()` / `refreshQuote()` / `setData({ loading: false })` **一行都不会执行**，
   * 下单页永久停在 `<loading>` 转圈（走「再来一单」时异常被 loadReorder 的 catch 吃掉，
   * 只剩一句 console.error，页面渲染成**商品清单全空**）。静态门禁查不到：audit_wxml_handlers
   * 只管 wxml→js 的绑定，不管 js→js 的调用。
   * 口径与 home/index.js 的同名方法一致：**拉不到就不显示**（宁可不显示，也不编造一个"营业中"），
   * 且绝不把失败抛出去连累后面的渲染。
   */
  async loadStationStatus(stationId) {
    clearTimeout(this._stationHoursTimer)
    const request = this._stationTimingRead = (this._stationTimingRead || 0) + 1
    const current = () => !this._quoteHidden && request === this._stationTimingRead
      && String(this.data.stationId) === String(stationId)
    if (!stationId) {
      this.setData({ stationStatusHint: '', stationDeliveryHours: null })
      return
    }
    try {
      const res = await getStationStatus(stationId)
      const d = (res && res.data) || {}
      if (!current()) return
      const hours = d.deliveryHours || null
      this.setData({ stationStatusHint: d.customerHint || '', stationDeliveryHours: hours })
      if (hours && Number.isFinite(hours.nextChangeMillis) && hours.nextChangeMillis > 0) {
        this._stationHoursTimer = setTimeout(() => { if (current()) this.loadStationStatus(stationId) }, hours.nextChangeMillis + 100)
        if (this._stationHoursTimer && this._stationHoursTimer.unref) this._stationHoursTimer.unref()
      }
    } catch (e) {
      console.warn('[OrderCreate] 取水站营业状态失败（按"无额外提醒"继续）:', e && (e.message || e.errMsg))
      if (current()) this.setData({ stationStatusHint: '', stationDeliveryHours: null })
    }
  },

  onSelectMethod(e) {
    const { id, enabled } = e.currentTarget.dataset
    // 不可用的支付方式（如未接入的微信支付、未授权的货到付款）不响应点击
    if (enabled === false || String(enabled) === 'false') {
      const tip = (this.data.payMethods.find(m => m.id === parseInt(id)) || {}).desc
      wx.showToast({ title: tip || '该支付方式暂不可用', icon: 'none' })
      return
    }
    this.setData({ selectedMethod: parseInt(id) })
    this.refreshQuote()
  },

  /**
   * 货到付款确认弹窗的「确认」—— 确认后**必须继续提交**。
   *
   * ⚠️ [2026-09-20 实测修] 原实现只有 `setData({ showOfflineConfirm: false })`：
   *   而 onSubmit 的闸门是 `selectedMethod === 2 && !showOfflineConfirm`（在本文件 onSubmit 内，
   *   搜这个条件即可定位；**不要在这里写行号** —— 加注释本身就会让行号失效）：
   *   于是「点立即下单 → 弹窗 → 点确认」只把弹窗关掉、**什么都没发生**；
   *   再点「立即下单」时标记已被置回 false → 又弹同一个窗 ——
   *   **现金单永远提交不出去**，而后台报错是看不到的（前端根本没发请求）。
   *   判据：确认按钮必须让流程**继续往下走**，不能只改 UI 状态。
   *
   * 为什么不再加一个 offlineConfirmed 标记：showOfflineConfirm 本身就是那个标记 ——
   *   弹窗之所以显示就是因为它为 true；真正开始提交时（onSubmit 里 setData submitting 那一处）
   *   才清零，所以提交失败后下次点击会重新弹窗确认，正是想要的语义。
   */
  onOfflineConfirmOk() {
    this.onSubmit()
  },

  onOfflineConfirmCancel() {
    this.setData({ showOfflineConfirm: false })
  },

  onInTransitReminderCancel() {
    this.setData({ showInTransitReminder: false })
  },

  onInTransitReminderOk() {
    // 用户确认继续：关闭提醒后重跑提交（此时 inTransitReminderAck 已为 true，会跳过提醒并真正下单）
    this.setData({ showInTransitReminder: false })
    this.onSubmit()
  },

  async loadReorder(orderId) {
    const session = captureSession()
    this._pendingReorder = { orderId, session }
    const sequence = this._reorderSeq = (this._reorderSeq || 0) + 1
    const current = () => sequence === this._reorderSeq && isCurrentSession(session)
      && !this._quoteDestroyed && !this._quoteHidden
    try {
      const res = await getOrderDetail(orderId)
      if (!current()) return
      const order = res.data
      // 再来一单只归并当前登录下真实 GET 的本人原 key；不以原单内容伪造恢复 body。
      orderIntent.reconcileKnownOrder(order, session)
      if (!order) {
        this._pendingReorder = null
        wx.showToast({ title: '订单不存在', icon: 'none' })
        wx.navigateBack()
        return
      }

      // [2026-09-14 修正] 原实现调 /api/stations/mine —— 员工专属接口（@RequireRole
      // STATION_MANAGER/DELIVERY），顾客 token 恒 403，currentStationId 永远为 null，
      // 于是下面那段「水站不一致」提醒成了永不触发的死分支：从 A 站订单「再来一单」时，
      // 即便人已在 B 站也不会得到任何提示，可能按 B 站的价格/库存下单。
      // 改用与首页同一套来源：stationStorage 优先，回退 my-station。
      const currentStationId = await resolveStationId()
      if (!current()) return
      // TODO(待拍板)：复购默认履约站还是归属站，区别与改动落点见 docs/design/16-范围决策与实施路线图.md §12「复购默认交易站」。本轮保留既有默认。
      const orderStationId = order.deliveryStationId || order.stationId

      if (currentStationId && orderStationId && currentStationId !== orderStationId) {
        showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
          title: '水站不一致',
          content: '本次将使用上次配送水站的商品和价格，水票与押金按该站核实。是否继续？',
          confirmText: '继续',
          cancelText: '取消',
          success: (modalRes) => {
            // 旧弹窗确认不得把原单带入另一个登录周期或已离开的结算页。
            if (!current()) return
            this._pendingReorder = null
            if (modalRes.confirm) {
              this._doLoadFromOrder(order)
            } else {
              wx.navigateBack()
            }
          },
          fail: () => {
            if (!current()) return
            this._pendingReorder = null
            this.setData({ loading: false, loadError: '复购确认未打开，请返回重新选择原订单' })
          }
        })
        return
      }

      this._pendingReorder = null
      await this._doLoadFromOrder(order)
    } catch (error) {
      // [2026-09-20 真机联调] 原实现只 console.error + 把 loading 关掉：订单详情拉不到时
      // 页面渲染成**一张空白的结算页**（商品清单空、金额 0），客户看到的是"这单不能再来一单了"，
      // 完全不知道是断网还是这单真的没了。
      if (!current()) return
      this._pendingReorder = null
      console.error('[OrderCreate] 再来一单取订单详情失败:', error)
      this.setData({
        loading: false,
        loadError: '没能取到原订单（' + errorText(error, '网络暂时不可用') + '），本页内容不可用，请返回重进'
      })
      wx.showToast({ title: '原订单没加载出来，请重试', icon: 'none' })
    }
  },

  async loadCheckoutTemplate() {
    const origin = this._templateCheckout
    if (!origin || !isCurrentSession(origin.session)) return
    const seq = this._templateRead = (this._templateRead || 0) + 1
    const current = () => seq === this._templateRead && !this._quoteDestroyed && !this._quoteHidden && isCurrentSession(origin.session)
    this.setData({ loading: true, templateNeedsEdit: false })
    try {
      if (String(await resolveStationId()) !== String(origin.stationId)) throw new Error('当前水站已变化，请返回重新选择清单。')
      if (!current()) return
      const [templates, catalog] = await Promise.all([getTemplates(origin.stationId), getStationProducts(origin.stationId)])
      if (!current()) return
      if (!templates || templates.code !== 0 || !Array.isArray(templates.data)
        || !catalog || catalog.code !== 0 || !Array.isArray(catalog.data)) throw new Error('清单或在售商品暂未读到，请重试。')
      const row = templates.data.find(t => Number(t.id) === origin.id && Number(t.enabled) === 1
        && String(t.stationId) === String(origin.stationId))
      if (!row) throw new Error('清单已停用或移除，请返回查看。')
      const items = (row.items || []).map(i => ({ productId: Number(i.productId), quantity: Number(i.quantity) }))
      const onSale = new Set(catalog.data.map(p => Number(p.id)))
      const invalid = items.find(i => !Number.isSafeInteger(i.productId) || i.productId < 1 || !onSale.has(i.productId) || !Number.isSafeInteger(i.quantity) || i.quantity <= 0)
      if (invalid || !items.length) {
        const original = invalid && row.items.find(i => Number(i.productId) === invalid.productId)
        this.setData({ templateNeedsEdit: true })
        throw new Error(original && original.productName ? '请重新选择「' + original.productName + '」的商品或数量。' : '请打开清单，重新选择商品和数量。')
      }
      this._templateReady = true
      this.setData({ items, note: row.specialNote || '', quickNotes: quickNoteOptions(row.specialNote),
        _preferAddressId: row.addressId || null, productsError: '' })
      await Promise.all([this.loadItemsProducts(), this.loadAddress(row.addressId), this.loadBarrel()])
    } catch (error) {
      if (current()) this.setData({ loading: false, productsError: errorText(error, '清单暂未读到，请重试。') })
    }
  },

  onEditCheckoutTemplate() {
    const origin = this._templateCheckout
    if (!origin || !isCurrentSession(origin.session) || !this.data.templateNeedsEdit) return
    const channel = this.getOpenerEventChannel && this.getOpenerEventChannel()
    const reopen = () => wx.redirectTo({ url: '/pages/template/index?editId=' + origin.id })
    if (!channel || typeof channel.emit !== 'function') { reopen(); return }
    channel.emit('editOrderTemplate')
    wx.navigateBack({ fail: reopen })
  },

  onBackToTemplates() {
    const pages = getCurrentPages()
    const reopen = () => wx.redirectTo({ url: '/pages/template/index' })
    if (pages.length > 1 && pages[pages.length - 2].route === 'pages/template/index') wx.navigateBack({ fail: reopen })
    else reopen()
  },

  async _doLoadFromOrder(order) {
    let items = []
    if (order.items && order.items.length > 0) {
      items = order.items.map(it => ({
        productId: it.productId || it.waterTypeId,
        quantity: it.quantity || 1
      }))
    } else if (order.productId || order.waterTypeId) {
      items = [{
        productId: order.productId || order.waterTypeId,
        quantity: order.quantity || 1
      }]
    }

    this.setData({
      items,
      note: order.customerNote || '', quickNotes: quickNoteOptions(order.customerNote),
      stationId: order.deliveryStationId || order.stationId || this.data.stationId
    })
    this.loadAddress(order.addressId)
    await this.loadItemsProducts()
    this.loadBarrel()
  },

  async loadAddress(preferId) {
    if (this._quoteDestroyed || this._quoteHidden) return
    const seq = this._addressRequestSeq = (this._addressRequestSeq || 0) + 1
    const session = captureSession()
    this._addressSession = session
    const current = () => !this._quoteDestroyed && !this._quoteHidden
      && seq === this._addressRequestSeq && isCurrentSession(session)
    this._addressNeedsReload = false
    this.invalidateQuote()
    this._addressBookEmpty = false
    this.setData({ addressLoading: true, hasExistingOrderAddresses: false })
    try {
      const res = await getAddresses()
      if (!current()) return
      if (!res || (res.code !== undefined && ![0, 200].includes(res.code)) || !Array.isArray(res.data)) throw new Error('收货地址未核实')
      const list = res.data
      this._addressBookEmpty = list.length === 0
      const hasPreferred = preferId !== null && preferId !== undefined && preferId !== ''
      const addr = hasPreferred ? list.find(a => String(a.id) === String(preferId)) || null
        : this._templateCheckout ? null : list.find(a => a.isDefault) || list[0] || null
      // 2026-10-11：地址后到曾只 setData，留下无地址报价；地址响应也须防旧请求覆盖新选择。
      this.invalidateQuote()
      const addressChoiceHint = this._templateCheckout && !addr
        ? hasPreferred ? '清单中的地址已移除，请选择配送地址' : '请选择这次送水的地址'
        : this._checkoutOnlyAddressId && hasPreferred && !addr ? '新地址未能核实，请重新选择' : ''
      this.setData({ address: addr, addressText: addr ? formatAddress(addr) : '', addressChoiceHint, addressLoadError: '', addressLoading: false,
        hasExistingOrderAddresses: this.isCurrentAddressCheckout() && list.some(row => row && /^[1-9]\d*$/.test(String(row.id))) })
      if (!this._checkoutOnlyAddressId || Number(preferId) !== this._checkoutOnlyAddressId) deliveryAddressStorage.remember(addr, session)
      if ((this.data.products || []).length) await this.refreshQuote()
    } catch (error) {
      if (!current()) return
      // [2026-09-20 真机联调] 原来只 console.error：拉不到地址时页面照旧显示「请选择配送地址」，
      // 而提交时又拦一句「请选择配送地址」—— 把"接口失败"说成了"你没设地址"，客户会去反复
      // 重设地址而问题根本不在那儿。现在把失败标记出来，空态与提交拦截的文案都据此区分。
      console.error('[OrderCreate] 加载收货地址失败:', error)
      this.setData({ addressLoadError: errorText(error, '网络暂时不可用'), quoteLoading: false })
      this._noteLoadError('收货地址未能加载（' + errorText(error, '网络暂时不可用') + '），请重试。')
    } finally {
      if (current()) this.setData({ addressLoading: false })
      else if (seq === this._addressRequestSeq && !isCurrentSession(session)) {
        // 旧登录的请求不得换地址，也不能留下忙状态挡住新登录返回后的只读刷新。
        this._addressNeedsReload = true
        this.setData({ addressLoading: false, quoteLoading: false })
      }
    }
  },

  async loadBarrel() {
    try {
      const { stationId } = this.data
      const res = await getBarrelSummaryByType(stationId)
      if (res.data) {
        this.setData({ barrelByType: res.data })
        this.syncBarrelSummary()
      }
      // 统计「配送中」的桶：只有 PENDING（已购待送、尚未送达确认）才算配送中，
      // 已送达的 DELIVERED 记录不应再触发提醒；首单仍在配送的也已被包含。
      const sumRes = await getBarrelSummary(stationId)
      if (sumRes.data) {
        const pending = sumRes.data.pendingDeliveryBuckets || 0
        this.setData({ hasInTransitBarrels: pending > 0 })
      }
    } catch (error) {
      // [2026-09-20 真机联调] 原来只 console.error：桶权益拉不到时 barrelByType 为空，
      // syncBarrelSummary 会把"已有权益"一律算成 0 → 页面按**全额押金**估算，而提交时后端
      // 按真实权益算 —— 又是"界面一个价、结算另一个价"（本仓计价双轨的老坑）。
      // 拿不到就不假装知道：明确告诉客户这笔押金估算可能偏高。
      console.error('[OrderCreate] 加载桶权益失败:', error)
      this._noteLoadError('水桶记录未能加载（' + errorText(error, '网络暂时不可用')
        + '），请重新计算费用后核对押金。')
    }
  },

  syncBarrelSummary() {
    const { products, barrelByType } = this.data
    const summary = products.map(p => {
      const pid = p.id
      const held = (barrelByType || []).find(b => (b.productId || b.waterTypeId) === pid)
      const actualBuckets = held
        ? Math.max(0, held.assetQty != null ? held.assetQty : (held.holdingQty || 0) - (held.confirmedQty || 0))
        : 0
      return { productId: pid, productName: p.name, actualBuckets, quantity: p.quantity || 1 }
    })
    this.setData({ barrelSummary: summary })
  },

  onQtyChange(e) {
    if (this.orderLineEditingLocked()) return
    const { index, type } = e.currentTarget.dataset
    const products = [...this.data.products]
    let qty = products[index].quantity || 1
    if (type === 'add') qty++
    else if (type === 'minus' && qty > 1) qty--
    products[index] = { ...products[index], quantity: qty, quantityDraft: String(qty), quantityError: '' }

    const items = products.map(p => ({ productId: p.id, quantity: p.quantity || 1 }))
    this.setData({ products: retailLines(products), items })
    this.syncBarrelSummary()
    this.scheduleQuote()
  },

  onQtyInput(e) {
    if (this.orderLineEditingLocked()) return
    const index = Number(e.currentTarget.dataset.index), products = [...this.data.products]
    if (!products[index]) return
    const value = String(e.detail.value), qty = Number(value)
    const valid = /^[1-9]\d*$/.test(value) && Number.isSafeInteger(qty)
    products[index] = { ...products[index], quantityDraft: value, quantityError: valid ? '' : '请填写大于 0 的整数' }
    if (!valid) {
      // 2026-10-28：保留空输入；原有效数量仅作草稿背景，未修正前不可报价或下单。
      this.cancelScheduledQuote(); this.invalidateQuote()
      this.setData({ products, quoteError: '请先核对商品数量', quoteLoading: false })
      return
    }
    products[index].quantity = qty
    const items = products.map(p => ({ productId: p.id, quantity: p.quantity || 1 }))
    this.setData({ products: retailLines(products), items }); this.syncBarrelSummary(); this.scheduleQuote()
  },

  orderLineEditingLocked() {
    if (this._quoteHidden || this._quoteDestroyed) return true
    if (this.data.productsLoading || this.data.productsError || this.data.submitting || this.data.submitState === 'creating'
        || this.data.submitState === 'unknown' || this.data.pendingOrderId || this.data.orderNavigationBusy || this.data.orderNavigationError) return true
    return !!(this._pendingOrderForCurrentCart && this._pendingOrderForCurrentCart())
  },

  applyCheckoutProducts(products, removedProducts) {
    const items = products.map(p => ({ productId: p.id, quantity: p.quantity || 1 }))
    this.cancelScheduledQuote()
    this.setData({ products: retailLines(products), items, removedProducts })
    this.syncBarrelSummary()
    if (products.length) {
      this.scheduleQuote()
      return
    }
    // Removing the final line clears the old quote instead of turning an empty cart into
    // a failed quote. The explicit empty-cart gate still blocks all submit paths.
    this.invalidateQuote({ emptyCart: true })
  },

  onRemoveProduct(e) {
    if (this.orderLineEditingLocked()) return
    const index = Number(e && e.currentTarget && e.currentTarget.dataset.index)
    const products = (this.data.products || []).slice(), product = products[index]
    if (!product) return
    const removed = (this.data.removedProducts || []).slice()
    const saved = { ...product, _checkoutOrder: Number.isFinite(Number(product._checkoutOrder)) ? Number(product._checkoutOrder) : index }
    products.splice(index, 1)
    removed.push(saved)
    this.applyCheckoutProducts(products, removed)
  },

  onUndoRemovedProduct(e) {
    if (this.orderLineEditingLocked()) return
    const index = Number(e && e.currentTarget && e.currentTarget.dataset.index)
    const removed = (this.data.removedProducts || []).slice(), product = removed[index]
    if (!product) return
    const products = (this.data.products || []).concat([{ ...product }])
    products.sort((a, b) => Number(a._checkoutOrder) - Number(b._checkoutOrder))
    removed.splice(index, 1)
    this.applyCheckoutProducts(products, removed)
  },

  onContinueSelectingWater() {
    const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/home/index' })
  },

  onQuickNoteTap(e) {
    if (this._orderNavigationHidden || this._quoteDestroyed || this.data.submitting
      || this.data.submitState === 'creating' || this.data.submitState === 'unknown' || this.data.pendingOrderId) return
    const id = e.currentTarget.dataset.id
    if (!/^[0-2]$/.test(String(id))) return
    const note = toggleQuickNote(this.data.note, QUICK_NOTES[Number(id)])
    if (note.length > NOTE_MAX_LENGTH && note.length > String(this.data.note || '').length) {
      wx.showToast({ title: '备注已满，请先编辑', icon: 'none' })
      return
    }
    this.onNoteInput({ detail: { value: note } })
  },

  onNoteInput(e) {
    this.setData({ note: e.detail.value, quickNotes: quickNoteOptions(e.detail.value) })
  },

  onAddressTap() {
    if (this._quoteHidden || this._quoteDestroyed || this._addressNavInFlight) return
    this._addressNavInFlight = true
    // 地址选择页现在也允许编辑和删除；返回时重新读取，避免沿用已变化的收货地址。
    this._addressNeedsReload = true
    const openPicker = () => wx.navigateTo({ url: '/pages/address/list?from=order',
      fail: () => { this._addressNavInFlight = false } })
    if (this._shopCheckoutSession && isCurrentSession(this._shopCheckoutSession)
      && this._addressBookEmpty && !this.data.address && !this.data.addressLoadError && !this.data.addressLoading
      && !this.data.checkoutOriginError && !this.data.submitting
      && firstAddress.open(this, 'shop', this.data.stationId, this.data.items, openPicker)) return
    openPicker()
  },

  isCurrentAddressCheckout() {
    const stationId = Number(this.data.stationId)
    return !!this._checkoutAddressSession && isCurrentSession(this._checkoutAddressSession)
      && !this._templateCheckout && !this._ticketRedemption
      && Number.isSafeInteger(stationId) && stationId > 0 && Number(stationStorage.getId()) === stationId
  },

  onAddAddressForOrder() {
    if (this._quoteHidden || this._quoteDestroyed || this._addressNavInFlight || !this.data.hasExistingOrderAddresses || !this.isCurrentAddressCheckout()
      || this.data.addressLoading || this.data.addressLoadError || this.data.checkoutOriginError
      || this.data.productsLoading || this.data.productsError || !(this.data.products || []).length
      || this.data.pendingOrderId || this.data.submitting || this.data.submitState === 'unknown') return
    this._addressNeedsReload = true
    this._addressNavInFlight = true
    if (!firstAddress.open(this, 'shop', this.data.stationId, this.data.items, () => {
      this._addressNavInFlight = false
      wx.showToast({ title: '地址页未能打开，请重试', icon: 'none' })
    })) this._addressNavInFlight = false
  },

  getTotalEstimate() {
    const { products } = this.data
    let total = 0
    products.forEach(p => {
      const price = parseFloat(p.price) || 0
      total += price * (p.quantity || 1)
    })
    return total.toFixed(2)
  },

  cancelScheduledQuote() {
    if (this._quoteTimer != null) clearTimeout(this._quoteTimer)
    this._quoteTimer = null
  },

  // 2026-10-25：底栏只投影已有阻断原因；过滤技术原文，不参与报价或提交判断。
  _syncQuoteBlockNotice() {
    const visible = this.data.blocked && !this.data.quoteError && !this.data.submitting && !this.data.pendingOrderId && this.data.submitState !== 'unknown'
    const reason = visible ? errorText({ message: this.data.blockReason }, '最新金额和支付方式尚未核实，请重试报价') : ''
    const chars = Array.from(reason)
    this.setData({
      quoteBlockSummary: chars.length > 28 ? chars.slice(0, 28).join('') + '…' : reason,
      quoteBlockDetail: chars.length > 28 ? reason : ''
    }, () => this._measureOrderRecoveryBar())
  },

  onViewQuoteBlockReason() {
    if (!this.data.blocked || !this.data.quoteBlockDetail || this.data.submitting || this.data.pendingOrderId || this.data.submitState === 'unknown') return
    showBusinessModal({ title: '暂不可下单', content: this.data.quoteBlockDetail, showCancel: false,
      confirmText: '知道了', confirmColor: '#1264D6' })
  },

  invalidateQuote(options = {}) {
    const emptyCart = options.emptyCart === true
    const seq = this._quoteRequestSeq = (this._quoteRequestSeq || 0) + 1
    this._quotedContext = null
    this._unifiedConfirmation = null
    this.setData({ quoteLoading: !emptyCart, quoteReady: false, quoteError: '', quoteNeedsStation: false, blocked: !emptyCart, checkoutWarnings: [],
      blockReason: emptyCart ? '' : '正在核实最新报价，请稍候', payMethods: [], wechatPay: null, missingRights: [], barrelPurchases: [], barrelPurchaseConfirmed: false,
      totalAmount: 0, totalWaterCost: 0, totalDeposit: 0, extraDepositBuckets: 0, extraDepositAmount: 0, deliveryFee: 0, floorFee: 0,
      totalWaterCostText: '—', totalAmountText: '—', payableAmountText: '—', payableAmountLabel: '本次需付',
      extraDepositAmountText: '', floorFeeText: '', deliveryFeeText: '', feeTotalText: '',
      ticketPay: null, ticketCoverText: '', ticketShortfallHint: '', ticketCanBuy: false, ticketAltMethod: null,
      assetNotice: { stationName: this.data.stationName || '', depositAmount: '—', buckets: 0, totalAmountText: '—' },
      showUnifiedConfirm: false, unifiedConfirmType: '', shortageItems: [], shortageText: '',
      showDetailPopup: false }, () => this._syncQuoteBlockNotice())
    return seq
  },

  /** 报价只证明请求时的下单上下文；同 id 地址编辑也必须使旧确认失效。 */
  _quoteContextKey() {
    return JSON.stringify({ intent: this._currentIntent(), address: this.data.address })
  },

  _hasCurrentQuote() {
    const proof = this._quotedContext
    return !this._quoteDestroyed && !this._quoteHidden && !this.data.productsLoading && !this.data.productsError && !this.data.addressLoading && !this.data.addressLoadError
      && !!(this.data.address && this.data.address.id) && !!proof
      && isCurrentSession(proof.session) && proof.key === this._quoteContextKey()
  },

  scheduleQuote() {
    if (this._quoteDestroyed || this._quoteHidden) return
    this.cancelScheduledQuote()
    // 先失效旧金额与在途结果，再等待连续编辑结束，等待期间绝不允许提交。
    const seq = this.invalidateQuote()
    const session = captureSession()
    this._quoteTimer = setTimeout(() => {
      this._quoteTimer = null
      if (this._quoteDestroyed || this._quoteHidden || seq !== this._quoteRequestSeq) return
      if (!isCurrentSession(session)) {
        this.setData({ quoteLoading: false, quoteError: '登录状态已变化，请重新核实报价' })
        return
      }
      this.refreshQuote()
    }, 300)
  },

  async refreshQuote() {
    this.cancelScheduledQuote()
    if (this._quoteDestroyed || this._quoteHidden) return false
    const { products, selectedMethod, stationId, barrelSummary, address } = this.data
    const seq = this.invalidateQuote()
    const session = captureSession()
    let contextKey = this._quoteContextKey()
    const current = () => !this._quoteDestroyed && !this._quoteHidden && seq === this._quoteRequestSeq
      && isCurrentSession(session) && contextKey === this._quoteContextKey()

    if (products.some(product => product.quantityError)) {
      this.setData({ quoteLoading: false, quoteError: '请先核对商品数量', blockReason: '请先核对商品数量' }, () => this._syncQuoteBlockNotice())
      return false
    }

    if (this.data.productsLoading || this.data.productsError) {
      this.setData({ quoteLoading: false, blockReason: '请先核实完整商品清单' }, () => this._syncQuoteBlockNotice())
      return false
    }

    // 2026-10-11：并行商品加载曾把 address=null 报价当最终金额；地址未核实时不发报价、不保留旧金额。
    if (this.data.addressLoading || this.data.addressLoadError || !address || !address.id) {
      this.setData({ quoteLoading: false, blockReason: '请先核实配送地址' }, () => this._syncQuoteBlockNotice())
      return false
    }

    try {
      if (!session.loggedIn || !session.customerId) throw new Error('请先登录后重新报价')
      if (!products || products.length === 0 || !stationId) throw new Error('请先确认水站和商品')
      const quoteItems = products.map(p => ({
        productId: p.id,
        quantity: p.quantity || 1
      }))
      const res = await getQuote({
        items: quoteItems,
        paymentMethod: selectedMethod,
        ticketFeePaymentMethod: selectedMethod === 3 ? this.data.ticketFeePaymentMethod : undefined,
        stationId: stationId,
        // [v35] 必须带上收货地址：配送范围要靠它取坐标、楼层费要靠它取楼层。
        // 不传的话后端算不出距离与楼层（按"拿不准就不收"处理），
        // 而**下单时是带地址的** → 报价与订单金额就会不一致（本仓记过的"计价双轨"事故）。
        addressId: address && address.id ? address.id : undefined
      })
      if (!current()) return false
      if (!res || (res.code !== undefined && ![0, 200].includes(res.code)) || !res.data) {
        throw Object.assign(new Error(errorText(res, '报价结果未核实，请重试')), { businessRejected: !!res && res.code === 1 })
      }
      {
        const d = res.data
        const amountKnown = value => ['number', 'string'].includes(typeof value) && String(value).trim() !== ''
          && Number.isFinite(Number(value)) && Number(value) >= 0
        // 缺少报价事实不能用 0 或客户端相加补出；合法的真实 0 仍正常展示。
        if (!amountKnown(d.waterAmount) || !amountKnown(d.totalAmount)) throw new Error('本次水费或合计尚未核实，请重新报价')
        const totalWaterCost = Number(d.waterAmount)
        const totalDeposit = Number(d.barrelDeposit || 0)
        const extraDepositBuckets = d.extraDepositBuckets || 0
        const extraDepositAmount = Number(d.extraDeposit || 0)
        const totalAmount = Number(d.totalAmount)
        const allowOfflinePayment = d.allowOfflinePayment === true
        // [v35] 配送费与楼层费：金额与文案都由后端下发，前端只负责展示，不自算、不自造文案
        const feeBreakdownReady = amountKnown(d.deliveryFee) && amountKnown(d.floorFee)
        const deliveryFee = amountKnown(d.deliveryFee) ? Number(d.deliveryFee) : 0
        const floorFee = amountKnown(d.floorFee) ? Number(d.floorFee) : 0
        const feeWarnings = Array.isArray(d.warnings) ? d.warnings : []
        // blocked 是"起送量/配送范围配成了不接单"的硬拦结论 —— 与下单侧的拒绝判据同源
        // 企业身份提示（v50）：服务端开关关着 / 没到阈值 / 已是企业身份时都是空串
        const enterpriseHint = d.enterpriseHint || ''

        // 支付方式列表由服务端下发（含文案、可用性、默认项），前端不再硬编码 1/2/3 的含义
        // 缺失/损坏列表不能被客户端补成可用渠道；金额与支付方式须一起核实。
        // 当前页面仅能执行 PayMethod.java ALL 中的渠道；名称与可用性仍取服务端。
        const wechatPay = d.wechatPay || null
        // 2026-10-24：非开发版保留渠道禁用守卫，名称/说明只呈现顾客可用的下一步；开发版仍保留模拟标识。
        const mockWechatBlocked = !!(wechatPay && wechatPay.simulated === true
          && !simulationAllowed(wechatPay))
        const payMethods = Array.isArray(d.methods) ? d.methods.map(method => method && method.id === 1 && mockWechatBlocked
          ? { ...method, enabled: false, name: '微信支付（暂不可用）', desc: '请选择其它可用方式或联系水站' }
          : method) : d.methods
        if (mockWechatBlocked && Array.isArray(payMethods) && !payMethods.some(method => method && method.enabled)) {
          throw new Error('暂无可用支付方式，请联系水站')
        }
        if (!Array.isArray(payMethods) || !payMethods.length || payMethods.some(m => !m
          || !Number.isInteger(m.id) || ![1, 2, 3].includes(m.id) || typeof m.enabled !== 'boolean'
          || typeof m.name !== 'string' || !m.name.trim())
          || new Set(payMethods.map(m => m.id)).size !== payMethods.length
          || !payMethods.some(m => m.enabled)) throw new Error('支付方式未核实，请重试报价或联系水站')
        // 当前选中项若已不可用（权限被收回），回退到服务端给的默认值。
        // [2026-09-19] selectedMethod 的初值来自"上次用过的支付方式"（本地偏好），
        // 所以这一句同时也是**记住的方式在本站不可用时的回退点**。
        const selectedStillOk = payMethods.some(m => m.id === selectedMethod && m.enabled)
        const redemptionUnavailable = !!this._ticketRedemption && selectedMethod === 3 && !selectedStillOk
        const blocked = d.blocked === true || redemptionUnavailable
        const blockReason = d.blockReason || (redemptionUnavailable ? '本次暂不能用票，请重新核对或选择其他付款方式。' : '')
        const defaultMethod = payMethods.find(m => m.id === d.defaultMethod && m.enabled)
        const nextMethod = selectedStillOk || redemptionUnavailable ? selectedMethod : (defaultMethod || payMethods.find(m => m.enabled)).id

        const barrelPurchases = d.barrelPurchases === undefined && d.independentRights !== true ? [] : d.barrelPurchases
        if (!Number.isFinite(Number(d.extraDeposit || 0)) || !Array.isArray(barrelPurchases) || barrelPurchases.some(l => !l || !Number.isInteger(l.productId)
          || !Number.isInteger(l.quantity) || l.quantity < 1 || !Number.isFinite(Number(l.unitPrice)) || Number(l.unitPrice) <= 0
          || !Number.isFinite(Number(l.amount)) || Number(l.amount) <= 0
          || Math.abs(Number(l.amount) - Number(l.unitPrice) * l.quantity) > 0.009
          || !quoteItems.some(it => it.productId === l.productId && it.quantity >= l.quantity))
          || new Set(barrelPurchases.map(l => l.productId)).size !== barrelPurchases.length
          || Math.abs(barrelPurchases.reduce((sum,l) => sum+Number(l.amount),0)-Number(d.extraDeposit || 0)) > 0.009)
          throw new Error('本次桶押金明细未核实，请重试报价')
        // ===== 水票抵扣预览（产品口径：水票支付时不显示计费，只计费除去水票的部分）=====
        // 金额一律后端算好下发（quote.ticketPay），前端只渲染，绝不在前端做抵扣算术 ——
        // 前端算一遍就会出现"结算页一个价、扣票另一个价"（本仓记过的计价双轨）。
        // 只在选中水票时用：切到现金/微信后这个键不再相关，留着会让计费区显示错。
        const ticketPay = (nextMethod === 3 && d.ticketPay) ? d.ticketPay : null
        if (ticketPay && typeof ticketPay.fullyCovered !== 'boolean') throw new Error('水票抵扣结论尚未核实，请重新报价')
        const ticketFullyCovered = !!(ticketPay && ticketPay.fullyCovered)
        if (ticketFullyCovered && (!amountKnown(ticketPay.payableAmount) || !amountKnown(ticketPay.coverAmount)
          || !Number.isSafeInteger(Number(ticketPay.coverQty)) || Number(ticketPay.coverQty) <= 0)) throw new Error('水票抵扣金额与张数尚未核实，请重新报价')
        // 水票抵扣那行只在**整单能被票结清**时显示：抵不掉时本单根本用不了票，
        // 这时显示"水票抵扣 ¥X"却又要付全额，客户只会以为系统算错了。
        const ticketCoverText = ticketFullyCovered
          ? '使用 ' + ticketPay.coverQty + ' 张水票 · 抵扣 ¥' + Number(ticketPay.coverAmount).toFixed(2)
          : ''
        const ticketShortfallHint = (ticketPay && !ticketPay.fullyCovered) ? (ticketPay.hint || '') : ''
        // [2026-09-27 走查 C03] 票不足时页面上直接给出**下一步的两个动作**（不再只留一句结论）：
        //   ① 能不能"去买水票"：只有**余额不够**（reason=INSUFFICIENT）才给 ——
        //      商品根本不能用票时补票没用，把人引去买票是错的（走查原文的硬要求）。
        //   ② 能不能"改用 X 支付"：从**后端下发且 enabled** 的方式里挑第一个非水票的；
        //      标签也用后端下发的 name（前端禁止自带 1/2/3 映射表）。
        //      ⚠️ 它只**切换页面上的选择**并重走一次报价，**绝不自动提交**
        //      （走查验收原文：「不得自动改变支付方式并提交」）。
        const ticketCanBuy = !!(ticketPay && !ticketPay.fullyCovered
          && ticketPay.reason === 'INSUFFICIENT')
        const ticketAlt = (payMethods || []).find(m => m.enabled && m.id !== 3)
        const ticketAltMethod = ticketAlt ? ticketAlt.id : null
        const ticketAltLabel = ticketAlt ? ('改用' + (ticketAlt.name || '其它支付方式')) : ''
        // 客户这次**实际要付**的钱：票抵水费；服务费按服务端分项另付；
        // 抵不掉 → 订单全额（本单用不了票，改选方式后就是全额付）。
        // ⚠️ 只用于展示，不参与任何提交参数 —— 提交金额一律由后端按订单重算。
        const payableAmount = ticketPay && amountKnown(ticketPay.payableAmount) ? Number(ticketPay.payableAmount) : totalAmount
        // 2026-10-12：零售参考价与票计账价可能不同；仅整单票结清时明确现金需付，不能暗示票不足可混付。
        const payableAmountLabel = ticketFullyCovered ? '本次现金需付' : '本次需付'

        // 计算每个商品的**缺桶押金**明细（非桶装没有押金，见下）
        const updatedProducts = products.map(p => {
          const deposit = parseFloat(p.deposit) || 0
          const isBarrel = p.category === 1
          let shortage = 0
          let shortageDeposit = 0

          if (isBarrel && d.independentRights === true) {
            const line = barrelPurchases.find(l => l.productId === p.id)
            shortage = line ? line.quantity : 0
            shortageDeposit = line ? Number(line.amount) : 0
          } else if (isBarrel) {
            // 桶装水：只对缺少的空桶收押金
            const held = (barrelSummary || []).find(s => s.productId === p.id)
            const actualBuckets = held ? held.actualBuckets : 0
            shortage = Math.max(0, (p.quantity || 1) - actualBuckets)
            shortageDeposit = deposit * shortage
          }
          // 非桶装（瓶装水 / 一次性桶 / 饮水器）：**押金恒为 0**（2026-09-19）。
          // 押金是循环桶的押金（正本：product.deposit 列注释"只有桶装水使用"），
          // 这里原来写的是"每个都收押金"，与后端同口径一起收口 —— 否则结算页会显示一笔
          // 后端根本不收的押金（计价双轨的老坑）。后端 quote 的 barrelDeposit 同样恒为 0。

          return {
            ...p,
            shortage,
            shortageDepositText: shortageDeposit > 0 ? shortageDeposit.toFixed(2) : '0.00'
          }
        })

        const updates = {
          quoteReady: true,
          feeBreakdownReady,
          quoteError: '',
          barrelPurchases, barrelPurchaseConfirmed: false,
          products: updatedProducts,
          totalWaterCost,
          totalDeposit,
          extraDepositBuckets,
          extraDepositAmount,
          totalAmount,
          totalWaterCostText: totalWaterCost.toFixed(2),
          extraDepositAmountText: extraDepositBuckets > 0 ? extraDepositAmount.toFixed(2) : '',
          totalAmountText: totalAmount.toFixed(2),
          // 计费区展示用（水票支付时"只计费除去水票的部分"）：
          // 票仅抵水费；其余费用取服务端报价。totalAmount/totalAmountText 仍是**真实订单金额**，
          // 两者刻意的分开：展示值绝不能混进任何提交参数。
          payableAmountText: payableAmount.toFixed(2),
          payableAmountLabel,
          ticketPay,
          ticketFeeMethods: Array.isArray(d.ticketFeeMethods) ? d.ticketFeeMethods.filter(m => m.id !== 1 || !mockWechatBlocked) : [],
          ticketFeePaymentMethod: nextMethod === 3 ? d.ticketFeePaymentMethod : null,
          ticketFeeAmount: nextMethod === 3 ? d.ticketFeeAmount : null,
          ticketDeliveryCredit: nextMethod === 3 ? d.ticketDeliveryCredit : null,
          ticketDeliveryCreditText: nextMethod === 3 && amountKnown(d.ticketDeliveryCredit) ? Number(d.ticketDeliveryCredit).toFixed(2) : '',
          ticketCoverText,
          ticketShortfallHint,
          checkoutWarnings: checkoutWarningsOf(blocked, blockReason, feeWarnings, ticketShortfallHint),
          isTicketPay: nextMethod === 3,
          // [走查 C03] 票不足时的两个下一步动作（可用性与标签都由后端数据推导，见上面的注释）
          ticketCanBuy,
          ticketAltMethod,
          ticketAltLabel,
          allowOfflinePayment,
          payMethods,
          // [2026-09-26] 服务端下发的**收款渠道能力**（PayMethod.payChannel）：
          // 建单成功后要不要对同一张单发起 createPayment，判据在这里，不在前端按 id 猜。
          wechatPay: mockWechatBlocked ? { ...wechatPay, enabled: false } : wechatPay,
          selectedMethod: nextMethod,
          deliveryFee,
          floorFee,
          deliveryFeeText: deliveryFee > 0 ? deliveryFee.toFixed(2) : '',
          floorFeeText: floorFee > 0 ? floorFee.toFixed(2) : '',
          // 费用合计文案（两个都为 0 时不显示这一行）
          feeTotalText: (deliveryFee + floorFee) > 0 ? (deliveryFee + floorFee).toFixed(2) : '',
          feeWarnings,
          blocked,
          missingRights: d.missingRights || [],
          blockReason,
          enterpriseHint,
          // ===== 首次资产/押金告知（契约 A2）=====
          // 判据（firstStationAsset）与金额（depositAmount = 本次缺桶押金，totalAmount 含它）
          // 全部来自服务端 quote —— 与下单侧同一个 AssetService / 同一套计价，前端不另写资产规则。
          firstStationAsset: d.firstStationAsset === true,
          stationName: d.stationName || '',
          stationNameStationId: stationId,
          assetNotice: {
            stationName: d.stationName || '',
            depositAmount: (Number(d.depositAmount) || 0).toFixed(2),
            buckets: Number(d.depositBuckets) || 0,
            totalAmountText: totalAmount.toFixed(2),
            // 押金收款方式说明来自 docs/design/34；2026-11-09 已去掉线下免责式话术。
            // ⚠️ **文案由服务端下发**（PaymentServiceImpl.quote 的 depositOnlineAdvice /
            //   depositOfflineRiskNote），前端一个字都不自己拼 —— 文案属口径、不属呈现。
            // ⚠️ 线上渠道当前不可用时服务端不下发 onlineAdvice（不给走不通的建议），
            //   所以这里只做"有没有值"的判断，不在前端判渠道。
            onlineAdvice: d.depositOnlineAdvice || '',
            // 恒有值（只要本单收押金）；由 wxml 按"客户当前选了现金没有"决定显不显示
            offlineRiskNote: d.depositOfflineRiskNote || ''
          }
        }

        this.setData(updates)
        contextKey = this._quoteContextKey()
        this._quotedContext = { key: contextKey, session }
        // "已下单"态跟着这次报价重算：客户改了数量/地址/支付方式 ⇒ 指纹变了 ⇒ 提示行与按钮文案
        // 自动回到常态「立即下单」，**不需要**在每个改内容的入口手动清状态。
        this._syncPendingOrderState()
        // 企业提示已随报价展示；仅在顾客点击入口后询问。
        return true
      }
    } catch (e) {
      if (!current()) return false
      // [2026-09-20 真机联调] 原来只 console.warn 就完了：报价失败时页面停在
      // 「合计 ¥0.00」、支付方式还是上一轮的，而**下单按钮照样可点** ——
      // 真机弱网下会提交一张金额陈旧的订单（钱的事，宁可挡住）。
      // 失败保持 quoteReady=false；点击与提交前等待两处都检查，只有重试成功才能重新提交。
      console.error('[OrderCreate] refreshQuote 失败:', e)
      const reason = errorText(e, '暂时无法读取报价，请稍后重试').replace(/[。！？；，、\s]+$/, '')
      const quoteNeedsStation = e && e.businessRejected === true && /^水站配送计费/.test(reason)
      this.setData({
        blocked: true,
        quoteReady: false,
        payMethods: [], wechatPay: null, ticketPay: null, ticketCoverText: '',
        ticketShortfallHint: '', ticketCanBuy: false, ticketAltMethod: null, missingRights: [],
        barrelPurchases: [], barrelPurchaseConfirmed: false,
        quoteNeedsStation,
        quoteError: reason + '。',
        blockReason: reason,
        checkoutWarnings: []
      })
      wx.showToast({ title: '报价加载失败，已暂停下单', icon: 'none' })
      return false
    } finally {
      if (current()) this.setData({ quoteLoading: false }, () => this._syncQuoteBlockNotice())
    }
  },
  onRetryQuote() { return this.refreshQuote() },

  // 生成一个下单幂等键（仅在"新的一次下单意图"时调用：进入页面 / 下单成功后）
  // ⚠️ 现在由 utils/orderIntent.js 统一管理（一次意图一个键、按客户隔离、成功后才清），
  // 这里保留一个薄封装给可能的老调用方，**不要**再绕过 orderIntent 直接用随机键：
  // 那样每次重试都会生成新键，缺货确认/超时重试就会变成第二张单。
  genIdempotencyKey() {
    return orderIntent.newKey()
  },

  /**
   * [2026-09-27 走查 C03] 票不足 → 去购票页补齐。
   * ⚠️ 只有"余额不够"才会露出这个入口（wxml 的 `ticketCanBuy`）：商品根本不能用票时
   * 补票也没用，把人引去买票是错的。购票页是全仓唯一的自助购票入口。
   */
  onGoBuyTicket() {
    const stationId = Number(this.data.stationId)
    if (!Number.isSafeInteger(stationId) || stationId <= 0 || this._quoteHidden || this._quoteDestroyed) return
    wx.navigateTo({ url: '/pages/ticket/index?stationId=' + stationId + '&purchase=1' })
  },

  /**
   * [2026-09-27 走查 C03] 票不足 → 改用其它支付方式。
   *
   * <p>⚠️ **只改页面上的选择、再走一次报价，绝不自动提交** ——
   * 走查的验收原文是「不得自动改变支付方式并提交」：替客户改支付方式还替他下单，
   * 等于替他做了一笔钱的决定。所以这里只 setData + refreshQuote，提交仍要他自己点。</p>
   *
   * <p>id 来自后端下发的可用方式列表（`methods[].id`），前端**不自造** 1/2/3 映射；
   * 页面里再校验一次"它确实在可用列表里"，防止拿数据集的旧值来切。</p>
   */
  onSwitchPayMethod(e) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id) return
    const available = (this.data.payMethods || []).some(m => m.enabled && m.id === id)
    if (!available) {
      wx.showToast({ title: '这个支付方式当前不可用', icon: 'none' })
      return
    }
    if (id === this.data.selectedMethod) return
    // 现金要弹"送达后付款"的确认，切换过去时先清掉上一次的确认态，由 onSubmit 重新触发
    this.setData({ selectedMethod: id, showOfflineConfirm: false })
    // 金额/费用/票预览都要按新的支付方式重算 —— 走页面既有的报价入口，不在前端自己算
    this.refreshQuote()
  },

  /**
   * 提交下单。⚠️ 这里的闸门顺序（报价新鲜度 → 支付方式确认 → 水票是否够 → 押金告知）
   * 是**防"钱与单不一致"**的，改动前先读方法体里的注释，别为了少点一次弹窗调整顺序。
   */
  async onSubmit() {
    if (this.data.submitting) return

    // ===== 购物车没动 = 按钮此刻显示的是「继续支付/查看这笔订单」⇒ 去那张单，不建新单 =====
    // 放在最前面（先于地址/商品校验）：这是"去看已有订单"，不是一次新的提交，
    // 不该因为"这一单的商品刚好下架了"之类的校验被拦下。
    const pending = this._pendingOrderForCurrentCart()
    if (pending) {
      this.onViewPendingOrder()
      return
    }

    if (!(this.data.products || []).length) {
      wx.showToast({ title: '请选择商品', icon: 'none' })
      return
    }

    if (this.data.quoteLoading) {
      wx.showToast({ title: '正在核实报价，请稍候', icon: 'none' }); return
    }
    if (this.data.quoteError || !this.data.quoteReady || !this._hasCurrentQuote()) {
      const needsStation = this.data.quoteNeedsStation
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  title: needsStation ? '水站待完善配送计费' : '费用尚未确认', content: this.data.quoteError || '请先确认本次费用和支付方式，再提交订单。',
        confirmText: needsStation ? '联系水站' : '重新计算费用', cancelText: '留在本页',
        success: result => { if (result.confirm) needsStation ? this.onCallStation() : this.onRetryQuote() } })
      return
    }

    // [v35] 硬拦（起送量/配送范围被站长配成不接单）在前端就地挡住：
    // 让客户填完地址、点了提交才被后端拒，体验上像是"系统坏了"。
    // reason 由后端下发（与 createOrder 的拒绝判据同源），前端不自己判断该不该拦。
    if (this.data.blocked) {
      const missing = (this.data.missingRights || [])[0]
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
        title: '暂不可下单',
        content: this.data.blockReason || '当前订单暂不满足下单条件，请调整后重试',
        showCancel: !!missing,
        confirmText: missing ? '单独交桶押金' : '知道了',
        success: (res) => {
          if (missing && res.confirm) wx.navigateTo({ url: '/pages/barrel/purchase?stationId=' + this.data.stationId + '&productId=' + missing.productId + '&quantity=' + missing.quantity + '&from=order' })
        }
      })
      return
    }

    const { products, address, note, stationId, selectedMethod } = this.data

    if (!address) {
      // [2026-09-20 真机联调] address 为空有两种原因：客户确实没设地址 / 地址接口没拉到。
      // 原来一律说「请选择配送地址」，把后者也说成前者 —— 客户会去反复重设地址，
      // 而问题根本不在那儿（AGENTS §8.22 的"失败被当成事实"）。这里按 addressLoadError 分开说。
      wx.showToast({
        title: this.data.addressLoadError
          ? '收货地址没加载出来，请退出重进本页重试'
          : '请选择配送地址',
        icon: 'none'
      })
      return
    }

    if (!products || products.length === 0) {
      wx.showToast({ title: '请选择商品', icon: 'none' })
      return
    }

    // 2 = PayMethod.CASH（货到付款）：综合确认弹窗里包含线下支付提醒
    // [2026-10-06] 已合并到下方综合确认弹窗，不再单独弹出
    // if (selectedMethod === 2 && !this.data.showOfflineConfirm) {
    //   this.setData({ showOfflineConfirm: true })
    //   return
    // }

    // [2026-09-19] 水票不足就地拦住（产品口径：「点击水票后优先水票支付，但经校验后
    // 发现水票不足以覆盖该订单时…」——校验点就在这里，而不是等支付时报"余额不足"）。
    //
    // ⚠️ 为什么是"拦"而不是"放过去让它失败"：水票支付是**整单**结清，票不够时
    // `deductTickets` 会抛错 → 订单已创建但 `payment_status` 停在 0 → 按派单判据
    // **这单进不了站长视野**（客户以为下单成功了，实际没人看得见）。宁可当场拦住。
    //
    // 提交前**重跑一次报价**再判定：客户可能刚在别处补了票，用页面上的旧数据会误伤。
    // 重跑不会重复弹企业身份窗（maybePromptEnterprise 有 this.enterprisePrompted 闸门）。
    if (selectedMethod === 3) {
      const verified = await this.refreshQuote()
      // 报价错误已转为可读状态；await 返回后仍须检查，不能继续使用旧票预览建单。
      if (!verified || !this.data.quoteReady || this.data.quoteLoading || this.data.quoteError || this.data.blocked) return
      if (this.data.selectedMethod !== selectedMethod) {
        wx.showToast({ title: '支付方式已变化，请确认后再提交', icon: 'none' }); return
      }
      const tp = this.data.ticketPay
      if (tp && !tp.fullyCovered) {
        // 标题与结论都由后端下发：它要区分"某商品根本不能用票（补票也没用）"
        // 与"票不够（补票或者改选）"，前端分不出来也不该分。
        // [2026-09-20] 按钮从只有一个"知道了"改成**可执行的两个动作**：
        //   · 「去买水票」→ 跳购票页（这就是"先补齐水票再下单"那条路，也是购票页的**唯一入口**）；
        //   · 「留在本页」→ 关掉弹窗回结算页改选支付方式（货到付款/微信在那里切）。
        // 原实现客户看完提示只能自己去找购票入口 —— 而全仓根本没有跳转购票页的地方，等于死路。
        // 判定用后端下发的结构化 reason，**不比对 title 文案**（文案是给人看的，不是判据）。
        const canBuyTicket = tp.reason === 'INSUFFICIENT'
        const ticketHint = typeof tp.hint === 'string' ? tp.hint.trim() : ''
        // 2026-10-24：非缺票情形没有自动切换动作，按钮仅确认知悉，正文指向手动选择。
        showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
          title: tp.title || '暂不能用票支付',
          content: canBuyTicket ? (ticketHint || '水票不足以覆盖本单，请改选支付方式或先补齐水票')
            : (ticketHint ? ticketHint.replace(/[。！？；，、\s]+$/, '') + '。' : '') + '请改选其他可用支付方式。',
          showCancel: canBuyTicket,
          confirmText: canBuyTicket ? '去买水票' : '知道了',
          cancelText: '留在本页',
          success: (r) => {
            // 只有"余额不够"才把人引去买票；"商品根本不能用票"时补票没用（后端 hint 已写明）
            if (canBuyTicket && r.confirm) {
              this.onGoBuyTicket()
            }
          }
        })
        return
      }
    }

    // 配送中桶提醒：有水桶正在配送中，且本次下单会产生额外桶押金时，先友好提示
    // [2026-10-06] 已合并到综合确认弹窗，不再单独弹出
    // if (this.data.hasInTransitBarrels && this.data.extraDepositBuckets > 0 && !this.data.inTransitReminderAck) {
    //   this.setData({ showInTransitReminder: true, inTransitReminderAck: true })
    //   return
    // }

    // 统一确认和直接提交共用报价闸门，不能使用失效报价建单。
    if (!this._finalSubmissionAllowed()) return
    // [2026-10-06] 综合确认弹窗：合并缺货/线下支付/配送中桶提醒
    const needShortageConfirm = this.data.shortageItems && this.data.shortageItems.length > 0
    const needOfflineConfirm = this.data.selectedMethod === 2
    const needInTransitReminder = this.data.hasInTransitBarrels && this.data.extraDepositBuckets > 0 && !this.data.inTransitReminderAck
    if (needShortageConfirm || needOfflineConfirm || needInTransitReminder) {
      let confirmType = ''
      if (needShortageConfirm) confirmType = 'shortage'
      else if (needOfflineConfirm) confirmType = 'offline'
      else if (needInTransitReminder) confirmType = 'inTransit'
      this.setData({
        showUnifiedConfirm: true,
        unifiedConfirmType: confirmType
        // 注意：inTransitReminderAck 不在打开弹窗时标记，只在用户真正点击"确认下单"时才记录
      })
      this._unifiedConfirmation = this._captureConfirmation()
      return
    }

    if ((this.data.barrelPurchases || []).length && !this.data.barrelPurchaseConfirmed) {
      this.confirmBarrelPurchase(); return
    }
    // ===== 提交前最终校验：报价是否仍然有效 =====
    // [2026-10-06] 综合确认弹窗"确认"后，重新检查报价新鲜度，防止过期报价被提交
    if (!this.data.quoteReady || this.data.quoteLoading || this.data.quoteError || this.data.blocked) {
      wx.showToast({ title: '请先核实最新报价', icon: 'none' })
      return
    }

    await this._createOrder(false)
  },

  /** 同次付款仍分项记账；占用中的旧容量可等待，不静默多收一份押金。 */
  confirmBarrelPurchase(continueSubmission) {
    const session = captureSession(), seq = this._quoteRequestSeq
    const lines = this.data.barrelPurchases || []
    const busy = lines.some(l => Number(l.busyRights) > 0)
    const text = lines.map(l => (l.productName || '商品编号 ' + l.productId) + '：新增桶押金 ' + l.quantity
      + ' 份，单价 ¥' + Number(l.unitPrice).toFixed(2) + '，本次桶押金 ¥' + Number(l.amount).toFixed(2)).join('；')
    const confirmationKey = this._confirmationKey()
    showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  title: '确认本次新增桶押金',
      content: text + '。与本单水款一起付款，收齐款项后押金生效。' + (busy ? '已有桶数被其他订单占用，可等待恢复可用，或增交本次押金。' : '也可返回，在水桶与押金页单独办理。'),
      confirmText: '一起付款', cancelText: busy ? '暂不增交' : '返回修改',
      success: result => {
        if (!result.confirm || seq !== this._quoteRequestSeq || confirmationKey !== this._confirmationKey()
          || !isCurrentSession(session) || !this._hasCurrentQuote() || !this.data.quoteReady || this.data.blocked) return
        this.setData({ barrelPurchaseConfirmed: true })
        if (continueSubmission) continueSubmission()
        else this.onSubmit()
      }
    })
  },

  onStandalonePurchase() {
    const missing = (this.data.barrelPurchases || this.data.missingRights || [])[0]
    if (!missing || this.data.submitting || this.data.quoteLoading) return
    wx.navigateTo({ url: '/pages/barrel/purchase?stationId=' + this.data.stationId + '&productId=' + missing.productId + '&quantity=' + missing.quantity + '&from=order' })
  },

  /**
   * 本次下单意图的比较指纹；unknown 时变化只阻止新建，不能据此丢掉原键。
   * 与 utils/orderIntent.js 的 fingerprint 一一对应。
   */
  onPickTicketFeeMethod(e) {
    if (this.data.submitting || this.data.submitState === 'unknown') return
    const id = Number(e.currentTarget.dataset.id)
    if (!(this.data.ticketFeeMethods || []).some(m => m.id === id && m.enabled)) return
    this.setData({ ticketFeePaymentMethod: id }, () => this.refreshQuote())
  },
  _currentIntent() {
    return {
      customerId: getCustomerId(),
      stationId: this.data.stationId,
      addressId: this.data.address && this.data.address.id,
      paymentMethod: this.data.selectedMethod,
      ticketFeePaymentMethod: this.data.selectedMethod === 3 ? this.data.ticketFeePaymentMethod : undefined,
      items: (this.data.products || []).map(p => ({ productId: p.id, quantity: p.quantity || 1 }))
    }
  },

  /**
   * 刚刚下的那一单是否仍然对应**当前这个购物车**（= 页面该显示"已下单"态）。
   *
   * <p>判据两条：① 五要素指纹完全相同；② 在 {@link RECENT_ORDER_WINDOW_MS} 内。</p>
   *
   * <p><b>为什么用指纹而不是"键"</b>：指纹里就是客户 + 水站 + 地址 + 商品明细 + 支付方式 ——
   * 客户只要动过其中任何一项，就是另一笔生意，这里自动为 false，"立即下单"照常可用。
   * 于是**不需要**在改数量/改地址的每个入口去手动清理状态（那种"记得清"的写法迟早漏一处）。</p>
   */
  _pendingOrderForCurrentCart() {
    const last = this.data.lastSubmittedOrder
    if (!last || !last.orderId) return null
    if ((Date.now() - (last.at || 0)) >= RECENT_ORDER_WINDOW_MS) return null
    if (last.fingerprint !== orderIntent.fingerprint(this._currentIntent())) return null
    return last
  },

  /** 把"已下单"态投影到页面（按钮文案与提示行都读它）。改内容/离开页面后自行失效。 */
  _syncPendingOrderState() {
    const pending = this._pendingOrderForCurrentCart()
    let known = false
    try {
      const request = orderIntent.getRequest(captureSession())
      known = !!request && request.phase === 'known' && !request.busy
    } catch (error) { /* 读不到原件不能解除 unknown；只使用已确认的 known 事实。 */ }
    this.setData({
      ...(known && this.data.submitState === 'unknown' ? { submitState: 'idle', unknownResultText: '' } : {}),
      pendingOrderId: pending ? pending.orderId : null,
      pendingOrderPaid: pending ? pending.paid === true : false,
      // 旧缓存只有 paid=false 时无法区分未付/未核实，展示为待确认。
      pendingOrderPaymentState: pending ? (pending.paid === true ? 'paid' : pending.paymentState || 'unknown') : 'unknown'
    }, () => this._measureOrderRecoveryBar())
  },

  /**
   * 保留已确认订单回执；十分钟只控制最近订单展示，不能丢掉升级迁移需要的幂等事实。
   * 单独抽成方法是为了让流程测试能驱动它 —— 真机上它由 onLoad 调用，而测试不跑 onLoad。
   */
  _restorePendingOrderFromStorage() {
    try {
      const saved = wx.getStorageSync(RECENT_ORDER_KEY)
      if (saved && saved.orderId && saved.fingerprint
          && String(saved.fingerprint).split('|')[0] === String(getCustomerId())) {
        this.setData({ lastSubmittedOrder: saved })
      }
    } catch (e) {
      // 读取失败不猜原单不存在；是否可发送仍由完整原件与 legacy key-only 护栏决定。
    }
  },

  /** 「看订单详情 ›」：去那一单的结果页（那里有付款/取消等全部入口）。 */
  onViewPendingOrder() {
    const pending = this._pendingOrderForCurrentCart()
    if (!pending) return
    this._openOrderResult(pending.orderId)
  },

  /** 绑定原单、水站和最初登录周期；导航恢复不依赖后来编辑的购物车，也不发资金请求。 */
  _captureOrderNavigation(orderId) {
    const original = this._originalOrderRequest
    const body = original && String(original.orderId) === String(orderId) && original.body
    return { orderId, paymentMethod: body ? body.paymentMethod : this.data.selectedMethod,
      ticketFeePaymentMethod: body ? body.ticketFeePaymentMethod : this.data.ticketFeePaymentMethod,
      ticketFeeQuoteAmount: body ? body.ticketFeeQuoteAmount : this.data.ticketFeeAmount,
      wechatPay: original && body ? original.wechatPay : this.data.wechatPay,
      paymentContext: original && body ? original.paymentContext : null,
      stationId: this.data.stationId, selectedStationId: stationStorage.getId(),
      session: captureSession(), epoch: this._orderNavigationEpoch || 0 }
  },

  _orderNavigation() {
    if (!this._orderResultNavigator) {
      this._orderResultNavigator = createOrderResultNavigator({ wx,
        valid: proof => !!proof && !!proof.orderId && !!proof.stationId && proof.session.loggedIn && !!proof.session.customerId
          && !this._orderNavigationHidden && !this._quoteDestroyed
          && proof.epoch === (this._orderNavigationEpoch || 0)
          && String(proof.selectedStationId) === String(stationStorage.getId())
          && String(proof.stationId) === String(this.data.stationId) && isCurrentSession(proof.session),
        update: state => this._setOrderNavigationPresentation(state)
      })
    }
    return this._orderResultNavigator
  },

  /** 仅更新布局；恢复提示或报价原因消失后重测，不改导航或付款状态。 */
  _setOrderNavigationPresentation(state) {
    this._orderRecoveryLayoutSeq = (this._orderRecoveryLayoutSeq || 0) + 1
    this.setData({ orderNavigationBusy: state.busy, orderNavigationError: state.error,
      orderNavigationRecoveryStyle: state.error ? this.data.orderNavigationRecoveryStyle : ''
    }, () => this._measureOrderRecoveryBar())
  },

  /** 恢复卡与报价原因均按整栏实测高度留白；测量失败由页面样式保底，不影响业务。 */
  _measureOrderRecoveryBar() {
    const notice = () => this.data.orderNavigationError
      || (this.data.submitState === 'unknown' ? (this.data.unknownResultText || '原提交待核实') : '')
      || (this.data.blocked && !this.data.submitting && !this.data.pendingOrderId
        && this.data.submitState !== 'unknown' && this.data.quoteBlockSummary) || ''
    const key = notice()
    const seq = this._orderRecoveryLayoutSeq = (this._orderRecoveryLayoutSeq || 0) + 1
    if (!key) {
      if (this.data.orderNavigationRecoveryStyle) this.setData({ orderNavigationRecoveryStyle: '' })
      return
    }
    if (this._orderNavigationHidden || this._quoteDestroyed || typeof wx.createSelectorQuery !== 'function') return
    const session = captureSession(), stationId = this.data.stationId
    try {
      wx.createSelectorQuery().in(this).select('.bottom-bar').boundingClientRect(rect => {
        if (seq !== this._orderRecoveryLayoutSeq || key !== notice()
            || this._orderNavigationHidden || this._quoteDestroyed || !isCurrentSession(session)
            || stationId !== this.data.stationId) return
        if (!rect || !Number.isFinite(rect.height) || rect.height <= 0) return
        this.setData({ orderNavigationRecoveryStyle: 'padding-bottom:calc(' + Math.ceil(rect.height) + 'px + 24rpx)' })
      }).exec()
    } catch (e) { /* 布局测量失败不得影响原单及恢复动作。 */ }
  },

  _invalidateOrderNavigation() {
    this._orderNavigationHidden = true
    this._orderNavigationEpoch = (this._orderNavigationEpoch || 0) + 1
    if (this._orderResultNavigator) this._orderResultNavigator.invalidate()
  },

  /** 2026-10-10：三处裸跳转曾静默失败；失败只留下原单导航恢复，不抛入建单失败 catch。 */
  _openOrderResult(orderId, proof = this._captureOrderNavigation(orderId)) {
    const last = this.data.lastSubmittedOrder
    const target = { ...proof, paid: !!last && String(last.orderId) === String(orderId) && last.paid === true }
    const opened = this._orderNavigation().open(target)
    // lastOrderId 是便捷索引；旧身份/站别不写入，写不下也不影响已确认的付款事实。
    if (opened) { try { wx.setStorageSync('lastOrderId', orderId) } catch (e) { /* 保留页面内原单凭据。 */ } }
    return opened
  },

  onRetryOrderNavigation() { if (this._orderResultNavigator) this._orderResultNavigator.retry() },
  onOpenMyOrders() { if (this._orderResultNavigator) this._orderResultNavigator.orders() },

  /** 记下"刚刚成功建出来的这一单"，供 _pendingOrderForCurrentCart 判定。 */
  _rememberSubmittedOrder(orderId, fingerprint, paid, paymentState) {
    const snapshot = {
      orderId: orderId,
      fingerprint: fingerprint,
      at: Date.now(),
      // paid 决定按钮文案：还没结清 ⇒「继续支付」；已付/水票结清 ⇒「查看这笔订单」
      paid: paid === true,
      paymentState: paid === true ? 'paid' : paymentState || 'unknown'
    }
    this.setData({ lastSubmittedOrder: snapshot })
    this._syncPendingOrderState()
    // 也写一份到本地：客户会在"跳结果页"与"回下单页"之间来回，页面实例会重建 ——
    // 只放内存里，"已下单"态在重进页面后就没了（而这正是实测那次"点 3 下成交 3 单"的场景）。
    // ⚠️ 读回时不另判客户：指纹第一段就是 customerId，换账号后指纹必然不同、状态自然不生效
    //    （与 utils/orderIntent.js「按客户隔离」同一纪律）。
    try {
      wx.setStorageSync(RECENT_ORDER_KEY, snapshot)
    } catch (e) {
      // 存不下就只保内存版：宁可少一层保护，也不阻断下单
    }
  },

  /** 这一次提交最终有没有把钱结清（决定"已下单"态显示「继续支付」还是「查看这笔订单」）。 */
  _markPendingOrderPaid(paid, paymentState) {
    const last = this.data.lastSubmittedOrder
    if (!last || !last.orderId) return
    this._rememberSubmittedOrder(last.orderId, last.fingerprint, paid, paymentState)
  },

  /**
   * 真正发建单请求。**只有这里会建单**。
   *
   * @param {boolean} confirmShortage 缺货弹窗里客户选了"同意等待安排"才为 true；
   *        它进的是同一个幂等键 + 同一份业务请求（服务端 requestDigest 不含这个标记，
   *        所以"同键带标记重提"天然可用）。
   */
  async _createOrder(confirmShortage) {
    if (this.data.submitting || this._quoteDestroyed) return
    const session = captureSession()
    if (!session.loggedIn || !session.customerId) return
    const current = () => isCurrentSession(session) && !this._quoteDestroyed
    const intent = this._currentIntent(), fingerprint = orderIntent.fingerprint(intent)
    let original
    try { original = orderIntent.getRequest(session, this.data.lastSubmittedOrder) }
    catch (error) { this._showOrderRecoveryBlocked(error.message); return }

    // 2026-10-13：unknown 不随购物篮编辑或十分钟提示窗口过期而消失；先核实原单再开始新单。
    if (original && original.phase === 'unknown' && original.fingerprint !== fingerprint) {
      this._showOrderRecoveryBlocked('原提交结果尚未确认，请先到我的订单核实原单，再下新订单')
      return
    }
    if (original && original.busy) {
      this._showOrderRecoveryBlocked('原提交正在核实，请稍候，不要重复提交')
      return
    }
    const pending = this._pendingOrderForCurrentCart()
    if (pending) { this._openOrderResult(pending.orderId); return }
    if (original && original.phase === 'known' && original.fingerprint === fingerprint
        && Date.now() - original.at < RECENT_ORDER_WINDOW_MS) {
      this._rememberSubmittedOrder(original.orderId, original.fingerprint, false)
      this._openOrderResult(original.orderId)
      return
    }
    const replay = original && original.phase === 'unknown'
    if (!replay && !this._finalSubmissionAllowed()) return
    let requestRecord
    try {
      if (replay) requestRecord = original
      else {
        if ((this.data.barrelPurchases || []).length && !this.data.barrelPurchaseConfirmed) { this.confirmBarrelPurchase(); return }
        const body = {
          items: this.data.products.map(p => ({ productId: p.id, waterTypeId: p.waterTypeId || null,
            productName: p.name, productSpec: p.spec || '', productPrice: parseFloat(p.price) || 0,
            productDeposit: parseFloat(p.deposit) || 0, quantity: p.quantity || 1 })),
          addressId: this.data.address.id, specialNote: this.data.note, source: 3,
          paymentMethod: this.data.selectedMethod, stationId: this.data.stationId,
          ...(this.data.selectedMethod === 3 ? { ticketFeePaymentMethod: this.data.ticketFeePaymentMethod,
            ticketFeeQuoteAmount: this.data.ticketFeeAmount, ticketDeliveryCreditQuote: this.data.ticketDeliveryCredit } : {}),
          extraDeposit: this.data.extraDepositAmount || 0,
          barrelPurchases: (this.data.barrelPurchases || []).map(l => ({ productId: l.productId, quantity: l.quantity, unitPrice: Number(l.unitPrice) })),
          confirmShortage: confirmShortage === true
        }
        requestRecord = orderIntent.prepareRequest(intent, body, session, this.data.wechatPay,
          { amount: this.data.totalAmount, waterAmount: this.data.totalWaterCost, barrelDeposit: this.data.totalDeposit,
            extraDepositBuckets: this.data.extraDepositBuckets, extraDepositAmount: this.data.extraDepositAmount }, this.data.lastSubmittedOrder)
      }
      // 首发保存并读回核实失败时零请求；可信 unknown 原件在后来存储故障时仍能同键重放。
      if (!orderIntent.beginRequest(requestRecord)) return
    } catch (error) {
      this._showOrderRecoveryBlocked(error.message || '原提交记录没能保存完整，尚未发送，请重试')
      return
    }
    this._originalOrderRequest = requestRecord
    const request = JSON.parse(JSON.stringify(requestRecord.body))
    const navigationProof = { ...this._captureOrderNavigation(null), stationId: request.stationId, session,
      paymentMethod: request.paymentMethod, ticketFeePaymentMethod: request.ticketFeePaymentMethod, ticketFeeQuoteAmount: request.ticketFeeQuoteAmount, wechatPay: requestRecord.wechatPay, paymentContext: requestRecord.paymentContext }
    const cartProof = this._sourceCart && !replay ? captureSubmittedCart(app, request.stationId, request.items) : null
    const cartEpoch = this._orderNavigationEpoch || 0
    this.setData({ submitting: true, submitState: 'creating', idempotencyKey: request.idempotencyKey,
      showOfflineConfirm: false, showAssetConfirm: false, showShortageConfirm: false, showUnifiedConfirm: false })
    try {
      const orderRes = await createOrder(request)
      const data = (orderRes && orderRes.data) || null
      if (data && data.needConfirm === true && requestRecord.phase !== 'known') {
        orderIntent.settleRequest(requestRecord, 'prepared')
        if (current() && !this._quoteHidden && fingerprint === orderIntent.fingerprint(this._currentIntent())) {
          this._showShortageConfirm(data.shortages)
        }
        return
      }
      const orderId = requestRecord.phase === 'known' ? requestRecord.orderId : pickOrderId(data)
      if (orderId == null) {
        if (current()) this._showOrderRecoveryBlocked('下单结果尚未确认。重试不会重复下单，也可到“我的订单”核对。')
        return
      }
      // 原回执只登记原请求指纹；页面编辑、卸载或重新登录不能授权旧回调继续付款。
      orderIntent.settleRequest(requestRecord, 'known', orderId)
      if (!current()) return
      consumeSubmittedCart(app, cartProof, () => current() && !this._quoteHidden
        && String(this.data.stationId) === String(request.stationId)
        && cartEpoch === (this._orderNavigationEpoch || 0))
      this._rememberSubmittedOrder(orderId, requestRecord.fingerprint, false)
      payMethodStorage.set(request.paymentMethod)
      await this.proceedToPayment(orderId, data, { ...navigationProof, orderId })
    } catch (error) {
      // 2026-10-13 独审：首发前只有 prepared，明确事务拒绝后仍锁 unknown 会让修正商品/地址永远无法提交。
      // 只解除本次首次且可证明未建单的业务拒绝；历史 unknown 重放遭拒和幂等冲突仍保留完整原件。
      if (!replay && requestRecord.phase === 'unknown' && isDefiniteFirstOrderRejection(error)) {
        orderIntent.settleRequest(requestRecord, 'prepared')
        if (current()) {
          this.setData({ submitState: 'idle', unknownResultText: '' }, () => this._measureOrderRecoveryBar())
          if (request.paymentMethod === 3 && request.ticketFeeQuoteAmount != null) this.refreshQuote()
          showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  title: '订单未创建', content: errorText(error, '本次下单未被接受') + '\n\n请调整后重新提交。', showCancel: false, confirmText: '知道了' })
        }
        return
      }
      // 停业/地址校验可能在幂等查找之前拒绝重放；businessRejected 不能证明历史 unknown 原单不存在。
      if (!current()) return
      this._showOrderRecoveryBlocked('下单结果尚未确认，请重试或到“我的订单”核对。')
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  title: '原提交还需核实', content: errorText(error, '本次结果尚未确认。') + '\n\n'
        + '订单可能已创建，重试不会重复下单。', confirmText: '重试', cancelText: '先查看',
        success: result => {
          if (result.confirm && current() && !this._quoteHidden && requestRecord.phase === 'unknown') this._createOrder(false)
        } })
    } finally {
      orderIntent.releaseRequest(requestRecord)
      if (current()) this.setData({ submitting: false,
        submitState: requestRecord.phase === 'unknown' ? 'unknown' : 'idle' }, () => this._measureOrderRecoveryBar())
    }
  },

  _showOrderRecoveryBlocked(message) {
    this.setData({ submitting: false, submitState: 'unknown', unknownResultText: errorText({ message }, '下单结果尚未确认，请核对原订单或重试。') }, () => this._measureOrderRecoveryBar())
  },

  _restoreOrderRequest() {
    try {
      const request = orderIntent.getRequest(captureSession(), this.data.lastSubmittedOrder)
      if (request && request.phase === 'unknown') this._showOrderRecoveryBlocked('原提交结果尚未确认，请重试核实原提交或到我的订单查看。')
      else if (request && request.phase === 'known' && !request.busy) this.setData({ submitState: 'idle', unknownResultText: '' }, () => this._measureOrderRecoveryBar())
    } catch (error) {
      this._showOrderRecoveryBlocked(error.message)
      const receipt = this.data.lastSubmittedOrder
      if (error.legacyOrderKey && receipt && receipt.orderId) {
        const session = captureSession()
        getOrderDetail(receipt.orderId).then(result => {
          if (!isCurrentSession(session) || this._quoteDestroyed) return
          if (orderIntent.reconcileKnownOrder(result && result.data, session)) {
            this.setData({ submitState: 'idle', unknownResultText: '' }, () => this._measureOrderRecoveryBar())
          }
        }).catch(() => { /* 查询失败或未命中不能证明原单不存在，保留原 key-only 保护。 */ })
      }
    }
  },

  /** 缺货确认弹窗（契约 A1）：说清"哪些商品、要多少、现在有多少、等货的含义"。
      [2026-10-06] 已合并到综合确认弹窗，不再单独弹出。 */
  _showShortageConfirm(shortages) {
    const products = new Map((this.data.products || []).map(product => [String(product.id), product]))
    const list = (Array.isArray(shortages) ? shortages : []).map(shortage => {
      const product = products.get(String(shortage.productId))
      const unit = product && product.quantityUnit ? product.quantityUnit : itemUnit(product)
      const name = shortage.productName || '商品'
      const need = shortage.requested == null ? '' : `要 ${shortage.requested} ${unit}`
      const stock = shortage.stock == null ? '当前缺货' : `现有 ${shortage.stock} ${unit}`
      return { ...shortage, description: `${name}：${need}${need && stock ? '，' : ''}${stock}` }
    })
    // 改为触发综合确认弹窗
    this.setData({
      showUnifiedConfirm: true,
      unifiedConfirmType: 'shortage',
      shortageItems: list,
      shortageText: list.map(item => item.description).join('\n') || '部分商品当前库存不足',
      submitting: false,
      submitState: 'idle'
    })
    this._unifiedConfirmation = this._captureConfirmation()
  },

  /** 缺货后"返回调整"：关掉弹窗，页面仍可编辑；**没有建单、没有付款**（契约 A1）。
      [2026-10-06] 保留方法备用，实际由综合确认弹窗的 onUnifiedConfirmCancel 处理。 */
  onShortageBack() {
    this._unifiedConfirmation = null
    this.setData({ showShortageConfirm: false, showUnifiedConfirm: false, unifiedConfirmType: '', shortageItems: [], shortageText: '' })
    wx.showToast({ title: '已返回，可调整数量或换个商品', icon: 'none' })
  },

  /** 缺货后"同意等待安排"：同一幂等键 + confirmShortage=true 重提（只可能产生一张单）。
      [2026-10-06] 保留方法备用，实际由综合确认弹窗的 onUnifiedConfirmOk 处理。 */
  onShortageAgree() {
    if (this.data.showUnifiedConfirm) return this.onUnifiedConfirmOk()
    if (!this.data.quoteReady || this.data.quoteLoading || this.data.quoteError || this.data.blocked) {
      wx.showToast({ title: '请先核实最新报价', icon: 'none' }); return
    }
    this.setData({ showShortageConfirm: false, showUnifiedConfirm: false })
    this._createOrder(true)
  },

  /** 「提交结果未知」时的重试：同一个键重提，服务端命中幂等就返回原单。 */
  onRetryUnknown() {
    this._createOrder(false)
  },

  async proceedToPayment(orderId, data, navigationProof = this._captureOrderNavigation(orderId)) {
    const current = () => isCurrentSession(navigationProof.session) && !this._quoteDestroyed
    if (!current()) return
    // 下单响应里的 warnings（水站营业状态提示 / 欠桶提醒 / 缺货提示）**必须让客户看到**：
    // 后端一直在下发，前端从来没读过，等于白提醒。营业状态是"不阻断但要说清楚"的软状态。
    //
    // ⚠️ [2026-09-26 修] 这里传的必须是**已解包的 data**（本函数第二参数就是解包后的 data）：
    //   原实现两边形状不一致 —— 调用方传 `data`，而 showOrderWarnings 又去读 `orderRes.data.warnings`，
    //   等于读 `data.data.warnings`（恒 undefined），营业中/欠桶这类软提醒被**静默丢掉**。
    //   现在两侧统一为"解包后的 data"（形参已改名 orderData，免得再被当成响应体）。
    await this.showOrderWarnings(data)
    if (!current()) return

    // ===== 3 = PayMethod.TICKET（水票支付）：下单即视同已付，补一条支付流水用于对账 =====
    // ===== 1 = PayMethod.WECHAT（微信）：**只有服务端确认走模拟渠道**时才发这一笔 =====
    //
    // [2026-09-26] 原来只有水票那一支会调 createPayment，微信建完单直接去结果页 ——
    //   于是"选微信 → 订单停在待收款(1) → 站长/配送员列表里看不见这张单"，
    //   而服务端的模拟渠道**只在 PaymentServiceImpl.createPayment 里成形**
    //   （方式=微信 且 app.payment.mock-wechat-pay=true → 服务端重算金额、写 PAID 流水、
    //   订单置 payment_status=2、入账押金），光建单永远不会触发它。
    //   现在两支走**同一条**同单付款路径：金额/流水/押金/库存预留全部沿用服务端原路径，
    //   前端不自己置已付、也不碰真实 wx.requestPayment。
    //
    // 判据来自服务端报价下发的 wechatPay.enabled（唯一实现在 PayMethod.payChannel），
    // 前端**不按 id===1 猜**渠道能力 —— 那等于把渠道开关复制到客户端。
    // 隐藏页会失效报价；已发出的原单仍沿用提交时渠道能力，不能被清展示或下一地址报价改变。
    const payMethod = navigationProof.paymentMethod || this.data.selectedMethod
    const wechatPay = navigationProof.paymentMethod ? navigationProof.wechatPay : this.data.wechatPay
    const wechatReady = !!(wechatPay && wechatPay.enabled)
    const feeMethod = navigationProof.ticketFeePaymentMethod
    if ((payMethod === 3 && (feeMethod !== 2 || Number(navigationProof.ticketFeeQuoteAmount) === 0)) || (payMethod === 1 && wechatReady)) {
      const outcome = await this._paySameOrder(orderId, payMethod, navigationProof)
      if (!current()) return
      // "已下单"态的按钮文案跟着真实结果走：结清了就显示「查看这笔订单」，没结清显示「继续支付」
      this._markPendingOrderPaid(outcome.ok === true, outcome.state)
      if (!outcome.ok) {
        // 失败/超时不等于"没下单"：**先回查原单的支付事实**（契约 A3），再决定怎么说。
        // 已扣票或已入账的情况绝不能再次扣款 —— _paySameOrder 只是回读，不做任何写动作。
        await new Promise((resolve) => {
          // 回查也失败时只能说明结果未知，续办始终绑定这张原单。
          const unknown = outcome.state === 'unknown'
          const title = unknown ? '订单已提交，付款结果待确认' : '订单已提交，但支付还没成功'
          const body = outcome.state === 'paid'
            ? '款项已经结清，可以放心等配送。'
            : unknown ? '订单已创建（订单号 ' + orderId + '），付款结果待确认。可查询订单或重试本单付款。'
            : errorText(outcome.error, '支付暂未完成，请核对原订单')
              + '。订单已创建（订单号 ' + orderId + '），付款尚未完成。'
          showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
            title,
            content: body,
            showCancel: outcome.state !== 'paid',
            // [2026-10-10] 未知结果优先查原单；交换按钮时同步映射分支，不能把查单变成再次付款。
            confirmText: unknown ? '查原单' : (outcome.state === 'paid' ? '看订单' : '再试一次'),
            cancelText: unknown ? '再试一次' : '看订单',
            success: (r) => {
              if (!current()) return
              const retryChosen = unknown ? r.cancel === true : r.confirm === true
              if (!retryChosen) {
                // 未知时确认 = 查原单；已知失败时取消 = 看订单，均去同一原单结果页。
                this.retryPaymentAfterFailure = false
                return
              }
              this.retryPaymentAfterFailure = outcome.state !== 'paid'
            },
            complete: () => resolve()
          })
        })
        if (this.retryPaymentAfterFailure && current()) {
          this.retryPaymentAfterFailure = false
          // 同一个订单号重试：服务端一单一条活跃流水（uk_payment_active_order）兜底，
          // 已有待收款流水时 createPayment 会把它原样返回，不会落第二条、也不会双扣。
          const retry = await this._paySameOrder(orderId, payMethod, navigationProof)
          if (!current()) return
          this._markPendingOrderPaid(retry.ok === true, retry.state)
          if (!retry.ok) {
            // 重试仍不成功：停在结果页（有「去支付」入口 + 后端下发的付款说明），不假报成功
            wx.showToast({
              title: retry.state === 'unknown' ? '支付结果仍未知，请查看原订单' : '还没付成功，可在本页继续支付',
              icon: 'none'
            })
          }
        }
      }
    }

    if (current()) this._openOrderResult(orderId, navigationProof)
  },

  /**
   * 对**同一张订单**发起付款（水票 / 模拟微信），并回读订单的真实支付事实。
   *
   * <p>失败时返回 {@code {ok:false, state}}，{@code state} 取值：
   * {@code 'paid'}（款项其实已结清，只是响应丢了）/ {@code 'unpaid'}（确实没付）/
   * {@code 'closed'}（已退款或已取消）/ {@code 'unknown'}（查不到，不猜）。</p>
   *
   * <p><b>⚠️ 只有服务端回读到的 {@code paymentStatus === 2} 才算成功</b>
   * （{@link #_verifyOrderPayment}）：后端对已存在的活跃流水是**幂等返回**，
   * 真渠道下那条是 {@code PENDING(1)} —— 若拿"请求成功了"当"钱收到了"，
   * 就是在没有真实渠道的部署里假报已付（本仓最忌讳的"界面说做了、账上没动"）。</p>
   */
  async _paySameOrder(orderId, paymentMethod, proof = this._captureOrderNavigation(orderId)) {
    if (!isCurrentSession(proof.session) || this._quoteDestroyed) return { ok: false, state: 'unknown' }
    const context = proof.paymentContext || { amount: this.data.totalAmount, waterAmount: this.data.totalWaterCost,
      barrelDeposit: this.data.totalDeposit, extraDepositBuckets: this.data.extraDepositBuckets, extraDepositAmount: this.data.extraDepositAmount }
    try {
      await createPayment({
        orderId,
        customerId: proof.session.customerId,
        ...context,
        paymentMethod: paymentMethod,
        ticketFeePaymentMethod: Number(proof.ticketFeeQuoteAmount) === 0 ? undefined : proof.ticketFeePaymentMethod,
        ticketProductId: null,
        ticketQty: null
      }, { simulatedWechatPay: (paymentMethod === 1 || paymentMethod === 3 && proof.ticketFeePaymentMethod === 1) && !!((proof.wechatPay || this.data.wechatPay) && (proof.wechatPay || this.data.wechatPay).simulated) })
      // 请求成功 ≠ 钱到账：一律回读订单的支付事实（服务端重算的金额与状态才是真相）
      const state = await this._verifyOrderPayment(orderId)
      return { ok: state === 'paid', state }
    } catch (e) {
      console.error('[OrderCreate] 同单支付失败，先回查原单支付事实:', e)
      const state = await this._verifyOrderPayment(orderId)
      return { ok: state === 'paid', state, error: e }
    }
  },

  /** 回查原单的支付事实（只读；失败就说"查不到"，不猜）。 */
  async _verifyOrderPayment(orderId) {
    try {
      const res = await getOrderDetail(orderId)
      const detail = res && res.data
      const raw = detail && typeof detail === 'object' && !Array.isArray(detail) ? detail.paymentStatus : undefined
      // 2026-10-10：Number(null/'') 曾变成未付，缺失/非法详情也走未付兜底；只认已知支付枚举。
      const ps = typeof raw === 'number' || (typeof raw === 'string' && /^[0-4]$/.test(raw.trim()))
        ? Number(raw) : null
      if (ps === 2) return 'paid'
      if (ps === 3 || ps === 4) return 'closed'
      if (ps === 0 || ps === 1) return 'unpaid'
      return 'unknown'
    } catch (e) {
      console.warn('[OrderCreate] 回查订单支付状态失败:', e && e.message)
      return 'unknown'
    }
  },

  /**
   * 展示下单响应里的 warnings（非阻断）。
   * wx.showModal 是**回调式** API（本仓没有 promisify），所以这里包一层 Promise
   * 以便在跳转前把提示显示完 —— 直接 await showBusinessModal(...) 会恒得 undefined。
   *
   * ⚠️ [2026-09-26 修] 入参是**已经解包的业务 data**（`_createOrder` 里的 `data`），
   *   不是整个响应体。原实现的形参叫 `orderRes` 且读 `orderRes.data.warnings`，
   *   而调用方传进来的就是 data ⇒ 实际读的是 `data.data.warnings`，恒 undefined，
   *   于是营业中/欠桶这类软提醒**静默消失**。形参与名字现在都对齐"解包后的 data"。
   */
  showOrderWarnings(orderData) {
    const rawWarnings = (orderData && orderData.warnings) || []
    const warnings = Array.isArray(rawWarnings) ? Array.from(new Set(rawWarnings)) : []
    if (!Array.isArray(warnings) || !warnings.length) return Promise.resolve()
    return new Promise((resolve) => {
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
        title: '订单已提交',
        content: warnings.join('\n'),
        showCancel: false,
        confirmText: '知道了',
        complete: () => resolve()
      })
    })
  },

  // 历史弹窗入口仍经过正常下单流程，不能绕过押金和缺货授权。
  onAssetConfirmCancel() {
    this.setData({ showAssetConfirm: false })
    wx.showToast({ title: '没有提交订单，可以继续修改', icon: 'none' })
  },

  onAssetConfirmOk() {
    if (!this._finalSubmissionAllowed()) return
    this.setData({ showAssetConfirm: false })
    return this.onSubmit()
  },

  // ===== [2026-10-06] 资产说明常驻折叠条 =====
  onToggleAssetBar() {
    this.setData({ assetBarExpanded: !this.data.assetBarExpanded })
  },

  // ===== [2026-10-06] 综合确认弹窗 =====
  onUnifiedConfirmCancel() {
    this._unifiedConfirmation = null
    this.setData({ showUnifiedConfirm: false, unifiedConfirmType: '', shortageItems: [], shortageText: '' })
    wx.showToast({ title: '没有提交订单，可以继续修改', icon: 'none' })
  },

  _confirmationKey() {
    return JSON.stringify({ intent: this._currentIntent(), note: this.data.note,
      quoteSeq: this._quoteRequestSeq || 0, totalAmount: this.data.totalAmount,
      totalDeposit: this.data.totalDeposit, barrelPurchases: this.data.barrelPurchases,
      shortageItems: this.data.shortageItems })
  },

  _captureConfirmation() {
    return { key: this._confirmationKey(), session: captureSession(),
      shortage: this.data.unifiedConfirmType === 'shortage',
      inTransit: this.data.hasInTransitBarrels && this.data.extraDepositBuckets > 0 }
  },

  _finalSubmissionAllowed() {
    if (this.data.productsLoading || this.data.productsError) {
      wx.showToast({ title: '请先重新核实完整商品清单', icon: 'none' }); return false
    }
    if (!this._hasCurrentQuote() || !this.data.quoteReady || this.data.quoteLoading || this.data.quoteError || this.data.blocked) {
      wx.showToast({ title: '请先核实最新报价', icon: 'none' }); return false
    }
    if (!this.data.address || !(this.data.products || []).length) {
      wx.showToast({ title: '请先确认地址和商品', icon: 'none' }); return false
    }
    // 2026-10-08：阅读须知原先拦住普通下单；保留告知，不替客户记同意或绕过资金授权。
    return true
  },

  async _finishConfirmedOrder(proof) {
    if (this.data.submitting || !proof || !isCurrentSession(proof.session)) return
    if (proof.key !== this._confirmationKey() || !this._finalSubmissionAllowed()) return
    this.setData({ inTransitReminderAck: proof.inTransit ? true : this.data.inTransitReminderAck })
    return this._createOrder(proof.shortage)
  },

  async onUnifiedConfirmOk() {
    if (this.data.submitting || this._confirmingUnified || !this.data.showUnifiedConfirm) return
    const proof = this._unifiedConfirmation
    this._unifiedConfirmation = null
    this.setData({ showUnifiedConfirm: false })
    if (!proof || !isCurrentSession(proof.session)) return
    if (proof.key !== this._confirmationKey() || !this.data.quoteReady || this.data.quoteError || this.data.quoteLoading) {
      this._confirmingUnified = true
      try {
        await this.refreshQuote()
        wx.showToast({ title: '报价已重新核实，请再次确认', icon: 'none' })
      } finally { this._confirmingUnified = false }
      return
    }
    if (!this._finalSubmissionAllowed()) return
    // 综合确认已逐商品列明数量、单价和本次押金，并明确包含购买授权；同一报价只确认一次。
    // proof 的完整报价快照已在上方核对，费用或内容变化必须重新确认。
    if ((this.data.barrelPurchases || []).length) this.setData({ barrelPurchaseConfirmed: true })
    return this._finishConfirmedOrder(proof)
  },

  // 2026-10-28：报价曾自动弹出低频申请。改为主动入口，站别/身份变化后不接迟到确认。
  maybePromptEnterprise(hint) { if (hint) return this.onEnterpriseEntry() },
  async onEnterpriseEntry() {
    if (!this.data.enterpriseHint || this._enterprisePromptFlight) return
    const session = captureSession(), stationId = this.data.stationId, life = this._enterpriseLife || 0
    const current = () => !this._quoteHidden && !this._quoteDestroyed && life === (this._enterpriseLife || 0)
      && isCurrentSession(session) && stationId === this.data.stationId
    this._enterprisePromptFlight = true
    try {
      const hasPending = await this.checkPendingEnterpriseApply()
      if (!current()) return
      if (hasPending === null) { this.setData({ enterpriseEntryError: '申请记录暂未读取，请重试；本次订水不受影响。' }); return }
      this.setData({ enterpriseEntryError: '' })
      if (hasPending) { wx.showToast({ title: '本站已有待审核申请', icon: 'none' }); return }
      await new Promise(resolve => showBusinessModal({ title: '企业订水', content: this.data.enterpriseHint, confirmText: '申请企业', cancelText: '暂不',
        success: r => { if (r.confirm && current()) this.askEnterpriseName() }, complete: resolve, fail: resolve }))
    } finally { this._enterprisePromptFlight = false }
  },

  /** 未核实申请记录返回null，不能冒充没有待审申请。 */
  async checkPendingEnterpriseApply() {
    try {
      const res = await getMyEnterpriseApplies(this.data.stationId)
      if (!res || res.code != null && ![0, 200].includes(res.code) || !Array.isArray(res.data)) throw new Error('申请记录暂未核实')
      const list = res.data
      return list.some((a) => a.status === 'PENDING')
    } catch (e) {
      console.warn('[OrderCreate] 查询企业身份申请失败:', e.message)
      return null
    }
  },

  /**
   * 只问企业名称（后端必填项就这一个），用 wx.showModal 的 editable 形态 ——
   * 需求是"最小闭环、不新增页面"，为这一句话单开一个表单页不值当。
   * 联系人/电话/税号都可留空：站长审核时看得到是谁在下单（订单里有收货人）。
   */
  askEnterpriseName() {
    const session = captureSession(), stationId = this.data.stationId, life = this._enterpriseLife || 0
    const current = () => !this._quoteHidden && !this._quoteDestroyed && life === (this._enterpriseLife || 0)
      && isCurrentSession(session) && stationId === this.data.stationId
    showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
      title: '企业名称',
      editable: true,
      placeholderText: '请填写营业执照上的企业全称',
      success: (r) => {
        if (!r.confirm || !current()) return
        const companyName = (r.content || '').trim()
        if (!companyName) {
          wx.showToast({ title: '企业名称不能为空', icon: 'none' })
          return
        }
        this.submitEnterpriseApply(companyName)
      }
    })
  },

  async submitEnterpriseApply(companyName) {
    const address = this.data.address || {}
    try {
      await submitEnterpriseApply({
        stationId: this.data.stationId,
        companyName,
        // 电话可用就用收货人电话兜底：站长要打电话核实时不至于拿到一条没有任何联系方式的申请
        contactPhone: address.phone || undefined
      })
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
        title: '申请已提交',
        content: '水站审核通过后可成为企业客户，本次订水不受影响。',
        showCancel: false,
        confirmText: '继续下单'
      })
    } catch (e) {
      // 服务端开关关掉时这里收到的就是「企业身份功能当前未开启」，原样展示服务端文案
      wx.showToast({ title: errorText(e, '申请结果尚未确认，请联系水站核对'), icon: 'none' })
    }
  },

  // ===== 桶与押金说明弹窗 =====
  onAssetDetailTap() {
    // 获取水站电话
    this.fetchStationPhone()
    this.setData({ showAssetDetail: true })
  },

  onAssetDetailClose() {
    this.setData({ showAssetDetail: false })
  },

  async fetchStationPhone() {
    if (this.data.stationPhone) return
    try {
      const res = await getStationPublicPhone(this.data.stationId)
      if (res.data && res.data.phone) {
        this.setData({ stationPhone: res.data.phone })
      }
    } catch (e) {
      // [2026-09-26] 这里原来还弹一句「水站电话没取到，请稍后重试」的 toast ——
      // 而拉电话是**进页面时顺手做的**，客户此刻并没有在要打电话：一句自己没触发的失败提示
      // 只会让人以为下单出了问题。现在只记 console，真正的兜底在 onCallStation：
      // 取不到电话就带他去「客服」页（那里会区分"没查到"与"没登记"）。
      console.warn('[OrderCreate] 获取水站电话失败:', e && (e.message || e.errMsg))
    }
  },

  /**
   * 「桶和押金怎么算？」弹窗里的电话行：取到就拨号，取不到就跳「客服」页。
   * ⚠️ 不要在取不到时干点什么也不做 —— 那一行是客户问押金的唯一入口（同 §8.30 判据）。
   */
  onCallStation() {
    if (this.data.stationPhone) {
      wx.makePhoneCall({ phoneNumber: this.data.stationPhone, fail: () => wx.showToast({ title: '电话未拨出，请稍后重试', icon: 'none' }) })
      return
    }
    this.setData({ showAssetDetail: false })
    wx.navigateTo({ url: '/pages/service/index' })
  },

  // ===== 费用明细弹窗 =====
  onShowDetail() {
    this.setData({ showDetailPopup: true })
  },

  onDetailPopupClose() {
    this.setData({ showDetailPopup: false })
  },
  onProductImageError(e) {
    const { id, url } = e.currentTarget.dataset
    this.setData({ products: this.data.products.map(p => String(p.id) === String(id) && p.imageUrl === url ? { ...p, imageUrl: '' } : p) })
  },
  onRetryProducts() {
    if (this.data.submitting) return
    return this._templateCheckout && !this._templateReady ? this.loadCheckoutTemplate() : this.loadItemsProducts()
  }
})
