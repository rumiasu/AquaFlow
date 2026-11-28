const api = require('../../../api/asset-claims')
const { getPublicStations } = require('../../../api/station')
const { stationStorage } = require('../../../utils/storage')
const { captureSession, isCurrentSession } = require('../../../utils/token')
const claim = require('../../../utils/asset-claim')
const photo = require('../../../utils/claim-photo')
const emptyForm = () => ({ depositBalance: '', note: '', items: [] })
const copy = value => JSON.parse(JSON.stringify(value))
// 草稿只保留可认领资产，旧实物字段不转成 0，也不推算成我的桶。
const assetItems = rows => rows.map(row => { const item = { ...row }; delete item.held; return item })
const selectorItems = (catalog, rows) => catalog.map(p => ({ id: p.id, name: p.name, spec: p.spec, image: p.imageUrl, priceText: rows.some(r => r.productId === p.id) ? '再点可取消' : '添加到清单', selected: rows.some(r => r.productId === p.id) }))
const appearance = require('../../../utils/spring-appearance')

Page({
  data: { claimView: 'apply', showClaimGuide: false, claimGuideImageFailed: false, showCatalog: false, expandedRecord: null, loading: false, ready: false, error: '', notice: '', stations: [], stationsError: '', stationId: null,
    stationName: '请选择认领水站', catalog: [], selectorCatalog: [], catalogReady: false, productIndex: -1, records: [],
    form: emptyForm(), pending: false, submitting: false, canCreate: false },
  onToggleClaimGuide() { this.setData({ showClaimGuide: !this.data.showClaimGuide }) },
  onClaimGuideImageError() { this.setData({ claimGuideImageFailed: true }) },
  onLoad(options) { this._initialStation = claim.id(options && options.stationId) },
  onShow() {
    appearance.show(this)
    if (this._unloaded) return
    const app = getApp(), session = captureSession(), customer = claim.id(session.customerId)
    const owner = app.globalData.isLogin && customer ? 'customer:' + customer : null
    this.setData({ needLogin: !owner })
    this._hidden = false; this._epoch = (this._epoch || 0) + 1; this._intent = null
    if (!owner) {
      this._actor = null; this._intent = null
      this.setData({ ready: false, loading: false, records: [], form: emptyForm(), pending: false, submitting: false,
        catalog: [], selectorCatalog: [], canCreate: false, error: '请先以客户身份登录后查看历史资产认领' }); return
    }
    if (this._actor !== owner || !this._session || !isCurrentSession(this._session)) {
      const station = stationStorage.get()
      this._stationId = this._initialStation || claim.id(station && station.id)
      this._actor = owner
      this.setData({ claimView: 'apply', expandedRecord: null, form: this.readDraft(this._stationId), records: [], catalog: [], selectorCatalog: [], stations: [], canCreate: false, notice: '', pending: false })
    }
    this._actor = owner; this._customer = customer; this._session = session
    this.setData({ stationId: this._stationId, stationName: this._stationId ? '水站编号：' + this._stationId : '请选择认领水站', submitting: false, photoUploading: !!this._photoFlight })
    return Promise.all([this.loadStations(), this.load()])
  },
  context(read) { return { session: this._session, actor: this._actor, station: this._stationId, epoch: this._epoch, read } },
  draftKey(station) { return 'asset-claim-draft:' + this._actor + ':' + station },
  readDraft(station) {
    if (!station || !this._actor) return emptyForm()
    try { const draft = wx.getStorageSync(this.draftKey(station)); return draft && Array.isArray(draft.items) ? { ...draft, items: assetItems(draft.items) } : emptyForm() }
    catch (_) { return emptyForm() }
  },
  saveDraft(form) {
    if (!this._actor || !this._stationId) return true
    try { wx.setStorageSync(this.draftKey(this._stationId), copy(form)); return true }
    catch (_) { this.setData({ notice: '草稿未能保存，切换水站前请先提交或记下填写内容。' }); return false }
  },
  current(c) { return !!c && !this._hidden && !this._unloaded && c.actor === this._actor && c.station === this._stationId
    && c.epoch === this._epoch && isCurrentSession(c.session) && (c.read == null || c.read === this._read) },
  onHide() { appearance.hide(this); this._hidden = true; this._epoch = (this._epoch || 0) + 1 },
  onUnload() { appearance.hide(this); this.onHide(); this._unloaded = true },
  async loadStations() {
    const c = this.context(), sequence = this._stationRead = (this._stationRead || 0) + 1
    try {
      const rows = claim.data(await getPublicStations())
      if (!this.current(c) || sequence !== this._stationRead) return
      if (!Array.isArray(rows) || rows.some(r => !r || !claim.id(r.id))) throw Error('stations')
      const stations = rows.map(r => ({ id: claim.id(r.id), name: r.name || '水站编号：' + r.id }))
      this.setData({ stations, stationsError: '', stationName: (stations.find(r => r.id === this._stationId) || {}).name
        || (this._stationId ? '水站编号：' + this._stationId : '请选择认领水站') })
    } catch (e) { if (this.current(c) && sequence === this._stationRead) this.setData({ stationsError: '可选水站暂未加载，请重试' }) }
  },
  async load() {
    if (!this._actor || !this.current(this.context())) return
    const c = this.context(this._read = (this._read || 0) + 1)
    const previousRecords = this.data.records.length > 0
    this.setData({ loading: true, ready: false, canCreate: false, error: '', catalogReady: false })
    if (!c.station) { this.setData({ loading: false, records: [], catalog: [], error: '请先选择需要认领的水站' }); return }
    try {
      this._intent = claim.read(this._actor, 'station:' + c.station)
      this.setData({ pending: !!this._intent })
      const [history, catalog] = await Promise.allSettled([api.mine(c.station), api.products(c.station)])
      if (!this.current(c)) return
      if (history.status !== 'fulfilled') throw history.reason
      let products = [], catalogError = ''
      try { if (catalog.status !== 'fulfilled') throw catalog.reason; products = claim.catalog(catalog.value) }
      catch (e) { catalogError = claim.errorText(e, '认领商品暂时无法加载，请重试或联系水站') }
      const records = claim.records(history.value, { stationId: c.station, customerId: this._customer }, products)
      if (this._intent) {
        const found = records.find(r => r.clientToken === this._intent.body.clientToken)
        if (found) {
          if (JSON.stringify(found.body) !== JSON.stringify(this._intent.body)) throw Object.assign(Error('原申请与查回清单不一致，请联系水站'), { localClaimError: true })
          claim.clear(this._intent); this._intent = null; this.saveDraft(emptyForm()); this.setData({ form: emptyForm() })
        }
      }
      const pending = !!this._intent, active = records.some(r => r.status !== 'REJECTED')
      this.setData({ ready: true, catalogReady: !catalogError, catalog: products, selectorCatalog: selectorItems(products, this.data.form.items), records, error: catalogError,
        pending, submitting: false, canCreate: !catalogError && !pending && !active,
        ...(active && !pending && !previousRecords ? { claimView: 'records' } : {}) })
      if (pending) this.setData({ form: { ...this._intent.body, items: this._intent.body.items.map(r => ({ ...r,
        name: (products.find(p => p.id === r.productId) || {}).name || '历史商品',
        rights: String(r.rights), tickets: String(r.tickets), unitPrice: r.unitPrice || '' })) },
        notice: '上次提交结果待确认，可重试原申请。' })
    } catch (e) { if (this.current(c)) this.setData({ ready: false, canCreate: false,
      error: (previousRecords ? '以下为上次读取的认领记录。' : '') + claim.errorText(e, '认领记录暂时无法加载，请重试或联系水站') }) }
    finally { if (this.current(c)) this.setData({ loading: false, submitting: false }) }
  },
  onRetry() { if (!this.data.loading && !this._flight) return this.load() },
  onLogin() { wx.navigateTo({ url: '/pages/login/index' }) },
  async onStation(e) {
    if (this._flight || this._photoFlight || this.data.submitting || !this.current(this.context())) return
    const index = Number(e.detail.value), station = this.data.stations[index]
    if (!Number.isInteger(index) || !station) return
    if (!this.saveDraft(this.data.form)) return
    this._stationId = station.id; this._epoch++; this._intent = null
    this.setData({ stationId: station.id, stationName: station.name, claimView: 'apply', records: [], catalog: [], selectorCatalog: [], form: this.readDraft(station.id), pending: false,
      notice: '', productIndex: -1, showCatalog: false, expandedRecord: null, canCreate: false }); return this.load()
  },
  onToggleCatalog() { if (wx.hideKeyboard) wx.hideKeyboard({}); this.setData({ showCatalog: !this.data.showCatalog }) },
  onClaimView(e) {
    const view = e.currentTarget.dataset.view
    if ((view !== 'apply' && view !== 'records') || this._flight || this._photoFlight) return
    if (wx.hideKeyboard) wx.hideKeyboard({})
    this.setData({ claimView: view })
  },
  onToggleRecord(e) { const id = e.currentTarget.dataset.id; this.setData({ expandedRecord: this.data.expandedRecord === id ? null : id }) },
  onProduct(e) { const n = Number(e.detail.value); if (this.data.canCreate && Number.isInteger(n) && this.data.catalog[n]) this.setData({ productIndex: n }) },
  onImageError(e) {
    const n = Number(e.currentTarget.dataset.index), catalog = this.data.catalog.slice()
    if (Number.isInteger(n) && catalog[n]) { catalog[n] = { ...catalog[n], imageUrl: '' }; this.setData({ catalog }) }
  },
  onSelectCatalog(e) {
    if (!this.data.canCreate || this.data.submitting || this._flight || this.data.pending || !this.current(this.context())) return
    const id = Number(e && e.detail && e.detail.id), index = this.data.catalog.findIndex(p => p.id === id)
    // 2026-11-08：已选商品不能禁用，否则重复点击静默无效，只能到长表单底部移除。
    const selected = this.data.form.items.findIndex(r => r.productId === id)
    if (selected >= 0) return this.onRemoveProduct({ currentTarget: { dataset: { index: selected } } })
    if (index >= 0) this.onAddProduct({ currentTarget: { dataset: { index } } })
  },
  onAddProduct(e) {
    if (!this.data.canCreate || this._flight || this.data.pending) return
    const index = e && e.currentTarget && e.currentTarget.dataset.index
    const p = this.data.catalog[index == null ? this.data.productIndex : Number(index)]
    if (!p || this.data.form.items.some(r => r.productId === p.id) || this.data.form.items.length >= 100) {
      wx.showToast({ title: '请选择未添加的商品', icon: 'none' }); return
    }
    const form = { ...this.data.form, items: this.data.form.items.concat({ productId: p.id, name: p.name, spec: p.spec, category: p.category,
      rights: '0', tickets: '0', unitPrice: '' }) }
    this.setData({ form, productIndex: -1, selectorCatalog: selectorItems(this.data.catalog, form.items) }); this.saveDraft(form)
  },
  onRemoveProduct(e) {
    if (!this.data.canCreate || this._flight || this.data.pending) return
    const n = Number(e.currentTarget.dataset.index)
    if (Number.isInteger(n) && n >= 0 && n < this.data.form.items.length) {
      const form = { ...this.data.form, items: this.data.form.items.filter((r, i) => i !== n) }
      if (!this.saveDraft(form)) return
      this.setData({ form, selectorCatalog: selectorItems(this.data.catalog, form.items) })
    }
  },
  onField(e) {
    if (!this.data.canCreate || this.data.pending || this._flight) return
    const { field, index } = e.currentTarget.dataset, form = copy(this.data.form)
    if (index == null && ['note', 'depositBalance'].includes(field)) form[field] = e.detail.value
    else if (Number.isInteger(Number(index)) && form.items[Number(index)] && ['rights', 'tickets', 'unitPrice'].includes(field)) form.items[Number(index)][field] = e.detail.value
    else return
    this.setData({ form }); this.saveDraft(form)
  },
  onChoosePhoto() {
    if (!this.data.canCreate || this._flight || this._photoFlight || this.data.pending) return
    const c = this.context(), picking = {}; this._photoFlight = picking
    if (wx.hideKeyboard) wx.hideKeyboard({})
    try {
      wx.chooseImage({ count: 1, sizeType: ['compressed'], sourceType: ['album', 'camera'],
        success: result => {
          if (!this.current(c) || !result.tempFilePaths || !result.tempFilePaths[0]) return
          const form = { ...this.data.form, photoPath: result.tempFilePaths[0], photoConfirmed: false,
            photoToken: 'claim-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) }
          this.setData({ form, notice: '' }); const saved = this.saveDraft(form)
          this._photoFlight = null; if (saved) this.onRetryPhoto()
        },
        fail: error => { if (this.current(c) && !/cancel/i.test(error && error.errMsg || '')) this.setData({ notice: '选择照片失败，请重试。' }) },
        complete: () => { if (this._photoFlight === picking) this._photoFlight = null }
      })
    } catch (_) { this._photoFlight = null; this.setData({ notice: '选择照片失败，请重试。' }) }
  },
  async onRetryPhoto() {
    if (!this.current(this.context()) || this._flight || this._photoFlight || this.data.pending || !this.data.form.photoPath || !this.data.form.photoToken) return
    const c = this.context(), form = this.data.form, flight = {}; this._photoFlight = flight
    if (!this.saveDraft(form)) { this._photoFlight = null; return }
    this.setData({ photoUploading: true, notice: '' })
    try {
      let result = await photo.lookup(c.station, form.photoToken)
      if (!this.current(c)) return
      if (!result.exists) result = await photo.upload(form.photoPath, c.station, form.photoToken)
      if (!this.current(c)) return
      if (!result.exists) throw Error('照片未保存')
      const next = { ...this.data.form, photoConfirmed: true }
      this.setData({ form: next, notice: result.url ? '照片已添加。' : '照片已保存，预览暂不可用。' }); this.saveDraft(next)
    } catch (_) { if (this.current(c)) this.setData({ notice: '照片未能确认，请重试或移除照片；填写内容已保留。' }) }
    finally { if (this._photoFlight === flight) { this._photoFlight = null; if (!this._hidden && !this._unloaded && this._actor === c.actor && isCurrentSession(c.session)) this.setData({ photoUploading: false }) } }
  },
  onRemovePhoto() {
    if (this._photoFlight || this._flight || this.data.pending || !this.data.canCreate) return
    const form = { ...this.data.form, photoPath: '', photoToken: '', photoConfirmed: false }
    if (!this.saveDraft(form)) return
    this.setData({ form, notice: '' })
  },
  async onSubmit() {
    if (!this.data.canCreate || this._flight || this._photoFlight || !this.current(this.context())) return
    if (this.data.form.photoPath && !this.data.form.photoConfirmed) { this.setData({ notice: '请先重试或移除照片。' }); return }
    try {
      const body = claim.body({ ...this.data.form, items: assetItems(this.data.form.items), stationId: this._stationId, confirmed: true,
        clientToken: this.data.form.photoToken || 'claim-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) })
      this._intent = claim.prepare(this._actor, 'station:' + this._stationId, 'SUBMIT', body)
      return this.send(this._intent)
    } catch (e) { this.setData({ error: claim.errorText(e, '原申请未能保存，请重试') }) }
  },
  onRecover() { if (this._intent && this._intent.actor === this._actor && this._intent.target === 'station:' + this._stationId
    && this.data.ready && !this._flight) return this.send(this._intent) },
  async send(intent) {
    const c = this.context(this._read), flight = {}; if (!this.current(c) || this._flight || intent.actor !== c.actor || intent.target !== 'station:' + c.station) return
    this._flight = flight; this.setData({ submitting: true, pending: true, canCreate: false, notice: '', error: '' })
    let verified = false
    try {
      const response = await api.submit(copy(intent.body)); if (!this.current(c)) return
      const received = claim.record(claim.data(response), { stationId: c.station, customerId: this._customer, body: intent.body }, this.data.catalog)
      verified = true
      const records = [received].concat(this.data.records.filter(r => r.id !== received.id))
      this.setData({ records }); claim.clear(intent); this._intent = null
      this.saveDraft(emptyForm())
      this.setData({ pending: false, claimView: 'records', expandedRecord: received.id, form: emptyForm(), canCreate: this.data.catalogReady && !records.some(r => r.status !== 'REJECTED'),
        notice: received.status === 'PENDING' ? '申请已提交，待水站核对。' : '已查询到原申请结果，请查看记录。' })
    } catch (e) {
      if (!this.current(c)) return
      if (e.businessRejected && !verified) {
        try { claim.clear(intent); this._intent = null; this.setData({ pending: false, ready: false }) } catch (storageError) { e = storageError }
      }
      this.setData({ notice: claim.errorText(e, '提交结果待确认，可重试原申请。'), canCreate: false })
    } finally { if (this._flight === flight) { this._flight = null; if (this.current(c)) this.setData({ submitting: false }) } }
  }
})
