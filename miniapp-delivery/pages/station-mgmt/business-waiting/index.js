const { showBusinessModal } = require('../../../utils/business-dialog')
const api = require('../../../api/business-rules')
const { barrelModeText, referenceText } = require('../../../utils/display-message')
const { syncPendingReminder } = require('../../../utils/pending-reminder')
const closeoutIntent = require('../../../utils/exception-action-intent')
const ticketExitRecovery = require('../../../utils/ticket-exit-recovery')
const { positiveId, readPage } = require('../../../utils/business-history-page')
const recoveryKey = s => 'refusal-recovery:STAFF:' + s.staffId + ':' + s.stationId
const sectionLabels = { stock: '缺货待补', returns: '退桶与退款', recoveries: '返还款', barrels: '净桶交接', refusals: '拒付核实', tickets: '原款水票批次' }
const appearance = require('../../../utils/spring-appearance')

Page({
  data: { loading: false, error: '', stock: [], returns: [], refusals: [], recoveries: [], barrels: [], tickets: [], stationId: null,
    ready: {}, errors: {}, counts: {}, limit: 200, focusSection: '', activeSection: 'all', waitingTabs: [{ key: 'all', label: '全部' }, { key: 'stock', label: '缺货' }, { key: 'returns', label: '退桶退款' }, { key: 'refusals', label: '拒付核实' }, { key: 'recoveries', label: '返还款' }, { key: 'barrels', label: '净桶交接' }], selectedRefusal: null, refusalAction: '',
    refusalReason: '', refusalBusy: false, pendingRefusal: false, refusalHistory: [], refusalHistoryError: '', scopeLines: [],
    ticketOpen: false, ticketLoading: false, ticketBusy: false, ticketError: '', ticketRecovery: null, ticketRecoveryError: '', refusalScope: 'ACTIVE', refusalNextBeforeId: null, refusalOrderId: null, refusalSearch: '', refusalSearchError: '', refusalLoading: false, refusalMoreError: '' },
  onLoad(options) {
    const section = options && options.section
    const focusSection = ['stock', 'returns', 'recoveries', 'barrels', 'refusals'].includes(section) ? section : ''
    this.setData({ focusSection, activeSection: focusSection || 'all' })
    if (options && positiveId(options.orderId)) {
      const orderId = String(options.orderId)
      this.setData({ refusalOrderId: orderId, refusalSearch: orderId, refusalScope: section === 'refusals' ? 'ALL' : 'ACTIVE' })
    }
  },
  onWaitingSection(e) {
    const key = e.currentTarget.dataset.key
    if (this.data.waitingTabs.some(tab => tab.key === key)) this.setData({ activeSection: key })
  },
  onShow() {
    appearance.show(this)
    this._refusalEpoch = (this._refusalEpoch || 0) + 1
    const app = getApp()
    const user = app.globalData.userInfo || {}
    if (!app.canAccessStationBusiness() || !['STATION_MANAGER', 'manager'].includes(user.role)) { app.routeByRole(true); return }
    const previous = this._refusalRecordsSession
    if (previous && (previous.user !== user || previous.staffId !== user.staffId || previous.stationId !== user.stationId || previous.generation !== (app._loginGeneration || 0))) {
      this.setData({ refusals: [], refusalScope: 'ACTIVE', refusalOrderId: null, refusalSearch: '', refusalNextBeforeId: null })
    }
    let ticketRecovery = null, ticketRecoveryError = ''
    try { ticketRecovery = ticketExitRecovery.read({ staffId: user.staffId, stationId: user.stationId }) }
    catch (err) { ticketRecoveryError = err.message || '上次退票记录未能核对，请保留原记录并核实款项' }
    this.setData({ stationId: user.stationId, ticketOpen: !!ticketRecovery || !!ticketRecoveryError,
      ticketLoading: false, tickets: [], ticketError: '', ticketBusy: false, ticketRecovery, ticketRecoveryError,
      selectedRefusal: null, refusalBusy: false, pendingRefusal: false, refusalHistory: [], refusalHistoryError: '' })
    this._recoveryError = ''
    try {
      const id = wx.getStorageSync(recoveryKey(this.refusalSession()))
      if (id && !positiveId(id)) throw new Error('上次办理订单编号无法识别，请联系负责人核实')
      if (id && !this.data.refusalOrderId) this.setData({ refusalOrderId: String(id), refusalSearch: String(id) })
    } catch (err) { this._recoveryError = err.message || '上次办理记录未能核对' }
    return this.loadData()
  },
  onHide() { appearance.hide(this); this._ticketSeq = (this._ticketSeq || 0) + 1; this._refusalEpoch = (this._refusalEpoch || 0) + 1; this._loadSeq = (this._loadSeq || 0) + 1 },
  onUnload() { appearance.hide(this); this.onHide() },
  async loadData() {
    const seq = this._loadSeq = (this._loadSeq || 0) + 1
    this._refusalReadSeq = (this._refusalReadSeq || 0) + 1
    const session = this.refusalSession(), request = this.refusalRequest()
    this.setData({ loading: true, refusalLoading: false, refusalMoreError: '', error: '', ready: {}, errors: {} })
    // 2026-10-02：旧查询含已结案历史及上限，不能当日常责任清单；新清单与首页 COUNT 同源。
    const results = await Promise.allSettled([api.getWaiting(), api.getRefusals(request)])
    if (seq !== this._loadSeq || !this.currentRefusalSession(session)) return
    const ready = {}, errors = {}, patch = {}
    const fail = (keys, message) => keys.forEach(key => { ready[key] = false; errors[key] = message || '读取失败，请重试' })
    results.forEach((r, i) => {
      const keys = i === 0 ? ['stock', 'returns', 'recoveries', 'barrels'] : ['refusals']
      if (r.status !== 'fulfilled') { fail(keys, r.reason && r.reason.message); return }
      if (!r.value || r.value.code !== 0 || r.value.data == null) { fail(keys, '读取未完成，请重试'); return }
      const data = r.value.data
      if (i === 0) {
        const c = data.counts || {}
        const totals = { stock: c.waitingStock, returns: c.returnsTotal, recoveries: c.recoveriesTotal, barrels: c.barrelsTotal }
        patch.counts = totals
        patch.limit = data.limit
        keys.forEach(key => {
          if ((key !== 'stock' && data.schemaAvailable !== true) || !Array.isArray(data[key]) || totals[key] == null || !Number.isFinite(Number(totals[key]))) {
            fail([key], '暂时无法核对，请重试或联系负责人')
          } else { ready[key] = true; patch[key] = data[key].map(row => this.waitingRow(row, key, session.stationId)) }
        })
      } else if (i === 1) {
        try {
          if (this._recoveryError) throw new Error(this._recoveryError)
          const page = readPage(r.value, request, 'order_id', session.stationId)
          patch.refusals = this.decorateRefusals(page.items, session)
          patch.refusalNextBeforeId = page.nextBeforeId
          ready.refusals = true; this._refusalRecordsSession = session
        } catch (err) { fail(['refusals'], err.message || '拒付清单未能核对，请重试') }
      }
    })
    // 保留上次行但明确标为未核对，隐藏办理按钮；失败时不出现“暂无待办”。
    this.setData(Object.assign(patch, { ready, errors, loading: false,
      error: Object.keys(errors).map(key => sectionLabels[key] + '：' + errors[key]).join('；') }))
    if (this.data.focusSection && ready[this.data.focusSection] && typeof wx.pageScrollTo === 'function') {
      wx.pageScrollTo({ selector: '#waiting-' + this.data.focusSection, duration: 0 })
    }
  },
  onRetry() { return this.loadData() },
  waitingRow(row, kind, stationId) {
    const station = (name, id) => referenceText(name || (id != null && String(id) === String(stationId) ? '本站' : ''), id, '水站')
    const view = { ...row, responsibleStationText: station(row.responsibleStationName, row.responsibleStationId) }
    if (kind === 'recoveries') Object.assign(view, { fromStationText: station(row.fromStationName, row.fromStationId),
      toStationText: station(row.toStationName, row.toStationId) })
    if (kind === 'barrels') Object.assign(view, { barrelModeText: barrelModeText(row.barrelMode),
      sourceStationText: station(row.sourceStationName, row.sourceStationId), targetStationText: station(row.targetStationName, row.targetStationId) })
    return view
  },
  refusalRequest() { return this.data.refusalOrderId ? { scope: this.data.refusalScope, orderId: this.data.refusalOrderId } : { scope: this.data.refusalScope } },
  decorateRefusals(rows, s) {
    const actor = 'STAFF:' + s.staffId + ':' + s.stationId
    return rows.map(row => Object.assign({}, row, {
      retryRevoke: !!closeoutIntent.read(actor, 'REFUSAL:' + row.order_id, 'REVOKE'),
      retryRelease: !!closeoutIntent.read(actor, 'REFUSAL:' + row.order_id, 'RELEASE'),
      retryScope: !!closeoutIntent.read(actor, 'REFUSAL:' + row.order_id, 'SCOPE')
    }))
  },
  resetRefusals(patch) {
    this.setData(Object.assign({ refusals: [], refusalNextBeforeId: null, selectedRefusal: null, refusalAction: '', refusalReason: '',
      refusalHistory: [], refusalHistoryError: '', refusalSearchError: '', refusalMoreError: '' }, patch))
  },
  onRefusalSearchInput(e) { this.setData({ refusalSearch: e.detail.value, refusalSearchError: '' }) },
  onRefusalScope(e) {
    const scope = e.currentTarget.dataset.scope
    if (!['ACTIVE','ALL'].includes(scope) || this.data.refusalBusy || this.data.pendingRefusal) return
    this.resetRefusals({ refusalScope: scope, refusalOrderId: null, refusalSearch: '' }); return this.loadData()
  },
  onRefusalSearch() {
    if (this.data.refusalBusy || this.data.pendingRefusal) return
    const id = String(this.data.refusalSearch || '').trim()
    if (!positiveId(id)) { this.setData({ refusalSearchError: '请输入有效的订单编号' }); return }
    this.resetRefusals({ refusalOrderId: id }); return this.loadData()
  },
  onClearRefusalSearch() {
    if (this.data.refusalBusy || this.data.pendingRefusal) return
    this.resetRefusals({ refusalOrderId: null, refusalSearch: '' }); return this.loadData()
  },
  async onMoreRefusals() {
    if (this.data.loading || this.data.refusalLoading || this.data.refusalBusy || !this.data.ready.refusals ||
        this.data.refusalOrderId || !this.data.refusalNextBeforeId || !this.currentRefusalSession(this._refusalRecordsSession)) return
    const s = this.refusalSession(), seq = this._refusalReadSeq = (this._refusalReadSeq || 0) + 1
    const request = { scope: this.data.refusalScope, beforeId: this.data.refusalNextBeforeId }
    const current = () => seq === this._refusalReadSeq && this.currentRefusalSession(s)
    this.setData({ refusalLoading: true, refusalMoreError: '' })
    try {
      const page = readPage(await api.getRefusals(request), request, 'order_id', s.stationId)
      if (!current()) return
      const rows = this.decorateRefusals(page.items, s)
      this.setData({ refusals: this.data.refusals.concat(rows.filter(r => !this.data.refusals.some(old => String(old.order_id) === String(r.order_id)))), refusalNextBeforeId: page.nextBeforeId })
    } catch (err) { if (current()) this.setData({ refusalMoreError: err.message || '更早拒付记录未能核对，请重试' }) }
    finally { if (current()) this.setData({ refusalLoading: false }) }
  },
  async afterAction() { await this.loadData(); await syncPendingReminder() },
  onOrder(e) { wx.navigateTo({ url: '/pages/order/detail?id=' + e.currentTarget.dataset.id }) },
  refusalSession() {
    const user = getApp().globalData.userInfo || {}
    return { user, staffId: user.staffId, stationId: user.stationId, epoch: this._refusalEpoch, generation: getApp()._loginGeneration || 0 }
  },
  currentRefusalSession(s) {
    const app = getApp(), user = app.globalData.userInfo
    return !!s && !!app.globalData.isLogin && user === s.user && user.staffId === s.staffId && user.stationId === s.stationId &&
      this._refusalEpoch === s.epoch && (app._loginGeneration || 0) === s.generation && ['STATION_MANAGER', 'manager'].includes(user.role)
  },
  async onRefusalHistory(e) {
    if (!this.data.ready.refusals || this.data.loading || this.data.refusalLoading || this.data.refusalBusy || !this.currentRefusalSession(this._refusalRecordsSession)) return
    const row = this.data.refusals.find(r => String(r.order_id) === String(e.currentTarget.dataset.id))
    if (!row) return
    const s = this.refusalSession()
    this.setData({ selectedRefusal: row, refusalAction: '', refusalHistory: [], refusalHistoryError: '' })
    try {
      const response = await api.refusalHistory(row.order_id)
      if (!this.currentRefusalSession(s) || this.data.selectedRefusal !== row) return
      if (!Array.isArray(response.data)) throw new Error('处理历史未完整加载')
      this.setData({ refusalHistory: response.data })
    } catch (err) { if (this.currentRefusalSession(s)) this.setData({ refusalHistoryError: err.message || '历史没加载出来，请重试' }) }
  },
  onOpenRefusalResolution(e) {
    if (!this.data.ready.refusals || this.data.loading || this.data.refusalLoading || this.data.refusalBusy || !this.currentRefusalSession(this._refusalRecordsSession)) return
    const { id, action } = e.currentTarget.dataset
    if (!['REVOKE', 'RELEASE', 'SCOPE'].includes(action)) return
    const row = this.data.refusals.find(r => String(r.order_id) === String(id))
    const s = this.refusalSession()
    if (!row || !s.staffId || !s.stationId || !this.currentRefusalSession(s)) return
    try {
      const pending = closeoutIntent.read('STAFF:' + s.staffId + ':' + s.stationId, 'REFUSAL:' + row.order_id, action)
      if (action === 'SCOPE' && (!Array.isArray(row.scopeProducts) || !Array.isArray(row.freezeScope))) throw new Error('争议商品与冻结范围未能读取，请重试核对')
      if (!pending && !(action === 'REVOKE' ? row.canRevoke : action === 'SCOPE' ? row.scopeEditable : row.canRelease)) return
      const scopeLines = action === 'SCOPE' ? (pending ? pending.items : row.scopeProducts).map(product => {
        const old = (pending ? pending.items : row.freezeScope).find(line => String(line.productId) === String(product.productId))
        const source = row.scopeProducts.find(line => String(line.productId) === String(product.productId))
        return { productId: product.productId, productName: source && source.productName || '原请求商品 #' + product.productId, amount: old ? String(old.amount) : '' }
      }) : []
      this.setData({ selectedRefusal: row, refusalAction: action, refusalReason: pending ? pending.reason : '', pendingRefusal: !!pending,
        refusalHistory: [], refusalHistoryError: '', scopeLines })
    } catch (err) { wx.showToast({ title: err.message, icon: 'none' }) }
  },
  onRefusalReason(e) { this.setData({ refusalReason: e.detail.value }) },
  onScopeAmount(e) {
    if (this.data.refusalBusy || this.data.pendingRefusal) return
    const id = e.currentTarget.dataset.id
    this.setData({ scopeLines: this.data.scopeLines.map(line => String(line.productId) === String(id) ? Object.assign({}, line, { amount: e.detail.value }) : line) })
  },
  onRetryRefusalResolution() {
    const s = this.refusalSession(), row = this.data.selectedRefusal
    try {
      const pending = closeoutIntent.read('STAFF:' + s.staffId + ':' + s.stationId, 'REFUSAL:' + row.order_id, this.data.refusalAction)
      if (!pending) return
      this.setData({ refusalReason: pending.reason }); return this.onSubmitRefusalResolution()
    } catch (err) { wx.showToast({ title: err.message, icon: 'none' }) }
  },
  async onSubmitRefusalResolution() {
    const row = this.data.selectedRefusal, action = this.data.refusalAction, s = this.refusalSession()
    if (this.data.refusalBusy || !row || !['REVOKE', 'RELEASE', 'SCOPE'].includes(action) || !this.currentRefusalSession(s) || !this.currentRefusalSession(this._refusalRecordsSession)) return
    this.setData({ refusalBusy: true })
    let intent
    try {
      if (action === 'SCOPE' && (!Array.isArray(row.scopeProducts) || !Array.isArray(row.freezeScope))) throw new Error('争议范围尚未核实，请保留原请求并重新读取')
      const items = action === 'SCOPE' ? this.data.scopeLines.filter(line => String(line.amount).trim() !== '' && Number(line.amount) !== 0).map(line => ({ productId: line.productId, amount: String(line.amount).trim() })) : undefined
      intent = closeoutIntent.prepare('STAFF:' + s.staffId + ':' + s.stationId, 'REFUSAL:' + row.order_id, action, this.data.refusalReason || (action === 'SCOPE' ? '本站核对本案争议商品及冻结金额' : ''), row.version, items)
      this.setData({ pendingRefusal: true })
      wx.setStorageSync(recoveryKey(s), String(row.order_id))
      const response = await (action === 'REVOKE' ? api.revokeRefusal : action === 'SCOPE' ? api.confirmFreeze : api.releaseRefusalFreeze)(row.order_id, closeoutIntent.payload(intent))
      if (!this.currentRefusalSession(s)) return
      if (!response || response.code !== 0 || !response.data || !response.data.id || Number(response.data.orderId) !== Number(row.order_id) || response.data.action !== action) throw new Error('办理结果未确认，请原样重试')
      closeoutIntent.clear(intent)
      if (String(wx.getStorageSync(recoveryKey(s))) === String(row.order_id)) wx.removeStorageSync(recoveryKey(s))
      this.setData({ selectedRefusal: null, refusalAction: '', refusalReason: '', pendingRefusal: false })
      wx.showToast({ title: '处理记录已保存', icon: 'success' }); await this.afterAction()
    } catch (err) {
      if (this.currentRefusalSession(s)) {
        if (intent && err.businessRejected) {
          closeoutIntent.clear(intent)
          if (String(wx.getStorageSync(recoveryKey(s))) === String(row.order_id)) wx.removeStorageSync(recoveryKey(s))
          this.setData({ pendingRefusal: false, selectedRefusal: null }); await this.loadData()
        }
        wx.showToast({ title: err.message || '办理结果未确认，请重试', icon: 'none' })
      }
    }
    finally { if (this.currentRefusalSession(s)) this.setData({ refusalBusy: false }) }
  },
  onReturns(e) {
    if (!this.data.ready.returns || this.data.loading) return
    const id = e.currentTarget.dataset.id
    wx.navigateTo({ url: '/pages/station-mgmt/barrel-return/index' + (id ? '?recordId=' + encodeURIComponent(id) : '') })
  },
  onAllReturns() { wx.navigateTo({ url: '/pages/station-mgmt/barrel-return/index' }) },
  async onOpenTickets() {
    if (this.data.ticketLoading || this.data.ticketBusy) return
    const session = this.refusalSession(), seq = this._ticketSeq = (this._ticketSeq || 0) + 1
    this.setData({ ticketOpen: true, ticketLoading: true, ticketError: '', tickets: [] })
    try {
      const response = await api.getTicketExitBatches()
      if (seq !== this._ticketSeq || !this.currentRefusalSession(session)) return
      if (!response || response.code !== 0 || !Array.isArray(response.data)) throw new Error('未能核对可退批次，请重试')
      this.setData({ tickets: response.data })
    } catch (err) {
      if (seq === this._ticketSeq && this.currentRefusalSession(session)) this.setData({ ticketError: err.message || '未能核对可退批次，请重试' })
    } finally {
      if (seq === this._ticketSeq && this.currentRefusalSession(session)) this.setData({ ticketLoading: false })
    }
  },
  onCloseTickets() {
    if (this.data.ticketBusy) return
    this._ticketSeq = (this._ticketSeq || 0) + 1
    this.setData({ ticketOpen: false, ticketLoading: false, ticketError: '', tickets: [] })
  },
  onTicketRefund(e) {
    const batch = this.data.tickets.find(t => String(t.paymentId) === String(e.currentTarget.dataset.id))
    if (!batch || !this.data.ticketOpen || this.data.ticketLoading || this.data.ticketError || this.data.ticketBusy) return
    const session = this.refusalSession()
    if (this.data.ticketRecoveryError) {
      wx.showToast({ title: this.data.ticketRecoveryError, icon: 'none' }); return
    }
    let old
    try { old = ticketExitRecovery.read(session) }
    catch (err) { this.setData({ ticketRecoveryError: err.message }); wx.showToast({ title: err.message, icon: 'none' }); return }
    if (old) {
      if (!ticketExitRecovery.sameContent(old, batch)) {
        const message = '上次退票结果仍待核实，不能改数量、金额或换批次；请先核实原请求'
        this.setData({ ticketRecovery: old, ticketRecoveryError: message })
        wx.showToast({ title: message, icon: 'none' }); return
      }
      return this.submitTicketRefund(old, session)
    }
    this.setData({ ticketBusy: true })
    const release = () => { if (this.currentRefusalSession(session)) this.setData({ ticketBusy: false }) }
    let submitted = false
    showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083', title: '退本批剩余水票',
      content: batch.customerName + ' · ' + batch.productName + '，余 ' + batch.remainingQty + ' 张，原渠道 ' + batch.paymentMethodText + '，金额 ¥' + batch.refundAmount + '。现金确认前须实际交付；微信须退款渠道成功。余额变化会拒绝本次操作，须重新确认。', confirmText: '确认退款',
      success: async r => {
        if (submitted) return
        if (!r.confirm || !this.currentRefusalSession(session)) { release(); return }
        submitted = true
        let record
        try { record = ticketExitRecovery.prepare(session, batch) }
        catch (err) {
          release()
          if (this.currentRefusalSession(session)) this.setData({ ticketRecoveryError: err.message, ticketError: '' })
          wx.showToast({ title: err.message || '退票请求未能保存，尚未提交', icon: 'none' })
          return
        }
        await this.submitTicketRefund(record, session)
      }, fail: release })
  },
  async onRetryTicketRefund() {
    const session = this.refusalSession()
    if (this.data.ticketBusy) return
    let record
    try { record = ticketExitRecovery.read(session) }
    catch (err) { this.setData({ ticketRecoveryError: err.message }); return }
    if (!record) { this.setData({ ticketRecovery: null, ticketRecoveryError: '' }); return }
    await this.submitTicketRefund(record, session)
  },
  keepTicketRecoveryUnknown(record) {
    // 状态必须写回模块读取层，而不是只改页面副本：否则 active 仍是 pending，
    // 下一次 businessRejected 会把“退款已成功但清理失败”的凭据误清。
    let value = Object.assign({}, record, { phase: 'unknown' }), error = ''
    try { value = ticketExitRecovery.markUnknown(record) }
    catch (err) { error = err.message }
    return { value, error }
  },
  async submitTicketRefund(record, session) {
    if (!record || !this.currentRefusalSession(session)) return
    const wasUnknown = record.phase === 'unknown'
    this.setData({ ticketBusy: true, ticketRecovery: record, ticketRecoveryError: '', ticketError: '' })
    try {
      await api.refundTickets(record.paymentId, record.quantity, record.amount, record.requestKey)
      if (!this.currentRefusalSession(session)) return
      try { ticketExitRecovery.clear(record) }
      catch (err) {
        // 退款已成功但本机记录未能清除：把 unknown 写回模块读取层，保留原键。
        // 这样下次重试即使被业务拒绝，也不会把已成功的退款凭据当成“首次未成功”清掉。
        const kept = this.keepTicketRecoveryUnknown(record)
        this.setData({ ticketRecovery: kept.value,
          ticketRecoveryError: [err.message, kept.error].filter(Boolean).join('；') })
        wx.showToast({ title: '退票已成功，但本机记录未能清除，请勿重复提交', icon: 'none' }); return
      }
      this.setData({ ticketRecovery: null, ticketRecoveryError: '', ticketBusy: false })
      await this.onOpenTickets(); await this.afterAction()
      if (this.currentRefusalSession(session)) wx.showToast({ title: '已退票', icon: 'success' })
    } catch (err) {
      if (!this.currentRefusalSession(session)) return
      if (err && err.businessRejected === true) {
        // 只有“首次请求就被明确拒绝”才能证明没有形成退款。
        // 如果上一次已经是未知结果，本次重试被权限/站点/业务闸拒绝，不能反推第一次没成功；
        // 必须保留原键原内容，直到原结果被明确核实。
        if (wasUnknown) {
          const kept = this.keepTicketRecoveryUnknown(record)
          this.setData({ ticketRecovery: kept.value, ticketRecoveryError: kept.error, ticketBusy: false,
            ticketError: '原退票请求结果仍未核实，本次拒绝不能证明原请求未退款；请保留原记录并核实' })
        } else {
          let clearError = ''
          try { ticketExitRecovery.clear(record) } catch (e) { clearError = e.message }
          const kept = clearError ? this.keepTicketRecoveryUnknown(record) : null
          this.setData({ ticketRecovery: kept ? kept.value : null,
            ticketRecoveryError: [clearError, kept && kept.error].filter(Boolean).join('；'),
            ticketError: err.message || '退票被拒绝', ticketBusy: false })
          await this.onOpenTickets()
          if (this.currentRefusalSession(session)) this.setData({ ticketError: clearError || err.message || '退票被拒绝' })
        }
      } else {
        const kept = this.keepTicketRecoveryUnknown(record)
        this.setData({ ticketRecovery: kept.value, ticketRecoveryError: kept.error,
          ticketError: kept.error || '退票结果未确认，请先重试原请求或核实结果，勿重新提交' })
      }
      wx.showToast({ title: err.message || '退票结果未确认', icon: 'none' })
    } finally { if (this.currentRefusalSession(session)) this.setData({ ticketBusy: false }) }
  },
  onProposal(e) {
    const id=e.currentTarget.dataset.id
    if (!this.data.ready.barrels || this.data.loading || !this.data.barrels.some(b => String(b.orderId) === String(id) && b.nextAction === 'proposal')) return
    wx.showActionSheet({ itemList: ['补同型空桶（不折款）', '双方协商桶损或折款总金额'], success: picked => {
      const mode=picked.tapIndex===0?'RETURN_EMPTY':'SETTLE_BARREL'
      const submit = (amount) => showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '提交方案', title: '提出桶争议处理方案', editable: true, placeholderText: '桶来源、责任归属、交接安排及补偿凭据（必填）',
        content: (mode==='RETURN_EMPTY'?'补同型空桶':'桶补偿总额 ¥'+amount)+'。须履约站另行确认；不会改写客户押金及实际桶数。',
        success: async r => { if(!r.confirm)return
          try { await api.proposeBarrels(id,{barrelMode:mode,barrelAmount:amount,note:r.content}); await this.afterAction() }
          catch(err) { wx.showToast({title:err.message||'方案未提交',icon:'none'}) }
        } })
      if(mode==='RETURN_EMPTY')submit(0)
      else showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '确认金额',title:'桶补偿总金额',editable:true,placeholderText:'金额（元，最多两位小数）',content:'金额只属于本次桶争议，不包含水费、服务报酬和客户押金。',success:r=>{
        if(!r.confirm)return
        if(!/^\d+(\.\d{1,2})?$/.test(r.content||'')){wx.showToast({title:'请输入有效金额',icon:'none'});return}
        submit(Number(r.content))
      }})
    } })
  },
  async action(e) {
    const { action, id } = e.currentTarget.dataset
    const kind = action === 'freeze' ? 'refusals' : ['sent', 'received'].includes(action) ? 'recoveries' : 'barrels'
    const row = this.data[kind].find(b => String(b.orderId || b.order_id) === String(id))
    if (!row || !this.data.ready[kind] || this.data.loading) return
    if (kind !== 'refusals' && action !== 'dispute' && row.nextAction !== action) return
    const refusalSession = kind === 'refusals' ? this.refusalSession() : null, loadSeq = this._loadSeq
    if (action === 'freeze' && (!row.canFreeze || this.data.refusalLoading || this.data.refusalBusy || !this.currentRefusalSession(this._refusalRecordsSession))) return
    if (kind === 'refusals') this.setData({ refusalBusy: true })
    const current = () => !refusalSession || this.currentRefusalSession(refusalSession) && loadSeq === this._loadSeq
    const release = () => { if (refusalSession && this.currentRefusalSession(refusalSession)) this.setData({ refusalBusy: false }) }
    const descriptions = { freeze: '核实他站拒付，冻结本站退押金资格（不扣押金）', sent: '已实际交付站间返还款', received: '站间返还款已经实际收到', barrels: '确认本方实际完成桶或桶款交接', dispute: '报告桶损或交接争议', agree: '同意归属站的桶争议处理方案' }
    const item=this.data.barrels.find(b=>String(b.orderId)===String(id))
    showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '确认办理', cancelText: '暂不办理', title: descriptions[action], editable: ['sent','barrels','dispute'].includes(action), placeholderText: '实际交付凭据及差异处理说明',
      content: action==='agree' && item ? (item.resolutionNote || '请核对交接方案')+'；桶方案 '+barrelModeText(item.barrelMode)+'，总额 ¥'+item.barrelAmount+'。同意方案后仍须确认实际交付。' : '确认必须与实际交付一致；桶交接需双方分别确认。', success: async (r) => {
        if (!r.confirm || !current()) { release(); return }
        try {
          if (action === 'freeze') await api.confirmFreeze(id)
          if (action === 'sent') await api.recoverySent(id, r.content)
          if (action === 'received') await api.recoveryReceived(id)
          if (action === 'barrels') await api.barrelReceived(id, r.content)
          if (action === 'dispute') await api.disputeBarrels(id, r.content)
          if (action === 'agree') await api.agreeBarrels(id)
          if (current()) await this.afterAction()
        } catch (err) { if (current()) wx.showToast({ title: err.message || '操作未成功', icon: 'none' }) }
        finally { release() }
      }, fail: release })
  }
})
