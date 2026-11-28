const { showBusinessModal } = require('../../../utils/business-dialog')
const { getPendingPayments, confirmPayment } = require('../../../api/station-mgmt')
const historyCustomer = require('../../../utils/station-history-customer')
const { get } = require('../../../utils/request')
const navigation = require('../../../utils/navigation')
const { moneyText, amountCents } = require('../../../utils/collection-confirmation')

const associationId = value => {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) return null
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}
function ticketLineDisplay(item) {
  const rows = item.ticketGroupItems
  if (item.orderId || !Array.isArray(rows) || !rows.length) return {}
  let quantity = 0, amount = 0
  const seen = new Set(), lines = []
  for (const row of rows) {
    const id = row && associationId(row.productId), qty = row && associationId(row.quantity)
    const cents = row && amountCents(row.unitPrice), total = row && amountCents(row.amount)
    if (!id || seen.has(id) || !qty || !cents || total !== cents * qty) return { ticketLinesError: true }
    seen.add(id); quantity += qty; amount += total
    lines.push({ id, name: row.productName || ('商品 #' + id), qty, unit: moneyText(row.unitPrice), amount: moneyText(row.amount) })
  }
  if (quantity !== Number(item.ticketQty) || amount !== amountCents(item.amount)) return { ticketLinesError: true }
  return { ticketLines: lines }
}

// 支付方式/支付状态文案一律由后端下发（PaymentRecord.getMethodText / getStatusText，
// 真相源为 PayMethod.java / PaymentStatus.java）。前端不再自建 1/2/3 映射表。

const appearance = require('../../../utils/spring-appearance')

Page({
  ...historyCustomer.methods,
  data: {
    ...historyCustomer.data,
    list: [],
    view: 'pending', startDate: '', endDate: '', historyScope: '', historyPage: 1, historyHasMore: false,
    loading: false, paymentNavigationBusy: false,
    pendingHasMore: false, pendingLoadingMore: false, pendingMoreError: '',
    /**
     * [2026-09-27 走查 C05/U01 同族修] 加载失败的原因（空串 = 成功）。
     *
     * 原来失败只有一句 `wx.showToast`：toast 两三秒后消失，页面剩一句「暂无待确认收款」——
     * 与"本站真的没有待收款"一模一样（AGENTS §8.22 的老形状），而且这里**没有下拉刷新之外的重试路**。
     * 现在把失败原因常驻在页面上，并给一个「重新加载」。
     */
    loadError: ''
  },

  onLoad(options) {
    if (options && options.view === 'ticketHistory') this.setData({ view: 'ticketHistory' })
    const id = Number(options && options.customerId)
    if (Number.isSafeInteger(id) && id > 0) this.setData({ customerId: id, customerName: '客户 #' + id })
    this.syncNavigationTitle()
  },
  syncNavigationTitle() {
    if (typeof wx.setNavigationBarTitle === 'function') {
      wx.setNavigationBarTitle({ title: this.data.view === 'ticketHistory' ? '水票购买收款历史' : '待确认收款' })
    }
  },
  onSetView(e) {
    const view = e.currentTarget.dataset.key
    if (!['pending', 'ticketHistory'].includes(view) || view === this.data.view) return
    this.setData({ view, list: [], loadError: '' })
    this.syncNavigationTitle()
    return this.loadData()
  },
  // 缓存只属于当前登录对象、员工/站别、客户与视图；日期是该缓存的本地筛选。
  paymentQueryIdentity() {
    const app = getApp(), owner = app.globalData.userInfo || null
    const user = owner || {}
    return { app, generation: app._loginGeneration || 0, owner,
      key: JSON.stringify([!!app.globalData.isLogin, user.staffId, user.role, user.stationId, user.bindStatus,
        this.data.customerId || null, this.data.view]) }
  },
  paymentQueryMatches(query) {
    const current = this.paymentQueryIdentity()
    return !this._paymentsHidden && query && query.app === current.app && query.generation === current.generation
      && query.owner === current.owner && query.key === current.key
  },
  clearHistoryCache() {
    this._pendingCursor = null
    this._paymentListQuery = null
    this._paymentNavigationFlight = null
    this._historyRecords = []
    this._filteredHistory = []
    this._historyCacheQuery = null
    this._historyState = 'idle'
    this.setData({ list: [], historyScope: '', historyPage: 1, historyHasMore: false, paymentNavigationBusy: false,
      pendingHasMore: false, pendingLoadingMore: false, pendingMoreError: '' })
  },
  hasCurrentHistory() {
    if (this._historyState === 'ready' && this.paymentQueryMatches(this._historyCacheQuery)
        && this._historyCacheSeq === this._paymentsSeq) return true
    if (this._historyState === 'ready') {
      this.clearHistoryCache()
      this._historyLoadError = '查询条件已变化，请重新加载'
    }
    this.setData({ list: [], historyScope: '', historyPage: 1, historyHasMore: false,
      loadError: this._historyLoadError || this.data.loadError })
    return false
  },
  resetHistoryCustomerSearch() {
    this._historySearchSeq = (this._historySearchSeq || 0) + 1
    this.setData({ customerKeyword: '', customerResults: [], customerSearchDone: false,
      customerSearching: false, customerSearchError: '' })
  },
  onSelectHistoryCustomer(e) {
    const row = this.data.customerResults.find(x => String(x.id) === String(e.currentTarget.dataset.id))
    if (!row) return
    this.setData({ customerId: row.id, customerName: [row.name || '客户', row.phone || ''].filter(Boolean).join(' · ') })
    this.resetHistoryCustomerSearch()
    return this.loadData()
  },
  onClearHistoryCustomer() {
    this.setData({ customerId: null, customerName: '' })
    this.resetHistoryCustomerSearch()
    return this.loadData()
  },
  onPaymentHistoryDate(e) {
    const field = e.currentTarget.dataset.field
    if (!['startDate', 'endDate'].includes(field)) return
    this.setData({ [field]: e.detail.value })
    return this.applyHistoryFilters()
  },
  onClearPaymentDates() { this.setData({ startDate: '', endDate: '' }); this.applyHistoryFilters() },
  applyHistoryFilters() {
    if (this.data.view !== 'ticketHistory' || !this.hasCurrentHistory()) return
    if (this.data.startDate && this.data.endDate && this.data.startDate > this.data.endDate) {
      this._filteredHistory = []
      this.setData({ list: [], historyPage: 1, historyHasMore: false, loadError: '开始日期不能晚于结束日期' }); return
    }
    const rows = (this._historyRecords || []).filter(r => {
      if (r.orderId || !(Number(r.ticketQty) > 0)) return false
      const date = String(r.createTime || '').slice(0, 10)
      return (!this.data.startDate || date >= this.data.startDate) && (!this.data.endDate || date && date <= this.data.endDate)
    })
    this._filteredHistory = rows
    this.setData({ list: rows.slice(0, 50), historyPage: 1, historyHasMore: rows.length > 50, loadError: '' })
  },
  onHistoryMore() {
    if (this.data.view !== 'ticketHistory' || this.data.loading || !this.hasCurrentHistory()
        || this.data.loadError || !this.data.historyHasMore) return
    const page = this.data.historyPage + 1, rows = this._filteredHistory || []
    this.setData({ list: rows.slice(0, page * 50), historyPage: page, historyHasMore: rows.length > page * 50 })
  },

  onHide() {
    appearance.hide(this)
    navigation.hide(this)
    if (this._confirmFlight && this._confirmFlight.started) wx.hideLoading()
    this._paymentsHidden = true
    this._paymentsSeq = (this._paymentsSeq || 0) + 1
    this._historySearchSeq = (this._historySearchSeq || 0) + 1
    this.clearHistoryCache()
    this.setData({ loading: false })
  },
  onUnload() { appearance.hide(this); this.onHide(); navigation.dispose(this) },
  onShow() {
    appearance.show(this)
    this._paymentsHidden = false
    this.syncNavigationTitle()
    const app = getApp()
    if (!app.canAccessStationBusiness()) {
      this.onHide()
      app.routeByRole(true)
      return
    }
    navigation.show(this)
    return this.loadData()
  },

  onPullDownRefresh() {
    this.loadData().then(() => wx.stopPullDownRefresh())
  },

  async loadData() {
    if (this._paymentsHidden) return
    const seq = this._paymentsSeq = (this._paymentsSeq || 0) + 1
    const query = this.paymentQueryIdentity()
    const view = this.data.view, customerId = this.data.customerId
    const stationId = (query.owner || {}).stationId
    this.clearHistoryCache()
    this._historyState = 'loading'
    this._historyLoadError = ''
    this.setData({ loading: true, loadError: '' })
    try {
      const res = view === 'pending' ? await getPendingPayments({ pageSize: 50 })
        : customerId ? await get('/api/payments/customer/' + customerId, { stationId })
          : await get('/api/payments', { limit: 200 })
      if (seq !== this._paymentsSeq || !this.paymentQueryMatches(query)) return
      const rows = view === 'pending' ? this.pendingPage(res).items : res.data
      if (!Array.isArray(rows)) throw new Error('收款记录尚未核对')
      // wxml 里不能做函数调用与三元嵌套，所有展示字段在 JS 里预计算好。
      const list = this.decoratePayments(rows, view)
      this._paymentListQuery = query
      if (view === 'pending') {
        this._pendingCursor = res.data.nextCursor
        this.setData({ list, pendingHasMore: !!this._pendingCursor, loadError: '' })
      }
      else {
        this._historyRecords = list
        this._historyCacheQuery = query
        this._historyCacheSeq = seq
        this._historyState = 'ready'
        this.setData({ historyScope: customerId
          ? '在该客户本站全部支付记录中筛选线上购票；这里不是持券余额或补票记录。'
          : '在本站最近200笔支付记录中筛选线上购票，可能不含更早记录；按客户查询可查看该客户本站历史。' })
        this.applyHistoryFilters()
      }
    } catch (err) {
      // 失败必须常驻可见，不能显示成暂无记录。
      if (seq !== this._paymentsSeq || !this.paymentQueryMatches(query)) return
      this.clearHistoryCache()
      this._historyState = 'error'
      this._historyLoadError = (err && err.message) || '网络异常'
      this.setData({ loadError: this._historyLoadError })
      wx.showToast({ title: err.message || '加载失败', icon: 'none' })
    } finally {
      if (seq === this._paymentsSeq) {
        if (!this.paymentQueryMatches(query)) {
          this.clearHistoryCache()
          this._historyLoadError = '查询条件已变化，请重新加载'
          this.setData({ loadError: this._historyLoadError })
        }
        this.setData({ loading: false })
      }
    }
  },

  pendingPage(res) {
    const page = res && res.data
    if (!res || res.code !== 0 || !page || !Array.isArray(page.items)
        || !(page.nextCursor === null || typeof page.nextCursor === 'string' && page.nextCursor.length > 0)
        || (page.nextCursor && !page.items.length)) throw new Error('收款记录尚未核对，请重新加载')
    return page
  },

  async onPendingMore() {
    if (this.data.view !== 'pending' || this.data.loading || this.data.pendingLoadingMore
        || !this.data.pendingHasMore || this._confirmFlight || this._paymentNavigationFlight) return
    const seq = this._paymentsSeq, query = this._paymentListQuery, cursor = this._pendingCursor
    if (!this.paymentQueryMatches(query)) {
      this.clearHistoryCache()
      this.setData({ loadError: '登录或水站已变化，请重新加载收款清单' })
      return
    }
    this.setData({ pendingLoadingMore: true, pendingMoreError: '' })
    try {
      const res = await getPendingPayments({ pageSize: 50, cursor })
      if (seq !== this._paymentsSeq || !this.paymentQueryMatches(query)) return
      const page = this.pendingPage(res)
      if (page.nextCursor === cursor) throw new Error('读取位置未更新，请重新加载清单')
      const ids = new Set(this.data.list.map(row => String(row.id)))
      const added = this.decoratePayments(page.items, 'pending').filter(row => !ids.has(String(row.id)))
      this._pendingCursor = page.nextCursor
      this.setData({ list: this.data.list.concat(added), pendingHasMore: !!page.nextCursor })
    } catch (error) {
      if (seq === this._paymentsSeq && this.paymentQueryMatches(query)) {
        this.setData({ pendingMoreError: error.message || '更多记录加载失败，请重试' })
      }
    } finally {
      if (seq === this._paymentsSeq) {
        if (!this.paymentQueryMatches(query)) {
          this.clearHistoryCache()
          this.setData({ loadError: '登录或水站已变化，请重新加载收款清单' })
        }
        this.setData({ pendingLoadingMore: false })
      }
    }
  },

  decoratePayments(rows, view) {
    return rows.map(item => Object.assign({}, item, {
        ...ticketLineDisplay(item),
        // [2026-11-04] 支付所属站不等于订单履约站，也不授予客户画像权限；点击后由目标读取核实。
        canOpenOrder: this.canNavigatePaymentAssociations() && !!associationId(item.orderId),
        canOpenCustomer: this.canNavigatePaymentAssociations() && !!associationId(item.customerId),
        orderNavigationError: '', customerNavigationError: '',
        methodText: item.methodText || '—',
        // [2026-09-27 走查 M01 修] 兜底从 `'—'` 改成 `'待核实到账'`：
        // 本列表按 `status = 1`（待收款）过滤，缺文案时写"待核实到账"是**照实说**，
        // 与页面顶部说明、按钮（确认已到账）同口径；写 `'—'` 则等于把这一格的信息丢掉，
        // 而写"已收到"会与事实相反。⚠️ 这**不是**前端自带映射表 ——
        // 文案正本仍是后端 PaymentStatus.textOf（有值就用它），这里只是缺值时的兜底。
        statusText: item.statusText || (view === 'pending' ? '待核实到账' : '状态未核对'),
        amountText: view === 'pending'
          ? (moneyText(item.amount) || '金额待核实')
          : (item.amount !== null && item.amount !== undefined && Number.isFinite(Number(item.amount))
            ? '¥' + Number(item.amount).toFixed(2) : '金额待核实'),
        // 无订单收款还包括独立押金和上门收桶费，不能统一当成购票。
        isTicketPurchase: !item.orderId && item.ticketQty > 0,
        purposeText: item.purposeText || item.note || '请核实款项用途',
        // 备注后端带的是「线上购买水票」等中文，直接展示；为空时给个兜底
        noteText: item.note || item.purposeText || '独立款项待核实',
    }))
  },

  /** 失败提示条上的「重新加载」（wxml 绑定，不存在会导致点击静默无反应） */
  onRetryLoad() {
    return this.loadData()
  },

  canNavigatePaymentAssociations() {
    const app = getApp(), user = app.globalData.userInfo || {}
    return app.globalData.isLogin === true && app.canAccessStationBusiness() && ['STATION_MANAGER', 'manager'].includes(user.role)
      && !!associationId(user.stationId)
  },

  /** 历史分页和日期筛选复用同一批记录，保留已核实的拒绝提示，直到重新读取。 */
  setPaymentNavigationState(paymentId, patch) {
    const update = rows => rows.map(row => String(row.id) === String(paymentId) ? { ...row, ...patch } : row)
    this._historyRecords = update(this._historyRecords || [])
    this._filteredHistory = update(this._filteredHistory || [])
    this.setData({ list: update(this.data.list) })
  },

  onOpenPaymentOrder(e) { return this.openPaymentAssociation(e, 'order') },
  onOpenPaymentCustomer(e) { return this.openPaymentAssociation(e, 'customer') },

  /** 只在点开时读取目标：不逐行预取详情，不把收款记录上的 customerId 当成画像授权。 */
  async openPaymentAssociation(e, kind) {
    if (this._paymentNavigationFlight || this._confirmFlight || this.data.loading
        || !this.canNavigatePaymentAssociations()) return
    const query = this._paymentListQuery, seq = this._paymentsSeq
    const paymentId = e.currentTarget.dataset.id
    const item = this.data.list.find(row => String(row.id) === String(paymentId))
    const isOrder = kind === 'order', idField = isOrder ? 'orderId' : 'customerId'
    const allowedField = isOrder ? 'canOpenOrder' : 'canOpenCustomer'
    const errorField = isOrder ? 'orderNavigationError' : 'customerNavigationError'
    const targetId = item && associationId(item[idField])
    if (!item || !item[allowedField] || !targetId || !this.paymentQueryMatches(query)) return
    const current = () => seq === this._paymentsSeq && this.paymentQueryMatches(query)
      && this.canNavigatePaymentAssociations()
      && this.data.list.some(row => String(row.id) === String(paymentId) && associationId(row[idField]) === targetId)
    const flight = this._paymentNavigationFlight = {}
    this.setData({ paymentNavigationBusy: true })
    this.setPaymentNavigationState(paymentId, { [errorField]: '' })
    try {
      const result = await get(isOrder ? '/api/delivery/orders/' + targetId : '/api/customers/' + targetId)
      if (!current()) return
      if (!result || (result.code !== 0 && result.code !== 200)) {
        throw Object.assign(new Error(result && result.message || '关联信息暂未核对，请重试'),
          { businessRejected: !!result && result.code === 1, backendCode: result && result.code })
      }
      if (!result || !result.data || associationId(result.data.id) !== targetId) {
        throw new Error('关联信息未能核对，请重试')
      }
      // 成功响应只作为当前目标的授权证据；详情由落地页重新读取，不缓存或转传客户资料。
      const url = isOrder ? '/pages/order/detail?id=' + targetId : '/pages/station-mgmt/customers/detail/index?id=' + targetId
      if (!navigation.open(url, { owner: this })) throw new Error('页面暂未打开，请稍后重试')
    } catch (error) {
      if (!current()) return
      const message = error.message || '关联信息暂时无法读取，请重试'
      const denied = error.businessRejected || error.backendCode === 1
        || error.statusCode === 403 || error.backendCode === 403
      this.setPaymentNavigationState(paymentId, { [errorField]: message, ...(denied ? { [allowedField]: false } : {}) })
    } finally {
      if (this._paymentNavigationFlight === flight) {
        this._paymentNavigationFlight = null
        this.setData({ paymentNavigationBusy: false })
      }
    }
  },

  /**
   * 确认某笔收款已到账。
   * 后端按订单、购票、独立押金及收桶费来源分派实际入账，
   * 无订单款项不能提示“订单已付款”。
   * 因此重复点击是安全的，但仍要提示清楚"确认的是钱已到手"，避免误把未到账的钱点成已确认。
   */
  onConfirm(e) {
    // 2026-10-30: 连点曾排入多个确认框并重复发请求；一次确认从弹窗到回执只允许一个。
    if (this.data.view !== 'pending' || this._confirmFlight || this._paymentNavigationFlight || this.data.loading
        || !this.canNavigatePaymentAssociations()) return
    const seq = this._paymentsSeq
    const query = this._paymentListQuery
    if (!this.paymentQueryMatches(query)) return
    const id = e.currentTarget.dataset.id
    const item = this.data.list.find(x => String(x.id) === String(id))
    if (!item) return
    // 2026-11-10：同金额的订单要能在确认框里区分；金额缺失时不能登记到账。
    if (item.ticketLinesError) { wx.showToast({ title: '购票明细待核对，请刷新', icon: 'none' }); return }
    const amount = moneyText(item.amount)
    if (!amount) {
      wx.showToast({ title: '金额待核实，请重新加载', icon: 'none' })
      return
    }
    const orderId = associationId(item.orderId)
    const flight = this._confirmFlight = { started: false }
    const current = () => seq === this._paymentsSeq && this.paymentQueryMatches(query) && this.data.view === 'pending'
    const release = () => { if (this._confirmFlight === flight) this._confirmFlight = null }
    const what = item.isTicketPurchase
      ? `确认已收到购买 ${item.ticketQty || 0} 张水票的款项 ${amount}？确认后水票入账。` +
        (item.ticketLines && item.ticketLines.length ? '\n' + item.ticketLines.slice(0,2).map(r => r.name + ' ' + r.qty + ' 张').join('、') +
          (item.ticketLines.length > 2 ? '等 ' + item.ticketLines.length + ' 款' : '') : '')
      : orderId
        ? `确认已收到订单 #${orderId} 的 ${amount}？`
        : `确认已收到这笔款 ${amount}？\n用途：${item.purposeText}`

    showBusinessModal({ cancelColor: '#637083',
      title: '确认收款',
      content: item.latestPartialReport && orderId
        ? '师傅最近上报：' + item.latestPartialReport + '\n请核对实际到账。\n\n' + what : what,
      confirmText: '确认到账',
      confirmColor: '#1264D6',
      success: async (res) => {
        if (flight.started) return
        if (!res.confirm || !current()) { release(); return }
        flight.started = true
        wx.showLoading({ title: '确认中...' })
        try {
          await confirmPayment(item.id)
          if (!current()) { flight.stale = true; return }
          wx.hideLoading()
          wx.showToast({ title: '已确认到账', icon: 'success' })
          this.setData({ list: this.data.list.filter(row => String(row.id) !== String(item.id)) })
          if (!this.data.list.length) this.loadData()
        } catch (err) {
          if (!current()) { flight.stale = true; return }
          wx.hideLoading()
          wx.showToast({ title: err.requestMayHaveOccurred ? '结果待核实，请查看收款记录' : (err.message || '确认失败'), icon: 'none', duration: 3000 })
          // 失败后重新读取原列表，不将未知结果直接当作未到账。
          this.loadData()
        } finally {
          release()
          // 离页又返回时，返回时的读取可能早于写入结果；回执落定后再核实同一身份的列表。
          if (flight.stale && this.paymentQueryMatches(query)) this.loadData()
        }
      },
      fail: release,
      complete: () => { if (!flight.started) release() }
    })
  }
})
