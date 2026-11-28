const { getOrders, createPayment } = require('../../api/order')
const { getCustomerId, captureSession, isCurrentSession } = require('../../utils/token')
const { notifyPayResult } = require('../../utils/pay')
const { errorText, canReorder } = require('./visual')
const app = getApp()

const appearance = require('../../utils/spring-appearance')

Page({
  onHide() { this._listVisible = false; appearance.hide(this) },
  data: {
    emptyOrderImageFailed: false,
    currentTab: 0,
    tabs: [
      { name: '全部', status: 0 },
      { name: '待配送', status: 1 },
      { name: '配送中', status: 2 },
      { name: '已送达', status: 3 },
      { name: '已完成', status: 4 },
      // P6: 抢单池tab已冻结 — 客户选站后不再有"待认领"状态
      // { name: '待认领', status: 7 },
      { name: '已取消', status: 5 }
    ],
    orders: [],
    // ===== [2026-09-26] 「没有订单」与「没加载出来」必须不同（设计 29 §2）=====
    // 此前只有 wx.showToast：toast 一消失，屏幕上是空列表 + empty「暂无订单」，
    // 与"确实没有订单"完全无法区分（AGENTS §8.22 的同一类坑）。
    loading: true,        // 页面还没有数据时的加载态（首屏 / 上次失败后的重试）
    loadError: '',        // 非空 = 这次没取到，失败范围由 loadErrorMore 区分
    loadErrorMore: false,
    page: 0,
    pageSize: 20,
    hasMore: false,
    loadingMore: false,
    checkingReturn: false,
    actionsSuspended: false
  },

  onEmptyOrderImageError() { this.setData({ emptyOrderImageFailed: true }) },

  onLoad() {
    if (!app.globalData.isLogin) {
      // #41: tabBar页面用reLaunch而非redirectTo
      wx.reLaunch({ url: '/pages/login/index' })
      return
    }
  },
  // 2026-11-17: onLoad and onShow once both fetched page one during entry.
  onShow() {
    appearance.show(this)
    this._listVisible = true
    const origin = this._detailOrigin
    this._detailOrigin = null
    if (origin && origin.opened && this.matchesDetailOrigin(origin)) return this.refreshDetailReturn(origin)
    return this.loadOrders()
  },

  matchesDetailOrigin(origin) {
    return origin && this.data.page > 0 && origin.tab === this.data.currentTab
      && this._listSession === origin.session && isCurrentSession(origin.session)
  },

  onOpenUpcoming(e) {
    return this.onDetailOpen({ detail: { orderId: e.currentTarget.dataset.id } })
  },

  onDetailOpen(e) {
    const orderId = String(e.detail && e.detail.orderId)
    if (this._destroyed || !this._listVisible || this._detailOrigin || this.data.checkingReturn
      || !this.data.page || !this._listSession || !isCurrentSession(this._listSession)
      || !/^[1-9]\d*$/.test(orderId) || !this.data.orders.some(row => String(row.id) === orderId)) return
    const origin = this._detailOrigin = { orderId, session: this._listSession, tab: this.data.currentTab,
      ids: this.data.orders.map(row => String(row.id)), opened: false }
    wx.navigateTo({
      url: '/pages/order/detail?id=' + orderId,
      success: () => { if (this._detailOrigin === origin) origin.opened = true },
      fail: () => {
        if (this._detailOrigin !== origin || this._destroyed) return
        this._detailOrigin = null
        wx.showToast({ title: '订单详情未能打开，请重试', icon: 'none' })
      }
    })
  },

  async refreshDetailReturn(origin) {
    if (!this.matchesDetailOrigin(origin)) return this.loadOrders()
    const depth = this.data.page, pageSize = this.data.pageSize, status = this._listStatus
    const version = this._readVersion = (this._readVersion || 0) + 1
    const current = () => !this._destroyed && version === this._readVersion && this.matchesDetailOrigin(origin)
    this._returnRetry = null
    // Keep rendered rows in place, but do not let a cached payment/cancellation/repurchase run.
    this.setData({ checkingReturn: true, actionsSuspended: true, loadError: '', loadErrorMore: false, loading: false, loadingMore: false })
    try {
      let page = 0, hasMore = false
      const orders = [], ids = new Set()
      while (page < depth) {
        const request = { page: page + 1, pageSize, ...(status === undefined ? {} : { status }) }
        const res = await getOrders(request)
        if (!current()) return
        if (!res || (res.code != null && ![0, 200].includes(Number(res.code)))) {
          throw Object.assign(new Error('订单未能核对，请重试'), { code: res && res.code })
        }
        const rows = Array.isArray(res) ? res : res.data
        if (!Array.isArray(rows) || rows.some(row => !row || !/^[1-9]\d*$/.test(String(row.id)))) {
          throw new Error('收到的数据不完整，请重试')
        }
        for (const row of rows) {
          const id = String(row.id)
          if (ids.has(id) || (status !== undefined && Number(row.status) !== Number(status))) continue
          ids.add(id); orders.push(row)
        }
        page++
        hasMore = rows.length === pageSize
        if (!hasMore) break
      }
      const before = origin.ids.indexOf(origin.orderId)
      const after = orders.findIndex(row => String(row.id) === origin.orderId)
      const samePrefix = after >= 0 && after === before
        && orders.slice(0, after).every((row, i) => String(row.id) === origin.ids[i])
      const near = after < 0 && orders.length ? String(orders[Math.min(Math.max(before, 0), orders.length - 1)].id) : origin.orderId
      this.setData({ orders, page, hasMore, checkingReturn: false, actionsSuspended: false }, () => {
        // Same prefix: let the native page keep its exact scroll position. When rows
        // moved, restore the tapped card (or a nearby row if it left this filter).
        if (current() && this._listVisible && orders.length && !samePrefix && typeof wx.pageScrollTo === 'function') {
          wx.pageScrollTo({ selector: '#history-order-' + near, duration: 0 })
        }
      })
    } catch (error) {
      if (!current()) return
      if (['401', '403'].includes(String(error && (error.code || error.statusCode)))) {
        this.setData({ orders: [], page: 0, hasMore: false, checkingReturn: false, actionsSuspended: true, loadError: '当前账号无法查看这些订单，请重新登录后查询。' })
        return
      }
      this._returnRetry = origin
      this.setData({ checkingReturn: false, actionsSuspended: true, loadError: '订单未能核对。可查看上次记录，重新查询后再操作。' })
    } finally {
      if (!this._destroyed && version === this._readVersion && !isCurrentSession(origin.session)) {
        this._returnRetry = null
        this.setData({ orders: [], page: 0, hasMore: false, checkingReturn: false, actionsSuspended: true, loadError: '' })
      }
    }
  },

  async onPullDownRefresh() {
    try {
      await this.loadOrders()
    } finally {
      wx.stopPullDownRefresh()
    }
  },

  onReachBottom() { return this.loadOrders(true) },

  onUnload() {
    appearance.hide(this)
    this._destroyed = true
    this._detailOrigin = this._returnRetry = null
    this._readVersion = (this._readVersion || 0) + 1
  },

  loadOrders(append = false) {
    if (this._destroyed) return Promise.resolve()
    const { currentTab, tabs } = this.data
    const status = currentTab > 0 && tabs[currentTab] ? tabs[currentTab].status : undefined
    const session = captureSession()
    const sameQuery = this._listSession && isCurrentSession(this._listSession) && this._listStatus === status
    if (!session.loggedIn || !session.customerId) {
      this._readVersion = (this._readVersion || 0) + 1
      this.setData({ orders: [], page: 0, hasMore: false, loading: false, loadingMore: false, checkingReturn: false, actionsSuspended: true, loadError: '' })
      return Promise.resolve()
    }
    if (append && (!sameQuery || !this.data.hasMore || !this.data.page || this.data.loading || this.data.loadingMore
      || this.data.checkingReturn || this.data.actionsSuspended)) return Promise.resolve()
    if (!append) this._detailOrigin = this._returnRetry = null
    const page = append ? this.data.page + 1 : 1
    const previous = sameQuery ? { orders: this.data.orders, page: this.data.page, hasMore: this.data.hasMore } : null
    const params = { page, pageSize: this.data.pageSize }
    if (status !== undefined) params.status = status
    const version = this._readVersion = (this._readVersion || 0) + 1
    this.setData({ loadErrorMore: false })
    this._listSession = session
    this._listStatus = status
    if (append) {
      this.setData({ loadingMore: true, loadError: '' })
    } else {
      // 跨筛选/登录不能把上一份列表留在新查询下；同查询刷新可保留已读内容。
      const orders = sameQuery ? this.data.orders : []
      this.setData({ orders, page: 0, hasMore: false, loading: orders.length === 0, loadingMore: false,
        checkingReturn: false, actionsSuspended: true, loadError: '' })
    }
    const current = () => !this._destroyed && version === this._readVersion && isCurrentSession(session)
      && this.data.currentTab === currentTab
    return getOrders(params).then(res => {
      if (!current()) return
      const rows = Array.isArray(res) ? res : res && res.data
      if (!Array.isArray(rows)) throw new Error('收到的数据不完整，请重试')
      const orders = append ? this.data.orders.slice() : []
      const ids = new Set(orders.map(order => order.id))
      rows.forEach(order => {
        if (!ids.has(order.id)) { orders.push(order); ids.add(order.id) }
      })
      this.setData({ orders, page, hasMore: rows.length === params.pageSize, loading: false, loadingMore: false, actionsSuspended: false })
    }).catch(err => {
      if (!current()) return
      const msg = errorText(err, '网络暂时不可用')
      if (append) {
        // 下一页失败保留已经读到的页码；重试仍请求同一页。
        this.setData({ loadingMore: false, loadErrorMore: true, loadError: '更多订单未能加载（' + msg + '），请重试' })
      } else {
        this.setData({ orders: previous ? previous.orders.map(order => ({ ...order, canRepay: false, canCancel: false })) : [], page: previous ? previous.page : 0,
          hasMore: previous ? previous.hasMore : false, loading: false, loadingMore: false,
          loadError: (previous && previous.orders.length ? '刷新失败，以下为上次读取的订单。' : '订单暂未加载。') + msg })
      }
    }).finally(() => {
      // 身份/筛选直接改变而未开始下一次查询时，也要收尾旧加载态并清除旧资料。
      if (!this._destroyed && version === this._readVersion && !current()) {
        this.setData({ orders: [], page: 0, hasMore: false, loading: false, loadingMore: false, actionsSuspended: true, loadError: '' })
      }
    })
  },

  onTabChange(e) {
    const idx = Number(e.currentTarget.dataset.index)
    if (!Number.isInteger(idx) || !this.data.tabs[idx] || idx === this.data.currentTab) return
    this.setData({ currentTab: idx })
    return this.loadOrders()
  },

  onRetry() { return this._returnRetry ? this.refreshDetailReturn(this._returnRetry) : this.loadOrders() },

  // 2026-10-24：真实空列表给出订水入口，沿用首页选站流程，不在历史页改变下单水站。
  onGoOrderHome() {
    if (this._destroyed || this.data.loading || this.data.loadError || !this.data.page || this.data.orders.length) return
    const session = captureSession()
    if (!session.loggedIn || !session.customerId) return wx.navigateTo({ url: '/pages/login/index' })
    wx.switchTab({ url: '/pages/home/index' })
  },

  onReorder(e) {
    const { order: tapped } = e.detail
    const order = this.currentActionRow(tapped)
    if (!canReorder(order) || !canReorder(tapped)) return
    wx.navigateTo({ url: `/pages/order/create?reorderId=${order.id}` })
  },

  currentActionRow(order) {
    if (!order || this._destroyed || !this._listVisible || this.data.actionsSuspended
      || !this._listSession || !isCurrentSession(this._listSession)) return null
    return this.data.orders.find(row => String(row.id) === String(order.id))
  },

  onCancel(e) {
    // OrderCard 已处理取消逻辑，这里刷新列表
    this.loadOrders()
  },

  // 订单列表中的"去支付/重新支付"入口
  async onPay(e) {
    const { order: tapped } = e.detail
    const order = this.currentActionRow(tapped)
    if (!order || this._payFlight || order.canRepay !== true || tapped.canRepay !== true || tapped.paymentMethod !== order.paymentMethod
      || tapped.ticketFeePaymentMethod !== order.ticketFeePaymentMethod
      || tapped.totalAmount !== order.totalAmount || tapped.amount !== order.amount || tapped.status !== order.status) return
    const session = captureSession()
    const flight = this._payFlight = {}
    try {
      const res = await createPayment({
        orderId: order.id,
        customerId: getCustomerId(),
        amount: order.totalAmount || order.amount,
        paymentMethod: order.paymentMethod || 1,
      ticketFeePaymentMethod: order.ticketFeePaymentMethod,
        waterAmount: 0,
        barrelDeposit: 0,
        extraDepositBuckets: 0,
        extraDepositAmount: 0,
        ticketProductId: null,
        ticketQty: null
      })
      // 按真实支付状态提示，不再无条件报"支付成功"
      if (!isCurrentSession(session) || this._destroyed) return
      if (!res || !res.data || res.data.status == null) throw new Error('支付结果尚未确认，请重新查询原订单')
      notifyPayResult(res.data)
      await this.loadOrders()
    } catch (err) {
      if (isCurrentSession(session) && !this._destroyed) this.setData({ loadErrorMore: false, loadError: errorText(err, '支付结果尚未确认，请先重新查询原订单') })
    } finally {
      if (this._payFlight === flight) this._payFlight = null
    }
  }
})
