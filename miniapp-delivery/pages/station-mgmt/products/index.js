const { showBusinessModal } = require('../../../utils/business-dialog')
const { initialModuleData, refreshModuleTasks } = require('../../../utils/setup-progress')
const { WATER_PRODUCT_TEMPLATES, TEMPLATE_IMAGE, IMAGE_NOTICE, templatesWithImages, matchingCatalogProducts, templateBusinessError } = require('../../../utils/water-product-templates')
const { publishedTemplates, catalogChoices, choiceState, publicTemplateMatches, directoryState, directoryChoices } = require('../../../utils/product-choices')
const { GROUPS, photoGallery, isProductPhoto } = require('../../../utils/product-photo-presets')
const { isBundledCatalogPhoto, materializeCatalogPhoto } = require('./catalog-photo-fallback')
const { itemUnit } = require('../../../utils/order-item-view')
const { promotionGroupCounts } = require('../../../utils/quantity-promotion')
const groupEntry = require('../promotion-groups/entry-proof')
const {
  getCatalog,
  getMyStation,
  getPresetImages,
  selectCatalogProduct,
  updateCatalogSetting,
  removeCatalogProduct,
  setCatalogStock,
  getMyProducts,
  createMyProduct,
  updateMyProduct,
  deleteMyProduct,
  submitMyProduct,
  getMySubmissions,
  inboundProducts,
  getInventoryRecords
} = require('../../../api/station-mgmt')
const { upload, chooseImages, uploadDraft, isUploadSessionCurrent } = require('../../../utils/upload')
const businessRules = require('../../../api/business-rules')
const { API, getTransportConfig } = require('../../../config/api')
const inboundIntent = require('../../../utils/inbound-intent')
const { inventoryTypeText } = require('../../../utils/display-message')
const { uploadDiagnostic, diagnosticText } = require('../../../utils/upload-diagnostic')
// ⚠️ 水票档位这两个路径直接写常量、不往 api/station-mgmt.js 里加：那个文件正被另一个
// 工作流（商品图片库）改动，加函数会让两边未提交的改动纠缠在一起。
const { get, post, del, captureSession } = require('../../../utils/request')
const PKG = '/api/ticket-packages'
const PKG_MANAGE = '/api/ticket-packages/manage'

// 表单里的分类下拉：只是"给站长选"的输入控件，**展示文案一律用后端下发的 categoryText**
// （本仓历史事故：前端自带 1/2/3 映射表导致下单必失败，所以映射表不再放前端）。
const CATEGORY_OPTIONS = [
  { value: 1, name: '桶装水' },
  { value: 2, name: '瓶装水' },
  { value: 3, name: '饮水器' }
]
const CATEGORY_NAMES = CATEGORY_OPTIONS.map(c => c.name)
const STOCK_ALERT_LEVEL = 20
const QUICK_FILTER_LABELS = { onShelf: '在售', outStock: '缺货', offShelf: '未上架', lowStock: '库存偏低', ticket: '已开水票', priceOverridden: '我改过价' }

const blankNumber = value => value == null || String(value).trim() === ''
/** 2026-10-21: parseFloat/parseInt accepted numeric prefixes and silently saved a different amount/stock. */
const exactNumber = value => {
  const text = String(value == null ? '' : value).trim()
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null
  const number = Number(text)
  return Number.isFinite(number) ? number : null
}
const stockQuantity = value => {
  const quantity = exactNumber(value)
  return Number.isSafeInteger(quantity) && quantity >= 0 ? quantity : null
}
const listed = i => i.selected && i.status !== 0 && i.status !== 2
const band = i => {const n=stockQuantity(i.quantity);return n===null?'unknown':n===0?'outStock':n<STOCK_ALERT_LEVEL?'lowStock':'ok'}
function stockView(i) {
  const n=stockQuantity(i.quantity), free=stockQuantity(i.availableQty), reserved=n!==null&&free!==null&&free<=n?n-free:null;
  const scale=Math.max(STOCK_ALERT_LEVEL*1.6,n||0,1); return { band:band(i), free, reserved, alert:STOCK_ALERT_LEVEL, exact:reserved!==null&&free>0, fill:n===null?null:Math.round(n/scale*100), hold:reserved===null?null:Math.round(reserved/scale*100), marker:Math.round(STOCK_ALERT_LEVEL/scale*100) };
}
const regularPriceOf = row => row.regularPrice == null && !row.promotionActive ? row.effectivePrice : row.regularPrice
const validRetailAmount = value => /^\d{1,8}(?:\.\d{1,2})?$/.test(String(value).trim()) && Number(value) > 0
const firstListingOf = row => !!(row && row.selected === true && !row.ownerStationId
  && row.status === 1 && row.enabled === 0 && row.pricingConfirmed !== 1)
const firstListingRoute = () => {
  const config = getTransportConfig()
  return JSON.stringify(config.mode === 'cloudContainer' ? [config.mode, config.env, config.service] : [config.mode, config.baseUrl])
}
function quickPriceDraft(row, money) {
  const tiers = Array.isArray(row.promotionTiers) ? row.promotionTiers.map((t, key) => ({ key, minQty: String(t.minQty), unitPrice: String(t.unitPrice) })) : []
  const grouped = !!row.promotionGroupId
  const active = !grouped && tiers.length > 0
  return { id: row.id, name: row.name || row.displayName, spec: row.spec || '', current: money(row.effectivePrice),
    regular: regularPriceOf(row), category: row.category, unit: itemUnit(row), maxPerOrder: row.maxPerOrder,
    groupId: row.promotionGroupId || '', groupName: row.promotionGroupName || '',
    promoAvailable: !grouped && Number(row.category) === 2 && Array.isArray(row.promotionTiers), wasActive: active,
    promoActive: active, legacy: !grouped && !active && row.promotionActive === true, endLegacy: false,
    savedTiers: tiers, tiers: active ? tiers : [{ key: 0, minQty: '', unitPrice: '' }],
    canMakePoster: row.status === 1 && row.selected,
    value: '', dirty: false, error: '', checkValue: null }
}
const quickPriceEdited = draft => !!String(draft.value).trim() || draft.promoActive !== draft.wasActive ||
  draft.endLegacy || (draft.promoActive && JSON.stringify(draft.tiers) !== JSON.stringify(draft.savedTiers))
function quickPriceChange(draft) {
  const value = String(draft.value).trim(), change = {}
  if (value) {
    if (!validRetailAmount(value)) throw Error('日常价须大于 0，最多两位小数。')
    change.salePrice = Number(value)
  }
  if (draft.promoAvailable && draft.promoActive) {
    const regular = value ? Number(value) : exactNumber(draft.regular)
    let lastQty = 1, lastPrice = regular
    const tiers = draft.tiers.map((tier, index) => {
      const minQty = Number(tier.minQty), unitPrice = Number(tier.unitPrice)
      if (!/^\d+$/.test(String(tier.minQty)) || !Number.isSafeInteger(minQty) || minQty < 2) throw Error('购买数量至少填 2，请用整数。')
      if (minQty > 2147483647) throw Error('购买数量过大，请核对。')
      if (Number(draft.maxPerOrder) > 0 && minQty > Number(draft.maxPerOrder)) throw Error('购买数量超过本款单笔限购，请调低门槛。')
      if (minQty <= lastQty) throw Error('下一档的购买数量须比上一档多。')
      if (!validRetailAmount(tier.unitPrice) || unitPrice >= lastPrice) throw Error(index ? '下一档单价须低于上一档。' : '第一档单价须低于日常价。')
      lastQty = minQty; lastPrice = unitPrice
      return { minQty, unitPrice }
    })
    if (!draft.wasActive || JSON.stringify(draft.tiers) !== JSON.stringify(draft.savedTiers)) change.promotionTiers = tiers
  } else if (draft.wasActive) change.promotionTiers = []
  else if (draft.legacy && draft.endLegacy) change.promotionActive = false
  if (!Object.keys(change).length) throw Error(draft.promoAvailable ? '请先填写新售价或调整促销。' : '请先填写新售价。')
  return change
}
function savedPriceMatches(row, change) {
  if (change.salePrice != null && (exactNumber(row.salePrice) !== change.salePrice || exactNumber(regularPriceOf(row)) !== change.salePrice)) return false
  if (change.promotionActive != null && row.promotionActive !== change.promotionActive) return false
  if (change.promotionTiers) {
    if (!Array.isArray(row.promotionTiers) || row.promotionTiers.length !== change.promotionTiers.length) return false
    if (!change.promotionTiers.every((tier, i) => Number(row.promotionTiers[i].minQty) === tier.minQty && exactNumber(row.promotionTiers[i].unitPrice) === tier.unitPrice)) return false
  }
  const legacy = exactNumber(row.promotionPrice), regular = exactNumber(regularPriceOf(row))
  const expected = row.promotionActive === true && legacy > 0 && legacy < regular ? legacy : regular
  return exactNumber(expected) !== null && exactNumber(row.effectivePrice) === exactNumber(expected)
}
// Existing tier rows are durable records: only the explicit deleted flag may delete one.
const untouchedPackageDraft = row => row && row.defaultDraft && !row.touched && blankNumber(row.price)
const initialPackageDraft = () => ({ key: 'initial-package', id: null, qty: '10', price: '', defaultDraft: true, touched: false, deleted: false })
const packageFields = row => ({ qty: exactNumber(row.qty), price: exactNumber(row.price),
  title: row.title == null ? null : row.title, sort: row.sort == null ? 0 : row.sort,
  status: row.onShelf === false ? 0 : 1 })
const packageChanged = row => !untouchedPackageDraft(row) && (row.deleted || !row.original
  || JSON.stringify(packageFields(row)) !== JSON.stringify(row.original))
function packageRow(saved) {
  const row = { key: 'p' + saved.id, id: saved.id, qty: saved.qty,
    price: saved.price == null ? '' : String(saved.price), title: saved.title, sort: saved.sort,
    onShelf: saved.status === 1, deleted: false }
  row.original = packageFields(row)
  return row
}
const packageListKey = rows => JSON.stringify(rows.filter(row => row.id).map(row =>
  [String(row.id), row.original || packageFields(row)]).sort((a, b) => a[0].localeCompare(b[0])))
/** Rebase only explicitly edited fields; a child page's newer title/sort must survive a parent price edit. */
function rebasePackageDrafts(drafts, fresh) {
  const rows = fresh.map(row => ({ ...row }))
  for (const draft of drafts) {
    if (!packageChanged(draft)) continue
    const index = rows.findIndex(row => draft.id ? String(row.id) === String(draft.id) : Number(row.qty) === Number(draft.qty))
    if (draft.deleted && index < 0) continue
    const latest = rows[index]
    const next = latest ? { ...latest, deleted: !!draft.deleted } : { ...draft, id: null, key: 'draft-' + draft.key }
    if (!latest) delete next.original
    const fields = packageFields(draft)
    for (const field of ['qty', 'price', 'status', 'title', 'sort']) {
      const explicit = draft.original ? fields[field] !== draft.original[field]
        : field === 'qty' || field === 'price' || field === 'status' && typeof draft.onShelf === 'boolean'
          || (field === 'title' || field === 'sort') && Object.prototype.hasOwnProperty.call(draft, field)
      if (explicit) next[field === 'status' ? 'onShelf' : field] = field === 'status' ? fields[field] === 1 : draft[field]
    }
    if (index < 0) rows.push(next)
    else rows[index] = next
  }
  return rows.length ? rows : [initialPackageDraft()]
}
const retailCompatibilityPrice = (rows, previous) => {
  const one = rows.find(row => exactNumber(row.qty) === 1)
  return one ? (one.deleted || one.onShelf === false ? '0' : one.price) : previous
}
// An untouched new blank row is harmless; a partly filled or invalid row blocks the whole save.
function ticketPackageValidationError(rows, startIndex = 0) {
  for (let index = Math.max(0, startIndex); index < rows.length; index++) {
    const row = rows[index] || {}
    if (row.deleted || untouchedPackageDraft(row)) continue
    const qtyText = String(row.qty == null ? '' : row.qty).trim()
    const priceText = String(row.price == null ? '' : row.price).trim()
    if (!row.id && !qtyText && !priceText) continue
    const qty = exactNumber(qtyText), price = exactNumber(priceText)
    if (qty === null || !Number.isSafeInteger(qty) || qty <= 0) return `水票档位第 ${index + 1} 档张数无效，请填写正整数`
    if (price === null || price <= 0) return `水票档位第 ${index + 1} 档总价无效，请填写大于 0 的金额；如要移除，请点删除`
  }
  return ''
}
function productSession() {
  const app = getApp(), g = app.globalData || {}, u = g.userInfo || {}
  return { app, generation: app._loginGeneration || 0,
    key: JSON.stringify([!!g.isLogin, u.staffId, u.stationId, u.role, u.bindStatus]) }
}
function sameProductSession(proof) {
  const now = productSession()
  return proof && proof.app === now.app && proof.generation === now.generation && proof.key === now.key
}
const productCopy = value => JSON.parse(JSON.stringify(value))
const productIdOf = value => (typeof value === 'number' || typeof value === 'string')
  && /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value)) ? Number(value) : null
const createSaveMemory = new Map()
const creationKey = () => {
  const g = getApp().globalData || {}, u = g.userInfo || {}, c = getTransportConfig()
  if (!g.isLogin || !productIdOf(u.staffId) || !productIdOf(u.stationId)) throw Error('请重新登录后核对原商品建档')
  // 持久意图按环境及员工/水站隔离；权限字段变化不能令同一人的原建档记录消失。
  const route = c.mode === 'cloudContainer' ? [c.mode, c.env, c.service] : [c.mode, c.baseUrl]
  return 'aq_product_creation_v1:' + JSON.stringify([route, u.staffId + ':' + u.stationId])
}
const saveScopeError = () => Object.assign(Error('原商品保存范围已变化，后续操作已暂停'), { productSaveScopeChanged: true })
const saveOutcomeUnknown = error => !!(error && (error.requestMayHaveOccurred === true || error.resultUnknown
  || error.malformedResponse || Number(error.statusCode) >= 500 || Number(error.backendCode) >= 500
  || error.businessRejected !== true && error.requestMayHaveOccurred !== false))

/** 上报处理状态文案（后端 product_submission.status：0 待处理 / 1 已纳入 / 2 已驳回） */
const SUBMISSION_STATUS_TEXT = { 0: '待处理', 1: '已纳入通用库', 2: '已驳回' }

/**
 * 商品与库存（站长）。
 *
 * 产品口径见 docs/design/12-商品与库存重构.md：
 *   · 顶部是**选品目录**（通用库 + 本站自定义）——"选什么水"，点行进"本站设置"；
 *   · 站长能改的只有本站的：上架 / 库存 / 本站售价 / 本站押金 / 水票 / 优先展示；
 *   · 通用库商品的名称规格图片**锁死**（后端 DTO 里根本没有这些字段）；
 *   · 通用库没有的品，走**底部独立入口**「新建自定义商品」（仅本站可见，可上报供审核）。
 */
const appearance = require('../../../utils/spring-appearance')

Page({
  data: {
    ...initialModuleData(),
    loading: true,
    loadError: '',
    tab: 'selected',
    keyword: '',
    brandFilter: '', brands: ['全部品牌'], brandIndex: 0,
    showProductFilters: false, activeProductFilters: [],
    category: 0,         // 0=全部
    quick: '',           // ''=不限 | offShelf 未上架 | lowStock 低库存 | ticket 已开水票
    categoryNames: CATEGORY_NAMES,
    list: [],
    viewList: [], reportableProducts: [],
    directoryFilters: {}, directoryKeyword: '', directory: directoryState([], {}, ''), directoryFiltersOpen: false,
    stationId: null,

    // 本站设置弹窗
    productInactive: false,
    showSetting: false, showInventory: false, stationImageEditable: false, stationImageOverridden: false, platformImageObjectName: '', platformImageUrl: '', editOriginalImageObjectName: '', restorePlatformImage: false,
    quickPrice: null, quickPriceSaving: false, posterProduct: null, posterStationName: '', posterLoading: false,
    productEditorSection: 'details', productEditorScrollTop: 0,
    showAdvancedSales: false,
    firstListing: false,
    firstListingStockSaved: false,
    firstListingNotice: '',
    setting: {},
    pkgRows: [],         // 水票档位（快捷定义）：{id,qty,price,onShelf,deleted}
    pkgLoading: false, pkgError: '', pkgReady: false, pkgProductId: null, pkgValidationError: '',
    stockMode: 'in',     // in=入库(在现有基础上加) | check=盘点(把库存设成输入值)
    stockInput: '', stockCostInput: '',
    stockAfterText: '', stockOperationBusy: false, stockConfirmPending: false,
    inventoryDraftAvailable: false, inventoryDraftName: '',
    warningsInline: [],
    saving: false,
    productSaveError: '', productCreationRecovery: null, productCreationPending: false,
    inboundBusy: false, inboundRecovery: null, inboundError: '',

    // 自定义商品弹窗
    showEdit: false,
    isAdd: false,
    editId: null,
    editForm: {},
    editCategoryIndex: 0,
    uploading: false,
    productImageState: 'empty', productImageHint: '尚未设置商品图片', productImageBusy: false,
    productImagePreviewUrl: '', productEditSheetStyle: '', productEditorResume: false,
    editHelpExpanded: false,

    // 预设图选择面板（平台统一图库）：站长不必自己拍照，直接从平台图里挑
    showPresetPicker: false,
    archivePhoto: null,
    presetImages: [],      // 平台额外下发的图片
    presetGroups: GROUPS, presetGroup: GROUPS[0], visiblePresetImages: [], presetTemplateMode: false,
    presetLoading: false, presetError: '', presetReady: false,

    // 库存流水
    showRecords: false,
    records: [],
    recordsLoading: false, recordsError: '', recordsReady: false,
    stockOverview: [], cardMenuId:null, stockPreviewError:"", stockUnitCost:"", lastStockUpdatedId:null, recordGroups:[], recordType:"", recordSince:"", recordUntil:"",
    recordTypes:[{key:"",label:"全部"},{key:"INBOUND",label:"入库"},{key:"CONSUME",label:"订单出库"},{key:"ADJUST",label:"盘点"},{key:"loss",label:"报损"}],
    recordsLimit: 50,       // 「加载更多」按 50 递增（后端上限 1000）
    recordsProductId: null, // 按商品过滤
    recordsFilterName: '',

    // 上报记录（自定义商品上报通用库的处理进度）
    showSubmissions: false, submissionsLoading: false, submissionsError: '', submissionsReady: false,
    submissions: [],
    waterTemplates: WATER_PRODUCT_TEMPLATES,
    showWaterTemplates: false,
    productChoice: choiceState([]),
    templateImage: TEMPLATE_IMAGE,
    imageNotice: IMAGE_NOTICE, brokenImages: {}, catalogDisplaySources: {},
    editTemplateId: '',
    productSetupRequiredTasks: [],
    productSetupOptionalTask: null,
    productSetupRequiredPending: null,
    productSetupGuideExpanded: false,
    productSetupDoneExpanded: false
  },

  refreshModuleSetup() {
    return refreshModuleTasks(this, '/pages/station-mgmt/products/index').then(guide => {
      if (!guide || !this.data.moduleSetupReady) return guide
      const tasks = this.data.moduleSetupTasks || []
      const required = tasks.filter(item => item.key !== 'ticketPackage' && item.level === 'P0')
      const pending = required.filter(item => !item.done).length
      this.setData({
        productSetupRequiredTasks: required,
        productSetupOptionalTask: tasks.find(item => item.key === 'ticketPackage') || null,
        productSetupRequiredPending: pending,
        productSetupGuideExpanded: pending > 0 || (!required.length && !!tasks.find(item => item.key === 'ticketPackage')),
        productSetupDoneExpanded: false
      })
      return guide
    })
  },
  onToggleProductSetupGuide() {
    if (!this.data.moduleSetupReady || this.data.moduleSetupError) return
    this.setData({ productSetupGuideExpanded: !this.data.productSetupGuideExpanded })
  },
  onToggleProductSetupDone() {
    this.setData({ productSetupDoneExpanded: !this.data.productSetupDoneExpanded })
  },
  onModuleSetupTask(e) {
    const key = e.currentTarget.dataset.key
    const task = (this.data.moduleSetupTasks || []).find(it => it.key === key)
    if (!task) return
    const scrollToProducts = () => {
      if (typeof wx.pageScrollTo === 'function') wx.pageScrollTo({ selector: '#setup-products', duration: 180 })
    }
    if (key === 'ticketPackage' && !task.done) {
      this.setData({ tab: 'selected', quick: 'ticket', keyword: '', category: 0, brandFilter: '', brandIndex: 0 }, () => {
        this.applyFilter()
        scrollToProducts()
      })
      return
    }
    this.setData({ tab: 'all', quick: '', keyword: '', category: 0, brandFilter: '', brandIndex: 0 }, () => {
      this.applyFilter()
      scrollToProducts()
    })
  },

  onLoad(query = {}) {
    const id = productIdOf(query.stockProductId), station = productIdOf(query.stationId)
    if (['lowStock','outStock'].includes(query.stockFilter)) this.setData({tab:'selected',quick:query.stockFilter})
    const posterId = productIdOf(query.posterProductId)
    if (posterId && query.groupId && station === Number((getApp().globalData.userInfo || {}).stationId)) {
      this._groupPoster = { id: posterId, groupId: query.groupId, session: productSession() }
    }
    if (id && station && station === Number((getApp().globalData.userInfo || {}).stationId)) {
      const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
      const previous = pages[pages.length - 2]
      const source = previous && ['pages/order/detail', 'pages/order/complete'].includes(previous.route) ? previous : null
      this._orderStockTarget = { id, session: productSession(), source, orderId: source && source.data.orderId }
    }
  },

  onShow() {
    appearance.show(this, { darkNavColor: '#17202e' })
    this._productHidden = false
    const visibleSession = productSession()
    if (this._productPageSession && !sameProductSession(this._productPageSession)) {
      this._ticketPackageVisit = null
      this._pkgBaselineRows = []
      this._pkgBaselineProductId = null
      this._catalogReadSeq = (this._catalogReadSeq || 0) + 1
      this._recordsSeq = (this._recordsSeq || 0) + 1
      this._submissionsSeq = (this._submissionsSeq || 0) + 1
      this._pkgSeq = (this._pkgSeq || 0) + 1
      this._productSettingEpoch = (this._productSettingEpoch || 0) + 1
      this._productEditEpoch = (this._productEditEpoch || 0) + 1
      this._closedProductEditor = null
      this._closedInventoryDraft = null
      this._inventoryDrafts = new Map()
      this._quickPriceOwner = null
      this._choiceRows = []
      this._directoryTemplates = []
      this.setData({ list: [], viewList: [], reportableProducts: [], warningsInline: [], showRecords:false, records:[], showSubmissions:false, submissions:[], loadError: '', loading: true, showSetting: false, showEdit: false, showInventory: false, setting: {}, editForm: {}, pkgRows: [],
        pkgReady: false, productSaveError: '', inboundRecovery: null, inboundError: '', inboundBusy: false, stockOperationBusy: false, stockConfirmPending: false, inventoryDraftAvailable: false, inventoryDraftName: '', stockInput: '', stockCostInput: '', stockMode: 'in', productEditorResume: false,
        quickPrice: null, posterProduct: null, posterStationName: '', posterLoading: false, firstListing: false, firstListingStockSaved: false, firstListingNotice: '', showWaterTemplates: false, productChoice: choiceState([]), brandFilter: '', brandIndex: 0,
        directoryFilters: {}, directoryKeyword: '', directory: directoryState([], {}, ''), directoryFiltersOpen: false, archivePhoto: null })
    }
    this._productPageSession = visibleSession
    this.captureProductEditorWindow()
    if (!this._productResizeHandler && typeof wx.onWindowResize === 'function') {
      this._productResizeHandler = event => {
        this.layoutProductEditor(event && event.size && event.size.windowHeight)
      }
      wx.onWindowResize(this._productResizeHandler)
    }
    const app = getApp()
    if (!app.canAccessStationBusiness()) {
      app.routeByRole(true)
      return
    }
    this.setData({ stationId: (app.globalData.userInfo || {}).stationId || null })
    try { this.syncProductCreationRecovery() } catch (_) { /* 风险常显，仍允许只读目录核对。 */ }
    this.loadData()
    this.loadWaterTemplateImages()
    // 2026-10-26：子页已改票价时，旧编辑器曾重写整份旧档位；只核对档位，不重载商品草稿。
    if ((this.data.showEdit || this.data.productEditorResume) && this.data.pkgProductId
      && (String(this._ticketPackageVisit || '') === String(this.data.pkgProductId) || this.data.pkgLoading)) {
      this._ticketPackageVisit = null
      this.loadPkgRows(this.data.pkgProductId, { reconcile: true })
    }
  },

  onUnload() {
    appearance.hide(this)
    if (this._pkgReturnCancel) this._pkgReturnCancel()
    this._productDestroyed = true
    this._catalogReadSeq = (this._catalogReadSeq || 0) + 1
    if (this._productResizeHandler && typeof wx.offWindowResize === 'function') wx.offWindowResize(this._productResizeHandler)
    if (this._productKeyboardBlurTimer) clearTimeout(this._productKeyboardBlurTimer)
    this._productResizeHandler = null
  },

  onHide() {
    appearance.hide(this)
    this._productHidden = true
    if (this.data.posterLoading) this.onClosePromotionPoster()
    if (this._pkgReturnCancel) this._pkgReturnCancel()
    if (this._inboundFlight && this._inboundFlight.cancelConfirmation) this._inboundFlight.cancelConfirmation()
  },

  productWriteLocked() { return !!(this._productSaveFlight || this._inboundFlight || this._stockOperationFlight || this.data.quickPriceSaving || this.data.saving || this.data.inboundBusy || this.data.stockOperationBusy) },

  productSaveProof(kind, targetId) {
    return { kind, targetId, session: (kind === 'setting' ? this._productSettingOwner : kind === 'edit' ? this._productEditOwner : null) || productSession(),
      epoch: kind === 'setting' ? this._productSettingEpoch || 0 : this._productEditEpoch || 0,
      draft: kind === 'recovery' ? '' : JSON.stringify([kind === 'setting' ? [this.data.setting, this.data.editForm] : this.data.editForm, this.data.pkgRows]) }
  },

  productSaveCurrent(proof) {
    if (!proof || this._productHidden || this._productDestroyed || !sameProductSession(proof.session)
      || !getApp().canAccessStationBusiness()) return false
    if (proof.kind === 'recovery') return true
    return proof.epoch === (proof.kind === 'setting' ? this._productSettingEpoch || 0 : this._productEditEpoch || 0)
      && proof.targetId === (proof.kind === 'setting' ? this.data.setting.id : this.data.isAdd ? 'new' : this.data.editId)
      && proof.draft === JSON.stringify([proof.kind === 'setting' ? [this.data.setting, this.data.editForm] : this.data.editForm, this.data.pkgRows])
  },

  readProductCreation() {
    const key = creationKey(), memory = createSaveMemory.get(key)
    // 已收到的商品编号先保留在本页内存；存储故障不能把已创建误判为可重新创建。
    const record = memory || wx.getStorageSync(key)
    if (!record) return null
    if (record.version !== 1 || record.key !== key || !['create-unknown', 'packages-pending'].includes(record.phase)
      || !Array.isArray(record.rows) || record.rows.some(row => !row || typeof row !== 'object' || Array.isArray(row)
        || row.id != null && !productIdOf(row.id))
      || !Number.isSafeInteger(record.nextRow) || record.nextRow < 0 || record.nextRow > record.rows.length
      || record.phase === 'packages-pending' && !productIdOf(record.productId)) throw Error('原商品建档记录不完整，请保留记录并联系负责人核实')
    createSaveMemory.set(key, record)
    return record
  },

  writeProductCreation(record) {
    createSaveMemory.set(record.key, record)
    wx.setStorageSync(record.key, productCopy(record))
    if (JSON.stringify(wx.getStorageSync(record.key)) !== JSON.stringify(record)) throw Error('原商品建档进度未能可靠保存，请保留本页并重试原进度')
  },

  clearProductCreation(record) {
    wx.removeStorageSync(record.key)
    if (wx.getStorageSync(record.key)) throw Error('原商品建档记录未能清理，请继续核对原商品，勿另建')
    createSaveMemory.delete(record.key)
  },

  syncProductCreationRecovery() {
    try {
      const record = this.readProductCreation()
      this.setData({ productCreationRecovery: record ? { productId: record.productId || null, name: record.name,
        phase: record.phase, message: record.productId
          ? '商品 #' + record.productId + ' 已创建，原水票档位尚未全部保存。继续只处理这个商品，不会再次创建。'
          : '上次新建商品结果待核实。重新读取目录不会自动确认成功，请保留本页并联系负责人核实；核实前不重复新建，已有商品仍可编辑。' } : null,
        productCreationPending: !!(record && (this.data.isAdd || Number(this.data.editId) === record.productId)) })
      return record
    } catch (error) {
      this.setData({ productCreationPending: true, productSaveError: error.message,
        productCreationRecovery: { phase: 'unreadable', message: error.message } })
      throw error
    }
  },

  async onVerifyProductCreation() { return this.loadData() },

  async onContinueCreatedProduct() {
    if (this.productWriteLocked()) return
    let record
    try { record = this.syncProductCreationRecovery() } catch (_) { return }
    if (!record || record.phase !== 'packages-pending') return
    const proof = this.productSaveProof('recovery', record.productId), flight = this._productSaveFlight = {}
    if (this.data.showEdit && this.data.isAdd && record.draftId && record.draftId === this._uploadDraftId) {
      this.setData({ isAdd: false, editId: record.productId, pkgProductId: record.productId })
    }
    this.setData({ saving: true, productSaveError: '' })
    try {
      await this.savePkgRows(record.productId, record.rows, () => this.productSaveCurrent(proof), index => {
        record.nextRow = index; this.writeProductCreation(record)
      }, record.nextRow)
      if (!this.productSaveCurrent(proof)) throw saveScopeError()
      this.clearProductCreation(record)
      this.syncProductCreationRecovery()
      wx.showToast({ title: '原商品档位已保存', icon: 'success' })
      this.loadData()
    } catch (error) {
      if (this.productSaveCurrent(proof)) {
        try { this.syncProductCreationRecovery() } catch (_) { /* 保留读取失败提示及已知编号。 */ }
        this.setData({ productSaveError: '商品 #' + record.productId + ' 已创建，原档位仍待完成。' + error.message })
      }
    } finally {
      if (this._productSaveFlight === flight) { this._productSaveFlight = null; if (!this._productDestroyed) this.setData({ saving: false }) }
    }
  },

  productWindowHeight() {
    try {
      const info = typeof wx.getWindowInfo === 'function' ? wx.getWindowInfo() : wx.getSystemInfoSync()
      return Number.isFinite(info.windowHeight) && info.windowHeight > 0 ? info.windowHeight : 0
    } catch (_) { return 0 }
  },

  captureProductEditorWindow(resetKeyboard = false) {
    if (resetKeyboard) {
      this._productKeyboardHeight = 0
      if (this._productKeyboardBlurTimer) { clearTimeout(this._productKeyboardBlurTimer); this._productKeyboardBlurTimer = null }
    }
    const height = this.productWindowHeight()
    if (resetKeyboard || !this._productKeyboardHeight || !this._productBaseWindowHeight) this._productBaseWindowHeight = height
    this.layoutProductEditor()
  },

  layoutProductEditor(resizedHeight) {
    const measured = Number(resizedHeight), currentHeight = measured > 0 ? measured : this.productWindowHeight()
    if (!currentHeight) { this.setData({ productEditSheetStyle: 'height:calc(100vh - 56px);max-height:calc(100vh - 56px);bottom:0px;' }); return }
    const baseline = this._productBaseWindowHeight || currentHeight, keyboard = this._productKeyboardHeight || 0
    // 2026-10-24：Android 可能已缩小窗口；只补键盘未被 resize 吃掉的部分，不能重复扣高度。
    const consumed = Math.max(0, baseline - currentHeight), bottom = Math.max(0, keyboard - consumed)
    // Reserve a full-width 56px dismissal area above the custom editor, including with the keyboard open.
    const height = Math.max(0, Math.floor(currentHeight - bottom - 56))
    this.setData({ productEditSheetStyle: 'height:' + height + 'px;max-height:' + height + 'px;bottom:' + bottom + 'px;',
      quickPriceSheetStyle: 'max-height:' + height + 'px;bottom:' + bottom + 'px;' })
  },

  onProductKeyboardHeightChange(e) {
    const height = Number(e && e.detail && e.detail.height)
    if (!Number.isFinite(height) || height < 0) return
    if (this._productKeyboardBlurTimer) { clearTimeout(this._productKeyboardBlurTimer); this._productKeyboardBlurTimer = null }
    this._productKeyboardHeight = height
    const current = this.productWindowHeight()
    if (height === 0 && current) this._productBaseWindowHeight = current
    this.layoutProductEditor(current)
  },

  onProductKeyboardBlur() {
    if (this._productKeyboardBlurTimer) clearTimeout(this._productKeyboardBlurTimer)
    // Some native keyboard dismissals omit keyboardheightchange(height=0). A short grace
    // period lets a focus change to another field cancel this reset before the sheet moves.
    this._productKeyboardBlurTimer = setTimeout(() => {
      this._productKeyboardBlurTimer = null
      if (!this._productKeyboardHeight) return
      this._productKeyboardHeight = 0
      const current = this.productWindowHeight()
      if (current) this._productBaseWindowHeight = current
      this.layoutProductEditor(current)
    }, 180)
  },

  async loadWaterTemplateImages() {
    const seq = this._templateImagesSeq = (this._templateImagesSeq || 0) + 1
    const owner = productSession()
    try {
      const res = await getPresetImages()
      if (!res || res.code !== 0 || !Array.isArray(res.data)) return
      if (seq !== this._templateImagesSeq || !sameProductSession(owner) || this._productDestroyed || this._productHidden) return
      this.setData({ waterTemplates: templatesWithImages(res.data), presetImages: res.data, presetReady: true, presetError: '' }, () => {
        if (this.data.tab === 'all') this.refreshDirectory()
        if (this.data.showWaterTemplates) this.refreshProductChoices()
        const poster = this._groupPoster
        if (poster && current()) {
          this._groupPoster = null
          if (sameProductSession(poster.session)) {
            const product = list.find(row => Number(row.id) === poster.id && row.promotionGroupId === poster.groupId && row.enabled === 1)
            if (product) this.onCardPromotionPoster({ currentTarget: { dataset: { id: product.id, groupId: poster.groupId } } })
            else wx.showToast({ title: '本款的活动已变动，请重新选择', icon: 'none' })
          }
        }
        if (this.data.showPresetPicker) this.refreshPresetGallery()
      })
    } catch (_) {
      // 图片不可用不阻断建档；中性示意图有明确提示，不替换正在编辑的照片。
    }
  },

  onPullDownRefresh() {
    this.loadData().then(() => wx.stopPullDownRefresh())
  },

  onDisplayImageError(e) {
    const src = e.currentTarget.dataset.src
    if (!src) return
    const resolved = this.data.catalogDisplaySources[src]
    const displayed = e.currentTarget.dataset.displaySrc
    if (resolved && displayed !== resolved) return // stale error after switching to the fallback
    if (!resolved && isBundledCatalogPhoto(src)) {
      this._catalogPhotoPending ||= new Set()
      if (this._catalogPhotoPending.has(src)) return
      this._catalogPhotoPending.add(src)
      return materializeCatalogPhoto(src).then(local => {
        this._catalogPhotoPending.delete(src)
        this.setData({ catalogDisplaySources: { ...this.data.catalogDisplaySources, [src]: local } })
      }, () => {
        this._catalogPhotoPending.delete(src)
        this.markDisplayImageBroken(src)
      })
    }
    this.markDisplayImageBroken(src)
  },

  markDisplayImageBroken(src) {
    this.setData({ brokenImages: { ...this.data.brokenImages, [src]: true } }, () => {
      if (this.data.tab === 'all' && this.data.directory.visible.some(item => item.thumbUrl === src)) this.refreshDirectory()
      if (this.data.showWaterTemplates && this.data.productChoice.item?.imageUrl === src) this.refreshProductChoices()
      if (this.data.showPresetPicker && this.data.visiblePresetImages.some(item => item.path === src)) this.refreshPresetGallery()
    })
    if (src === this.data.productImagePreviewUrl || src === this.data.editForm.imageUrl) {
      console.warn('[product-image-preview]', { diagnosticCode: 'IMAGE_PREVIEW_UNAVAILABLE', confirmedObjectKey: !!this.data.editForm.imageObjectName })
    }
  },

  async loadData({ catalog } = {}) {
    const owner = productSession(), seq = this._catalogReadSeq = (this._catalogReadSeq || 0) + 1
    const current = () => seq === this._catalogReadSeq && sameProductSession(owner) && !this._productDestroyed && !this._productHidden && getApp().canAccessStationBusiness()
    if (!current()) return
    this.refreshModuleSetup()
    this.setData({ loading: true, loadError: '' })
    try {
      const res = catalog || await getCatalog()
      if (!current()) return
      if (!res || res.code !== 0 || !Array.isArray(res.data)) throw new Error((res && res.message) || '商品资料未核实，请重试')
      const raw = res.data || []
      this._promoInventory = { actor: groupEntry.merchant(), rows: raw, at: Date.now() }
      // 上报状态：一次拉取，按商品挂到列表行上（站长最关心"我上报的那个品处理没处理"）
      let submissionsByProduct = {}
      try {
        const subRes = await getMySubmissions()
        if (!current()) return
        ;(subRes.data || []).forEach(s => {
          if (!s.productId) return
          // 同一商品可能有多条（驳回后可再上报）：取最新的一条（列表按 id desc）
          if (!submissionsByProduct[s.productId]) {
            submissionsByProduct[s.productId] = {
              status: s.status,
              statusText: SUBMISSION_STATUS_TEXT[s.status] || '处理状态待核实',
              handleNote: s.handleNote || ''
            }
          }
        })
      } catch (e) {
        if (!current()) return
        // 上报记录拿不到不影响选品主流程
        submissionsByProduct = {}
      }
      if (!current()) return
      const groupUnits = promotionGroupCounts(raw, () => 0, true)
      const list = raw.map(i => ({
        ...i,
        // 后端下发文案优先；仅当后端没给才兜底，避免"商品 #12"这种半成品展示
        displayName: i.name || ('商品 #' + i.id),
        firstListing: firstListingOf(i),
        categoryLabel: i.categoryText || '',
        refPriceText: this.money(i.price),
        refDepositText: this.money(i.deposit),
        hasRefDeposit: Number(i.deposit) > 0,
        effectivePriceText: this.money(i.effectivePrice),
        regularPriceText: this.money(regularPriceOf(i)),
        bundleLabels: (i.promotionTiers || []).map(t => {
          const ticket = i.promotionGroupId && Number(i.category) === 1
          const unit = ticket ? '张' : itemUnit(i)
          const group = groupUnits.get(i.promotionGroupId)
          return (i.promotionGroupId ? '混款满 ' : '满 ') + t.minQty + ' ' + (ticket ? '张' : group ? group.unit : unit) + '，每' + unit + ' ¥' + this.money(t.unitPrice)
        }),
        effectiveDepositText: this.money(i.effectiveDeposit),
        stockText: i.selected ? (stockQuantity(i.quantity) === null ? '待核实' : String(stockQuantity(i.quantity))) : '—',
        availableText: stockQuantity(i.availableQty) === null ? '待核实' : String(i.availableQty),
        stockView: stockView(i),
        priceDiffText: this.priceDiffText(i),
        lowStock: i.status !== 0 && i.status !== 2 && i.selected && i.enabled === 1 && stockQuantity(i.quantity) !== null && stockQuantity(i.quantity) < STOCK_ALERT_LEVEL,
        submission: submissionsByProduct[i.id] || null
      }))
      const brands = ['全部品牌', ...new Set(list.map(item => String(item.brand || '').trim()).filter(Boolean).sort())]
      const brandIndex = Math.max(0, brands.indexOf(this.data.brandFilter))
      this.setData({ list, brands, brandIndex, brandFilter: brandIndex ? brands[brandIndex] : '',
        reportableProducts: list.filter(i => Number(i.ownerStationId) === Number((getApp().globalData.userInfo || {}).stationId) && i.status !== 0 && i.status !== 2) }, () => {
        this.applyFilter()
        const target = this._orderStockTarget
        if (target && current()) {
          this._orderStockTarget = null
          if (sameProductSession(target.session)) {
            const item = list.find(row => Number(row.id) === target.id && (row.selected || Number(row.ownerStationId) === Number(this.data.stationId)))
            if (item) {
              this.onOpenInventory({ currentTarget: { dataset: { item } } })
              if (this.data.showInventory && Number(this.data.setting.id) === target.id) this._stockSource = target
            }
            else wx.showToast({ title: '本站未找到这个规格', icon: 'none' })
          }
        }
        if (this.data.showWaterTemplates) this.refreshProductChoices()
      })
    } catch (err) {
      if (!current()) return
      // 2026-10-22：读取失败不等于本站无商品，保留明确失败状态与重试入口。
      this.setData({ loadError: err.message || '商品加载失败，请重试' })
      wx.showToast({ title: err.message || '加载失败', icon: 'none' })
    } finally {
      if (current()) this.setData({ loading: false })
    }
  },

  money(v) {
    if (v === null || v === undefined || v === '') return '待核实'
    const n = Number(v)
    return !Number.isFinite(n) ? '待核实' : n.toFixed(2)
  },

  /**
   * 本站价与平台参考价的差：一眼看出"这个品我调过价没有、调了多少"。
   * 只在两者都存在且不相等时返回文案（未覆盖时返回空串，避免列表噪音）。
   */
  priceDiffText(i) {
    if (i.salePrice === null || i.salePrice === undefined) return ''
    const ref = parseFloat(i.price)
    const station = parseFloat(i.salePrice)
    if (isNaN(ref) || isNaN(station) || ref === station) return ''
    const diff = station - ref
    const sign = diff > 0 ? '+' : ''
    return sign + diff.toFixed(2)
  },

  /** 分段 + 关键字 + 分类 + 快捷筛选（前端过滤：一个站的目录量级很小） */
  applyFilter() {
    const { list, tab, keyword, category, quick, brandFilter } = this.data
    if (tab === 'all') this.refreshDirectory()
    const kw = (keyword || '').trim().toLowerCase()
    const viewList = list.filter(i => {
      if (tab === 'selected' && (!i.selected || i.status === 0 || i.status === 2)) return false
      if (tab === 'mine' && !i.ownerStationId) return false
      if (brandFilter && String(i.brand || '').trim() !== brandFilter) return false
      if (category && i.category !== category) return false
      if (quick === 'offShelf' && !(i.selected && i.status !== 0 && i.status !== 2 && i.enabled !== 1)) return false
      if (quick === 'onShelf' && !(listed(i) && i.enabled === 1)) return false
      if (['lowStock','outStock'].includes(quick) && !(listed(i) && i.enabled === 1 && band(i) === quick)) return false
      if (quick === 'ticket' && !(i.selected && i.ticketEnabled === 1)) return false
      if (quick === 'priceOverridden' && !i.salePrice) return false
      if (kw) {
        const hay = ((i.name || '') + (i.brand || '') + (i.spec || '')).toLowerCase()
        if (hay.indexOf(kw) < 0) return false
      }
      return true
    })
    // These are extra criteria; the selected segment and its deliberately shared search are independent.
    const categoryLabel = CATEGORY_OPTIONS.find(item => item.value === category)
    const activeProductFilters = [
      kw && '搜索：' + keyword.trim(),
      brandFilter && '品牌：' + brandFilter,
      categoryLabel && '分类：' + categoryLabel.name,
      QUICK_FILTER_LABELS[quick],
      tab === 'mine' && '自定义'
    ].filter(Boolean)
    const counts={onShelf:0,lowStock:0,outStock:0,offShelf:0}
    for(const row of list){
      if(!listed(row)||tab==='mine'&&!row.ownerStationId)continue
      if(row.enabled!==1){counts.offShelf++;continue}
      counts.onShelf++;const key=band(row);if(key==='lowStock'||key==='outStock')counts[key]++
    }
    this.setData({viewList,activeProductFilters,cardMenuId:null,stockOverview:Object.keys(counts).map(key=>({key,count:counts[key],label:QUICK_FILTER_LABELS[key]}))})
  },

  onClearProductFilters() {
    this.setData({ keyword: '', category: 0, quick: '', brandFilter: '', brandIndex: 0, ...(this.data.tab === 'mine' ? { tab: 'selected' } : {}) }, () => this.applyFilter())
  },

  refreshDirectory() {
    const { list, presetImages, directoryFilters, directoryKeyword } = this.data
    this._directoryTemplates = publishedTemplates(presetImages)
    const rows = directoryChoices(list, this._directoryTemplates)
    const directory = directoryState(rows, directoryFilters, directoryKeyword)
    this.setData({ directory })
  },

  onBrowseDirectory() {
    if (this.data.loading || this.data.loadError || !getApp().canAccessStationBusiness()) return
    this._directoryReturnTab = this.data.tab
    this.setData({ tab: 'all', directoryKeyword: '', directoryFilters: {}, directoryFiltersOpen: false },
      () => {
        this.refreshDirectory()
        if (typeof wx.pageScrollTo === 'function') wx.pageScrollTo({ scrollTop: 0, duration: 0 })
      })
  },

  onCloseDirectory() {
    this.setData({ tab: this._directoryReturnTab === 'mine' ? 'mine' : 'selected' }, () => {
      this.applyFilter()
      if (typeof wx.pageScrollTo === 'function') wx.pageScrollTo({ scrollTop: 0, duration: 0 })
    })
  },

  onDirectoryBrandFilter(e) {
    const { value } = e.currentTarget.dataset
    if (!this.data.directory.brands.some(brand => brand.value === value)) return
    this.setData({ directoryFilters: { ...this.data.directoryFilters, brand: value } }, () => this.refreshDirectory())
  },

  onToggleDirectoryFilters() {
    this.setData({ directoryFiltersOpen: !this.data.directoryFiltersOpen })
  },

  onDirectoryFilter(e) {
    const { field, value } = e.currentTarget.dataset
    const { facets, groups } = this.data.directory
    if (field === 'packaging' ? !groups.some(group => group.value === value)
      : !facets.some(facet => facet.key === field && facet.values.includes(value))) return
    this.setData({ directoryFilters: { ...this.data.directoryFilters,
      [field]: field !== 'packaging' && this.data.directoryFilters[field] === value ? '' : value } }, () => this.refreshDirectory())
  },

  onClearDirectoryFilters() {
    this.setData({ directoryFilters: {}, directoryKeyword: '' }, () => this.refreshDirectory())
  },

  onDirectorySearch(e) {
    this.setData({ directoryKeyword: e.detail.value }, () => this.refreshDirectory())
  },

  onOpenDirectoryItem(e) {
    const item = this.data.directory.visible.find(row => row.key === e.currentTarget.dataset.key)
    if (!item || item.referenceOnly || (item.productId && !this.data.list.some(row => row.id === item.productId && row.selected))) {
      return this.onViewDirectoryPhoto(e)
    }
    return this.onUseDirectoryItem(e)
  },

  onViewDirectoryPhoto(e) {
    const item = this.data.directory.visible.find(row => row.key === e.currentTarget.dataset.key)
    if (!item) {
      wx.showToast({ title: '资料已更新，请重新选择', icon: 'none' })
      return
    }
    const template = this._directoryTemplates?.find(row => row.id === item.photoKey)
    const photos = [...(item.imageUrl ? [{ url: item.imageUrl, label: '商品照片' }] : []),
      ...(template?.photos || []).filter(photo => photo.url !== item.imageUrl && isProductPhoto(photo.url, this.data.brokenImages))]
    const note = [...new Set([item.imageNotice, template?.archiveNote].filter(Boolean))].join('\n')
    const description = item.description && !note.includes(item.description) ? item.description : ''
    this.setData({ archivePhoto: { name: item.label, spec: item.spec, note: [description, note].filter(Boolean).join('\n'), photos, index: 0 } })
  },

  onUseDirectoryItem(e) {
    if (this.productWriteLocked() || this.data.loading || this.data.loadError || !getApp().canAccessStationBusiness()) return
    const item = this.data.directory.visible.find(row => row.key === e.currentTarget.dataset.key)
    if (!item || item.referenceOnly) return
    if (!isProductPhoto(item.imageUrl)) return
    if (item.productId) {
      const product = this.data.list.find(row => row.id === item.productId && row.status === 1)
      if (product) return this.onOpenSetting({ currentTarget: { dataset: { item: product, id: product.id, recommendedPrice: item.recommendedPrice } } })
      return
    }
    const template = this._directoryTemplates.find(row => row.id === item.templateId)
    if (template) {
      const spec = (template.specOptions || []).includes(item.spec) ? item.spec : template.spec
      this.openWaterTemplateDraft({ ...template, spec })
    }
  },

  onProductCardMore(e) {
    const id = Number(e.currentTarget.dataset.id)
    const row = this.data.viewList.find(item => Number(item.id) === id)
    if (!row || (!row.selected && !row.ownerStationId)) return
    this.setData({ cardMenuId: this.data.cardMenuId === row.id ? null : row.id })
  },

  onCloseProductCardMore() { this.setData({ cardMenuId: null }) },

  onProductSourceFilter(e) {
    const tab = e.currentTarget.dataset.tab
    if (tab === this.data.tab || (tab !== 'selected' && tab !== 'mine')) return
    this.setData({ tab }, () => this.applyFilter())
  },

  onQuickFilter(e) {
    const value = e.currentTarget.dataset.value || ''
    // 再点一次同一个 chip = 取消筛选
    this.setData({ quick: this.data.quick === value ? '' : value }, () => this.applyFilter())
  },

  onTabChange(e) {
    this.setData({ tab: e.currentTarget.dataset.tab, quick: '', category: 0, brandFilter: '', brandIndex: 0 }, () => this.applyFilter())
  },

  onBrandFilter(e) {
    const brandIndex = Number(e.detail.value)
    this.setData({ brandIndex, brandFilter: brandIndex ? this.data.brands[brandIndex] : '' }, () => this.applyFilter())
  },

  onToggleProductFilters() { this.setData({ showProductFilters: !this.data.showProductFilters }) },

  onKeywordInput(e) {
    this.setData({ keyword: e.detail.value }, () => this.applyFilter())
  },

  onCategoryFilter(e) {
    this.setData({ category: Number(e.currentTarget.dataset.value) || 0 }, () => this.applyFilter())
  },

  /* ==================== 选用 / 本站设置 ==================== */

  async onSelectProduct(e, openSetting = true) {
    const id = Number(e.currentTarget.dataset.id)
    const owner = productSession()
    if (!Number.isSafeInteger(id) || id <= 0 || this.productWriteLocked() || !getApp().canAccessStationBusiness()) return
    this.setData({ saving: true })
    let selected
    try {
      const res = await selectCatalogProduct(id, {})
      if (!sameProductSession(owner) || this._productDestroyed) return
      this.toastWarnings(res)
      await this.loadData()
      if (sameProductSession(owner) && !this._productHidden && !this.data.loadError) {
        const confirmed = this.data.list.find(row => Number(row.id) === id && row.selected)
        if (openSetting) selected = confirmed
        if (!confirmed) wx.showToast({ title: '选用结果尚未确认，请重新读取商品', icon: 'none' })
        else if (!openSetting) wx.showToast({ title: '商品已加入本站', icon: 'none' })
      }
    } catch (err) {
      if (sameProductSession(owner) && !this._productDestroyed) wx.showToast({ title: err.message || '选用失败', icon: 'none' })
    } finally {
      if (!this._productDestroyed) this.setData({ saving: false })
    }
    if (selected) this.onOpenSetting({ currentTarget: { dataset: { item: selected, recommendedPrice: e.currentTarget.dataset.recommendedPrice } } })
  },

  // 2026-10-25：选用后统一进入一个编辑面板；公共资料限制逐字段说明，不能写回公共模板。
  onOpenSetting(e) {
    if (this.productWriteLocked()) return
    if (this.data.cardMenuId != null) this.onCloseProductCardMore()
    const item = e.currentTarget.dataset.item
    if (!item) return
    const stationId = (getApp().globalData.userInfo || {}).stationId
    if (item.ownerStationId && Number(item.ownerStationId) !== Number(stationId)) {
      wx.showToast({ title: '只能编辑本站商品', icon: 'none' }); return
    }
    if (!item.selected) return this.onSelectProduct(e, true)
    return this.openEdit(e, !item.ownerStationId)
  },

  onOpenQuickPrice(e) {
    if (this.productWriteLocked() || this.data.loading || this.data.loadError) return
    if (this.data.cardMenuId != null) this.onCloseProductCardMore()
    const item = this.data.list.find(row => Number(row.id) === Number(e.currentTarget.dataset.id))
    const app = getApp(), user = app.globalData.userInfo || {}
    if (!app.canAccessStationBusiness() || !['STATION_MANAGER', 'manager', 'MANAGER'].includes(user.role)
      || !item || !item.selected || item.status !== 1 || item.ownerStationId && Number(item.ownerStationId) !== Number(user.stationId)) return
    if (firstListingOf(item)) return this.openEdit({ currentTarget: { dataset: { item } } }, true)
    this._quickPriceOwner = productSession()
    this.captureProductEditorWindow(true)
    const quickPrice = quickPriceDraft(item, this.money)
    quickPrice.offShelf = Number(item.enabled) !== 1
    quickPrice.canStartGroup = !!groupEntry.merchant() && groupEntry.canPrefill(item, Number(item.category), user.stationId)
    this.setData({ quickPrice },()=>this.updatePricePreview())
    this.loadRecentSkuCost(item.id, this._quickPriceOwner, 'price')
  },

  async loadRecentSkuCost(id, owner, target, epoch) {
    const key = target === 'price' ? 'quickPrice' : 'setting'
    const current=()=>sameProductSession(owner)&&!this._productDestroyed&&!this._productHidden&&Number(this.data[key]?.id)===Number(id)&&(target==='price'?this._quickPriceOwner===owner:this.data.showInventory&&this._productSettingEpoch===epoch)
    try {
      const res=await getInventoryRecords(20,id)
      if(!current()||!res||res.code!==0||!Array.isArray(res.data))return
      const last=res.data.find(r=>r.type==='INBOUND'&&Number(r.productId)===Number(id)&&stockQuantity(r.delta)>0)
      const amount=last&&exactNumber(last.costAmount), qty=last&&stockQuantity(last.delta)
      if(amount==null||amount<0||!qty)return
      const unitCost=amount/qty
      this.setData({[key+'.recentUnitCost']:unitCost,[key+'.recentCostText']:unitCost.toFixed(2)},()=>{if(target==='price'&&current())this.updatePricePreview()})
    } catch (_) { /* Cost is optional. Never substitute zero for an unavailable cost. */ }
  },
  updatePricePreview(){
    const d=this.data.quickPrice;if(!d)return
    const proposed=validRetailAmount(d.value)?Number(d.value):blankNumber(d.value)&&validRetailAmount(d.regular)?Number(d.regular):null
    const comparable=proposed!==null&&Number.isFinite(d.recentUnitCost), margin=comparable?proposed-d.recentUnitCost:null
    this.setData({'quickPrice.previewPrice':proposed===null?'':proposed.toFixed(2),'quickPrice.marginPer':comparable?margin.toFixed(2):'', 'quickPrice.marginPct':comparable?(margin/proposed*100).toFixed(1):'', 'quickPrice.belowCost':comparable&&margin<0})
  },
  onQuickPriceInput(e) {
    const draft = this.data.quickPrice
    if (draft && !this.productWriteLocked() && !this.data.posterLoading && draft.checkValue === null) {
      const field = 'value'
      this.setData({ ['quickPrice.' + field]: e.detail.value, 'quickPrice.error': '',
        'quickPrice.dirty': quickPriceEdited({ ...draft, [field]: e.detail.value }) },()=>this.updatePricePreview())
    }
  },

  onQuickPromotionSwitch(e) {
    const draft = this.data.quickPrice
    if (draft && draft.promoAvailable && !this.productWriteLocked() && !this.data.posterLoading && draft.checkValue === null) {
      const active = e.detail.value === true
      this.setData({ 'quickPrice.promoActive': active, 'quickPrice.error': '', 'quickPrice.dirty': quickPriceEdited({ ...draft, promoActive: active }) })
    }
  },

  onQuickLegacyEnd(e) {
    const draft = this.data.quickPrice
    if (!draft || !draft.legacy || this.productWriteLocked() || this.data.posterLoading || draft.checkValue !== null) return
    const endLegacy = e.detail.value === true
    this.setData({ 'quickPrice.endLegacy': endLegacy, 'quickPrice.error': '', 'quickPrice.dirty': quickPriceEdited({ ...draft, endLegacy }) })
  },

  onQuickTierEdit(e) {
    const draft = this.data.quickPrice
    if (!draft || !draft.promoAvailable || !draft.promoActive || this.productWriteLocked() || this.data.posterLoading || draft.checkValue !== null) return
    const { field, action, index } = e.currentTarget.dataset
    const tiers = draft.tiers.slice()
    if (action === 'add') tiers.push({ key: tiers[tiers.length - 1].key + 1, minQty: '', unitPrice: '' })
    else if (action === 'remove' && tiers.length > 1 && tiers[index]) tiers.splice(index, 1)
    else if (tiers[index] && (field === 'minQty' || field === 'unitPrice')) tiers[index] = { ...tiers[index], [field]: e.detail.value }
    else return
    this.setData({ 'quickPrice.tiers': tiers, 'quickPrice.error': '', 'quickPrice.dirty': quickPriceEdited({ ...draft, tiers }) })
  },

  onQuickTicketTiers() {
    const draft = this.data.quickPrice
    if (!draft || Number(draft.category) !== 1 || draft.dirty || draft.checkValue !== null || this.productWriteLocked() || this.data.posterLoading || !sameProductSession(this._quickPriceOwner)) return
    const row = this.data.list.find(item => item.id === draft.id)
    if (!row) return
    this.closeQuickPrice()
    this.openEdit({ currentTarget: { dataset: { item: row } } }, !row.ownerStationId)
    this.setData({ showAdvancedSales: true, productEditorSection: 'pricing', productEditorAnchor: 'editor-ticket-toggle' })
  },

  onCardPromotionPoster(e) {
    if (this.data.quickPrice) return
    this.onOpenQuickPrice(e)
    if (!this.data.quickPrice) return
    this.setData({ 'quickPrice.posterOnly': true, 'quickPrice.posterGroupId': e.currentTarget.dataset.groupId || '' })
    return this.onOpenPromotionPoster()
  },

  onQuickPricePosterTap() {
    if (!this.data.quickPrice) return
    return this.data.quickPrice.dirty ? this.onSaveQuickPrice(true) : this.onOpenPromotionPoster()
  },

  async onOpenPromotionPoster(savedCatalog) {
    const draft = this.data.quickPrice, owner = this._quickPriceOwner
    if (!draft || !draft.canMakePoster || draft.checkValue !== null || this.productWriteLocked() || this.data.posterLoading
      || this._productHidden || this._productDestroyed || !sameProductSession(owner) || !getApp().canAccessStationBusiness()) return
    const requested = this._posterRead = {}, stationId = getApp().globalData.userInfo.stationId
    const current = () => this._posterRead === requested && !this._productHidden && !this._productDestroyed &&
      this._quickPriceOwner === owner && sameProductSession(owner) && getApp().canAccessStationBusiness()
    this.setData({ posterLoading: true, 'quickPrice.error': '' })
    try {
      const [catalog, station] = await Promise.all([savedCatalog || getCatalog(), getMyStation()])
      if (!current()) return
      const row = catalog && catalog.code === 0 && Array.isArray(catalog.data) &&
        catalog.data.find(i => Number(i.id) === Number(draft.id) && i.selected && i.status === 1)
      if (!row || (row.ownerStationId && Number(row.ownerStationId) !== Number(stationId)) || !(exactNumber(row.effectivePrice) > 0)) {
        throw Error('请核对本站已选用商品并已定价，再做海报。')
      }
      if (draft.posterGroupId && row.promotionGroupId !== draft.posterGroupId) throw Error('本款的活动已变动，请返回活动列表。')
      if (!station || station.code !== 0 || !station.data || Number(station.data.id) !== Number(stationId) || !String(station.data.name || '').trim()) {
        throw Error('水站名称暂未读到，请重试。')
      }
      let product = row
      if (row.promotionGroupId && Number(row.enabled) !== 1) throw Error('请先上架这款商品，再做活动海报。')
      if (row.promotionGroupId) {
        const peers = catalog.data.filter(p => p.promotionGroupId === row.promotionGroupId && p.selected &&
          Number(p.enabled) === 1 && Number(p.status) === 1 && Number(p.id) !== Number(row.id))
        const group = promotionGroupCounts(catalog.data, () => 0, true).get(row.promotionGroupId)
        product = { ...row, promotionGroupUnit: group && group.unit || '件', groupPeerNames: peers.map(p => [p.name, p.spec].filter(Boolean).join(' ')) }
      } else if (Number(row.category) === 1 && Number(row.enabled) === 1) {
        const response = await get(PKG + '?stationId=' + stationId + '&productId=' + row.id)
        if (!current()) return
        if (!response || response.code !== 0 || !Array.isArray(response.data)) throw Error('水票档位未读到，请重试。')
        product = { ...row, ticketOffers: response.data.filter(t => Number.isSafeInteger(Number(t.qty)) && Number(t.qty) > 1 && validRetailAmount(t.price)) }
      }
      this.setData({ posterProduct: product, posterStationName: station.data.name })
    } catch (error) {
      if (current()) this.setData({ 'quickPrice.error': error.message || '海报资料暂未读到，请重试。' })
    } finally {
      if (current()) this.setData({ posterLoading: false })
    }
  },

  onClosePromotionPoster() {
    this._posterRead = null
    if (this.data.quickPrice && this.data.quickPrice.posterOnly) {
      this._quickPriceOwner = null
      this.setData({ quickPrice: null })
    }
    this.setData({ posterProduct: null, posterStationName: '', posterLoading: false })
  },

  closeQuickPrice() {
    this.onClosePromotionPoster()
    this._quickPriceOwner = null
    this._productKeyboardHeight = 0
    if (typeof wx.hideKeyboard === 'function') wx.hideKeyboard()
    this.setData({ quickPrice: null })
  },

  async onSaveQuickPrice(requestPoster) {
    const draft = this.data.quickPrice, owner = this._quickPriceOwner
    if (!draft || this.productWriteLocked() || this.data.posterLoading || !owner || !sameProductSession(owner) || !getApp().canAccessStationBusiness()) return
    let change
    try { change = draft.checkValue || quickPriceChange(draft) } catch (error) {
      this.setData({ 'quickPrice.error': error.message })
      return
    }
    const current = () => this._quickPriceOwner === owner && sameProductSession(owner) && !this._productDestroyed
    const openAfterSave = requestPoster === true || draft.posterAfterCheck === true
    let response, posterCatalog
    this.setData({ quickPriceSaving: true, 'quickPrice.error': '' })
    try {
      if (draft.checkValue === null) response = await updateCatalogSetting(draft.id, change)
      if (!current()) return
      const result = await getCatalog()
      if (!current()) return
      const saved = result && result.code === 0 && Array.isArray(result.data)
        && result.data.find(row => Number(row.id) === Number(draft.id) && row.selected)
      if (!saved) throw Object.assign(Error('暂未查到最新售价，请再核对一次。'), { malformedResponse: true })
      if (!savedPriceMatches(saved, change)) {
        this.setData({ quickPrice: { ...quickPriceDraft(saved, this.money), error: '当前售价与刚才保存的设置不同，请按最新价格核对。' } })
        this.loadData({ catalog: result })
        return
      }
      if (response) this.toastWarnings(response)
      if (openAfterSave && !this._productHidden) {
        posterCatalog = result
        this.setData({ quickPrice: quickPriceDraft(saved, this.money) })
        if (typeof wx.hideKeyboard === 'function') wx.hideKeyboard()
      } else this.closeQuickPrice()
      this.loadData({ catalog: result })
      if (!openAfterSave && !this._productHidden && !this.data.warningsInline.length) wx.showToast({ title: '售价已更新', icon: 'success' })
    } catch (error) {
      if (!current()) return
      const uncertain = draft.checkValue !== null || !!response || saveOutcomeUnknown(error)
      this.setData({ 'quickPrice.checkValue': uncertain ? change : null, 'quickPrice.posterAfterCheck': uncertain && openAfterSave,
        'quickPrice.error': uncertain ? '售价保存结果待核对。点「核对售价」查看最新价格。' : error.message || '售价未能保存，请重试。' })
    } finally {
      if (!this._productDestroyed) {
        this.setData({ quickPriceSaving: false })
        if (this._quickPriceClosedDuringSave === owner && sameProductSession(owner)) this.loadData()
        this._quickPriceClosedDuringSave = null
      }
    }
    if (posterCatalog && current()) await this.onOpenPromotionPoster(posterCatalog)
  },

  onOpenInventory(e) {
    if (this.productWriteLocked()) return
    if (this.data.cardMenuId != null) this.onCloseProductCardMore()
    const item = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.item
    if (!item || !item.id) return
    const app = getApp(), stationId = (app.globalData.userInfo || {}).stationId
    if (!app.canAccessStationBusiness()) { app.routeByRole(true); return }
    if (item.ownerStationId && Number(item.ownerStationId) !== Number(stationId)) {
      wx.showToast({ title: '只能操作本站商品库存', icon: 'none' }); return
    }
    if (!item.selected && !item.ownerStationId) return
    // 2026-10-26: repeated delivery of the same tap must not clear an active quantity draft.
    if (this.data.showInventory && Number(this.data.setting.id) === Number(item.id)
      && sameProductSession(this._productSettingOwner)) return
    // 2026-10-28：旧面板只清数量，曾把 A 的成本带入 B；完整草稿按身份和商品隔离。
    if (this.data.showInventory) this.closeInventory()
    const owner = productSession()
    const drafts = this._inventoryDrafts || (this._inventoryDrafts = new Map())
    const previous = drafts.get(owner.key + ':' + Number(item.id)) || this._closedInventoryDraft
    const resume = previous && sameProductSession(previous.session) && Number(previous.item.id) === Number(item.id)
      ? previous : null
    this._productSettingEpoch = (this._productSettingEpoch || 0) + 1
    this._productSettingOwner = owner
    this._productSettingClosed = false
    this._closedProductEditor = null
    this._productEditorClosed = false
    this.captureProductEditorWindow(true)
    this.setData({
      showEdit: false, showSetting: false, showInventory: true, productEditorResume: false,
      productInactive: item.status === 0 || item.status === 2,
      setting: { id: item.id, name: item.displayName || item.name, category: item.category || 1,
        quantity: stockQuantity(item.quantity), ownerStationId: item.ownerStationId, stockView: stockView(item),
        pricingConfirmed: item.pricingConfirmed === 1, effectivePriceText: item.effectivePriceText, effectiveDepositText: item.effectiveDepositText,
        salePrice: item.salePrice == null ? '' : String(item.salePrice),
        depositPrice: item.depositPrice == null ? '' : String(item.depositPrice),
        enabled: item.enabled === 1, priorityDisplay: item.priorityDisplay === 1,
        ticketEnabled: item.ticketEnabled === 1, ticketPrice: item.ticketPrice == null ? '' : String(item.ticketPrice),
        refPriceText: item.refPriceText, refDepositText: item.refDepositText, hasRefDeposit: Number(item.deposit) > 0 },
      stockMode: resume ? resume.stockMode : e.currentTarget.dataset.mode === 'check' ? 'check' : 'in', stockInput: resume ? resume.stockInput : '',
      stockCostInput: resume ? resume.stockCostInput : '',
      stockAfterText: '', stockConfirmPending: false, inboundError: '', inboundRecovery: null,
      inventoryDraftAvailable: false, inventoryDraftName: ''
    }, () => this.refreshStockPreview())
    try { this.syncInboundRecovery() } catch (_) { /* 原入库仍按原编号恢复，不改用当前输入。 */ }
    this.layoutProductEditor()
    this.loadRecentSkuCost(item.id, owner, 'stock', this._productSettingEpoch)
    if (resume) this._closedInventoryDraft = null
  },

  closeInventory() {
    if (!this.data.showInventory) return
    this._stockSource = null
    const item = (this.data.list || []).find(row => Number(row.id) === Number(this.data.setting.id))
    const hasDraft = String(this.data.stockInput || '').trim() !== '' || String(this.data.stockCostInput == null ? '' : this.data.stockCostInput).trim() !== '' || this.data.stockMode !== 'in'
    if (hasDraft && item) {
      this._closedInventoryDraft = { session: this._productSettingOwner || productSession(), item: productCopy(item),
        stockMode: this.data.stockMode, stockInput: this.data.stockInput, stockCostInput: this.data.stockCostInput }
      const drafts = this._inventoryDrafts || (this._inventoryDrafts = new Map())
      drafts.set(this._closedInventoryDraft.session.key + ':' + Number(item.id), this._closedInventoryDraft)
    } else {
      this._closedInventoryDraft = null
      if (item && this._inventoryDrafts) this._inventoryDrafts.delete(productSession().key + ':' + Number(item.id))
    }
    this._productSettingClosed = true
    if (!this.productWriteLocked()) this._productSettingEpoch = (this._productSettingEpoch || 0) + 1
    this._productKeyboardHeight = 0
    if (this._productKeyboardBlurTimer) { clearTimeout(this._productKeyboardBlurTimer); this._productKeyboardBlurTimer = null }
    if (typeof wx.hideKeyboard === 'function') wx.hideKeyboard()
    this.setData({ showInventory: false, inventoryDraftAvailable: !!this._closedInventoryDraft,
      inventoryDraftName: this._closedInventoryDraft ? (this._closedInventoryDraft.item.displayName || this._closedInventoryDraft.item.name || '商品') : '',
      stockConfirmPending: false, stockAfterText: '' })
  },

  onProductInventoryBeforeLeave() { this.closeInventory() },

  onProductPanelAfterLeave() {
    const target = this._stockReturnAfterClose
    this._stockReturnAfterClose = null
    if (!target || !sameProductSession(target.session) || this._productHidden || this._productDestroyed) return
    const pages = getCurrentPages()
    if (pages[pages.length - 1] === this && pages[pages.length - 2] === target.source
      && String(target.source.data.orderId) === String(target.orderId)) wx.navigateBack({ delta: 1 })
  },

  // One native host routes Back/overlay to its currently visible task, including native
  // Back during a write (which retains the original operation proof in the close handler).
  onProductPanelBeforeLeave() {
    if (this.data.archivePhoto) this.closeArchivePhotos()
    else if (this.data.showPresetPicker) this.closePresetPicker()
    else if (this.data.quickPrice) {
      if (this.data.quickPriceSaving) this._quickPriceClosedDuringSave = this._quickPriceOwner
      this.closeQuickPrice()
    }
    else if (this.data.showRecords) this.closeRecords()
    else if (this.data.showInventory) this.onProductInventoryBeforeLeave()
    else this.onProductEditorBeforeLeave()
  },

  closeProductPanel() {
    if (this.data.archivePhoto) return this.closeArchivePhotos()
    if (this.productWriteLocked()) return
    if (this.data.showPresetPicker) this.closePresetPicker()
    else if (this.data.quickPrice) this.closeQuickPrice()
    else if (this.data.showRecords) this.closeRecords()
    else if (this.data.showInventory) this.closeInventory()
    else this.closeEdit()
  },

  onResumeInventoryDraft() {
    const draft = this._closedInventoryDraft
    if (!draft || !sameProductSession(draft.session)) { this.onDiscardInventoryDraft(); return }
    return this.onOpenInventory({ currentTarget: { dataset: { item: draft.item } } })
  },

  onDiscardInventoryDraft() {
    const draft = this._closedInventoryDraft
    if (draft && this._inventoryDrafts) this._inventoryDrafts.delete(draft.session.key + ':' + Number(draft.item.id))
    this._closedInventoryDraft = null
    this.setData({ inventoryDraftAvailable: false, inventoryDraftName: '', stockInput: '', stockCostInput: '', stockMode: 'in', stockAfterText: '' })
  },

  closeSetting() {
    if (this.productWriteLocked()) return
    if (this.data.showEdit) return this.closeEdit()
    this._productSettingEpoch = (this._productSettingEpoch || 0) + 1
    this._productSettingClosed = true
    this._productKeyboardHeight = 0
    if (typeof wx.hideKeyboard === 'function') wx.hideKeyboard()
    this.setData({ showSetting: false })
  },

  onInactiveProductRecords(e) {
    const item = e.currentTarget.dataset.item
    if (!item || Number(item.ownerStationId) !== Number((getApp().globalData.userInfo || {}).stationId)) return
    this.setData({recordsProductId:item.id,recordsFilterName:item.name || item.displayName,recordsLimit:50,showRecords:true})
    this.loadRecords()
  },
  onRestoreProduct(e) {
    if (this.productWriteLocked()) return
    if (this.data.cardMenuId != null) this.onCloseProductCardMore()
    const item=e.currentTarget.dataset.item, owner=productSession()
    if (!item || ![0,2].includes(item.status) || Number(item.ownerStationId)!==Number((getApp().globalData.userInfo||{}).stationId)) return
    showBusinessModal({title:'恢复本站商品',content:'恢复后仍为未上架；库存和历史记录保留。请核对商品资料后再决定上架。',confirmText:'恢复',confirmColor:'#1264D6',success:async r=>{
      if (!r.confirm || !sameProductSession(owner) || this.productWriteLocked()) return
      const flight=this._productSaveFlight={};this.setData({saving:true})
      try { await updateMyProduct(item.id,{status:1,enabled:0})
        if (!sameProductSession(owner) || this._productDestroyed) return
        await this.loadData()
        if (!sameProductSession(owner) || this._productDestroyed) return
        const actual=!this.data.loadError && this.data.list.find(i=>Number(i.id)===Number(item.id))
        if(!actual || actual.status!==1 || actual.enabled!==0)throw Error('恢复结果尚未核实，请重新读取商品')
        wx.showToast({title:'已恢复，尚未上架',icon:'success'})
      } catch(error) {if(sameProductSession(owner))wx.showToast({title:error.message||'恢复结果待核实，请重新读取商品',icon:'none'})}
      finally {if(this._productSaveFlight===flight){this._productSaveFlight=null;if(!this._productDestroyed)this.setData({saving:false})}}
    }})
  },
  onChooseReportProduct() {
    if (this.productWriteLocked()) return
    const owner=productSession(), station=(getApp().globalData.userInfo||{}).stationId
    const rows=(this.data.list||[]).filter(i=>Number(i.ownerStationId)===Number(station)&&i.status!==0&&i.status!==2)
    if(!rows.length){wx.showToast({title:'暂无可上报的本站商品',icon:'none'});return}
    wx.showActionSheet({itemList:rows.map(i=>i.name||i.displayName||('商品 #'+i.id)),success:r=>{
      if(!sameProductSession(owner)||!rows[r.tapIndex])return
      this.onSubmitToPlatform({currentTarget:{dataset:{item:rows[r.tapIndex]}}})
    }})
  },
  onDismissPriceWarnings() { this.setData({warningsInline:[]}) },

  onRequestRemoveProduct(e) {
    if (this.productWriteLocked()) return
    if (this.data.cardMenuId != null) this.onCloseProductCardMore()
    const item = e.currentTarget.dataset.item
    const stationId = (getApp().globalData.userInfo || {}).stationId
    if (!item || !item.selected || item.ownerStationId && [0,2].includes(item.status) || item.ownerStationId && Number(item.ownerStationId) !== Number(stationId)) return
    // 2026-10-26: the old one-item "more" menu only added a tap. Keep the original
    // source-specific confirmation, session checks and inventory rules unchanged.
    if (item.ownerStationId) this.onDeactivate(e)
    else this.onRemoveProduct(e)
  },

  onSettingShelfChange(e) {
    if (this.productWriteLocked()) return
    this.setData({ 'setting.enabled': e.detail.value })
  },

  onSettingTicketChange(e) {
    if (this.productWriteLocked()) return
    this.setData({ 'setting.ticketEnabled': e.detail.value })
  },

  /* ==================== 水票档位（商品上架时的「基本」定义）====================
   * 口径：上架一个商品时，水票这块的**基本**内容就应该在这里配完 ——
   *   ① 推出水票开关（上面已有）② 散买单张价（ticketPrice）③ 档位（10 张 / 20 张 / 100 张各多少钱）。
   * 更丰富的设置（档位标题、排序、单独上下架某档）在独立模块「水票档位」里，这里只放基本档位 + 一个入口。
   *
   * ⚠️ **没挂档位的商品，客户只能按单张价散买** —— 这就是"水票还在按张卖"的直接原因，
   *    所以这块必须有一句明示，而不是让站长以为打开开关就自动有了档位。
   * ⚠️ 金额一律发服务端算：unitPrice 由后端用 price/qty 推导，前端不传、也不显示自己算的均价
   *    （档位均价是水票批次的快照值，前端算会与快照不一致）。
   */
  async loadPkgRows(productId, { reconcile = false } = {}) {
    if (!productId) return
    const owner = productSession(), epoch = this._productEditEpoch || 0
    const seq = this._pkgSeq = (this._pkgSeq || 0) + 1
    const current = () => seq === this._pkgSeq && sameProductSession(owner) && !this._productHidden && !this._productDestroyed
      && epoch === (this._productEditEpoch || 0) && String(this.data.pkgProductId) === String(productId)
    this.setData({ pkgLoading: true, pkgReady: false, pkgError: '', pkgProductId: productId })
    try {
      const res = await get(PKG_MANAGE + '?productId=' + productId)
      if (!current()) return
      if (!Array.isArray(res.data)) throw new Error('档位数据未读取')
      const fresh = res.data.map(packageRow)
      let rows = fresh
      if (reconcile) {
        const drafts = productCopy(this.data.pkgRows || [])
        const changed = drafts.some(packageChanged)
        const remoteChanged = String(this._pkgBaselineProductId) !== String(productId)
          || packageListKey(this._pkgBaselineRows || []) !== packageListKey(fresh)
        if (changed && remoteChanged) {
          this.setData({ pkgError: '档位已有新版本，请选择如何处理本页档位修改；商品资料草稿保持不变。' })
          const useFresh = await new Promise(resolve => {
            let settled = false
            const finish = value => { if (settled) return; settled = true; if (this._pkgReturnCancel === cancel) this._pkgReturnCancel = null; resolve(value) }
            const cancel = () => finish(null)
            this._pkgReturnCancel = cancel
            try { showBusinessModal({ title: '核对水票档位',
              content: '其他页面已更新档位，本页也有未保存的档位修改。使用新档会替换本页档位草稿；保留修改将在下次保存时提交这些修改。两种选择都保留商品资料草稿。',
              confirmText: '使用新档', cancelText: '保留修改', confirmColor: '#1264D6', cancelColor: '#637083',
              success: answer => finish(!!answer.confirm), fail: cancel }) } catch (_) { cancel() }
          })
          if (!current() || useFresh === null) return
          rows = useFresh ? fresh : rebasePackageDrafts(drafts, fresh)
        } else if (changed) rows = rebasePackageDrafts(drafts, fresh)
      }
      this._pkgBaselineRows = productCopy(fresh)
      this._pkgBaselineProductId = String(productId)
      // 2026-10-26: expose existing retail configuration as a one-ticket tier. This is
      // only a draft until the user saves; no read performs a migration or deletion.
      const retail = this.data.editForm.ticketPrice
      if (!reconcile && exactNumber(retail) > 0 && !rows.some(row => Number(row.qty) === 1)) rows.unshift({ key: 'legacy-retail', id: null, qty: '1', price: String(retail), legacyRetail: true, deleted: false })
      this.setData({ pkgRows: rows.length ? rows : [initialPackageDraft()], pkgReady: true, pkgError: '' })
    } catch (err) {
      // 2026-10-22：原配置未核实时不能把空表当作原价目表；保留草稿，先重读再修改档位。
      if (!current()) return
      console.warn('[ticket-packages] load failed:', err && err.message)
      this.setData({ pkgError: '水票档位尚未读取，请先重读原配置，草稿保持不变' })
    } finally {
      if (current()) this.setData({ pkgLoading: false })
    }
  },

  onRetryPkgRows() { if (!this.data.pkgLoading) return this.loadPkgRows(this.data.pkgProductId, { reconcile: true }) },

  onPkgPriceInput(e) {
    if (this.productWriteLocked() || this.data.showEdit && this.data.productCreationPending) return
    const idx = e.currentTarget.dataset.index
    this.setData({ ['pkgRows[' + idx + '].price']: e.detail.value, ['pkgRows[' + idx + '].touched']: true, pkgValidationError: '' })
  },

  onPkgQtyInput(e) {
    if (this.productWriteLocked() || this.data.showEdit && this.data.productCreationPending) return
    const idx = e.currentTarget.dataset.index
    this.setData({ ['pkgRows[' + idx + '].qty']: e.detail.value, ['pkgRows[' + idx + '].touched']: true, pkgValidationError: '' })
  },

  onPkgShelfChange(e) {
    if (this.productWriteLocked() || this.data.showEdit && this.data.productCreationPending) return
    const idx = e.currentTarget.dataset.index
    this.setData({ ['pkgRows[' + idx + '].onShelf']: e.detail.value, ['pkgRows[' + idx + '].touched']: true })
  },

  /** 加一档：默认按常见档位递推（10 / 20 / 100），已存在的就不重复加 */
  onAddPkgRow() {
    if (this.productWriteLocked() || this.data.showEdit && this.data.productCreationPending) return
    const rows = this.data.pkgRows.slice()
    const used = rows.filter(r => !r.deleted).map(r => String(r.qty))
    const preset = [10, 20, 100].find(q => !used.includes(String(q))) || ''
    rows.push({ key: 'n' + Date.now() + rows.length, id: null, qty: preset, price: '', deleted: false })
    this.setData({ pkgRows: rows, pkgValidationError: '' })
  },

  /** 已存在的档位只标记删除（保存时才真删，再点一次可撤销）；没保存过的新行直接移除。 */
  onRemovePkgRow(e) {
    if (this.productWriteLocked() || this.data.showEdit && this.data.productCreationPending) return
    const idx = e.currentTarget.dataset.index
    const rows = this.data.pkgRows.slice()
    const row = rows[idx]
    if (!row) return
    if (row.legacyRetail) this.setData({ 'editForm.ticketPrice': '0', 'setting.ticketPrice': '0' })
    if (row.id) {
      row.deleted = !row.deleted
    } else {
      rows.splice(idx, 1)
    }
    this.setData({ pkgRows: rows, pkgValidationError: '' })
  },

  onOpenGroupPromotions(e) {
    const draft = this.data.quickPrice, actor = groupEntry.merchant()
    if (!actor || this._groupNavPending || this._productDestroyed || this._productHidden || this.productWriteLocked() || this.data.posterLoading) return
    const { id, source } = e.currentTarget.dataset
    if (source !== 'price' && (draft || id)) return
    let token = '', groupId = ''
    if (source === 'price') {
      if (!draft || draft.dirty || draft.checkValue !== null || !sameProductSession(this._quickPriceOwner)) return
      const row = this.data.list.find(p => groupEntry.sameId(p.id, draft.id))
      if (!row || !groupEntry.belongs(row, actor.station) || !groupEntry.validCategory(Number(row.category)) ||
          Number(row.category) !== Number(draft.category)) return
      if (id) {
        if (!groupEntry.sameId(id, draft.groupId) || !groupEntry.sameId(id, row.promotionGroupId)) return
        groupId = draft.groupId
      } else {
        token = groupEntry.offerEntry(actor, row, Number(draft.category))
        if (!token) return
      }
    }
    // 2026-11-20: an ungrouped SKU used to land in a general list and lose its identity. The
    // destination consumes this one-shot intent only after verifying today's station and eligibility.
    const catalogToken = !draft && !this.data.loadError ? groupEntry.offerCatalog(actor, this._promoInventory) : ''
    const url = '/pages/station-mgmt/promotion-groups/index' + (groupId ? '?groupId=' + encodeURIComponent(groupId) :
      token ? '?entry=' + encodeURIComponent(token) : catalogToken ? '?catalog=' + encodeURIComponent(catalogToken) : '')
    this._groupNavPending = true
    this.setData({ groupNavPending: true })
    wx.navigateTo({ url,
      success: () => { if (draft && this.data.quickPrice === draft && groupEntry.sameMerchant(actor, groupEntry.merchant())) this.closeQuickPrice() },
      fail: () => {
        if (token) groupEntry.releaseEntry(token)
        if (catalogToken) groupEntry.releaseCatalog(catalogToken)
        if (groupEntry.sameMerchant(actor, groupEntry.merchant())) {
          wx.showToast({ title: '混款促销未打开，请重试', icon: 'none' })
        }
      },
      complete: () => {
        this._groupNavPending = false
        if (!this._productDestroyed) this.setData({ groupNavPending: false })
      } })
  },

  onOpenTicketPackages() {
    // 2026-10-06：从商品设置进入曾丢失当前商品，必须沿用这一份设置上下文。
    const id = this.data.setting && this.data.setting.id
    if (this.productWriteLocked() || this._ticketPackageVisit) return
    this._ticketPackageVisit = id ? String(id) : null
    wx.navigateTo({ url: '/pages/station-mgmt/ticket-packages/index' + (id ? '?productId=' + encodeURIComponent(id) : ''),
      fail: () => { this._ticketPackageVisit = null } })
  },

  /** 把档位行落库：合法行走 upsert；仅明确标记删除的已有档位走 DELETE。 */
  async savePkgRows(productId, snapshot, current = () => true, progress, startIndex = 0) {
    const rows = productCopy(snapshot || this.data.pkgRows || [])
    const validationError = ticketPackageValidationError(rows, startIndex)
    if (validationError) throw new Error(validationError)
    for (let index = startIndex; index < rows.length; index++) {
      if (!current()) throw saveScopeError()
      const r = rows[index]
      if (untouchedPackageDraft(r)) { if (progress) progress(index + 1); continue }
      if (r.id && r.deleted) {
        await del(PKG + '/' + r.id)
        if (!current()) throw saveScopeError()
        if (progress) progress(index + 1)
        continue
      }
      // 2026-10-26：未修改的持久档位曾被重写，覆盖子页新票价并清空名称/排序。
      if (r.id && !packageChanged(r)) { if (progress) progress(index + 1); continue }
      if (!r.deleted && (r.id || String(r.qty == null ? '' : r.qty).trim() || String(r.price == null ? '' : r.price).trim())) {
        const body = { productId, qty: exactNumber(r.qty), price: exactNumber(r.price) }
        if (r.id) body.id = r.id
        if (typeof r.onShelf === 'boolean') body.status = r.onShelf ? 1 : 0
        if (r.original || Object.prototype.hasOwnProperty.call(r, 'title')) body.title = r.title == null ? null : r.title
        if (r.original || Object.prototype.hasOwnProperty.call(r, 'sort')) body.sort = r.sort == null ? 0 : r.sort
        await post(PKG, body)
        if (!current()) throw saveScopeError()
      }
      if (progress) progress(index + 1)
    }
  },

  onSettingPriorityChange(e) {
    if (this.productWriteLocked()) return
    this.setData({ 'setting.priorityDisplay': e.detail.value })
  },

  onSettingFieldInput(e) {
    if (this.productWriteLocked()) return
    const field = e.currentTarget.dataset.field
    this.setData({ ['setting.' + field]: e.detail.value })
  },

  /* ==================== 库存：入库 / 盘点（P0 合并交互）====================
   * 原实现是两个按钮共用一个输入框，语义全靠按钮区分：点错"盘点为"就把库存**覆盖**成输入值。
   * 现在改成显式模式切换 + 实时预览"变更后库存 N"，盘点在提交前还要二次确认。
   */

  onStockModeChange(e) {
    if (this.productWriteLocked() || !this.data.showInventory) return
    const mode = e.currentTarget.dataset.mode
    if (!['in', 'check', 'loss'].includes(mode)) return
    if (this.data.inboundRecovery && mode !== 'in') {
      wx.showToast({ title: '请先继续原入库核实', icon: 'none' }); return
    }
    this.setData({ stockMode: mode }, () => this.refreshStockPreview())
  },

  onStockInput(e) {
    if (this.productWriteLocked() || !this.data.showInventory) return
    this.setData({ stockInput: e.detail.value }, () => this.refreshStockPreview())
  },

  onStockAddQuantity(e) {
    const step=Number(e.currentTarget.dataset.step), {setting,stockInput}=this.data;
    if(!this.data.showInventory||this.data.stockMode!=='in'||this.data.inboundRecovery||this.data.stockConfirmPending||this.productWriteLocked()||![10,20,50,100].includes(step))return
    const prev=blankNumber(stockInput)?0:stockQuantity(stockInput), current=stockQuantity(setting.quantity)
    if(prev===null||current===null||prev+step+current>2147483647)return
    this.setData({stockInput:String(prev+step)},()=>this.refreshStockPreview())
  },
  inventoryOperationProof() {
    return { session: this._productSettingOwner || productSession(), epoch: this._productSettingEpoch || 0,
      productId: Number(this.data.setting && this.data.setting.id) }
  },

  inventoryOperationCurrent(proof, requireOpen = true) {
    return !!proof && Number.isSafeInteger(proof.productId) && proof.productId > 0
      && sameProductSession(proof.session) && getApp().canAccessStationBusiness()
      && !this._productHidden && !this._productDestroyed
      && proof.epoch === (this._productSettingEpoch || 0)
      && Number(this.data.setting && this.data.setting.id) === proof.productId
      && (!requireOpen || this.data.showInventory && !this._productSettingClosed)
  },

  clearStockConfirmation() {
    this._stockConfirmPending = false
    if (!this._productDestroyed) this.setData({ stockConfirmPending: false })
  },

  /** 实时算出"提交后库存会变成几"，让站长在点按钮之前就看到结果 */
  refreshStockPreview() {
    const {stockMode,stockInput,stockCostInput,setting}=this.data
    const n=stockQuantity(stockInput), total=exactNumber(stockCostInput), reserved=setting.stockView?.reserved
    const tooLow=stockMode==='check' && n!==null && Number.isSafeInteger(reserved) && n<reserved
    const tooHigh=n!==null && (stockMode==='in' ? n+(stockQuantity(setting.quantity)||0) : n)>2147483647
    this.setData({stockPreviewError:tooLow?'实盘数量低于已知的订单预留，请改用短缺 / 报损。':tooHigh?'数量超出允许范围。':'', stockUnitCost:stockMode==='in'&&n>0&&total!==null&&total>=0?(total/n).toFixed(2):''})
    if (this.data.stockMode === 'in' && this.data.inboundRecovery) {
      const intent = this.data.inboundRecovery
      this.setData({ stockAfterText: '继续原入库 ' + intent.quantity + ' 件；不会使用当前输入' })
      return
    }
    const qty = exactNumber(this.data.stockInput)
    const current = stockQuantity(this.data.setting.quantity)
    if (current === null || qty === null || !Number.isSafeInteger(qty) || qty < 0) {
      this.setData({ stockAfterText: '' })
      return
    }
    const after = this.data.stockMode === 'in' ? current + qty : qty
    if (!Number.isSafeInteger(after)) { this.setData({ stockAfterText: '' }); return }
    const delta = after - current
    const label = this.data.stockMode === 'in' ? '入库后 ' : this.data.stockMode === 'loss' ? '报损登记后 ' : '盘点校正后 '
    // 图条共用同一尺度，仅比较本次录入前后的实物库存；预留量不在目录快照中。
    const scale = Math.max(current, after, 1)
    this.setData({ stockBeforePercent: Math.round(current / scale * 100), stockAfterPercent: Math.round(after / scale * 100),
      stockAfterNumber: after, stockDeltaText: (delta > 0 ? '+' : '') + delta + ' 件', stockAfterText: label + after + ' 件（' + (delta < 0 ? '少 ' + (-delta) : delta > 0 ? '多 ' + delta : '无变化') + (delta === 0 ? '' : ' 件') + '）' })
  },

  /** 一个按钮走两种模式：入库直接提交，盘点先确认再提交 */
  onSubmitStock() {
    if (this.productWriteLocked() || !this.data.showInventory || this._stockConfirmPending) return
    const { stockMode, stockInput, setting } = this.data
    if (this.data.inboundRecovery && stockMode !== 'in') {
      wx.showToast({ title: '请先继续原入库核实', icon: 'none' }); return
    }
    if (stockMode === 'in') {
      try { if (inboundIntent.read(this.inboundActor(), setting.id)) return this.doInbound() }
      catch (error) { this.setData({ inboundError: error.message }); return }
    }
    if (stockQuantity(setting.quantity) === null) {
      wx.showToast({ title: '库存尚未读取，请重新核实', icon: 'none' }); return
    }
    const qty = exactNumber(stockInput)
    if (qty === null || !Number.isSafeInteger(qty) || qty < 0 || (stockMode === 'in' && qty <= 0)) {
      wx.showToast({ title: stockMode === 'in' ? '请输入入库数量' : '请输入实际数量', icon: 'none' })
      return
    }
    const reserved=setting.stockView?.reserved
    if((stockMode==='in'?qty+setting.quantity:qty)>2147483647 || stockMode==='check'&&Number.isSafeInteger(reserved)&&qty<reserved){this.refreshStockPreview();return}
    if (stockMode === 'in') {
      return this.doInbound(qty)
    }
    if (stockMode === 'loss') {
      if (qty >= (setting.quantity || 0)) { wx.showToast({ title: '剩余数量须少于当前库存', icon: 'none' }); return }
      const proof = this.inventoryOperationProof()
      this._stockConfirmPending = true
      this.setData({ stockConfirmPending: true })
      // 2026-10-26：原按钮6字超过原生弹窗限制；缩短按钮，影响说明保留在标题和正文。
      showBusinessModal({ confirmColor: '#A83B32', cancelColor: '#637083',  confirmText: '确认报损', cancelText: '返回修改', title: '确认登记短缺 / 报损', editable: true, placeholderText: '短缺原因及依据（必填）',
        content: '实物数量将从 ' + setting.quantity + ' 件调整为 ' + qty + ' 件。系统会按订单需要顺序减少订单预留并提示受影响订单；请在业务待办中跟进补货、协商延期或取消退款。确认后会保留短缺原因、库存流水和审计记录。',
        success: res => {
          this.clearStockConfirmation()
          if (!res.confirm || !this.inventoryOperationCurrent(proof)) return
          if (!String(res.content || '').trim()) { wx.showToast({ title: '请填写短缺原因及依据', icon: 'none' }); return }
          return this.doRecordStockLoss(qty, res.content, proof)
        }, fail: () => this.clearStockConfirmation() })
      return
    }
    const after = qty
    const proof = this.inventoryOperationProof()
    this._stockConfirmPending = true
    this.setData({ stockConfirmPending: true })
    showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
      title: '确认盘点校正',
      content: '「' + setting.name + '」实物总数将从 ' + (setting.quantity || 0) + ' 件校正为 ' + after + ' 件，并记录数量差额；低于订单预留量时无法校正。',
      confirmText: '确认校正',
      success: (res) => {
        this.clearStockConfirmation()
        if (res.confirm && this.inventoryOperationCurrent(proof)) this.doStockCheck(after, proof)
      }, fail: () => this.clearStockConfirmation()
    })
  },

  async doRecordStockLoss(targetQuantity, note, proof = this.inventoryOperationProof()) {
    if (this.productWriteLocked() || !this.inventoryOperationCurrent(proof)) return
    const setting = productCopy(this.data.setting || {}), flight = this._stockOperationFlight = {}
    this.setData({ stockOperationBusy: true, inboundError: '' })
    try {
      const result = await businessRules.recordLoss(setting.id, { targetQuantity, expectedQuantity: setting.quantity, note })
      if (!this.inventoryOperationCurrent(proof, false)) return
      this.setData({ stockInput: '', stockCostInput: '', stockAfterText: '', 'setting.quantity': targetQuantity })
      if (this._inventoryDrafts) this._inventoryDrafts.delete(productSession().key + ':' + Number(setting.id))
      this._closedInventoryDraft = null
      this.setData({ inventoryDraftAvailable: false, inventoryDraftName: '' })
      this.loadData()
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083', confirmText: '知道了', title: '商品短缺已登记',
        content: '受影响订单 ' + ((result && result.data && result.data.affectedOrders) || []).length + ' 条；请到业务待办查看缺货订单。', showCancel: false })
    } catch (err) {
      if (this.inventoryOperationCurrent(proof, false)) wx.showToast({ title: err.message || '登记未成功', icon: 'none' })
    } finally {
      if (this._stockOperationFlight === flight) {
        this._stockOperationFlight = null
        if (!this._productDestroyed) this.setData({ stockOperationBusy: false })
      }
    }
  },

  /** 入库：在现有库存上加（写 INBOUND 流水） */
  onStockCostInput(e) { if (!this.productWriteLocked() && !this.data.inboundRecovery) this.setData({ stockCostInput: e.detail.value },()=>{if(this.data.showInventory)this.refreshStockPreview()}) },

  inboundActor() {
    const app = getApp(), g = app.globalData || {}, u = g.userInfo || {}
    if (!g.isLogin || !productIdOf(u.staffId) || !productIdOf(u.stationId) || !app.canAccessStationBusiness()
      || !['STATION_MANAGER', 'manager', 'MANAGER'].includes(u.role)
      || this.data.stationId && Number(this.data.stationId) !== Number(u.stationId)) throw Error('身份或水站已变化，请重新进入商品页核对原入库')
    return u.staffId + ':' + u.stationId
  },

  syncInboundRecovery() {
    try {
      const id = this.data.setting && this.data.setting.id
      const intent = id ? inboundIntent.read(this.inboundActor(), id) : null
      this.setData({ inboundRecovery: intent ? { productId: intent.items[0].productId,
        quantity: intent.items[0].quantity, costText: intent.items[0].costAmount == null ? '未记录成本' : '总成本 ¥' + intent.items[0].costAmount, clientRequestId: intent.clientRequestId } : null,
        ...(intent && this.data.showInventory ? { stockMode: 'in' } : {}) }, () => this.refreshStockPreview())
      return intent
    } catch (error) { this.setData({ inboundRecovery: null, inboundError: error.message }); throw error }
  },

  onContinueOriginalInbound() { if (this.data.showInventory) return this.doInbound() },

  async readFirstListingRow(id, current) {
    const catalog = await getCatalog()
    if (!current()) throw saveScopeError()
    const row = catalog && catalog.code === 0 && Array.isArray(catalog.data)
      && catalog.data.find(item => Number(item.id) === Number(id))
    if (!row || !row.selected || row.ownerStationId || row.status !== 1 || stockQuantity(row.quantity) === null)
      throw Error('当前商品或实物库存暂未核实，请返回目录重新读取。')
    return row
  },

  async onRefreshInitialStock() {
    if (!this.data.showEdit || !this.data.firstListing || this.productWriteLocked()) return
    const proof = this.productSaveProof('setting', this.data.setting.id), route = firstListingRoute()
    const current = () => this.productSaveCurrent(proof) && this.data.showEdit && !this._productSettingClosed && route === firstListingRoute()
    if (!current()) return
    const flight = this._inboundFlight = {}
    this.setData({ inboundBusy: true, inboundError: '' })
    try {
      const row = await this.readFirstListingRow(proof.targetId, current)
      if (!firstListingOf(row)) throw Error('商品设置已有变化，请重新读取目录。')
      this.setData({ 'setting.quantity': stockQuantity(row.quantity) })
      this.syncInboundRecovery()
    } catch (err) {
      if (current()) this.setData({ inboundError: err.message || '库存暂未核实，请重试。' })
    } finally {
      if (this._inboundFlight === flight) {
        this._inboundFlight = null
        if (!this._productDestroyed) this.setData({ inboundBusy: false })
      }
    }
  },

  onInitialStockInput(e) {
    if (this.data.showEdit && this.data.firstListing && !this.productWriteLocked() && !this.data.inboundRecovery)
      this.setData({ stockInput: e.detail.value, inboundError: '' })
  },

  onRecordInitialStock() {
    if (!this.data.showEdit || !this.data.showSetting || !this.data.firstListing || this.productWriteLocked()) return
    const input = String(this.data.stockInput == null ? '' : this.data.stockInput).trim()
    let original
    try { original = this.syncInboundRecovery() } catch (_) { return }
    if (!original && !(/^[1-9]\d{0,9}$/.test(input) && Number(input) <= 2147483647)) {
      this.setData({ inboundError: '请按实物填写大于 0 的整数。' })
      return
    }
    return this.doInbound(original ? undefined : Number(input), true)
  },

  async doInbound(qty, firstListing = false) {
    if (this.productWriteLocked() || this._productSettingClosed || this._productHidden || this._productDestroyed) return
    const s = productCopy(this.data.setting || {}), session = this._productSettingOwner || productSession(), epoch = this._productSettingEpoch || 0
    const route = firstListing ? firstListingRoute() : null
    const current = () => sameProductSession(session) && getApp().canAccessStationBusiness() && !this._productHidden && !this._productDestroyed
      && epoch === (this._productSettingEpoch || 0) && Number(this.data.setting.id) === Number(s.id) && this.data.stockMode === 'in'
      && (!firstListing || this.data.showEdit && this.data.showSetting && this.data.firstListing
        && !this._productSettingClosed && route === firstListingRoute())
    const flight = this._inboundFlight = {}
    this.setData({ inboundBusy: true, inboundError: '' })
    let intent, applied = false
    try {
      if (!current()) return
      const actor = this.inboundActor(), original = inboundIntent.read(actor, s.id)
      if (firstListing) {
        const row = await this.readFirstListingRow(s.id, current)
        if (!firstListingOf(row)) throw Error('商品设置已有变化，请返回目录重新核对。')
        const actual = stockQuantity(row.quantity)
        this.setData({ 'setting.quantity': actual })
        if (!original && actual > 0) {
          this.setData({ firstListingNotice: '已有实物库存，不需要重复登记。', stockInput: '', stockCostInput: '' })
          return
        }
        if (!original && this.data.firstListingStockSaved) throw Error('原入库已登记，当前库存变化请到「补货 / 盘点」核对。')
      }
      intent = original || inboundIntent.prepare(actor, [{ productId: Number(s.id), quantity: qty, ...(String(this.data.stockCostInput == null ? '' : this.data.stockCostInput).trim() === '' ? {} : { costAmount: String(this.data.stockCostInput).trim() }) }])
      this.syncInboundRecovery()
      if (original) {
        const confirmed = await new Promise(resolve => {
          flight.cancelConfirmation = () => resolve(false)
          showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  title: '继续原入库', confirmText: '继续入库', cancelText: '暂不继续',
            content: '商品 #' + intent.items[0].productId + '，原入库数量 ' + intent.items[0].quantity + ' 件，' + (intent.items[0].costAmount == null ? '未记录成本' : '总成本 ¥' + intent.items[0].costAmount) + '。\n继续会沿用原编号核实或执行这笔入库，不会使用当前新输入数量，也不会重复增加已完成的原入库。',
            success: result => resolve(!!result.confirm), fail: () => resolve(false) })
        })
        delete flight.cancelConfirmation
        if (!confirmed) return
      }
      if (!current()) throw saveScopeError()
      const body = inboundIntent.payload(intent)
      const result = await inboundProducts(intent.stationId, body.items, body.clientRequestId)
      if (!current()) return
      if (!inboundIntent.acceptsReceipt(intent, result)) throw Object.assign(Error('入库结果暂未查到，请继续原入库，勿重复登记'), { malformedResponse: true })
      applied = true
      if (firstListing) {
        // Keep the same request ID until we have both its receipt and a fresh quantity.
        // Reopening after an interruption reuses the existing inventory recovery record.
        const row = await this.readFirstListingRow(s.id, current)
        const actual = stockQuantity(row.quantity)
        this.setData({ 'setting.quantity': actual, firstListingStockSaved: true,
          firstListingNotice: '原入库已确认。' })
        if (!firstListingOf(row)) throw Error('商品设置已有变化，请返回目录核对。')
        if (!(actual > 0)) throw Error('当前无实物库存，请先在「补货 / 盘点」核对。')
      }
      inboundIntent.clear(intent)
      if (this._inventoryDrafts) this._inventoryDrafts.delete(productSession().key + ':' + Number(s.id))
      this._closedInventoryDraft = null
      this.syncInboundRecovery()
      if (firstListing) {
        this.setData({ stockInput: '', stockCostInput: '', inboundError: '',
          firstListingNotice: '已登记 ' + intent.items[0].quantity + ' 件，商品仍未上架。' })
        return
      }
      this.setData({ stockInput: '', stockCostInput: '', stockAfterText: '', 'setting.quantity': null })
      await this.loadData()
      if (!current()) return
      const item = !this.data.loadError && this.data.list.find(row => Number(row.id) === Number(s.id))
      const actual = item && exactNumber(item.quantity)
      if (Number.isSafeInteger(actual) && actual >= 0) this.setData({ 'setting.quantity': actual, 'setting.stockView': stockView(item), lastStockUpdatedId:Number(s.id) })
      else this.setData({ inboundError: '原入库已确认，当前库存尚未重新读取，请重新加载商品核对。' })
      wx.showToast({ title: '原入库 ' + intent.items[0].quantity + ' 件已确认', icon: 'success' })
      const target = this._stockSource
      if (target && target.source && target.orderId && target.id === Number(s.id) && this.data.showInventory) {
        this._stockReturnAfterClose = target
        this.closeInventory()
      } else if (Number.isSafeInteger(actual) && actual >= 0 && this.data.showInventory) this.closeInventory()
    } catch (err) {
      if (current()) {
        try { this.syncInboundRecovery() } catch (_) { /* 保留读取失败的阻断提示。 */ }
        const message = applied ? '原入库已确认，记录清理仍待核实。' + err.message
          : intent ? (saveOutcomeUnknown(err) ? '原入库结果待核实。' : '原入库未完成。') + (err.message || '') + ' 原编号和数量保留，请继续原入库核实，勿另记新数量。'
            : err.message || '原入库记录未能保存，尚未提交'
        this.setData({ inboundError: message })
        wx.showToast({ title: message, icon: 'none' })
      }
    } finally {
      if (this._inboundFlight === flight) { this._inboundFlight = null; if (!this._productDestroyed) this.setData({ inboundBusy: false }) }
      if (current() && !this.data.showEdit && this._closedProductEditor) this.rememberProductImageDraft()
    }
  },

  /** 盘点：把库存设成目标值（写 ADJUST 流水） */
  async doStockCheck(target, proof = this.inventoryOperationProof()) {
    if (this.productWriteLocked() || !this.inventoryOperationCurrent(proof)) return
    const s = productCopy(this.data.setting || {}), flight = this._stockOperationFlight = {}
    this.setData({ stockOperationBusy: true, inboundError: '' })
    try {
      await setCatalogStock(s.id, target, '商品页核对库存')
      if (!this.inventoryOperationCurrent(proof, false)) return
      wx.showToast({ title: '库存已核对', icon: 'success' })
      this.setData({ stockInput: '', stockCostInput: '', stockAfterText: '', 'setting.quantity': target })
      if (this._inventoryDrafts) this._inventoryDrafts.delete(productSession().key + ':' + Number(s.id))
      this._closedInventoryDraft = null
      this.setData({ inventoryDraftAvailable: false, inventoryDraftName: '' })
      this.loadData()
    } catch (err) {
      if (this.inventoryOperationCurrent(proof, false)) wx.showToast({ title: err.message || '库存核对未成功', icon: 'none' })
    } finally {
      if (this._stockOperationFlight === flight) {
        this._stockOperationFlight = null
        if (!this._productDestroyed) this.setData({ stockOperationBusy: false })
      }
    }
  },

  /** 价格输入失焦时统一成两位小数（真机上少打一个小数点很常见） */
  onPriceBlur(e) {
    if (this.productWriteLocked()) return
    const field = e.currentTarget.dataset.field
    const raw = this.data.setting[field]
    if (raw === '' || raw === null || raw === undefined) return
    const n = exactNumber(raw)
    if (n === null) {
      wx.showToast({ title: '请输入完整的数字金额', icon: 'none' })
      return
    }
    this.setData({ ['setting.' + field]: n.toFixed(2) })
  },

  /** 保存本站设置：价格留空 = 用平台参考价；填 0 = 清除覆盖（后端归一化为 NULL） */
  async onSaveSetting() {
    if (this.data.productInactive) return
    const s = productCopy(this.data.setting || {})
    if (!s.id || this.productWriteLocked() || this._productSettingClosed) return
    const firstListing = this.data.firstListing === true
    const initialBlock = text => this.setData({ productSaveError: text })
    if (firstListing) {
      if (!s.enabled) return initialBlock('请先打开「上架商城」。')
      if (!validRetailAmount(s.salePrice)) return initialBlock('请填写大于 0 的日常售价，最多两位小数。')
      try {
        if (this.syncInboundRecovery()) return initialBlock('请先核对原入库，再保存上架。')
      } catch (_) { return initialBlock('原入库记录暂未核实，请先核对库存。') }
      if (!(stockQuantity(s.quantity) > 0)) return initialBlock('请先登记实物库存，再保存上架。')
    }
    const editTickets = s.category === 1 && s.ticketEnabled
    if (editTickets && (this.data.pkgLoading || this.data.pkgError)) { wx.showToast({ title: '请先读取原水票档位', icon: 'none' }); return }
    const rows = productCopy(this.data.pkgRows || [])
    if (editTickets) s.ticketPrice = retailCompatibilityPrice(rows, s.ticketPrice)
    if (editTickets) {
      const packageError = ticketPackageValidationError(rows)
      if (packageError) { this.setData({ pkgValidationError: packageError }); wx.showToast({ title: packageError, icon: 'none' }); return }
    }
    const payload = {
      enabled: s.enabled ? 1 : 0,
      ticketEnabled: s.ticketEnabled ? 1 : 0,
      priorityDisplay: s.priorityDisplay ? 1 : 0
    }
    for (const field of ['salePrice', 'depositPrice', 'ticketPrice']) {
      if (field === 'depositPrice' && s.category !== 1) continue
      if (!blankNumber(s[field]) && exactNumber(s[field]) === null) {
        wx.showToast({ title: '请输入完整的数字金额', icon: 'none' })
        return
      }
    }
    if (s.imageObjectName != null) payload.imageObjectName = s.imageObjectName
    if (s.templateText) {
      for (const [field, key] of [['name', 'stationProductName'], ['spec', 'stationProductSpec']]) {
        const next = String(this.data.editForm[field] || '').trim()
        if (next !== s.originalText[field]) payload[key] = next === s.templateText[field] ? '' : next
      }
    }

    // 空字符串不传（= 保持原值）；填了数字才传，0 会被后端解释为"清除覆盖"
    if (!blankNumber(s.salePrice)) payload.salePrice = exactNumber(s.salePrice)
    // 押金只对桶装水(category=1)提交：非桶装不显示这个输入框，若把表单里的残留值一并提交，
    // 后端会按"只有桶装水能设押金"拒绝整次保存 —— 那就变成"改个售价也被拒"的怪事。
    // 判据与后端 util/BarrelScope 一致（品类值正本：1 桶装水 / 2 瓶装水 / 3 饮水器）。
    if (s.category === 1 && !blankNumber(s.depositPrice)) payload.depositPrice = exactNumber(s.depositPrice)
    if (!blankNumber(s.ticketPrice)) payload.ticketPrice = exactNumber(s.ticketPrice)

    // 2026-10-25：原保存曾在await后读取新商品档位；保存目标、表单与档位须在首个请求前冻结。
    const proof = this.productSaveProof('setting', s.id)
    if (!this.productSaveCurrent(proof)) { wx.showToast({ title: '身份或商品已变化，请重新进入', icon: 'none' }); return }
    const flight = this._productSaveFlight = {}
    this.setData({ saving: true, productSaveError: '' })
    let listingWriteStarted = false
    const route = firstListing ? firstListingRoute() : null
    const listingCurrent = () => this.productSaveCurrent(proof) && !this._productSettingClosed && route === firstListingRoute()
    try {
      if (firstListing) {
        const row = await this.readFirstListingRow(s.id, listingCurrent)
        if (!firstListingOf(row)) throw Error('商品设置已有变化，请返回目录重新核对。')
        const actual = stockQuantity(row.quantity)
        if (inboundIntent.read(this.inboundActor(), s.id) || !(actual > 0)) {
          throw Error('当前实物库存尚未确认，请关闭后重新读取商品。')
        }
      }
      listingWriteStarted = firstListing
      const res = await updateCatalogSetting(s.id, payload)
      const stillCurrent = () => firstListing ? listingCurrent() : this.productSaveCurrent(proof)
      if (!stillCurrent()) throw saveScopeError()
      if (payload.imageObjectName != null && (!res || !res.data || res.data.stationImageSaved !== true
          || res.data.stationImageRef !== payload.imageObjectName.trim())) {
        throw new Error('本站设置可能已保存，图片保存尚未确认，请重新读取商品核对')
      }
      if (payload.stationProductName != null || payload.stationProductSpec != null) {
        const check = await getCatalog()
        if (!this.productSaveCurrent(proof)) throw saveScopeError()
        const saved = check && check.code === 0 && Array.isArray(check.data) && check.data.find(i => Number(i.id) === Number(s.id) && i.selected)
        if (!saved || !saved.platformName || (payload.stationProductName != null && saved.name !== (payload.stationProductName || saved.platformName)) ||
          (payload.stationProductSpec != null && (saved.spec || '') !== (payload.stationProductSpec || saved.platformSpec || ''))) {
          throw Error('本站商品资料尚未核实，请重新读取商品。')
        }
      }
      this.toastWarnings(res)
      // 档位跟在同一次"保存"里落库（站长不必再跑一趟水票档位页）——
      // 关掉水票开关时不动档位：档位是价目表，下架商品不该顺手把它删了。
      if (editTickets) await this.savePkgRows(s.id, rows, stillCurrent)
      if (!stillCurrent()) throw saveScopeError()
      if (firstListing) {
        const row = await this.readFirstListingRow(s.id, listingCurrent)
        if (row.enabled !== 1 || row.pricingConfirmed !== 1 || Number(row.salePrice) !== payload.salePrice)
          throw Error('上架或售价结果尚未确认，请返回目录核对。')
        this.setData({ firstListingNotice: '' })
      }
      wx.showToast({ title: this.data.warningsInline.length ? '已保存，请核对价格' : firstListing ? '商品已上架' : '已保存', icon: this.data.warningsInline.length ? 'none' : 'success' })
      this._productSettingClosed = true
      this._productEditorClosed = true
      this._closedProductEditor = null
      this.setData({ showSetting: false, showEdit: false, productEditorResume: false })
      this.loadData()
    } catch (err) {
      if (this.productSaveCurrent(proof)) {
        const message = listingWriteStarted && !err.businessRejected
          ? '上架结果待核实，请关掉面板后重新读取商品。' : err.message || '保存结果尚未核实，请核对原商品配置'
        this.setData({ productSaveError: message })
        wx.showToast({ title: message, icon: 'none' })
      }
    } finally {
      if (this._productSaveFlight === flight) { this._productSaveFlight = null; if (!this._productDestroyed) this.setData({ saving: false }) }
    }
  },

  /** 移除本站选用关系；确认回调必须仍属于同一身份，库存门槛由原接口校验。 */
  onRemoveProduct(e) {
    if (this.productWriteLocked()) return
    const item = e && e.currentTarget ? e.currentTarget.dataset.item : this.data.setting
    const session = productSession()
    if (!item || !item.id || item.ownerStationId) return
    showBusinessModal({ cancelColor: '#637083', title: '移除商品',
      content: '移除后顾客在本站看不到该商品；库存必须先核对为 0。确认移除？',
      confirmText: '移除', confirmColor: '#BD3328', success: res => {
        if (!res.confirm || !sameProductSession(session) || this.productWriteLocked()) return
        removeCatalogProduct(item.id).then(() => {
          if (!sameProductSession(session)) return
          wx.showToast({ title: '已移除', icon: 'success' }); this.loadData()
        }).catch(err => { if (sameProductSession(session)) wx.showToast({ title: err.message || '移除失败', icon: 'none' }) })
      }
    })
  },

  /* ==================== 库存流水 ==================== */

  /** 打开流水：默认本站全部商品；可按商品过滤 + 加载更多（每次 +50，后端上限 1000） */
  async onOpenRecords() {
    this.setData({ showRecords: true, recordsLimit: 50, recordsProductId: null, recordsFilterName: '' })
    await this.loadRecords()
  },

  async loadRecords({ more = false } = {}) {
    const seq = this._recordsSeq = (this._recordsSeq || 0) + 1, owner=productSession()
    const current=()=>seq===this._recordsSeq && sameProductSession(owner) && this.data.showRecords && !this._productHidden && !this._productDestroyed
    this.setData({ recordsLoading: true, recordsError: '', ...(more ? {} : {recordsReady:false,records:[],recordGroups:[]}) })
    try {
      const limit = more ? Math.min(1000,this.data.recordsLimit+50) : this.data.recordsLimit
      const res = await getInventoryRecords(limit, this.data.recordsProductId)
      if (!current()) return
      if (!res || res.code !== 0 || !Array.isArray(res.data)) throw new Error('流水资料未读取')
      const records = res.data.map(r => ({
        ...r, typeText: r.type==='ADJUST' && String(r.note || '').startsWith('[实盘亏损]') ? '实盘报损' : inventoryTypeText(r.type, r.note),
        deltaText: (r.delta > 0 ? '+' : '') + r.delta,
        timeText: (r.createTime || '').replace('T', ' ').slice(0, 16),
        productText: r.productName || ('商品 #' + (r.productId || '')),
        refText: r.refId ? '单据 #' + r.refId : ''
      }))
      // The current API has no historical result-stock snapshot. Never infer it from
      // this limited, filtered list or label the current stock as a historical result.
      for (const record of records) {
        record.direction = Number(record.delta) > 0 ? 'increase' : Number(record.delta) < 0 ? 'decrease' : 'neutral'
        record.resultText = Number.isSafeInteger(record.afterQuantity) ? '结果库存 ' + record.afterQuantity + ' 件' : '结果库存未记录'
      }
      this.setData({ records, recordsReady: true, recordsLimit:limit },()=>this.groupRecords())
    } catch (err) {
      if (!current()) return
      this.setData({ recordsError: '库存流水尚未读取，请重试' })
      wx.showToast({ title: err.message || '流水加载失败', icon: 'none' })
    } finally {
      if (current()) this.setData({ recordsLoading: false })
    }
  },

  /** 把流水弹窗过滤到当前设置里的这个商品 */
  onFilterRecordsByCurrent() {
    const s = this.data.setting
    if (!s || !s.id) return
    // 2026-10-26: keep the native host open throughout this handoff. Closing the old
    // panel first emitted beforeleave later and immediately closed the new records view.
    this.setData({ recordsProductId: s.id, recordsFilterName: s.name, recordsLimit: 50, showRecords: true })
    if (this.data.showEdit) this.leaveProductEditor()
    if (this.data.showInventory) this.closeInventory()
    this.loadRecords()
  },

  onClearRecordsFilter() {
    this.setData({ recordsProductId: null, recordsFilterName: '', recordsLimit: 50 })
    this.loadRecords()
  },

  onLoadMoreRecords() {
    if (this.data.recordsLoading || this.data.recordsLimit >= 1000) return
    this.loadRecords({more:true})
  },

  onRecordType(e){this.setData({recordType:e.currentTarget.dataset.type},()=>this.groupRecords())},
  onRecordDate(e){const k=e.currentTarget.dataset.field;if(['recordSince','recordUntil'].includes(k))this.setData({[k]:e.detail.value},()=>this.groupRecords())},
  onClearRecordDates(){this.setData({recordSince:'',recordUntil:''},()=>this.groupRecords())},
  groupRecords(){
    const {records,recordType,recordSince,recordUntil}=this.data, groups=new Map(); const invalid=recordSince&&recordUntil&&recordSince>recordUntil
    for(const r of records||[]){
      const kind=r.type==='ADJUST'&&String(r.note||'').startsWith('[实盘亏损]')?'loss':r.type
      if(invalid||recordType&&kind!==recordType)continue
      const day=/^\d{4}-\d{2}-\d{2}/.test(r.timeText)?r.timeText.slice(0,10):''
      if((recordSince||recordUntil)&&(!day||recordSince&&day<recordSince||recordUntil&&day>recordUntil))continue
      const key=day||'日期待核实';if(!groups.has(key))groups.set(key,{day:key,inQty:0,outQty:0,rows:[]})
      const g=groups.get(key), d=exactNumber(r.delta);if(d>0)g.inQty+=d;if(d<0)g.outQty-=d;g.rows.push(r)
    }
    this.setData({recordGroups:[...groups.values()],recordDateError:invalid?'开始日期不能晚于结束日期。':''})
  },
  closeRecords() {
    this._recordsSeq=(this._recordsSeq||0)+1
    this.setData({ showRecords: false, recordsLoading:false, recordType:'', recordSince:'', recordUntil:'', recordGroups:[], recordDateError:'' })
  },

  /* ==================== 上报记录 ==================== */

  async onOpenSubmissions() {
    const seq = this._submissionsSeq = (this._submissionsSeq || 0) + 1
    this.setData({ showSubmissions: true, submissionsLoading: true, submissionsError: '', submissionsReady: false })
    try {
      const res = await getMySubmissions()
      if (seq !== this._submissionsSeq) return
      if (!Array.isArray(res.data)) throw new Error('上报记录尚未读取')
      const nameById = {}
      this.data.list.forEach(i => { nameById[i.id] = i.displayName })
      const submissions = (res.data || []).map(s => ({
        ...s,
        productName: nameById[s.productId] || ('商品 #' + s.productId),
        statusText: SUBMISSION_STATUS_TEXT[s.status] || '处理状态待核实',
        timeText: (s.createTime || '').replace('T', ' ').slice(0, 16)
      }))
      this.setData({ submissions, submissionsReady: true })
    } catch (err) {
      if (seq !== this._submissionsSeq) return
      this.setData({ submissionsError: '上报记录尚未读取，请重试' })
      wx.showToast({ title: err.message || '上报记录加载失败', icon: 'none' })
    } finally { if (seq === this._submissionsSeq) this.setData({ submissionsLoading: false }) }
  },

  closeSubmissions() {
    this.setData({ showSubmissions: false })
  },

  /* ==================== 自己定义商品 ==================== */

  onToggleWaterTemplates() {
    if (this.productWriteLocked() || this.data.loading || this.data.loadError) return
    const showWaterTemplates = !this.data.showWaterTemplates
    this.setData({ showWaterTemplates }, () => {
      if (showWaterTemplates && typeof wx.pageScrollTo === 'function') {
        wx.pageScrollTo({ selector: '.water-templates', duration: 200 })
      }
      if (showWaterTemplates) this.refreshProductChoices()
    })
  },

  refreshProductChoices() {
    const { brand, model, spec } = this.data.productChoice
    this._choiceTemplates = publishedTemplates(this.data.presetImages)
    this._choiceRows = catalogChoices(this.data.list, this._choiceTemplates, this.data.brokenImages)
    this.setData({ productChoice: choiceState(this._choiceRows, brand, model, spec) })
  },

  onProductChoiceChange(e) {
    const state = this.data.productChoice
    const index = Number(e.detail.value)
    const step = e.currentTarget.dataset.step
    const rows = this._choiceRows || []
    if (step === 'brand' && state.brands[index]) this.setData({ productChoice: choiceState(rows, index ? state.brands[index] : '') })
    if (step === 'model' && state.models[index]) this.setData({ productChoice: choiceState(rows, state.brand, index ? state.models[index] : '') })
    if (step === 'spec' && state.specs[index]) this.setData({ productChoice: choiceState(rows, state.brand, state.model, index ? state.specs[index] : '') })
  },

  onShowFullCatalog() {
    this.setData({ showWaterTemplates: false, tab: 'all', keyword: this.data.productChoice.ambiguous ? this.data.productChoice.brand : '',
      category: 0, quick: '', brandFilter: '', brandIndex: 0 }, () => this.applyFilter())
  },

  onConfirmProductChoice() {
    const { item } = this.data.productChoice
    if (!item || this.productWriteLocked() || this.data.loading || this.data.loadError || !getApp().canAccessStationBusiness()) return
    if (!isProductPhoto(item.imageUrl, this.data.brokenImages)) return
    const row = this.data.list.find(product => product.id === item.productId && product.status === 1)
    const template = (this._choiceTemplates || []).find(candidate => candidate.id === item.templateId)
    if (!row && !template) return
    this.setData({ showWaterTemplates: false })
    if (row) return this.onOpenSetting({ currentTarget: { dataset: { item: row, id: row.id } } })
    const chosenSpec = (template.specOptions || []).includes(item.spec) ? item.spec : template.spec
    this.openWaterTemplateDraft({ ...template, spec: chosenSpec })
  },

  /** 优先复用精确公共SKU；否则只填本站新商品草稿，不发创建/上传请求。 */
  onUseWaterTemplate(e) {
    if (this.data.saving || this.data.uploading || !getApp().canAccessStationBusiness()) return
    const template = this.data.waterTemplates.find(item => item.id === e.currentTarget.dataset.id)
    if (!template) return
    this.setData({ showWaterTemplates: false })
    const matches = matchingCatalogProducts(template, this.data.list)
    if (matches.length === 1) {
      const item = matches[0]
      if (item.selected) return this.onOpenSetting({ currentTarget: { dataset: { item } } })
      return this.onSelectProduct({ currentTarget: { dataset: { id: item.id } } }, true)
    }
    if (matches.length > 1) {
      this.setData({ tab: 'all', keyword: template.brand, category: 1, quick: '' }, () => this.applyFilter())
      wx.showToast({ title: '目录已有同款，请核对后选用', icon: 'none' })
      return
    }
    this.openWaterTemplateDraft(template)
  },

  /** 公共SKU本身不可改；需按实物改基础资料时，明确另存本站商品。 */
  onEditWaterTemplate(e) {
    if (this.data.saving || this.data.uploading || !getApp().canAccessStationBusiness()) return
    const template = this.data.waterTemplates.find(item => item.id === e.currentTarget.dataset.id)
    if (template) { this.setData({ showWaterTemplates: false }); this.openWaterTemplateDraft(template) }
  },

  openWaterTemplateDraft(template) {
    if (this.productWriteLocked()) return
    if (this.data.saving || this.data.productImageBusy || this.data.uploading) return
    this.openAdd()
    const recommendedPrice = validRetailAmount(template.recommendedPrice) ? String(template.recommendedPrice) : ''
    // 2026-10-21：换模板是新商品意图，独立图片草稿保留原未知记录并隔离旧选图回调。
    this.setData({ editTemplateId: template.id, editCategoryIndex: CATEGORY_OPTIONS.findIndex(item => item.value === template.category),
      editForm: { ...this.data.editForm,
      name: template.name, brand: template.brand, spec: template.spec, price: recommendedPrice, recommendedPrice,
      category: template.category, imageObjectName: template.imageObjectName || '', imageUrl: template.imageUrl, description: template.description || '' } })
    this.refreshProductImageState()
  },

  openAdd() {
    if (this.productWriteLocked() || this.data.productImageBusy || this.data.uploading) return
    this._productEditorClosed = false
    this._closedProductEditor = null
    this.rememberProductImageDraft()
    this._productEditOwner = productSession()
    this._productEditEpoch = (this._productEditEpoch || 0) + 1
    this._productImageFailure = null
    this._productPreviewUnavailable = null
    this.captureProductEditorWindow(true)
    this._pkgSeq = (this._pkgSeq || 0) + 1
    // 每份新商品保持独立图片意图；关闭后的同页继续使用原编号。
    try { this._uploadDraftId = uploadDraft({ kind: 'product-image', id: 'new' }, true) } catch (_) { this._uploadDraftId = null }
    this.setData({
      showEdit: true, showSetting: false, showInventory: false, showWaterTemplates: false, showPresetPicker: false,
      productEditorSection: 'details', productEditorScrollTop: 0, productEditorAnchor: '', showAdvancedSales: false, showAddDetails: false, addFieldError: null,
      firstListing: false, firstListingStockSaved: false, firstListingNotice: '',
      productEditorResume: false,
      productSaveError: '',
      productInactive: false, isAdd: true,
      editId: null,
      editTemplateId: '',
      editCategoryIndex: 0,
      productImagePreviewUrl: '',
      pkgRows: [initialPackageDraft()], pkgReady: true, pkgLoading: false, pkgError: '', pkgProductId: null, pkgValidationError: '', // 新商品没有旧档位，可以直接填写草稿
      editForm: {
        name: '', brand: '', spec: '', category: 1,
        price: '', deposit: '', quantity: '', imageObjectName: '', imageUrl: '',
        description: '', enabled: false, priorityDisplay: false, ticketEnabled: false, ticketPrice: ''
      }
    })
    this.layoutProductEditor()
    this.setData({ editHelpExpanded: false })
    this.refreshProductImageState()
    try { this.syncProductCreationRecovery() } catch (_) { /* 由恢复提示阻止另建。 */ }
  },

  openEdit(e, platform = false) {
    if (this.productWriteLocked() || this.data.productImageBusy || this.data.uploading) return
    if (this.data.showInventory) this.closeInventory()
    this._productEditorClosed = false
    this._closedProductEditor = null
    this.rememberProductImageDraft()
    this._productEditOwner = productSession()
    this._productEditEpoch = (this._productEditEpoch || 0) + 1
    this._productImageFailure = null
    this._productPreviewUnavailable = null
    this.captureProductEditorWindow(true)
    const item = e.currentTarget.dataset.item
    this._productSettingEpoch = (this._productSettingEpoch || 0) + 1
    this._productSettingClosed = false
    this._productSettingOwner = this._productEditOwner
    try { this._uploadDraftId = uploadDraft({ kind: 'product-image', id: Number(item.id) }) } catch (_) { this._uploadDraftId = null }
    const idx = CATEGORY_OPTIONS.findIndex(c => c.value === item.category)
    const catalogRecommendation = e.currentTarget.dataset.recommendedPrice
    const recommendedPrice = platform && firstListingOf(item) && (item.salePrice == null || item.salePrice === '')
      && validRetailAmount(catalogRecommendation) ? String(catalogRecommendation) : ''
    this.setData({
      showEdit: true,
      showInventory: false,
      showSetting: platform,
      stationImageEditable: item.stationImageEditable === true,
      productInactive: item.status === 0 || item.status === 2,
      stationImageOverridden: !!item.stationImageObjectName,
      platformImageObjectName: item.platformImageObjectName || '', platformImageUrl: item.platformImageUrl || '',
      editOriginalImageObjectName: item.imageObjectName || '', restorePlatformImage: false,
      productEditorSection: item.status === 0 || item.status === 2 ? 'details' : 'pricing',
      firstListing: platform && firstListingOf(item), firstListingStockSaved: false, firstListingNotice: '',
      productEditorScrollTop: 0, productEditorAnchor: '', showAdvancedSales: false,
      productEditorResume: false,
      productSaveError: '', pkgValidationError: '',
      productImagePreviewUrl: '',
      isAdd: false,
      editId: item.id, pkgRows: [], pkgReady: false, pkgError: '', pkgProductId: item.id,
      editTemplateId: '',
      editCategoryIndex: idx >= 0 ? idx : 0,
      setting: { id: item.id, name: item.displayName || item.name, category: item.category || 1, unit: itemUnit(item),
        templateText: platform && item.platformName ? { name: item.platformName, spec: item.platformSpec || '' } : null,
        originalText: { name: item.name || '', spec: item.spec || '' }, promotionActive: item.promotionActive === true,
        promotionGroupName: item.promotionGroupName || '',
        hasBundleTiers: !!(item.promotionTiers && item.promotionTiers.length),
        quantity: item.quantity == null ? null : item.quantity, ownerStationId: item.ownerStationId,
        pricingConfirmed: item.pricingConfirmed === 1, effectivePriceText: item.effectivePriceText, effectiveDepositText: item.effectiveDepositText,
        salePrice: item.salePrice == null ? '' : String(item.salePrice),
        depositPrice: item.depositPrice == null ? '' : String(item.depositPrice),
        enabled: item.enabled === 1, priorityDisplay: item.priorityDisplay === 1,
        ticketEnabled: item.ticketEnabled === 1, ticketPrice: item.ticketPrice == null ? '' : String(item.ticketPrice),
        refPriceText: item.refPriceText, refDepositText: item.refDepositText, hasRefDeposit: Number(item.deposit) > 0 },
      stockMode: 'in', stockInput: '', stockCostInput: '', stockAfterText: '', inboundError: '',
      editForm: {
        name: item.name || '',
        brand: item.brand || '',
        spec: item.spec || '',
        category: item.category || 1,
        price: platform ? (recommendedPrice || (item.salePrice == null ? '' : String(item.salePrice))) : item.salePrice > 0 ? String(item.salePrice) : item.price == null ? '' : String(item.price),
        recommendedPrice,
        deposit: platform ? (item.depositPrice == null ? '' : String(item.depositPrice)) : item.depositPrice > 0 ? String(item.depositPrice) : item.deposit == null ? '' : String(item.deposit),
        quantity: '',
        imageObjectName: item.imageObjectName || '', imageUrl: item.imageUrl || '',
        description: item.description || '',
        enabled: item.enabled === 1,
        priorityDisplay: item.priorityDisplay === 1,
        ticketEnabled: item.ticketEnabled === 1,
        ticketPrice: item.ticketPrice === null || item.ticketPrice === undefined ? '' : String(item.ticketPrice)
      }
    })
    // 两类商品共享表单、图片区和档位，保存仍使用各自已有的本站写入边界。
    this.loadPkgRows(item.id)
    this.layoutProductEditor()
    try { this.syncProductCreationRecovery() } catch (_) { /* 由恢复提示阻止另建。 */ }
    this.setData({ editHelpExpanded: false })
    this.refreshProductImageState()
    try { this.syncInboundRecovery() } catch (_) { /* 原入库继续按原编号处理。 */ }
  },

  closeEdit() {
    if (this.productWriteLocked()) return
    this.leaveProductEditor()
  },

  // page-container consumes the first native Back. Its leave event is a close, never a navigateBack.
  // Native close cannot be vetoed with an invented onBackPress handler. A dispatched save keeps its
  // immutable proof/lock until it settles; its hidden form cannot be changed or submitted again.
  onProductEditorBeforeLeave() {
    if (this.data.showEdit) this.leaveProductEditor()
  },

  leaveProductEditor() {
    if (!this.data.showEdit) return
    this._productEditorClosed = true
    const owner = this._productEditOwner || productSession()
    if (!sameProductSession(owner)) {
      this._closedProductEditor = null
      this._productEditEpoch = (this._productEditEpoch || 0) + 1
      this.setData({ showEdit: false, showSetting: false, showPresetPicker: false, productEditorResume: false, editForm: {}, pkgRows: [], productImagePreviewUrl: '' })
      return
    }
    this.rememberProductImageDraft()
    this._closedProductEditor = { session: owner, draftId: this._uploadDraftId, settingMode: !!this.data.showSetting }
    if (!this.productWriteLocked()) this._productEditEpoch = (this._productEditEpoch || 0) + 1
    this._productSettingClosed = true
    this.setData({ showEdit: false, showSetting: false, showPresetPicker: false, productEditorResume: true })
    this._productKeyboardHeight = 0
    if (typeof wx.hideKeyboard === 'function') wx.hideKeyboard()
    this.refreshProductImageState()
  },

  onResumeProductEditor() {
    if (this.productWriteLocked()) return
    const saved = this._closedProductEditor
    if (!saved || !sameProductSession(saved.session) || !getApp().canAccessStationBusiness()) {
      this._closedProductEditor = null; this.setData({ productEditorResume: false }); return
    }
    const task = this._productImageTask
    if (task && sameProductSession(task.session) && task.draftId === saved.draftId) {
      wx.showToast({ title: '图片仍在处理中，请稍候继续编辑', icon: 'none' }); return
    }
    this._productEditOwner = productSession()
    this._productEditEpoch = (this._productEditEpoch || 0) + 1
    this._productEditorClosed = false
    if (saved.draftId) {
      this._uploadDraftId = saved.draftId
      this.restoreProductImageDraft(saved.draftId)
    }
    this.setData({ showEdit: true, showSetting: !!saved.settingMode, productEditorResume: false })
    if (!this.data.isAdd) {
      this._productSettingOwner = this._productEditOwner
      this._productSettingEpoch = (this._productSettingEpoch || 0) + 1
      this._productSettingClosed = false
      try { this.syncInboundRecovery() } catch (_) { /* 保留原入库提示。 */ }
    }
    this.captureProductEditorWindow(true)
    this.refreshProductImageState()
  },

  onProductSectionTap(e) {
    const section = e.currentTarget.dataset.section
    if (!['details', 'pricing'].includes(section) || !this.data.showEdit || section === this.data.productEditorSection) return
    this.setData({ productEditorSection: section, productEditorAnchor: '', productEditorScrollTop: 1 }, () => this.setData({ productEditorScrollTop: 0 }))
  },

  onToggleAdvancedSales() { this.setData({ showAdvancedSales: !this.data.showAdvancedSales }) },

  onToggleAddDetails() {
    if (this.data.isAdd) this.setData({ showAddDetails: !this.data.showAddDetails, productEditorAnchor: '' })
  },

  showAddFieldError(field, message, anchor, details) {
    this.setData({ addFieldError: { field, message }, productEditorAnchor: '', ...(details ? { showAddDetails: true } : {}) },
      () => this.setData({ productEditorAnchor: anchor }))
  },

  onProductEditorSubmit() { return this.onSaveEdit() },

  onRestorePlatformImage() {
    if (this.data.productInactive) return
    if (this.data.showSetting && !this.data.stationImageEditable) { wx.showToast({title:'本站图片编辑尚未就绪，请重新读取商品',icon:'none'}); return }
    if (!this.data.showSetting || this.productWriteLocked() || this.data.productImageBusy) return
    this._productImageFailure = null; this._productPreviewUnavailable = null
    this.setData({ 'editForm.imageObjectName': '', 'editForm.imageUrl': this.data.platformImageUrl,
      restorePlatformImage: true, productImagePreviewUrl: '' })
    this.refreshProductImageState()
  },

  onToggleEditHelp() { this.setData({ editHelpExpanded: !this.data.editHelpExpanded }) },

  rememberProductImageDraft() {
    if (!this._uploadDraftId || this._productEditOwner && !sameProductSession(this._productEditOwner)) return
    const drafts = this._productEditorDrafts || (this._productEditorDrafts = new Map())
    const snapshot = {}
    for (const field of ['productInactive','stationImageEditable','stationImageOverridden','platformImageObjectName','platformImageUrl','editOriginalImageObjectName','restorePlatformImage','productEditorSection','productEditorScrollTop','showAdvancedSales','showAddDetails','addFieldError','showSetting','isAdd','editId','editForm','editTemplateId','editCategoryIndex','pkgRows','pkgReady','pkgError','pkgProductId','productImagePreviewUrl',
      'setting','stockMode','stockInput','stockCostInput','stockAfterText','inboundError',
      'firstListing','firstListingStockSaved','firstListingNotice']) snapshot[field] = this.data[field]
    snapshot._imageChoice = this._productImageChoiceSeq || 0
    snapshot._imageFailed = !!(this._productImageFailure && this._productImageFailure.draftId === this._uploadDraftId)
    snapshot._imageDiagnostic = snapshot._imageFailed ? this._productImageFailure.diagnostic : null
    snapshot._previewUnavailable = !!(this._productPreviewUnavailable && this._productPreviewUnavailable.draftId === this._uploadDraftId)
    drafts.set(productSession().key + ':' + this._uploadDraftId, JSON.parse(JSON.stringify(snapshot)))
  },

  restoreProductImageDraft(id) {
    const snapshot = this._productEditorDrafts && this._productEditorDrafts.get(productSession().key + ':' + id)
    if (snapshot) {
      const restored = JSON.parse(JSON.stringify(snapshot))
      this._productImageFailure = restored._imageFailed ? { draftId: id, diagnostic: restored._imageDiagnostic } : null
      this._productPreviewUnavailable = restored._previewUnavailable ? { draftId: id } : null
      delete restored._imageChoice; delete restored._imageFailed; delete restored._previewUnavailable; delete restored._imageDiagnostic
      this.setData({ ...restored, showEdit: true })
    }
  },

  refreshProductImageState() {
    const task = this._productImageTask
    const busy = !!(task && sameProductSession(task.session) && task.epoch === (this._productEditEpoch || 0) && task.draftId === this._uploadDraftId)
    const failed = this._productImageFailure && this._productImageFailure.draftId === this._uploadDraftId
    const state = busy ? task.phase : (failed ? 'failed' : (this.data.editForm.imageUrl || this.data.editForm.imageObjectName ? 'ready' : 'empty'))
    const hints = { empty: '尚未设置商品图片', ready: '商品图片已选好，可更换', selecting: '正在选择图片…', uploading: '图片上传中，请稍候…',
      failed: '图片上传失败，可重试或重新选择。保存商品会沿用原图；未设置原图时不带图片。' }
    const unavailable = this._productPreviewUnavailable && this._productPreviewUnavailable.draftId === this._uploadDraftId
    this.setData({ productImageState: state, productImageHint: state === 'ready' && unavailable ? '图片已上传，预览暂不可用；商品资料可保存。' : hints[state], productImageBusy: busy, uploading: busy && task.phase === 'uploading' })
  },

  stopPropagation() {},

  /** 弹窗遮罩上吞掉 touchmove，防止滚动穿透到页面（wxml 用 catchtouchmove） */
  preventMove() {},

  onEditFieldInput(e) {
    if (this.data.productInactive) return
    if (this.productWriteLocked() || this.data.productCreationPending) return
    const field = e.currentTarget.dataset.field
    if (this.data.showSetting && !['price', 'deposit', 'ticketPrice'].includes(field) &&
      !(this.data.setting.templateText && ['name', 'spec'].includes(field))) return
    this.setData({ ['editForm.' + field]: e.detail.value,
      ...(this.data.addFieldError?.field === field ? { addFieldError: null } : {}) })
  },

  onAddCategoryTap(e) {
    if (!this.data.isAdd) return
    return this.onEditCategoryChange({ detail: { value: e.currentTarget.dataset.index } })
  },

  onEditCategoryChange(e) {
    if (this.data.productInactive) return
    if (this.productWriteLocked() || this.data.productCreationPending || this.data.showSetting) return
    const idx = Number(e.detail.value)
    const selected = CATEGORY_OPTIONS[idx]
    if (!selected) return
    const cat = selected.value
    const updates = { editCategoryIndex: idx, 'editForm.category': cat,
      ...(this.data.addFieldError?.field === 'deposit' ? { addFieldError: null } : {}) }
    if (cat !== 1) updates['editForm.deposit'] = ''
    if (cat !== 1 && cat !== this.data.editForm.category) {
      updates['editForm.ticketEnabled'] = false
      updates['editForm.ticketPrice'] = ''
    }
    this.setData(updates)
  },

  onEditSwitchChange(e) {
    if (this.data.productInactive) return
    if (this.productWriteLocked() || this.data.productCreationPending) return
    const field = e.currentTarget.dataset.field
    if (field === 'ticketEnabled' && e.detail.value && this.data.editForm.category !== 1 && !this.data.setting.ticketEnabled) return
    this.setData({ ['editForm.' + field]: e.detail.value })
  },

  async onSaveEdit() {
    if (this.data.productInactive) { wx.showToast({title:'商品停用中，库存请单独提交',icon:'none'}); return }
    if (this.productWriteLocked() || this._productEditorClosed) return
    if (this.data.showSetting) {
      this.refreshProductImageState()
      if (this.data.productImageBusy) { wx.showToast({title: '图片仍在处理中，请稍候再保存', icon: 'none'}); return }
      const f = this.data.editForm
      const restored = this.data.restorePlatformImage && !f.imageObjectName && f.imageUrl === this.data.platformImageUrl
      const image = restored ? '' : f.imageObjectName || (f.imageUrl && f.imageUrl.startsWith('/') ? f.imageUrl : '')
      const imageChanged = restored || image !== this.data.editOriginalImageObjectName
      if (imageChanged && !this.data.stationImageEditable) { wx.showToast({ title: '本站图片编辑尚未就绪，请重新读取商品', icon: 'none' }); return }
      this.setData({ 'setting.imageObjectName': imageChanged ? image : null })
      this.setData({ 'setting.salePrice': f.price, 'setting.depositPrice': f.deposit,
        'setting.ticketPrice': f.ticketPrice, 'setting.enabled': f.enabled,
        'setting.priorityDisplay': f.priorityDisplay, 'setting.ticketEnabled': f.ticketEnabled })
      return this.onSaveSetting()
    }
    let existingCreation
    try { existingCreation = this.syncProductCreationRecovery() } catch (_) { return }
    if (existingCreation && (this.data.isAdd || Number(this.data.editId) === existingCreation.productId)) {
      if (existingCreation.phase === 'packages-pending') return this.onContinueCreatedProduct()
      wx.showToast({ title: '原商品创建结果待核实，不能再次新建', icon: 'none' }); return
    }
    this.refreshProductImageState()
    if (this.data.productImageBusy) { wx.showToast({ title: '图片仍在处理中，请稍候再保存', icon: 'none' }); return }
    const { isAdd, editId } = this.data, editForm = productCopy(this.data.editForm || {})
    const editTickets = editForm.category === 1 && editForm.ticketEnabled
    if (editTickets && (this.data.pkgLoading || this.data.pkgError)) { wx.showToast({ title: '请先读取原水票档位', icon: 'none' }); return }
    if (this.data.editTemplateId) {
      const error = templateBusinessError(editForm)
      if (error) {
        if (isAdd) {
          const amount = value => typeof value === 'string' && /^\d+(?:\.\d{1,2})?$/.test(value.trim()) && Number(value) > 0
          if (!String(editForm.spec || '').trim()) return this.showAddFieldError('spec', error, 'product-add-detail-fields', true)
          if (!amount(editForm.price)) return this.showAddFieldError('price', error, 'product-add-price')
          if (editForm.category === 1 && !amount(editForm.deposit)) return this.showAddFieldError('deposit', error, 'product-add-deposit')
          return this.showAddFieldError('quantity', error, 'product-add-quantity')
        }
        if (!String(editForm.spec || '').trim()) this.onProductSectionTap({ currentTarget: { dataset: { section: 'details' } } })
        wx.showToast({ title: error, icon: 'none' }); return
      }
    }
    if (!editForm.name || !editForm.name.trim()) {
      if (isAdd) return this.showAddFieldError('name', '请填写商品名称', 'product-add-name')
      this.onProductSectionTap({ currentTarget: { dataset: { section: 'details' } } })
      wx.showToast({ title: '商品名称不能为空', icon: 'none' })
      return
    }
    const price = exactNumber(editForm.price)
    if (price === null) {
      if (isAdd) return this.showAddFieldError('price', '请填写有效的售价', 'product-add-price')
      this.onProductSectionTap({ currentTarget: { dataset: { section: 'pricing' } } })
      wx.showToast({ title: '请输入正确的售价', icon: 'none' })
      return
    }
    const deposit = blankNumber(editForm.deposit) ? 0 : exactNumber(editForm.deposit)
    const quantity = blankNumber(editForm.quantity) ? null : exactNumber(editForm.quantity)
    if (isAdd && editForm.category === 1 && (deposit === null || deposit <= 0)) {
      return this.showAddFieldError('deposit', '桶装水需要填写大于 0 的桶押金', 'product-add-deposit')
    }
    const compatibilityPrice = editTickets ? retailCompatibilityPrice(this.data.pkgRows || [], editForm.ticketPrice) : editForm.ticketPrice
    const ticketPrice = blankNumber(compatibilityPrice) ? null : exactNumber(compatibilityPrice)
    if (deposit === null || (editForm.ticketEnabled && !blankNumber(editForm.ticketPrice) && ticketPrice === null)) {
      wx.showToast({ title: '请输入完整的数字金额', icon: 'none' })
      return
    }
    if (!blankNumber(editForm.quantity) && (quantity === null || !Number.isSafeInteger(quantity) || quantity < 0)) {
      if (isAdd) return this.showAddFieldError('quantity', '库存须填写非负整数', 'product-add-quantity')
      wx.showToast({ title: '库存须填写非负整数', icon: 'none' })
      return
    }
    if (isAdd && this.data.addFieldError) this.setData({ addFieldError: null })
    const rows = productCopy(this.data.pkgRows || [])
    if (editTickets) editForm.ticketPrice = retailCompatibilityPrice(rows, editForm.ticketPrice)
    if (editTickets) {
      const packageError = ticketPackageValidationError(rows)
      if (packageError) {
        this.onProductSectionTap({ currentTarget: { dataset: { section: 'pricing' } } })
        this.setData({ pkgValidationError: packageError, showAdvancedSales: true })
        wx.showToast({ title: packageError, icon: 'none' }); return
      }
    }
    const payload = {
      name: editForm.name.trim(),
      brand: editForm.brand || '',
      spec: editForm.spec || '',
      category: editForm.category || 1,
      price,
      deposit,
      enabled: editForm.enabled ? 1 : 0,
      ticketEnabled: editForm.ticketEnabled ? 1 : 0,
      priorityDisplay: editForm.priorityDisplay ? 1 : 0,
      imageUrl: editForm.imageUrl || '',
      imageObjectName: editForm.imageObjectName || '',
      description: editForm.description || ''
    }
    if (editTickets && !blankNumber(editForm.ticketPrice)) {
      payload.ticketPrice = ticketPrice
    }
    if (isAdd && !blankNumber(editForm.quantity)) {
      payload.quantity = quantity
    }
    if (!isAdd) {
      // A station-owned product now has one price editor. Keep its visible effective prices
      // as the owned product's prices and clear former station overrides in the same PUT.
      payload.salePrice = 0
      payload.depositPrice = 0
    }

    const proof = this.productSaveProof('edit', isAdd ? 'new' : editId)
    if (!this.productSaveCurrent(proof)) { wx.showToast({ title: '身份或商品已变化，请重新进入', icon: 'none' }); return }
    const flight = this._productSaveFlight = {}
    let creation = null, createDispatched = false
    this.setData({ saving: true, productSaveError: '' })
    try {
      if (isAdd) {
        // createMyProduct 返回的是新建商品的 id（Result<Long>）—— 拿到它才能把档位挂上去，
        // 否则「新建商品」这一步永远配不出档位，站长还得回头去水票档位页补一次
        creation = { version: 1, key: creationKey(), phase: 'create-unknown', productId: null, draftId: this._uploadDraftId || '',
          name: payload.name, rows: editTickets ? rows : [], nextRow: 0 }
        this.writeProductCreation(creation)
        if (!this.productSaveCurrent(proof)) throw saveScopeError()
        createDispatched = true
        const created = await createMyProduct(payload), newId = productIdOf(created && created.data)
        if (!newId || created && created.code != null && created.code !== 0) throw Object.assign(Error('新建结果暂未查到，请查看商品目录，勿重复新建'), { malformedResponse: true })
        // 已取得可信ID即进入第二阶段；即使档位失败或页面离开，原商品编号也不得丢失。
        creation.productId = newId; creation.phase = 'packages-pending'
        this.writeProductCreation(creation)
        if (!this.productSaveCurrent(proof)) throw saveScopeError()
        this.setData({ isAdd: false, editId: newId, pkgProductId: newId })
        proof.targetId = newId
        await this.savePkgRows(newId, creation.rows, () => this.productSaveCurrent(proof), index => {
          creation.nextRow = index; this.writeProductCreation(creation)
        })
        if (!this.productSaveCurrent(proof)) throw saveScopeError()
        this.clearProductCreation(creation)
        this.syncProductCreationRecovery()
        wx.showToast({ title: '已创建', icon: 'success' })
      } else {
        const res = await updateMyProduct(editId, payload)
        if (!this.productSaveCurrent(proof)) throw saveScopeError()
        this.toastWarnings(res)
        if (editTickets) await this.savePkgRows(editId, rows, () => this.productSaveCurrent(proof))
        if (!this.productSaveCurrent(proof)) throw saveScopeError()
        wx.showToast({ title: this.data.warningsInline.length ? '已保存，请核对价格' : '已保存', icon: this.data.warningsInline.length ? 'none' : 'success' })
      }
      this._productEditorClosed = true
      this._closedProductEditor = null
      this.setData({ showEdit: false, productEditorResume: false,
        ...(isAdd ? { tab: 'selected', keyword: '', quick: '', category: 0, brandFilter: '', brandIndex: 0, showProductFilters: false } : {}) })
      this.loadData()
    } catch (err) {
      if (creation && !creation.productId && (!createDispatched || !saveOutcomeUnknown(err) && !err.productSaveScopeChanged)) {
        try { this.clearProductCreation(creation); creation = null } catch (_) { /* 清理失败仍保留阻断，不另建。 */ }
      }
      if (this.productSaveCurrent(proof)) {
        try { this.syncProductCreationRecovery() } catch (_) { /* 保留原记录核实提示。 */ }
        const message = creation && creation.productId ? '商品 #' + creation.productId + ' 已创建，原保存进度仍待核对。' + err.message
          : creation && createDispatched ? '原商品创建结果待核实，请先核对目录，勿重复新建。'
            : !createDispatched && isAdd ? '原建档记录未能保存，尚未提交。' + err.message : err.message || '保存失败'
        this.setData({ productSaveError: message })
        wx.showToast({ title: message, icon: 'none' })
      }
    } finally {
      if (this._productSaveFlight === flight) { this._productSaveFlight = null; if (!this._productDestroyed) this.setData({ saving: false }) }
    }
  },

  /** 停用本站自定义商品（软删：历史订单/桶账仍能引用它） */
  onDeactivate(e) {
    if (this.productWriteLocked()) return
    const item = e.currentTarget.dataset.item, session = productSession()
    if (!item || Number(item.ownerStationId) !== Number((getApp().globalData.userInfo || {}).stationId)) return
    showBusinessModal({ cancelColor: '#637083',
      title: '移除商品',
      content: '移除后本站顾客看不到它，历史订单仍保留。确认移除？',
      confirmText: '移除',
      confirmColor: '#BD3328',
      success: (res) => {
        if (!res.confirm || !sameProductSession(session) || this.productWriteLocked()) return
        deleteMyProduct(item.id)
          .then(() => {
            if (!sameProductSession(session)) return
            wx.showToast({ title: '已移除', icon: 'success' })
            this.loadData()
          })
          .catch(err => wx.showToast({ title: err.message || '操作失败', icon: 'none' }))
      }
    })
  },

  /** 上报本站商品，供审核是否纳入通用目录 */
  onSubmitToPlatform(e) {
    const item = e.currentTarget.dataset.item, owner=productSession()
    if (!item || this.productWriteLocked() || [0,2].includes(item.status) || Number(item.ownerStationId)!==Number((getApp().globalData.userInfo||{}).stationId)) return
    showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
      title: '上报商品',
      editable: true,
      placeholderText: '补充说明（规格/品牌/进货渠道等，可留空）',
      confirmText: '上报',
      success: (res) => {
        if (!res.confirm || !sameProductSession(owner) || this.productWriteLocked()) return
        submitMyProduct(item.id, res.content || '')
          .then(() => {if(sameProductSession(owner)){wx.showToast({title:'已上报，等待审核',icon:'success',duration:2000});this.loadData();if(this.data.showSubmissions)this.onOpenSubmissions()}})
          .catch(err => {if(sameProductSession(owner))wx.showToast({title:err.message||'上报结果待核实',icon:'none'})})
      }
    })
  },

  /**
   * 打开平台预设图选择面板。
   *
   * 产品口径（docs/design/14）：平台提供一套**统一商品图**，站长不必自己拍照上传 ——
   * 这样顾客端看到的是同一套视觉，不会出现各站五花八门的糊图。
   * 后端下发包内路径或COS签名预览，并分开提供持久对象键。
   */
  async openPresetPicker() {
    if (this.data.productInactive) return
    if (this.data.showSetting && !this.data.stationImageEditable) { wx.showToast({ title: '本站图片编辑尚未就绪，请重新读取商品', icon: 'none' }); return }
    if (this.data.productCreationPending) return
    this.refreshProductImageState()
    if (this.data.saving || this.data.productImageBusy) return
    if (!this.data.showPresetPicker) {
      this.setData({ showPresetPicker: true, presetGroup: GROUPS[0], presetTemplateMode: false })
      this.refreshPresetGallery()
    }
    if (this.data.presetReady || this.data.presetLoading) return
    const owner = productSession()
    this.setData({ presetLoading: true, presetError: '', presetReady: false })
    try {
      const res = await getPresetImages()
      if (!res || res.code !== 0 || !Array.isArray(res.data)) throw new Error('图库资料未读取')
      if (!sameProductSession(owner) || this._productDestroyed) return
      this.setData({ presetImages: res.data, presetReady: true }, () => {
        if (this.data.tab === 'all') this.refreshDirectory()
        if (this.data.showPresetPicker) this.refreshPresetGallery()
      })
    } catch (_) {
      if (sameProductSession(owner) && !this._productDestroyed) this.setData({ presetError: '平台图片未加载' })
    } finally {
      if (!this._productDestroyed) this.setData({ presetLoading: false })
    }
  },

  openPhotoTemplates() {
    if (this.productWriteLocked() || this.data.loading || this.data.loadError || !getApp().canAccessStationBusiness()) return
    this.setData({ showPresetPicker: true, presetGroup: GROUPS[0], presetTemplateMode: true })
    this.refreshPresetGallery()
  },

  refreshPresetGallery(group = this.data.presetGroup) {
    const templates = publishedTemplates(this.data.presetImages)
    const images = photoGallery(templates, this.data.presetImages, this.data.presetTemplateMode, this.data.brokenImages)
    this.setData({ presetGroup: group, visiblePresetImages: group === GROUPS[0] ? images : images.filter(item => item.group === group) })
  },

  onPresetGroupChange(e) {
    const group = e.currentTarget.dataset.group
    if (GROUPS.includes(group)) this.refreshPresetGallery(group)
  },

  closePresetPicker() {
    this.setData({ showPresetPicker: false })
  },

  openArchivePhotos(e) {
    const { key } = e.currentTarget.dataset
    const item = publishedTemplates(this.data.presetImages).find(row => row.id === key)
    if (item && item.photos?.length) this.setData({ archivePhoto: { name: item.name, note: item.archiveNote || '', photos: item.photos, index: 0 } })
  },

  onArchivePhotoChange(e) {
    if (this.data.archivePhoto) this.setData({ 'archivePhoto.index': e.detail.current })
  },

  closeArchivePhotos() {
    this.setData({ archivePhoto: null })
  },

  /**
   * 选中某张预设图。
   *
   * 预览写imageUrl；COS图另存objectName。包内路径仍保留旧契约，
   * 不能把临时预览URL当对象键或从URL反推对象键。
   */
  onPickPresetImage(e) {
    if (this.data.showSetting && !this.data.stationImageEditable) { wx.showToast({ title: '本站图片编辑尚未就绪，请重新读取商品', icon: 'none' }); return }
    if (this.data.productCreationPending) return
    this.refreshProductImageState()
    if (this.data.saving || this.data.productImageBusy) return
    const { key, path, objectName = '' } = e.currentTarget.dataset
    if (!isProductPhoto(path, this.data.brokenImages)) return
    if (this.data.presetTemplateMode) {
      if (this.productWriteLocked() || !getApp().canAccessStationBusiness()) return
      const templates = publishedTemplates(this.data.presetImages)
      const template = templates.find(item => item.id === key)
      if (!template) return
      if (template.referenceOnly) return this.openArchivePhotos(e)
      if (template.specOptions && template.specOptions.length) {
        this._choiceTemplates = templates
        this._choiceRows = catalogChoices(this.data.list, templates, this.data.brokenImages)
        this.setData({ showPresetPicker: false, showWaterTemplates: true,
          productChoice: choiceState(this._choiceRows, template.brand, template.waterType) })
        if (typeof wx.pageScrollTo === 'function') wx.pageScrollTo({ selector: '.water-templates', duration: 200 })
        return
      }
      const matches = publicTemplateMatches(template, this.data.list)
      if (!matches.length) return this.openWaterTemplateDraft(template)
      // 目录已有同款时回到预览。只有站长明确点“选用商品”才登记到本站。
      this._choiceTemplates = templates
      this._choiceRows = catalogChoices(this.data.list, templates, this.data.brokenImages)
      const choice = this._choiceRows.find(row => row.productId === matches[0].id)
      if (!choice) return
      this.setData({ showPresetPicker: false, showWaterTemplates: true,
        productChoice: choiceState(this._choiceRows, choice.brand, choice.model, choice.spec) })
      return
    }
    this.setData({
      'editForm.imageUrl': path,
      'editForm.imageObjectName': objectName,
      productImagePreviewUrl: '',
      showPresetPicker: false
    })
    this._productImageFailure = null
    this._productPreviewUnavailable = null
    this.refreshProductImageState()
  },

  onRetryProductImage() {
    this.refreshProductImageState()
    if (this.data.productImageState !== 'failed' || !this.data.productImagePreviewUrl) return
    return this.uploadImage(this.data.productImagePreviewUrl)
  },

  onCopyProductImageProblem() {
    if (this.data.productImageState !== 'failed' || !this._productEditOwner || !sameProductSession(this._productEditOwner)) return
    const diagnostic = this._productImageFailure && this._productImageFailure.diagnostic
    wx.setClipboardData({ data: diagnosticText(diagnostic),
      success: () => wx.showToast({ title: '问题信息已复制', icon: 'none' }),
      fail: () => wx.showToast({ title: '未能复制，请重试', icon: 'none' }) })
  },

  async uploadImage(event) {
    if (this.data.showSetting && !this.data.stationImageEditable) { wx.showToast({ title: '本站图片编辑尚未就绪，请重新读取商品', icon: 'none' }); return }
    if (this.data.productCreationPending) return
    this.refreshProductImageState()
    if (this.data.saving || this.data.productImageBusy) return
    const currentImageTarget = () => this.data.isAdd ? 'new' : Number(this.data.editId)
    const imageTarget = currentImageTarget()
    let uploadDraftId
    try { uploadDraftId = uploadDraft({ kind: 'product-image', id: imageTarget }) }
    catch (error) { wx.showToast({ title: '暂时无法选择图片，请重试', icon: 'none' }); return }
    this._uploadDraftId = uploadDraftId
    this.refreshProductImageState()
    const retryPath = typeof event === 'string' ? event : null
    const task = { session: productSession(), draftId: uploadDraftId, epoch: this._productEditEpoch || 0, phase: 'selecting',
      choice: this._productImageChoiceSeq = (this._productImageChoiceSeq || 0) + 1 }
    this._productImageTask = task
    this.rememberProductImageDraft()
    const current = () => this._productImageTask === task && sameProductSession(task.session) && currentImageTarget() === imageTarget
      && this._uploadDraftId === uploadDraftId && task.epoch === (this._productEditEpoch || 0)
    const settled = () => {
      if (this._productImageTask === task) this._productImageTask = null
      if (sameProductSession(task.session)) {
        this.refreshProductImageState()
      }
    }
    this.refreshProductImageState()
    try {
    const pickerOptions = {
      count: 1,
      onPickerSettled: settled,
      success: async (res) => {
        if (!current()) { settled(); return }
        const tempFile = res.tempFilePaths[0]
        task.phase = 'uploading'
        this._productImageFailure = null
        // 临时选图只用于当前草稿预览；结果未确认前绝不写进可保存的 URL / 对象键。
        this.setData({ productImagePreviewUrl: tempFile })
        this.rememberProductImageDraft()
        this.refreshProductImageState()
        try {
          const uploadRes = await upload({
            filePath: tempFile, session: res.uploadSession,
            url: API.GENERAL_UPLOAD,
            intent: { kind: 'product-image', id: imageTarget, draftId: uploadDraftId },
            name: 'file'
          })
          if (!isUploadSessionCurrent(res.uploadSession) || !sameProductSession(task.session)) return
          if (uploadRes.code === 0) {
            const imageUrl = typeof uploadRes.data === 'string' ? uploadRes.data : ''
            const snapshots = this._productEditorDrafts, key = task.session.key + ':' + uploadDraftId
            const saved = snapshots && snapshots.get(key)
            if (saved && saved._imageChoice === task.choice) {
              saved.editForm.imageUrl = imageUrl; saved.editForm.imageObjectName = uploadRes.objectName
              saved._imageFailed = false; saved._previewUnavailable = !!uploadRes.previewUnavailable; snapshots.set(key, saved)
            }
            if (!current()) return
            this._productPreviewUnavailable = uploadRes.previewUnavailable ? { draftId: uploadDraftId } : null
            this.setData({ 'editForm.imageUrl': imageUrl, 'editForm.imageObjectName': uploadRes.objectName })
            wx.showToast({ title: uploadRes.previewUnavailable ? '图片已上传，预览暂不可用' : '图片上传成功', icon: uploadRes.previewUnavailable ? 'none' : 'success' })
          } else {
            throw new Error('图片上传失败，请重试')
          }
        } catch (err) {
          // 仅固定诊断码/数值状态可出日志；不得带本地路径、预览URL、账号或服务原文。
          const diagnostic = uploadDiagnostic(err)
          console.warn('[product-image-upload]', diagnostic)
          if (!isUploadSessionCurrent(res.uploadSession) || !sameProductSession(task.session)) return
          const snapshots = this._productEditorDrafts, savedKey = task.session.key + ':' + uploadDraftId
          const saved = snapshots && snapshots.get(savedKey)
          if (saved && saved._imageChoice === task.choice) { saved._imageFailed = true; saved._imageDiagnostic = diagnostic; snapshots.set(savedKey, saved) }
          if (!current()) return
          this._productImageFailure = { draftId: uploadDraftId, diagnostic }
          wx.showToast({ title: '图片上传失败，可重试', icon: 'none' })
        } finally {
          settled()
        }
      }
    }
    const accepted = retryPath ? (await pickerOptions.success({ tempFilePaths: [retryPath], uploadSession: captureSession() }), true) : chooseImages(pickerOptions)
    if (accepted === false) settled()
    } catch (error) {
      if (current()) { this._productImageFailure = { draftId: uploadDraftId }; wx.showToast({ title: error.message || '选取图片失败', icon: 'none' }) }
      settled()
    }
  },

  /**
   * 站级价提醒（非阻断）：后端返回 warnings 时只提示，不当失败处理。
   * 口径见 docs/design/12 §4.4：站间允许差价，这里只防手滑填错。
   *
   * [P0 优化] 原实现一律弹**阻断式** showModal，把"保存成功"这件事也变成了要先点确认。
   * 现在改成：行内展示（`warningsInline`，弹窗里一直看得到）+ toast 一句；
   * 只有偏离到 **10 倍以上**（明显的录入事故）才弹一次 modal。
   */
  toastWarnings(res) {
    const warnings = (res && res.data && res.data.warnings) || []
    if (!warnings.length) {
      this.setData({ warningsInline: [] })
      return
    }
    this.setData({ warningsInline: warnings })
    const times = warnings.map(w => {
      const m = String(w).match(/参考价的\s*([\d.]+)\s*倍/)
      return m ? parseFloat(m[1]) : 0
    })
    if (times.some(t => t >= 10)) {
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
        title: '价格请再核对一次',
        content: warnings.join('\n'),
        showCancel: false,
        confirmText: '我知道了'
      })
      return
    }
    // 保存调用方统一反馈；价格原因持续显示在目录顶部，避免连续toast覆盖。
  }
})
