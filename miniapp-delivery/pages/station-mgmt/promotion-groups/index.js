const appearance = require('../../../utils/spring-appearance')
const { get, put } = require('../../../utils/request')
const { itemUnit } = require('../../../utils/order-item-view')
const { showBusinessModal } = require('../../../utils/business-dialog')
const { sameId, validCategory, onShelf, belongs, canPrefill, merchant, sameMerchant, consumeEntry, consumeCatalog } = require('./entry-proof')

const CATALOG = '/api/manager/catalog'
const GROUPS = CATALOG + '/promotion-groups'
const money = value => /^\d{1,8}(\.\d{1,2})?$/.test(String(value)) && Number(value) > 0
const regular = p => Number(p.category) === 1 ? p.effectiveTicketPrice : p.regularPrice ?? p.effectivePrice
const shelf = (p, station) => onShelf(p) && belongs(p, station)
const find = (catalog, id) => catalog.find(p => sameId(p.id, id))
const clone = value => JSON.parse(JSON.stringify(value))
const localKey = actor => 'promo-group.local.v1:' + actor.key
let draftSerial = 0, writeSerial = 0

// Only packaged product pictures add no new network destination; missing pictures stay missing.
const localThumb = p => /^\/assets\/product\/(?:library\/)?[a-z0-9_-]+\.(?:webp|png|jpe?g)$/i.test(String(p.imageUrl || '')) ? p.imageUrl : ''
function candidateRows(catalog, groups, draft, station) {
  const occupiedBy = id => {
    const group = groups.find(g => g.members.some(m => sameId(m.productId, id)))
    return group && group.id
  }
  const marks = p => {
    const other = p.promotionGroupId || occupiedBy(p.id)
    return { id: p.id, label: p.name, spec: p.spec, brand: p.brand, unit: draft.category === 1 ? '张' : itemUnit(p),
      base: regular(p), thumb: localThumb(p), selected: draft.ids.some(id => sameId(id, p.id)), unavailable: !shelf(p, station),
      occupied: !!other && !sameId(other, draft.id) }
  }
  const rows = catalog.filter(p => belongs(p, station) && Number(p.category) === draft.category && (shelf(p, station) ||
    draft.ids.some(id => sameId(id, p.id)))).map(marks)
  // An unavailable selected member must stay visible/removable, even after disappearing from the catalog.
  draft.ids.forEach(id => {
    if (!find(rows, id)) rows.push({ id, label: '商品 #' + id, spec: '', unit: draft.category === 1 ? '张' : '件',
      selected: true, unavailable: true, occupied: false })
  })
  return rows
}
function groupDraft(group, category = 2) {
  const members = group ? group.members : []
  const tiers = members.length ? members[0].promotionTiers.map((t, i) => ({
    key: i, minQty: String(t.minQty), prices: Object.fromEntries(members.map(m => [m.productId, String(m.promotionTiers[i].unitPrice)]))
  })) : [{ key: 0, minQty: '', prices: {} }]
  return { id: group ? group.id : null, name: group ? group.name : '', category: group ? Number(group.category) : category,
    ids: members.map(m => m.productId), tiers, nextKey: tiers.length }
}
function draftKey(d) {
  const ids = d.ids.map(String).sort()
  return JSON.stringify([d.name.trim(), d.category, ids, d.tiers.map(t => [String(t.minQty).trim(),
    ids.map(id => String(t.prices[id] ?? '').trim())])])
}
function groupPayload(draft, catalog, groups, station) {
  const name = draft.name.trim()
  if (!name || name.length > 100) throw Error('请填写活动名称，最多 100 个字。')
  if (draft.ids.length < 2) throw Error('至少选择两款商品。')
  const products = draft.ids.map(id => find(catalog, id))
  if (products.some(p => !shelf(p, station) || Number(p.category) !== draft.category)) throw Error('请移出已下架商品，或先把商品上架。')
  if (candidateRows(catalog, groups, draft, station).some(p => p.selected && p.occupied)) throw Error('有商品已参加其他活动，请移出后再保存。')
  const members = products.map(p => ({ productId: p.id, promotionTiers: [] }))
  const maxQty = draft.category === 1 ? 5000 : products.every(p => Number(p.maxPerOrder) > 0) ?
    products.reduce((sum, p) => sum + Number(p.maxPerOrder), 0) : Infinity
  let previousQty = 1
  for (const [i, tier] of draft.tiers.entries()) {
    const qty = Number(tier.minQty)
    if (!/^\d+$/.test(tier.minQty) || !Number.isInteger(qty) || qty <= previousQty || qty > 2147483647)
      throw Error('第 ' + (i + 1) + ' 档数量请填整数，至少 2，且逐档增加。')
    if (draft.category === 1 && qty > 5000) throw Error('水票每次最多能买 5000 张，请调低门槛。')
    if (qty > maxQty) throw Error('这些商品每单合计最多可买 ' + maxQty + ' 件，请调低门槛或增加参加款。')
    products.forEach((p, j) => {
      const price = tier.prices[p.id], prior = i ? members[j].promotionTiers[i - 1].unitPrice : regular(p)
      if (!money(price) || !money(prior) || Number(price) >= Number(prior))
        throw Error([p.name, p.spec].filter(Boolean).join(' ') + '第 ' + (i + 1) + ' 档须填写低于' + (i ? '上一档' : '平时') + '的单价，最多两位小数。')
      members[j].promotionTiers.push({ minQty: qty, unitPrice: Number(price) })
    })
    previousQty = qty
  }
  return { ...(draft.id ? { id: draft.id } : {}), name, category: draft.category, members }
}
function matches(group, body) {
  if ((body.id && !sameId(group.id, body.id)) || group.name !== body.name || Number(group.category) !== body.category || group.members.length !== body.members.length) return false
  return body.members.every(m => {
    const row = group.members.find(r => sameId(r.productId, m.productId))
    return row && row.promotionTiers.length === m.promotionTiers.length && row.promotionTiers.every((t,i) =>
      Number(t.minQty) === m.promotionTiers[i].minQty && Number(t.unitPrice) === m.promotionTiers[i].unitPrice)
  })
}
function readLocal(actor) {
  const value = wx.getStorageSync(localKey(actor))
  if (!value) return {}
  if (typeof value !== 'object' || Array.isArray(value) || value.pending && !(value.pending.end || value.pending.body && Array.isArray(value.pending.body.members))) {
    throw Error('本机待核对记录无法读取，请勿重复提交。')
  }
  return value
}
function recordLocal(actor, patch) {
  wx.setStorageSync(localKey(actor), { ...readLocal(actor), ...clone(patch) })
}
async function readStation(onGroups, catalogRows) {
  // Let the list render as soon as the smaller activity response arrives.
  // Only a same-session inventory visit may reuse a fresh catalog. Deep links,
  // retries and every write or reconciliation still fetch both live responses.
  const groupRead = get(GROUPS).then(gr => {
    if (!catalogRows && onGroups && Array.isArray(gr && gr.data)) onGroups(gr.data.map(g => ({
      id: g.id, name: g.name, category: Number(g.category), memberCount: g.members.length
    })))
    return gr
  })
  const [gr, initialCatalog] = await Promise.all([groupRead, catalogRows ? Promise.resolve({ data: catalogRows }) : get(CATALOG)])
  let cat = initialCatalog
  if (catalogRows && Array.isArray(gr && gr.data)) {
    // A promotion could have changed elsewhere since inventory was read.
    const currentGroups = new Map(gr.data.flatMap(g => g.members.map(m => [String(m.productId), String(g.id)])))
    const inventoryIds = new Set(catalogRows.map(p => String(p.id)))
    const mismatch = [...currentGroups.keys()].some(id => !inventoryIds.has(id)) || catalogRows.some(p =>
      onShelf(p) && (p.promotionGroupId ? String(p.promotionGroupId) : undefined) !== currentGroups.get(String(p.id)))
    if (mismatch) {
      if (onGroups) onGroups(gr.data.map(g => ({ id: g.id, name: g.name, category: Number(g.category), memberCount: g.members.length })))
      cat = await get(CATALOG)
    }
  }
  if (!Array.isArray(gr.data) || !Array.isArray(cat.data)) throw Error('活动与商品未读全，请重试。')
  const catalogById = new Map(cat.data.map(p => [String(p.id), p]))
  const groups = gr.data.map(group => {
    const category = Number(group.category)
    const products = group.members.map(member => catalogById.get(String(member.productId)))
    const members = group.members.map((member, index) => {
      const product = products[index]
      return {
        id: member.productId,
        label: product ? [product.name, product.spec].filter(Boolean).join(' ') : '商品 #' + member.productId,
        thumb: product ? localThumb(product) : ''
      }
    })
    const unit = category === 1 ? '张' : products.every(product => itemUnit(product) === '桶') ? '桶' : '件'
    // 已下架商品仍可留在活动里，不能只凭活动存在就显示「进行中」。
    const available = products.some(product => onShelf(product) && sameId(product.promotionGroupId, group.id))
    return {
      ...group, category, unit, available,
      posters: products.filter(product => product && sameId(product.promotionGroupId, group.id) && onShelf(product))
        .map(product => ({ id: product.id, label: [product.name, product.spec].filter(Boolean).join(' ') })),
      memberCount: members.length,
      memberNames: members.slice(0, 2).map(member => member.label).join('、'),
      membersPreview: members.slice(0, 2),
      membersNotShown: Math.max(0, members.length - 2),
      tierLabels: (group.members[0]?.promotionTiers || []).map(tier => '满' + tier.minQty + unit)
    }
  })
  return { groups, catalog: cat.data }
}
Page({
  data: { groups: [], provisionalGroups: null, picking: false, draft: null, candidates: [], visibleCandidates: [], selected: [], selectedSummary: [],
    candidateSearch: '', expandedSelection: false, activeTier: 0, publishable: false, keptDraft: null, exitPrompt: false, dirty: false,
    loading: true, busy: false, error: '', notice: '', check: false, storageError: false, brokenThumbs: {} },
  onLoad(options = {}) {
    this._openId = options.groupId
    this._initialActor = merchant()
    this._entry = consumeEntry(options.entry, this._initialActor)
    this._invalidEntry = !!options.entry && !this._entry
    this._inventoryCatalog = !options.groupId && !options.entry ? consumeCatalog(options.catalog, this._initialActor) : null
  },
  onShow() {
    appearance.show(this, { darkNavColor: '#17202e' })
    const now = merchant()
    if (!now) { this._owner = null; this._catalog = []; this.disableLeaveGuard(); this.setData({ draft: null, groups: [], provisionalGroups: null, candidates: [], selected: [], selectedSummary: [], keptDraft: null }); getApp().routeByRole(true); return }
    if (!sameMerchant(this._owner, now)) {
      if (this._owner || this._initialActor && !sameMerchant(this._initialActor, now)) { this._openId = null; this._entry = null; this._invalidEntry = false }
      this._owner = now; this._catalog = []; this._verification = null; this._baseline = ''; this._draftId = null
      this.disableLeaveGuard()
      let storageError = false, keptDraft = null
      try { const local = readLocal(now); this._verification = local.pending || null; keptDraft = local.kept || null }
      catch (_) { storageError = true }
      this.setData({ groups: [], provisionalGroups: null, draft: null, candidates: [], visibleCandidates: [], selected: [], selectedSummary: [],
        keptDraft, dirty: false, check: !!this._verification, busy: false, exitPrompt: false,
        error: '', notice: '', storageError, brokenThumbs: {} })
    }
    if (!this.data.busy && (!this.data.draft || this.data.check)) return this.load()
  },
  onHide() { appearance.hide(this) },
  onUnload() { this._gone = true; this.disableLeaveGuard(); appearance.hide(this) },
  isCurrent() { return !this._gone && sameMerchant(this._owner, merchant()) },
  disableLeaveGuard() {
    if (this._leaveGuard && typeof wx.disableAlertBeforeUnload === 'function') wx.disableAlertBeforeUnload()
    this._leaveGuard = false
  },
  setDirty(draft) {
    const dirty = !!draft && draftKey(draft) !== this._baseline
    this.setData({ dirty, publishable: !!draft && (!draft.id || draftKey(draft) !== this._originalGroup) })
    if (dirty && !this.data.check && !this._leaveGuard && typeof wx.enableAlertBeforeUnload === 'function') {
      this._leaveGuard = true
      wx.enableAlertBeforeUnload({ message: '混款活动尚未保存，离开会丢失本次修改。',
        fail: () => { this._leaveGuard = false } })
    } else if (!dirty || this.data.check) this.disableLeaveGuard()
  },
  async load() {
    if (!this.isCurrent() || this.data.busy || this._loadingOwner === this._owner) return
    const actor = this._owner, seq = this._seq = (this._seq || 0) + 1
    const current = () => this._owner === actor && this.isCurrent() && seq === this._seq
    this._loadingOwner = actor
    const snapshot = this._inventoryCatalog
    this._inventoryCatalog = null
    const catalogRows = !this._verification && snapshot && Date.now() - snapshot.at <= 30000 &&
      sameMerchant(snapshot.actor, actor) ? snapshot.rows : null
    this.setData({ loading: true, error: '', provisionalGroups: null })
    try {
      const { groups, catalog } = await readStation(rows => {
        if (current() && this.data.loading && !this.data.draft && !this._verification && !this._openId && !this._entry)
          this.setData({ provisionalGroups: rows })
      }, catalogRows)
      if (!current()) return
      this._catalog = catalog
      this.setData({ groups, provisionalGroups: null })
      if (this.data.draft) this.showDraft(this.data.draft)
      if (this._verification) {
        const action = this._verification
        const confirmed = action.end ? !groups.some(g => sameId(g.id, action.end)) : groups.some(g => matches(g, action.body))
        if (!confirmed) {
          // 2026-11-20: a single negative read is not proof an uncertain write will never commit.
          this.setData({ error: '还没查到本次提交的结果。为避免重复，请稍后重新核对。' })
          return
        }
        try {
          const { kept, pending } = readLocal(actor)
          // A second editor may have verified this action already and started another one.
          if (pending && pending.operationId !== action.operationId) {
            this._verification = pending
            this.setData({ error: '还有一项活动需要核对，请重新核对。' })
            return
          }
          const next = kept && kept.id === action.draftId ? null : kept || null
          if (pending) recordLocal(actor, { pending: null, kept: next })
          this._verification = null
          this.setData({ check: false, keptDraft: next })
        } catch (_) { this.setData({ error: '已查到活动结果，但本机记录没有更新，请重新核对。' }); return }
        this.closeEditor()
        wx.showToast({ title: action.end ? '活动已结束' : '活动已保存' })
      }
      if (this._openId) {
        const target = groups.find(g => sameId(g.id, this._openId))
        this._openId = null; this._entry = null
        if (target) this.startDraft(groupDraft(target))
        else this.setData({ notice: '这个混款活动已变动，请在活动列表核对。' })
      } else if (this._entry || this._invalidEntry) {
        const entry = this._entry
        this._entry = null; this._invalidEntry = false
        const p = entry && sameMerchant(entry.actor, actor) && find(catalog, entry.id)
        if (entry && canPrefill(p, entry.category, actor.station) && !groups.some(g => g.members.some(m => sameId(m.productId, p.id)))) {
          // Carrying the selected SKU is the initial state, not an unsaved user edit.
          this.startDraft({ ...groupDraft(null, entry.category), ids: [p.id] })
        } else this.setData({ notice: '这款商品暂不能带入，请核对上架状态、分类或它参加的活动。' })
      }
    } catch (err) { if (current()) this.setData({ error: err.message || '活动未读到，请重试。' }) }
    finally {
      if (this._loadingOwner === actor) this._loadingOwner = null
      if (current()) this.setData({ loading: false })
    }
  },
  startDraft(draft, kept) {
    this._baseline = draftKey(draft)
    this._originalGroup = kept ? kept.originalGroup : draft.id ? this._baseline : null
    this._draftId = kept ? kept.id : Date.now() + '-' + (++draftSerial)
    this.setData({ activeTier: 0, candidateSearch: '', expandedSelection: false, picking: false, exitPrompt: false, notice: '' })
    this.showDraft(draft)
  },
  showDraft(draft) {
    const candidates = candidateRows((this._catalog || []), this.data.groups, draft, this._owner.station)
    const selected = draft.ids.map(id => find(candidates, id)).filter(Boolean)
    const countUnit = draft.category === 1 ? '张' : selected.length > 1 && selected.every(p => p.unit === '桶') ? '桶' : '件'
    this.setData({ draft, candidates, selected, selectedSummary: this.data.expandedSelection ? selected : selected.slice(0, 3), countUnit })
    this.applyCandidateSearch(this.data.candidateSearch)
    this.setDirty(draft)
  },
  applyCandidateSearch(value) {
    const keyword = value.trim().toLowerCase()
    const visibleCandidates = this.data.candidates.filter(p => !keyword ||
      [p.label, p.spec, p.brand].filter(Boolean).join(' ').toLowerCase().includes(keyword))
    this.setData({ candidateSearch: value, visibleCandidates, candidateHeight: Math.min(220, visibleCandidates.length * 60) })
  },
  closeEditor() {
    this.setData({ draft: null, dirty: false, candidates: [], visibleCandidates: [], selected: [], selectedSummary: [],
      exitPrompt: false, error: '', notice: '' })
    this.disableLeaveGuard()
    this._draftId = null
  },
  canEdit() { return this.isCurrent() && !this.data.busy && !this.data.check && !this.data.loading && !this.data.storageError },
  onNew(e) {
    const category = Number(e.currentTarget.dataset.category)
    if (validCategory(category) && this.canEdit() && !this.data.draft && !this.data.error) this.startDraft(groupDraft(null, category))
  },
  onEdit(e) {
    const group = this.data.groups.find(g => sameId(g.id, e.currentTarget.dataset.id))
    if (group && this.canEdit() && !this.data.draft && !this.data.error) this.startDraft(groupDraft(group))
  },
  onResumeDraft() {
    if (this.canEdit() && !this.data.draft && this.data.keptDraft) this.startDraft(clone(this.data.keptDraft.draft), this.data.keptDraft)
  },
  onDeleteKept() {
    const kept = this.data.keptDraft, actor = this._owner
    if (!kept || this.data.draft || !this.canEdit()) return
    showBusinessModal({ title: '删除本机草稿？', content: '已保存生效的活动不受影响。', confirmText: '删除草稿',
      success: result => {
        if (!result.confirm || !this.canEdit() || this.data.draft || this._owner !== actor || this.data.keptDraft !== kept) return
        try {
          const local = readLocal(actor)
          if (!local.kept || local.kept.id !== kept.id) return
          recordLocal(actor, { kept: null })
          this.setData({ keptDraft: null })
        } catch (_) { this.setData({ notice: '没能删除本机草稿，请重试。' }) }
      } })
  },
  onPoster(e) {
    const group = this.data.groups.find(g => sameId(g.id, e.currentTarget.dataset.id))
    const p = group && group.posters[Number(e.detail.value)]
    if (p && this.isCurrent() && !this.data.busy && !this.data.check && !this.data.loading) wx.navigateTo({ url: '/pages/station-mgmt/products/index?posterProductId=' + p.id +
      '&stationId=' + this._owner.station + '&groupId=' + encodeURIComponent(group.id) })
  },
  onCancel() {
    if (!this.canEdit() || !this.data.draft) return
    if (this.data.dirty) this.setData({ exitPrompt: true })
    else this.closeEditor()
  },
  onCheckReturn() {
    if (this.isCurrent() && this.data.check && this.data.draft) this.closeEditor()
  },
  onKeepEditing() { if (this.isCurrent()) this.setData({ exitPrompt: false }) },
  onDiscardDraft() {
    if (this.canEdit() && this.data.exitPrompt) this.closeEditor()
  },
  onKeepDraft() {
    if (!this.canEdit() || !this.data.exitPrompt || !this.data.dirty) return
    const kept = { id: this._draftId, draft: this.data.draft, originalGroup: this._originalGroup }
    try { recordLocal(this._owner, { kept }) }
    catch (_) { this.setData({ exitPrompt: false, error: '没能在本机保留草稿，请先继续编辑。' }); return }
    this.setData({ keptDraft: clone(kept) })
    this.closeEditor()
    wx.showToast({ title: '已留存本机草稿', icon: 'none' })
  },
  onTogglePicker() {
    if (!this.canEdit() || !this.data.draft || this.data.exitPrompt) return
    this.setData({ picking: !this.data.picking })
  },
  onCandidateSearch(e) { if (this.canEdit() && this.data.draft) this.applyCandidateSearch(e.detail.value) },
  onToggleSelection() {
    if (!this.isCurrent() || !this.data.draft) return
    const expandedSelection = !this.data.expandedSelection
    this.setData({ expandedSelection, selectedSummary: expandedSelection ? this.data.selected : this.data.selected.slice(0, 3) })
  },
  onJumpPrices() {
    if (this.isCurrent() && this.data.draft && typeof wx.pageScrollTo === 'function') wx.pageScrollTo({ selector: '#group-prices', duration: 220 })
  },
  onThumbError(e) {
    const { id, src } = e.currentTarget.dataset
    const product = find((this._catalog || []), id)
    if (product && localThumb(product) === src) {
      this.setData({ brokenThumbs: { ...this.data.brokenThumbs, [product.id]: src } })
    }
  },
  onName(e) {
    if (!this.canEdit() || !this.data.draft || this.data.exitPrompt) return
    const draft = { ...this.data.draft, name: e.detail.value }
    this.setData({ draft, error: '' })
    this.setDirty(draft)
  },
  onSelect(e) {
    if (!this.canEdit() || !this.data.draft || this.data.exitPrompt) return
    const p = find(this.data.candidates, e.currentTarget.dataset.id)
    if (!p || !p.selected && (p.occupied || p.unavailable)) return
    const d = this.data.draft
    this.setData({ error: '' })
    this.showDraft({ ...d, ids: p.selected ? d.ids.filter(id => !sameId(id, p.id)) : [...d.ids, p.id] })
  },
  onNumber(e) {
    if (!this.canEdit() || !this.data.draft || this.data.exitPrompt) return
    const { tier, id } = e.currentTarget.dataset, d = this.data.draft
    if (!d.tiers[tier] || id != null && !d.ids.some(pid => sameId(pid, id))) return
    const tiers = d.tiers.map((t, i) => i !== Number(tier) ? t : id == null ? { ...t, minQty: e.detail.value } :
      { ...t, prices: { ...t.prices, [id]: e.detail.value } })
    // Keep the rendered input stable during typing; save and draft comparison use the same value.
    const key = 'draft.tiers[' + tier + '].'
    this.setData(id == null ? { [key + 'minQty']: e.detail.value, error: '' } :
      { [key + 'prices']: tiers[tier].prices, error: '' })
    this.setDirty({ ...d, tiers })
  },
  onOpenTier(e) {
    const i = Number(e.currentTarget.dataset.index)
    if (this.isCurrent() && this.data.draft && this.data.draft.tiers[i]) this.setData({ activeTier: i })
  },
  onTier(e) {
    if (!this.canEdit() || !this.data.draft || this.data.exitPrompt) return
    const d = this.data.draft, index = e.currentTarget.dataset.index
    let next
    if (index == null) {
      this.setData({ activeTier: d.tiers.length, error: '' })
      next = { ...d, nextKey: d.nextKey + 1, tiers: [...d.tiers, { key: d.nextKey, minQty: '', prices: {} }] }
    } else if (d.tiers.length > 1 && d.tiers[Number(index)]) {
      this.setData({ activeTier: Math.min(Number(index), d.tiers.length - 2), error: '' })
      next = { ...d, tiers: d.tiers.filter((_,i) => i !== Number(index)) }
    }
    if (next) this.showDraft(next)
  },
  onSave() {
    if (!this.canEdit() || !this.data.draft || this.data.exitPrompt) return
    if (!this.data.publishable) return
    return this.prepareWrite(false)
  },
  onEnd() {
    const d = this.data.draft, actor = this._owner
    if (!this.canEdit() || !d || !d.id || this.data.exitPrompt) return
    showBusinessModal({ title: '结束这次混款促销？', content: '新购买的商品或水票将恢复原有价格。已成交的订单和水票照常使用。', confirmText: '结束活动',
      success: r => { if (r.confirm && this.canEdit() && this._owner === actor && this.data.draft === d) this.prepareWrite(true) } })
  },
  async prepareWrite(ending) {
    const actor = this._owner, saved = clone(this.data.draft), draftId = this._draftId
    const current = () => this._owner === actor && this.isCurrent()
    this.setData({ busy: true, error: '' })
    let action
    try {
      const local = readLocal(actor)
      if (local.pending) {
        this._verification = local.pending
        this.setData({ check: true, busy: false })
        return this.load()
      }
      const read = await readStation()
      if (!current()) return
      this._catalog = read.catalog
      this.setData({ groups: read.groups, provisionalGroups: null })
      this.showDraft(this.data.draft)
      const latest = saved.id && read.groups.find(g => sameId(g.id, saved.id))
      if (saved.id && (!latest || draftKey(groupDraft(latest)) !== this._originalGroup))
        throw Error('这项活动已经变动。请回到列表重新打开，再编辑或结束。')
      action = ending ? { end: saved.id } : { body: groupPayload(saved, read.catalog, read.groups, actor.station) }
      action.draftId = draftId
      action.operationId = draftId + '-' + (++writeSerial)
      if (readLocal(actor).pending) throw Error('已有活动提交等待核对，请重新进入活动页。')
      // Persist the exact intent before PUT: even native Back or a restart cannot silently resend.
      recordLocal(actor, { pending: action })
    } catch (err) { if (current()) this.setData({ error: err.message || '准备保存失败，请重试。', busy: false }); return }
    try {
      await put(action.end ? GROUPS + '/' + encodeURIComponent(action.end) + '/end' : GROUPS, action.body || {})
    } catch (err) {
      if (err.businessRejected || err.requestMayHaveOccurred === false) {
        // The server explicitly rejected this operation (or the request was never sent).
        try {
          const { pending } = readLocal(actor)
          if (pending && pending.operationId === action.operationId) recordLocal(actor, { pending: null })
          else if (pending && current()) {
            this._verification = pending
            this.setData({ check: true, busy: false })
            return this.load()
          }
        } catch (_) {
          if (current()) { this._verification = action; this.setData({ check: true, busy: false, error: '本机待核对记录未更新，请勿重复提交。' }) }
          return
        }
        if (current()) this.setData({ busy: false, error: err.message || '未能保存，请核对。' })
        return
      }
    }
    if (!current()) return
    this._verification = action
    this.setData({ check: true, busy: false })
    this.disableLeaveGuard()
    return this.load()
  }
})
