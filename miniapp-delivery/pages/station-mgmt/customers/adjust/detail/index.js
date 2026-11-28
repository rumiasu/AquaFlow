const { showBusinessModal } = require('../../../../../utils/business-dialog')
const { captureSession, currentSession } = require('../../../../../utils/request')
const imageDisplay = require('../../../../../behaviors/imageDisplay')
// 站长资产调整单详情（含快照、证据图、执行 / 撤销）
const { getAdjustment, executeAdjustment, reverseAdjustment } = require('../../../../../api/station-mgmt')
const { referenceText } = require('../../../../../utils/display-message')

/**
 * 快照字段的展示标签。
 * 后端 before/after 快照是 JSON 串：{"right":..,"over":..,"occupied":..,"ticket":..,"deposit":..}，
 * 这里只把键翻成人话（字段名，不是「类型→文案」映射），键名一律照抄后端。
 */
const SNAPSHOT_FIELDS = [
  { key: 'right', label: '拥有桶数(个)' },
  { key: 'over', label: '欠桶(个)' },
  { key: 'occupied', label: '占用(个)' },
  { key: 'ticket', label: '水票(张)' },
  { key: 'deposit', label: '押金(元)' }
]

function parseSnapshot(raw) {
  if (!raw) return null
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw
    return (obj && typeof obj === 'object') ? obj : null
  } catch (e) {
    // 原记录仍保留；展示层明确待核实，不能把损坏内容当作有效资产快照。
    return null
  }
}

/**
 * 把 before/after 两个快照串合并成一张对照表（在 JS 里拼好，wxml 只做取值）。
 * 任一侧缺失时该侧显示「—」，不拿 0 冒充真实值。
 */
function buildSnapshotRows(beforeRaw, afterRaw) {
  const before = parseSnapshot(beforeRaw)
  const after = parseSnapshot(afterRaw)
  if (!before && !after) return []
  const val = (obj, key) => {
    if (!obj) return '—'
    const v = obj[key]
    return v === null || v === undefined ? '未记录' : (Number.isFinite(Number(v)) && v !== '' ? String(v) : '待核实')
  }
  return SNAPSHOT_FIELDS.map(f => ({
    label: f.label,
    before: val(before, f.key),
    after: val(after, f.key)
  }))
}

/** 登记快照只翻译已核实的字段名；原记录仍保留，不把内部字段或无法解读的值直接显示给员工。 */
function snapshotDisplay(raw) {
  const obj = parseSnapshot(raw)
  if (!obj || Array.isArray(obj)) return '原记录暂不能解读，请保留调整单编号并联系负责人核实'
  const lines = SNAPSHOT_FIELDS.filter(f => Object.prototype.hasOwnProperty.call(obj, f.key)).map(f => {
    const value = obj[f.key]
    return f.label + '：' + (value === null || value === undefined ? '未记录' : value !== '' && Number.isFinite(Number(value)) ? value : '待核实')
  })
  const other = Object.keys(obj).filter(key => !SNAPSHOT_FIELDS.some(f => f.key === key)).length
  if (other) lines.push('另有 ' + other + ' 项登记内容待核实，请联系负责人核对原单')
  return lines.join('；') || '尚未取得可核实的登记项目'
}

/**
 * 展示字段全部来自后端下发的文案（adjustTypeText / statusText），
 * 前端不做任何「类型→文案」「状态→文案」映射，只做数值格式化与布尔派生。
 */
function decorate(a) {
  const qty = a.qty
  const amount = a.amount
  const unitPrice = a.unitPrice
  const hasQty = qty !== null && qty !== undefined
  const hasAmount = amount !== null && amount !== undefined
  const hasUnitPrice = unitPrice !== null && unitPrice !== undefined
  // evidence 是逗号分隔串；上传接口返回的是可直接给 <image> 用的 URL
  const evidenceList = a.evidence
    ? String(a.evidence).split(',').map(s => s.trim()).filter(Boolean)
    : []
  return Object.assign({}, a, {
    customerText: referenceText(a.customerName, a.customerId, '客户'),
    productText: referenceText(a.productName, a.productId, '商品'),
    hasQty: hasQty,
    // 带符号展示：正数补 + 号。仅 OVER_ADJUST 可能为负（负=核销欠桶）
    qtyText: hasQty ? (qty > 0 ? '+' + qty : String(qty)) : '',
    hasAmount: hasAmount,
    amountText: hasAmount ? Number(amount).toFixed(2) : '',
    hasUnitPrice: hasUnitPrice,
    unitPriceText: hasUnitPrice ? Number(unitPrice).toFixed(2) : '',
    isMigratedText: a.isMigrated === 1 ? '是（按商品当前押金推断，退款时需二次确认）' : a.isMigrated === 0 ? '否' : '是否推断待核实',
    priceSourceText: ({ 1: '明确登记的单价', 2: '当时商品押金', 3: '当前商品押金（推断）' })[a.priceSource] || '单价来源待核实',
    evidenceList: evidenceList,
    snapshotRows: buildSnapshotRows(a.beforeSnapshot, a.afterSnapshot),
    beforeDisplay: a.beforeSnapshot ? snapshotDisplay(a.beforeSnapshot) : '',
    afterDisplay: a.afterSnapshot ? snapshotDisplay(a.afterSnapshot) : '',
    beforeRaw: a.beforeSnapshot || '',
    afterRaw: a.afterSnapshot || '',
    createTimeText: a.createTime || '',
    executeTimeText: a.executeTime || '',
    isPending: a.status === 'PENDING',
    isEffective: a.status === 'EFFECTIVE',
    canReverse: a.status === 'EFFECTIVE' && a.canReverse === true,
    reverseUnavailableReason: a.status === 'EFFECTIVE' && a.canReverse !== true
      ? (a.reverseUnavailableReason || '尚未取得撤销条件，请刷新原单后查看；需要时先核对原单及资产流水。') : '',
    // 仅用于配色，文案仍用后端下发的 statusText
    statusClass: a.status === 'PENDING' ? 'pending' : (a.status === 'EFFECTIVE' ? 'effective' : 'muted')
  })
}

const appearance = require('../../../../../utils/spring-appearance')

Page({
  behaviors: [imageDisplay],
  onDisplayImageError(e) { return imageDisplay.methods.onDisplayImageError.call(this, e) },
  data: {
    rawExpanded: false,
    id: null,
    loading: true,
    detail: null,
    loadError: '',
    denied: false,
    deniedText: '',
    executing: false,
    reversing: false,
    reverseError: '',
    reverseClientToken: ''
  },

  onToggleRaw() {
    this.setData({ rawExpanded: !this.data.rawExpanded })
  },

  onShow() {
    appearance.show(this)
    const wasHidden = this._hidden; this._hidden = false
    if (this._session && !currentSession(this._session)) { this._session = captureSession(); this._reverseDraft = ''; this.updateReverseWarning(); this._loadSeq = (this._loadSeq || 0) + 1; this.setData({ id: null, detail: null, loading: false, executing: false, reversing: false, reverseError: '', loadError: '账号或水站已变化，请返回列表重新选择。' }); return }
    if (wasHidden && this.data.id) return this.loadData()
  },
  onHide() { appearance.hide(this); this._hidden = true; this._reversePrompt = null; this._executePrompt = null; this._loadSeq = (this._loadSeq || 0) + 1 },
  onUnload() { appearance.hide(this); this.onHide(); this._unloaded = true; if (typeof wx.disableAlertBeforeUnload === 'function') wx.disableAlertBeforeUnload() },
  updateReverseWarning() {
    if (this._reverseDraft && typeof wx.enableAlertBeforeUnload === 'function') wx.enableAlertBeforeUnload({ message: '未提交的撤销原因仅在本页保留，确定离开吗？' })
    else if (!this._reverseDraft && typeof wx.disableAlertBeforeUnload === 'function') wx.disableAlertBeforeUnload()
  },
  onLoad(options) {
    this._session = captureSession()
    const app = getApp()
    if (!app.canAccessStationBusiness()) {
      this.setData({ denied: true, deniedText: '当前账号没有水站业务权限' })
      app.routeByRole(true)
      return
    }
    if (!app.isStationManager()) {
      this.setData({ denied: true, deniedText: '资产调整仅站长可操作，请联系站长处理' })
      return
    }
    const id = options && options.id ? Number(options.id) : null
    this.setData({
      id: id,
      // 撤销的幂等键：与新建同规则（时间戳+随机数），前缀区分以免与创建单的 token 撞车；
      // 同一页面复用同一个 token，重复点「确认撤销」不会生成第二张反向单。
      reverseClientToken: 'ADJR-' + Date.now() + '-' + Math.floor(Math.random() * 1000)
    })
    if (!id) {
      this.setData({ loading: false, loadError: '缺少调整单编号，请返回列表重新选择' })
      wx.showToast({ title: '缺少调整单编号', icon: 'none' })
      return
    }
    this.loadData()
  },

  onPullDownRefresh() {
    if (this.data.denied || !this.data.id) {
      wx.stopPullDownRefresh()
      return
    }
    this.loadData().then(() => wx.stopPullDownRefresh())
  },

  onRetry() { return this.loadData() },
  onBackList() { wx.navigateBack({ delta: 1 }) },

  async loadData() {
    if (!this.data.id) return
    const session = captureSession(), seq = this._loadSeq = (this._loadSeq || 0) + 1
    this.setData({ loading: true, loadError: '' })
    try {
      const res = await getAdjustment(this.data.id)
      if (seq !== this._loadSeq || !currentSession(session)) return
      if (res.code === 0 && res.data) {
        this.setData({ detail: decorate(res.data), reverseError: res.data.status === 'REVERSED' ? '' : this.data.reverseError })
      } else {
        this.setData({ loadError: res.message || '暂未读取到调整单，请重新核对' })
        wx.showToast({ title: res.message || '调整单不存在', icon: 'none' })
      }
    } catch (err) {
      if (seq !== this._loadSeq || !currentSession(session)) return
      this.setData({ loadError: err.message || '调整单读取失败，请重试' })
      wx.showToast({ title: err.message || '加载失败', icon: 'none' })
    } finally {
      if (seq === this._loadSeq && currentSession(session)) this.setData({ loading: false })
    }
  },

  /** 核实入口只读，不创建另一张调整单，也不把数量相反当作恢复原批次。 */
  canVerify() {
    return !this.data.denied && !this._hidden && !this._unloaded && this.data.detail
      && this._session && currentSession(this._session)
  },
  onOpenCustomerAssets() {
    if (!this.canVerify() || !this.data.detail.customerId) return
    wx.navigateTo({ url: '/pages/station-mgmt/customers/detail/index?id=' + encodeURIComponent(this.data.detail.customerId) })
  },
  onCopyVerification() {
    if (!this.canVerify()) return
    const detail = this.data.detail
    const lines = [
      '资产调整核实：' + (detail.adjustNo || '编号未记录') + '（编号 ' + detail.id + '）',
      '客户：' + detail.customerText,
      '调整类型：' + (detail.adjustTypeText || '待核实'),
      '最近读取状态：' + (detail.statusText || '待核实'),
      detail.productId ? '商品：' + detail.productText : '',
      detail.hasQty ? '数量：' + detail.qtyText : '',
      detail.hasAmount ? '金额：¥' + detail.amountText : '',
      '原调整原因：' + (detail.reason || '未填写'),
      detail.reverseUnavailableReason ? '撤销条件：' + detail.reverseUnavailableReason : '',
      this.data.reverseError ? '上次撤销提示：' + this.data.reverseError : '',
      this.data.loadError ? '重新读取提示：' + this.data.loadError : '',
      '请在本站核对原单、原批次与资产流水；请勿另建相反调整代替撤销。'
    ]
    wx.setClipboardData({ data: lines.filter(Boolean).join('\n') })
  },

  /** 撤销的单据 / 反向单互跳。用 redirectTo 而不是 navigateTo：两单互相引用，层层压栈迟早爆栈 */
  onOpenRelated(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.redirectTo({ url: `/pages/station-mgmt/customers/adjust/detail/index?id=${id}` })
  },

  onPreviewEvidence(e) {
    const index = Number(e.currentTarget.dataset.index)
    wx.previewImage({ current: this.data.detail.evidenceList[index], urls: this.data.detail.evidenceList })
  },

  /** 执行前核对原单，取消或身份变化不写入。 */
  onExecute() {
    const detail = this.data.detail
    if (!detail || !detail.isPending || this.data.executing || this._executePrompt || this._hidden || this._unloaded) return
    const session = captureSession(), prompt = this._executePrompt = {}
    const what = detail.hasQty ? `数量 ${detail.qtyText}` : (detail.hasAmount ? `金额 ¥${detail.amountText}` : '数量或金额待核实')
    showBusinessModal({ title: '执行调整单', content: `确定执行 ${detail.adjustNo}？\n类型：${detail.adjustTypeText}，${what}。\n执行后立即改写该客户在本站的资产。撤销需核对原始记录及当前资产条件，无法撤销时须核实原单和流水。`, confirmText: '执行',
      success: async res => {
        if (this._executePrompt !== prompt) return
        this._executePrompt = null
        if (!res.confirm || this._hidden || this._unloaded || !currentSession(session) || !this.data.detail || this.data.detail.id !== detail.id || !this.data.detail.isPending || this.data.executing) return
        this.setData({ executing: true }); wx.showLoading({ title: '执行中...' })
        try { await executeAdjustment(detail.id); if (!this._hidden && !this._unloaded && currentSession(session)) { wx.showToast({ title: '已执行生效', icon: 'success' }); this.loadData() } }
        catch (err) { if (!this._hidden && !this._unloaded && currentSession(session)) { wx.showToast({ title: err.message || '执行失败', icon: 'none', duration: 3000 }); this.loadData() } }
        finally { wx.hideLoading(); if (!this._unloaded && currentSession(session)) this.setData({ executing: false }) }
      }, fail: () => { if (this._executePrompt === prompt) this._executePrompt = null }
    })
  },

  /** 单次确认包括反向影响与必填原因；身份或页面变化后不发送。 */
  onReverse() {
    const detail = this.data.detail
    if (!detail || detail.canReverse !== true || this.data.loading || this.data.loadError || this.data.reversing || this._reversePrompt || this._hidden || this._unloaded || (this._session && !currentSession(this._session))) return
    const session = captureSession(), prompt = this._reversePrompt = {}
    const what = detail.hasQty ? `数量 ${detail.qtyText}` : (detail.hasAmount ? `金额 ¥${detail.amountText}` : '数量或金额待核实')
    showBusinessModal({
      title: '确认撤销', editable: true, initialValue: this._reverseDraft || '',
      description: `申请撤销 ${detail.adjustNo}（${detail.adjustTypeText}，${what}）。提交时会重新核对原始记录及当前资产条件，通过后生成反向单并生效。请输入撤销原因；未提交的原因仅在本页保留。`,
      placeholderText: '如：补录数量填错、重复补录', confirmText: '确认撤销', confirmColor: '#BD3328',
      success: r => {
        if (this._reversePrompt !== prompt) return
        this._reversePrompt = null
        if (this._hidden || this._unloaded || !currentSession(session) || !this.data.detail || this.data.detail.id !== detail.id || this.data.detail.canReverse !== true || this.data.loading || this.data.loadError || this.data.reversing) return
        if (typeof r.content === 'string') { this._reverseDraft = r.content; this.updateReverseWarning() }
        if (!r.confirm) return
        const reason = String(r.content || '').trim()
        if (!reason) { wx.showToast({ title: '撤销原因不能为空', icon: 'none' }); return }
        this.doReverse(reason)
      },
      fail: () => { if (this._reversePrompt === prompt) this._reversePrompt = null }
    })
  },

  async doReverse(reason) {
    const detail = this.data.detail
    if (!detail || detail.canReverse !== true || this.data.loading || this.data.loadError || this.data.reversing || this._hidden || this._unloaded || (this._session && !currentSession(this._session))) return
    const session = captureSession()
    this.setData({ reversing: true })
    wx.showLoading({ title: '撤销中...' })
    try {
      const res = await reverseAdjustment(detail.id, reason, this.data.reverseClientToken)
      if (this._hidden || this._unloaded || !currentSession(session)) return
      if (!res || !res.data || !res.data.id) throw Error('撤销结果尚未确认，请重新读取单据')
      this._reverseDraft = ''; this.updateReverseWarning()
      this.setData({ reverseError: '' })
      const no = res && res.data && res.data.adjustNo ? res.data.adjustNo : ''
      wx.showToast({ title: no ? '已撤销，反向单 ' + no : '已撤销', icon: 'success' })
      this.loadData()
    } catch (err) {
      if (this._hidden || this._unloaded || !currentSession(session)) return
      const message = err.message || '撤销结果尚未确认，请重新读取原单及反向单后核实'
      this.setData({ reverseError: message })
      wx.showToast({ title: message, icon: 'none', duration: 3000 })
      // 失败常见原因是原单状态已被并发改变 → 重新拉一次让页面自愈
      this.loadData()
    } finally {
      wx.hideLoading()
      if (!this._unloaded && currentSession(session)) this.setData({ reversing: false })
    }
  }
})
