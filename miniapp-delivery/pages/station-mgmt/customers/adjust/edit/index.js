const { showBusinessModal } = require('../../../../../utils/business-dialog')
const imageDisplay = require('../../../../../behaviors/imageDisplay')
const { wrapUploadRecovery } = require('../../../../../utils/upload-recovery-page')
// 新建站长资产调整单（人工补录 / 代客订正）
const { getCatalog, previewAdjustment, createAdjustment } = require('../../../../../api/station-mgmt')
const adjustmentCustomer = require('../../../../../utils/adjustment-customer')
const { upload, chooseImages, uploadDraft, isUploadSessionCurrent } = require('../../../../../utils/upload')
const { API } = require('../../../../../config/api')

/**
 * 新建表单的 7 个调整类型选项。
 *
 * label 与后端 constant/AdjustType.textOf 保持一致：**已存在的单据一律直接渲染后端下发的
 * adjustTypeText**，绝不做二次映射；这份目录只用于「新建」表单的选项与字段可见性开关。
 *
 * 语义要点：qty / amount 一律传正数，方向由 adjustType 决定；
 * 唯一例外 OVER_ADJUST 的 qty 是带符号增量（正=补记欠桶，负=核销欠桶），
 * 因此页面上必须让站长在「补记 / 核销」之间明确二选一。
 */
const ADJUST_OPTIONS = [
  { value: 'BARREL_GRANT', label: '补录桶数', needProduct: true, needQty: true, needAmount: false, allowUnitPrice: true, isOverAdjust: false },
  { value: 'BARREL_REVOKE', label: '扣减桶数', needProduct: true, needQty: true, needAmount: false, allowUnitPrice: false, isOverAdjust: false },
  { value: 'OVER_ADJUST', label: '订正欠桶', needProduct: true, needQty: true, needAmount: false, allowUnitPrice: false, isOverAdjust: true },
  { value: 'DEPOSIT_GRANT', label: '补录押金', needProduct: false, needQty: false, needAmount: true, allowUnitPrice: false, isOverAdjust: false },
  { value: 'DEPOSIT_DEDUCT', label: '扣减押金', needProduct: false, needQty: false, needAmount: true, allowUnitPrice: false, isOverAdjust: false },
  { value: 'TICKET_GRANT', label: '补录水票', needProduct: true, needQty: true, needAmount: false, allowUnitPrice: false, isOverAdjust: false },
  { value: 'TICKET_DEDUCT', label: '扣减水票', needProduct: true, needQty: true, needAmount: false, allowUnitPrice: false, isOverAdjust: false }
]

// 证据图上限：后端 evidence 字段 500 字符，超了直接拒绝而不是悄悄截断（截断会存下坏 URL）
const MAX_EVIDENCE = 3
const EVIDENCE_MAX_LEN = 500
// 售价仅作商品辨识，不代表历史押金或调整金额；未确认时不推断为零。
function selectorPriceText(product) {
  const value = product.effectivePrice
  const hasSource = [product.salePrice, product.price].some(v => v !== null && v !== undefined && String(v).trim() !== '')
  if (Number(product.pricingConfirmed) !== 1 || !hasSource || value === null || value === undefined || String(value).trim() === '') return ''
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? '本站售价 ¥' + number.toFixed(2) : ''
}
const ADJUSTMENT_INTENT_PREFIX = 'aq_delivery_adjustmentCreate_v1:'
const adjustmentFlights = new WeakMap()
function adjustmentSession() {
  const app = getApp(), g = app.globalData || {}, u = g.userInfo || {}
  return { app, generation: app._loginGeneration || 0, stationId: Number(u.stationId),
    identity: JSON.stringify([!!g.isLogin, u.staffId, u.stationId, u.role]), actor: JSON.stringify([u.staffId, u.stationId]) }
}
function adjustmentFlightMap(app = getApp()) {
  if (!adjustmentFlights.has(app)) adjustmentFlights.set(app, new Map())
  return adjustmentFlights.get(app)
}
function adjustmentStorageKey(customerId, session = adjustmentSession()) { return ADJUSTMENT_INTENT_PREFIX + session.actor + ':' + customerId }
function readAdjustmentIntent(customerId) {
  const key = adjustmentStorageKey(customerId), local = adjustmentFlightMap().get(key)
  if (local) return { record: local.record, pending: local.pending }
  const value = wx.getStorageSync(key)
  if (!value) return null
  if (value.version !== 1 || value.actor !== adjustmentSession().actor || Number(value.customerId) !== Number(customerId)
    || !value.body || Number(value.body.customerId) !== Number(customerId) || typeof value.body.clientToken !== 'string' || !value.body.clientToken) throw Error('原调整记录无法识别，请保留记录并返回列表核对')
  return { record: value, pending: false }
}
function adjustmentUnknown(error) {
  return !!(error && (error.requestMayHaveOccurred || error.resultUnknown || error.malformedResponse || error.businessRejected === false
    || Number(error.statusCode) >= 500 || Number(error.backendCode) >= 500 || error.sessionChanged))
}

const appearance = require('../../../../../utils/spring-appearance')

Page({
  ...wrapUploadRecovery({
  behaviors: [imageDisplay],
  onDisplayImageError(e) { return imageDisplay.methods.onDisplayImageError.call(this, e) },
  ...adjustmentCustomer.methods,
  data: {
    ...adjustmentCustomer.data,
    customerId: null,
    missingCustomer: false,
    denied: false,

    typeOptions: ADJUST_OPTIONS,
    typeLabels: ADJUST_OPTIONS.map(o => o.label),
    typeIndex: -1,
    option: null,

    productList: [],
    productLabels: [],
    productIndex: -1, productSelectorExpanded: false,
    manualProduct: false,
    productIdInput: '',
    productHint: '', productLoading: false, productError: '',

    form: { qty: '', amount: '', unitPrice: '', reason: '' },
    overSign: 1,

    evidenceList: [],
    uploading: false,

    preview: null,
    previewRows: [],
    previewExtra: null,
    previewing: false,

    submitting: false,
    adjustmentSubmitUnknown: false, adjustmentRecoveryError: '',
    clientToken: ''
  },

  onLoad(options) {
    this._adjustmentUnloaded = false
    this._productSession = adjustmentSession()
    const app = getApp()
    if (!app.canAccessStationBusiness()) {
      this.setData({ denied: true })
      app.routeByRole(true)
      return
    }
    // 站长专属（后端 @RequireRole("STATION_MANAGER")），非站长不放行也不发请求
    if (!app.isStationManager()) {
      this.setData({ denied: true })
      return
    }

    const customerId = options && options.customerId ? Number(options.customerId) : null
    this.setData({
      customerId: customerId,
      missingCustomer: !customerId,
      // 幂等键：相同提交内容重试复用 token，已提交的内容被编辑后换键，
      // 生成规则与本端既有写法一致（客户端时间戳 + 随机数）。
      clientToken: 'ADJ-' + Date.now() + '-' + Math.floor(Math.random() * 1000)
    })
    this.loadProducts()
    if (customerId) this.loadSelectedCustomer(customerId)
    this.syncAdjustmentRecovery()
  },

  onShow() {
    appearance.show(this)
    const now = adjustmentSession(), old = this._productSession
    if (old && (old.app !== now.app || old.generation !== now.generation || old.identity !== now.identity)) {
      this._productRead = (this._productRead || 0) + 1; this._productSession = now
      this._customerSeq = (this._customerSeq || 0) + 1; this._customerSearchSeq = (this._customerSearchSeq || 0) + 1
      this._adjustmentOriginal = null; this._createdAdjustment = false; this._uploadDraftId = null
      this.setData({ productList: [], productLabels: [], productIndex: -1, productSelectorExpanded: false, productIdInput: '', manualProduct: false, productLoading: false, productError: '', productHint: '',
        customerId: null, missingCustomer: true, customerKeyword: '', customerResults: [], customerSearchLoading: false, customerSearchDone: false, customerSearchError: '', customerAssets: null, customerAssetsLoading: false, customerAssetsError: '', customerName: '', customerPhone: '',
        typeIndex: -1, option: null, form: { qty: '', amount: '', unitPrice: '', reason: '' }, evidenceList: [], uploading: false, preview: null, previewRows: [], previewExtra: null, previewing: false, submitting: false, adjustmentSubmitUnknown: false, adjustmentRecoveryError: '', clientToken: '' })
      if (typeof wx.disableAlertBeforeUnload === 'function') wx.disableAlertBeforeUnload()
      if (getApp().isStationManager()) this.loadProducts()
    }
    this.syncAdjustmentRecovery()
  },

  syncAdjustmentRecovery() {
    if (!this.data.customerId || this._adjustmentUnloaded) return
    try {
      const value = readAdjustmentIntent(this.data.customerId)
      this._adjustmentOriginal = value
      this.setData({ adjustmentSubmitUnknown: !!value && !value.pending, adjustmentRecoveryError: '',
        submitting: !!value && value.pending,
        ...(value ? { clientToken: value.record.body.clientToken } : {}) })
    } catch (_) {
      this._adjustmentOriginal = null
      this.setData({ adjustmentRecoveryError: '原调整记录暂时无法读取，请返回列表核对，勿重复创建' })
    }
  },

  /** 本站已上架商品（后端按登录站长判定水站，前端不传 stationId） */
  async loadProducts() {
    if (this.data.productLoading) return
    const session = adjustmentSession(), serial = this._productRead = (this._productRead || 0) + 1
    const current = () => { const now = adjustmentSession(); return !this._adjustmentUnloaded && serial === this._productRead && session.app === now.app && session.generation === now.generation && session.identity === now.identity }
    this.setData({ productLoading: true, productError: '' })
    try {
      // 2026-09-16 商品与库存重构：旧 /api/manager/products 已删除，
      // 选品目录接口返回的是"通用库 + 本站自定义"，这里只要**本站已上架**的。
      const res = await getCatalog()
      if (!res || !Array.isArray(res.data)) throw Error('商品列表未完整读取')
      if (!current()) return
      const selected = this.data.productList[this.data.productIndex]
      const list = res.data
        .filter(p => p.selected && p.enabled === 1)
        .map(p => ({
          id: p.id, name: p.name || '', spec: p.spec || '',
          image: typeof p.imageUrl === 'string' ? p.imageUrl : '',
          priceText: selectorPriceText(p), deposit: p.deposit
        }))
      this.setData({
        productList: list,
        productLabels: list.map(p => [p.name, p.spec].filter(Boolean).join(' ')),
        productIndex: selected ? list.findIndex(p => p.id === selected.id) : -1,
        productHint: list.length === 0
          ? '本站没有在售商品；如需手填，请先核对本站商品编号'
          : ''
      })
    } catch (err) {
      if (current()) this.setData({ productError: '商品列表暂时无法读取，请重试。', productHint: '' })
    } finally { if (current()) this.setData({ productLoading: false }) }
  },
  onRetryProducts() { return this.loadProducts() },

  // ===== 表单输入：任何改动都作废上一次试算结果，避免提交与试算不一致 =====
  samePageSession() { const old = this._productSession, now = adjustmentSession(); return !old || (old.app === now.app && old.generation === now.generation && old.identity === now.identity) },
  formLocked() { if (!this.samePageSession()) return true; this.syncAdjustmentRecovery(); return this.data.submitting || this._createdAdjustment || !!this._adjustmentOriginal || !!this.data.adjustmentRecoveryError },

  previewDraftKey() {
    return JSON.stringify([this.data.customerId, this.data.option && this.data.option.value,
      this.data.manualProduct, this.data.productIndex, this.data.productList[this.data.productIndex]?.id,
      this.data.productIdInput, this.data.form, this.data.overSign, this.data.evidenceList])
  },

  previewContext(payload) {
    const globalData = getApp().globalData || {}, owner = globalData.userInfo, user = owner || {}
    return Object.freeze({ owner, identity: JSON.stringify([globalData.isLogin, user.staffId, user.role, user.stationId]),
      version: this._previewVersion || 0, customerSeq: this._customerSeq,
      draft: this.previewDraftKey(), clientToken: this.data.clientToken,
      payload: Object.freeze({ ...payload }), evidence: this.data.evidenceList.join(',') })
  },

  previewMatches(context) {
    if (!context) return false
    const current = this.previewContext()
    return context.owner === current.owner && context.identity === current.identity
      && context.version === current.version && context.customerSeq === current.customerSeq
      && context.draft === current.draft && context.clientToken === current.clientToken
  },

  resetPreview() {
    this._previewVersion = (this._previewVersion || 0) + 1
    this._previewBinding = null
    this._confirmingPreview = null
    if (this._previewLoading) { wx.hideLoading(); this._previewLoading = null }
    const patch = { preview: null, previewRows: [], previewExtra: null, previewing: false }
    // 原内容重试复用原键；已发送的内容被编辑后，不能拿旧键创建另一种调整。
    if (!this.formLocked() && this._submittedIntent && this._submittedIntent.draft !== this.previewDraftKey()) {
      patch.clientToken = 'ADJ-' + Date.now() + '-' + Math.random().toString(36).slice(2)
      this._submittedIntent = null
    }
    this.setData(patch)
    if (!this._adjustmentUnloaded && !this._createdAdjustment) {
      const f = this.data.form || {}, dirty = this.data.option || f.qty || f.amount || f.unitPrice || f.reason || this.data.productIdInput || (this.data.evidenceList || []).length
      if (dirty && typeof wx.enableAlertBeforeUnload === 'function') wx.enableAlertBeforeUnload({ message: '调整单尚未创建，确定离开吗？' })
      else if (!dirty && typeof wx.disableAlertBeforeUnload === 'function') wx.disableAlertBeforeUnload()
    }
  },

  loadSelectedCustomer(id, customer) {
    if (this.formLocked()) return
    this.resetPreview()
    return adjustmentCustomer.methods.loadSelectedCustomer.call(this, id, customer)
  },

  onUnload() {
    appearance.hide(this)
    this._adjustmentUnloaded = true
    if (typeof wx.disableAlertBeforeUnload === 'function') wx.disableAlertBeforeUnload()
    adjustmentCustomer.methods.onUnload.call(this)
    this.resetPreview()
    if (this._submitLoading) { wx.hideLoading(); this._submitLoading = null }
    clearTimeout(this._returnTimer)
  },

  onHide() { appearance.hide(this); this._confirmingOriginal = null; this._confirmingPreview = null },

  onTypeChange(e) {
    if (this.formLocked()) return
    const idx = Number(e.detail.value)
    const option = this.data.typeOptions[idx] || null
    // 换类型后数量/金额/单价含义全变，一律清空（原因保留，站长已经写好的话不必重打）
    this.setData({
      typeIndex: idx,
      option: option,
      overSign: 1,
      form: { qty: '', amount: '', unitPrice: '', reason: this.data.form.reason }
    })
    this.resetPreview()
  },

  onToggleProductSelector() {
    if (this.formLocked() || this.data.productLoading || this.data.productError || this.data.manualProduct) return
    this.setData({ productSelectorExpanded: !this.data.productSelectorExpanded })
  },

  onProductSelect(e) {
    if (this.formLocked() || this.data.productLoading || this.data.productError || this.data.manualProduct) return
    const id = e && e.detail && e.detail.id
    const index = this.data.productList.findIndex(product => String(product.id) === String(id))
    if (id == null || index < 0) return
    if (index === this.data.productIndex) { this.setData({ productSelectorExpanded: false }); return }
    this.setData({ productIndex: index, productSelectorExpanded: false })
    this.resetPreview()
  },

  onProductChange(e) {
    if (this.formLocked()) return
    this.setData({ productIndex: Number(e.detail.value) })
    this.resetPreview()
  },

  onToggleManualProduct() {
    if (this.formLocked()) return
    const manualProduct = !this.data.manualProduct
    this.setData({ manualProduct: manualProduct, productIndex: -1, productIdInput: '', productSelectorExpanded: false })
    this.resetPreview()
  },

  onManualProductInput(e) {
    if (this.formLocked()) return
    this.setData({ productIdInput: e.detail.value })
    this.resetPreview()
  },

  onQtyInput(e) {
    if (this.formLocked()) return
    this.setData({ 'form.qty': e.detail.value })
    this.resetPreview()
  },

  onAmountInput(e) {
    if (this.formLocked()) return
    this.setData({ 'form.amount': e.detail.value })
    this.resetPreview()
  },

  onUnitPriceInput(e) {
    if (this.formLocked()) return
    this.setData({ 'form.unitPrice': e.detail.value })
    this.resetPreview()
  },

  onOverSign(e) {
    if (this.formLocked()) return
    const sign = Number(e.currentTarget.dataset.sign)
    this.setData({ overSign: sign === -1 ? -1 : 1 })
    this.resetPreview()
  },

  onReasonInput(e) {
    if (this.formLocked()) return
    this.setData({ 'form.reason': e.detail.value })
    this.resetPreview()
  },

  // ===== 证据图：复用 utils/upload.js（wx.uploadFile）+ /api/common/upload =====
  onChooseEvidence() {
    if (this.formLocked() || this.data.uploading) return
    const rest = MAX_EVIDENCE - this.data.evidenceList.length
    if (rest <= 0) {
      wx.showToast({ title: '最多上传 ' + MAX_EVIDENCE + ' 张证据图', icon: 'none' })
      return
    }
    const customerSeq = this._customerSeq
    const imageCustomerId = Number(this.data.customerId)
    let uploadDraftId
    try { uploadDraftId = uploadDraft({ kind: 'customer-adjustment-evidence', id: imageCustomerId }) }
    catch (error) { this.refreshUploadRecovery(); wx.showToast({ title: error.message || '图片草稿无法保存', icon: 'none' }); return }
    this._uploadDraftId = uploadDraftId
    chooseImages({
      count: rest,
      sizeType: ['compressed'],
      success: async (res) => {
        if (customerSeq !== this._customerSeq || Number(this.data.customerId) !== imageCustomerId || this._uploadDraftId !== uploadDraftId) return
        this.resetPreview()
        this.setData({ uploading: true })
        try {
          const urls = await Promise.all(res.tempFilePaths.map(p => upload({
            filePath: p, session: res.uploadSession,
            url: API.GENERAL_UPLOAD,
            intent: { kind: 'customer-adjustment-evidence', id: imageCustomerId, draftId: uploadDraftId },
            name: 'file'
          }).then(r => r.data)))
          if (!isUploadSessionCurrent(res.uploadSession) || customerSeq !== this._customerSeq || Number(this.data.customerId) !== imageCustomerId || this._uploadDraftId !== uploadDraftId) return
          if (customerSeq !== this._customerSeq) return
          this.setData({ evidenceList: Array.from(new Set(this.data.evidenceList.concat(urls.filter(Boolean)))) })
          this.resetPreview()
        } catch (err) {
          this.refreshUploadRecovery()
          if (!isUploadSessionCurrent(res.uploadSession) || customerSeq !== this._customerSeq || Number(this.data.customerId) !== imageCustomerId || this._uploadDraftId !== uploadDraftId) return
          wx.showToast({ title: err.message || '上传失败', icon: 'none' })
        } finally {
          if (isUploadSessionCurrent(res.uploadSession) && customerSeq === this._customerSeq && Number(this.data.customerId) === imageCustomerId && this._uploadDraftId === uploadDraftId) this.setData({ uploading: false })
        }
      }
    })
  },

  onPreviewEvidence(e) {
    const index = Number(e.currentTarget.dataset.index)
    wx.previewImage({ current: this.data.evidenceList[index], urls: this.data.evidenceList })
  },

  onRemoveEvidence(e) {
    if (this.formLocked()) return
    const index = Number(e.currentTarget.dataset.index)
    this.setData({ evidenceList: this.data.evidenceList.filter((_, i) => i !== index) })
    this.resetPreview()
  },

  // ===== 入参组装 + 本地校验（服务端仍会再校验一遍）=====
  buildPayload() {
    if (!this.data.customerId) return { error: '缺少客户，无法创建调整单' }
    if (this.data.customerAssetsLoading || !this.data.customerAssets || this.data.customerAssets.adjustmentEligible !== true) {
      return { error: this.data.customerAssetsError || '请先核对本站客户与资产' }
    }
    const option = this.data.option
    if (!option) return { error: '请选择调整类型' }
    const payload = { customerId: this.data.customerId, adjustType: option.value }

    if (option.needProduct) {
      if (this.data.manualProduct) {
        const raw = String(this.data.productIdInput || '').trim()
        const n = Number(raw)
        if (!raw || !Number.isInteger(n) || n <= 0) {
          return { error: '商品编号 必须是正整数，请核对本站商品编号' }
        }
        payload.productId = n
      } else {
        const p = this.data.productList[this.data.productIndex]
        if (!p) return { error: '请选择商品' }
        payload.productId = p.id
      }
    }

    if (option.needQty) {
      const q = Number(String(this.data.form.qty || '').trim())
      if (!Number.isInteger(q) || q <= 0) return { error: '数量必须是大于 0 的整数' }
      // OVER_ADJUST 的符号由「补记 / 核销」决定；其余类型恒为正数，方向由类型决定
      payload.qty = option.isOverAdjust ? this.data.overSign * q : q
    }

    if (option.needAmount) {
      const a = Number(String(this.data.form.amount || '').trim())
      if (!(a > 0)) return { error: '金额必须大于 0' }
      payload.amount = a
    }

    if (option.allowUnitPrice) {
      const raw = String(this.data.form.unitPrice || '').trim()
      if (raw) {
        const u = Number(raw)
        if (!(u > 0)) return { error: '补录单价必须大于 0（留空则按商品当前押金推断）' }
        payload.unitPrice = u
      }
    }

    const reason = String(this.data.form.reason || '').trim()
    if (!reason) return { error: '调整原因必填' }
    payload.reason = reason

    return { payload: payload }
  },

  /**
   * 试算：金额与前后快照**只认服务端返回**（前端不做单价换算、更不自建文案映射）。
   * 未选商品时后端不算商品维度（权益/欠桶/占用/水票），这些行标「未涉及」，
   * 不能拿 0 冒充真实值——那会让站长误以为客户真的没有桶。
   */
  buildPreviewRows(data, payload) {
    const before = data.before || {}
    const after = data.after || {}
    const hasProduct = payload.productId !== null && payload.productId !== undefined
    const int = (v) => (v === null || v === undefined ? '0' : String(v))
    const money = (v) => (v === null || v === undefined ? '0.00' : Number(v).toFixed(2))
    const row = (label, key) => ({
      label: label,
      before: hasProduct ? int(before[key]) : '未涉及',
      after: hasProduct ? int(after[key]) : '未涉及'
    })
    return [
      row('拥有桶数(个)', 'right'),
      row('欠桶(个)', 'over'),
      row('占用(个)', 'occupied'),
      { label: '押金(元)', before: money(before.deposit), after: money(after.deposit) },
      row('水票(张)', 'ticket')
    ]
  },

  async onPreview() {
    if (this.data.previewing || this.data.uploading || this.formLocked()) return
    const built = this.buildPayload()
    if (built.error) {
      wx.showToast({ title: built.error, icon: 'none', duration: 3000 })
      return
    }
    this.resetPreview()
    const context = this.previewContext(built.payload)
    this._previewLoading = context
    this.setData({ previewing: true })
    wx.showLoading({ title: '试算中...' })
    try {
      const res = await previewAdjustment(context.payload)
      if (!this.previewMatches(context)) return
      const data = res && res.data
      if (!data || !data.before || !data.after) throw new Error('试算结果尚未核对，请重试')
      this._previewBinding = context
      this.setData({
        preview: data,
        previewRows: this.buildPreviewRows(data, context.payload),
        previewExtra: {
          estimatedRefund: (data.estimatedRefund === null || data.estimatedRefund === undefined)
            ? '' : Number(data.estimatedRefund).toFixed(2),
          hasMigratedPrice: !!data.hasMigratedPrice,
          estimatedRightAmount: (data.estimatedRightAmount === null || data.estimatedRightAmount === undefined)
            ? '' : Number(data.estimatedRightAmount).toFixed(2)
        }
      })
    } catch (err) {
      if (this.previewMatches(context)) wx.showToast({ title: err.message || '试算失败', icon: 'none', duration: 3000 })
    } finally {
      if (this._previewLoading === context) {
        wx.hideLoading(); this._previewLoading = null
        this.setData({ previewing: false })
      }
    }
  },

  /**
   * 提交：先试算再提交（未试算或试算后改过表单 → 拒绝），
   * 二次确认用**回调式** wx.showModal，确认文案里带上类型与数量/金额。
   */
  onSubmit() {
    if (!this.samePageSession()) return
    this.syncAdjustmentRecovery()
    if (this.data.adjustmentRecoveryError) {
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  title: '原调整结果待核对', content: this.data.adjustmentRecoveryError, confirmText: '返回列表', showCancel: false,
        success: () => wx.navigateBack() }); return
    }
    if (this._adjustmentOriginal && !this._adjustmentOriginal.pending && !this.data.submitting) return this.retryOriginalAdjustment()
    if (this.formLocked() || this.data.uploading || this._confirmingPreview) return
    const built = this.buildPayload()
    if (built.error) {
      wx.showToast({ title: built.error, icon: 'none', duration: 3000 })
      return
    }
    const context = this._previewBinding
    if (!this.data.preview || !this.previewMatches(context)) {
      wx.showToast({ title: '请先点「试算」并确认试算结果', icon: 'none', duration: 3000 })
      return
    }
    const payload = context.payload
    this._confirmingPreview = context
    const what = (payload.qty !== undefined)
      ? '数量 ' + (payload.qty > 0 ? '+' + payload.qty : payload.qty)
      : '金额 ¥' + Number(payload.amount).toFixed(2)
    let content = '类型：' + this.data.option.label + '；' + what + '。\n原因：' + payload.reason + '\n'
    if (this.data.previewExtra && this.data.previewExtra.hasMigratedPrice) {
      content += '注意：含历史推断单价批次，退款金额以执行结果为准。\n'
    }
    content += '创建后为「待执行」，需再点「执行」才会改写客户资产。'

    showBusinessModal({ cancelColor: '#637083',
      title: '确认创建调整单',
      content: content,
      confirmText: '创建',
      confirmColor: '#1264D6',
      success: (res) => {
        // 回调式确认：只有确认为真才发请求，且复用同一个 clientToken（防重复提交）
        if (this._confirmingPreview !== context) return
        this._confirmingPreview = null
        if (res.confirm && this.previewMatches(context)) this.doSubmit(payload, context)
      },
      complete: () => { if (this._confirmingPreview === context) this._confirmingPreview = null }
    })
  },

  async doSubmit(payload, context) {
    if (this.formLocked() || context !== this._previewBinding || !this.previewMatches(context)) return
    const evidence = context.evidence
    if (evidence.length > EVIDENCE_MAX_LEN) {
      wx.showToast({ title: '证据图链接合计超过 ' + EVIDENCE_MAX_LEN + ' 字符，请减少图片', icon: 'none', duration: 3000 })
      return
    }
    const body = Object.assign({}, payload, { clientToken: context.clientToken })
    if (evidence) body.evidence = evidence

    return this.sendOriginalAdjustment(body, context, false)
  },

  retryOriginalAdjustment() {
    const original = this._adjustmentOriginal
    if (!original || original.pending || this.data.submitting || this._confirmingOriginal) return
    const session = adjustmentSession(), customerId = this.data.customerId, body = original.record.body
    const current = () => this.adjustmentWriteCurrent(session, customerId)
    this._confirmingOriginal = original
    const option = ADJUST_OPTIONS.find(value => value.value === body.adjustType)
    const amount = body.amount == null ? '数量 ' + body.qty : '金额 ¥' + body.amount
    showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  title: '继续原调整单', confirmText: '重试原单', cancelText: '查看列表',
      content: '客户 #' + customerId + '，' + (option ? option.label : body.adjustType) + '，' + amount + '。\n原因：' + body.reason + '\n已存在则返回原单；尚未创建则按原编号和原内容创建一次待执行单，不直接改写资产。',
      success: result => {
        if (this._confirmingOriginal !== original) return
        this._confirmingOriginal = null
        if (result.confirm && current()) return this.sendOriginalAdjustment(body, null, true)
        if (!result.confirm && current()) wx.navigateBack()
      }, complete: () => { if (this._confirmingOriginal === original) this._confirmingOriginal = null } })
  },

  adjustmentWriteCurrent(session, customerId) {
    const now = adjustmentSession()
    return !this._adjustmentUnloaded && this._uploadRecoveryActive !== false && Number(customerId) === Number(this.data.customerId)
      && session.app === now.app && session.generation === now.generation && session.identity === now.identity && now.app.canAccessStationBusiness()
  },

  async sendOriginalAdjustment(body, context, retrying) {
    if (this.data.submitting || this._adjustmentUnloaded) return
    const session = adjustmentSession(), customerId = Number(body.customerId), key = adjustmentStorageKey(customerId, session)
    if (!this.adjustmentWriteCurrent(session, customerId)) return
    let existing
    try { existing = readAdjustmentIntent(customerId) }
    catch (_) {
      this.setData({ adjustmentRecoveryError: '原调整记录暂时无法读取，请返回列表核对，勿重复创建' })
      wx.showToast({ title: '原调整记录暂时无法读取，尚未提交', icon: 'none' }); return
    }
    if (existing && (existing.pending || (!retrying && existing.record.body.clientToken !== body.clientToken))) return
    const record = existing ? existing.record : { version: 1, actor: session.actor, customerId, body: JSON.parse(JSON.stringify(body)) }
    if (JSON.stringify(record.body) !== JSON.stringify(body)) return
    try {
      wx.setStorageSync(key, record)
      if (JSON.stringify(wx.getStorageSync(key)) !== JSON.stringify(record)) throw Error('not saved')
    } catch (_) { wx.showToast({ title: '原调整记录未能保存，尚未提交', icon: 'none' }); return }
    const flight = { record, pending: true }
    adjustmentFlightMap(session.app).set(key, flight)
    const current = () => this.adjustmentWriteCurrent(session, customerId)
    this.setData({ submitting: true })
    this._submittedIntent = context
    this._submitLoading = flight
    wx.showLoading({ title: retrying ? '继续原单中…' : '提交中...', mask: true })
    let failure
    try {
      const response = await createAdjustment(record.body), detail = response && response.data
      if (!detail || !['number','string'].includes(typeof detail.id) || !Number.isSafeInteger(Number(detail.id)) || Number(detail.id) <= 0
        || (detail.customerId != null && Number(detail.customerId) !== customerId)
        || (detail.stationId != null && Number(detail.stationId) !== session.stationId)
        || (detail.adjustType != null && detail.adjustType !== record.body.adjustType)
        || (response.code != null && response.code !== 0 && response.code !== 200)) throw Object.assign(Error('原调整结果尚未核实'), { resultUnknown: true })
      wx.removeStorageSync(key)
      if (wx.getStorageSync(key)) throw Object.assign(Error('原记录尚未清理，请继续核对原单'), { resultUnknown: true })
      adjustmentFlightMap(session.app).delete(key)
      if (!current()) return
      this._createdAdjustment = true
      if (typeof wx.disableAlertBeforeUnload === 'function') wx.disableAlertBeforeUnload()
      wx.showToast({ title: retrying ? '已核实原调整单' : '已创建，待执行', icon: 'success' })
      if (retrying) wx.redirectTo({ url: '/pages/station-mgmt/customers/adjust/detail/index?id=' + detail.id })
      else this._returnTimer = setTimeout(() => { if (current()) wx.navigateBack() }, 1500)
    } catch (err) {
      failure = retrying ? Object.assign(Error('原调整仍待核实'), { resultUnknown: true }) : err
      if (adjustmentUnknown(failure)) {
        flight.pending = false
        try { wx.setStorageSync(key, record) } catch (_) { /* 内存继续锁住原意图，不换键。 */ }
      } else {
        try { wx.removeStorageSync(key); if (wx.getStorageSync(key)) throw Error('not cleared'); adjustmentFlightMap(session.app).delete(key) }
        catch (_) { flight.pending = false }
      }
      if (current()) wx.showToast({ title: adjustmentUnknown(failure) ? '原调整结果待核实，请点保存核实原单' : err.message || '创建失败', icon: 'none', duration: 3000 })
    } finally {
      if (this._submitLoading === flight) { wx.hideLoading(); this._submitLoading = null }
      if (current()) { this.setData({ submitting: false }); this.syncAdjustmentRecovery() }
    }
  }
}, 'adjustment')
})
