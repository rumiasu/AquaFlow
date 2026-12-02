const { setFromOrder, getQuickOrder } = require('../../api/template')
const { createPayment } = require('../../api/order')
const { getOrderDetail } = require('../../api/order')
const { getProductDetail } = require('../../api/product')
const { stationStorage } = require('../../utils/storage')
const { getCustomerId, captureSession, isCurrentSession } = require('../../utils/token')
const { notifyPayResult } = require('../../utils/pay')
const { errorText, money, orderPayDisplay } = require('./visual')
const { itemUnit } = require('../../utils/order-item-view')

const appearance = require('../../utils/spring-appearance')

Page({
  onHide() { appearance.hide(this) },
  onShow() { appearance.show(this) },
  data: {
    orderId: '',
    stationId: null,
    isDefaultSet: false,
    hasTemplate: false,
    savingTemplate: false,
    paying: false,
    actionError: '',
    paymentStatus: null,
    orderAmount: 0,
    orderPaymentMethod: null,
    // 能否在线支付 / 按钮文案 / 付款说明：**一律用后端下发的**，绝不用 paymentStatus 自己判断。
    // 后端投影见 Orders.getCanRepay() + PaymentService.canSelfPay()：
    // 只有"当前渠道真的能付掉"才为 true（现金单永远 false；微信单取决于模拟渠道是否开启）。
    canRepay: false,
    repayLabel: '去支付',
    payHint: '',
    // ===== 结果区按**服务端事实**渲染（契约 A3）=====
    // loadState: 'loading' | 'ok' | 'failed' —— failed 时**不许**落到"下单成功 / 尽快配送"
    loadState: 'loading',
    loadErrorText: '',
    // 结果区的**每一句业务文案都来自后端**（Orders 派生字段）：
    //   statusText → 标题（本单现在处于哪一步：待配送 / 配送中 / 已送达 / 已完成 / 已取消）
    //   payHint    → 付款说明；payStateText → 支付状态
    // 前端**只做展示决策**（有没有文案、要不要提示色），不再把数字翻成中文。
    // 为什么拆成 heroTitle/heroDesc 而不复用一个字符串：wxml 要按"有没有"分别控制渲染。
    heroTitle: '',             // order.statusText
    heroDesc: '',              // order.payHint
    heroTone: 'warn',          // ok 已付，delivery 等待到门付款，warn 需核对
    statusText: '',
    payStateText: '',
    orderProducts: [],
    deliveryProgress: null,
    amountText: ''             // 预格式化金额，wxml 里不做算术
  },

  onLoad(options = {}) {
    this._directOrderId = options.id || null
    const orderId = options.id || wx.getStorageSync('lastOrderId') || ''
    const app = getApp()
    const stationId = options.stationId || stationStorage.getId() || app.globalData.tempStationId || null
    if (orderId && orderId !== 'mock') {
      this.setData({ orderId: parseInt(orderId) || orderId, stationId })
      wx.setStorageSync('lastOrderId', orderId)
      this.checkTemplateStatus(stationId)
      this.loadOrderStatus(orderId)
    } else {
      this.setData({ loadState: 'failed', loadErrorText: '未提供有效订单编号，请到「查看订单」核对本次下单结果。' })
    }
  },

  onUnload() { appearance.hide(this); this._destroyed = true; this._readSeq = (this._readSeq || 0) + 1 },

  /** 重试查一次（契约 A3：加载失败要有能做的下一步，而不是显示一个假成功） */
  onReload() {
    if (!this.data.orderId || this.data.loadState === 'loading') return
    this.setData({ loadState: 'loading' })
    return this.loadOrderStatus(this.data.orderId)
  },

  async loadOrderStatus(orderId) {
    if (this._destroyed) return
    const seq = this._readSeq = (this._readSeq || 0) + 1, session = captureSession()
    const current = () => !this._destroyed && seq === this._readSeq && isCurrentSession(session)
    this.setData({ loadState: 'loading', canRepay: false })
    try {
      const res = await getOrderDetail(orderId)
      if (!current()) return
      const order = res && res.data
      // 必须真的拿到订单才算"查到了"：原来 data 为空只 console.warn，
      // 页面继续渲染"我们会尽快为您配送"——而订单可能根本不存在（AGENTS §8.22 的同一类坑）。
      if (!order || !order.id || String(order.id) !== String(orderId)) {
        this.setData({
          loadState: 'failed',
          loadErrorText: '未查到本单信息，请到“我的订单”核对下单结果。'
        })
        return
      }
      this.applyOrderFacts(order)
      void this.loadProductPhotos(order, current)
    } catch (e) {
      if (!current()) return
      console.warn('loadOrderStatus error:', e)
      this.setData({
        loadState: 'failed',
        loadErrorText: errorText(e, '本单信息未能加载，请重试或到“我的订单”核对。')
      })
    } finally {
      if (!this._destroyed && seq === this._readSeq && !isCurrentSession(session)) {
        this.setData({ loadState: 'failed', canRepay: false, loadErrorText: '登录状态已变化，请到订单列表重新核对。' })
      }
    }
  },

  async loadProductPhotos(order, current) {
    const pending = this.data.orderProducts.filter(item => item.productId && !item.imageUrl)
    const ids = [...new Set(pending.map(item => item.productId))]
    const photos = new Map(await Promise.all(ids.map(async id => {
      try {
        const res = await getProductDetail(id, order.stationId || this.data.stationId)
        return [id, res && res.data]
      } catch (e) {
        return [id, null]
      }
    })))
    if (!current() || !ids.length) return
    this.setData({ orderProducts: this.data.orderProducts.map(item => {
      const product = photos.get(item.productId)
      if (!product || String(product.id) !== item.productId) return item
      if (item.spec && product.spec && item.spec !== product.spec) return item
      if (item.brand && product.brand && item.brand !== product.brand) return item
      return { ...item, imageUrl: product.imageUrl || '', unit: item.unit === '件' ? itemUnit(product) : item.unit }
    }) })
  },

  onProductPhotoError(event) {
    const { key, src } = event.currentTarget.dataset
    this.setData({ orderProducts: this.data.orderProducts.map(item =>
      item.key === key && item.imageUrl === src ? { ...item, imageUrl: '' } : item) })
  },

  /**
   * 把后端下发的订单事实渲染成结果页文案（契约 A3）。
   *
   * <p><b>[2026-09-26] 拆掉前端自建的 1/2/3 → 中文映射表。</b>原来这里用
   * `status===5→'订单已取消'` / `payStatus===3→'已退款'` / `payStatus===2→'下单成功'` ……
   * 在前端把数字翻成中文，而同页又渲染后端下发的 `statusText` —— 同一屏两套状态文案，
   * 后端改叫法前端不跟，客户就会看到互相矛盾的句子（AGENTS §6：前端禁止自带映射表）。</p>
   *
   * <p>现在只做两件事：<b>取</b>后端字段（statusText / payHint / payStateText）、
   * <b>决定</b>展示形态（标题用哪个字段、要不要换暖色、金额怎么排）。</p>
   *
   * <p>⚠️ 保留的硬护栏，一条都不许回退：① 文案为空时**标题留空**，绝不用"下单成功"
   * 之类的兜底去盖住一个没查到的事实（AGENTS §8.22 的同一类坑：`data` 为空只 warn、
   * 页面照旧渲染"尽快配送"）；② 已取消 / 已退款 / 支付已取消一律换暖色，不用绿勾暗示成功。</p>
   */
  applyOrderFacts(order) {
    const isTicket = order.ticketCashAmount != null || Number(order.paymentMethod) === 3
    const amount = isTicket ? order.ticketCashAmount : (order.totalAmount != null ? order.totalAmount : order.amount)

    const statusText = order.statusText || ''
    const { stateText: payStateText, payHint } = orderPayDisplay(order)
    const payState = order.payState || ''

    // 标题就是**后端给的状态文案**；没给就留空（wxml 不渲染标题），不自己编一句。
    const heroTitle = statusText
    // 付款说明：后端没给 payHint 时，退到后端给的支付状态文案（同样是后端字段）。
    const heroDesc = payHint || payStateText
    // 2026-11-18：已成立的货到付款单在等水，原来的警告图标容易让人以为要重新下单。
    const status = Number(order.status)
    const cashOnArrival = [1, 2].includes(status) && !!statusText && order.needCollect === true
      && ['PENDING', 'UNPAID'].includes(payState) && money(amount) !== '待核实' && Number(amount) > 0
    const heroTone = cashOnArrival ? 'delivery' : (payState === 'PAID' && [1, 2, 3, 4].includes(status) ? 'ok' : 'warn')
    const deliveryProgress = [1, 2, 3, 4].includes(status) && !['REFUNDED', 'CANCELLED'].includes(payState)
      ? Math.min(status, 3) : null
    const orderProducts = (Array.isArray(order.items) ? order.items : []).filter(Boolean).map((item, index) => ({
      key: item.id == null ? `row-${index}` : String(item.id),
      productId: item.productId == null ? '' : String(item.productId),
      name: item.productNameSnapshot || item.productName || item.waterTypeName,
      brand: item.brandSnapshot || '',
      spec: item.specSnapshot || item.productSpec || item.waterTypeSpec || '',
      quantity: item.quantity,
      unit: itemUnit(item),
      imageUrl: item.imageUrl || ''
    })).filter(item => item.name)

    this.setData({
      loadState: 'ok',
      stationId: order.stationId || this.data.stationId,
      deliveryDeadlineText: order.deliveryDeadlineText || '',
      paymentStatus: order.paymentStatus == null ? null : Number(order.paymentStatus),
      orderAmount: order.totalAmount != null ? order.totalAmount : order.amount,
      amountLabel: cashOnArrival ? '送到付' : (isTicket ? '其他费用合计' : '本单金额'),
      orderPaymentMethod: order.paymentMethod == null ? null : Number(order.paymentMethod),
      ticketFeePaymentMethod: order.ticketFeePaymentMethod,
      canRepay: order.canRepay === true,
      repayLabel: order.repayLabel || '去支付',
      payHint,
      statusText,
      payStateText,
      orderProducts,
      deliveryProgress,
      // 金额只做格式化，口径仍是后端总额（前端不参与任何金额计算）。
      amountText: money(amount) === '待核实' ? '金额待核实' : '¥' + money(amount),
      heroTitle,
      heroDesc,
      heroTone
    })
  },

  async checkTemplateStatus(stationId) {
    try {
      const res = await getQuickOrder(stationId)
      if (res.data && res.data.items && res.data.items.length > 0) {
        this.setData({ hasTemplate: true })
      }
    } catch (error) {
      // 无模板，显示保存入口
    }
  },

  async onSaveTemplate() {
    const { orderId, stationId } = this.data
    if (!orderId || this.data.loadState !== 'ok' || this.data.savingTemplate) return
    const session = captureSession()
    this.setData({ savingTemplate: true, actionError: '' })
    try {
      await setFromOrder(orderId, stationId)
      if (this._destroyed || !isCurrentSession(session)) return
      this.setData({ isDefaultSet: true })
      wx.showToast({ title: '已保存', icon: 'success' })
    } catch (error) {
      if (!this._destroyed && isCurrentSession(session)) this.setData({ actionError: errorText(error, '常用订单未能保存，请重试；订单本身不受影响。') })
    } finally {
      if (!this._destroyed) this.setData({ savingTemplate: false })
    }
  },

  async onPayNow() {
    const { orderId, orderAmount, orderPaymentMethod } = this.data
    if (!orderId || this.data.loadState !== 'ok' || this.data.paying) return
    const session = captureSession()
    this.setData({ paying: true, actionError: '' })
    try {
      const res = await createPayment({
        orderId,
        customerId: getCustomerId(),
        amount: orderAmount,
        paymentMethod: orderPaymentMethod || 1,
        ticketFeePaymentMethod: this.data.ticketFeePaymentMethod,
        waterAmount: 0,
        barrelDeposit: 0,
        extraDepositBuckets: 0,
        extraDepositAmount: 0,
        ticketProductId: null,
        ticketQty: null
      })
      // 按真实支付状态提示，不再无条件报"支付成功"
      if (this._destroyed || !isCurrentSession(session)) return
      if (!res || !res.data || res.data.status == null) throw new Error('支付结果尚未确认，请重新查询原订单')
      notifyPayResult(res.data)
      await this.loadOrderStatus(orderId)
    } catch (e) {
      if (!this._destroyed && isCurrentSession(session)) this.setData({ actionError: errorText(e, '支付结果尚未确认，请先重新查询原订单') })
    } finally {
      if (!this._destroyed) this.setData({ paying: false })
    }
  },

  onBackHome() {
    wx.switchTab({ url: '/pages/home/index' })
  },

  onViewCurrentOrder() {
    if (this.data.orderId) wx.navigateTo({ url: '/pages/order/detail?id=' + encodeURIComponent(this.data.orderId) })
    else this.onViewOrders()
  },

  onViewOrders() {
    wx.switchTab({ url: '/pages/order/list' })
  }
})
