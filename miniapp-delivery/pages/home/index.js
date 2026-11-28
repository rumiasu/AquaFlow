const { colleaguePicker, colleagueLabels } = require('../../utils/colleague-picker')
const { showBusinessModal } = require('../../utils/business-dialog')
const { employeeCustomerNotePreview } = require('../../utils/customer-note')
const { getPendingOrders, getDeliveringOrders, getCompletedToday, acceptOrder, getDeliveredUnpaid, confirmCollection, transferOrder, returnToStation, getTransferCandidates, respondTransfer, getTransferList, getAssignedToMe, getOrderDetail } = require('../../api/delivery')
const { moneyText, collectionPrompt, canConfirmCash } = require('../../utils/collection-confirmation')
const writeRecovery = require('../../utils/order-write-recovery')
// 楼层/电梯文案与订单详情页共用同一份实现（口径只有一处）
const { buildFloorText } = require('../../utils/address')
const { orderSummary } = require('../../utils/order-item-view')
const { tripLoad } = require('../../utils/trip-load')
const { openDeliveryLocation, orderContactName } = require('../../utils/delivery-navigation')
// 自绘导航栏 + 水站营业状态胶囊（本页 navigationStyle=custom）：与「首页」共用一份实现
// —— 结构与样式见 templates/station-navbar.wxml、styles/station-navbar.wxss
const stationNavbar = require('../../behaviors/stationNavbar')
const appearance = require('../../utils/spring-appearance')
// 自绘底栏（tabBar.custom=true）：本页是 tab 页，onShow 必须同步一次（见 utils/tabbar.js）
const { syncTabBar } = require('../../utils/tabbar')
// 配送异常上报（原因文案与上报实现与订单详情页共用一份）
const { reportDeliveryProblem } = require('../../utils/delivery-problem')

function metricInteger(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  if (typeof value === 'string' && !/^\d+$/.test(value)) return null
  const number = Number(value)
  return Number.isSafeInteger(number) && number >= 0 ? number : null
}

function deliveryTaskMetric(orders) {
  const list = Array.isArray(orders) ? orders : []
  let buckets = 0
  for (const order of list) {
    const raw = order && order.deliveryBucketQty
    if (raw !== null && raw !== undefined && raw !== '') {
      const qty = metricInteger(raw)
      if (qty === null) return `桶数待核实 · ${list.length} 单`
      buckets += qty
      if (!Number.isSafeInteger(buckets)) return `桶数待核实 · ${list.length} 单`
      continue
    }
    // 2026-11-10: 商品品类和摘要单位来自当前商品表，不是历史快照；缺快照不得推断零桶。
    return `桶数待核实 · ${list.length} 单`
  }
  return `${buckets} 桶 · ${list.length} 单`
}

function homeStationSession() {
  const app = getApp(), g = app.globalData || {}, u = g.userInfo || {}
  return { app, generation: app._loginGeneration || 0,
    identity: JSON.stringify([!!g.isLogin, u.staffId, u.role, u.stationId, u.bindStatus]) }
}

async function readTaskRows(request) {
  try {
    const res = await request()
    if (!res || ![0, 200].includes(res.code) || !Array.isArray(res.data)
        || res.data.some(order => !order || order.id == null)) return null
    return res.data
  } catch (_) { return null }
}
function enrichOrder(o) {
  const summary = orderSummary(o)
  return {
    ...o,
    contactName: orderContactName(o),
    // 目的地只认下单快照；缺失时提示核实，不借用可能已修改的地址。
    addressText: o.addressSnapshot || '本单地址未提供，请核实',
    customerNotePreview: employeeCustomerNotePreview(o),
    amountText: moneyText(o.needCollect && o.paymentMethod === 3 ? o.collectAmount : o.totalAmount) || '金额待核实',
    // 「已付 / 需收 ¥X」：判据只用后端投影 —— needCollect（现金且还没收到钱）
    // 与 payState（钱到底到没到账），**不按 payment_status 的 1/2/3 自己写映射表**（AGENTS §6）。
    payLabel: o.needCollect ? '需收' : (o.payState === 'PAID' ? '已付' : '未收'),
    itemSummaryText: summary.text,
    itemMetaText: summary.meta,
    // 是否需现场收款、是否已收款：均由后端按 payment_status / payment_method 判定，
    // 前端不再各写一套（此前三处 isOffline 口径互不一致）。
    isOffline: !!o.needCollect,
    isUnpaid: o.payState !== 'PAID',
    // 楼层/电梯：配送员出车前要知道这一单要不要上楼。
    // 文案口径与订单详情页共用 utils/address.buildFloorText（只有一处实现，三态由它处理）；
    // 后端下发了这两个字段的有：派给我的 / 全站未分配 / 配送中 / 今日完成 ——
    // 「待收款」那条（listByStationIdAndStatus）**没有**，于是它是空串、整行不显示，
    // 这里不替它硬凑（卡 §1.2）。
    // 楼层/电梯来自当前地址，不是下单快照，且只在地址文本一致时显示。
    floorText: o.addressSnapshot && o.addressDetail === o.addressSnapshot ? buildFloorText(o) : ''
  }
}

Page({
  ...colleaguePicker,
  behaviors: [stationNavbar],

  data: {
    appearance: 'light', appearancePreference: 'system',
    activeTab: 'assigned',
    focusedTaskId: null,
    tripOpen: false, tripExpandedKey: '', tripChoices: [], tripSelectedIds: [], tripProducts: [], tripMissing: [],
    lastAcceptedId: null,
    waitingReadFailed: false,
    isManager: false,
    assignedOrders: [],
    deliveringOrders: [],
    completedOrders: [],
    assignedMetricText: '0 桶 · 0 单',
    deliveringMetricText: '0 桶 · 0 单',
    completedMetricText: '0 桶 · 0 单',
    deliveredUnpaidOrders: [],
    incomingTransfers: [],
    staffList: [],
    loading: false,
    // true = 配送员视角（只看派给自己的单）：空态文案据此说"等站长派单"，而不是"今天没单"
    onlyAssigned: false,
    // 部分列表接口失败时的提示文案（空串 = 全部正常）。见 loadData 里的说明。
    loadError: '', readReady: {},
    collectionRecoveryItems: [],
    collectionVerifiedText: '',
    showMediateModal: false,
    currentOrderId: null,
    // [2026-10-06] 待收款区折叠状态：默认收起，点击展开
    unpaidExpanded: false
  },

  onLoad() {
    // 自绘导航栏尺寸先算好再渲染，避免状态胶囊闪一下（实现来自 behaviors/stationNavbar.js）
    this.initNavMetrics()
  },

  onShow() {
    this._homeIdentityHidden = false
    const session = homeStationSession()
    if (!this._taskOwner || this._taskOwner.generation !== session.generation || this._taskOwner.identity !== session.identity) {
      this.setData({ focusedTaskId: null, tripOpen: false, tripExpandedKey: '', ...tripLoad([], []),
        activeTab: 'assigned', assignedOrders: [], deliveringOrders: [], completedOrders: [], deliveredUnpaidOrders: [], incomingTransfers: [] })
    }
    this._taskOwner = session
    this.setData({ collectionVerifiedText: '', lastAcceptedId: null, waitingReadFailed: false })
    this._syncCollectionRecovery()
    const app = getApp()
    const intent = app.globalData.mineDeliveryTabIntent
    delete app.globalData.mineDeliveryTabIntent
    if (intent && intent.generation === session.generation && intent.identity === session.identity
      && app.canAccessStationBusiness() && ['assigned', 'delivering', 'completed'].includes(intent.tab)) this.setData({ activeTab: intent.tab })
    // 自绘底栏：配送员只有 配送/我的 两项（本页是配送员的主页）
    syncTabBar(this, '/pages/home/index')
    appearance.show(this, { darkNavColor: '#17202e', tab(theme) {
      const tab = this.getTabBar && this.getTabBar()
      if (tab && tab.setAppearance) tab.setAppearance(theme)
    } })
    if (!app.canAccessStationBusiness()) {
      app.routeByRole(true)
      return
    }
    const userInfo = app.globalData.userInfo || {}
    const role = userInfo.role || ''
    // #46: 匹配normalized后的角色值
    const isManager = role === 'STATION_MANAGER' || role === 'manager' || role === 'MANAGER'
    this.setData({ isManager })
    // 营业状态跟着首页刷新：站长刚改成"休息中"，配送员回到这页就该看到
    // （软状态 v32：只提示不阻断；实现与「首页」共用，见 behaviors/stationNavbar.js）
    this.refreshHomeStationStatus()
    // 待填项徽标 + 「条件项刚成立」提醒（见 behaviors/stationNavbar.js；
    // 非站长会直接 return，不发请求 —— setup-guide 是站长专属接口）
    this.loadStationPending()
    this.loadData(isManager)
    clearInterval(this._waitingTimer)
    if (String(role).toUpperCase() === 'DELIVERY') {
      this._waitingTimer = setInterval(() => this.refreshWaitingOrders(), 20000)
      if (this._waitingTimer && this._waitingTimer.unref) this._waitingTimer.unref()
    }
  },

  async refreshWaitingOrders() {
    const context = this._taskDataContext
    const seq = this._taskReadSeq
    const idle = () => context && this._collectionCurrent(context) && seq === this._taskReadSeq
      && getApp().canAccessStationBusiness() && this.data.onlyAssigned && this.data.activeTab === 'assigned'
      && !this.data.loading && !this.data.assignedOrders.length && !this.data.incomingTransfers.length
      && !this.data.showMediateModal && !this.data.stationPanelShow && !this._accepting && !this._transferBusy
      && !this._collectionLoading && !(this._collectionDialogs && this._collectionDialogs.size)
      && !(this._reportDialogs && this._reportDialogs.size)
    if (this._waitingRead || !idle()) return
    const flight = this._waitingRead = { context }
    try {
      // 空页只查站长派给我的单和同事转来的单，不打断别的列表、填写内容或确认框。
      const [assigned, transfers] = await Promise.all([readTaskRows(getAssignedToMe), readTaskRows(getTransferList)])
      if (!idle() || this._waitingRead !== flight) return
      const patch = { waitingReadFailed: assigned === null || transfers === null }
      if (assigned) {
        const rows = assigned.map(row => enrichOrder({ ...row, assignmentLabel: '派给我' }))
        patch.assignedOrders = rows
        patch.assignedMetricText = deliveryTaskMetric(rows)
      }
      if (transfers) patch.incomingTransfers = transfers.map(enrichOrder)
      patch.readReady = { ...this.data.readReady, assigned: assigned !== null, assignedActions: assigned !== null, transfers: transfers !== null }
      this.setData(patch)
    } finally {
      if (this._waitingRead === flight) this._waitingRead = null
    }
  },

  refreshHomeStationStatus() {
    const app = getApp()
    if (this._homeIdentityHidden || !app.canAccessStationBusiness()) return
    const id = Number((app.globalData.userInfo || {}).stationId)
    if (Number.isSafeInteger(id) && id > 0) return this.loadStationStatus(id)
  },

  onHide() {
    this.closeColleaguePicker()
    clearInterval(this._waitingTimer)
    this._waitingRead = null
    appearance.hide(this)
    this.stopStationStatusRefresh()
    this._homeIdentityHidden = true
    this._taskDataContext = null
    if (this._accepting && !this._accepting.submitted) this._accepting = null
    if (this._transferBusy && !this._transferBusy.submitted) this._transferBusy = null
    if (this._taskLoading) { wx.hideLoading(); this._taskLoading = null }
    this._collectionLife = (this._collectionLife || 0) + 1
    ;(this._collectionDialogs || new Map()).forEach(item => { if (item.cancel) item.cancel() })
    this._collectionDialogs = new Map()
    ;(this._reportDialogs || new Set()).forEach(cancel => cancel())
    this._reportDialogs = new Set()
    if (this._collectionLoading) { wx.hideLoading(); this._collectionLoading = null }
    this._taskReadSeq = (this._taskReadSeq || 0) + 1
  },
  onToggleRecovery() { this.setData({ recoveryExpanded: !this.data.recoveryExpanded }) },
  onUnload() { this.onHide() },

  onPullDownRefresh() {
    Promise.all([this.loadData(this.data.isManager), this.refreshHomeStationStatus()])
      .finally(() => wx.stopPullDownRefresh())
  },

  onShowUnpaidRecords() { wx.pageScrollTo({ selector: '#home-unpaid-records', duration: 180 }) },
  onBackToTaskFilters() { wx.pageScrollTo({ selector: '#home-task-filters', duration: 180 }) },
  onGoHandover() {
    if (String((getApp().globalData.userInfo || {}).role).toUpperCase() === 'DELIVERY') {
      wx.navigateTo({ url: '/pages/my-problem-receipts/index?view=handover' })
    }
  },

  /**
   * @param {boolean} isManager **必须显式传入**，不要在函数里回头读 `this.data.isManager`：
   *   依赖"setData 已同步写回 data"这种时序，一旦不成立就会走错分支 —— 配送员去请求
   *   站长专属的"未分配列表"拿到权限错误，或者站长少看一屏还没派出去的单。
   */
  async loadData(isManager) {
    if (this._homeIdentityHidden) return
    const context = this._collectionContext()
    const manager = isManager === true
    const accepted = this.data.lastAcceptedId
    const seq = this._taskReadSeq = (this._taskReadSeq || 0) + 1
    this._taskDataContext = null
    this.setData({ loading: true, loadError: '', waitingReadFailed: false, readReady: {}, onlyAssigned: !manager })
    try {
      const current = () => seq === this._taskReadSeq && this._collectionCurrent(context)
      const failures = []
      const publish = (patch, ready, failed = []) => {
        if (!current()) return
        failures.push(...failed)
        this._taskDataContext = context
        this.setData({ ...patch, readReady: { ...this.data.readReady, ...ready },
          loadError: failures.length ? failures.length + '项信息暂未加载' : '' })
      }
      // 相关数据按办理入口发布，历史、收款和转单各自完成，不阻塞已经核实的订单。
      const assigned = async () => {
        const [mine, pending] = await Promise.all([readTaskRows(getAssignedToMe), manager ? readTaskRows(getPendingOrders) : []])
        const ready = { assigned: mine !== null && pending !== null,
          assignedActions: mine !== null || (manager && pending !== null) }
        const failed = [mine, pending].filter(rows => rows === null)
        if (!ready.assignedActions) { publish({}, ready, failed); return }
        const seen = new Set()
        const rows = [
          ...(mine || []).map(row => ({ ...row, assignmentLabel: '派给我' })),
          ...(pending || []).map(row => ({ ...row,
            assignmentLabel: row.deliveryStaffId == null && row.transferPendingKind !== 'DIRECTED' ? '未分配' : '待处理' }))
        ].filter(row => {
          if (seen.has(row.id)) return false
          seen.add(row.id)
          return true
        }).map(enrichOrder)
        publish({ assignedOrders: rows, assignedMetricText: deliveryTaskMetric(rows) }, ready, failed)
      }
      const section = async (request, key, field, metric) => {
        const orders = await readTaskRows(request)
        if (orders === null) { publish({}, { [key]: false }, [key]); return }
        const rows = orders.map(enrichOrder)
        const patch = { [field]: rows, ...(metric ? { [metric]: deliveryTaskMetric(rows) } : {}) }
        if (key === 'delivering') {
          Object.assign(patch, tripLoad(rows, this.data.tripSelectedIds || []))
          const focused = rows.find(row => String(row.id) === String(this.data.focusedTaskId))
          patch.focusedTaskId = focused ? focused.id : null
        }
        publish(patch, { [key]: true })
        if (key === 'unpaid' && current()) this._syncCollectionRecovery()
      }
      const assignedRead = assigned()
      const deliveringRead = section(getDeliveringOrders, 'delivering', 'deliveringOrders', 'deliveringMetricText')
      const completedRead = section(getCompletedToday, 'completed', 'completedOrders', 'completedMetricText')
      const unpaidRead = section(getDeliveredUnpaid, 'unpaid', 'deliveredUnpaidOrders')
      const transferRead = section(getTransferList, 'transfers', 'incomingTransfers')
      const routeReady = Promise.all([assignedRead, deliveringRead, transferRead])
        .then(() => {
          if (current() && accepted && accepted === this.data.lastAcceptedId && this.data.activeTab === 'assigned'
              && this.data.readReady.assigned && !this.data.assignedOrders.length && this.data.readReady.transfers && !this.data.incomingTransfers.length
              && this.data.readReady.delivering && this.data.deliveringOrders.some(row => String(row.id) === String(accepted))) this.onGoAcceptedTask()
        })
      await Promise.all([routeReady, completedRead, unpaidRead])
      if (current()) this.setData({ loading: false })
    } catch (err) {
      if (seq !== this._taskReadSeq || !this._collectionCurrent(context)) return
      console.error('加载数据失败:', err)
      this.setData({ loading: false, loadError: '配送任务暂未读取，请重新加载后核对' })
      wx.showToast({ title: err.message || '加载失败', icon: 'none' })
    } finally {
      // 2026-11-05：最新读取因换号/换站失效时也要结束等待；旧请求或已离页请求不能收尾新页面。
      if (seq === this._taskReadSeq && !this._homeIdentityHidden && !this._collectionCurrent(context)) {
        this._taskDataContext = null
        this.setData({ loading: false, readReady: {}, assignedOrders: [], deliveringOrders: [],
          completedOrders: [], assignedMetricText: '', deliveringMetricText: '', completedMetricText: '',
          deliveredUnpaidOrders: [], incomingTransfers: [],
          loadError: '身份或水站已变化，请重新加载后核对' })
      }
    }
  },

  onRetryVisibleData() { return this.loadData(this.data.isManager) },

  onToggleTrip() {
    if (!this.data.readReady.delivering) return
    this.setData({ tripOpen: !this.data.tripOpen })
  },
  onSelectTrip(e) {
    if (!this.data.readReady.delivering || !this._taskDataContext || !this._collectionCurrent(this._taskDataContext)) return
    this.setData(tripLoad(this.data.deliveringOrders, e.detail.value))
  },
  onExpandTripProduct(e) {
    const key = e.currentTarget.dataset.key
    this.setData({ tripExpandedKey: this.data.tripExpandedKey === key ? '' : key })
  },

  /** 2026-11-05：刷新保留的旧卡曾仍可提交；只允许本次成功读取的对应任务操作。 */
  _taskActionContext(field, id) {
    const readyKey = { assignedOrders: 'assignedActions', incomingTransfers: 'transfers', deliveringOrders: 'delivering' }[field]
    const context = this._taskDataContext
    if (!readyKey || !this.data.readReady[readyKey] || !getApp().globalData.isLogin ||
        !context || !this._collectionCurrent(context) ||
        !(this.data[field] || []).some(order => String(order.id) === String(id))) return null
    return { ...context, field, id, readSeq: this._taskReadSeq }
  },

  _taskActionCurrent(context) {
    return !!context && context.readSeq === this._taskReadSeq && this._collectionCurrent(context) &&
      !!this._taskActionContext(context.field, context.id)
  },

  _finishTaskAction(context, lock, refresh) {
    if (this._taskLoading === context) { wx.hideLoading(); this._taskLoading = null }
    if (this[lock] === context) this[lock] = null
    // 已发送操作可以在返回前台后结束；此处只重新读取同一会话，不恢复旧弹窗或重发操作。
    if (refresh && this._collectionCurrent({ ...context, life: this._collectionLife || 0 })) this.loadData(this.data.isManager)
  },

  switchTab(e) {
    this.setData({ activeTab: e.currentTarget.dataset.tab, focusedTaskId: null, lastAcceptedId: null })
  },

  onGoAcceptedTask() {
    const id = this.data.lastAcceptedId
    if (!id || !this._taskDataContext || !this._collectionCurrent(this._taskDataContext)) return
    const row = this.data.deliveringOrders.find(item => String(item.id) === String(id))
    if (!this.data.readReady.delivering || !row) {
      wx.navigateTo({ url: '/pages/order/detail?id=' + encodeURIComponent(id) })
      return
    }
    this.setData({ activeTab: 'delivering', focusedTaskId: row.id, lastAcceptedId: null }, () => {
      if (typeof wx.pageScrollTo === 'function') wx.pageScrollTo({ selector: '#delivery-task-' + row.id,
        offsetTop: -(Number(this.data.statusBarHeight || 0) + Number(this.data.navBarHeight || 0)), duration: 0 })
    })
  },

  onFocusTask(e) {
    this.setData({ focusedTaskId: e.currentTarget.dataset.id })
  },

  onOrderTap(e) {
    const id = e.currentTarget.dataset.id
    if (this.data.activeTab === 'delivering') this.setData({ focusedTaskId: id })
    wx.navigateTo({ url: `/pages/order/detail?id=${id}` })
  },

  // 导航只使用订单快照坐标。无坐标时让员工按快照地址手动确认选点。
  onNavigateOrder(e) {
    const { id, field } = e.currentTarget.dataset
    if (!['assignedOrders', 'deliveringOrders'].includes(field)) return
    const context = this._taskActionContext(field, id)
    if (!context) return
    const order = (this.data[field] || []).find(row => String(row.id) === String(id))
    openDeliveryLocation(order, () => this._taskActionCurrent(context))
  },

  /**
   * 卡上的「联系」动作（§4 的字段顺序里排在主动作之前）：号码取订单快照。
   * 与订单详情页 / 完成页同一口径 —— `receiverPhone` 优先，因为跨站履约单的 `customerPhone`
   * 是**刻意置空**的（画像归归属站，见 util/CustomerProfileMask），快照里的收件人电话照常可用。
   * ⚠️ wxml 上这行本来就有值才渲染；真拿到空值也要出声（点了没反应比没有这个按钮更糟）。
   */
  onCallCustomer(e) {
    const phone = e.currentTarget.dataset.phone
    if (!phone) {
      wx.showToast({ title: '这单没有可拨的电话', icon: 'none' })
      return
    }
    wx.makePhoneCall({ phoneNumber: phone, fail: () => {} })
  },

  async onAcceptOrder(e) {
    const id = e.currentTarget.dataset.id
    const context = this._taskActionContext('assignedOrders', id)
    if (!context) return
    const order = (this.data.assignedOrders || []).find(row => String(row.id) === String(id))
    const offer = order && order.dispatchAgreement
    const quoteToken = offer && offer.status === 'OFFERED' ? offer.quoteToken : null
    if (offer && offer.status === 'OFFERED' && (!quoteToken || offer.serviceAmount == null || offer.barrelAmount == null)) {
      wx.showToast({ title: '本单报价暂未核实，请刷新后重试', icon: 'none' }); return
    }
    const offerText = quoteToken ? '本单服务报酬 ¥' + offer.serviceAmount + '；' + (offer.barrelNote || '')
      + '；桶折款 ¥' + offer.barrelAmount + '。确认接受此约定？' : '确定接受此配送任务？'
    // #47: 防重复点击
    if (this._accepting) return
    this._accepting = context
    showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
      title: '确认接单',
      confirmText: '接单配送', cancelText: '暂不接单',
      content: offerText,
      success: async (res) => {
        if (!this._taskActionCurrent(context) || !res.confirm) { this._finishTaskAction(context, '_accepting', false); return }
        if (res.confirm) {
          context.submitted = true
          this._taskLoading = context
          wx.showLoading({ title: '接单中...' })
          try {
            await acceptOrder(id, quoteToken)
            if (this._taskActionCurrent(context)) {
              if (!this.data.isManager && this.data.activeTab === 'assigned') this.setData({ lastAcceptedId: id })
              wx.showToast({ title: '接单成功', icon: 'success' })
            }
          } catch (err) {
            if (this._taskActionCurrent(context)) wx.showToast({ title: err.message || '接单失败', icon: 'none' })
          } finally {
            this._finishTaskAction(context, '_accepting', true)
          }
        }
      },
      fail: () => { this._finishTaskAction(context, '_accepting', false) }
    })
  },

  /**
   * 同意同事转给我的单（[2026-09-27] 双方同意的第二半）。
   *
   * 后端在这一步才把 delivery_staff_id 改到我名下（CAS：要求订单仍挂在发起人名下），
   * 所以成功之后这单会从「待我确认」那张卡变成下面的普通待配送卡 —— 再点一次「接单配送」
   * 才进入配送中（与站长派单过来的单完全同一条路，不另开分支）。
   */
  async onAcceptTransfer(e) {
    const id = e.currentTarget.dataset.id
    const context = this._taskActionContext('incomingTransfers', id)
    if (!context) return
    if (this._transferBusy) return
    this._transferBusy = context
    showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
      title: '确认接收',
      content: '同意后由你负责本单配送。',
      confirmText: '同意',
      success: async (res) => {
        if (!this._taskActionCurrent(context) || !res.confirm) { this._finishTaskAction(context, '_transferBusy', false); return }
        if (res.confirm) {
          context.submitted = true
          this._taskLoading = context
          wx.showLoading({ title: '确认中...' })
          try {
            await respondTransfer(id, { action: 'claim' })
            if (this._taskActionCurrent(context)) wx.showToast({ title: '已接收转单', icon: 'success' })
          } catch (err) {
            if (this._taskActionCurrent(context)) wx.showToast({ title: err.message || '接收失败', icon: 'none' })
          } finally {
            // 成败都重读，避免继续操作已经改派或撤回的转单。
            this._finishTaskAction(context, '_transferBusy', true)
          }
        }
      },
      fail: () => { this._finishTaskAction(context, '_transferBusy', false) }
    })
  },

  /** 不接受同事转来的单：订单原地留在原配送员名下（待确认期间归属从没改过），我这边卡片消失。 */
  async onRejectTransfer(e) {
    const id = e.currentTarget.dataset.id
    const context = this._taskActionContext('incomingTransfers', id)
    if (!context) return
    if (this._transferBusy) return
    this._transferBusy = context
    showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
      title: '不接受转单',
      content: '这单会留在对方名下，确定不接受吗？',
      confirmText: '不接受',
      success: async (res) => {
        if (!this._taskActionCurrent(context) || !res.confirm) { this._finishTaskAction(context, '_transferBusy', false); return }
        if (res.confirm) {
          context.submitted = true
          this._taskLoading = context
          wx.showLoading({ title: '处理中...' })
          try {
            await respondTransfer(id, { action: 'reject' })
            if (this._taskActionCurrent(context)) wx.showToast({ title: '已回绝，这单仍归对方', icon: 'none' })
          } catch (err) {
            if (this._taskActionCurrent(context)) wx.showToast({ title: err.message || '操作失败', icon: 'none' })
          } finally {
            this._finishTaskAction(context, '_transferBusy', true)
          }
        }
      },
      fail: () => { this._finishTaskAction(context, '_transferBusy', false) }
    })
  },

  onCompleteOrder(e) {
    const id = e.currentTarget.dataset.id
    if (!this._taskActionContext('deliveringOrders', id)) return
    this.setData({ focusedTaskId: id })
    // [2026-10-06] 原二次确认已撤掉：完成配送页本身有回桶/收款/最终提交流程，
    // 再加前置确认既重复又容易误解（GPT验收意见#4）。
    wx.navigateTo({ url: `/pages/order/complete?id=${id}&from=home` })
  },

  _collectionContext() { return { session: homeStationSession(), life: this._collectionLife || 0 } },
  _collectionCurrent(ctx) {
    const now = homeStationSession()
    return !this._homeIdentityHidden && ctx.life === (this._collectionLife || 0)
      && ctx.session.app === now.app && ctx.session.generation === now.generation
      && ctx.session.identity === now.identity && now.app.canAccessStationBusiness()
  },
  _syncCollectionRecovery() {
    const records = writeRecovery.list(), dialogs = this._collectionDialogs || new Map()
    const fields = ['assignedOrders', 'deliveringOrders', 'completedOrders', 'deliveredUnpaidOrders', 'incomingTransfers']
    const updates = { collectionRecoveryItems: records.map(record => ({ id: record.id,
      pending: record.phase === 'pending', text: writeRecovery.message(record),
      canRetryReport: record.phase === 'unknown' && !!writeRecovery.reportPayload(record) })) }
    for (const field of fields) updates[field] = (this.data[field] || []).map(order => {
      const record = records.find(value => String(value.id) === String(order.id))
      return { ...order, collectionBusy: !!record || dialogs.has(String(order.id)) }
    })
    this.setData(updates)
  },
  // 2026-10-24：确认框打开前按订单锁定；离页取消旧确认，已发送请求和未知结果跨页面保留。
  async onConfirmCollection(e) {
    const id = e.currentTarget.dataset.id, ctx = this._collectionContext(), tokenId = String(id)
    if (!this._collectionCurrent(ctx)) return
    const dialogs = this._collectionDialogs || (this._collectionDialogs = new Map())
    if (dialogs.has(tokenId) || writeRecovery.read(id)) { this._syncCollectionRecovery(); return }
    if (!['deliveringOrders', 'deliveredUnpaidOrders'].some(field => (this.data[field] || []).some(o => String(o.id) === tokenId))) return
    const dialog = { context: ctx }
    dialogs.set(tokenId, dialog)
    this._syncCollectionRecovery()
    let recovery, failure
    try {
      const response = await getOrderDetail(id)
      if (!this._collectionCurrent(ctx) || dialogs.get(tokenId) !== dialog) return
      const order = response && response.data
      if (!order || String(order.id) !== tokenId || !canConfirmCash(order, getApp().globalData.userInfo)) {
        wx.showToast({ title: '当前订单不可确认收款，请刷新核对', icon: 'none' }); return
      }
      const content = collectionPrompt(order)
      if (!content) { wx.showToast({ title: '收款金额待核实，请刷新订单后确认', icon: 'none' }); return }
      const answer = await new Promise(resolve => {
        dialog.cancel = () => resolve({ confirm: false })
        showBusinessModal({ cancelColor: '#637083',  title: '确认收款', content, confirmText: '确认收款', confirmColor: '#1264D6',
          success: resolve, fail: () => resolve({ confirm: false }) })
      })
      if (!answer.confirm || !this._collectionCurrent(ctx) || dialogs.get(tokenId) !== dialog) return
      recovery = writeRecovery.begin(id, 'onConfirmCollection', order)
      this._syncCollectionRecovery()
      this._collectionLoading = ctx
      wx.showLoading({ title: '收款确认中...', mask: true })
      await confirmCollection(id)
      if (this._collectionCurrent(ctx)) {
        this.setData({ collectionVerifiedText: '订单 #' + id + '：已登记收款，请勿再次向客户收取这笔钱。' })
        wx.showToast({ title: '已登记收款，请勿重复收取', icon: 'none' })
      }
    } catch (err) {
      failure = err
      if (this._collectionCurrent(ctx) && (!recovery || !writeRecovery.uncertain(err))) wx.showToast({ title: err.message || '收款信息未核实，请重新读取', icon: 'none' })
    } finally {
      if (recovery) writeRecovery.finish(recovery, failure)
      if (dialogs.get(tokenId) === dialog) dialogs.delete(tokenId)
      if (this._collectionLoading === ctx) { wx.hideLoading(); this._collectionLoading = null }
      if (this._collectionCurrent(ctx)) {
        this._syncCollectionRecovery()
        if (recovery && !failure) await this.loadData(this.data.isManager)
      }
    }
  },
  async onVerifyCollection(e) {
    const id = e.currentTarget.dataset.id, ctx = this._collectionContext(), record = writeRecovery.read(id)
    if (!this._collectionCurrent(ctx)) return
    this._syncCollectionRecovery()
    if (!record) return this.loadData(this.data.isManager)
    if (record.phase === 'pending') { wx.showToast({ title: '原操作仍在处理中，请稍候', icon: 'none' }); return }
    try {
      const response = await getOrderDetail(id)
      if (!this._collectionCurrent(ctx)) return
      const text = writeRecovery.reconcile(id, response && response.data)
      this._syncCollectionRecovery()
      if (text) this.setData({ collectionVerifiedText: '订单 #' + id + '：' + text })
      wx.showToast({ title: text || '结果仍待核实，请勿重复提交', icon: 'none' })
      if (text) await this.loadData(this.data.isManager)
    } catch (_) { if (this._collectionCurrent(ctx)) wx.showToast({ title: '核实未完成，请稍后再查，勿重复提交', icon: 'none' }) }
  },
  onOpenRecoveryOrder(e) { wx.navigateTo({ url: '/pages/order/detail?id=' + e.currentTarget.dataset.id }) },

  onMediateOrder(e) {
    const id = e.currentTarget.dataset.id
    if (writeRecovery.read(id) || (this._mediateFlights && this._mediateFlights.has(String(id)))) {
      this._syncCollectionRecovery()
      wx.showToast({ title: '原操作待核实，请勿重复提交', icon: 'none' })
      return
    }
    this.setData({ showMediateModal: true, currentOrderId: id })
  },

  async _mediateWrite(id, actionName, write, successText, ctx) {
    const key = String(id), flights = this._mediateFlights || (this._mediateFlights = new Set())
    if (!this._collectionCurrent(ctx) || String(this.data.currentOrderId) !== key || flights.has(key) || writeRecovery.read(id)) {
      if (this._collectionCurrent(ctx)) this._syncCollectionRecovery()
      return
    }
    flights.add(key)
    let recovery, failure
    try {
      const response = await getOrderDetail(id)
      if (!this._collectionCurrent(ctx) || String(this.data.currentOrderId) !== key) return
      const order = response && response.data
      if (!order || String(order.id) !== key) throw new Error('订单信息未核实，请刷新后重试')
      recovery = writeRecovery.begin(id, actionName, order)
      this._syncCollectionRecovery()
      this._collectionLoading = ctx
      wx.showLoading({ title: '处理中...', mask: true })
      await write()
      if (this._collectionCurrent(ctx)) wx.showToast({ title: successText, icon: 'success' })
    } catch (err) {
      failure = err
      if (this._collectionCurrent(ctx) && (!recovery || !writeRecovery.uncertain(err))) {
        wx.showToast({ title: err.message || '操作未完成，请重试', icon: 'none' })
      }
    } finally {
      if (recovery) writeRecovery.finish(recovery, failure)
      flights.delete(key)
      if (this._collectionLoading === ctx) { wx.hideLoading(); this._collectionLoading = null }
      if (this._collectionCurrent(ctx)) {
        this._syncCollectionRecovery()
        if (recovery && !failure) await this.loadData(this.data.isManager)
      }
    }
  },

  onCloseMediateModal() {
    this.setData({ showMediateModal: false, currentOrderId: null })
  },

  /**
   * 配送遇到问题的**主项**：上报异常（[2026-09-27] 产品口径「配送遇到问题不应该是异常单处理吗，
   * 为什么会是转让处理，改一下，转让可以做成里面的一小部分」）。
   *
   * 原先这个入口点开只有两个动作，而且**第一个就是转单** —— 配送员把"送不到"当成"换个人送"，
   * 现场问题反而没有留痕。现在异常上报排在最前、说明也最直白；
   * 转单与退回站长降为"这单我确实送不了"的后续安排，排在后面。
   *
   * 普通反馈会生成异常单，订单仍在我名下；保存本次原意图，未知时只重试原反馈。
   * 实现与原因文案见 utils/delivery-problem.js（与详情页共用一份）。
   */
  onReportProblem() {
    const id = this.data.currentOrderId
    this.setData({ showMediateModal: false })
    return this._reportProblem(id, true)
  },

  onRetryReport(e) {
    const id = e.currentTarget.dataset.id, record = writeRecovery.read(id)
    if (!record || record.phase !== 'unknown' || !writeRecovery.reportPayload(record)) { this._syncCollectionRecovery(); return }
    return this._reportProblem(id, false)
  },

  _reportProblem(id, requireSelection) {
    const ctx = this._collectionContext()
    const current = () => this._collectionCurrent(ctx) && (!requireSelection || String(this.data.currentOrderId) === String(id))
    const order = [...this.data.deliveringOrders, ...this.data.deliveredUnpaidOrders].find(value => String(value.id) === String(id)) || {}
    return reportDeliveryProblem(id, { order, isCurrent: current,
      onStateChange: () => this._syncCollectionRecovery(), onDone: () => this.loadData(this.data.isManager),
      dialog: (options, sheet) => new Promise(resolve => {
        if (!current()) { resolve({ confirm: false }); return }
        const dialogs = this._reportDialogs || (this._reportDialogs = new Set())
        const cancel = () => finish({ confirm: false })
        const finish = answer => { dialogs.delete(cancel); resolve(current() ? answer : { confirm: false }) }
        dialogs.add(cancel)
        const args = { ...(sheet ? options : { confirmColor: '#1264D6', cancelColor: '#637083', ...options }), success: finish, fail: cancel }
        if (sheet) wx.showActionSheet(args)
        else showBusinessModal(args)
      }),
      setLoading: active => {
        if (active) { this._collectionLoading = ctx; wx.showLoading({ title: '反馈处理中…', mask: true }) }
        else if (this._collectionLoading === ctx) { wx.hideLoading(); this._collectionLoading = null }
      } })
  },

  async onMediateToColleague() {
    const id = this.data.currentOrderId, ctx = this._collectionContext()
    this.setData({ showMediateModal: false })
    const app = getApp()
    const myId = (app.globalData.userInfo || {}).staffId
    let staffList = []
    // [2026-09-20] 原来失败只 console.error，随后照旧拿空列表往下走 —— 于是"接口挂了/断网"
    // 被显示成「本站暂无其他在职配送员可转单」，把人往错误方向带（AGENTS §8.17 的判据：
    // 「用户以为做成了、账上没动」与「用户以为没数据、其实没查到」都算缺陷，宁可失败出声）。
    let loadError = ''
    try {
      const staffRes = await getTransferCandidates()
      if (!staffRes || !Array.isArray(staffRes.data) || (staffRes.code != null && ![0, 200].includes(staffRes.code))) throw Error('同事名单暂未读到')
      staffList = staffRes.data.filter(s => s && s.id && String(s.id) !== String(myId))
    } catch (e) {
      loadError = (e && e.message) || '网络异常'
      console.error('加载配送员失败:', e)
    }
    if (!this._collectionCurrent(ctx) || String(this.data.currentOrderId) !== String(id)) return
    if (loadError) {
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '知道了',
        title: '加载失败',
        content: '没能取到同事名单（' + loadError + '），请稍后重试',
        showCancel: false
      })
      return
    }
    if (staffList.length === 0) {
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '知道了', title: '暂无同事', content: '本站暂无其他在职配送员可转单', showCancel: false })
      return
    }
    const itemList = colleagueLabels(staffList)
    const confirmTarget = res => {
      const target = staffList[res.tapIndex]
      if (!target || !this._collectionCurrent(ctx) || String(this.data.currentOrderId) !== String(id)) return
      showBusinessModal({ title: '转给同事', content: '申请由' + itemList[res.tapIndex] + '接手？对方同意后生效。',
        confirmText: '申请转单', success: async answer => {
          if (answer.confirm) await this._mediateWrite(id, 'onTransfer',
            () => transferOrder(id, { deliveryStaffId: target.id, reason: '配送员调解转单' }),
            '已申请，等待对方确认', ctx)
        }
      })
    }
    if (itemList.length > 6) confirmTarget(await this.pickColleague(itemList))
    else wx.showActionSheet({ itemList, success: confirmTarget })
  },

  async onMediateToStation() {
    const id = this.data.currentOrderId, ctx = this._collectionContext()
    this.setData({ showMediateModal: false })
    showBusinessModal({ confirmColor: '#A95516', cancelColor: '#637083',
      title: '退回站长',
      content: '站长同意后将重新分配，确认前仍由你负责本单。',
      confirmText: '申请退回',
      success: async (res) => {
        if (res.confirm) {
          await this._mediateWrite(id, 'onReturnToStation',
            () => returnToStation(id, { reason: '配送员调解退回' }),
            '已申请退回，等待站长确认', ctx)
        }
      }
    })
  },

  onToggleUnpaidSection() {
    this.setData({ unpaidExpanded: !this.data.unpaidExpanded })
  },

  stopPropagation() {}
})
