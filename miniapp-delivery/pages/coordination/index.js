const { colleaguePicker, colleagueLabels } = require('../../utils/colleague-picker')
const { showBusinessModal } = require('../../utils/business-dialog')
const { employeeCustomerNotePreview } = require('../../utils/customer-note')
const { get, post } = require('../../utils/request')
const { API } = require('../../config/api')
const navigation = require('../../utils/navigation')
const { guideSteps, guideStorageKey } = require('../../utils/manager-guide')
const { orderSummary } = require('../../utils/order-item-view')
const { isProductPhoto } = require('../../utils/product-photo-presets')
const { getEnterpriseApplies } = require('../../api/station-mgmt')
// 自绘底栏（tabBar.custom=true）：本页是 tab 页，onShow 必须同步一次 —— 各页组件实例独立，
// 不调就会出现"切过来了高亮还在别的页签"，而且角色是登录后才确定的（见 utils/tabbar.js）
const { syncTabBar } = require('../../utils/tabbar')
// directedReturn 必须在这里 import：本页的「退回原水站」按钮调的就是它
// （后端 javadoc 里叫「调解退回」），
// 漏了 import 会让 onMediateReturn 抛 ReferenceError —— 点击**静默无反应**（AGENTS §6）。
const { getStaffList, getPoolOrders, claimPoolOrder, getDispatchTracking, cancelDispatch, priceByListed, directedReturn, approveDirectedReturn, rejectDirectedReturn, getDirectedIncoming, approveStaffReturn, rejectStaffReturn, cancelTransferOrder, getPendingApprovals, approveCancelRequest, rejectCancelRequest } = require('../../api/delivery')
// 自绘导航栏 + 水站营业状态胶囊（本页 navigationStyle=custom）：与「配送」页共用一份实现
// —— 结构与样式见 templates/station-navbar.wxml、styles/station-navbar.wxss
const stationNavbar = require('../../behaviors/stationNavbar')

// 转单中标记：站间转单 vs 配送员转单（退回站长/转让/重分配）
const DIRECTED_MARK = '[指定退回待确认]'
const STAFF_MARKS = ['[退回站长]', '[转让]', '[重分配]']

function pendingOrderAgeText(createTime, now) {
  if (typeof createTime !== 'string' || !createTime) return ''
  // 订单创建时间是北京时间的 ISO LocalDateTime。带时区的值直接采用其时区。
  const createdAt = Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/i.test(createTime) ? createTime : `${createTime}+08:00`)
  if (!Number.isFinite(createdAt) || createdAt > now) return ''
  const minutes = Math.floor((now - createdAt) / 60000)
  if (minutes === 0) return '已下单不足 1 分钟'
  const hours = Math.floor(minutes / 60)
  const remainder = minutes % 60
  const parts = []
  if (hours) parts.push(`${hours} 小时`)
  if (remainder) parts.push(`${remainder} 分钟`)
  return `已下单 ${parts.join(' ')}`
}

// 待办汇总：路径常量已并入 config/api.js（MANAGER_PENDING_SUMMARY）—— [2026-09-19]
// 原来说"config/api.js 被另一个工作流（商品图片库）占着"才写在这里，那个工作流早已合并，
// 现在「我的」页也要调同一个端点，再留一份副本就是同一条路径的两个定义。
// 口径：从 todo-summary 换成 pending-summary，后者带 level（P0/P1/P2）并覆盖
// "别人递过来的申请"（待分配/转单/取消/退桶/绑定申请…）。todo-summary 仍被保留在后端
// （它的 4 项与本站点部分重叠，桶异常那一项两边刻意用同一个服务方法保证一致）。
const PENDING_SUMMARY = API.MANAGER_PENDING_SUMMARY
const { BUSINESS_PENDING_ROUTES, isPendingSummaryComplete, isReminderEnabled } = require('../../utils/pending-reminder')

/** 待办缓存绑定登录周期与本站身份；普通令牌续期不改变责任范围。 */
function todoScope() {
  const app = getApp(), data = app.globalData || {}, user = data.userInfo || {}
  const role = String(user.role || '').toUpperCase()
  const allowed = !!(data.isLogin && user.stationId && (role === 'STATION_MANAGER' || role === 'MANAGER')
    && (!app.canAccessStationBusiness || app.canAccessStationBusiness()))
  return { app, allowed, key: JSON.stringify([app._loginGeneration || 0, !!data.isLogin,
    user.staffId, role, user.stationId, user.bindStatus, allowed]) }
}

/** 跨站外派风险查询（后端路由 /api/delivery/orders/{id}/cross-station-risk）。 */
const crossStationRiskUrl = (id) => `/api/delivery/orders/${id}/cross-station-risk`

/**
 * 取「跨站外派风险」提示 —— **文案与判据都来自后端**，前端只负责原样展示。
 *
 * 后端口径：涉押金/桶权益的单返回 riskNote（含出路：建议直接拒单 / 如确需外派只能定向外派
 * 并由双方确认）；不涉风险的普通单返回 null。
 * 前端**绝不自己判断"这单算不算涉押金"**（那就是把后端规则抄成第二份，本仓"计价双轨"的同款形状）。
 *
 * ⚠️ `crossStation` 与 `riskNote` **不是一回事**（2026-09-27 产品裁定）：riskNote 只说"涉不涉押金"，
 * 而**本站单从来不需要确认**（后端 assignToStaff 的 risky = 跨站 && 涉押金）。
 * 早先拿 `note` 当"要不要弹框"的判据 ⇒ 站内部分配也弹一次押金提醒（纯摩擦）。
 * 这里只透传事实，**要不要弹由调用方按本次操作声明**（见 _confirmRisk 的 intent）。
 *
 * 拿不到就算了：不阻断提交，后端会按同一判据拦下并把同一段文案回给用户（仍是后端下发的文案）。
 */
async function fetchCrossStationRisk(orderId) {
  try {
    const res = await get(crossStationRiskUrl(orderId))
    const d = res && res.data
    if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('风险提示不完整')
    return {
      risky: !!d.depositBarrelRisk,
      note: d.riskNote || '',
      // 归属站不是当前站（后端算的事实）。老版本后端没这个字段时回落到 true ——
      // 保守（宁可多弹一次），也不会把该确认的跨站单静默放过去。
      crossStation: d.crossStation === undefined ? true : !!d.crossStation
    }
  } catch (err) {
    // 2026-10-28：原来把读取失败当作无风险，用户无法区分未知与已核实。
    console.warn('[cross-station-risk] 未取得风险提示:', err && err.message)
    return { unavailable: true }
  }
}

/**
 * 给「抢单池 / 指定外派」的订单补三个**纯展示**字段（金额与去向全部由后端下发）：
 *
 * 1. `deliveryFeeText` / `floorFeeText` / `totalAmountText` —— 金额文本。**只做定长格式化，
 *    不做任何算术**：配送费与楼层费是"下单那一刻按归属站站级配置算出来、快照进 orders 的"，
 *    在旁边再减一次/加一次，迟早会与订单详情页显示成两个数（本仓"计价双轨"事故的形状）。
 * 2. `hasFeeDetail` —— 有没有单独的配送费/楼层费（都为 0 时整块不显示）。
 * 3. `settleNote` / `feeStationName` —— 原样透传后端文案，**前端绝不自己编**
 *    「钱归你」这类口径句子（AGENTS §6：口径文案只有一个来源，就是后端）。
 * 4. `crossStationRiskNote`（后端只在抢单池下发；其它列表在提交前用
 *    `_confirmRisk` 现取）—— 同样是原样透传，本函数**不做任何判断**，`...o` 带过去即可。
 *
 * ⚠️ 必须做空值兜底：这两个页签的数据来自两个不同端点（抢单池返回 Map、指定外派返回实体），
 * 老版本后端没有这些字段时页面要照旧能看，不能显示成 ¥undefined。
 */
function feeView(o) {
  const money = (v) => (v === null || v === undefined || v === '' ? '' : Number(v).toFixed(2))
  const has = (v) => Number(v) > 0
  return {
    ...o,
    deliveryFeeText: money(o.deliveryFee),
    floorFeeText: money(o.floorFee),
    totalAmountText: money(o.totalAmount),
    hasFeeDetail: has(o.deliveryFee) || has(o.floorFee)
  }
}

/**
 * 给订单卡补「商品」一行的文案（`goodsText`）—— [2026-09-26] 后端新增逐明细摘要投影。
 *
 * 三个判据（改这里之前逐条确认）：
 *  1. **`itemSummary` 有值就用它**（后端按 `order_item` 逐行拼：`纯净水 3桶，矿泉水 1瓶`，
 *     单位由 `product.category` 决定 —— 1 桶装水 / 2 瓶装水 / 3 饮水器，与 `util/BarrelScope` 同源）。
 *     ⚠️ 目前**只有 `GET /api/delivery/orders/station-pending` 与配送员「待接单」这两个端点下发**它，
 *     抢单池 / 外派追踪 / 转单 / 待审批这几张列表是 **null**（见 `Orders#itemSummary` 的 javadoc）。
 *  2. **`itemSummary` 为 null 时只报第一个商品名**，数量**绝不**再拿 `quantity` 乘「桶」：
 *     `quantity` 是**全单总件数**（含瓶装水 / 饮水器），混合单会显示成「纯净水 × 4桶」——
 *     那是错的（3 桶水 + 1 瓶水的 quantity 也是 4）。这就是本函数存在的唯一理由。
 *  3. `deliveryBucketQty`（配送桶数，`orders` 的真实列）**有值才**敢写「等 N 桶」；
 *     它由完成配送时写入，未配送的单是空的 —— 空就只显示商品名，不编数量。
 *
 * ⚠️ 这是纯展示映射，不做任何请求、不改变任何列表的取数口径。
 */
function goodsView(o) {
  const summary = orderSummary(o, '—')
  return {
    ...o,
    customerNotePreview: employeeCustomerNotePreview(o),
    goodsText: summary.meta ? summary.text + ' ' + summary.meta : summary.text
  }
}

/**
 * 给「待分配」订单补**客户信用标** —— 站长一眼看出"这单的客户欠不欠钱"。
 *
 * 三个字段全部由后端下发（`DeliveryConsoleServiceImpl.attachCustomerRisk` → `CustomerRiskService`）：
 *   · `customerRiskLevel`      NORMAL 正常 / WATCH 关注 / ALERT 预警 / FREEZE 冻结
 *   · `customerRiskLevelText`  中文（正常 / 关注 / 预警 / 冻结）
 *   · `customerRiskNote`       整句话，如"有 ¥320.00 挂账，都在账期内"
 *
 * ⚠️ 前端**不判断"这算不算欠钱"、也不自己拼那句话**（判据与文案都只有后端一份）。
 * 这里只做两件纯展示的事：
 *   ① 等级代号 → 一个 CSS 类。**颜色是"呈现"、不是口径**：红 = 预警/冻结，
 *      黄 = 关注，其余（含将来新增的等级）走中性灰 —— 认不出来就别乱标红，也别静默不显示。
 *   ② NORMAL 不标：后端文档化的默认等级就是"没有未结欠款"，每行都挂一个「正常」是噪音。
 * ⚠️ 文案缺失时**什么都不标**（老版本后端没有这几个字段，页面要照旧能看），
 * 绝不把 `ALERT` 这种代号直接甩给站长看。
 */
function riskView(o) {
  const level = String(o.customerRiskLevel || '').toUpperCase()
  const text = o.customerRiskLevelText || ''
  const cls = (level === 'ALERT' || level === 'FREEZE') ? 'risk-danger'
    : (level === 'WATCH' ? 'risk-warn' : 'risk-plain')
  return {
    ...o,
    showRisk: !!text && level !== 'NORMAL',
    riskText: text,
    riskNote: o.customerRiskNote || '',
    riskClass: cls
  }
}

const appearance = require('../../utils/spring-appearance')

Page({
  ...colleaguePicker,
  behaviors: [stationNavbar],

  data: {
    colleaguePickerOpen: false,
    colleagueNames: [],
    colleaguePickerTitle: '',
    pendingPhotoErrors: {},
    v2SceneFailed: false, v2EmptyImageFailed: false, v2TodoExpanded: false,
    isManager: false,
    canOpenWorkbench: false,
    activeTab: 'pending',
    dispatchFocusId: '',
    dispatchFocusMessage: '',
    // 「审批」大页签内的子页签：customer 客户发起 / station 站内（配送员）发起
    approvalTab: 'customer',
    // 站长按操作方向找任务：待分配、审批、接单（公开/指定）、本站外派。
    tabs: [
      { key: 'pending', label: '待分配', count: 0 },
      { key: 'approval', label: '审批', count: 0 },
      { key: 'pool', label: '接单', count: 0 },
      // 角标由 loadAllData 算好；入站任务只计入接单。
      { key: 'dispatch', label: '外派', count: 0 }
    ],
    // 外派两个子页签只收本站派出的订单；指定给本站的任务放在接单。
    dispatchTab: 'pool',
    acceptTab: 'pool',
    showGuide: false,
    guideContinue: false,
    guideStep: 0,
    guideSteps,
    modalBottomInset: 0,
    lists: {
      pending: [],
      pool: [],
      directedIncoming: [],
      directedAccepted: [],
      // 本站外派出去的单，按**后端下发**的 dispatchKind 分成两份（前端不解析 specialNote）
      dispatchPool: [],
      // 指定外派只收本站派出，入站任务独立放在 directedIncoming / directedAccepted
      dispatchDirected: [],
      // 待审批申请：客户发起（取消申请）/ 站内发起（退回站长、转让、重分配、取消申请）
      approvalCustomer: [],
      approvalStation: []
    },
    // 外派子页签的角标（在 js 里算好：wxml 里不做加法，也别让它读到 undefined.length）
    dispatchCount: { pool: 0, directed: 0 },
    staffList: [],
    showAssignModal: false,
    currentOrderId: null,
    assignAddress: '',
    // ===== 失败标记（[2026-09-20 真机联调]）=====
    // loadError：本页**部分**数据没加载出来时的页面提示（空串 = 全部正常）。
    // staffListError：配送员名单没加载出来的原因（空串 = 加载成功）。
    // ⚠️ 后者是本页最容易骗人的地方：staffList 为空既可能是"本站真的没有配送员"，
    // 也可能是"接口失败"—— 原来两者都渲染成「暂无配送员，请先添加配送员」（见 onClaimPool），
    // 站长会真的去建员工，而问题在网络（AGENTS §8.22 / §8.17）。
    loadError: '', sectionRead: {}, queuesLoading: false,
    staffListError: '',
    staffListLoading: false,
    // 「其他待处理」视图模型（只含不在本页页签里的项），由 loadTodo() 组装
    todo: null,
    todoLoading: false,
    todoError: '',
    enterpriseApprovalCount: null,
    enterpriseApprovalError: false,
    assetClaimApprovalCount: null,
    workbenchPendingDot: false,
    returnStagesAvailable: false
  },

  /**
   * 「其他待处理」**收录哪些 key** —— 这是首页顶部唯一需要维护的清单。
   *
   * 订单类队列由各自页签报数；这里展示有待办的管理事项，并补充企业身份、
   * 退桶申请和历史资产认领的直达提醒。新增事项时同时登记办理路由。
   */
  TODO_KEYS: [
    'barrelReturn', 'returnHandover', 'assetClaim', 'overdueReceivable', 'pendingPayment', 'staffBinding', 'enterpriseApply',
    'refundDispute', 'draftPayroll', 'costNotFilled', 'barrelException',
    // [2026-09-28] 站间未结清（v67）：落点是「水站管理 → 收款与工资 → 站间结算」。
    'interStationUnsettled',
    ...Object.keys(BUSINESS_PENDING_ROUTES)
  ],

  /**
   * 待办项 key → 页面。key 是服务端给的稳定标识，label 由服务端下发；
   * **这里只做路由**（后端不认识小程序路径），所以它不是"前端自带映射表"。
   */
  TODO_ROUTES: {
    ...BUSINESS_PENDING_ROUTES,
    overdueReceivable: '/pages/station-mgmt/receivables/index?overdue=1',
    pendingPayment: '/pages/station-mgmt/payments/index',
    refundDispute: '/pages/station-mgmt/customer-feedback/index',
    // [2026-09-27 走查 M03 修] 带 `?tab=apply` 直达「绑定申请」页签。
    // 原来只传页面路径 ⇒ 落在员工名单（staff/index.js 默认 activeTab='staff'），
    // 站长点"有 N 条绑定申请"却看不到那 N 条，还得自己找页签切过去。
    // ⚠️ 页签参数名/取值由 staff 页 onLoad 解析（见其注释），改一处必须改两处。
    staffBinding: '/pages/station-mgmt/staff/index?tab=apply',
    enterpriseApply: '/pages/station-mgmt/customers/index?tab=enterprise-review',
    barrelReturn: '/pages/station-mgmt/barrel-return/index',
    returnHandover: '/pages/station-mgmt/barrel-return/index?scope=HANDOVER',
    assetClaim: '/pages/station-mgmt/asset-claims/index',
    draftPayroll: '/pages/station-mgmt/payroll/index?drafts=1',
    costNotFilled: '/pages/station-mgmt/gross-profit/index',
    barrelException: '/pages/station-mgmt/exceptions/index?pending=1',
    // 处理留痕（原「运营告警」页，2026-09-19 并入「异常订单」页的页签 2）
    operationAlert: '/pages/station-mgmt/exceptions/index?tab=alerts',
    // [2026-09-28] 站间结算是**非 tabBar 页**，`navigateTo` 跳得到（这正是它能做成待办项的
    // 前提 —— 外派久未接单那条因为动作在首页(tabBar)而只能贴在列表行上，见 PendingItem 注释）。
    interStationUnsettled: '/pages/station-mgmt/inter-station/index'
  },

  /**
   * 拉待办汇总，两件事：① 组装「其他待处理」卡；② 刷新首页 tab 红点。
   *
   * 2026-10-02：原来失败只留日志，站长会漏掉资金/交接责任；现在保留同一身份/水站的旧卡并标为未核对，
   * 给重试入口，成功读取后再替换。红点仍只认完整响应中的 P0。
   */
  async loadTodo() {
    const scope = this.syncTodoScope()
    if (!scope.allowed || this._todoHidden) return
    const seq = this._todoSeq = (this._todoSeq || 0) + 1
    const current = () => {
      const active = todoScope()
      return seq === this._todoSeq && !this._todoHidden && active.app === scope.app && active.key === scope.key
    }
    this.setData({ todoLoading: true })
    if (this.data.workbenchPendingDot && !isReminderEnabled()) this.setData({ workbenchPendingDot: false })
    try {
      const res = await get(PENDING_SUMMARY)
      if (!current()) return
      if (!res || res.code !== 0) {
        throw new Error('待办未能核对，请重试')
      }
      const d = res.data
      if (!this.isTodoSummaryComplete(d)) throw new Error('待办未能核对，请重试')
      const enterprise = d.items.find(item => item.key === 'enterpriseApply')
      const assetClaim = d.items.find(item => item.key === 'assetClaim')
      const assetClaimApprovalCount = assetClaim ? assetClaim.count : null
      const workbenchPendingDot = isReminderEnabled() && d.items.some(item =>
        (item.key === 'barrelReturn' || item.key === 'returnHandover' || item.key === 'assetClaim') && item.count > 0)
      // 已部署的旧汇总可能在功能关闭后仍数到历史申请。正数用实际审核清单核对。
      let enterpriseCount = 0
      this.setData({ todo: this.decorateTodo(d, 0), todoError: '', enterpriseApprovalError: false,
        assetClaimApprovalCount, workbenchPendingDot, returnStagesAvailable: d.items.some(item => item.key === 'returnHandover'),
        enterpriseApprovalCount: enterprise && enterprise.count > 0 ? null : 0 })
      if (enterprise && enterprise.count > 0) {
        try {
          const pending = await getEnterpriseApplies()
          if (!pending || pending.code !== 0 || !Array.isArray(pending.data)) throw new Error('待审申请未能核对')
          enterpriseCount = pending.data.length
        } catch (err) { enterpriseCount = null }
      }
      if (!current()) return
      this.setData({ todo: this.decorateTodo(d, enterpriseCount), enterpriseApprovalCount: enterpriseCount,
        enterpriseApprovalError: enterpriseCount === null })
      // 红点判据（P0 且非零）由 utils/pending-reminder 统一持有，页面不自己判断。
      // ⚠️ 红点看的是全部 P0（含被本卡剔除的项），不能只用 todo.items 推。
      require('../../utils/pending-reminder').applyRedDot(d)
    } catch (err) {
      if (current()) this.setData({ todoError: '待办未能核对，请重试；已有数字是上次读取的结果' })
    } finally {
      if (seq === this._todoSeq) {
        this.syncTodoScope()
        this.setData({ todoLoading: false })
      }
    }
  },
  /** 2026-10-21：只保留同一身份/水站的旧数，换范围后的读取失败曾继续展示前站退款与交接金额。 */
  syncTodoScope() {
    const scope = todoScope()
    if (this._todoOwner !== scope.app || this._todoScope !== scope.key) {
      this._todoSeq = (this._todoSeq || 0) + 1
      this._todoOwner = scope.app
      this._todoScope = scope.key
      this.setData({ todo: null, todoError: '', todoLoading: false,
        enterpriseApprovalCount: null, enterpriseApprovalError: false,
        assetClaimApprovalCount: null, workbenchPendingDot: false, returnStagesAvailable: false })
    }
    return scope
  },
  /** 离页只中止本页结果写入，不取消已发出的只读请求。 */
  stopTodoRead(clear) {
    this._todoHidden = true
    this._todoSeq = (this._todoSeq || 0) + 1
    this.setData(clear ? { todo: null, todoError: '', todoLoading: false,
      enterpriseApprovalCount: null, enterpriseApprovalError: false,
      assetClaimApprovalCount: null, workbenchPendingDot: false, returnStagesAvailable: false } : { todoLoading: false })
  },
  onRetryTodo() { return this.loadTodo() },
  onToggleV2Todo() { this.setData({ v2TodoExpanded: !this.data.v2TodoExpanded }) },
  onV2SceneError() { this.setData({ v2SceneFailed: true }) },
  onV2EmptyImageError() { this.setData({ v2EmptyImageFailed: true }) },

  /**
   * [2026-10-02 F-76/B1] 原来只验数组、只认 complete=false；旧目录缺六个新键、
   * 或未核对项会被 decorateTodo 跳过，卡片随即隐藏，错报为没有待办。
   * 必须逐项确认协议及本批必需键；B2 后与应用红点共用工具校验，避免入口漂移。
   */
  isTodoSummaryComplete(d) {
    return isPendingSummaryComplete(d)
  },

  /**
   * 待办数据 → 「其他待处理」视图模型。
   *
   * ⚠️ 只收 {@link #TODO_KEYS} 里的项 —— 其余项由 tab 角标负责，不在这里重复。
   * 金额格式化放在这里做（wxml 不能调方法）。
   *
   * [2026-09-27 走查 M02 修] **零计数不再占位**：全为零时整张卡不渲染（wxml 的
   * `todo.items.length` 判据不变），有可处理事项时才露出、并按业务紧急度排前面。
   * 原来零值常驻把「待分配」压到半屏以下（截图 04 / 06）——
   * 站长打开首页问的是"今天要给谁派水"，先看到的却是一堆 0。
   *
   * 三条不能改坏的边界（改这里之前逐条确认）：
   *   ① P0 红点算完整 payload 的 p0Total；2026-10-02 缺货责任可在本卡显示 P0，
   *      既有页签的 P0 也继续计入，不能只用 todo.items 推红点。
   *   ② **功能没被删**：完整功能目录「水站管理」是常驻入口（wxml 里在任何 wx:if 之外），
   *      零值时照样进得去每一项；本卡只是"提醒区"，不是"功能清单"；
   *   ③ 失败/未就绪的计数不能当零；loadTodo 显示未核对提示，只保留同一身份/水站的上次卡。
   *
   * 按服务端实际下发的级别展示，同级沿用返回顺序。
   */
  decorateTodo(d, enterpriseCount) {
    const priority = { P0: 0, P1: 1, P2: 2 }
    const rank = level => Object.prototype.hasOwnProperty.call(priority, level) ? priority[level] : 3
    const items = []
    ;(d.items || []).forEach(it => {
      if (!it || !this.TODO_KEYS.includes(it.key) || it.available === false || it.count == null) return
      const count = it.key === 'enterpriseApply' && enterpriseCount !== undefined ? enterpriseCount : Number(it.count) || 0
      // [M02] 零值不展示：它除了一格"0"没有任何可处理事项
      if (count <= 0) return
      items.push(Object.assign({}, it, {
        count,
        amountText: (it.amount === null || it.amount === undefined) ? '' : Number(it.amount).toFixed(2),
        hasCount: count > 0
      }))
    })
    return { items: items.sort((a, b) => rank(a.level) - rank(b.level)) }
  },

  onTodoTap(e) {
    const key = e.currentTarget.dataset.key
    if (key === 'enterpriseApply') return this.onOpenEnterpriseReview()
    if (key === 'assetClaim') return this.onOpenAssetClaimReview()
    const url = this.TODO_ROUTES[key]
    if (!url) {
      // 服务端加了新的待办项而这里还没接页面：出声，不要静默无反应
      wx.showToast({ title: '该待办暂时无法打开', icon: 'none' })
      return
    }
    wx.navigateTo({ url: key === 'barrelReturn' && this.data.returnStagesAvailable ? url + '?scope=REVIEW' : url })
  },

  onOpenEnterpriseReview() {
    const scope = todoScope()
    if (scope.allowed && !this._todoHidden && scope.app === this._todoOwner
      && scope.key === this._todoScope && this.data.enterpriseApprovalCount > 0) {
      wx.navigateTo({ url: this.TODO_ROUTES.enterpriseApply })
    }
  },

  onOpenAssetClaimReview() {
    const scope = todoScope()
    if (scope.allowed && !this._todoHidden && scope.app === this._todoOwner && scope.key === this._todoScope) {
      navigation.open(this.TODO_ROUTES.assetClaim, { owner: this })
    }
  },

  checkRole() {
    const app = getApp()
    const userInfo = app.globalData.userInfo || {}
    const role = userInfo.role || ''
    const isManager = role === 'STATION_MANAGER' || role === 'manager'
    this.setData({ isManager, canOpenWorkbench: todoScope().allowed })
    return isManager
  },

  /**
   * 提交前的「风险提示 → 用户确认」两步（产品要求：押金/桶权益风险文案由后端出，
   * 跨站外派**双方都特别提醒后同意**才提交）。
   *
   * ⚠️ **弹不弹由「本次操作」+「后端下发的事实」一起决定，不看 `note` 有没有值**
   * （2026-09-27 产品裁定：「涉及押金的提醒，只在外派时提醒就好，内部分配不需要提醒」）：
   *   · intent='outsource'（本站主动把单外派出去）⇒ 涉押金就提醒；
   *   · intent='assign'（本站受理并派给自己人）⇒ **只在这单其实是别站的时候才提醒**
   *     （对应后端 assignToStaff 的闸门 `跨站 && 涉押金`；本站单 risky 恒 false，从不要求确认）。
   * 早先按 `note` 弹框，站内部分配会白弹一次押金提醒；而现在真正需要确认的跨站单
   * 与不需要确认的本站单**长得一样**，前端只能靠后端下发的事实，不能自己猜。
   *
   * @param {string} intent 'assign' | 'outsource'
   *
   * ⚠️ **confirmText 必须 ≤ 4 个字符**（2026-09-27 实测事故）：微信 `wx.showModal` 的
   * confirmText / cancelText 超过 4 字时**既不弹窗、也不走 fail 回调** —— 本方法等的是一个
   * 永不 resolve 的 Promise，于是调用方（点配送员 / 抢单 / 外派）**点击后毫无反应**，
   * 连一句"分配失败"的 toast 都不会出现。当时「分配」传的是 6 个字的 `'已确认，分配'`。
   * 这里按上限硬截断：文案短一点，总比"点了没反应"可诊断。**别把这段护栏删掉。**
   * （同一约束的静态扫描见 tests/js/modal-copy-limit.test.js；
   * 真流程用例见 tests/js/coordination-assign-flow.test.js。）
   *
   * @returns {{ok: boolean, acknowledged: boolean}} ok=false 表示用户点了取消，
   *          调用方必须直接返回、**不要提交**；acknowledged=true 表示本次提交要带
   *          riskAcknowledged=true（后端只对涉押金/桶权益的**跨站**单校验这个字段，
   *          本站单不看不加摩擦）。
   */
  async _confirmRisk(orderId, confirmText, intent) {
    const risk = await fetchCrossStationRisk(orderId)
    if (risk.unavailable) {
      const result = await new Promise(resolve => showBusinessModal({
        title: '风险提示未读取', content: '押金和桶的交接信息暂未读到，提交时将再次核对。',
        confirmText: '继续', cancelText: '取消', success: resolve, fail: () => resolve({ confirm: false })
      }))
      return { ok: !!(result && result.confirm), acknowledged: false }
    }
    const needConfirm = risk.note && (intent === 'assign' ? risk.crossStation : true)
    if (!needConfirm) return { ok: true, acknowledged: false }
    const MAX_MODAL_BTN = 4
    let confirmLabel = confirmText || '确认'
    if ([...confirmLabel].length > MAX_MODAL_BTN) {
      console.warn('[coordination] showModal 的 confirmText「' + confirmLabel
        + '」超过平台上限 ' + MAX_MODAL_BTN + ' 字，已截断 —— 超长时微信既不弹窗也不报错')
      confirmLabel = [...confirmLabel].slice(0, MAX_MODAL_BTN).join('')
    }
    const res = await new Promise((resolve) => {
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
        title: '确认押金与桶交接',
        content: risk.note,
        confirmText: confirmLabel,
        cancelText: '取消',
        success: resolve,
        fail: () => resolve({ confirm: false })
      })
    })
    return { ok: !!(res && res.confirm), acknowledged: true }
  },

  /** 无权限兜底卡片的「返回配送页」按钮
   *  coordination 本身是 tabBar 页，回到另一个 tabBar 页必须用 switchTab
   *  （navigateBack 对 tabBar 页不可靠）。原先 wxml 绑了此方法但 js 未定义 →
   *  点了没反应，配送员会被卡在「您无权限」页出不去。 */
  onGoBack() {
    navigation.open('/pages/home/index', { owner: this })
  },

  onLoad() {
    // 自绘导航栏尺寸（状态胶囊要贴着「首页」字样左边，尺寸先算好再渲染，避免闪一下）
    // 实现与「配送」页共用，见 behaviors/stationNavbar.js
    this.initNavMetrics()
    if (!this.checkRole()) {
      navigation.open('/pages/home/index', { owner: this })
      return
    }
    wx.setNavigationBarTitle({ title: '首页' })
  },

  onShow() {
    this._dispatchPageActive = true
    appearance.show(this, { darkNavColor: '#17202e' })
    navigation.show(this)
    this._todoHidden = false
    const scope = this.syncTodoScope()
    const app = getApp()
    const user = app.globalData.userInfo || {}
    if (this._guideOwner && this._guideOwner !== guideStorageKey(user)) {
      this._guideOwner = this._guideOpened = ''
      this._guideFromStatus = ''
      this.setData({ showGuide: false, guideContinue: false, guideStep: 0, stationPanelShow: false })
    }
    const intent = app.globalData.orderDispatchIntent
    delete app.globalData.orderDispatchIntent
    if (this._staffReturn) {
      if (scope.allowed && this._staffReturn.scope === scope.key && !intent) this._staffReturn.returned = true
      else this._staffReturn = null
    }
    // 2026-11-10：tab 跳转不能带查询参数。只接收同一登录、同一水站的一次定位请求。
    this._dispatchFocus = scope.allowed && intent && intent.expiresAt >= Date.now()
      && intent.generation === (app._loginGeneration || 0)
      && intent.staffId === user.staffId && intent.stationId === user.stationId
      && ['pending', 'dispatch'].includes(intent.queue)
      ? { id: intent.id, queue: intent.queue, scopeKey: scope.key, scrollPending: true, located: false } : null
    if (this._dispatchFocus) {
      // 从原单带着订单号进首页时，优先露出本单，保留未看完的教程。
      const guideActive = !!(this.data.showGuide || this._guideFromStatus)
      if (guideActive) this.saveGuideProgress()
      this._guideFromStatus = ''
      this.setModalState({ showGuide: false, guideContinue: guideActive || this.data.guideContinue,
        stationPanelShow: false, showAssignModal: false, currentOrderId: null })
    } else if (this._guideFromStatus && !this.data.stationPanelShow) this.onStationPanelClosed()
    this.setData({ dispatchFocusId: '', dispatchFocusMessage: '', workbenchStationName: scope.allowed ? user.stationName || '' : '',
      // 缓存里的待分配状态可能已变化，定位时等新清单再显示操作。
      ...(this._dispatchFocus ? { activeTab: intent.queue,
        lists: { ...this.data.lists, pending: [], dispatchPool: [], dispatchDirected: [] } } : {}) })
    // 自绘底栏：站长看到 首页/配送/我的，配送员只看到 配送/我的（本页对配送员不显示）
    syncTabBar(this, '/pages/coordination/index')
    this.updateModalViewport()
    this.syncModalTabBar()
    const isManager = this.checkRole()
    if (!app.canAccessStationBusiness()) {
      app.routeByRole(true)
      return
    }
    if (isManager) {
      // 营业状态（软状态 v32：只提示不阻断）：与「配送」页共用实现，见 behaviors/stationNavbar.js
      this.loadStationStatus((app.globalData.userInfo || {}).stationId)
      // 待填项徽标 + 「条件项刚成立」提醒（见 behaviors/stationNavbar.js；
      // 非站长会直接 return，不发请求 —— setup-guide 是站长专属接口）
      this.loadStationPending()
      this.loadTodo()
      const queues = this.loadAllData()
      const guideKey = guideStorageKey(user)
      if (scope.allowed && guideKey && this._guideOpened !== guideKey && !this._dispatchFocus && !this._staffReturn) {
        try {
          const saved = wx.getStorageSync(guideKey)
          if (!saved) this.onOpenGuide()
          else {
            this._guideOwner = this._guideOpened = guideKey
            const step = guideSteps.findIndex(item => item.target === saved.target)
            this.setData({ guideContinue: step >= 0, guideStep: Math.max(0, step) })
          }
        } catch (_) { /* The guide remains available on the home page. */ }
      }
      return queues
    }
  },

  onHide() { this._dispatchPageActive = false; this.closeColleaguePicker(); appearance.hide(this); this.stopStationStatusRefresh(); this.stopPendingOrderAgeRefresh(); this._dispatchFocus = null; this.stopTodoRead(false); navigation.hide(this); this.syncModalTabBar(false) },
  onUnload() { this._dispatchPageActive = false; this.closeColleaguePicker(); appearance.hide(this); this.stopStationStatusRefresh(); this.stopPendingOrderAgeRefresh(); this._dispatchFocus = null; this.stopTodoRead(true); navigation.dispose(this); this.syncModalTabBar(false) },
  onResize() { this.updateModalViewport() },

  updateModalViewport() {
    const info = typeof wx.getWindowInfo === 'function' ? wx.getWindowInfo()
      : typeof wx.getSystemInfoSync === 'function' ? wx.getSystemInfoSync() : {}
    const screen = Number(info.screenHeight)
    const available = Number(info.windowHeight)
    // root-portal 使用全屏高度；按钮必须留在页面可交互的 windowHeight 内。
    const inset = Number.isFinite(screen) && Number.isFinite(available) && available > 0
      ? Math.max(0, screen - available) : 0
    this.setData({ modalBottomInset: inset })
  },

  syncModalTabBar(blocked) {
    const bar = typeof this.getTabBar === 'function' && this.getTabBar()
    if (bar && typeof bar.setModalBlocked === 'function') {
      bar.setModalBlocked(blocked === undefined
        ? !!(this.data.showGuide || this.data.showAssignModal || this.data.stationPanelShow || this.data.colleaguePickerOpen) : blocked)
    }
  },

  setModalState(patch) {
    if (patch.showGuide || patch.showAssignModal) {
      this.updateModalViewport()
      this.syncModalTabBar(true)
    }
    this.setData(patch, () => this.syncModalTabBar())
  },

  onPullDownRefresh() {
    if (this.checkRole()) {
      this.loadTodo()
      Promise.all([this.loadAllData(), this.loadStationStatus((getApp().globalData.userInfo || {}).stationId)])
        .finally(() => wx.stopPullDownRefresh())
    } else {
      wx.stopPullDownRefresh()
    }
  },

  onRetryVisibleData() { return this.loadAllData() },

  refreshPendingOrderAges() {
    if (this._todoHidden || this.data.activeTab !== 'pending') return
    const now = Date.now()
    const patch = {}
    this.data.lists.pending.forEach((order, index) => {
      const age = pendingOrderAgeText(order.createTime, now)
      if (age !== order.pendingAgeText) patch[`lists.pending[${index}].pendingAgeText`] = age
    })
    if (Object.keys(patch).length) this.setData(patch)
  },

  stopPendingOrderAgeRefresh() {
    clearInterval(this._pendingOrderAgeTimer)
    this._pendingOrderAgeTimer = null
  },

  pendingOrdersView(pendingRes, transferRes) {
    const now = Date.now()
    // 待分配：合并未分配 + 转单请求（含「转单中」订单）
    // 状态检测：special_note 带 [指定退回待确认] => 转单中，前端渲染「同意/拒绝」而非「分配/外派」
    // 信用标（riskView）只加在这里：抢单池 / 指定外派是**跨站可见面**，
    // "这个客户欠多少钱"是归属站的经营信息，后端也不下发（见 DeliveryConsoleServiceImpl）。
    return [
      ...(pendingRes.data || []),
      ...(transferRes.data || [])
    ].filter(o => !['TRANSFER', 'CANCEL_REQUEST'].includes(o.transferPendingSubKind)).map(o => {
      const note = o.specialNote || o.special_note || ''
      // [2026-09-29 清单2] 结构化字段优先：两个列表 SQL（listTransferredOrders /
      // listStationPendingUnassigned）都带 transferPendingKind 子查询。文本标记判据
      // 里的 '[转让]' 与实际写入的 '[转让待确认]' 对不上 —— 转让中的行会被判成"无转单"，
      // 于是既没有同意/拒绝，也没有撤回。老后端没下发该字段时再回退文本判据。
      const kindRaw = String(o.transferPendingKind || '').toUpperCase()
      const subRaw = String(o.transferPendingSubKind || '').toUpperCase()
      let transferKind = ''
      // kind='STAFF' 底下分三种请求、动作各不同（2026-09-29 清单2）：
      // · TRANSFER（转让）→ 'staff-transfer'：接收方在自己列表里决策，这里只给站长「撤回」
      //   （同意/拒绝那对按钮走的是 return 决策端点，对转让行会错解成退回语义）；
      // · RETURN_STATION（退回站长）→ 'staff'：站长「同意/拒绝」（沿用原样）；
      // · CANCEL_REQUEST（取消申请）→ 留空：归「审批」页签管，本栏维持普通行外观（分配/外派），
      //   与老文本判据的行为一致（'[取消申请]' 本来就不在 STAFF_MARKS 里）。
      if (kindRaw === 'DIRECTED' || (!kindRaw && note.indexOf(DIRECTED_MARK) >= 0)) transferKind = 'directed'
      else if (kindRaw === 'STAFF') {
        if (subRaw === 'TRANSFER') transferKind = 'staff-transfer'
        else if (subRaw === 'CANCEL_REQUEST') transferKind = ''
        else if (subRaw) transferKind = 'staff'
        // 老后端没下发 subKind 时回退文本判据（原行为）
        else if (STAFF_MARKS.some(m => note.indexOf(m) >= 0)) transferKind = 'staff'
      } else if (STAFF_MARKS.some(m => note.indexOf(m) >= 0)) transferKind = 'staff'
      // goodsView：本页签是两个端点合并的 —— station-pending 有 itemSummary，转单那份没有，
      // 所以逐行判空（见 goodsView 注释，别在这里假设一定有摘要）
      const items = Array.isArray(o.items) ? o.items : []
      const productPhotos = [...new Set(items.filter(Boolean).map(item => item.imageUrl).filter(url => isProductPhoto(url)))].slice(0, 2)
      return goodsView(riskView({ ...o, productPhotos, transferPending: transferKind !== '', transferKind,
        pendingAgeText: pendingOrderAgeText(o.createTime, now) }))
    })
  },

  onPendingPhotoError(event) {
    const url = event.currentTarget.dataset.src
    if (url) this.setData({ pendingPhotoErrors: { ...this.data.pendingPhotoErrors, [url]: true } })
  },

  queueFocus(lists, sectionRead, focus) {
    const focusPatch = { dispatchFocusId: '', dispatchFocusMessage: '' }
    let focusTab = focus?.queue
    if (focus && focus.id) {
      const outgoing = focus.queue === 'dispatch'
      // 退回待确认会离开外派列表，改用待分配清单里已有的退回处理行。
      const candidates = outgoing ? [
        { rows: lists.dispatchPool, subtab: 'pool' },
        { rows: lists.dispatchDirected, subtab: 'directed' },
        { rows: lists.pending, directedReturn: true }
      ] : [{ rows: lists.pending }]
      for (const { rows, subtab, directedReturn } of candidates) {
        const index = rows.findIndex(row => String(row.id) === focus.id && (!directedReturn || row.transferKind === 'directed'))
        if (index < 0) continue
        rows.unshift(...rows.splice(index, 1))
        focusPatch.dispatchFocusId = focus.id
        focusTab = subtab ? 'dispatch' : 'pending'
        if (!focus.located && this.data.activeTab === focus.queue) {
          focusPatch.activeTab = focusTab
          if (subtab) focusPatch.dispatchTab = subtab
        }
        focus.located = true
        break
      }
      if (!focusPatch.dispatchFocusId) {
        const verified = sectionRead.pending && (!outgoing || sectionRead.dispatchPool)
        focusPatch.dispatchFocusMessage = verified
          ? '订单 #' + focus.id + (outgoing ? ' 当前不在外派清单' : ' 当前不在待分配清单')
          : '暂未查到订单 #' + focus.id + '，请重新加载'
      }
    }
    return { focusPatch, focusTab }
  },

  async loadAllData() {
    const seq = this._queueSeq = (this._queueSeq || 0) + 1
    const scope = todoScope()
    const focus = this._dispatchFocus
    const current = () => {
      const active = todoScope()
      return seq === this._queueSeq && !this._todoHidden && active.app === scope.app && active.key === scope.key
    }
    const currentFocus = () => focus && focus === this._dispatchFocus && focus.scopeKey === scope.key
    const { stationId } = scope.app.globalData.userInfo || {}
    this.setData({ queuesLoading: true, sectionRead: {}, loadError: '', lists: { ...this.data.lists, pending: [] },
      staffList: [], staffListError: '', staffListLoading: !!stationId })
    const scrollFocus = focusTab => {
      if (!current() || !currentFocus() || !focus.scrollPending || this.data.activeTab !== focusTab) return
      focus.scrollPending = false
      if (typeof wx.pageScrollTo === 'function') wx.pageScrollTo({
        selector: focusTab === 'dispatch' ? '#outgoing-dispatch-queue' : '#pending-dispatch-queue',
        // 2026-11-10：队列贴顶时，常驻微信胶囊会遮住右侧「查全部订单」。
        offsetTop: -(this.data.statusBarHeight + this.data.navBarHeight + 8),
        duration: 0
      })
    }
    try {
      const failed = []
      const unwrap = (r, tag) => {
        const data = r.status === 'fulfilled' && r.value && r.value.code === 0 ? r.value.data : null
        const rows = value => Array.isArray(value) && value.every(row => row && row.id != null)
        const valid = tag === '待审批' ? data && rows(data.customer) && rows(data.station) : rows(data)
        if (valid) return r.value
        failed.push(tag)
        return { data: null }
      }
      const read = async request => request()
      const restRead = Promise.allSettled([
        read(getPoolOrders), read(getDispatchTracking), read(getDirectedIncoming), read(getPendingApprovals)
      ])
      const staffRead = Promise.allSettled([stationId ? read(() => getStaffList(stationId)) : Promise.resolve({ code: 0, data: [] })])
        .then(([result]) => {
          if (!current()) return
          const response = result.status === 'fulfilled' ? result.value : null
          const staffList = response && response.code === 0 && Array.isArray(response.data)
            && response.data.every(person => person && person.id != null) ? response.data : null
          const staffListError = staffList === null ? '配送员名单尚未读取' : ''
          if (staffListError) failed.push('配送员名单')
          const staffRows = (staffList || []).map(person => ({
            ...person,
            workloadKnown: Number.isInteger(person.assignedOrderCount) && person.assignedOrderCount >= 0
              && Number.isInteger(person.deliveringOrderCount) && person.deliveringOrderCount >= 0
          }))
          this.setData({ staffList: staffRows, staffListError, staffListLoading: false })
        })
      const [pending, transfers] = await Promise.allSettled([
        read(() => get(API.DELIVERY_ORDERS + '/station-pending')),
        read(() => get(API.DELIVERY_ORDERS + '/station-transfer'))
      ])
      if (!current()) return
      const pendingRes = unwrap(pending, '待分配')
      const transferRes = unwrap(transfers, '转单请求')
      const pendingList = this.pendingOrdersView(pendingRes, transferRes)
      const pendingReady = !!(pendingRes.data && transferRes.data)
      const early = currentFocus() && focus.queue === 'pending'
        ? this.queueFocus({ pending: pendingList }, { pending: pendingReady }, focus) : null
      this.setData({ lists: { ...this.data.lists, pending: pendingList }, sectionRead: { pending: pendingReady },
        tabs: this.data.tabs.map(tab => tab.key === 'pending' ? { ...tab, count: pendingList.length } : tab),
        ...(early ? early.focusPatch : {}) }, () => { if (early) scrollFocus(early.focusTab) })
      if (this._todoHidden === false && pendingList.some(order => order.createTime) && this._pendingOrderAgeTimer == null) {
        this._pendingOrderAgeTimer = setInterval(() => this.refreshPendingOrderAges(), 15000)
      }

      const settled = await restRead
      if (!current()) return
      const poolRes = unwrap(settled[0], '抢单池')
      const dispatchRes = unwrap(settled[1], '外派')
      const incomingRes = unwrap(settled[2], '指定外派（别站指定本店）')
      const approvalsRes = unwrap(settled[3], '待审批')
      // ===== 外派：一键外派 / 指定外派 =====
      // 形态由**后端**下发（`dispatchKind`：POOL / DIRECTED，判据是备注，见 constant/DispatchKind）——
      // 前端**不解析 specialNote**：同一段自由文本两端各判一次，迟早分叉（本仓"计价双轨"的同形问题）。
      const dispatchRows = dispatchRes.data || []
      // ⚠️ 这个列表是"**曾经**外派过的单"的台账（后端不按当前状态筛），所以召回回来的单也留在里面。
      // 召回后 delivery_station_id 又变回本站 —— 那种行**不能说成"在抢单池里"**（它已回到本站待分配）。
      // 两个纯展示标记在这里一次算好（wxml 不写比较逻辑）：
      //   `_inPool`   = 还没人接（delivery_station_id 为空）→ 在池中等别站抢
      //   `_backHome` = 履约站已经是本站 → 已召回/已退回，本站待分配
      const dispatchPool = dispatchRows
        .filter(o => o.dispatchKind === 'POOL')
        .map(o => goodsView({
          ...o,
          _inPool: o.deliveryStationId == null,
          _backHome: o.deliveryStationId != null && String(o.deliveryStationId) === String(stationId)
        }))
      // 除 POOL 之外一律归「指定外派」：**与后端 DispatchKind.ofNote 的兜底同向**
      //（认不出的备注默认判成"指定外派"—— 需要站长盯着的那一栏，比静默藏进"不用管"安全），
      // 顺带让"老版本后端没下发 dispatchKind"时单子仍全部可见（只是都落在指定外派里）。
      const dispatchDirectedOut = dispatchRows
        .filter(o => o.dispatchKind !== 'POOL')
        .map(o => goodsView({ ...o, _dir: 'out' }))   // 本站指定给别站：可召回 / 重新指定
      // 本站派出与指定入站分开；已分配或开始配送的入站任务另列进度。
      const dispatchDirected = dispatchDirectedOut
      const directedRows = (incomingRes.data || []).map(o => goodsView({ ...feeView(o), _dir: 'in' }))

      const approvalData = approvalsRes.data || {}
      const lists = {
        pending: this.data.lists.pending,
        // 「抢单池」与「指定外派」是同一件事的两个入口（放池谁都能抢 / 指定派给某个站），
        // 两个页签都必须在动手前看到"这单值多少钱、价是谁定的、钱归谁" —— 同一份映射，不各写一遍。
        // goodsView 同理：商品行全页签同一份文案（这几个端点都没有 itemSummary，见其注释）
        pool: (poolRes.data || []).map(feeView).map(goodsView),
        directedIncoming: directedRows.filter(o => o.status === 1 && o.deliveryStaffId == null),
        directedAccepted: directedRows.filter(o => o.status !== 1 || o.deliveryStaffId != null),
        dispatchPool,
        dispatchDirected,
        approvalCustomer: (approvalData.customer || []).map(goodsView),
        approvalStation: (approvalData.station || []).filter(o => o.transferPendingSubKind !== 'TRANSFER').map(o => goodsView({
          ...o,
          approvalAction: o.transferPendingSubKind === 'RETURN_STATION' ? 'return'
            : o.transferPendingSubKind === 'TRANSFER' ? 'transfer'
              : o.transferPendingSubKind === 'CANCEL_REQUEST' ? 'cancel' : 'unknown'
        }))
      }

      if (!current()) return
      const sectionRead = { pending: !failed.includes('待分配') && !failed.includes('转单请求'), approvalCustomer: !failed.includes('待审批'), approvalStation: !failed.includes('待审批'), pool: !failed.includes('抢单池'), directedIncoming: !failed.includes('指定外派（别站指定本店）'), dispatchPool: !failed.includes('外派'), dispatchDirected: !failed.includes('外派') }
      const { focusPatch, focusTab } = this.queueFocus(lists, sectionRead, currentFocus() ? focus : null)
      const tabs = this.data.tabs.map(t => ({
        ...t,
        // 「审批」角标 = 客户 + 站内 两组待审批之和；
        // 外派只数本站派出；接单角标数公开可抢 + 指定给本站的待接受任务。
        count: t.key === 'approval'
          ? lists.approvalCustomer.length + lists.approvalStation.length
          : (t.key === 'dispatch'
            ? lists.dispatchPool.length + lists.dispatchDirected.length
            : (t.key === 'pool' ? lists.pool.length + lists.directedIncoming.length : (lists[t.key] || []).length))
      }))
      const dispatchCount = {
        pool: lists.dispatchPool.length,
        directed: lists.dispatchDirected.length
      }

      this.setData({
        lists, sectionRead, queuesLoading: false,
        ...focusPatch,
        tabs,
        dispatchCount,
        loadError: failed.length
          ? '有 ' + failed.length + ' 项尚未读取：' + failed.join('、') + '。请重新加载后核对。'
          : ''
      }, () => scrollFocus(focusTab))
      await staffRead
      if (current()) this.resumeStaffAssignment()
      if (current() && failed.length) this.setData({
        loadError: '有 ' + failed.length + ' 项尚未读取：' + failed.join('、') + '。请重新加载后核对。'
      })
    } catch (err) {
      // 兜底：走到这里只可能是本地代码出错（每个请求都已单独判过）
      if (!current()) return
      this.setData({ queuesLoading: false })
      console.error('[coordination] 加载数据失败:', err)
      // [2026-09-20] 原来只有一句立刻消失的 toast，页面随后是五个空页签。
      // 现在同时留下持久提示，站长不会把"没加载出来"读成"没有待办"（AGENTS §8.22）
      this.setData({ loadError: '调度数据尚未读取，请重新加载后核对' })
      wx.showToast({ title: err.message || '加载失败', icon: 'none' })
    }
  },

  switchTab(e) {
    this._staffReturn = null
    this.setData({ activeTab: e.currentTarget.dataset.tab }, () => this.refreshPendingOrderAges())
  },

  // 「审批」页签内切换子页签：customer 客户 / station 站内
  switchApprovalTab(e) {
    this.setData({ approvalTab: e.currentTarget.dataset.tab })
  },

  // 「外派」页签内切换子页签：pool 一键外派（放抢单池）/ directed 指定外派
  switchDispatchTab(e) {
    this.setData({ dispatchTab: e.currentTarget.dataset.tab })
  },

  switchAcceptTab(e) {
    this._staffReturn = null
    this.setData({ acceptTab: e.currentTarget.dataset.tab })
  },

  onFocusPending() {
    if (!todoScope().allowed) return
    this.setData({ activeTab: 'pending' }, () => {
      this.refreshPendingOrderAges()
      wx.pageScrollTo({ selector: '#pending-dispatch-queue', duration: 180 })
    })
  },

  onOpenGuide() {
    if (!todoScope().allowed) return
    this._guideOwner = guideStorageKey(getApp().globalData.userInfo)
    this._guideOpened = this._guideOwner
    this.setModalState({ showGuide: true, guideContinue: false, guideStep: 0 })
    this.saveGuideProgress()
  },
  onGuideNext() {
    const index = this.data.guideStep + 1
    if (index >= guideSteps.length) {
      this.saveGuideProgress(true)
      return this.setModalState({ showGuide: false, guideContinue: false })
    }
    this.setData({ guideStep: index })
    this.saveGuideProgress()
  },
  onGuidePrevious() {
    this.setData({ guideStep: Math.max(0, this.data.guideStep - 1) })
    this.saveGuideProgress()
  },
  saveGuideProgress(finished) {
    const owner = this._guideOwner
    if (!owner || owner !== guideStorageKey(getApp().globalData.userInfo)) return
    try { wx.setStorageSync(owner, finished ? true : { target: guideSteps[this.data.guideStep].target }) } catch (_) { /* Keep this session usable. */ }
  },
  onCloseGuide() {
    this.saveGuideProgress()
    this.setModalState({ showGuide: false, guideContinue: true })
  },
  onGuideAction() {
    if (!todoScope().allowed || this._guideOwner !== guideStorageKey(getApp().globalData.userInfo)) return
    const target = guideSteps[this.data.guideStep].target
    this.saveGuideProgress()
    if (target === 'status') {
      this._guideFromStatus = this._guideOwner
      this.setModalState({ showGuide: false })
      return this.openStationPanel()
    }
    this.setModalState({ showGuide: false, guideContinue: true })
    if (target === 'orders') return this.onFocusPending()
    if (target === 'products') return this.onGoProducts()
    const routes = { phone: '/pages/station-mgmt/place-order/index', payments: this.TODO_ROUTES.pendingPayment, returns: this.TODO_ROUTES.barrelReturn }
    if (routes[target]) navigation.open(routes[target], { owner: this })
  },
  onResumeGuide() {
    if (todoScope().allowed && this._guideOwner === guideStorageKey(getApp().globalData.userInfo)) {
      this.setModalState({ showGuide: true, guideContinue: false })
    }
  },
  onStationPanelClosed() {
    const owner = this._guideFromStatus
    this._guideFromStatus = ''
    if (owner && owner === guideStorageKey(getApp().globalData.userInfo)) this.setModalState({ showGuide: true })
  },
  onGoProducts() {
    if (todoScope().allowed) navigation.open('/pages/station-mgmt/products/index', { owner: this })
  },

  // 审批 · 同意取消申请 —— 同意即走完整退款链并取消订单，不可撤销
  onApproveCancel(e) {
    const id = e.currentTarget.dataset.id
    showBusinessModal({ cancelColor: '#637083',
      title: '同意取消',
      content: '取消后按原单规则处理退款并回补库存，单独购买的押金不自动退还。取消后不可恢复。',
      confirmText: '同意取消',
      confirmColor: '#BD3328',
      success: async (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '处理中...' })
        try {
          await approveCancelRequest(id)
          wx.hideLoading()
          wx.showToast({ title: '已同意，订单已取消', icon: 'success' })
          this.loadAllData()
        } catch (err) {
          wx.hideLoading()
          wx.showToast({ title: err.message || '操作失败', icon: 'none' })
        }
      }
    })
  },

  // 审批 · 驳回取消申请 —— 订单保持原状态，由原配送员继续履约
  onRejectCancel(e) {
    const id = e.currentTarget.dataset.id
    showBusinessModal({ confirmColor: '#BD3328', cancelColor: '#637083',
      title: '驳回取消',
      content: '驳回后订单保持原状态，由原配送员继续配送。',
      confirmText: '驳回',
      success: async (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '处理中...' })
        try {
          await rejectCancelRequest(id)
          wx.hideLoading()
          wx.showToast({ title: '已驳回', icon: 'none' })
          this.loadAllData()
        } catch (err) {
          wx.hideLoading()
          wx.showToast({ title: err.message || '操作失败', icon: 'none' })
        }
      }
    })
  },

  onOrderTap(e) {
    const id = e.currentTarget.dataset.id
    wx.navigateTo({ url: `/pages/order/detail?id=${id}` })
  },

  onDispatchTrackingTap(e) {
    const id = e.currentTarget.dataset.id
    const key = this.data.dispatchTab === 'pool' ? 'dispatchPool' : 'dispatchDirected'
    const row = this.data.lists[key].find(order => String(order.id) === String(id))
    const stationId = getApp().globalData.userInfo?.stationId
    if (!row || !stationId || (row.deliveryStationId != null && String(row.deliveryStationId) !== String(stationId))) return
    return this.onOrderTap(e)
  },

  /**
   * 「看全部订单 ›」→ 站长端订单台账（pages/station-mgmt/orders）。
   *
   * 这是**状态视角**的台账（全部/待配送/配送中/已完成），与本页页签的**动作视角**
   * （待分配/审批/抢单池/外派[一键外派·指定外派]）互补：一个订单可能同时在"待分配"和台账里，
   * 所以不要指望它们互斥，也别把状态页签并进本页那一排（两种维度混排会让站长分不清
   * "待配送"与"待分配"的差别）。
   *
   * 2026-11-10：「查全部订单」首次进入必须查全部状态，避免沿用台账的待配送默认值。
   */
  onOpenOrders() {
    navigation.open('/pages/station-mgmt/orders/index?scope=all', { owner: this })
  },

  /**
   * 工作台只依赖当前站长/水站身份，不依赖待办数量或读取结果。
   * 工作台是非 tabBar 页；共用导航器保留 navigateTo 和失败重试行为。
   */
  onGoStationMgmt() {
    // 2026-11-04：常驻入口不依赖待办读取；迟到点击仍须以当前登录和水站身份为准。
    if (!todoScope().allowed) return
    navigation.open('/pages/station-mgmt/index', { owner: this })
  },

  onShowAssign(e) {
    this._staffReturn = null
    const id = e.currentTarget.dataset.id
    const order = Object.values(this.data.lists || {}).flat().find(row => String(row.id) === String(id))
    const offer = order && order.dispatchAgreement
    if (offer && offer.status === 'OFFERED' && !offer.quoteToken) {
      wx.showToast({ title: '本单报价暂未核实，请刷新后重试', icon: 'none' }); return
    }
    // Capture the quote displayed when this dialog opens, not one fetched after confirmation.
    this._assignOffer = { orderId: id, quoteToken: offer && offer.status === 'OFFERED' ? offer.quoteToken : null }
    this.setModalState({
      showAssignModal: true,
      assignAddress: order && order.addressSnapshot || '',
      currentOrderId: e.currentTarget.dataset.id
    })
  },

  onManageAssignStaff() {
    const scope = todoScope()
    const id = this.data.currentOrderId
    if (!scope.allowed || this._todoHidden || !this.data.showAssignModal || !id || this._staffReturn
        || this.data.staffListLoading || this.data.staffListError || this.data.staffList.length) return
    const list = this.data.activeTab === 'pending' ? 'pending' : 'directedIncoming'
    const pending = { id, list, scope: scope.key, returned: false }
    this._staffReturn = pending
    this.setModalState({ showAssignModal: false, currentOrderId: null })
    wx.navigateTo({ url: '/pages/station-mgmt/staff/index', fail: () => {
      if (this._staffReturn !== pending || this._todoHidden || todoScope().key !== scope.key) return
      this._staffReturn = null
      this.onShowAssign({ currentTarget: { dataset: { id } } })
      wx.showToast({ title: '员工管理未能打开', icon: 'none' })
    } })
  },

  resumeStaffAssignment() {
    const pending = this._staffReturn
    if (!pending || !pending.returned || pending.scope !== todoScope().key || this._todoHidden) return
    if (!this.data.sectionRead[pending.list]) return
    this._staffReturn = null
    if (this.data.showGuide || this.data.stationPanelShow || this.data.showAssignModal) return
    const row = this.data.lists[pending.list].find(order => String(order.id) === String(pending.id))
    // 名单维护期间别人可能已派单或发起退回。只打开当前仍可分配的原单，由站长亲自选人。
    if (!row || row.transferPending || row.transferKind === 'staff-transfer' || Number(row.status) !== 1) {
      wx.showToast({ title: '这单已不在待分配清单', icon: 'none' })
      return
    }
    this.onShowAssign({ currentTarget: { dataset: { id: row.id } } })
  },

  async onConfirmAssign(e) {
    const staffId = e.currentTarget.dataset.id
    const name = e.currentTarget.dataset.name
    const orderId = this.data.currentOrderId
    const quoteToken = this._assignOffer && String(this._assignOffer.orderId) === String(orderId) ? this._assignOffer.quoteToken : null

    // 风险确认**只对「别站指定外派给本站」的押金/桶权益单**弹（后端 needsConfirm 说了算，
    // 见 _confirmRisk）：本站单是站内部分配，不弹 —— 后端 risky = 跨站 && 涉押金，
    // 本站单恒 false，本来也不要求确认（[2026-09-27] 产品裁定「内部分配不需要提醒」）。
    // 不弹时 _confirmRisk 直接返回 ok，这一行对本站单是空操作。
    // ⚠️ confirmText 上限 4 字：这里原先是 6 个字的「已确认，分配」⇒ 真机上弹窗被平台丢弃、
    //    Promise 永不 resolve，点配送员**完全没反应**（2026-09-27 实测）。别再加长。
    const risk = await this._confirmRisk(orderId, '确认分配', 'assign')
    if (!risk.ok) return

    wx.showLoading({ title: '分配中...' })
    try {
      const body = { deliveryStaffId: staffId }
      if (quoteToken) body.quoteToken = quoteToken
      // 漏传它就是"用户确认了、后端当没确认"（后端会拒），与 §8.15 静默丢字段同款
      if (risk.acknowledged) body.riskAcknowledged = true
      await post(`${quoteToken ? API.DELIVERY_ASSIGN_QUOTED : API.DELIVERY_ASSIGN}/${orderId}`, body)
      wx.hideLoading()
      wx.showToast({ title: `已分配给 ${name}`, icon: 'success' })
      this.setModalState({ showAssignModal: false, currentOrderId: null })
      this.loadAllData()
    } catch (err) {
      wx.hideLoading()
      wx.showToast({ title: err.message || '分配失败', icon: 'none' })
    }
  },

  /**
   * 外派：从「待分配」页签触发，两个选项就是「外派」页签里的两个子页签
   * （[2026-09-26] 统一叫法：一键外派 = 放进抢单池 / 指定外派 = 指定水站）。
   */
  onOutsource(e) {
    const id = e.currentTarget.dataset.id
    wx.showActionSheet({
      itemList: ['一键外派（放抢单池）', '指定外派（选水站）'],
      success: async (res) => {
        if (res.tapIndex === 0) {
          showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
            title: '一键外派',
            content: '将此订单放入抢单池，其他水站可接单配送。是否继续？',
            confirmText: '确认外派',
            success: async (m) => { if (m.confirm) await this._doOutsource(id, null) }
          })
        } else if (res.tapIndex === 1) {
          this._pickStationAndOutsource(id)
        }
      }
    })
  },

  // 同页滚动列表不受原生选项数量限制，且离页取消，不在后台打开弹窗。
  async showDispatchPicker(itemList, title, success) {
    if (!this._dispatchPageActive || !itemList.length) return
    this.syncModalTabBar(true)
    const result = await this.pickColleague(itemList, title)
    this.syncModalTabBar(this._dispatchPageActive ? undefined : false)
    if (this._dispatchPageActive && Number.isInteger(result.tapIndex)) return success(result)
  },

  // 指定外派：拉取其他营业中的水站并选择
  async _pickStationAndOutsource(id) {
    const app = getApp()
    const myStationId = (app.globalData.userInfo || {}).stationId
    wx.showLoading({ title: '加载水站...' })
    try {
      const res = await get(API.STATION_SEARCH, {})
      wx.hideLoading()
      const stationList = (res.data || []).filter(s => s.id !== myStationId && s.status === 1)
      if (stationList.length === 0) {
        showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '知道了', title: '无可外派水站', content: '暂无其他营业中的水站可外派', showCancel: false })
        return
      }
      const itemList = stationList.map(s => s.name || ('水站' + s.id))
      this.showDispatchPicker(itemList, '选择外派水站', async (r) => {
          const target = stationList[r.tapIndex]
          showBusinessModal({ cancelColor: '#637083',
            title: '指定外派确认',
            content: `将订单指定外派给「${target.name}」配送。确定吗？`,
            confirmText: '确定外派',
            confirmColor: '#1264D6',
            success: async (m) => { if (m.confirm) await this._doOutsource(id, target.id) }
          })
      })
    } catch (err) {
      wx.hideLoading()
      wx.showToast({ title: err.message || '加载水站失败', icon: 'none' })
    }
  },

  async _doOutsource(id, targetStationId) {
    // 提交前把后端下发的风险提示摆给站长看，确认后才提交（押金风险文案由后端出，前端不自编）。
    // 涉押金/桶权益的单：入池会被后端直接拒（文案里写着出路），指定外派则带上这次确认。
    // 这两条都是**本站主动外派**（外派方视角），后端 needsConfirm 为真 —— 与产品口径
    // 「涉及押金的提醒只在外派时提醒」一致。
    const risk = await this._confirmRisk(id, targetStationId != null ? '确认外派' : '仍要入池', 'outsource')
    if (!risk.ok) return
    wx.showLoading({ title: '外派中...' })
    try {
      const body = targetStationId != null ? { targetStationId } : {}
      if (risk.acknowledged) body.riskAcknowledged = true
      await post(`${API.DELIVERY_TRANSFER}/${id}/outsource`, body)
      wx.hideLoading()
      wx.showToast({ title: targetStationId != null ? '已指定外派' : '已放入抢单池', icon: 'success' })
      this.loadAllData()
    } catch (err) {
      wx.hideLoading()
      wx.showToast({ title: err.message || '外派失败', icon: 'none' })
    }
  },

  // 抢单池 - 跳过
  onSkipPool(e) {
    const id = e.currentTarget.dataset.id
    const pool = this.data.lists.pool.filter(item => item.id !== id)
    this.setData({ 'lists.pool': pool })
  },

  // 抢单池 - 抢单
  onClaimPool(e) {
    if (this.data.staffListLoading) { wx.showToast({ title: '正在读取配送员名单', icon: 'none' }); return }
    const id = e.currentTarget.dataset.id
    const order = (this.data.lists.pool || []).find(row => String(row.id) === String(id))
    const offer = order && order.dispatchAgreement
    if (offer && offer.status === 'OFFERED' && !offer.quoteToken) {
      wx.showToast({ title: '本单报价暂未核实，请刷新后重试', icon: 'none' }); return
    }
    const quoteToken = offer && offer.status === 'OFFERED' ? offer.quoteToken : null
    const colleagues = this.data.staffList || []
    if (colleagues.length === 0) {
      // [2026-09-20 真机联调] 这条链读的是**页面已加载的** staffList。原来只要它是空的就断言
      // 「暂无配送员 / 请先添加配送员」—— 但 staffList 为空有两种原因：本站确实没有配送员，
      // 或者 loadAllData 里那次 getStaffList **失败了**。后者被说成前者，站长会真的去重新添加
      // 员工（人早就在库里），把人往错误方向带（AGENTS §8.17 的判据：宁可失败出声）。
      // 所以先看 staffListError 再决定文案，并给出可执行的下一步。
      if (this.data.staffListError) {
        showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
          title: '配送员名单没加载出来',
          content: '配送员名单尚未读取，暂不能分配本单。',
          confirmText: '重新加载', cancelText: '暂不分配',
          success: result => { if (result.confirm) this.loadAllData() }
        })
        return
      }
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '知道了', title: '暂无配送员', content: '请先添加配送员', showCancel: false })
      return
    }
    const itemList = colleagueLabels(colleagues).map((name, index) => {
      const staff = colleagues[index]
      return staff.workloadKnown
        ? name + ' · 待送 ' + staff.assignedOrderCount + ' / 配送中 ' + staff.deliveringOrderCount
        : name + ' · 单量未核实'
    })
    this.showDispatchPicker(itemList, '抢单后分配给', async (res) => {
        const target = colleagues[res.tapIndex]
        showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
          title: '抢单确认',
          content: `确认抢单并分配给 ${target.name || '配送员'}？`,
          confirmText: '确认抢单',
          success: async (modalRes) => {
            if (modalRes.confirm) {
              // 押金/桶权益单在池里是**历史遗留**（新规则下入不了池）：后端会拒并回同一段文案，
              // 这里先把文案摆出来，避免"点了才被拒、还不知道为什么"。
              const risk = await this._confirmRisk(id, '确认抢单', 'outsource')
              if (!risk.ok) return
              wx.showLoading({ title: '抢单中...' })
              try {
                await claimPoolOrder(id, { deliveryStaffId: target.id, ...(quoteToken ? { quoteToken } : {}) })
                wx.hideLoading()
                wx.showToast({ title: '抢单成功', icon: 'success' })
                this.loadAllData()
              } catch (err) {
                wx.hideLoading()
                wx.showToast({ title: err.message || '抢单失败', icon: 'none' })
              }
            }
          }
        })
    })
  },

  // 外派页签 - 取消外派（召回）。一键外派 / 指定外派两种形态共用：
  // 后端只收「待配送(1)」—— 被接单站接单之后这单归接单站管，本站不能再召回。
  async onCancelDispatch(e) {
    const id = e.currentTarget.dataset.id
    showBusinessModal({ cancelColor: '#637083',
      title: '取消外派',
      content: '确定取消此订单的外派？订单将恢复为本站待分配。',
      confirmText: '确认取消',
      confirmColor: '#BD3328',
      success: async (res) => {
        if (res.confirm) {
          wx.showLoading({ title: '取消中...' })
          try {
            await cancelDispatch(id)
            wx.hideLoading()
            wx.showToast({ title: '已取消外派', icon: 'success' })
            this.loadAllData()
          } catch (err) {
            wx.hideLoading()
            wx.showToast({ title: err.message || '取消失败', icon: 'none' })
          }
        }
      }
    })
  },

  /**
   * 外派页签 - 「按挂牌价结这单」（2026-09-27 产品裁定，正本 docs/design/31 §8.2/§8.3）。
   *
   * <p>回应的是后端在**外派久未接单**那一行下发的提示：「有没有人接」卡住时，
   * 卖票站可以按挂牌价结这一单，提高接单站的收益以促成接单。</p>
   *
   * <p>⚠️ <b>是站长点，不是系统自动改</b> —— 产品原话是「弹提示**是否**按照挂牌价」。
   * 所以这里必须先弹窗讲清"改了会怎样"（差价由本站承担）再提交；</p>
   * <p>⚠️ 判权在**服务端**（只有卖票站 = 本单归属站调得动）。本页是"本站外派出去的单"，
   * 归属站就是本站，所以按钮在前端看起来恒可用；真越权时后端会拒，这里如实把原文透出。</p>
   */
  onPriceByListed(e) {
    const id = e.currentTarget.dataset.id
    showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
      title: '按挂牌价结这一单',
      content: '本单改按挂牌价结算，增加的差额由本站承担，客户已付金额不变。确认修改？',
      // ⚠️ confirmText 只有 4 个字的位置（微信 showModal 的按钮文案超过 4 字真机上会出问题，
      // 本仓有静态门禁 `modal-copy-limit.test.js` 拦着 —— 它就是把这个改动拦下来的那道闸）。
      confirmText: '按挂牌价',
      success: async (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '处理中...' })
        try {
          await priceByListed(id)
          wx.hideLoading()
          wx.showToast({ title: '已改为按挂牌价结', icon: 'success' })
          this.loadAllData()
        } catch (err) {
          wx.hideLoading()
          wx.showToast({ title: err.message || '改价失败', icon: 'none' })
        }
      }
    })
  },

  // 外派页签 - 重新外派（改指定别的站；一键外派的单也可以直接改成指定外派）
  onReDispatch(e) {    const id = e.currentTarget.dataset.id
    const app = getApp()
    const myStationId = (app.globalData.userInfo || {}).stationId

    let stationList = []
    get(API.STATION_SEARCH, {}).then(res => {
      stationList = (res.data || []).filter(s => s.id !== myStationId && s.status === 1)
      if (stationList.length === 0) {
        showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '知道了', title: '无可外派水站', content: '暂无其他营业中的水站可外派', showCancel: false })
        return
      }
      const itemList = stationList.map(s => s.name || ('水站' + s.id))
      this.showDispatchPicker(itemList, '重新选择外派水站', async (res) => {
          const targetStation = stationList[res.tapIndex]
          showBusinessModal({ cancelColor: '#637083',
            title: '指定外派确认',
            content: `将订单指定外派给「${targetStation.name}」配送。确定吗？`,
            confirmText: '确定外派',
            confirmColor: '#1264D6',
            success: async (modalRes) => {
              if (modalRes.confirm) {
                // 重新外派同样要过风险确认那一步（与 _doOutsource 同一口径）
                const risk = await this._confirmRisk(id, '确认外派', 'outsource')
                if (!risk.ok) return
                wx.showLoading({ title: '外派中...' })
                try {
                  const body = { targetStationId: targetStation.id, reason: '站长重新外派' }
                  if (risk.acknowledged) body.riskAcknowledged = true
                  await post(`${API.DELIVERY_ORDERS}/${id}/dispatch`, body)
                  wx.hideLoading()
                  wx.showToast({ title: '外派成功', icon: 'success' })
                  this.loadAllData()
                } catch (err) {
                  wx.hideLoading()
                  wx.showToast({ title: err.message || '外派失败', icon: 'none' })
                }
              }
            }
          })
      })
    }).catch(err => {
      // [2026-09-20] 原来这条链是**全端唯一没有 .catch() 的**：拉水站列表失败 = 未处理的
      // promise rejection —— 站长点「重新外派」什么都不发生（无 loading、无弹窗、无 toast），
      // 控制台也不留线索。外派是本页的核心动作，失败必须出声（AGENTS §8.17）。
      console.error('[coordination] 重新外派拉取水站列表失败:', err)
      wx.showToast({ title: err.message || '获取水站列表失败，请重试', icon: 'none' })
    })
  },

  // 转单中 - 站长「同意」=> 变回普通待分配（可分配配送员/外派）
  async onApproveReturn(e) {
    const id = e.currentTarget.dataset.id
    const directed = e.currentTarget.dataset.kind === 'directed'
    // 弹窗开启时捕获所见申请；确认时不得改用刷新后列表里的新一轮。
    const requestId = e.currentTarget.dataset.requestId
    if (directed && !requestId) {
      wx.showToast({ title: '请刷新后重新打开退回申请', icon: 'none' })
      this.loadAllData()
      return
    }
    showBusinessModal({ cancelColor: '#637083',
      title: '同意退回',
      content: '同意后订单退回待分配，可重新分配或外派。',
      confirmText: '同意',
      confirmColor: '#1264D6',
      success: async (res) => {
        if (res.confirm) {
          wx.showLoading({ title: '处理中...' })
          try {
            if (directed) await approveDirectedReturn(id, requestId)
            else await approveStaffReturn(id)
            wx.hideLoading()
            wx.showToast({ title: '已同意，订单已退回待分配', icon: 'success' })
            this.loadAllData()
          } catch (err) {
            wx.hideLoading()
            wx.showToast({ title: err.message || '操作失败', icon: 'none' })
            if (directed) this.loadAllData()
          }
        }
      }
    })
  },

  // 转单中 - 站长「拒绝」=> 保留原配送状态和指派
  async onRejectReturn(e) {
    const id = e.currentTarget.dataset.id
    const directed = e.currentTarget.dataset.kind === 'directed'
    const requestId = e.currentTarget.dataset.requestId
    if (directed && !requestId) {
      wx.showToast({ title: '请刷新后重新打开退回申请', icon: 'none' })
      this.loadAllData()
      return
    }
    showBusinessModal({ cancelColor: '#637083',
      title: '拒绝退回',
      content: directed ? '拒绝后仍由接单水站按原安排配送。' : '拒绝后恢复申请前的配送状态，仍由原配送员配送。',
      confirmText: '拒绝',
      confirmColor: '#BD3328',
      success: async (res) => {
        if (res.confirm) {
          wx.showLoading({ title: '处理中...' })
          try {
            if (directed) await rejectDirectedReturn(id, requestId)
            else await rejectStaffReturn(id)
            wx.hideLoading()
            wx.showToast({ title: directed ? '已拒绝，保留原配送安排' : '已拒绝，恢复申请前配送状态', icon: 'none' })
            this.loadAllData()
          } catch (err) {
            wx.hideLoading()
            wx.showToast({ title: err.message || '操作失败', icon: 'none' })
            if (directed) this.loadAllData()
          }
        }
      }
    })
  },

  // 转单请求栏 - 撤回（2026-09-29 拍板 清单2 的「发起处」之一）。
  // 后端放行两类人：转单发起人本人、本站站长（站务代撤，OrderWorkflowServiceImpl#cancelTransfer）
  // —— 本页是站长面，点撤回走的就是代撤那条。
  // 只画在**转让行**（transferKind === 'staff-transfer'，即 sub_kind=TRANSFER）上：退回站长 /
  // 取消申请虽同为 STAFF 类型，但各有各的决策端点（同意/拒绝、审批页签），不挂这个动作。
  onCancelTransferRow(e) {
    const id = e.currentTarget.dataset.id
    showBusinessModal({ cancelColor: '#637083',
      title: '撤回转单',
      content: '撤回后仍由原配送员配送，对方不再收到这条转单申请。',
      confirmText: '撤回',
      confirmColor: '#BD3328',
      success: async (res) => {
        if (res.confirm) {
          wx.showLoading({ title: '撤回中...' })
          try {
            await cancelTransferOrder(id)
            wx.hideLoading()
            wx.showToast({ title: '已撤回', icon: 'success' })
            this.loadAllData()
          } catch (err) {
            wx.hideLoading()
            wx.showToast({ title: err.message || '撤回失败', icon: 'none' })
          }
        }
      }
    })
  },

  /**
   * 指定外派（别站指定本店）：作为目标水站，把这单退回原归属站（后端叫「调解退回」，
   * 只打「指定退回待确认」标记），等原站长同意 / 拒绝。
   *
   * [2026-09-26 文案] 按钮与弹窗原文「调解退回原站」——「调解」是后端 javadoc 与旧文档的词，
   * 站长看不懂（docs/design/29 §7）。**只改文案**：动作、端点、判据全不变，
   * 仍是 POST /api/orders/{id}/directed-return（`api/delivery.js` 的 `directedReturn`）。
   * ⚠️ `confirmText` 必须 ≤ 4 字（超了真机上既不弹窗也不报错，见 tests/js/modal-copy-limit.test.js）。
   */
  async onMediateReturn(e) {
    const id = e.currentTarget.dataset.id
    const row = [...this.data.lists.directedIncoming, ...this.data.lists.directedAccepted]
      .find(o => String(o.id) === String(id))
    if (row && row.status !== 1 && row.status !== 2) {
      wx.showToast({ title: '当前订单不可退回，请刷新', icon: 'none' })
      return
    }
    showBusinessModal({ cancelColor: '#637083',
      title: '退回原水站',
      content: '原水站同意后重新安排配送，同意前保留本站配送安排。',
      confirmText: '确定退回',
      confirmColor: '#A95516',
      success: async (res) => {
        if (res.confirm) {
          wx.showLoading({ title: '退回中...' })
          try {
            await directedReturn(id)
            wx.hideLoading()
            wx.showToast({ title: '已申请退回，等待原站确认', icon: 'success' })
            this.loadAllData()
          } catch (err) {
            wx.hideLoading()
            wx.showToast({ title: err.message || '退回失败', icon: 'none' })
          }
        }
      }
    })
  },

  onCloseModal() {
    this.setModalState({ showAssignModal: false, currentOrderId: null })
  },

  stopPropagation() {}
})
