const { showBusinessModal } = require('../../../utils/business-dialog')
const { updateBarrelRecordStatus, markRefundPaid, getRefundUndelivered, approveBarrelReturn, changeBarrelReturnArrangement, getReturnCompanionOrders, confirmPayment, getBarrelRefundEligibility, getBarrelHandoverEvidence } = require('../../../api/station-mgmt')
const businessRules = require('../../../api/business-rules')
const { getPendingReturnRecord, syncPendingReminder } = require('../../../utils/pending-reminder')
const { positiveId, readPage } = require('../../../utils/business-history-page')
const refundRecovery = require('../../../utils/barrel-refund-recovery')
const { referenceText } = require('../../../utils/display-message')

// 资格只是交款前的只读快照，现有退款写接口仍核对原渠道、状态和账目。
const CHANNEL_CASH = 'CASH'
const CHANNEL_ONLINE = 'ONLINE'
function session() {
  const app = getApp(), data = app.globalData || {}, user = data.userInfo || {}
  return { app, generation: app._loginGeneration || 0, identity: JSON.stringify([!!data.isLogin, user.staffId, user.role, user.stationId, user.bindStatus]),
    actor: String(user.stationId) + ':' + String(user.staffId) }
}
function sameSession(before) {
  const now = session()
  return before && before.app === now.app && before.generation === now.generation && before.identity === now.identity
}
function money(value) { const n = Number(value); return value !== null && value !== undefined && value !== '' && Number.isFinite(n) ? n.toFixed(2) : '待核实' }
function eventId(e) { return e && e.currentTarget && e.currentTarget.dataset.id }
function sameId(a, b) { return a != null && b != null && String(a) === String(b) }
function needsHandoverEvidence(record) {
  const d = record && record.returnDetail
  return !!(d && d.pickupMode === 'COMBINED' && d.requiredBarrels > 0 && ['APPLIED', 'APPROVED'].includes(d.status))
}
function matchesHandoverEvidence(record, evidence) {
  const d = record && record.returnDetail
  return !!(d && evidence && sameId(evidence.recordId, record.id) && sameId(evidence.companionOrderId, d.companionOrderId)
    && sameId(evidence.productId, record.productId) && evidence.requiredBarrels === d.requiredBarrels)
}
function cents(value) {
  if ((typeof value !== 'number' && typeof value !== 'string') || !/^\d+(?:\.\d{1,2})?$/.test(String(value))) return null
  const amount = Math.round(Number(value) * 100)
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : null
}
function payoutRecorded(record, receipt) {
  if (!receipt || !receipt.payoutKey) return false
  const progress = record.refundProgress
  if (!progress || !Array.isArray(progress.receipts)) return false
  const matches = progress.receipts.filter(row => row && row.requestKey === receipt.payoutKey)
  if (!matches.length) return false
  const total = cents(progress.total), paid = cents(progress.paid), remaining = cents(progress.remaining)
  if (progress.verified !== true || matches.length !== 1 || !positiveId(matches[0].id) || cents(matches[0].amount) == null
      || cents(matches[0].amount) !== cents(receipt.amount) || total == null || paid == null || remaining == null
      || paid < cents(matches[0].amount) || total !== paid + remaining
      || !sameId(record.stationId, String(receipt.actor).split(':')[0])) throw new Error('原实退凭据或待退金额未能核对，请保留原记录')
  return true
}
function checked(res, fallback) {
  if (!res || res.code !== 0) throw Object.assign(new Error(res && res.message || fallback), { businessRejected: !!res && res.code === 1 })
  return res.data
}

const appearance = require('../../../utils/spring-appearance')

Page({
  data: {
    list: [], recordId: null, loading: false, recordsReady: false, loadError: '',
    scope: 'ACTIVE', reminderScope: '', nextBeforeId: null, recordSearch: '', searchError: '', moreError: '',
    selectedId: null, selected: null, sheetOpen: false, showMore: false,
    operatorScopeText: '', scopeStationId: null, scopeStationName: '', scopeStationText: '',
    eligibility: null, eligibilityLoading: false, eligibilityError: '',
    handoverEvidence: null, handoverLoading: false, handoverError: '',
    actionBusy: false, actionError: '', recoveryNeeded: false, refundRecoveryNeeded: false,
    undelivered: [], undeliveredCount: 0, undeliveredAmount: '0', undeliveredExpanded: false, undeliveredError: ''
  },

  onLoad(options) {
    const id = options && options.recordId
    const reminderScope = options && ['REVIEW', 'HANDOVER'].includes(options.scope) ? options.scope : ''
    this.setData({ recordId: positiveId(id) ? String(id) : null, recordSearch: positiveId(id) ? String(id) : '',
      reminderScope, scope: reminderScope || 'ACTIVE' })
  },
  onShow() {
    appearance.show(this)
    this._hidden = false
    const app = getApp()
    if (!app.canAccessStationBusiness()) { this.clearSession(); app.routeByRole(true); return }
    const current = session()
    if (this._session && !sameSession(this._session)) this.clearSession()
    this._session = current
    // 2026-10-19 M03：办理弹层要就近显示**真实角色**（来自登录态，不是写死文案），
    // 与申请归属/当前站一起让经理一眼分辨「谁在办、办哪个站的哪条申请」。
    const u = (app.globalData || {}).userInfo || {}
    this.setData({ operatorScopeText: u.role === 'STATION_MANAGER' ? '站长办理' : (u.role === 'DELIVERY' ? '配送员查看' : ''), scopeStationId: u.stationId || null,
      scopeStationName: u.stationName || '', scopeStationText: referenceText(u.stationName || (u.stationId ? '本站' : ''), u.stationId, '水站') })
    if (!this.restoreRefundRecovery()) return
    const pending = this._pendingAction
    this.loadUndelivered()
    if (pending && pending.phase === 'write') return
    if (pending) return this.recoverAction(pending)
    return this.loadData()
  },
  onHide() {
    appearance.hide(this)
    this._hidden = true
    this._recordsSeq = (this._recordsSeq || 0) + 1
    this._eligibilitySeq = (this._eligibilitySeq || 0) + 1
    this._handoverSeq = (this._handoverSeq || 0) + 1
    this._undeliveredSeq = (this._undeliveredSeq || 0) + 1
    // 原生弹窗被 hide 打断时不能在返回后继续交款；已发出的写请求必须核对原结果。
    if (this._action && this._action.phase === 'modal' && this._action.refundRecovery && !this._action.reconciling) {
      try { refundRecovery.clear(this._action.refundRecovery); this._action.refundRecovery = null }
      catch (err) { if (!err.staleRecovery) { this._action.phase = 'recovery'; this._action.writeRejected = true; this._pendingAction = this._action; this.setData({ recoveryNeeded: true }) } }
    }
    if (this._action && this._action.phase === 'modal' && this._action.reconciling) this._action.phase = 'recovery'
    if (this._action && this._action.phase !== 'write') this.releaseAction(this._action)
    this.setData({ showMore: false, eligibilityLoading: false, handoverLoading: false })
  },
  onUnload() { appearance.hide(this); this.onHide(); this._unloaded = true },
  clearSession() {
    this._recordsSeq = (this._recordsSeq || 0) + 1
    this._eligibilitySeq = (this._eligibilitySeq || 0) + 1
    this._handoverSeq = (this._handoverSeq || 0) + 1
    this._undeliveredSeq = (this._undeliveredSeq || 0) + 1
    this._action = null; this._pendingAction = null; this._recordsSession = null
    this.setData({ list: [], selected: null, selectedId: null, sheetOpen: false, eligibility: null, actionBusy: false, recoveryNeeded: false, refundRecoveryNeeded: false, recordsReady: false, undelivered: [], undeliveredCount: 0,
      handoverEvidence: null, handoverError: '', handoverLoading: false,
      recordId: null, recordSearch: '', nextBeforeId: null, scope: 'ACTIVE', loading: false, loadError: '', moreError: '', searchError: '' })
  },
  validRead(seq, field, snapshot) { return seq === this[field] && !this._hidden && !this._unloaded && sameSession(snapshot) },

  restoreRefundRecovery() {
    if (this._pendingAction) return true
    try {
      const snapshot = session(), receipt = refundRecovery.pending(snapshot.actor)
      if (receipt) {
        this._pendingAction = { id: receipt.recordId, kind: 'refund', snapshot, phase: 'recovery', refundRecovery: receipt,
          writeRejected: receipt.writeRejected === true, writeError: receipt.writeRejected === true ? '上次退款请求已明确拒绝' : '' }
        this.setData({ selectedId: receipt.recordId, sheetOpen: true, recoveryNeeded: true, refundRecoveryNeeded: true, eligibility: null })
      } else this.setData({ recoveryNeeded: false, refundRecoveryNeeded: false })
      return true
    } catch (_) {
      this.setData({ recordsReady: false, recoveryNeeded: true, loadError: '上次退款记录未能核对，请重试；勿再次交款' })
      return false
    }
  },

  onToggleReturnProgress() { this.setData({ returnProgressExpanded: !this.data.returnProgressExpanded }) },
  decorateRecord(item) {
    const d = item.returnDetail, over = Number(item.owedBuckets) || 0
    const isReturn = item.type === 2
    const required = d ? d.requiredBarrels : item.quantity
    const evidence = this.data.handoverEvidence, currentEvidence = matchesHandoverEvidence(item, evidence)
    const result = Object.assign({}, item, {
      isReturn, owedQty: Math.max(0, over), storageQty: Math.max(0, -over),
      amountText: money(item.depositRefund),
      paidText: item.refundProgress ? money(item.refundProgress.paid) : '',
      remainingText: item.refundProgress ? item.refundProgress.verified === false ? '待核实' : money(item.refundProgress.remaining) : '',
      productText: referenceText(item.productName, item.productId, '商品'),
      customerText: referenceText(item.customerName, item.customerId, '客户'),
      stationText: referenceText(item.stationName || (sameId(item.stationId, this.data.scopeStationId) ? this.data.scopeStationName || '本站' : ''), item.stationId, '水站'),
      requiredText: required === 0 ? '无需实际交桶' : required != null ? '需实际交桶 ' + required + ' 个' : '交桶数量待核实',
      delivered: isReturn && item.status === 3 && !!item.refundPaidTime,
      noDeliveryRecord: isReturn && item.status === 3 && !item.refundPaidTime,
      statusTone: !isReturn ? 'neutral' : item.status === 3 && item.refundPaidTime ? 'success' : item.status === 4 || d && d.status === 'WITHDRAWN' ? 'neutral' : 'warning',
      feeText: money(d && d.pickupFee || 0),
      feeStateText: !d || !d.feePaymentId ? '不另收服务费' : d.feePaymentStatus === 2 ? '已收取' : d.feePaymentStatus === 3 ? '已退还' : d.feePaymentStatus === 1 ? '待收取' : '费用状态待核实',
      timeline: [], primaryAction: '', primaryLabel: '', stepHint: '',
      canReject: isReturn && (d ? ['APPLIED', 'APPROVED'].includes(d.status) && d.feePaymentStatus !== 2 : [1, 2].includes(item.status)),
      rejectNeedsFeeRefund: !!(d && ['APPLIED', 'APPROVED'].includes(d.status) && d.feePaymentStatus === 2),
      canRefundFee: !!(isReturn && d && d.feePaymentId && d.feePaymentStatus === 2),
      canChangeArrangement: !!(isReturn && d && ['APPLIED','APPROVED'].includes(d.status) && Number.isInteger(d.arrangementVersion)),
      canOpenCompanion: !!(isReturn && d && positiveId(d.companionOrderId) && currentEvidence && evidence.canOpenCompanion === true),
      companionNextStep: currentEvidence && typeof evidence.companionNextStep === 'string' ? evidence.companionNextStep.trim() : '',
      canReviewReturnEmpty: !!(isReturn && positiveId(item.customerId)),
      needsHandoverEvidence: needsHandoverEvidence(item),
      needsRefund: isReturn && (d ? d.status === 'RECEIVED' : item.status === 2)
    })
    if (!isReturn) return result
    const steps = d ? [
      ['提交申请', item.createTime], ['批准安排', d.approvedTime],
      ...(d.customerConfirmationRequired !== false || d.customerConfirmedTime ? [['客户确认安排', d.customerConfirmedTime]] : []),
      [required === 0 ? '办理无需交桶的交接' : '实际交接', d.receivedTime], ['退款交付', item.refundPaidTime]
    ] : [['提交申请', item.createTime], ['确认收到空桶', item.confirmedTime], ['退款交付', item.refundPaidTime]]
    result.timeline = steps.map((step, i) => ({ key: i, title: step[0], time: step[1] || '', done: !!step[1] }))
    // 路线上的勾只认实际时间。批准安排与实际交接各有凭据，历史申请不补造审批节点。
    if (d ? ['APPLIED', 'APPROVED', 'RECEIVED', 'REFUNDED'].includes(d.status) : [1, 2, 3].includes(item.status)) {
      result.handoverStages = [
        ...(d ? [{ label: '审批', done: !!d.approvedTime, current: d.status === 'APPLIED' }] : []),
        { label: required === 0 ? '免交桶交接' : '收桶', done: !!(d ? d.receivedTime : item.confirmedTime), current: d ? d.status === 'APPROVED' : item.status === 1 },
        { label: '退押金', done: !!item.refundPaidTime, current: !item.refundPaidTime && (d ? d.status === 'RECEIVED' : item.status >= 2) }
      ]
    }
    if (d) {
      if (['APPLIED', 'APPROVED'].includes(d.status) && (!Number.isInteger(d.requiredBarrels) || d.requiredBarrels < 0)) { result.primaryLabel = '先核实交桶数量'; result.stepHint = '本申请交桶数量未能核对，请重新读取原申请。' }
      else if (d.status === 'APPLIED') { result.primaryAction = 'approve'; result.primaryLabel = '批准交接安排'; result.stepHint = '请核对数量、金额和交接方式。' }
      else if (d.status === 'APPROVED' && d.customerConfirmationRequired !== false && !d.customerConfirmationCurrent) { result.primaryLabel = '等待客户确认'; result.stepHint = '新增取桶费或水站提出的新安排须客户同意；免费原安排无需再次确认。' }
      else if (d.status === 'APPROVED' && d.feePaymentId && d.feePaymentStatus === 1) { result.primaryAction = 'collect'; result.primaryLabel = '登记已收到服务费'; result.stepHint = '请先核对真实收到的服务费，再办理交接。' }
      else if (d.status === 'APPROVED' && d.feePaymentId && d.feePaymentStatus !== 2) { result.primaryLabel = '先核实交接安排'; result.stepHint = '服务费已退还或状态待核实，当前不能继续登记交接。' }
      else if (d.status === 'APPROVED') { result.primaryAction = 'receive'; result.primaryLabel = required === 0 ? '确认无需交桶的交接' : '确认收到 ' + required + ' 个空桶'; result.stepHint = required === 0 ? '本次退还未领用部分，无需收桶；确认后仍须办理押金退款。' : '按本申请需交桶数量核对实物，收到空桶不等于已退押金。' }
      else if (d.status === 'REFUNDED') { result.stepHint = '押金退款已登记；收桶服务费如仍已收取，单独核对。' }
      else if (d.status === 'REJECTED' || d.status === 'WITHDRAWN') result.stepHint = '此申请已结束，保留原有记录。'
      if (result.needsHandoverEvidence) {
        const current = currentEvidence
        result.handoverHint = current ? evidence.reason : '正在核对关联送水单的交接记录；已在订单登记的空桶不能再次登记。'
        if (result.primaryAction === 'receive') {
          result.primaryAction = ''; result.primaryLabel = '先核对关联订单回桶'
          result.stepHint = this.data.handoverError || result.handoverHint
          if (current && !evidence.requiresLinkedReceipt && evidence.eligible) {
            result.primaryAction = 'receive'; result.primaryLabel = '确认收到 ' + required + ' 个空桶'
          } else if (current && evidence.linked) {
            result.primaryAction = 'refreshRecord'; result.primaryLabel = '重新核对原申请结果'
          } else if (current && evidence.eligible) {
            result.primaryAction = 'linkReceipt'; result.primaryLabel = '核对并引用订单回桶'
            result.stepHint = '明确核对本申请对应的订单回桶凭据；关联后不再收桶、不重复登记实物，押金仍须另行退款。'
          } else if (current && result.canOpenCompanion) {
            result.primaryAction = 'companionOrder'; result.primaryLabel = evidence.reasonCode === 'ORDER_NOT_DELIVERED' ? '去关联订单完成送达' : '查看订单，核实原交接'
          } else if (current) {
            result.primaryAction = 'recheckHandover'; result.primaryLabel = '重新核对交接凭据'
            result.stepHint = [evidence.reason, result.companionNextStep || '请由相关办理方核实原订单，再回本申请重新核对交接。'].filter(Boolean).join('；')
          }
        }
      }
    } else if (item.status === 1) { result.primaryAction = 'receive'; result.primaryLabel = '确认收到空桶'; result.stepHint = '历史申请沿原流程办理，确认收桶后再退押金。' }
    else if (item.status === 3 && !item.refundPaidTime) { result.primaryAction = 'paid'; result.primaryLabel = '登记押金已交付'; result.stepHint = '这笔押金没有交付登记，请先核实钱是否已交到客户手上。' }
    if (result.needsRefund) {
      const eligibility = this.data.eligibility
      if (eligibility && sameId(eligibility.recordId, item.id) && eligibility.available === true && [CHANNEL_CASH, CHANNEL_ONLINE].includes(eligibility.channel)) {
        result.primaryAction = 'refund'; result.primaryLabel = Number(eligibility.refundAmount) === 0 ? '登记零额退还结果' : eligibility.channel === CHANNEL_CASH ? '退押金并登记现金交付' : '按线上原渠道退押金'
        result.amountText = money(eligibility.refundAmount)
      } else result.primaryLabel = '先核实退款资格'
      result.stepHint = eligibility && sameId(eligibility.recordId, item.id) ? eligibility.reason : '正在核对原收款方式，核对前请勿交付退款。'
    }
    result.physicalBalanceChanged = !!(this.data.eligibility && sameId(this.data.eligibility.recordId, item.id) && this.data.eligibility.reasonCode === 'PHYSICAL_BALANCE_CHANGED'
      || this.data.handoverEvidence && sameId(this.data.handoverEvidence.recordId, item.id) && this.data.handoverEvidence.reasonCode === 'PHYSICAL_BALANCE_CHANGED')
    return result
  },
  refreshSelected() {
    const item = this.data.list.find(r => sameId(r.id, this.data.selectedId))
    this.setData({ selected: item ? this.decorateRecord(item) : null })
  },
  onRetry() {
    if (this._pendingAction && this._pendingAction.phase === 'write') return
    if (this._action && this._action.phase === 'modal') this.releaseAction(this._action)
    return this._pendingAction ? this.recoverAction(this._pendingAction) : this.loadData()
  },
  onRecordSearchInput(e) { this.setData({ recordSearch: e.detail.value, searchError: '' }) },
  onScopeChange(e) {
    const scope = e.currentTarget.dataset.scope
    if (!['ACTIVE', 'ALL', this.data.reminderScope].includes(scope) || !scope || this.data.actionBusy || this._pendingAction) return
    this.resetRecords({ scope, recordId: null, recordSearch: '' }); return this.loadData()
  },
  resetRecords(patch) {
    this._eligibilitySeq = (this._eligibilitySeq || 0) + 1
    this._handoverSeq = (this._handoverSeq || 0) + 1
    this.setData(Object.assign({ list: [], nextBeforeId: null, recordsReady: false, selected: null, selectedId: null, sheetOpen: false,
      eligibility: null, eligibilityError: '', eligibilityLoading: false, handoverEvidence: null, handoverError: '', handoverLoading: false, searchError: '', moreError: '', actionError: '' }, patch))
  },
  onRecordSearch() {
    if (this.data.actionBusy || this._pendingAction) return
    const id = String(this.data.recordSearch || '').trim()
    if (!positiveId(id)) { this.setData({ searchError: '请输入有效的退还申请编号' }); return }
    this.resetRecords({ recordId: id }); return this.loadData()
  },
  onClearRecordSearch() {
    if (this.data.actionBusy || this._pendingAction) return
    this.resetRecords({ recordId: null, recordSearch: '' }); return this.loadData()
  },
  onMoreRecords() {
    if (this.data.loading || !this.data.recordsReady || !this.data.nextBeforeId || this.data.recordId || this.data.actionBusy || this._pendingAction) return
    return this.loadData(true)
  },
  async loadData(more = false) {
    if (!this.restoreRefundRecovery()) return false
    if (this._pendingAction) return this._pendingAction.phase === 'write' ? false : this.recoverAction(this._pendingAction)
    const snapshot = session(), seq = this._recordsSeq = (this._recordsSeq || 0) + 1
    const recordId = this.data.recordId, request = { scope: this.data.scope }
    if (more) request.beforeId = this.data.nextBeforeId
    this.setData(more ? { loading: true, moreError: '' } : { loading: true, recordsReady: false, loadError: '', moreError: '', eligibility: null, handoverEvidence: null })
    try {
      const res = recordId ? await getPendingReturnRecord(recordId) : await businessRules.getReturnApplications(request)
      if (!this.validRead(seq, '_recordsSeq', snapshot)) return false
      let records, nextBeforeId = null
      const stationId = getApp().globalData.userInfo.stationId
      if (recordId) {
        const record = checked(res, '退桶申请未能核对，请重试')
        if (!record || !sameId(record.id, recordId) || !sameId(record.stationId, stationId) || record.type !== 2) throw new Error('原申请编号或所属站未能核对')
        records = [record]
      } else {
        const data = readPage(res, request, 'id', stationId)
        records = data.items; nextBeforeId = data.nextBeforeId
      }
      this._recordsSession = snapshot
      const list = more ? this.data.list.concat(records.filter(r => !this.data.list.some(old => sameId(old.id, r.id)))) : records
      this.setData({ list: list.map(item => this.decorateRecord(item)), recordsReady: true, nextBeforeId })
      if (recordId && !this.data.selectedId && records.length) this.setData({ selectedId: records[0].id, sheetOpen: true })
      this.refreshSelected()
      if (this.data.sheetOpen && this.data.selected) { this.loadEligibility(this.data.selected.id); this.loadHandoverEvidence(this.data.selected.id) }
      return true
    } catch (err) {
      if (this.validRead(seq, '_recordsSeq', snapshot)) this.setData(more ? { moreError: '更早申请未能核对，请重试；已读取的记录保留' } : { loadError: (err.message || '退桶申请未能核对') + '；请重试，已有记录是上次读取的结果' })
      return false
    } finally { if (this.validRead(seq, '_recordsSeq', snapshot)) this.setData({ loading: false }) }
  },
  async loadUndelivered() {
    const snapshot = session(), seq = this._undeliveredSeq = (this._undeliveredSeq || 0) + 1
    try {
      const data = checked(await getRefundUndelivered(), '未交付记录未能核对')
      if (!this.validRead(seq, '_undeliveredSeq', snapshot)) return
      if (!data || !Array.isArray(data.records)) throw new Error('未交付记录未能核对')
      this.setData({ undelivered: data.records.map(row => ({ ...row, customerText: referenceText(row.customerName, row.customerId, '客户') })),
        undeliveredCount: data.count || 0, undeliveredAmount: money(data.amount || 0), undeliveredError: '' })
    } catch (err) {
      if (this.validRead(seq, '_undeliveredSeq', snapshot)) this.setData({ undeliveredError: '历史交付记录未能核对，请重试；已显示内容为上次结果' })
    }
  },
  onToggleUndelivered() { this.setData({ undeliveredExpanded: !this.data.undeliveredExpanded }) },
  onRetryUndelivered() { return this.loadUndelivered() },
  onSelectRecord(e) {
    if (this.data.actionBusy) return
    if (this._pendingAction) {
      if (sameId(eventId(e), this._pendingAction.id)) { this.setData({ selectedId: this._pendingAction.id, sheetOpen: true }); this.refreshSelected() }
      return
    }
    const item = this.data.list.find(r => sameId(r.id, eventId(e)))
    if (!item || !item.isReturn) return
    this._eligibilitySeq = (this._eligibilitySeq || 0) + 1
    this._handoverSeq = (this._handoverSeq || 0) + 1
    this.setData({ selectedId: item.id, sheetOpen: true, showMore: false, eligibility: null, eligibilityError: '', handoverEvidence: null, handoverError: '', actionError: '' })
    this.refreshSelected()
    if (this.data.recordsReady) return Promise.all([this.loadEligibility(item.id), this.loadHandoverEvidence(item.id)])
  },
  onCloseSheet() {
    if (this.data.actionBusy) return
    this._eligibilitySeq = (this._eligibilitySeq || 0) + 1
    this._handoverSeq = (this._handoverSeq || 0) + 1
    this.setData({ sheetOpen: false, showMore: false, eligibilityLoading: false, handoverLoading: false })
  },
  noop() {},
  onMore() { if (!this.data.actionBusy) this.setData({ showMore: !this.data.showMore }) },
  async loadHandoverEvidence(id, action) {
    const record = this.data.list.find(r => sameId(r.id, id))
    if (this._pendingAction || this.data.recoveryNeeded || !needsHandoverEvidence(record)) return null
    const snapshot = session(), seq = this._handoverSeq = (this._handoverSeq || 0) + 1
    this.setData({ handoverEvidence: null, handoverLoading: true, handoverError: '' }); this.refreshSelected()
    try {
      const evidence = checked(await getBarrelHandoverEvidence(id), '关联订单回桶凭据未能核对')
      if (!this.validRead(seq, '_handoverSeq', snapshot) || !sameId(this.data.selectedId, id) || action && !this.actionCurrent(action)) return null
      const d = record.returnDetail
      if (!evidence || !sameId(evidence.recordId, id) || !sameId(evidence.companionOrderId, d.companionOrderId)
          || !sameId(evidence.productId, record.productId) || evidence.requiredBarrels !== d.requiredBarrels
          || typeof evidence.requiresLinkedReceipt !== 'boolean' || typeof evidence.eligible !== 'boolean'
          || evidence.requiresLinkedReceipt && evidence.eligible && (evidence.linked || !positiveId(evidence.deliveryReceiptId)
            || ![3, 4].includes(evidence.orderStatus) || ![evidence.returnedQty, evidence.allocatedQty, evidence.availableQty].every(n => Number.isSafeInteger(n) && n >= 0)
            || evidence.returnedQty !== evidence.allocatedQty + evidence.availableQty || evidence.availableQty < d.requiredBarrels)) {
        throw new Error('原申请与订单回桶凭据未能对齐，请核实原交接；勿再次登记已回桶')
      }
      this.setData({ handoverEvidence: evidence }); this.refreshSelected(); return evidence
    } catch (err) {
      if (this.validRead(seq, '_handoverSeq', snapshot)) { this.setData({ handoverError: err.message || '关联交接未能核对，请重试' }); this.refreshSelected() }
      return null
    } finally { if (this.validRead(seq, '_handoverSeq', snapshot)) this.setData({ handoverLoading: false }) }
  },
  onRetryHandover() { if (!this.data.actionBusy && this.data.selected) return this.loadHandoverEvidence(this.data.selected.id) },
  onOpenCompanionOrder() {
    if (this._hidden || this._unloaded || this.data.actionBusy || this.data.loading || this.data.recoveryNeeded || !this.data.recordsReady || !sameSession(this._recordsSession)) return
    const record = this.data.selected
    if (!record || !this.decorateRecord(record).canOpenCompanion) return
    wx.navigateTo({ url: '/pages/order/detail?id=' + encodeURIComponent(record.returnDetail.companionOrderId) })
  },
  async onReviewReturnEmpty() {
    const record = this.data.selected
    if (!record || !record.canReviewReturnEmpty) return
    const action = this.beginAction(record.id, 'reviewEmpty')
    if (!action) return
    try {
      if (!await this.modal(action, { title: '核对还空桶记录', content: '请先核对本商品已有交接记录。只为实际新交回且尚未登记的空桶办理“还空桶”；订单或退还申请已登记的桶请勿重复登记。完成后返回原申请重新核对。', confirmText: '去核对' })) return
      wx.navigateTo({ url: '/pages/station-mgmt/customers/detail/index?id=' + encodeURIComponent(action.record.customerId) + '&action=return-empty' })
    } finally { this.releaseAction(action) }
  },
  async loadEligibility(id, action) {
    if (this._pendingAction || this.data.recoveryNeeded) return null
    const snapshot = session(), seq = this._eligibilitySeq = (this._eligibilitySeq || 0) + 1
    this.setData({ eligibility: null, eligibilityLoading: true, eligibilityError: '' }); this.refreshSelected()
    try {
      const data = checked(await getBarrelRefundEligibility(id), '退款资格未能核对')
      if (data && data.partialRefundsSupported === true) {
        const values = ['totalRefundAmount', 'paidRefundAmount', 'remainingRefundAmount', 'availableRefundAmount', 'frozenRefundAmount'].map(key => cents(data[key]))
        const channelPending = data.channelPendingRefundAmount == null ? 0 : cents(data.channelPendingRefundAmount)
        if (channelPending == null || values.some(value => value == null) || values[0] !== values[1] + values[2] || values[2] !== values[3] + values[4] + channelPending
            || data.available && cents(data.refundAmount) !== values[3]) throw new Error('实退与待退金额未能核对，请勿交款')
      }
      if (!this.validRead(seq, '_eligibilitySeq', snapshot) || !sameId(this.data.selectedId, id) || action && !this.actionCurrent(action)) return null
      const record = this.data.list.find(r => sameId(r.id, id))
      if (!data || !sameId(data.recordId, id) || typeof data.available !== 'boolean' || !record
          || record.returnDetail && data.detailStatus !== record.returnDetail.status
          || !record.returnDetail && data.recordStatus !== record.status
          || data.available && (data.refundAmount == null || !Number.isFinite(Number(data.refundAmount)) || Number(data.refundAmount) < 0)) throw new Error('申请状态或原款未能核对，请重新核对原申请')
      this.setData({ eligibility: data, list: this.data.list.map(r => sameId(r.id, id) && data.productName ? Object.assign({}, r, { productName: data.productName }) : r) })
      this.refreshSelected(); return data
    } catch (err) {
      if (this.validRead(seq, '_eligibilitySeq', snapshot)) { this.setData({ eligibilityError: err.message || '退款资格未能核对，请重试' }); this.refreshSelected() }
      return null
    } finally { if (this.validRead(seq, '_eligibilitySeq', snapshot)) this.setData({ eligibilityLoading: false }) }
  },
  onRetryEligibility() { if (!this.data.actionBusy && this.data.selected) return this.loadEligibility(this.data.selected.id) },
  beginAction(id, kind, historical) {
    if (this._action || this._pendingAction || this.data.recoveryNeeded || this._hidden || this._unloaded || !this.data.recordsReady || this.data.loading || !sameSession(this._recordsSession)) return null
    const record = historical ? this.data.undelivered.find(r => sameId(r.id, id)) : this.data.list.find(r => sameId(r.id, id))
    if (!record || record.type !== 2) return null
    const action = { id: record.id, kind, record, snapshot: session(), phase: 'modal' }
    this._action = action
    this.setData({ actionBusy: true, actionError: '', showMore: false })
    return action
  },
  actionCurrent(action) { return this._action === action && !this._hidden && !this._unloaded && sameSession(action.snapshot) },
  releaseAction(action) {
    if (this._action !== action) return
    this._action = null
    if (!this._unloaded) this.setData({ actionBusy: false })
  },
  modal(action, options) {
    return new Promise(resolve => {
      if (!this.actionCurrent(action)) { resolve(null); return }
      showBusinessModal(Object.assign({ confirmColor: '#1264D6', cancelColor: '#637083' }, options, { success: result => resolve(this.actionCurrent(action) && result.confirm ? result : null), fail: () => resolve(null) }))
    })
  },
  onPrimary() {
    const record = this.data.selected
    if (!record || !record.primaryAction) return
    const e = { currentTarget: { dataset: { id: record.id, amount: record.depositRefund } } }
    const methods = { approve: 'onApproveArrangement', collect: 'onCollectPickupFee', receive: 'onApprove', refund: 'onRefund', paid: 'onConfirmPaid', linkReceipt: 'onLinkDeliveryReceipt', companionOrder: 'onOpenCompanionOrder', refreshRecord: 'onRetry', recheckHandover: 'onRetryHandover' }
    return this[methods[record.primaryAction]](e)
  },
  async onApproveArrangement(e) {
    const action = this.beginAction(eventId(e), 'approve')
    if (!action) return
    const d = action.record.returnDetail
    try {
      if (!d || this.decorateRecord(action.record).primaryAction !== 'approve') return
      const needsFee = d.pickupMode === 'PICKUP' && d.requiredBarrels > 0
      const result = await this.modal(action, { title: '批准交接安排', editable: needsFee, placeholderText: '独立上门费（元，可填0）', content: needsFee ? '填写本次独立上门费；收费须由客户先确认，填0则按原安排办理交接。' : d.pickupMode === 'COMBINED' && d.requiredBarrels > 0 ? '本次不另收上门费。同商品随单收桶须先在关联送水单登记实际收回总数（含退押金桶）并完成送达，再回原申请核对引用交接凭据；同一批桶只记一次。' : '本次不另收上门费，批准后按客户申请的原安排办理交接。' })
      if (!result) return
      const fee = needsFee ? Number(result.content) : 0
      if (!Number.isFinite(fee) || fee < 0 || fee > 10000) { wx.showToast({ title: '费用不合法', icon: 'none' }); return }
      return await this.performAction(action, () => approveBarrelReturn(action.id, fee, '批准交接安排', d.arrangementVersion))
    } finally { if (!this._pendingAction) this.releaseAction(action) }
  },
  async onApprove(e) {
    const action = this.beginAction(eventId(e), 'receive')
    if (!action) return
    try {
      if (this.decorateRecord(action.record).primaryAction !== 'receive') return
      const d = action.record.returnDetail, qty = d ? d.requiredBarrels : action.record.quantity
      if (!await this.modal(action, { title: qty === 0 ? '确认无需交桶的交接' : '确认实际收到空桶', content: qty === 0 ? '本次退还未领用部分，无需收桶。确认后仍须办理押金退款。' : '请核实本申请需交回的 ' + qty + ' 个空桶已实际收到。本次只登记交接，不登记已退款。', confirmText: '确认交接' })) return
      return await this.performAction(action, () => updateBarrelRecordStatus(action.id, 2))
    } finally { if (!this._pendingAction) this.releaseAction(action) }
  },
  async onLinkDeliveryReceipt(e) {
    const action = this.beginAction(eventId(e), 'receive')
    if (!action) return
    try {
      if (this.decorateRecord(action.record).primaryAction !== 'linkReceipt') return
      const evidence = await this.loadHandoverEvidence(action.id, action)
      if (!evidence || !evidence.requiresLinkedReceipt || !evidence.eligible || evidence.linked || !this.actionCurrent(action)) return
      const content = '订单 ' + (evidence.orderNo || ('#' + evidence.companionOrderId)) + '，' + (evidence.productName || action.record.productText)
        + '，回桶凭据 #' + evidence.deliveryReceiptId + '：该次实际收回共 ' + evidence.returnedQty + ' 个，已关联 ' + evidence.allocatedQty + ' 个。'
        + '请确认其中 ' + evidence.requiredBarrels + ' 个用于本退还申请 #' + action.id + '。本次引用已登记的交接，不再收桶、不再减少实物；押金退款仍需另行办理。'
      if (!await this.modal(action, { title: '引用原订单回桶', content, confirmText: '确认引用' })) return
      return await this.performAction(action, () => updateBarrelRecordStatus(action.id, 2, { deliveryReceiptId: evidence.deliveryReceiptId }))
    } finally { if (!this._pendingAction) this.releaseAction(action) }
  },
  async onChangeArrangement(e) {
    const action=this.beginAction(eventId(e),'arrangement')
    if (!action) return
    try {
      const d=action.record.returnDetail
      if (!d || !this.decorateRecord(action.record).canChangeArrangement) return
      if (d.feePaymentStatus === 2) { await this.modal(action,{ title:'先退原服务费',content:'原安排已收取服务费，请先按现有原款退款流程实际退还，再更改安排。',showCancel:false }); return }
      if (needsHandoverEvidence(action.record) && !await this.modal(action, { title: '核对原随单交接', content: '若空桶已随关联订单收回并登记，请保留原安排，先核对引用订单回桶凭据；更改方式不会撤销原回桶记录，也不会减少本申请原定交桶数。仅在确需另约一次真实交接时继续，勿将已收的同一批桶再次登记。', confirmText: '继续更改' })) return
      const picked=await this.arrangementSheet(action,['到店退桶','单独上门收桶','随明确选择的送水单收桶'])
      if (!picked) return
      const mode=['STORE','PICKUP','COMBINED'][picked.tapIndex]
      if (!mode) return
      let companionOrderId=null
      if (mode === 'COMBINED') {
        const data=checked(await getReturnCompanionOrders(action.record.customerId),'送水订单未能核对')
        if (!this.actionCurrent(action)) return
        const rows=(Array.isArray(data)?data:data && data.records || []).filter(o => sameId(o.customerId,action.record.customerId) && sameId(o.stationId,action.record.stationId) && (o.status === 1 || o.status === 2))
        if (!rows.length) { await this.modal(action,{title:'暂无可关联订单',content:'请选择到店或独立上门；系统不会自动替客户选择送水单。',showCancel:false}); return }
        const selected=await this.arrangementSheet(action,rows.map(o=>'订单 ' + (o.orderNo || o.id)))
        if (!selected || !rows[selected.tapIndex]) return
        companionOrderId=rows[selected.tapIndex].id
      }
      const reason=await this.modal(action,{ title:'提出新的收桶安排',editable:true,content:'',placeholderText:'填写变更原因；新安排须客户同意',confirmText:'提交安排' })
      if (!reason) return
      const text=(reason.content || '').trim()
      if (!text || text.length > 200) { this.setData({actionError:'请填写200字以内变更原因'}); return }
      const body={pickupMode:mode,companionOrderId,expectedVersion:d.arrangementVersion,reason:text,idempotencyKey:'ret-arr-' + Date.now() + '-' + Math.random().toString(36).slice(2)}
      return await this.performAction(action,()=>changeBarrelReturnArrangement(action.id,body))
    } catch(err) { if(this.actionCurrent(action))this.setData({actionError:err.message || '安排更改未完成，请重新核对原申请'}) }
    finally { if(!this._pendingAction)this.releaseAction(action) }
  },
  arrangementSheet(action,itemList) {
    return new Promise(resolve => wx.showActionSheet({itemList,success:res=>resolve(this.actionCurrent(action)?res:null),fail:()=>resolve(null)}))
  },
  async onCollectPickupFee(e) {
    const action = this.beginAction(eventId(e), 'collect')
    if (!action) return
    try {
      const d = action.record.returnDetail
      if (this.decorateRecord(action.record).primaryAction !== 'collect' || !d) return
      if (!await this.modal(action, { title: '登记收到服务费', content: '请核实已实际收到本申请的 ¥' + money(d.pickupFee) + ' 服务费，再登记收款。', confirmText: '已收到' })) return
      return await this.performAction(action, () => confirmPayment(d.feePaymentId))
    } finally { if (!this._pendingAction) this.releaseAction(action) }
  },
  async onRefundPickupFee(e) {
    const action = this.beginAction(eventId(e), 'feeRefund')
    if (!action) return
    try {
      if (!this.decorateRecord(action.record).canRefundFee) return
      const d = action.record.returnDetail
      if (!await this.modal(action, { title: '单独退收桶服务费', content: '请核实已向客户实际退还 ¥' + money(d.pickupFee) + ' 服务费，再确认。本操作不退押金，也不抹去已交接事实。', confirmText: '已退还' })) return
      return await this.performAction(action, () => businessRules.refundService(d.feePaymentId, '站长确认实际退还收桶服务费'))
    } finally { if (!this._pendingAction) this.releaseAction(action) }
  },
  async onRefund(e) {
    const action = this.beginAction(eventId(e), 'refund')
    if (!action) return
    try {
      if (!this.decorateRecord(action.record).needsRefund) return
      // 再读一次资格后才出现现金交付确认；页面不提供换渠道菜单。
      const eligibility = await this.loadEligibility(action.id, action)
      if (!eligibility || !this.actionCurrent(action)) return
      if (!eligibility.available || ![CHANNEL_CASH, CHANNEL_ONLINE].includes(eligibility.channel)) {
        this.setData({ actionError: eligibility.reason || '退款资格待核实，请勿交付退款' }); return
      }
      const cash = eligibility.channel === CHANNEL_CASH, zero = Number(eligibility.refundAmount) === 0
      // 必须在提示交款前保存；保存失败不能让员工先交现金再发现无法保留未知结果。
      try { action.refundRecovery = refundRecovery.prepare(action.snapshot.actor, action.id, eligibility) }
      catch (_) {
        this.setData({ actionError: '退款核对记录未能保存，请勿交款并重试' })
        this.restoreRefundRecovery(); this.releaseAction(action); return
      }
      const result = await this.modal(action, { title: zero ? '登记零额退还结果' : cash ? '退押金并登记现金交付' : '按线上原渠道退款', content: zero ? '本申请核对金额为 ¥0.00，无需实际支付现金。确认后登记本申请的零额退还结果。' : cash ? '本次可实退 ¥' + money(eligibility.refundAmount) + (eligibility.partialRefundsSupported ? '；原申请累计应退 ¥' + money(eligibility.totalRefundAmount) + '，本次后仍待退 ¥' + money(Number(eligibility.remainingRefundAmount) - Number(eligibility.refundAmount)) + '，保留原申请继续处理。' : '。') + (eligibility.expiredOriginalCash ? '本次包含已核超期的原微信押金，登记实际线下退款，不是原路自动到账。' : '') + '请确认已实际把本笔押金交给客户，再登记；已交过的请勿重复交款。' : '将按本申请原线上收款方式退回 ¥' + money(eligibility.refundAmount) + '，以实际办理结果为准。', confirmText: zero ? '确认登记' : cash ? '已交付' : '确认退款' })
      if (!result) return
      if (cash) action.cashDeliveryConfirmed = true
      return await this.submitRefund(action.id, eligibility.channel, action)
    } finally {
      if (action.phase === 'modal' && action.refundRecovery && !action.cashDeliveryConfirmed) {
        try { refundRecovery.clear(action.refundRecovery) }
        catch (err) {
          if (!err.staleRecovery && !this._unloaded && sameSession(action.snapshot)) {
            action.phase = 'recovery'; action.writeRejected = true; this._pendingAction = action
            this.setData({ recoveryNeeded: true, actionError: '未提交交付登记，请重新核对原申请，勿重复交款' })
          }
        }
      }
      if (!this._pendingAction) this.releaseAction(action)
    }
  },
  async submitRefund(id, channel, action) {
    // 只能承接本页已核对原款的锁内动作，禁止绕过确认直接再发金融写请求。
    if (!action || !this.actionCurrent(action) || !sameId(action.id, id)) return
    const eligibility = this.data.eligibility
    if (!eligibility || !sameId(eligibility.recordId, id) || !eligibility.available || eligibility.channel !== channel) {
      if (action.cashDeliveryConfirmed && action.refundRecovery) {
        action.phase = 'recovery'; this._pendingAction = action
        action.writeError = '资格已变化，原现金登记尚未提交，请核实原交付，勿再次交款'
        return this.recoverAction(action)
      }
      return
    }
    if (channel === CHANNEL_CASH && !action.cashDeliveryConfirmed) return
    const extra = channel === CHANNEL_CASH
      ? { refundChannel: channel, cashDeliveryConfirmed: true, expectedRefundAmount: Number(eligibility.refundAmount) }
      : { refundChannel: channel }
    if (channel === CHANNEL_CASH && eligibility.partialRefundsSupported === true && Number(eligibility.refundAmount) > 0) {
      if (!action.refundRecovery || !action.refundRecovery.payoutKey) throw new Error('原实退编号未能保存，请勿交款')
      const original = refundRecovery.pending(action.snapshot.actor)
      if (!refundRecovery.sameAttempt(original, action.refundRecovery) || original.payoutKey !== action.refundRecovery.payoutKey || cents(original.amount) == null) throw new Error('原实退记录已变化，请查原结果，勿再次交款')
      extra.payoutRequestKey = action.refundRecovery.payoutKey
      extra.expectedRefundAmount = Number(original.amount)
    }
    return this.performAction(action, () => updateBarrelRecordStatus(id, 3, extra))
  },
  async onReconcileCash() {
    const action = this._pendingAction
    if (!action || action.kind !== 'refund' || action.phase === 'write' || this._action || this.data.actionBusy
        || this.data.loading || !this.data.recordsReady || this._hidden || this._unloaded || !sameSession(action.snapshot)) return
    this._action = action; action.phase = 'modal'; action.reconciling = true
    this.setData({ actionBusy: true, actionError: '' })
    try {
      const record = checked(await getPendingReturnRecord(action.id), '原申请未能核对')
      if (!this.actionCurrent(action) || this._pendingAction !== action) return
      if (!record || !sameId(record.id, action.id) || !sameId(record.stationId, getApp().globalData.userInfo.stationId) || record.type !== 2) throw new Error('原申请未能核对')
      const d = record.returnDetail
      if (record.refundPaidTime || d && ['REFUNDED', 'REJECTED', 'WITHDRAWN'].includes(d.status) || !d && record.status === 4) {
        action.phase = 'recovery'; return await this.recoverAction(action)
      }
      if (!this.decorateRecord(record).needsRefund) throw new Error('本申请尚未具备原退款办理条件，请核对原结果')
      const receipt = refundRecovery.pending(action.snapshot.actor)
      if (!receipt || !sameId(receipt.recordId, action.id)) throw new Error('原办理记录未能核对，请查原结果')
      if (receipt.writeRejected && receipt.channel === CHANNEL_ONLINE) { action.phase = 'recovery'; return await this.recoverAction(action) }
      const eligibility = checked(await getBarrelRefundEligibility(action.id), '原款未能核对')
      if (!this.actionCurrent(action) || this._pendingAction !== action) return
      const amount = receipt.payoutKey ? Number(receipt.amount) : eligibility && Number(eligibility.refundAmount)
      if (!eligibility || !sameId(eligibility.recordId, action.id) || eligibility.available !== true
          || (d ? eligibility.detailStatus !== d.status : eligibility.recordStatus !== record.status)
          || eligibility.refundAmount == null || !Number.isFinite(amount) || amount < 0 || Number(amount.toFixed(2)) !== amount) throw new Error('原申请或退款金额未能核对，请查原结果')
      if (eligibility.channel !== CHANNEL_CASH || receipt.channel && receipt.channel !== CHANNEL_CASH) throw new Error('只能核实原现金交付；线上原渠道请继续核对原结果，不能改交现金或重复退款')
      if (receipt.payoutKey && eligibility.partialRefundsSupported !== true) throw new Error('原分次退款记录暂时无法核对，请保留原记录，勿再次交款')
      if (receipt.payoutKey ? amount > Number(eligibility.refundAmount) : receipt.amount != null && Number(receipt.amount) !== amount) throw new Error('原交付金额超出当前可退范围，请核实实际款项；勿重复交款')
      const zero = amount === 0
      const result = await this.modal(action, { title: zero ? '补同步零额登记' : '仅同步现金交付',
        content: zero ? '原申请 #' + action.id + ' 金额为 ¥0.00，无需实际交款。本次只同步同一申请的零额退还登记。'
          : '原申请 #' + action.id + '，¥' + money(amount) + '。请核实这笔现金已经实际交给客户；本次只补同步原登记，不再次交款。尚未交付请选择“未交付”，不会登记为已交付。',
        confirmText: zero ? '确认登记' : '只补登记', cancelText: zero ? '暂不办理' : '未交付' })
      if (!result) {
        if (this.actionCurrent(action)) this.setData({ actionError: '未确认已交付，本次没有提交交付登记。请核实实际款项；实际交付后再同步同一申请，勿重复交款。' })
        return
      }
      // 2026-10-17：仅由人工确认恢复原现金登记；服务器仍以原状态锁/CAS串行，并核对锁内实额。
      action.refundRecovery = refundRecovery.retry(receipt, eligibility)
      action.writeRejected = false; action.writeSucceeded = false; action.writeError = ''
      const original = { refundChannel: CHANNEL_CASH, cashDeliveryConfirmed: true, expectedRefundAmount: amount }
      if (action.refundRecovery.payoutKey) original.payoutRequestKey = action.refundRecovery.payoutKey
      return await this.performAction(action, () => updateBarrelRecordStatus(action.id, 3, original))
    } catch (err) {
      if (this.actionCurrent(action)) this.setData({ actionError: err.message || '原办理结果未能核对，请勿再次交款' })
    } finally {
      if (action.phase === 'modal') action.phase = 'recovery'
      delete action.reconciling; this.releaseAction(action)
    }
  },
  async onReject(e) {
    const action = this.beginAction(eventId(e), 'reject')
    if (!action) return
    try {
      if (!this.decorateRecord(action.record).canReject) return
      const result = await this.modal(action, { title: '驳回未交接申请', editable: true, placeholderText: '原因（选填）', content: action.record.returnDetail ? '本申请尚未实际交接。驳回后保留原记录。' : '按历史申请原规则驳回，保留原记录。' })
      if (!result) return
      return await this.performAction(action, () => updateBarrelRecordStatus(action.id, 4, { handleNote: result.content || '' }))
    } finally { if (!this._pendingAction) this.releaseAction(action) }
  },
  async onConfirmPaid(e) {
    const id = eventId(e), inList = this.data.list.some(r => sameId(r.id, id))
    const action = this.beginAction(id, 'paid', !inList)
    if (!action) return
    try {
      if (action.record.status !== 3 || action.record.refundPaidTime) return
      if (!await this.modal(action, { title: '登记押金已交付', content: '请核实这笔 ¥' + money(action.record.depositRefund) + ' 押金已经交到客户手上。这里只补交付登记，不再次退款。', confirmText: '已交付' })) return
      return await this.performAction(action, () => markRefundPaid(action.id))
    } finally { if (!this._pendingAction) this.releaseAction(action) }
  },
  async performAction(action, write) {
    if (!this.actionCurrent(action) || action.phase === 'write') return
    action.phase = 'write'; this._pendingAction = action
    const receipt = action.refundRecovery
    this.setData({ eligibility: null, handoverEvidence: null, recoveryNeeded: true, refundRecoveryNeeded: action.kind === 'refund' })
    try {
      checked(await write(), '办理结果未能确认')
      action.writeSucceeded = true
    } catch (err) {
      action.writeError = err && err.message || '办理结果未能确认'
      action.writeRejected = !!(err && err.businessRejected)
      if (action.writeRejected && receipt) {
        try { action.refundRecovery = refundRecovery.rejected(receipt) }
        catch (_) { /* 保存失败仍保留原未知记录，不能伪造已清理或由计时解除等待。 */ }
      }
    }
    action.phase = 'recovery'
    if (!sameSession(action.snapshot) || this._unloaded) { this._pendingAction = null; this.releaseAction(action); return }
    if (this._hidden) return
    return this.recoverAction(action)
  },
  async recoverAction(action) {
    if (!action || this._hidden || this._unloaded || !sameSession(action.snapshot)) return false
    // 列表有截断上限，必须按原编号回读；弱网未知绝不自动重发退款。
    this.setData({ actionBusy: true, loading: true, recordsReady: false, recoveryNeeded: true, eligibility: null })
    try {
      const record = checked(await getPendingReturnRecord(action.id), '原申请结果未能核对')
      if (this._hidden || this._unloaded || !sameSession(action.snapshot) || this._pendingAction !== action) return false
      if (!record || !sameId(record.id, action.id) || record.type !== 2) throw new Error('原申请结果未能核对')
      if (action.refundRecovery) {
        // 离开的原页可能在本页恢复后才收到明确拒绝，重查时须合并该事实。
        const receipt = refundRecovery.pending(action.refundRecovery.actor)
        if (receipt && !sameId(receipt.recordId, action.id)) throw new Error('上次退款记录已变化，请核对原申请')
        if (receipt && !refundRecovery.sameAttempt(receipt, action.refundRecovery)) {
          action.refundRecovery = receipt; action.writeRejected = false; action.writeSucceeded = false; action.writeError = ''
        }
        if (receipt && receipt.writeRejected === true) action.writeRejected = true
      }
      const list = this.data.list.filter(r => !sameId(r.id, record.id)); list.unshift(this.decorateRecord(record))
      const d = record.returnDetail
      const completed = action.kind === 'refund' ? (action.refundRecovery && action.refundRecovery.payoutKey
        ? payoutRecorded(record, action.refundRecovery) : !!record.refundPaidTime || d && d.status === 'REFUNDED')
        : action.kind === 'receive' ? d ? ['RECEIVED', 'REFUNDED'].includes(d.status) : record.status === 2 || record.status === 3
          : action.kind === 'approve' ? d && d.status !== 'APPLIED'
            : action.kind === 'collect' ? d && d.feePaymentStatus === 2
              : action.kind === 'feeRefund' ? d && d.feePaymentStatus === 3
                : action.kind === 'reject' ? record.status === 4 || d && d.status === 'REJECTED'
                  : !!record.refundPaidTime
      // 2026-10-17：原先把一次成功 GET 当作写请求已结束，锁等待中的旧 RECEIVED
      // 会重新开放现金交付。未见最终结果且未获明确业务拒绝时，只能继续查询原编号。
      // 2026-10-17：合法历史驳回也能终结原请求；解除恢复等待不能提示成已退钱。
      const endedWithoutRefund = action.kind === 'refund' && !completed && !(action.refundRecovery && action.refundRecovery.payoutKey) && (d ? ['REJECTED', 'WITHDRAWN'].includes(d.status) : record.status === 4)
      // 2026-10-17：拒绝登记不等于现金未交付，必须保留原现金上下文，后续只能核实并补同步。
      const cashContext = action.refundRecovery && action.refundRecovery.channel !== CHANNEL_ONLINE
      const waiting = action.kind === 'refund' && !completed && !endedWithoutRefund && (!action.writeRejected || cashContext)
      if (!waiting && action.refundRecovery) refundRecovery.clear(action.refundRecovery)
      this._pendingAction = waiting ? action : null; this._recordsSession = action.snapshot
      this.setData({ list, recordsReady: true, loading: false, actionBusy: false, recoveryNeeded: waiting, refundRecoveryNeeded: waiting, loadError: '',
        actionError: completed ? '' : endedWithoutRefund ? '原申请已结束，但未确认退款交付。请核实实际钱款，勿再次交款。' : (action.writeError || '原申请尚未显示办理结果') + (waiting
          ? cashContext && action.writeRejected ? '；原交付登记尚未完成，请核实实际现金，仅同步原登记，勿再次交款。' : '；原申请仍待核对，请继续查询原结果，勿重复交款或办理。'
          : '；已重新核对原申请。涉及交款请核实实际交付，勿重复交款。') })
      this.releaseAction(action); this.refreshSelected()
      if (completed) wx.showToast({ title: '已核对办理结果', icon: 'success' })
      this.loadUndelivered()
      if (action.kind === 'refund' && (completed || endedWithoutRefund)) syncPendingReminder()
      if (!waiting && this.data.selected && this.data.selected.needsRefund) this.loadEligibility(this.data.selected.id)
      if (!waiting && this.data.selected) this.loadHandoverEvidence(this.data.selected.id)
      return true
    } catch (err) {
      if (!this._hidden && !this._unloaded && sameSession(action.snapshot) && this._pendingAction === action) {
        this.setData({ loading: false, actionBusy: false, recordsReady: false, actionError: (action.writeSucceeded ? '办理请求已成功，' : '办理结果尚未确认，') + '原申请未能重新核对。请先查原结果，勿再次交款或重复办理。', loadError: '原申请结果未能核对，请重试' })
        this.releaseAction(action)
      }
      return false
    }
  }
})
