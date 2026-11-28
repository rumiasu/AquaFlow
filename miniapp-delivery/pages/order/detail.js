const { colleaguePicker, colleagueLabels } = require('../../utils/colleague-picker')
const { showBusinessModal } = require('../../utils/business-dialog')
const imageDisplay = require('../../behaviors/imageDisplay')
const { employeeCustomerNotePreview } = require('../../utils/customer-note')
const { openDeliveryLocation, orderContactName, stockHandoff, inventoryUrl, callStockStation } = require('../../utils/delivery-navigation')
const { moneyText, collectionPrompt, canConfirmCash } = require('../../utils/collection-confirmation')
const writeRecovery = require('../../utils/order-write-recovery')
const { wrapUploadRecovery } = require('../../utils/upload-recovery-page')
// 订单详情页
const { getOrderDetail, completeOrder, transferOrder, cancelTransferOrder, returnToStation, getTransferCandidates, dispatchOrder, resolveOrder, requestCancel, confirmCollection } = require('../../api/delivery')
// 配送异常上报（原因文案 + 上报实现）：与首页「配送遇到问题」共用一份，见 utils/delivery-problem.js
const { reportDeliveryProblem } = require('../../utils/delivery-problem')
const businessRules = require('../../api/business-rules')
// ⚠️ 楼梯凭证（v43；原名"楼层凭证"，[2026-09-26] 改名）用 utils/request 直接调：路径写常量、不往 api/ 或 config/api.js 加
// —— 那两个文件正被另一个工作流（商品图片库）改动。
const { get, put, post } = require('../../utils/request')
const ORDER_IMAGE_BY_ORDER = '/api/order-images/by-order'
// 支付流水（2026-09-18 接线）：GET 按订单查流水（后端 PaymentController.listByOrderId），
// PUT 单笔退款（后端 PaymentController.refund，站长专属）。
// 与上面的 ORDER_IMAGE_BY_ORDER 同一惯例：常量写在页面 js 顶部，不加进 config/api.js。
const PAYMENTS_BY_ORDER = '/api/payments/by-order'
const PAYMENT_REFUND = '/api/payments/'
// 拒付结案（v60 接线）：手工发起异常单 → 核销认损。
// 与上面同一惯例：常量写页面顶部。`?orderId=` 是**查询参数**（后端 @RequestParam）。
const MANAGER_EXCEPTIONS = '/api/manager/exceptions'
// 楼层/电梯文案：与配送任务列表共用同一份实现（口径只有一处）
const { buildFloorText } = require('../../utils/address')
const { itemUnit, withItemUnits } = require('../../utils/order-item-view')

// 状态值与 OrderStatus.java / PaymentStatus.java 对齐：退款是支付态，不是订单态。
const ORDER_STATUS_PENDING = 1
const ORDER_STATUS_DELIVERING = 2
const ORDER_STATUS_COMPLETED = 4
const ORDER_STATUS_CANCELLED = 5

function shouldShowStockPrepPrompt(order) {
  if (!order) return false
  if (order.status === ORDER_STATUS_COMPLETED || order.status === ORDER_STATUS_CANCELLED) return false
  // 支付态 REFUNDED 不代表订单终态：单笔流水退款可以保留订单继续履约。
  return (order.status === ORDER_STATUS_PENDING || order.status === ORDER_STATUS_DELIVERING)
}

/**
 * 备货情况文案（契约 C4）：后端 `stockPrep` 投影 → 一句话。
 * 判据 = 凭据上的需求快照 − 已预留（不是 `inventory.quantity`）；这里**只展示**，
 * 真正拦住"少扣一点先把单结了"的是完成配送时那次出库校验（提示可能过期）。
 */
function buildStockPrepText(prep, orderItems = []) {
  if (!prep) return ''
  if (prep.ready === true) return '已备齐'
  const parts = []
  ;(prep.items || []).forEach((it) => {
    const matched = it.productId != null && orderItems.find(row => String(row.productId) === String(it.productId))
    parts.push(`${it.productName || '商品'} 还缺 ${it.shortage} ${itemUnit(matched || it)}`)
  })
  if (prep.itemsWithoutCredential > 0) parts.push('有商品还没登记备货')
  return parts.length ? ('还缺：' + parts.join('、')) : ''
}

/**
 * 「回桶」这一行的标签与数值。
 *
 * ⚠️ [2026-09-26] 这里以前读的是 `order.expectedReturnBarrels` —— **后端从来没有这个字段**
 * （全仓 grep 零命中），于是"预计回桶"永远渲染 `0个`：续购单看着像"不用回桶"。
 * 现改用真实字段，三种情形分别是：
 *   · **首单**（`firstBarrelOrder`，与完成配送页同一判据）：压根没有旧桶可回 —— 只说"无需回桶"、
 *     不给数字。产品原话：「第一次送达桶确实不需要回收，把第一次桶送达时的默认回桶值取消掉」。
 *   · **还没送到**：给的是**默认回收数**，逐条明细取后端算好的 `suggestedReturnQty`
 *     （= 客户手上已有的旧桶；**本单新买押金的桶不算**，见下面 buildReturnPlan 的注释），
 *     与完成配送页默认填的那个数是同一个口径。它是默认值、不是规则，实际收回多少由配送员填。
 *   · **已送达 / 已完成**：`returnBucketQty` 这时已被完成配送写成**实际回收数**，再叫"预计"就错了
 *     —— 改成"已回桶"，差量见桶异常单。
 */
function buildReturnPlan(order) {
  if (order.firstBarrelOrder === true) {
    return { returnLabel: '回桶', returnValue: '押金桶 · 无需回桶' }
  }
  const delivered = order.status === 3 || order.status === 4
  if (delivered) {
    const actual = Number(order.returnBucketQty) || 0
    return { returnLabel: '已回桶', returnValue: actual + ' 个' }
  }
  // 逐条累加后端的默认回收数（`barrelItem` 由后端按 util/BarrelScope 下发）。
  // ⚠️ 不能用 `deliveryBucketQty`（本单送出总桶数）：本单**新买押金**的那几个不回收，
  // 混合单（旧桶换水 + 新买押金桶）用送出数会多报 —— 产品口径：「新付押金买的桶不需要计入回收，
  // 但是非本次订单产生押金的桶则默认计入回收」。
  const expected = (order.items || [])
    .filter(it => it.barrelItem === true)
    .reduce((sum, it) => sum + (Number(it.suggestedReturnQty) || 0), 0)
  // 没有旧桶可回（首单之外：瓶装水单、客户手上没桶）→ 没有"回桶"这回事，整行留空由 wxml 隐藏
  if (expected <= 0) return { returnLabel: '', returnValue: '' }
  return { returnLabel: '预计回桶', returnValue: expected + ' 个' }
}

// 纯展示用：订单状态数字 → 徽章 CSS class（仅控制颜色，不承载业务逻辑）
const STATUS_CLASS_MAP = {
  1: 'pending',     // 待配送
  2: 'delivering',  // 配送中
  3: 'delivered',   // 已送达
  4: 'completed',   // 已完成
  5: 'cancelled'    // 已取消
}

// ISO-8601 → 「MM-DD HH:mm」。
// ⚠️ 这是**纯展示切分**，不是时间计算，也绝不能写成 `new Date(str.replace(/-/g,'/'))`：
// 仓库明令禁止那种写法（AGENTS.md §8.7，时间一律按 ISO 解析）。
// 解析失败就原样返回，不编造时间。
function formatTime(v) {
  if (!v || typeof v !== 'string') return ''
  const parts = v.split('T')
  if (parts.length < 2) return v
  const time = parts[1].slice(0, 5)
  const date = parts[0].length >= 10 ? parts[0].slice(5, 10) : parts[0]
  return date + ' ' + time
}

// 支付状态「已付款」= 2（PaymentStatus.PAID）。
// 只做**一个等值判断**（决定要不要出现「退款」按钮），不是映射表 ——
// 文案一律渲染后端下发的 statusText / methodText，前端不维护状态字典。
const PAY_STATUS_PAID = 2
const { orderActions } = require('../../utils/order-actions')

// 2026-10-07：读取只认当前页面/订单/登录身份；正常续期换 token 不视为换人。
function staffSession() {
  const app = getApp(), g = app.globalData || {}, u = g.userInfo || {}
  return { app, generation: app._loginGeneration || 0,
    key: JSON.stringify([!!g.accessToken, g.isLogin, u.staffId, u.role, u.stationId, u.bindStatus]) }
}
const MORE_ACTIONS = {
  onReport: 'canReport', onTransfer: 'canTransfer', onCancelTransfer: 'canWithdrawTransfer',
  onReturnToStation: 'canReturn', onRequestCancel: 'canRequestCancel'
}
// 与现有 confirm-offline-pay 的角色、履约站、自身分配、现金及状态守卫一致。
function canCollect(order, user = {}) {
  return canConfirmCash(order, user)
}

const appearance = require('../../utils/spring-appearance')

Page({
  ...wrapUploadRecovery({
  ...colleaguePicker,
  behaviors: [imageDisplay],
  onDisplayImageError(e) { return imageDisplay.methods.onDisplayImageError.call(this, e) },
  data: {
    orderId: null,
    order: {},
    loading: true,
    detailError: '',
    detailOutcomeText: '',
    writePending: false,
    writeUnknown: false,
    writeRecoveryText: '',
    writeVerifiedText: '',
    canRetryReport: false,
    // 楼梯凭证（v43）：站长与配送员都能看、都能补传；不强制，所以"没有也不拦"
    floorPhotos: [], floorPhotosState: 'idle',
    floorUploading: false,
    /**
     * 送达凭证（[2026-09-26] 原名「签收凭证」）：配送员在完成配送页拍的 `order_image.type = 1`
     * 那几张。**只读**（站长要看"到底送到了没有"，不该由站长替配送员补拍送达现场）。
     */
    deliveryPhotos: [], deliveryPhotosState: 'idle',
    /** 已送达/已完成但没有送达照片时，给一句实话（判据在 loadOrderDetail 里算，见那里的注释） */
    showNoDeliveryProofTip: false,
    // 支付流水（2026-09-18）：只对站长展示（后端端点本身也是 STATION_MANAGER 专属）
    payments: [],
    canRefundPayment: false,
    paymentsState: 'idle',
    // 店员角色（决定要不要给「客户拒付」入口；后端端点本身是 STATION_MANAGER 专属，前端只是别画出来）
    isManager: false,
    refusalBusy: false,
    // 撤回转单（2026-09-29 清单2）：防连点，文案在按钮上换「撤回中…」
    cancelTransferBusy: false,
    // 更多操作弹层（2026-10-07 #11，docs/design/36 §3）：纯 UI 状态。
    // hasMoreActions 在 loadOrderDetail 里按既有 can* 判据算好 —— 判据一处（utils/order-actions），
    // 这里只是"有没有任何一个低频动作可显示"，不产生新业务判断。
    showMoreActions: false,
    actionBusy: false,
    hasMoreActions: false
  },

  onLoad(options) {
    if (options.id) {
      this.setData({ orderId: options.id })
    }
    if (/^[1-9][0-9]*$/.test(String(options.refusalExceptionId))) {
      this.setData({ refusalExceptionId: String(options.refusalExceptionId) })
    }
  },

  onGoInventory(e) {
    if (!this._isCurrent(this._orderContext) || this.data.loading || this.data.detailError) return
    const url = inventoryUrl(this.data.order, getApp().globalData.userInfo, e.currentTarget.dataset.id)
    if (url) wx.navigateTo({ url })
  },

  onCallStockStation() {
    const ctx = this._orderContext
    return callStockStation(this.data.order, getApp().globalData.userInfo, get, () => this._isCurrent(ctx))
  },

  onShow() {
    appearance.show(this)
    if (this._unloaded) return
    this._hidden = false
    const app = getApp()
    if (!app.canAccessStationBusiness()) {
      app.routeByRole(true)
      return
    }
    // 角色判定与其它站长页同源（coordination 的 checkRole）
    const role = (app.globalData.userInfo || {}).role || ''
    this.setData({ isManager: role === 'STATION_MANAGER' || role === 'manager' })
    // 从完成配送页返回时刷新
    if (this.data.orderId) {
      return this.loadOrderDetail(this.data.orderId)
    }
  },

  // 原生返回离页走 onUnload；进入其他页/后台走 onHide，统一关闭弹层并失效旧回调。
  onHide() {
    this.closeColleaguePicker()
    appearance.hide(this)
    this._hidden = true
    this._lifeVersion = (this._lifeVersion || 0) + 1
    this.setData({ showMoreActions: false, actionBusy: false, cancelTransferBusy: false, refusalBusy: false, writePending: false })
    ;(this._dialogs || new Set()).forEach(cancel => cancel())
    this._dialogs = new Set()
    this._actionTask = null
    if (this._loadingTask) { wx.hideLoading(); this._loadingTask = null }
  },

  onUnload() {
    appearance.hide(this)
    this.onHide()
    this._unloaded = true
  },

  _context(id = this.data.orderId) {
    return { id, life: this._lifeVersion || 0, session: staffSession() }
  },

  _isCurrent(ctx) {
    if (!ctx || this._hidden || this._unloaded || ctx.life !== (this._lifeVersion || 0)
      || String(ctx.id) !== String(this.data.orderId)) return false
    const now = staffSession()
    return ctx.session.app === now.app && ctx.session.generation === now.generation
      && ctx.session.key === now.key && now.app.canAccessStationBusiness()
      && (ctx.readVersion == null || ctx.readVersion === (this._detailVersion || 0))
  },

  // 页面失效只取消 UI 回调；已经发出的请求须等响应，不能在返回页面后再次提交。
  _sameOrderSession(ctx) {
    if (!ctx || String(ctx.id) !== String(this.data.orderId)) return false
    const now = staffSession()
    return ctx.session.app === now.app && ctx.session.generation === now.generation
      && ctx.session.key === now.key && now.app.canAccessStationBusiness()
  },

  _pendingWrite() {
    return Array.from(this._pendingWrites || []).find(ctx => this._sameOrderSession(ctx))
  },

  _syncWriteBusy() {
    const pending = this._pendingWrite()
    const record = writeRecovery.read(this.data.orderId)
    this.setData({ writePending: !!pending || !!(record && record.phase === 'pending'),
      writeUnknown: !!(record && record.phase === 'unknown'), writeRecoveryText: writeRecovery.message(record),
      canRetryReport: !!(record && record.phase === 'unknown' && writeRecovery.reportPayload(record)),
      actionBusy: !!pending || !!record || !!this._actionTask,
      cancelTransferBusy: !!pending && pending.actionName === 'onCancelTransfer',
      refusalBusy: !!pending && pending.actionName === 'onRefusalWriteOff' })
  },

  _blockPendingWrite() {
    const record = writeRecovery.read(this.data.orderId)
    if (!this._pendingWrite() && !record) return false
    this._syncWriteBusy()
    wx.showToast({ title: record && record.phase === 'unknown' ? '原操作结果待核实，请勿重复提交' : '操作仍在处理中，请稍候', icon: 'none' })
    return true
  },

  _actionAllowed(name) {
    const order = this.data.order || {}, user = getApp().globalData.userInfo || {}
    if (MORE_ACTIONS[name]) return !!orderActions(order, user)[MORE_ACTIONS[name]]
    if (name === 'onConfirmCollection') return canCollect(order, user)
    if (name === 'onAcceptTransfer' || name === 'onRejectTransfer') return !!orderActions(order, user).canAcceptTransfer
    return name === 'onRefusalWriteOff' && (user.role === 'STATION_MANAGER' || user.role === 'manager')
      && order.status === 3 && !!order.needCollect
  },

  async _runOrderAction(name, work) {
    if (this._hidden || this._unloaded) return
    if (this._blockPendingWrite()) return
    if (this.data.loading || this.data.detailError || this._actionTask || !this._actionAllowed(name)
      || (this._orderContext && !this._isCurrent(this._orderContext))) return
    const ctx = this._context()
    ctx.actionName = name
    ctx.actionVersion = this._actionVersion = (this._actionVersion || 0) + 1
    ctx.current = () => this._isCurrent(ctx) && this._actionAllowed(name)
    this._actionTask = ctx
    this.setData({ showMoreActions: false, actionBusy: true })
    try { await work(ctx) } catch (err) {
      if (this._isCurrent(ctx)) wx.showToast({ title: err.message || '操作失败，请重试', icon: 'none' })
    } finally {
      if (this._actionTask === ctx) {
        this._actionTask = null
        if (this._isCurrent(ctx)) this._syncWriteBusy()
      }
    }
  },

  _actionDialog(ctx, options, sheet = false) {
    if (!ctx.current()) return Promise.resolve({ confirm: false })
    return new Promise(resolve => {
      const pending = this._dialogs || (this._dialogs = new Set())
      let settled = false
      const finish = result => {
        if (settled) return
        settled = true; pending.delete(cancel)
        resolve(ctx.current() ? result : { confirm: false })
      }
      const cancel = () => finish({ confirm: false })
      pending.add(cancel)
      try {
        const args = { ...(sheet ? options : { confirmColor: '#1264D6', cancelColor: '#637083', ...options }), success: finish, fail: cancel }
        if (sheet) wx.showActionSheet(args)
        else showBusinessModal(args)
      }
      catch (err) { cancel(); throw err }
    })
  },

  async _actionWrite(ctx, write) {
    if (!ctx.current() || this._blockPendingWrite()) return false
    const recovery = writeRecovery.begin(ctx.id, ctx.actionName, this.data.order || {})
    const pending = this._pendingWrites || (this._pendingWrites = new Set())
    pending.add(ctx)
    this._syncWriteBusy()
    this._loadingTask = ctx
    wx.showLoading({ title: '处理中…', mask: true })
    let failure
    try {
      await write()
      if (ctx.actionName === 'onCancelTransfer') this._withdrawOutcome = ctx
      return this._isCurrent(ctx)
    } catch (err) {
      failure = err
      // 2026-10-24：超时不等于拒绝。保留原订单记录并只开放核实，不能回到可直接重发的失败态。
      if (writeRecovery.uncertain(err)) return false
      throw err
    } finally {
      writeRecovery.finish(recovery, failure)
      pending.delete(ctx)
      if (this._loadingTask === ctx) { wx.hideLoading(); this._loadingTask = null }
      if (!this._hidden && !this._unloaded && this._sameOrderSession(ctx)) {
        this._syncWriteBusy()
        // 已返回同一订单时，由新页面读取最终结果，旧 handler 不再继续弹窗或导航。
        if (!this._isCurrent(ctx)) {
          await this.loadOrderDetail(ctx.id)
          if (failure && !writeRecovery.uncertain(failure) && !this._hidden && !this._unloaded && this._sameOrderSession(ctx)) {
            wx.showToast({ title: failure.message || '操作失败，请重试', icon: 'none' })
          }
        }
      }
    }
  },

  _actionBack(ctx) {
    setTimeout(() => { if (this._isCurrent(ctx) && ctx.actionVersion === this._actionVersion) wx.navigateBack() }, 1500)
  },

  /**
   * 【v60 接线】客户拒付 → 手工发起异常单 → 核销认损（**两步确认**）。
   *
   * <p>为什么在订单详情页做：拒付是**对着某一张单**发生的（已送达(3) + 待收款(1)），
   * 而「异常订单」页只能看到**已经存在**的异常 —— 它没法凭空知道你指的是哪张单。</p>
   *
   * <p>⚠️ 为什么分两步：第一步只**建单**（把事情记下来，可反悔），第二步才**核销**
   * ——历史核销会应收出账 / 撤销该单权益 / 等量记客户欠桶，且**不可撤销**；
   * 新凭据路径仅确认信用风险，保留欠款与独立资产（independentBusinessRules）。
   * 合成一步就是"点错一下钱和桶账一起动了"。这与响应里 `WRITE_OFF` 是终态、
   * 重复点会报错（而不是幂等跳过）是同一套口径。</p>
   */
  onRefusalWriteOff() {
    return this._runOrderAction('onRefusalWriteOff', async ctx => {
      const independent = this.data.order.independentBusinessRules
      let exId = this.data.refusalExceptionId
      if (exId) {
        const response = await get(MANAGER_EXCEPTIONS + '/' + exId + '/resolution')
        if (!ctx.current()) return
        const original = response && response.data
        if (!original || original.kind !== 'EXCEPTION' || String(original.caseId) !== exId
          || String(original.orderId) !== String(ctx.id) || original.canContinueRefusal !== true) {
          await this._actionDialog(ctx, { title: '原拒付事项已变化', content: '请返回异常详情查看最新进展。', showCancel: false })
          return
        }
      } else {
        const first = await this._actionDialog(ctx, {
          title: '登记收货后拒付', content: '确认顾客已收货，且明确拒绝付款。', confirmText: '登记异常'
        })
        if (!first.confirm || !ctx.current()) return
        this.setData({ refusalBusy: true })
        let response
        if (!await this._actionWrite(ctx, async () => { response = await post(MANAGER_EXCEPTIONS + '?orderId=' + ctx.id, { category: 'CUSTOMER_REFUSE', staffNote: '客户拒付' }) })) return
        exId = response && response.data && response.data.id
        if (!exId) {
          await this._actionDialog(ctx, { title: '异常登记结果待核对', content: '请在「异常订单」中查看这笔记录。', showCancel: false })
          return
        }
        this.setData({ refusalExceptionId: String(exId) })
      }
      const second = await this._actionDialog(ctx, {
        title: independent ? '确认拒付风险' : '核销认损',
        content: independent ? '欠款继续保留并追收；关闭线下付款，支付新单前须补款；暂停退押金，不扣押金、不撤桶权益。跨站押金冻结另由归属站核实。' : '确认后应收出账、撤销未归还桶权益并等量记欠桶。请核实本次实际损失。',
        confirmText: independent ? '确认拒付' : '确认核销', confirmColor: '#BD3328', cancelText: '稍后处理'
      })
      if (!ctx.current()) return
      if (!second.confirm) {
        wx.showToast({ title: '拒付异常待核实', icon: 'none' })
        await this.loadOrderDetail(ctx.id); return
      }
      if (!await this._actionWrite(ctx, () => post(MANAGER_EXCEPTIONS + '/' + exId + '/write-off', {
        managerNote: independent ? '客户拒付，站长确认信用风险；欠款继续追收' : '客户拒付，站长核销认损'
      }))) return
      wx.showToast({ title: '已登记处理', icon: 'success' })
      await this.loadOrderDetail(ctx.id)
    })
  },

  // 加载订单详情
  async loadOrderDetail(id) {
    if (this._hidden || this._unloaded) return
    if (this.data.orderId == null) this.setData({ orderId: id })
    const ctx = this._context(id)
    ctx.readVersion = this._detailVersion = (this._detailVersion || 0) + 1
    if (!this._isCurrent(ctx)) return
    if (this._actionTask && !this._isCurrent(this._actionTask)) {
      ;(this._dialogs || new Set()).forEach(cancel => cancel())
      this._actionTask = null
      if (this._loadingTask) { wx.hideLoading(); this._loadingTask = null }
      this.setData({ actionBusy: false, cancelTransferBusy: false, refusalBusy: false })
    }
    this._syncWriteBusy()
    if (!this._sameOrderSession(this._withdrawOutcome)) this._withdrawOutcome = null
    this.setData({ loading: true, detailError: '', writeVerifiedText: '',
      detailOutcomeText: this._withdrawOutcome ? '已撤回转单，订单仍由你配送' : '',
      showMoreActions: false, floorPhotos: [], floorPhotosState: 'idle', deliveryPhotos: [], deliveryPhotosState: 'idle', payments: [], canRefundPayment: false, paymentsState: 'idle' })

    try {
      const res = await getOrderDetail(id)
      if (!this._isCurrent(ctx)) return
      const order = res.data
      if (!order || String(order.id) !== String(id) || (res.code != null && res.code !== 0 && res.code !== 200)) {
        this.setData({ loading: false, detailError: '订单详情未核实，请重新读取' }); return false
      }
      const verified = writeRecovery.reconcile(id, order)

      // 状态文案、支付方式文案、是否需现场收款、转单状态：全部由后端计算下发。
      // 注意：此前这里读取的 transferStatus / returnStatus / isTransferTarget 三个字段
      // 后端 Orders 根本不存在（与 collected 同类问题），导致「转单中/退回申请/待你确认」
      // 标签永远不显示。现改用后端 transferPending / transferText。
      let notes = []
      if (order.specialNote) {
        notes = order.specialNote.split('\n').filter(n => n.trim())
      }

      const labels = []
      if (order.needCollect) labels.push({ type: 'offline', text: '线下' })
      const viewerRole = (getApp().globalData.userInfo || {}).role
      const managerView = viewerRole === 'STATION_MANAGER' || viewerRole === 'manager'
      if (order.transferPending && !(managerView && order.transferPendingSubKind === 'TRANSFER')) {
        labels.push({ type: 'transfer', text: order.transferText })
      }

      // 动作判据一处（utils/order-actions）：订单对象里展开的同一份 acts 既驱动主按钮，
      // 也驱动「更多操作」弹层有没有内容（hasMoreActions = 任一低频动作可显示）。
      const acts = orderActions(order, getApp().globalData.userInfo)
      const totalAmountText = moneyText(order.totalAmount)
      const collectAmountText = order.needCollect === true ? moneyText(order.collectAmount) : ''
      const collectFullAmount = !!collectAmountText && collectAmountText !== '¥0.00' && collectAmountText === totalAmountText
      this._orderContext = ctx

      this.setData({
        order: {
          ...order,
          contactName: orderContactName(order),
          items: withItemUnits(order.items),
          ...acts,
          canCollect: canCollect(order, getApp().globalData.userInfo),
          statusText: order.statusText || '',
          statusClass: STATUS_CLASS_MAP[order.status] || 'default',
          customerNotePreview: employeeCustomerNotePreview(order),
          notes,
          paymentMethodText: order.payMethodText || '',
          isOffline: !!order.needCollect,
          labels,
          isTransfer: !!order.transferPending,
          // 当前地址的楼层信息并非订单快照，文本不一致时不能混在目的地下。
          floorText: order.addressSnapshot && order.addressDetail === order.addressSnapshot ? buildFloorText(order) : '',
          // 2026-11-10：原来收齐余款后主金额会跳成订单总额。两项各用后端金额，收款前后总额含义一致。
          // 已知应收等于订单金额时合并展示，避免普通现金单把同一个数字写两遍。
          amountText: totalAmountText || '待核实',
          collectAmountText: order.needCollect === true ? (collectAmountText || '待核实') : '',
          collectFullAmount,
          payChipClass: order.needCollect ? 'need' : (order.payState === 'PAID' ? 'paid' : 'plain'),
          // 备货情况（契约 C4）：出发前/上门前用一句话说清"这单备齐了没、还缺哪些商品"。
          // 与金额、状态文案一样取自后端投影（stockPrep），前端不拿 inventory.quantity 自己推算。
          stockAction: stockHandoff(order, getApp().globalData.userInfo),
          stockPrepText: shouldShowStockPrepPrompt(order)
            ? buildStockPrepText(order.stockPrep, order.items || []) : '',
          // 楼层上报（v43）：显示成两行（配送员上报 / 地址里填的），不一致时打一个提示标。
          // ⚠️ 这只是**给人看的提示**；"标记"的权威记录在收益明细的 note 里（后端生成，见 docs/design/18 §4）。
          reportedFloorText: order.reportedFloor ? ('配送员上报 ' + order.reportedFloor + ' 层') : '',
          floorMismatch: !!(order.reportedFloor && order.addressFloor
            && Number(order.reportedFloor) !== Number(order.addressFloor)),
          // 「送达凭证」的空态提示条件（[2026-09-26]）：只在这单**已经送到**（已送达 3 / 已完成 4）
          // 却又没有照片时，才说"配送员没拍"。
          // ⚠️ 这是**展示判据**，不是状态文案映射表 —— 状态中文仍一律渲染后端下发的 `statusText`；
          //    在 js 里比而不是在 wxml 里比，是为了让 wxml 不出现数字含义（改状态编号时只改这一处）。
          showNoDeliveryProofTip: order.status === 3 || order.status === 4,
          // 回桶行（见 buildReturnPlan 的注释：这一行以前永远显示 0 个）
          ...buildReturnPlan(order)
        },
        loading: false, detailError: '', detailOutcomeText: '', writeVerifiedText: verified,
        // 「更多操作」按钮有没有内容：任一低频动作可显示即 true（判据与弹层条目一一对应）。
        // 拒付三件套与 wxml 同一组条件：站长 + 已送达(3) + 还要收款。
        hasMoreActions: !!(acts.canReport || acts.canTransfer || acts.canWithdrawTransfer
          || acts.canReturn || acts.canRequestCancel
          || (managerView && order.status === 3 && order.needCollect)),
        showMoreActions: false
      })
      this._syncWriteBusy()
      this._withdrawOutcome = null
      this.loadFloorPhotos(id, ctx)
      // 送达凭证（原名"签收凭证"，[2026-09-26] 改名）：配送员在完成配送页拍的那几张，
      // 客户说"没收到水"时站长能在这里看到（此前只有顾客端能看到，站长端一张都看不到）
      this.loadDeliveryPhotos(id, ctx)
      this.loadPayments(id, ctx)
      return true
    } catch (err) {
      if (!this._isCurrent(ctx)) return
      console.error('加载订单详情失败:', err)
      this.setData({ loading: false, detailError: err.message || '加载失败' })
      wx.showToast({ title: this._withdrawOutcome ? '已撤回，但详情刷新失败，请重新加载' : (err.message || '加载失败'), icon: 'none' })
      return false
    } finally {
      // 最新读取在途中失效时仍需解除等待；旧请求不能结束后来一次读取。
      if (!this._hidden && !this._unloaded && ctx.readVersion === this._detailVersion && !this._isCurrent(ctx)) {
        this.setData({ order: {}, loading: false, detailError: '订单或办理身份已变化，请重新加载。',
          detailOutcomeText: '', hasMoreActions: false, showMoreActions: false })
      }
    }
  },

  onRetryDetail() {
    if (this._hidden || this._unloaded || this.data.loading || this._pendingWrite()) return
    const app = getApp()
    if (!app.canAccessStationBusiness()) { app.routeByRole(true); return }
    const record = writeRecovery.read(this.data.orderId)
    if (record && record.phase === 'pending') return
    return this.loadOrderDetail(this.data.orderId)
  },

  onVerifyOrderWrite() { this._syncWriteBusy(); return this.onRetryDetail() },
  onReturnToTasks() { wx.switchTab({ url: '/pages/home/index' }) },

  // 拨打电话
  onCallPhone() {
    const phone = this.data.order.receiverPhone || this.data.order.customerPhone
    if (phone) {
      wx.makePhoneCall({ phoneNumber: phone })
    }
  },

  // 复制地址
  onCopyAddress() {
    const address = this.data.order.addressSnapshot
    if (address) {
      wx.setClipboardData({
        data: address,
        success: () => {
          wx.showToast({ title: '地址已复制', icon: 'success' })
        }
      })
    } else {
      wx.showToast({ title: '本单地址未提供，请核实', icon: 'none' })
    }
  },

  // ══ 更多操作弹层（2026-10-07 #11，docs/design/36 §3）══
  // 纯 UI 状态切换；业务动作仍走原处理器（onReport/onTransfer/…，一行未动）。
  onOpenMoreActions() {
    if (this._hidden || this._unloaded) return
    if (this._blockPendingWrite()) return
    if (this.data.loading || this.data.detailError || this._actionTask || !this.data.hasMoreActions) return
    const ctx = this._context()
    if (!this._isCurrent(ctx) || (this._orderContext && !this._isCurrent(this._orderContext))) return
    this._sheetContext = ctx
    this.setData({ showMoreActions: true })
  },

  onCloseMoreActions() {
    this._sheetContext = null
    this.setData({ showMoreActions: false })
  },

  onSheetTouchMove() {},

  // 2026-10-07：只分发真实条目；关闭后到达的第二次 tap、换身份后的旧条目均不执行。
  onMoreAction(e) {
    const name = e && e.currentTarget && e.currentTarget.dataset.act
    if (!this.data.showMoreActions || !this._isCurrent(this._sheetContext) || !this._actionAllowed(name)) return
    this.onCloseMoreActions()
    return this[name]()
  },

  onConfirmCollection() {
    return this._runOrderAction('onConfirmCollection', async ctx => {
      const content = collectionPrompt(this.data.order)
      const amount = moneyText(this.data.order.collectAmount == null ? this.data.order.totalAmount : this.data.order.collectAmount)
      if (!content) { wx.showToast({ title: '收款金额待核实，请刷新订单后确认', icon: 'none' }); return }
      const answer = await this._actionDialog(ctx, {
        title: '确认收款', content, confirmText: '确认收款', confirmColor: '#1264D6'
      })
      if (!answer.confirm || !ctx.current()) return
      if (moneyText(this.data.order.collectAmount == null ? this.data.order.totalAmount : this.data.order.collectAmount) !== amount) {
        wx.showToast({ title: '收款金额已变化，请重新核对后确认', icon: 'none' }); return
      }
      if (!await this._actionWrite(ctx, () => confirmCollection(ctx.id))) return
      wx.showToast({ title: '收款成功', icon: 'success' })
      await this.loadOrderDetail(ctx.id)
    })
  },

  // 导航使用下单快照；没有可用坐标时，先让员工核对地址再手动选点。
  onNavigate() {
    const order = this.data.order
    if (this.data.loading || this.data.detailError || !order.id || String(order.id) !== String(this.data.orderId) ||
        (this._orderContext && !this._isCurrent(this._orderContext))) return
    const context = { ...this._context(), readVersion: this._detailVersion || 0 }
    openDeliveryLocation(order, () => this._isCurrent(context))
  },

  // 完成配送
  onComplete() {
    if (this._hidden || this._unloaded) return
    if (this._blockPendingWrite()) return
    if (this.data.loading || this.data.detailError || this._actionTask
      || (this._orderContext && !this._isCurrent(this._orderContext))) return
    if (!orderActions(this.data.order, getApp().globalData.userInfo).canComplete) {
      wx.showToast({ title: '当前订单不可完成配送，请刷新', icon: 'none' })
      return
    }
    wx.navigateTo({
      url: `/pages/order/complete?id=${this.data.orderId}`
    })
  },

  // 异常反馈（[2026-09-27] 改为调用共享实现：原因文案与上报逻辑与首页「配送遇到问题」共用一份，
  // 见 utils/delivery-problem.js —— 原因会被后端原样写进订单备注、站长照着那行字看，
  // 两处各维护一份迟早对不上。）
  onReport() {
    return this._runOrderAction('onReport', ctx => reportDeliveryProblem(ctx.id, this._reportOptions(ctx)))
  },

  _reportOptions(ctx) {
    return { order: this.data.order, isCurrent: ctx.current,
      dialog: (options, sheet) => this._actionDialog(ctx, options, sheet),
      onStateChange: () => this._syncWriteBusy(), onDone: () => this.loadOrderDetail(ctx.id),
      setLoading: active => {
        if (active) { this._loadingTask = ctx; wx.showLoading({ title: '反馈处理中…', mask: true }) }
        else if (this._loadingTask === ctx) { wx.hideLoading(); this._loadingTask = null }
      } }
  },

  async onRetryReport() {
    if (this._hidden || this._unloaded || this.data.loading || this._actionTask) return
    const record = writeRecovery.read(this.data.orderId)
    if (!record || record.phase !== 'unknown' || !writeRecovery.reportPayload(record)) { this._syncWriteBusy(); return }
    const ctx = this._context()
    // 原反馈按原身份/原键核实，不按后来订单状态猜第一次未执行。
    ctx.current = () => this._isCurrent(ctx)
    this._actionTask = ctx
    try { return await reportDeliveryProblem(ctx.id, this._reportOptions(ctx)) }
    finally { if (this._actionTask === ctx) { this._actionTask = null; if (this._isCurrent(ctx)) this._syncWriteBusy() } }
  },

  onAcceptTransfer() {
    return this._runOrderAction('onAcceptTransfer', async ctx => {
      const answer = await this._actionDialog(ctx, { title: '同意转单', content: '确定接手此转单？接手后你将成为该订单配送员。', confirmText: '同意', confirmColor: '#1264D6' })
      if (!answer.confirm || !ctx.current()) return
      const { API } = require('../../config/api')
      if (!await this._actionWrite(ctx, () => post(`${API.DELIVERY_TRANSFER}/${ctx.id}/claim`))) return
      wx.showToast({ title: '已接手', icon: 'success' })
      this._actionBack(ctx)
    })
  },

  onRejectTransfer() {
    return this._runOrderAction('onRejectTransfer', async ctx => {
      const answer = await this._actionDialog(ctx, { title: '拒绝转单', content: '确定拒绝此转单申请？', confirmText: '拒绝', confirmColor: '#BD3328' })
      if (!answer.confirm || !ctx.current()) return
      const { API } = require('../../config/api')
      if (!await this._actionWrite(ctx, () => post(`${API.DELIVERY_TRANSFER}/${ctx.id}/reject`))) return
      wx.showToast({ title: '已拒绝', icon: 'success' })
      this._actionBack(ctx)
    })
  },

  // 撤回转单（2026-09-29 拍板 清单2）：双方同意制下发起人反悔的正门。
  // 详情此前只有「转给同事」没有任何反悔出口 —— 转单申请发出去就只能等对方拒绝。
  // 后端判权：发起人本人或本站站长（cancelTransfer），前端不判、点了由后端回话。
  // 入口只画在 transferPendingSubKind === 'TRANSFER'（同事转让）时：退回站长 / 站内取消申请
  // 同为 STAFF 类型但各有各的决策路径（审批页签的同意/拒绝、取消申请的撤销），
  // 站间指定退回走协调页的「召回/退回」另一套动作 —— 都不挂这个按钮。
  onCancelTransfer() {
    return this._runOrderAction('onCancelTransfer', async ctx => {
      const answer = await this._actionDialog(ctx, {
        title: '撤回转单', content: '撤回后仍由原配送员负责，对方将不再收到这条转单申请。', confirmText: '撤回', confirmColor: '#BD3328'
      })
      if (!answer.confirm || !ctx.current()) return
      this.setData({ cancelTransferBusy: true })
      if (!await this._actionWrite(ctx, () => cancelTransferOrder(ctx.id))) return
      const refreshed = await this.loadOrderDetail(ctx.id)
      if (refreshed && this._isCurrent(ctx)) wx.showToast({ title: '已撤回，订单仍归你配送', icon: 'success' })
    })
  },

  // 转给同事（直转本站配送员）
  onTransfer() {
    return this._runOrderAction('onTransfer', async ctx => {
      const user = getApp().globalData.userInfo || {}
      let result
      // 同事目录是读取，不能把它的超时登记成订单写入结果未知。
      result = await getTransferCandidates()
      if (!ctx.current()) return
      if (!result || !Array.isArray(result.data) || (result.code != null && ![0, 200].includes(result.code))) throw Error('同事名单暂未读到')
      const colleagues = result.data.filter(s => s && s.id && String(s.id) !== String(user.staffId)
        && String(s.id) !== String((this.data.order || {}).deliveryStaffId))
      if (!colleagues.length) {
        await this._actionDialog(ctx, { title: '暂无同事', content: '本站暂无其他在职配送员可转让', showCancel: false }); return
      }
      const itemList = colleagueLabels(colleagues)
      const picked = itemList.length > 6 ? await this.pickColleague(itemList) : await this._actionDialog(ctx, { itemList }, true)
      const target = colleagues[picked.tapIndex]
      if (!target || !ctx.current()) return
      const answer = await this._actionDialog(ctx, { title: '转给同事', content: `申请由${itemList[picked.tapIndex]}接手？对方同意后生效。`, confirmText: '申请转单' })
      if (!answer.confirm || !ctx.current()) return
      if (!await this._actionWrite(ctx, () => transferOrder(ctx.id, { deliveryStaffId: target.id, reason: '配送员转让' }))) return
      // 后端只建立待确认申请，订单仍由原配送员负责；不能宣称已经改派。
      wx.showToast({ title: '已申请，等 ' + target.name + ' 同意', icon: 'none' })
      this._actionBack(ctx)
    })
  },

  // 退回站长
  onReturnToStation() {
    return this._runOrderAction('onReturnToStation', async ctx => {
      const answer = await this._actionDialog(ctx, {
        title: '退回站长', content: '提交退回申请，待站长确认后重新分配。确认前订单仍由你负责。', confirmText: '确认退回'
      })
      if (!answer.confirm || !ctx.current()) return
      if (!await this._actionWrite(ctx, () => returnToStation(ctx.id, { reason: '配送员退回站长' }))) return
      wx.showToast({ title: '已申请，等待站长确认', icon: 'success' })
      this._actionBack(ctx)
    })
  },

  // 外派订单：临时指派给其他水站配送
  async onDispatchOrder() {
    const id = this.data.orderId
    const ctx = this._context(id)
    const app = getApp()
    const myStationId = (app.globalData.userInfo || {}).stationId

    // 获取其他水站列表
    const { get } = require('../../utils/request')
    const { API } = require('../../config/api')
    let stationList = []
    // [2026-09-20] 同 home/index.js 的 onMediateToColleague：原来失败只 console.error，
    // 然后把"没查到"说成「暂无其他营业中的水站可外派」—— 站长会以为真的没有可派的水站。
    let loadError = ''
    try {
      const res = await get(API.STATION_SEARCH, {})
      stationList = (res.data || []).filter(s => s.id !== myStationId && s.status === 1)
    } catch (e) {
      loadError = (e && e.message) || '网络异常'
      console.error('加载水站列表失败:', e)
    }

    if (!this._isCurrent(ctx)) return
    if (loadError) {
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '知道了',
        title: '加载失败',
        content: '没能取到水站列表（' + loadError + '），请稍后重试',
        showCancel: false
      })
      return
    }
    if (stationList.length === 0) {
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '知道了', title: '无可外派水站', content: '暂无其他营业中的水站可外派', showCancel: false })
      return
    }

    const itemList = stationList.map(s => s.name || ('水站' + s.id))
    const onStationPicked = async (res) => {
        if (!this._isCurrent(ctx) || !res || !Number.isInteger(res.tapIndex) || !stationList[res.tapIndex]) return
        const targetStation = stationList[res.tapIndex]
        // 二次确认：显示风险提醒
        const confirm = await new Promise(resolve => {
          showBusinessModal({ cancelColor: '#637083',
            title: '确认外派',
            content: `将本单外派给「${targetStation.name}」。对方接单后负责本次配送和客户沟通；客户在本站的桶、水票和押金不转移。`,
            confirmText: '确定外派',
            confirmColor: '#1264D6',
            cancelText: '取消',
            success: (r) => resolve(r.confirm)
          })
        })
        if (!confirm || !this._isCurrent(ctx)) return

        wx.showLoading({ title: '外派中...' })
        try {
          await dispatchOrder(id, { targetStationId: targetStation.id, reason: '外派配送' })
          wx.hideLoading()
          wx.showToast({ title: '外派成功', icon: 'success' })
          setTimeout(() => { wx.navigateBack() }, 1500)
        } catch (err) {
          wx.hideLoading()
          wx.showToast({ title: err.message || '外派失败', icon: 'none' })
        }
    }
    if (itemList.length > 6) {
      return onStationPicked(await this.pickColleague(itemList, '选择外派水站'))
    }
    wx.showActionSheet({ itemList, success: onStationPicked })
  },

  // 申请取消订单（配送员）：**只有「配送中(2)」**能申请（wxml 的按钮条件与后端门槛一致），
  // 提交后订单状态不变，由站长审批；站长同意才走退款链。
  // ⚠️ 已送达(3) 申请不了（后端 isCancellable 排除，异常走「配送异常」）；
  //    待配送(1) 也不需要申请 —— 走「拒单」即可（不经审批）。
  onRequestCancel() {
    return this._runOrderAction('onRequestCancel', async ctx => {
      const reason = await this._actionDialog(ctx, {
        title: '申请取消订单', description: '申请需站长审批；同意后取消订单并按原单规则处理退款。请填写原因。', initialValue: '', editable: true, confirmText: '提交申请', placeholderText: '如：客户临时取消、车辆故障'
      })
      if (!ctx.current() || !reason.confirm) return
      if (!reason.content || !reason.content.trim()) { wx.showToast({ title: '请填写取消原因', icon: 'none' }); return }
      if (!await this._actionWrite(ctx, () => requestCancel(ctx.id, { reason: reason.content.trim() }))) return
      wx.showToast({ title: '已提交，等待站长审批', icon: 'success' })
      this._actionBack(ctx)
    })
  },

  // 解决订单：拒单并取消，触发退款
  async onResolveOrder() {
    const id = this.data.orderId
    // 严重警告：拒单会导致订单取消、退款、客户可能流失
    const confirm = await new Promise(resolve => {
      showBusinessModal({ cancelColor: '#637083',
        title: '确认拒单',
        content: '拒单将取消本单，并按原单规则处理退款和库存。独立押金不随取消自动退还；退款以实际结果为准。确认拒单？',
        confirmText: '确认拒单',
        confirmColor: '#BD3328',
        cancelText: '暂不拒单',
        success: (r) => resolve(r.confirm)
      })
    })
    if (!confirm) return

    // 必填拒单原因
    const reason = await new Promise(resolve => {
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '确认拒单',
        title: '拒单原因 (必填)',
        description: '原因将记录在订单备注中。', initialValue: '',
        editable: true,
        placeholderText: '如：地址偏远无法配送、暂时缺货',
        success: (r) => resolve(r.confirm ? r.content : ''),
        fail: () => resolve('')
      })
    })
    if (!reason || !reason.trim()) {
      wx.showToast({ title: '拒单原因不能为空', icon: 'none' })
      return
    }

    wx.showLoading({ title: '处理中...' })
    try {
      await resolveOrder(id, { reason: reason.trim() })
      wx.hideLoading()
      wx.showToast({ title: '订单已取消，请核对退款结果', icon: 'success' })
      setTimeout(() => { wx.navigateBack() }, 1500)
    } catch (err) {
      wx.hideLoading()
      wx.showToast({ title: err.message || '拒单未完成', icon: 'none' })
    }
  },

  /* ==================== 楼梯凭证（v43；[2026-09-26] 由「楼层凭证」改名）====================
   * 为什么站长也要能传：楼层补贴是给配送员的钱，与客户就楼层/爬楼有争议时（"你说的 6 楼呢"）
   * 这张照片是唯一的凭证；配送员当时没拍，站长可以事后补。
   * 照片**不强制**（产品决定），所以这里没有也不拦、只提示。
   * ⚠️ 名字跟配送员端对齐（那边叫「楼层与楼梯凭证」），别一处叫楼层、一处叫楼梯。
   */
  async loadFloorPhotos(orderId, context) {
    if (!orderId) return
    const ctx = context || this._context(orderId)
    if (ctx.readVersion == null) ctx.readVersion = this._detailVersion || 0
    const version = this._loadFloorPhotosVersion = (this._loadFloorPhotosVersion || 0) + 1
    const current = () => this._isCurrent(ctx) && version === this._loadFloorPhotosVersion
    if (!current()) return
    this.setData({ floorPhotosState: 'loading' })
    try {
      const res = await get(ORDER_IMAGE_BY_ORDER + '/' + orderId)
      if (!res || !Array.isArray(res.data)) throw new Error('楼梯凭证尚未核实')
      const photos = res.data
        .filter(img => Number(img.type) === 3)
        .map(img => img.url || img.objectName)
        .filter(Boolean)
      if (!current()) return
      this.setData({ floorPhotos: photos, floorPhotosState: 'ready' })
    } catch (e) {
      // 拉不到就不显示，不编造"没照片"
      if (!current()) return
      this.setData({ floorPhotosState: 'error' })
    }
  },

  onRetryFloorPhotos() { return this.loadFloorPhotos(this.data.orderId) },
  onRetryDeliveryPhotos() { return this.loadDeliveryPhotos(this.data.orderId) },

  onPreviewFloorPhoto(e) {
    const { index } = e.currentTarget.dataset
    wx.previewImage({ current: this.data.floorPhotos[index], urls: this.data.floorPhotos })
  },

  /**
   * 送达凭证（[2026-09-26] 加）：配送员完成配送时拍的 `order_image.type = 1`。
   *
   * <p>为什么站长端要能看：客户打电话说"没收到水"时，站长此前**一张照片都看不到**
   * （只有顾客端订单详情会列出全部图片）—— 这个凭证就成了只写给配送员自己看的东西。
   * 这里只读：送达现场该由当时在场的人拍，站长补拍没有证明力。</p>
   *
   * <p>与楼梯凭证共用同一个端点（`/api/order-images/by-order/{id}`，按 type 过滤），
   * 所以同一个响应查两次是无意义的重复请求 —— 但两个块的判据不同（type 1 / type 3），
   * 合成一个方法会让"哪个 type 是哪张图"散在参数里，宁可两次小请求。</p>
   */
  async loadDeliveryPhotos(orderId, context) {
    if (!orderId) return
    const ctx = context || this._context(orderId)
    if (ctx.readVersion == null) ctx.readVersion = this._detailVersion || 0
    const version = this._loadDeliveryPhotosVersion = (this._loadDeliveryPhotosVersion || 0) + 1
    const current = () => this._isCurrent(ctx) && version === this._loadDeliveryPhotosVersion
    if (!current()) return
    this.setData({ deliveryPhotosState: 'loading' })
    try {
      const res = await get(ORDER_IMAGE_BY_ORDER + '/' + orderId)
      if (!res || !Array.isArray(res.data)) throw new Error('送达凭证尚未核实')
      const photos = res.data
        .filter(img => Number(img.type) === 1)
        .map(img => img.url || img.objectName)
        .filter(Boolean)
      if (!current()) return
      this.setData({ deliveryPhotos: photos, deliveryPhotosState: 'ready' })
    } catch (e) {
      // 拉不到就不显示，不编造"没照片"（同 loadFloorPhotos 的口径）
      if (!current()) return
      this.setData({ deliveryPhotosState: 'error' })
    }
  },

  onPreviewDeliveryPhoto(e) {
    const { index } = e.currentTarget.dataset
    wx.previewImage({ current: this.data.deliveryPhotos[index], urls: this.data.deliveryPhotos })
  },

  onAddFloorPhoto() {
    const uploadOrderId = this.data.orderId
    const { upload, chooseImages, isUploadSessionCurrent } = require('../../utils/upload')
    const { API } = require('../../config/api')
    chooseImages({
      count: 3,
      sizeType: ['compressed'],
      success: async (res) => {
        if (Number(this.data.orderId) !== Number(uploadOrderId)) return
        this.setData({ floorUploading: true })
        const uploads = res.tempFilePaths.map(p => upload({
          filePath: p, session: res.uploadSession,
          url: API.ORDER_IMAGE_UPLOAD,
          name: 'file',
          // 3 = 楼层凭证（1 正常送达 / 2 异常）
          formData: { orderId: uploadOrderId, type: 3 }
        }).then(r => r.data))
        try {
          await Promise.all(uploads)
          if (!isUploadSessionCurrent(res.uploadSession) || Number(this.data.orderId) !== Number(uploadOrderId)) return
          await this.loadFloorPhotos(this.data.orderId)
          wx.showToast({ title: '已补传', icon: 'success' })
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

  /* ==================== 支付流水与手工退款（2026-09-18 接线）====================
   * 为什么只给站长看：两个端点都是后端 @RequireRole({"STATION_MANAGER"}) 专属
   * （GET /api/payments/by-order、PUT /api/payments/{id}/refund），
   * 配送员点了只会拿到 code=1「权限不足」—— 那属于"让用户白点"。
   *
   * ⚠️ 展示口径：方式 / 状态**一律渲染后端下发的 methodText / statusText**，金额用后端给的
   * amount 原值，前端**不做任何金额加减**（包括"合计已退多少"这类派生数字一律不做）——
   * 金额口径的唯一真相源是 orders / payment_record，见 AGENTS.md §6。
   * 这里唯一用到的数字判断是"状态是不是 2（已付款）"，它只决定「退款」按钮出不出现。
   */
  async loadPayments(orderId, context) {
    if (!orderId) return
    const ctx = context || this._context(orderId)
    if (ctx.readVersion == null) ctx.readVersion = this._detailVersion || 0
    const version = this._loadPaymentsVersion = (this._loadPaymentsVersion || 0) + 1
    const current = () => this._isCurrent(ctx) && version === this._loadPaymentsVersion
    if (!current()) return
    const app = getApp()
    // 非站长直接跳过，连请求都不发（端点本身也会拒）
    if (!app.isStationManager || !app.isStationManager()) {
      if (!current()) return
      this.setData({ payments: [], canRefundPayment: false, paymentsState: 'idle' })
      return
    }
    this.setData({ payments: [], canRefundPayment: false, paymentsState: 'loading' })
    try {
      const res = await get(PAYMENTS_BY_ORDER, { orderId: orderId })
      if (!res || !Array.isArray(res.data)) throw new Error('付款记录不完整')
      const list = res.data.map(p => ({
        id: p.id,
        methodText: p.methodText || '',
        statusText: p.statusText || '',
        amount: p.amount,
        amountText: p.amount === null || p.amount === undefined ? '' : ('¥' + p.amount),
        // 负数（退款冲正流水）标红，纯展示
        isRefund: Number(p.amount) < 0,
        // 2026-09-18：后端下的时间统一 ISO-8601，前端只做展示切分（见文件头 formatTime）
        timeText: formatTime(p.createTime),
        note: p.note || '',
        canRefund: p.canRefundComponents === true || Number(p.status) === PAY_STATUS_PAID
      }))
      if (!current()) return
      this.setData({ payments: list, canRefundPayment: true, paymentsState: 'ready' })
    } catch (err) {
      // 2026-10-28：失败曾隐藏整块，容易误认为没有记录；保持未知并允许重试。
      console.error('加载支付流水失败:', err)
      if (!current()) return
      this.setData({ payments: [], canRefundPayment: false, paymentsState: 'error' })
    }
  },

  onRetryPayments() {
    return this.loadPayments(this.data.order && this.data.order.id)
  },

  /**
   * 手工退款（站长）：二次确认 → 调 PUT /api/payments/{id}/refund → 成功后刷新本区块。
   *
   * ⚠️ 失败必须把**后端 message 原样显示出来**（用 showModal 而不是一闪而过的 toast）：
   * 「微信支付渠道未接入，无法自动原路退回，请线下退款并登记」这类文案是站长唯一的操作指引，
   * 弹个 toast 就消失等于没告诉他下一步该干什么。
   */
  onRefundPayment(e) {
    const { id, index } = e.currentTarget.dataset
    const pay = this.data.payments[index]
    if (!pay) return
    if (this.data.order.independentBusinessRules) {
      this.chooseRefundScope(id)
      return
    }

    showBusinessModal({ cancelColor: '#637083',
      title: '退款确认',
      content: '确定为这笔支付退款吗？\n\n支付方式：' + pay.methodText
        + '\n退款金额：' + pay.amountText
        + '\n\n退款按原支付方式退回：水票支付的会把票原路补回客户账户；'
        + '现金由你当面退还客户；微信渠道未接入，无法自动退回。',
      confirmText: '确认退款',
      confirmColor: '#BD3328',
      success: (res) => {
        if (!res.confirm) return
        this.doRefundPayment(id)
      }
    })
  },

  async chooseRefundScope(paymentId) {
    try {
      const res = await businessRules.refundPreview(paymentId)
      const scopes = res.data.scopes || []
      if (!scopes.length) {
        showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083', confirmText: '知道了', title: '暂不能退款', content: res.data.notice || '消费费用已经退完', showCancel: false })
        return
      }
      wx.showActionSheet({ itemList: scopes.map(s => s.label), success: (picked) => {
        const selected = scopes[picked.tapIndex]
        if (!selected) return
        const confirmation = {}
        if (selected.expectedRefundAmount != null) {
          const amount = Number(selected.expectedRefundAmount)
          if (!Number.isFinite(amount) || amount < 0) {
            showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '知道了', title: '重新核实', content: '退款金额无效，请重新预览并确认', showCancel: false }); return
          }
          confirmation.expectedRefundAmount = selected.expectedRefundAmount
        } else if (selected.confirmationRequired === true) {
          showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '知道了', title: '重新核实', content: '未取得确认金额，请重新预览并确认', showCancel: false }); return
        }
        if (selected.expectedTicketQty != null) confirmation.expectedTicketQty = selected.expectedTicketQty
        else if (res.data.expectedTicketQty != null) confirmation.expectedTicketQty = res.data.expectedTicketQty
        if (res.data.expectedTicketAmount != null) confirmation.expectedTicketAmount = res.data.expectedTicketAmount
        showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  title: selected.label, content: res.data.notice, confirmText: '实际退款', success: (r) => {
          if (r.confirm) this.doRefundPayment(paymentId, selected.scope, confirmation)
        } })
      } })
    } catch (err) { showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '知道了', title: '暂不能退款', content: err.message || '金额核实失败', showCancel: false }) }
  },
  async onEditDispatchQuote() {
    if (this._agreementQuoteBusy || this._hidden || this._unloaded) return
    const ctx = this._context()
    ctx.current = () => this._isCurrent(ctx)
    this._agreementQuoteBusy = true
    try {
      const res = await businessRules.getAgreement(ctx.id)
      if (!ctx.current()) return
      const current = res.data
      if (!current || !Object.keys(current).length) { wx.showToast({ title: '请先外派本单，再调整外包报价', icon: 'none' }); return }
      const amountText = current.serviceAmount == null ? '待核实' : '¥' + current.serviceAmount
      const r = await this._actionDialog(ctx, { confirmText: '保存报价', title: '调整本单外包服务报价', editable: true,
        description: '当前报价 ' + amountText + '，含水费、配送费、楼层费。桶补偿安排：' + (current.barrelNote || '待核实') + '。接收站确认后报价固定。',
        initialValue: current.serviceAmount == null ? '' : String(current.serviceAmount), placeholderText: '本单服务总报价（元）' })
      if (!r.confirm || !ctx.current()) return
      const value = Number(r.content)
      if (!String(r.content == null ? '' : r.content).trim() || !Number.isFinite(value) || value < 0) { wx.showToast({ title: '报价不合法', icon: 'none' }); return }
      await businessRules.quoteAgreement(ctx.id, { serviceAmount: value, barrelMode: current.barrelMode,
        barrelAmount: current.barrelAmount, note: '归属站调整本单外包报价' })
      if (ctx.current()) await this.loadOrderDetail(ctx.id)
    } catch (err) { if (ctx.current()) wx.showToast({ title: err.message || '报价未修改', icon: 'none' }) }
    finally { this._agreementQuoteBusy = false }
  },
  async onEditBarrelTerms() {
    if (this._agreementQuoteBusy || this._hidden || this._unloaded) return
    const ctx = this._context()
    ctx.current = () => this._isCurrent(ctx)
    this._agreementQuoteBusy = true
    try {
      const current = (await businessRules.getAgreement(ctx.id)).data
      if (!ctx.current() || !current) return
      const picked = await this._actionDialog(ctx, { itemList: ['净送桶补同型空桶', '净送桶按约定总金额折款'] }, true)
      if (!ctx.current() || ![0, 1].includes(picked.tapIndex)) return
      const mode = picked.tapIndex === 0 ? 'RETURN_EMPTY' : 'SETTLE_BARREL'
      const description = '预计净送 '+current.netBarrels+' 个桶；服务报酬仍为 ¥'+current.serviceAmount+'；客户押金仍在归属站。接收站确认后固定安排。'
      const r = await this._actionDialog(ctx, { confirmText: '保存安排', title: '确定净送桶补偿安排', editable: mode === 'SETTLE_BARREL',
        placeholderText: '桶折款总金额（元）', content: mode === 'RETURN_EMPTY' ? description : '', description: mode === 'SETTLE_BARREL' ? description : '',
        initialValue: mode === 'SETTLE_BARREL' && current.barrelAmount != null ? String(current.barrelAmount) : '' })
      if (!r.confirm || !ctx.current()) return
      if (mode === 'SETTLE_BARREL' && !/^\d+(\.\d{1,2})?$/.test(r.content || '')) { wx.showToast({ title: '金额不合法', icon: 'none' }); return }
      await businessRules.quoteAgreement(ctx.id, { serviceAmount: current.serviceAmount, barrelMode: mode,
        barrelAmount: mode === 'RETURN_EMPTY' ? 0 : Number(r.content), note: '归属站明确本单净送桶补偿安排' })
      if (ctx.current()) await this.loadOrderDetail(ctx.id)
    } catch (err) { if (ctx.current()) wx.showToast({ title: err.message || '安排不可用', icon: 'none' }) }
    finally { this._agreementQuoteBusy = false }
  },
  async doRefundPayment(paymentId, scope, confirmation = {}) {
    wx.showLoading({ title: '退款中...' })
    try {
      await put(PAYMENT_REFUND + paymentId + '/refund', { note: '站长手工退款', ...(scope ? { scope } : {}), ...confirmation })
      wx.hideLoading()
      wx.showToast({ title: '已退款', icon: 'success' })
      // 刷新支付流水区块（订单支付状态可能一起变了）
      await this.loadPayments(this.data.orderId)
      await this.loadOrderDetail(this.data.orderId)
    } catch (err) {
      wx.hideLoading()
      const msg = (err && err.message) ? err.message : '退款失败，请稍后重试'
      console.error('手工退款失败:', msg)
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  title: '退款未成功', content: msg, showCancel: false, confirmText: '知道了' })
    }
  }
}, 'order')
})
