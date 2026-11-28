const { showBusinessModal } = require('../../../utils/business-dialog')
// 站长客户查询
const { getCustomers, getOfflinePaymentSummary, updateOfflinePayment,
        getEnterpriseApplies, reviewEnterpriseApply,
        getEnterpriseConfig, updateEnterpriseConfig, getMyStation } = require('../../../api/station-mgmt')
const { STORAGE_KEYS } = require('../../../utils/storage-keys')
const navigation = require('../../../utils/navigation')

const AVATAR_COLORS = ['#55758b', '#748994', '#957c61', '#a58176', '#80868b', '#877c8f']

// 与请求层相同的登录周期；普通 token 续期仍属同一周期。
function searchSession() {
  const app = getApp(), g = app.globalData || {}, u = g.userInfo || {}
  return { app, generation: app._loginGeneration || 0,
    identity: JSON.stringify([!!g.isLogin, u.staffId, u.role, u.stationId, u.bindStatus]) }
}

// 列表项前端派生展示字段（头像/脱敏等纯展示，不依赖后端）
function decorate(item) {
  const name = item.name || '?'
  item.avatarText = name.charAt(0)
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0
  item.avatarColor = AVATAR_COLORS[h % AVATAR_COLORS.length]
  const phone = item.phone || ''
  item.phoneMasked = phone.length === 11 ? phone.replace(/(\d{3})\d{4}(\d{4})/, '$1****$2') : (phone || '未填写')
  const knownNumber = v => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))
  item.totalOrders = knownNumber(item.totalOrders) ? item.totalOrders : '待核实'
  item.totalConsumptionText = knownNumber(item.totalConsumption) ? Number(item.totalConsumption).toFixed(2) : '待核实'
  item.depositBalanceText = knownNumber(item.depositBalance) ? Number(item.depositBalance).toFixed(2) : '待核实'
  item.customerLevel = item.customerLevel || '普通客户'
  item.customerLevelColor = item.customerLevelColor || '#909399'
  item.activityStatus = item.activityStatus || 'new'
  item.activityText = item.activityText || '新客'
  item.tagsList = item.tags ? String(item.tags).split(',').map(s => s.trim()).filter(Boolean) : []
  return item
}

const appearance = require('../../../utils/spring-appearance')

Page({
  data: {
    stationScopeLabel: '当前水站：名称未核实',
    stationScopeState: 'unverified',
    loading: true,
    loadError: '',
    searchDone: false,
    list: [],
    keyword: '',
    filterType: 'all', // all | 1 个人 | 2 企业
    // 货到付款开通弹窗（v48）：站长在"设置是否允许货到付款"的那一刻就要看到该客户欠了多少、
    // 为什么现在用不了（原因文案来自后端唯一判据，前端不自己编）
    codModal: { visible: false, customerId: null, customerName: '', orderCount: 0, overdueCount: 0, overdueAmount: '0.00', blockReason: '' },
    codForm: { enabled: false },
    // 企业身份（v50 审核 + v51 阈值）：**一个入口、一个弹窗、两个视图**（2026-09-19 IA 重组 C5）。
    //   · 只有配置读取成功且平台开关关闭，入口整行才不显示；未知配置提供局部重试。
    //   · entVisible / entView 是这一个弹窗的两个状态，**不要再加第二个弹窗**。
    entApplies: [],
    entAppliesState: 'unverified', // unverified | loading | ready（含成功空列表）| error
    entVisible: false,
    entView: 'review', // review 待审 | settings 阈值
    entSaving: false,
    // 企业身份提示阈值（v51）：站长按站配。平台总开关没有前端修改入口。
    entCfgState: 'unverified', // unverified | loading | ready | error；失败不推断平台关闭
    entCfg: { enabled: false, barrelThreshold: null, waterAmountThreshold: null, defaultBarrels: 30, usingDefault: true },
    entCfgText: '',
    entCfgSaving: false,
    entCfgForm: { barrels: '', amount: '' }
  },

  onLoad(options = {}) {
    this._openEnterpriseReview = options.tab === 'enterprise-review'
  },

  onShow() {
    appearance.show(this)
    this._customersHidden = false
    const app = getApp()
    if (!app.canAccessStationBusiness()) {
      app.routeByRole(true)
      return
    }
    if (this._codContext && !this.codContextCurrent(this._codContext)) this._closeCod()
    if (this._entCfgFormSession && !this.entCfgFormBelongsTo(searchSession())) {
      this._entCfgFormEdited = false
      this.setData({ entVisible: false, entCfgForm: { barrels: '', amount: '' } })
    }
    navigation.show(this)
    if (this._openEnterpriseReview) {
      this._openEnterpriseReview = false
      this.setData({ entVisible: true, entView: 'review' })
    }
    this.loadStationScope()
    return this.loadData()
  },

  onHide() {
    appearance.hide(this)
    navigation.hide(this)
    this._stationScopeSequence = (this._stationScopeSequence || 0) + 1
    this._stationScopeContext = null
    this._customersHidden = true
    if (this._codContext && !this._codContext.ready) this._closeCod()
    this._searchSequence = (this._searchSequence || 0) + 1
    this._pullSequence = (this._pullSequence || 0) + 1
    this._enterpriseSequence = (this._enterpriseSequence || 0) + 1
    this._enterpriseConfigSequence = (this._enterpriseConfigSequence || 0) + 1
  },
  onUnload() { appearance.hide(this); this.onHide(); this._closeCod(); navigation.dispose(this) },

  // 名称只作当前操作范围提示；授权仍由原登录守卫与服务端判定，不读缓存站名。
  stationScopeCurrent(context) {
    if (!context || this._customersHidden || this._stationScopeContext !== context
      || context.sequence !== this._stationScopeSequence) return false
    const now = searchSession(), old = context.session
    return old.app === now.app && old.generation === now.generation && old.identity === now.identity
  },

  currentStationScopeLabel() {
    if (this.stationScopeCurrent(this._stationScopeContext)) return this.data.stationScopeLabel
    const label = '当前水站：名称未核实'
    this.setData({ stationScopeLabel: label, stationScopeState: 'unverified' })
    return label
  },

  async loadStationScope() {
    const session = searchSession(), info = session.app.globalData && session.app.globalData.userInfo || {}
    const idText = String(info.stationId == null ? '' : info.stationId)
    const context = this._stationScopeContext = {
      sequence: this._stationScopeSequence = (this._stationScopeSequence || 0) + 1, session, idText
    }
    this.setData({ stationScopeLabel: '当前水站：名称未核实', stationScopeState: 'loading' })
    if (!/^[1-9]\d*$/.test(idText) || !Number.isSafeInteger(Number(idText))) {
      this.setData({ stationScopeState: 'unverified' })
      return
    }
    try {
      const res = await getMyStation()
      if (!this.stationScopeCurrent(context)) return
      const station = res && res.data
      if (!res || res.code !== 0 || !station
        || !Object.prototype.hasOwnProperty.call(station, 'id')
        || !Object.prototype.hasOwnProperty.call(station, 'name')
        || String(station.id) !== idText || typeof station.name !== 'string'
        || !station.name.trim()) throw new Error('水站名称未核实')
      this.setData({ stationScopeLabel: '当前水站：' + station.name.trim(), stationScopeState: 'ready' })
    } catch (err) {
      if (this.stationScopeCurrent(context)) this.setData({ stationScopeState: 'error' })
    }
  },

  onStationScopeRetry() {
    if (!this._customersHidden && this.data.stationScopeState !== 'loading') return this.loadStationScope()
  },

  onPullDownRefresh() {
    const pull = this._pullSequence = (this._pullSequence || 0) + 1
    const session = searchSession()
    return this.loadData().finally(() => {
      const now = searchSession()
      if (!this._customersHidden && pull === this._pullSequence && session.app === now.app
        && session.generation === now.generation && session.identity === now.identity) wx.stopPullDownRefresh()
    })
  },

  onKeywordInput(e) {
    this._searchSequence = (this._searchSequence || 0) + 1
    this.setData({ keyword: e.detail.value, list: [], loadError: '', loading: false, searchDone: false })
    if (this.data.entAppliesState === 'loading') this.setData({ entApplies: [], entAppliesState: 'unverified' })
    if (this.data.entCfgState === 'loading') this.setData({ entCfgState: 'unverified' })
  },

  onSearch() {
    return this.loadData()
  },

  onFilterType(e) {
    this.setData({ filterType: e.currentTarget.dataset.type })
    return this.loadData()
  },

  async loadData() {
    const app = getApp()
    // 冷启动时 globalData 可能尚未水合，需回退本地存储，否则列表一直空白
    const stationId = (app.globalData.userInfo && app.globalData.userInfo.stationId)
      || app.globalData.stationId
      || wx.getStorageSync(STORAGE_KEYS.STATION_ID)
      || null

    const sequence = this._searchSequence = (this._searchSequence || 0) + 1
    const session = searchSession(), keyword = this.data.keyword.trim(), filterType = this.data.filterType
    const current = () => {
      const now = searchSession()
      return !this._customersHidden && sequence === this._searchSequence
        && session.app === now.app && session.generation === now.generation && session.identity === now.identity
        && keyword === this.data.keyword.trim() && filterType === this.data.filterType
    }
    this.setData({ loading: true, list: [], loadError: '', searchDone: false })
    try {
      // 关键字交给服务端：站长认人靠地址，而「阳光81301」这种缩写与「八栋/8栋」的
      // 数字混用只有归一化之后才匹配得上（本地 includes 一定漏）。
      // 因此这里**不再**本地 filter name/phone —— 服务端已经把结果筛好了。
      // 企业身份待审与客户列表是两个独立请求，并行发；它自己吞掉异常，
      // 绝不能让"待审列表取不到"把客户列表也变成一片空白。
      const entTask = this.loadEnterpriseApplies(current)
      const cfgTask = this.loadEnterpriseConfig(current)
      const res = await getCustomers(stationId, keyword)
      if (!current()) return false
      let list = (res.data || []).map(decorate)
      if (filterType !== 'all') {
        const t = Number(filterType)
        list = list.filter(c => c.customerType === t)
      }
      this.setData({ list, searchDone: true, loading: false })
      await entTask
      await cfgTask
    } catch (err) {
      if (current()) this.setData({ list: [], loadError: err.message || '加载失败，请重试' })
    } finally {
      if (current()) this.setData({ loading: false })
    }
    return current()
  },

  /**
   * 本站待审的企业身份申请（v50）。
   *
   * 待审读取独立于客户查询；失败只在企业入口/弹窗说明并提供重试，不能冒充空列表。
   * 配置明确关闭才隐藏入口，不改变后端成功空列表契约。
   */
  async loadEnterpriseApplies(current = () => !this._customersHidden) {
    const sequence = this._enterpriseSequence = (this._enterpriseSequence || 0) + 1
    const searchSequence = this._searchSequence || 0, session = searchSession()
    const active = () => {
      const now = searchSession()
      return current() && !this._customersHidden && sequence === this._enterpriseSequence
        && searchSequence === (this._searchSequence || 0) && session.app === now.app
        && session.generation === now.generation && session.identity === now.identity
    }
    if (!active()) return
    this.setData({ entApplies: [], entAppliesState: 'loading' })
    try {
      const res = await getEnterpriseApplies()
      if (!active()) return
      if (!Array.isArray(res.data)) throw new Error('待审申请数据未核实')
      const list = res.data.map(a => {
        // 时间只用后端下发的 ISO 串做切片展示：不 new Date()、不做时区换算
        // （这是"谁什么时候申请的"，精度到分钟足够）
        a.applyTimeText = a.applyTime ? String(a.applyTime).replace('T', ' ').slice(0, 16) : ''
        a.statusText = a.statusText || '待审核'
        return a
      })
      this.setData({ entApplies: list, entAppliesState: 'ready' })
    } catch (err) {
      if (!active()) return
      console.warn('[Customers] 企业身份待审列表获取失败:', err.message)
      this.setData({ entApplies: [], entAppliesState: 'error' })
    }
  },

  onEntRetry() {
    if (this._customersHidden || this.data.entAppliesState === 'loading') return
    return this.loadEnterpriseApplies()
  },

  onCall(e) {
    const { phone } = e.currentTarget.dataset
    if (phone) wx.makePhoneCall({ phoneNumber: phone })
  },

  // 跳转客户画像/权限管理
  onManage(e) {
    this.currentStationScopeLabel()
    const { id } = e.currentTarget.dataset
    wx.navigateTo({ url: `/pages/station-mgmt/customers/detail/index?id=${id}` })
  },

  /* ==================== 货到付款开通与约束（v48） ==================== */

  /**
   * 打开「货到付款」设置弹窗。
   *
   * 先把后端算好的依据拉下来（欠款/逾期/历史订单数/当前能不能用 + 原因），再回填当前配置 ——
   * 站长是**在设置的那一刻**看到"这个客户欠着多少、为什么现在用不了"，
   * 而不是开通完再被下单拒绝。
   */
  async onCod(e) {
    if (this._customersHidden) return
    const { id, name } = e.currentTarget.dataset
    this.currentStationScopeLabel()
    const context = this._codContext = { sequence: this._codSequence = (this._codSequence || 0) + 1,
      customerId: id, session: searchSession(), ready: false, saving: false }
    // 2026-10-13：A迟到GET曾把B整张弹窗换回A，关闭/离页也会被重新打开。
    // 每次点击先停用旧表单；请求和保存均只认本次客户、登录周期及页面代次。
    this.setData({ 'codModal.visible': false, codForm: { enabled: false } })
    try {
      const res = await getOfflinePaymentSummary(id)
      if (!this.codContextCurrent(context)) return
      const d = res.data || {}
      // usable 是独立的服务端结果，不能用开关或空原因推算，亦不跟随未保存的开关变化。
      const usableKnown = Object.prototype.hasOwnProperty.call(d, 'usable') && typeof d.usable === 'boolean'
      const reason = typeof d.blockReason === 'string' ? d.blockReason.trim() : ''
      const savedPermission = Object.prototype.hasOwnProperty.call(d, 'offlinePaymentEnabled')
        && (d.offlinePaymentEnabled === 1 || d.offlinePaymentEnabled === '1')
      const usableText = usableKnown && !(d.usable && (reason || !savedPermission))
        ? (d.usable ? '当前可使用' : '当前不可使用') : '当前能否使用未核实'
      const row = this.data.list.find(item => String(item.id) === String(id))
      const phoneText = row ? (row.phone ? row.phoneMasked || '电话已填写' : '未填写电话') : '电话未核实'
      context.ready = true
      context.savedEnabled = Number(d.offlinePaymentEnabled) === 1
      this.setData({
        codModal: {
          visible: true,
          customerId: id,
          customerName: (row && row.name) || name || '姓名未填写',
          customerPhoneText: phoneText,
          usableText,
          orderCount: d.orderCount == null ? '待核实' : d.orderCount,
          overdueCount: d.overdueCount == null ? '待核实' : d.overdueCount,
          overdueAmount: d.overdueAmount == null ? '待核实' : d.overdueAmount,
          blockReason: reason
        },
        codForm: { enabled: Number(d.offlinePaymentEnabled) === 1 }
      })
    } catch (err) {
      if (this.codContextCurrent(context)) wx.showToast({ title: err.message || '加载失败', icon: 'none' })
    }
  },

  onCodClose() {
    const context = this._codContext
    if (context && context.saving) { this._closeCod(); return }
    if (context && context.ready && this.data.codForm.enabled !== context.savedEnabled) {
      showBusinessModal({ title: '放弃修改？', content: '货到付款设置尚未保存。', confirmText: '放弃', cancelText: '继续编辑',
        success: r => { if (r.confirm && this.codContextCurrent(context, true)) this._closeCod() } })
      return
    }
    this._closeCod()
  },
  _closeCod() {
    this._codSequence = (this._codSequence || 0) + 1
    this._codContext = null
    this.setData({ 'codModal.visible': false })
  },

  /** 登录续期不换周期；同客户重开也必须是同一请求，不能仅比较客户ID。 */
  codContextCurrent(context, editable = false) {
    if (!context || this._customersHidden || this._codContext !== context || context.sequence !== this._codSequence) return false
    const now = searchSession(), session = context.session
    return session.app === now.app && session.generation === now.generation && session.identity === now.identity
      && (!editable || (context.ready && this.data.codModal.visible
        && String(context.customerId) === String(this.data.codModal.customerId)))
  },

  /** 弹窗内容区的空处理器：阻止点击穿透到遮罩（否则点输入框就把弹窗关了）。 */
  onCodNoop() {},

  onCodToggle(e) {
    if (!this.codContextCurrent(this._codContext, true) || this._codContext.saving) return
    this.setData({ 'codForm.enabled': e.detail.value })
  },

  async onCodSave() {
    const context = this._codContext
    if (!this.codContextCurrent(context, true) || context.saving) return
    const customerId = context.customerId
    const { enabled } = this.data.codForm
    const payload = { offlinePaymentEnabled: enabled ? 1 : 0 }
    context.saving = true
    try {
      const res = await updateOfflinePayment(customerId, payload)
      if (!this.codContextCurrent(context, true)) return
      if (res.code !== 0) {
        wx.showToast({ title: res.message || '保存失败', icon: 'none' })
        return
      }
      wx.showToast({ title: '已保存', icon: 'success' })
      this._closeCod()
      this.loadData()
    } catch (err) {
      if (this.codContextCurrent(context, true)) wx.showToast({ title: err.message || '保存失败', icon: 'none' })
    } finally {
      context.saving = false
    }
  },

  /* ==================== 企业身份提示阈值（v51，站长按站配） ==================== */

  /**
   * 读本站阈值，失败仅在企业入口/阈值视图提供重试，不阻塞客户查询。
   *
   * 回填时把"没配过 → 用平台默认"一并展示出来：站长得看得出这个 30 桶是平台给的还是自己设的
   * （`usingDefault`），否则他会以为自己设过。
   */
  async loadEnterpriseConfig(current = () => !this._customersHidden) {
    const sequence = this._enterpriseConfigSequence = (this._enterpriseConfigSequence || 0) + 1
    const searchSequence = this._searchSequence || 0, session = searchSession()
    const active = () => {
      const now = searchSession()
      return current() && !this._customersHidden && sequence === this._enterpriseConfigSequence
        && searchSequence === (this._searchSequence || 0) && session.app === now.app
        && session.generation === now.generation && session.identity === now.identity
    }
    if (!active()) return
    this.setData({ entCfgState: 'loading' })
    try {
      const res = await getEnterpriseConfig()
      if (!active()) return
      const c = res && res.data
      // 2026-10-10：超时/缺失开关曾被当成关闭，企业入口随之消失；只有明确布尔值才可确认开关。
      if (!c || typeof c.enabled !== 'boolean') throw new Error('企业身份设置未核实')
      // 「未启用」只有一种表示法：null。这里把 0/负数也归一到 null ——
      // 否则站长打开设置会看到"水费达到 0 元"，一保存又被"必须为正"拒掉（后端已保证不下发 0，
      // 这一层是防御：老版本后端 / 人为改库都可能给出 0）。
      const positive = (v) => {
        const n = Number(v)
        return Number.isFinite(n) && n > 0 ? n : null
      }
      const cfg = {
        enabled: c.enabled === true,
        barrelThreshold: positive(c.barrelThreshold),
        waterAmountThreshold: positive(c.waterAmountThreshold),
        defaultBarrels: c.defaultBarrels == null ? 30 : Number(c.defaultBarrels),
        usingDefault: c.usingDefault === true
      }
      this.setData({
        entCfg: cfg,
        entCfgState: 'ready',
        entCfgText: this.describeEnterpriseConfig(cfg)
      })
      // 恢复可编辑视图时未编辑表单须跟上当前配置，已输入的草稿则保留原意。
      if (this.data.entVisible && this.data.entView === 'settings'
        && (!this._entCfgFormEdited || !this.entCfgFormBelongsTo(session))) this.openEntCfgForm()
    } catch (err) {
      if (!active()) return
      console.warn('[Customers] 企业身份阈值配置获取失败:', err.message)
      this.setData({ entCfgState: 'error' })
    }
  },

  onEntCfgRetry() {
    if (this._customersHidden || this.data.entCfgState === 'loading') return
    return this.loadEnterpriseConfig()
  },

  /** 把两项阈值说成一句人话（wxml 不做格式化，一律在 js 里拼好）。 */
  describeEnterpriseConfig(cfg) {
    const parts = []
    if (cfg.barrelThreshold) {
      parts.push(`达到 ${cfg.barrelThreshold} 桶`)
    }
    if (cfg.waterAmountThreshold) {
      parts.push(`水费达到 ¥${cfg.waterAmountThreshold.toFixed(2)}`)
    }
    if (!parts.length) {
      return '本站不提示（两项都留空）'
    }
    const suffix = cfg.usingDefault ? '（平台默认，可改）' : ''
    return parts.join(' 或 ') + suffix
  },

  /** 把当前阈值回填进表单（进阈值视图时调）。 */
  openEntCfgForm() {
    if (this.data.entCfgState !== 'ready' || !this.data.entCfg.enabled) return
    this._entCfgFormEdited = false
    this._entCfgFormSession = searchSession()
    const { barrelThreshold, waterAmountThreshold } = this.data.entCfg
    this.setData({
      entCfgForm: {
        barrels: barrelThreshold == null ? '' : String(barrelThreshold),
        amount: waterAmountThreshold == null ? '' : String(waterAmountThreshold)
      }
    })
  },

  /** 草稿只属于打开表单时的登录周期，换账号/水站后不能继续提交旧草稿。 */
  entCfgFormBelongsTo(session) {
    const form = this._entCfgFormSession
    return !!form && form.app === session.app && form.generation === session.generation && form.identity === session.identity
  },

  onEntCfgBarrelInput(e) {
    this._entCfgFormEdited = true
    this.setData({ 'entCfgForm.barrels': e.detail.value })
  },

  onEntCfgAmountInput(e) {
    this._entCfgFormEdited = true
    this.setData({ 'entCfgForm.amount': e.detail.value })
  },

  /**
   * 保存阈值。两条都留空是**合法**的（= 本站不提示），所以这里不拦"空"，
   * 只拦"填了但不是正数" —— 后端也会再校验一次，前端这层只是为了少一次往返。
   */
  async onEntCfgSave() {
    if (this._customersHidden || this.data.entCfgSaving || this.data.entCfgState !== 'ready'
      || !this.data.entCfg.enabled || !this.entCfgFormBelongsTo(searchSession())) return
    const barrelsRaw = (this.data.entCfgForm.barrels || '').trim()
    const amountRaw = (this.data.entCfgForm.amount || '').trim()
    const barrels = barrelsRaw === '' ? null : Number(barrelsRaw)
    const amount = amountRaw === '' ? null : Number(amountRaw)
    if (barrels !== null && (!Number.isInteger(barrels) || barrels <= 0)) {
      wx.showToast({ title: '桶数要填大于 0 的整数，或留空', icon: 'none' })
      return
    }
    if (amount !== null && !(amount > 0)) {
      wx.showToast({ title: '金额要填大于 0 的数字，或留空', icon: 'none' })
      return
    }
    this.setData({ entCfgSaving: true })
    try {
      const res = await updateEnterpriseConfig({ barrelThreshold: barrels, waterAmountThreshold: amount })
      if (res.code !== 0) {
        wx.showToast({ title: res.message || '保存失败', icon: 'none' })
        return
      }
      wx.showToast({ title: '已保存', icon: 'success' })
      this._entCfgFormEdited = false
      // 保存后**留在弹窗里、切回待审视图**（而不是把弹窗关掉）：站长刚设完阈值，
      // 下一步多半就是回去看待审申请；关掉弹窗会让他重新找入口。
      this.setData({ entView: 'review' })
      await this.loadEnterpriseConfig()
    } catch (err) {
      wx.showToast({ title: err.message || '保存失败', icon: 'none' })
    } finally {
      this.setData({ entCfgSaving: false })
    }
  },

  /* ==================== 企业身份申请审核（v50） ==================== */

  /**
   * 打开企业身份弹窗（唯一入口）。`data-view` 决定先看哪个视图：
   * review = 待审列表（点入口左半边）/ settings = 阈值（点右半边「提示阈值 ›」）。
   * 进 settings 时回填已核实配置；独立配置请求未完成/失败时，视图提供局部重试。
   */
  onEntOpen(e) {
    this.currentStationScopeLabel()
    const view = (e.currentTarget.dataset.view === 'settings') ? 'settings' : 'review'
    this.setData({ entVisible: true, entView: view })
    if (view === 'settings' && (!this._entCfgFormEdited || !this.entCfgFormBelongsTo(searchSession()))) this.openEntCfgForm()
  },

  /** 弹窗内两个视图互切（审核 ⇄ 阈值）。 */
  onEntSwitch(e) {
    this.currentStationScopeLabel()
    const view = e.currentTarget.dataset.view === 'settings' ? 'settings' : 'review'
    this.setData({ entView: view })
    if (view === 'settings' && (!this._entCfgFormEdited || !this.entCfgFormBelongsTo(searchSession()))) this.openEntCfgForm()
  },

  onEntClose() {
    if (this.data.entCfgSaving) return
    if (this._entCfgFormEdited && this.entCfgFormBelongsTo(searchSession())) {
      const owner = this._entCfgFormSession
      showBusinessModal({ title: '放弃修改？', content: '提示阈值尚未保存。', confirmText: '放弃', cancelText: '继续编辑',
        success: r => { if (r.confirm && owner === this._entCfgFormSession && this.entCfgFormBelongsTo(searchSession())) { this._entCfgFormEdited = false; this.setData({ entVisible: false }) } } })
      return
    }
    this.setData({ entVisible: false })
  },

  /** 弹窗内容区的空处理器：阻止点击穿透到遮罩（否则点一下就把弹窗关了）。 */
  onEntNoop() {},

  /**
   * 通过申请。
   *
   * 先确认再动手：通过之后这个客户就转成**企业客户**了（企业资料一并落库），
   * 站长该在这个时刻知道"我认下了这笔生意"，而不是点错一下悄悄改了客户类型。
   */
  onEntApprove(e) {
    const { id, name } = e.currentTarget.dataset
    const stationLabel = this.currentStationScopeLabel()
    const application = this.data.entApplies.find(item => String(item.id) === String(id))
    const company = (application && application.companyName) || name || '企业名称未填写'
    const contact = (application && application.contactPerson) || '联系人未填写'
    showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
      title: '确认为企业客户',
      content: `${stationLabel}\n申请企业：${company}\n${contact}\n通过后转为企业客户，企业资料同步建档。`,
      confirmText: '通过',
      cancelText: '再想想',
      success: (r) => {
        if (r.confirm) this.doReview(id, true, '')
      }
    })
  },

  /** 说明与输入分离，避免对象和后果被当成驳回理由。 */
  onEntReject(e) {
    const { id, name } = e.currentTarget.dataset
    const stationLabel = this.currentStationScopeLabel()
    const session = searchSession()
    showBusinessModal({ confirmColor: '#BD3328', cancelColor: '#637083',
      title: '驳回申请',
      description: `${stationLabel}\n申请企业：${name || '企业名称未填写'}\n驳回理由会随申请留存（可不填）。`,
      initialValue: '', editable: true, placeholderText: '请输入驳回理由（可不填）',
      confirmText: '驳回',
      cancelText: '取消',
      success: r => {
        const now = searchSession()
        if (r.confirm && !this._customersHidden && session.app === now.app && session.generation === now.generation && session.identity === now.identity
          && this.data.entApplies.some(item => String(item.id) === String(id))) this.doReview(id, false, (r.content || '').trim())
      }
    })
  },

  async doReview(id, approve, note) {
    if (this.data.entSaving) return
    this.setData({ entSaving: true })
    try {
      const res = await reviewEnterpriseApply(id, approve, note)
      if (res.code !== 0) {
        wx.showToast({ title: res.message || '操作失败', icon: 'none' })
        return
      }
      wx.showToast({ title: approve ? '已通过' : '已驳回', icon: 'success' })
      // 重新拉一次：待审列表少一条，且通过后客户列表里的身份标签要跟着变。
      // [2026-09-19 C5] 处理完最后一条**不再自动关弹窗** —— 弹窗里已有「暂无待审申请」的空态，
      // 关掉反而像"操作完不知道发生了什么"；要关由站长自己点。
      await this.loadEnterpriseApplies()
      this.loadData()
    } catch (err) {
      wx.showToast({ title: err.message || '操作失败', icon: 'none' })
    } finally {
      this.setData({ entSaving: false })
    }
  }
})
