const { showBusinessModal } = require('../../utils/business-dialog')
const imageDisplay = require('../../behaviors/imageDisplay')
const { getTodayStats } = require('../../api/delivery')
const { get, post } = require('../../utils/request')
const { API, BINDING_STATUS } = require('../../config/api')
// 自绘底栏（tabBar.custom=true）：本页是 tab 页，onShow 必须同步一次（见 utils/tabbar.js）
const { syncTabBar } = require('../../utils/tabbar')

const appearance = require('../../utils/spring-appearance')

Page({
  onUnload() { appearance.hide(this) },
  onHide() { appearance.hide(this) },
  behaviors: [imageDisplay],
  onDisplayImageError(e) { return imageDisplay.methods.onDisplayImageError.call(this, e) },
  data: {
    isLogin: false,
    userInfo: null,
    todayStats: {}, statsLoading: false, statsError: '', statsReady: false,
    // 站长三格（[2026-09-19] 按角色分叉，见 loadManagerStats）：
    // 今日净利与下单桶数（净利为 null = 有商品没填成本 → 显示「未填成本」+ 一行说明，
    // 见 _decorateProfit）、桶异常 / 欠桶客户数
    todayProfit: null, managerStatsLoading: false, managerStatsError: '',
    // [2026-09-20 真机联调] 两个**失败标记**：接口拉不到时绝不能把两格显示成 0。
    // 原来失败只 console.warn，risk 保留默认值 { 0, 0 } —— 界面上「0 桶异常」「欠桶 0 户」
    // 与"真的没有异常/没有欠桶"完全无法区分（AGENTS §8.22），站长会据此直接跳过这两项待办。
    risk: { barrelExceptionCount: 0, owedCustomerCount: 0, barrelExceptionFailed: false, owedCustomerFailed: false },
    roleLabel: '配送员',
    isManager: false,
    isDelivery: false,
    bindStatusText: '未绑定水站',
    bindStatus: null,
    stationInfo: null,
    // [2026-09-20 真机联调] 水站信息**没查到**的原因（空串 = 查到了）。
    // 原来失败只 console.error，stationInfo 停在 null，而 wxml 的 else 分支写死
    // 「暂未创建水站，请前往创建」—— 把"没查到"说成了"你还没建站"，站长可能真的去重复建站
    // （AGENTS §8.22：同一句断言性文案，两种完全不同的原因）。
    stationInfoError: '',
    staffList: [], staffReadReady: false, staffReadError: '', staffReadLoading: false,
    bindApplications: [], applicationsReadReady: false, applicationsReadError: '', applicationsReadLoading: false,
    mgmtActiveTab: 0,
    /**
     * 「员工」区块是否展开（[2026-09-26 Wave1 轨道 G]；docs/design/29 §5「员工列表可折叠」）。
     *
     * ⚠️ 默认**收起**，但**待审批申请一旦存在就自动展开一次**（见 loadBindApplications）——
     * 折叠最危险的地方是"收起来 = 把待审批藏了"（AGENTS §8.22：看不见 ≠ 没有）。
     * 用户自己点过「展开/收起」之后（`_staffTouched`）不再自动改他的选择，只靠标题行的
     * 「待审批 M」把话说清楚（那一行**始终**可见，与展开与否无关）。
     */
    staffExpanded: false,
    canAccessBusiness: false
  },

  _initialized: false,
  // 用户是否手动点过「展开/收起」：点过就不再被"有待审批就自动展开"打扰
  _staffTouched: false,

  onLoad() {
    this._initialized = true
    this.checkLogin()
  },

  onShow() {
    appearance.show(this)
    // 自绘底栏：角色变了（站长 ↔ 配送员）底栏项数也跟着变，所以每次 onShow 都重算一遍
    syncTabBar(this, '/pages/mine/index')
    if (!this._initialized) {
      this.checkLogin()
      if (this.data.isLogin) {
        this.loadStats(this.data.isManager)
        this.loadRoleData()
      }
    }
    this._initialized = false
  },

  readIdentity() {
    const app = getApp(), g = app.globalData || {}, u = g.userInfo || {}
    return { app, generation: app._loginGeneration || 0, key: JSON.stringify([!!g.isLogin, u.staffId, u.role, u.stationId, u.bindStatus]) }
  },
  beginRead(kind) {
    this._readVersions = this._readVersions || {}
    this._readVersions[kind] = (this._readVersions[kind] || 0) + 1
    return { ...this.readIdentity(), kind, seq: this._readVersions[kind] }
  },
  currentRead(ctx) {
    const now = this.readIdentity()
    return ctx.app === now.app && ctx.generation === now.generation && ctx.key === now.key && ctx.seq === this._readVersions[ctx.kind]
  },

  checkLogin() {
    const app = getApp()
    const isLogin = !!(app.globalData && app.globalData.isLogin)
    const canAccessBusiness = isLogin && app.canAccessStationBusiness()
    const userInfo = (app.globalData && app.globalData.userInfo) || null
    const role = userInfo ? userInfo.role : null
    const bindStatus = userInfo ? userInfo.bindStatus : null

    const roleMap = {
      DELIVERY: '配送员', delivery: '配送员',
      STATION_MANAGER: '站长', manager: '站长'
    }
    const roleLabel = isLogin ? (roleMap[role] || (role ? '身份待核实' : '待选择身份')) : ''
    const isManager = isLogin && (role === 'STATION_MANAGER' || role === 'manager')
    const isDelivery = isLogin && (role === 'DELIVERY' || role === 'delivery')

    let bindStatusText = '未绑定水站'
    if (isManager) {
      bindStatusText = userInfo && userInfo.stationId ? '已创建水站' : '未创建水站'
    } else if (isDelivery) {
      switch (bindStatus) {
        case BINDING_STATUS.BOUND: bindStatusText = '已绑定水站'; break
        case BINDING_STATUS.PENDING: bindStatusText = '绑定审批中'; break
        case BINDING_STATUS.REJECTED: bindStatusText = '绑定被拒绝'; break
        case BINDING_STATUS.PENDING_UNBIND: bindStatusText = '解绑审批中'; break
        case BINDING_STATUS.UNBOUND: bindStatusText = '未绑定水站'; break
        default: bindStatusText = '未绑定水站'
      }
    }

    const identity = this.readIdentity()
    if (!this._visibleIdentity || this._visibleIdentity.app !== identity.app || this._visibleIdentity.generation !== identity.generation || this._visibleIdentity.key !== identity.key) {
      this._visibleIdentity = identity
      this.setData({ todayStats: {}, statsReady: false, statsError: '', todayProfit: { netProfitText: '待核实', orderCount: '待核实', barrelCountText: '待核实' },
        risk: { barrelExceptionCount: 0, owedCustomerCount: 0, barrelExceptionFailed: true, owedCustomerFailed: true },
        stationInfo: null, stationInfoError: '', staffList: [], bindApplications: [], staffReadReady: false, applicationsReadReady: false, staffReadError: '', applicationsReadError: '' })
    }
    this.setData({
      isLogin,
      userInfo,
      roleLabel,
      isManager,
      isDelivery,
      bindStatus,
      bindStatusText,
      canAccessBusiness
    })

    if (isLogin) {
      // ⚠️ 角色**显式传参**，不要让 loadStats 回头读 this.data.isManager：
      // 依赖"setData 已同步写回 data"这种时序，一旦不成立就会静默走错分支
      // （站长看到配送员的三格数，或反过来去调站长专属端点拿一个权限错误）。
      if (canAccessBusiness) this.loadStats(isManager)
      if (isManager) this.loadRoleData()
    }
  },

  /**
   * 今日统计 —— **按角色取两个不同来源**（[2026-09-19]）：
   *   · 配送员：`/api/delivery/stats/today`（backend 按**人**统计完成/配送中/回桶）；
   *   · 站长：净利走利润端点（按**站**、按下单时间），异常/欠桶走另外两个站长只读端点。
   * ⚠️ 站长分支**不能**去请求利润端点以外的东西来凑数：利润端点带 @RequireRole("STATION_MANAGER")，
   * 配送员调用只会拿到一个权限错误（不是"显示 0"）。
   */
  onRetryStats() { return this.loadStats(this.data.isManager) },

  async loadStats(isManager) {
    if (isManager) {
      await this.loadManagerStats()
      return
    }
    const ctx = this.beginRead('overview')
    this.setData({ statsLoading: true, statsError: '', statsReady: false })
    try {
      const res = await getTodayStats()
      if (!this.currentRead(ctx)) return
      if (!res || (res.code != null && res.code !== 0 && res.code !== 200) || !res.data || typeof res.data !== 'object' || Array.isArray(res.data)) throw new Error('今日配送统计尚未读取')
      const todayStats = { ...res.data }
      const quantities = ['deliveringBarrels', 'completedBarrels', 'returnBarrels']
      quantities.forEach(key => { todayStats[key] = this._knownCount(res.data[key]) ? Number(res.data[key]) : null })
      // 老版本只返回单数时保持未知，不能换个单位后仍展示单数。
      this.setData({ todayStats, statsReady: true,
        statsError: quantities.some(key => todayStats[key] === null) ? '部分配送桶数尚未核实，请重试' : '' })
    } catch (err) {
      if (!this.currentRead(ctx)) return
      // 静默失败会让看板把「没加载出来」显示成 0，误导站长。至少留痕 + 提示。
      this.setData({ statsError: '今日配送统计尚未核实，请重试' })
      console.error('[Mine] 今日统计加载失败:', err)
      wx.showToast({ title: '今日统计加载失败', icon: 'none' })
    } finally { if (this.currentRead(ctx)) this.setData({ statsLoading: false }) }
  },

  /** 站长概况：今日净利 / 今日下单桶数 / 桶异常·欠桶。三个请求互不依赖，任一失败只影响自己那一格。 */
  async loadManagerStats() {
    const ctx = this.beginRead('overview')
    this.setData({ managerStatsLoading: true, managerStatsError: '' })
    const today = this._todayStr()
    const [profitRes, pendingRes, owedRes] = await Promise.allSettled([
      get(API.MANAGER_GROSS_PROFIT + '?from=' + today + '&to=' + today),
      get(API.MANAGER_PENDING_SUMMARY),
      get(API.MANAGER_OWED_BARRELS)
    ])
    if (!this.currentRead(ctx)) return
    const next = {}

    if (profitRes.status === 'fulfilled' && profitRes.value && profitRes.value.code === 0) {
      next.todayProfit = this._decorateProfit(profitRes.value.data || {})
    } else {
      // 取不到就给"—"而不是 0：0 会被读成"今天一分没赚"
      console.warn('[Mine] 今日净利加载失败:', profitRes.reason && profitRes.reason.message)
      next.todayProfit = { netProfitText: '待核实', netProfitWarn: true, costMissing: false, orderCount: '待核实', barrelCountText: '待核实', readFailed: true }
    }

    const risk = { barrelExceptionCount: null, owedCustomerCount: null, barrelExceptionFailed: true, owedCustomerFailed: true }
    if (pendingRes.status === 'fulfilled' && pendingRes.value && pendingRes.value.code === 0) {
      const items = (pendingRes.value.data || {}).items
      if (Array.isArray(items)) {
        const hit = items.find(i => i && i.key === 'barrelException')
        if (hit && hit.available !== false && this._knownCount(hit.count)) {
          risk.barrelExceptionCount = Number(hit.count)
          risk.barrelExceptionFailed = false
        }
      }
    } else {
      // [2026-09-20 真机联调] 原来只 console.warn，risk 留在 0 —— 界面照旧显示「0 桶异常」。
      // 桶异常是"要处理的事"，显示成 0 = 告诉站长"今天没事"，而事实是**没查到**。
      // 现在打上失败标记，wxml 那格显示「—」（与今日净利"算不出"同一套口径：宁可显示没数，
      // 也不显示一个会被当成事实的 0）。
      console.warn('[Mine] 桶异常数加载失败:', pendingRes.reason && pendingRes.reason.message)
      risk.barrelExceptionFailed = true
    }
    if (owedRes.status === 'fulfilled' && owedRes.value && owedRes.value.code === 0 && Array.isArray(owedRes.value.data)) {
      // 欠桶端点是"客户列表"（没有专门的计数），这里数的是**欠桶客户数**，不是欠桶个数
      risk.owedCustomerCount = owedRes.value.data.length
      risk.owedCustomerFailed = false
    } else {
      // 同上：欠桶 0 户 与 "没查到" 必须分开，否则站长会以为没有欠桶客户要收
      console.warn('[Mine] 欠桶客户加载失败:', owedRes.reason && owedRes.reason.message)
      risk.owedCustomerFailed = true
    }
    next.risk = risk

    this.setData({ ...next, managerStatsLoading: false, managerStatsError: risk.barrelExceptionFailed || risk.owedCustomerFailed || next.todayProfit.readFailed ? '部分经营数据尚未核实，请重试后核对' : '' })

    // 失败时额外出声一次：这两格在卡片里很小，「—」容易被忽略，而它代表"今天该收的账没看到"
    if (risk.barrelExceptionFailed || risk.owedCustomerFailed || next.todayProfit.readFailed) {
      wx.showToast({ title: '部分经营数据没加载出来', icon: 'none' })
    }
  },

  /** 成本不完整或水票收支无法对应时展示已知收入；未知接口字段不能冒充成本缺失。 */
  _decorateProfit(d) {
    const finiteMoney = v => (typeof v === 'number' || typeof v === 'string') && String(v).trim() !== '' && Number.isFinite(Number(v))
    // 2026-11-11：成本齐全也不代表水票原款与兑水成本可以配对，按服务端可比状态决定是否显示净利。
    const complete = d.costComplete === true && d.profitComparable === true && finiteMoney(d.netProfit)
    const amount = complete ? d.netProfit : d.totalIncome
    const known = finiteMoney(amount)
    const countKnown = this._knownCount(d.orderCount)
    // 2026-11-10：旧 barrelCount 按当前商品分类重算。只有快照契约能确认桶数或历史缺失。
    const missingSnapshots = this._knownCount(d.deliveryBucketUnknownOrders) ? Number(d.deliveryBucketUnknownOrders) : null
    const barrelsKnown = d.deliveryBucketQtyKnown === true && missingSnapshots === 0 && this._knownCount(d.deliveryBucketQty)
    const historyIncomplete = d.deliveryBucketQtyKnown === false && d.deliveryBucketQty === null
      && missingSnapshots !== null && missingSnapshots > 0
    return {
      netProfitText: known ? '¥' + Number(amount).toFixed(2) : '待核实',
      metricLabel: complete ? '今日净利' : '今日收入',
      netProfitWarn: !known,
      costMissing: false,
      orderCount: countKnown ? Number(d.orderCount) : '待核实',
      barrelCountText: barrelsKnown ? Number(d.deliveryBucketQty) + ' 桶' : '待核实',
      readFailed: !known || !countKnown || (!barrelsKnown && !historyIncomplete)
    }
  },

  _knownCount(value) {
    return (typeof value === 'number' || typeof value === 'string') && String(value).trim() !== '' && Number.isSafeInteger(Number(value)) && Number(value) >= 0
  },

  /** 今天的 YYYY-MM-DD（本地时区）。净利端点的 from/to 都传今天 = 只看今天。 */
  _todayStr() {
    const d = new Date()
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0')
  },

  /** 打开今天的收入与利润。 */
  onGoTodayProfit() {
    wx.navigateTo({ url: '/pages/station-mgmt/gross-profit/index?range=today' })
  },

  onGoTodayBuckets() {
    wx.navigateTo({ url: '/pages/station-mgmt/dashboard/index?range=today' })
  },

  /** 第三格主数字 → 「异常订单」页（页签 1 就是桶异常单，故不带 ?tab=）。 */
  onGoBarrelException() {
    wx.navigateTo({ url: '/pages/station-mgmt/exceptions/index' })
  },

  onGoOwedBarrels() {
    wx.navigateTo({ url: '/pages/station-mgmt/owed-barrels/index' })
  },

  onRetryRoleData() { return this.loadRoleData() },
  onRetryStaff() { return Promise.all([this.loadStaffList(), this.loadBindApplications()]) },

  async loadRoleData() {
    const ctx = this.beginRead('station')
    if (this.data.isManager) {
      try {
        const s = await get(API.STATION_GET)
        if (!this.currentRead(ctx)) return
        this.setData({ stationInfo: s.data || null, stationInfoError: '' })
      } catch (e) {
        if (!this.currentRead(ctx)) return
        // [2026-09-20 真机联调] 原来只 console.error：stationInfo 为空时页面显示
        // 「暂未创建水站，请前往创建」—— 把接口失败说成"你没建站"（AGENTS §8.22）。
        // 现在留下失败原因，wxml 的空态据此分开说。
        console.error('[Mine] 水站信息加载失败:', e)
        this.setData({ stationInfoError: (e && e.message) || '网络异常' })
      }
      this.loadStaffList()
      this.loadBindApplications()
    }
  },

  async loadStaffList() {
    const ctx = this.beginRead('staff')
    this.setData({ staffReadLoading: true, staffReadError: '', staffReadReady: false })
    try {
      const r = await get(API.MANAGER_STAFF)
      if (!this.currentRead(ctx)) return
      if (!Array.isArray(r.data)) throw new Error('员工列表尚未读取')
      const firstChar = (str) => str ? str.charAt(0) : ''
      this.setData({
        staffReadReady: true, staffList: r.data.map(s => ({
          ...s,
          _loading: false,
          _firstChar: firstChar(s.name || s.nickname || s.nickName || '配')
        }))
      })
      this.syncStaffUnbindFlags()
    } catch (e) {
      if (!this.currentRead(ctx)) return
      // 静默失败会让站长看到「本站没有配送员」，可能误以为需要重新添加员工。
      console.error('[Mine] 员工列表加载失败:', e)
      this.setData({ staffReadError: '员工列表尚未核实，请重试' })
      wx.showToast({ title: '员工列表加载失败', icon: 'none' })
    } finally { if (this.currentRead(ctx)) this.setData({ staffReadLoading: false }) }
  },

  // [2026-09-16 修复] GET /api/manager/staff 返回的是 Staff 实体，没有 bindStatus 字段，
  // 前端原来判 s.bindStatus 恒为 undefined → 永远显示「已绑定」，有解绑申请的配送员看不出来。
  // 改用本页已加载的待审批申请（type=2 解绑）推导，两个接口的数据都齐了才准。
  syncStaffUnbindFlags() {
    const pendingUnbind = new Set(
      (this.data.bindApplications || [])
        .filter(a => Number(a.type) === 2)
        .map(a => a.staffId)
    )
    const staffList = (this.data.staffList || []).map(s => ({
      ...s,
      _unbindPending: pendingUnbind.has(s.id)
    }))
    this.setData({ staffList })
  },

  async loadBindApplications() {
    const ctx = this.beginRead('applications')
    this.setData({ applicationsReadLoading: true, applicationsReadError: '', applicationsReadReady: false })
    try {
      const r = await get(API.MANAGER_BIND_APPLICATIONS)
      if (!this.currentRead(ctx)) return
      if (!Array.isArray(r.data)) throw new Error('待审申请尚未读取')
      const firstChar = (str) => str ? str.charAt(0) : ''
      // [2026-09-16 修复] 后端 applicationToMap 下发的是 staffName / staffPhone /
      // createTime / applyNote，此前前端读 name / phone / applyTime / remark，
      // 字段全不匹配 → 所有申请人都显示成「申请人 · 暂无电话 · 今天」，无法分辨。
      // 这里统一归一到视图字段名（真实字段优先，兼容旧写法）。
      const list = (r.data || []).map(a => ({
        ...a,
        name: a.staffName || a.nickname || a.name || '',
        phone: a.staffPhone || a.phone || '',
        applyTime: a.createTime || a.applyTime || '',
        applyNote: a.applyNote || a.remark || a.skill || '',
        _loading: false,
        _firstChar: firstChar(a.staffName || a.nickname || a.name || a.nickName || '申')
      }))
      const next = { bindApplications: list, applicationsReadReady: true }
      // [2026-09-26] 有待审批申请就**自动展开一次**「员工」区块：折叠的默认态不能把
      // 「有人等着我同意」藏起来（AGENTS §8.22 同款判据）。站长手动收过就不再自动展开。
      if (list.length > 0 && !this._staffTouched) next.staffExpanded = true
      this.setData(next)
      this.syncStaffUnbindFlags()
    } catch (e) {
      if (!this.currentRead(ctx)) return
      console.error('[Mine] 绑定申请加载失败:', e)
      this.setData({ applicationsReadError: '绑定与解绑申请尚未核实，请重试' })
      wx.showToast({ title: '绑定申请加载失败', icon: 'none' })
    } finally { if (this.currentRead(ctx)) this.setData({ applicationsReadLoading: false }) }
  },

  onLogin() {
    wx.navigateTo({ url: '/pages/login/index' })
  },

  onGoLogin() {
    // 唯一登录入口：login 页面（包含微信登录 + 开发模式调试入口）
    wx.redirectTo({ url: '/pages/login/index' })
  },

  onGoCoordination() {
    wx.switchTab({ url: '/pages/coordination/index' })
  },

  onGoStationMgmt() {
    const app = getApp()
    if (!this.data.isLogin || !this.data.isManager || !app.isStationManager() || !app.canAccessStationBusiness()) return
    wx.navigateTo({ url: '/pages/station-mgmt/index' })
  },

  /** 员工（列表/画像/绑定申请审核）已整块搬到站长端员工页，这里直跳，不再走宫格中转 */
  onGoStaff() {
    const app = getApp()
    if (!this.data.isLogin || !this.data.isManager || !app.globalData.isLogin
      || !app.isStationManager() || !app.canAccessStationBusiness()) return
    // 2026-11-04：原「绑定申请」里的更多丢了页签，落到员工名单；保留当前申请上下文。
    const query = this.data.mgmtActiveTab === 1 ? '?tab=apply' : ''
    wx.navigateTo({ url: '/pages/station-mgmt/staff/index' + query })
  },

  /** 整行水站资料入口，仅当前站长可进入。 */
  onGoStationInfo() {
    const app = getApp()
    if (!this.data.isLogin || !this.data.isManager || !app.isStationManager() || !app.canAccessStationBusiness()) return
    wx.navigateTo({ url: '/pages/station-mgmt/station-info/index' })
  },

  onOpenTaskStat(e) {
    const app = getApp(), g = app.globalData || {}, u = g.userInfo || {}, tab = e.currentTarget.dataset.tab
    if (this._statNavigation || !this.data.isLogin || this.data.isManager || !app.canAccessStationBusiness() || !['delivering', 'completed'].includes(tab)) return
    const intent = { tab, generation: app._loginGeneration || 0, identity: JSON.stringify([!!g.isLogin, u.staffId, u.role, u.stationId, u.bindStatus]) }
    g.mineDeliveryTabIntent = intent
    this._statNavigation = true
    wx.switchTab({ url: '/pages/home/index', fail: () => { if (g.mineDeliveryTabIntent === intent) delete g.mineDeliveryTabIntent; wx.showToast({ title: '暂时无法打开配送列表', icon: 'none' }) }, complete: () => { this._statNavigation = false } })
  },

  onBarrelRecords() {
    wx.navigateTo({ url: '/pages/barrel-records/index' })
  },

  /** 我的工资：员工自助只读页（配送员与自己也在送水的站长都能看，身份由服务端从登录态取） */
  onMyEarnings() {
    wx.navigateTo({ url: '/pages/my-earnings/index' })
  },

  onEditProfile() {
    wx.navigateTo({ url: '/pages/mine/edit' })
  },

  onMyProblemReceipts(e) {
    const handover = !this.data.isManager && e && e.currentTarget.dataset.view === 'handover'
    wx.navigateTo({ url: '/pages/my-problem-receipts/index' + (handover ? '?view=handover' : '') })
  },

  onHistory() {
    wx.navigateTo({ url: '/pages/history/index' })
  },

  onTransfer() {
    wx.navigateTo({ url: '/pages/transfer/index' })
  },

  onReport() {
    wx.navigateTo({ url: '/pages/report/index' })
  },


  onSettings() {
    wx.navigateTo({ url: '/pages/settings/index' })
  },

  // 配送员申请解绑(需站长审批通过后 station_id=NULL)
  onApplyUnbind() {
    showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
      title: '申请解绑',
      content: '确认向站长提交解绑申请？站长确认前仍可正常配送；确认后将进入未绑定状态。',
      confirmText: '提交申请',
      success: async (res) => {
        if (!res.confirm) return
        try {
          await post(API.BIND_UNBIND_REQUEST)
          wx.showToast({ title: '已提交申请', icon: 'success' })
          const app = getApp()
          const userInfo = (app.globalData && app.globalData.userInfo) || {}
          app.setLoginState({
            accessToken: app.globalData.accessToken,
            refreshToken: app.globalData.refreshToken,
            ...userInfo,
            bindStatus: BINDING_STATUS.PENDING_UNBIND
          })
          this.checkLogin()
        } catch (e) {
          wx.showToast({ title: e.message || '操作失败', icon: 'none' })
        }
      }
    })
  },

  // 配送员撤回解绑申请: V1 不提供撤回入口，等待站长确认即可。
  onWithdrawUnbind() {
    wx.showToast({ title: '请联系站长处理', icon: 'none' })
  },

  // 站长切换标签
  onMgmtTabSwitch(e) {
    this.setData({ mgmtActiveTab: Number(e.currentTarget.dataset.tab || 0) })
  },

  /**
   * 「员工」区块展开 / 收起（[2026-09-26 Wave1 轨道 G]）。
   *
   * ⚠️ 收起**只是折叠渲染**，不改任何数据、不重新请求：解除、同意、拒绝这些有副作用的动作
   * 在展开后照旧原地可点（本卡的要求是"收起来时仍可达、仍能审批"）。
   * `_staffTouched` 一置位，loadBindApplications 就不再自动展开（尊重要收起来的用户）。
   */
  onToggleStaff() {
    this._staffTouched = true
    this.setData({ staffExpanded: !this.data.staffExpanded })
  },

  // 站长单方解除配送员
  async onRemoveStaff(e) {
    const id = e.currentTarget.dataset.id
    const list = this.data.staffList
    showBusinessModal({ cancelColor: '#637083',
      title: '解除配送员',
      content: '解除后，该配送员将不再绑定本站。确认解除？',
      confirmColor: '#BD3328',
      confirmText: '解除',
      success: async (res) => {
        if (!res.confirm) return
        const idx = list.findIndex(x => x.id === id || x.staffId === id)
        if (idx >= 0) {
          list[idx]._loading = true
          this.setData({ staffList: [...list] })
        }
        try {
          await post(API.MANAGER_BIND_RELEASE, { staffId: id })
          wx.showToast({ title: '已解除', icon: 'success' })
          this.loadStaffList()
        } catch (e) {
          if (idx >= 0) {
            list[idx]._loading = false
            this.setData({ staffList: [...list] })
          }
          wx.showToast({ title: e.message || '操作失败', icon: 'none' })
        }
      }
    })
  },

  // 站长同意申请
  // [2026-09-16 修复] 绑定申请(type=1)与解绑申请(type=2)共用同一张待审批列表，
  // 但后端是两个端点：/approve 对 type!=1 直接报「这不是绑定申请」，解绑会永远悬挂。
  async onApproveBind(e) {
    const id = e.currentTarget.dataset.id
    const apps = this.data.bindApplications
    const idx = apps.findIndex(a => a.id === id || a.applyId === id)
    if (idx >= 0) { apps[idx]._loading = true; this.setData({ bindApplications: [...apps] }) }
    const isUnbind = idx >= 0 && Number(apps[idx].type) === 2
    try {
      await post(isUnbind ? API.MANAGER_BIND_UNBIND_CONFIRM : API.MANAGER_BIND_APPROVE, { applicationId: id })
      wx.showToast({ title: isUnbind ? '已同意解绑' : '已同意绑定', icon: 'success' })
      this.loadBindApplications()
      this.loadStaffList()
    } catch (e) {
      if (idx >= 0) { apps[idx]._loading = false; this.setData({ bindApplications: [...apps] }) }
      wx.showToast({ title: e.message || '操作失败', icon: 'none' })
    }
  },

  // 站长拒绝申请（同 onApproveBind，解绑申请须走 /unbind-reject）
  async onRejectBind(e) {
    const id = e.currentTarget.dataset.id
    const apps = this.data.bindApplications
    const idx = apps.findIndex(a => a.id === id || a.applyId === id)
    if (idx >= 0) { apps[idx]._loading = true; this.setData({ bindApplications: [...apps] }) }
    const isUnbind = idx >= 0 && Number(apps[idx].type) === 2
    try {
      await post(isUnbind ? API.MANAGER_BIND_UNBIND_REJECT : API.MANAGER_BIND_REJECT, { applicationId: id })
      wx.showToast({ title: isUnbind ? '已拒绝解绑' : '已拒绝绑定', icon: 'success' })
      this.loadBindApplications()
    } catch (e) {
      if (idx >= 0) { apps[idx]._loading = false; this.setData({ bindApplications: [...apps] }) }
      wx.showToast({ title: e.message || '操作失败', icon: 'none' })
    }
  },

  onLogout() {
    showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '退出登录',
      title: '退出登录',
      content: '确定要退出登录吗？',
      success: (res) => {
        if (res.confirm) {
          const app = getApp()
          app.logout()
          // 折叠态与"手动收过"的标记一起复位：换个人登录时不该继承上一个人的选择
          this._staffTouched = false
          this.setData({
            isLogin: false,
            userInfo: null,
            todayStats: {}, statsLoading: false, statsError: '', statsReady: false,
            todayProfit: null, managerStatsLoading: false, managerStatsError: '',
            risk: { barrelExceptionCount: 0, owedCustomerCount: 0 },
            stationInfo: null,
            staffList: [], staffReadReady: false, staffReadError: '', staffReadLoading: false,
            bindApplications: [], applicationsReadReady: false, applicationsReadError: '', applicationsReadLoading: false,
            staffExpanded: false
          })
          wx.showToast({ title: '已退出登录', icon: 'success' })
        }
      }
    })
  }
})
