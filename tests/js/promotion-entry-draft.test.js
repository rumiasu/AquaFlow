const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { loadPage, createWx, createApp, armWatchdog, ROOT } = require('./harness')
const route = 'miniapp-delivery/pages/station-mgmt/'
const groupPath = route + 'promotion-groups/index.js'
const productPath = route + 'products/index.js'
const endpoint = '/api/manager/catalog/promotion-groups'
const e = (dataset, value) => ({ currentTarget: { dataset }, detail: { value } })
const row = (id, extra = {}) => ({ id, name: '泉水', brand: '本地品牌', spec: id + '瓶装', selected: true,
  category: 2, enabled: 1, status: 1, regularPrice: 20, effectivePrice: 20, effectiveTicketPrice: 18,
  promotionActive: false, promotionTiers: [], ...extra })
const group = (id, ids, name = '已上线活动') => ({ id, category: 2, name,
  members: ids.map(productId => ({ productId, promotionTiers: [{ minQty: 2, unitPrice: 15 }] })) })
function setup() {
  const done = armWatchdog(10000)
  const app = createApp({ _loginGeneration: 1, globalData: { isLogin: true,
    userInfo: { stationId: 4, staffId: 6, role: 'STATION_MANAGER' } } })
  const wx = createWx(), writes = [], scroll = [], guards = []
  wx.pageScrollTo = options => scroll.push(options.selector)
  wx.enableAlertBeforeUnload = () => guards.push('enable')
  wx.disableAlertBeforeUnload = () => guards.push('disable')
  let catalog = [row(1,{imageUrl:'/assets/product/library/a.webp'}), row(2,{imageUrl:'https://unknown.invalid/x.webp'}),
    row(3,{ownerStationId:99}), row(4,{category:1}), row(5,{enabled:0}), row(6,{promotionGroupId:'belongs-elsewhere'}),
    row(7,{promotionActive:true,promotionTiers:[{minQty:2,unitPrice:15}]}), row(8), row(9)]
  let groups = []
  let write = async (url, body) => { groups = [...groups.filter(g => g.id !== (body.id || 'new')), { ...body, id: body.id || 'new' }] }
  const get = async url => ({ code: 0, data: url === endpoint ? [...groups] : [...catalog] })
  const request = { get, put: async (url, body) => { writes.push({ url, body }); return write(url, body) } }
  const options = { app, wx, stubs: { 'utils/request': request } }
  function load(rel, query) {
    const p = loadPage(rel, options)
    const old = p.setData
    p.setData = function (patch, cb) {
      const rest = {}
      Object.entries(patch).forEach(([k,v]) => {
        if (!k.includes('.') && !k.includes('[')) { rest[k]=v; return }
        const parts = k.replace(/\[(\d+)\]/g, '.$1').split('.')
        let target = this.data
        while (parts.length > 1) target = target[parts.shift()]
        target[parts[0]] = v
      })
      old.call(this, rest, cb)
    }
    if (rel === groupPath) p.onLoad(query)
    return p
  }
  function source() {
    const p = load(productPath)
    p.data.loading = false
    p.data.list = [...catalog]
    return p
  }
  function query(p, id, groupId) {
    p.onOpenQuickPrice(e({ id }))
    p.onOpenGroupPromotions(e({ source:'price', id:groupId }))
    const call = wx.__calls.nav.at(-1)
    return call ? Object.fromEntries(new URLSearchParams(call.url.split('?')[1])) : {}
  }
  const page = async query => { const p = load(groupPath, query); await p.onShow(); return p }
  return { app, wx, writes, scroll, guards, source, query, page, done,
    setCatalog(v) { catalog = v }, get catalog() { return catalog }, setGroups(v) { groups = v },
    setWrite(v) { write = v } }
}
const select = (p,id) => p.onSelect(e({id}))
const fill = (p,tier,id,v) => p.onNumber(e(id == null ? {tier} : {tier,id},String(v)))
const name = (p,v) => p.onName(e({},v))
const fillTier = (p,tier,qty,prices) => {
  fill(p,tier,null,qty)
  Object.entries(prices).forEach(([id,v]) => fill(p,tier,id,v))
}
const ok = text => console.log('PASS ' + text)
async function run() {
  const x = setup()
  const initial = x.query(x.source(),1)
  assert(initial.entry)
  let p = await x.page(initial)
  assert.deepEqual(p.data.draft.ids,[1]); assert.equal(p.data.draft.category,2)
  assert.equal(p.data.dirty,false); assert.equal(x.guards.length,0); assert.equal(x.writes.length,0)
  assert.equal(p.data.selected[0].spec,'1瓶装'); assert.equal(p.data.selected[0].thumb,'/assets/product/library/a.webp')
  assert.equal(p.data.candidates.find(v=>v.id===2).thumb,'')
  p.onJumpPrices(); assert.deepEqual(x.scroll,['#group-prices'])
  p.onCancel(); assert.equal(p.data.draft,null); assert.equal(p.data.exitPrompt,false)
  const reused = await x.page(initial); assert.equal(reused.data.draft,null); assert.match(reused.data.notice,/暂不能带入/)
  ok('actual single-item editor creates an unsaved preselected draft; same SKU and safe image; token cannot be reused')

  const latest = x.source(); const cut = x.query(latest,1)
  const original = x.catalog
  x.setCatalog(original.map(v=>v.id===1 ? {...v,enabled:0}:v))
  p = await x.page(cut); assert.equal(p.data.draft,null); assert.match(p.data.notice,/上架/)
  x.setCatalog(original)
  const busyElsewhere = x.query(x.source(),1)
  x.setGroups([group('other',[1,2])])
  p = await x.page(busyElsewhere); assert.equal(p.data.draft,null)
  x.setGroups([])
  const stationLink = x.query(x.source(),1)
  x.app.globalData.userInfo.stationId = 5
  p = await x.page(stationLink); assert.equal(p.data.draft,null)
  x.app.globalData.userInfo.stationId = 4
  const loginLink = x.query(x.source(),1)
  x.app._loginGeneration++
  p = await x.page(loginLink); assert.equal(p.data.draft,null)
  const navs = x.wx.__calls.nav.length
  for (const blocked of [3,5,6,7]) x.query(x.source(),blocked)
  assert.equal(x.wx.__calls.nav.length,navs)
  ok('blocks cross-station, re-login, unavailable, occupied, mismatched owner and active single-price entries')

  const editingId = 'id+/% 48'
  x.setGroups([group(editingId,[1,2])])
  x.setCatalog(original.map(v=>v.id===1?{...v,promotionGroupId:editingId,promotionGroupName:'我的活动'}:v))
  const direct = x.query(x.source(),1,editingId)
  assert.equal(direct.groupId,editingId); assert(!direct.entry)
  p = await x.page(direct)
  assert.equal(p.data.draft.id,editingId); assert.equal(p.data.publishable,false)
  await p.onSave(); assert.equal(x.writes.length,0)
  p.onCancel(); assert.equal(p.data.exitPrompt,false)
  x.setCatalog(original); x.setGroups([])
  const ticket = await x.page(x.query(x.source(),4))
  assert.equal(ticket.data.draft.category,1); assert.deepEqual(ticket.data.draft.ids,[4])
  ok('existing group ID is preserved, read-only visit does not write or prompt, water tickets stay in own category')

  p=await x.page(x.query(x.source(),1))
  select(p,6); select(p,2); select(p,8); select(p,9)
  assert.deepEqual(p.data.selected.map(v=>v.id),[1,2,8,9])
  assert.equal(p.data.selectedSummary.length,3)
  p.onToggleSelection(); assert.equal(p.data.selectedSummary.length,4)
  p.onCandidateSearch(e({},'2瓶装')); assert.deepEqual(p.data.visibleCandidates.map(v=>v.id),[2])
  assert.equal(p.data.selected.length,4)
  name(p,'周末优惠')
  fillTier(p,0,3,{1:15,2:14,8:13,9:12})
  p.onTier(e({})); fillTier(p,1,6,{1:12,2:11,8:10,9:9})
  assert.equal(p.data.activeTier,1)
  p.onOpenTier(e({index:0})); assert.equal(p.data.activeTier,0)
  assert.equal(p.data.draft.tiers[1].prices[2],'11')
  p.onCancel(); assert.equal(p.data.exitPrompt,true)
  assert.equal(x.wx.__calls.storageSet.length,0)
  p.onKeepEditing(); assert.equal(p.data.exitPrompt,false)
  p.onCancel(); p.onKeepDraft()
  assert.equal(p.data.draft,null); assert(p.data.keptDraft)
  assert.equal(x.writes.length,0)
  const otherStation = x.app.globalData.userInfo.stationId
  x.app.globalData.userInfo.stationId=99
  let other = await x.page(); assert.equal(other.data.keptDraft,null)
  x.app.globalData.userInfo.stationId=otherStation
  p=await x.page();p.onResumeDraft()
  assert.equal(p.data.dirty,false)
  assert.equal(p.data.draft.tiers[0].prices[8],'13')
  name(p,'暂改')
  p.onCancel(); p.onDiscardDraft()
  p.onResumeDraft(); assert.equal(p.data.draft.name,'周末优惠')
  await p.onSave(); assert.equal(x.writes.length,1)
  assert.deepEqual(x.writes[0].body.members.map(v=>[v.productId,...v.promotionTiers.map(t=>t.unitPrice)]),[[1,15,12],[2,14,11],[8,13,10],[9,12,9]])
  assert.equal(p.data.keptDraft,null)
  ok('selected summary and one-tier layout preserve per-SKU prices; only explicit keep persists and publishing is separate')

  x.setGroups([])
  p=await x.page(x.query(x.source(),1))
  select(p,2); name(p,'提交待查'); fillTier(p,0,2,{1:15,2:14})
  x.setCatalog(original.map(v=>v.id===2?{...v,enabled:0}:v))
  await p.onSave(); assert.equal(x.writes.length,1); assert.match(p.data.error,/下架/)
  x.setCatalog(original);x.setGroups([group('just-occupied',[2,8])])
  await p.onSave(); assert.equal(x.writes.length,1); assert.match(p.data.error,/其他活动/)
  select(p,2); select(p,9); fill(p,0,9,13)
  x.setWrite(async () => { throw Object.assign(Error('站长请核对'),{businessRejected:true}) })
  await p.onSave(); assert.equal(p.data.check,false); assert.equal(x.writes.length,2)
  x.setWrite(async () => { throw Error('超时，结果未知') })
  await p.onSave(); assert.equal(p.data.check,true); assert.equal(x.writes.length,3)
  assert.match(p.data.error,/为避免重复/); await p.onSave(); assert.equal(x.writes.length,3)
  assert.equal(x.guards.at(-1),'disable')
  p.onCheckReturn(); assert.equal(p.data.draft,null); assert.equal(p.data.check,true)
  p.onUnload()
  p=await x.page(); assert.equal(p.data.check,true); await p.load(); assert.equal(x.writes.length,3)
  x.setGroups([{...x.writes[2].body,id:'found-by-read'}]); await p.load()
  assert.equal(p.data.check,false); assert.equal(x.writes.length,3); assert.equal(p.data.draft,null)
  ok('fresh save preflight blocks off-shelf/occupied members; unknown result survives reopen and negative reads without resending')

  p=await x.page()
  p.onNew(e({category:2})); select(p,1); select(p,9); name(p,'不可跨站'); fillTier(p,0,2,{1:15,9:14})
  const readDeferred = p.prepareWrite(false)
  x.app.globalData.userInfo.stationId=88
  await readDeferred
  assert.equal(x.writes.length,3)
  await p.onShow(); assert.equal(p.data.draft,null)
  ok('a station switch between preflight and dispatch prevents the write and clears previous station editor')

  const products = x.source()
  products.data.brands=['全部品牌','本地品牌']
  products.data.tab = 'all'
  products.onKeywordInput(e({},'1瓶装'))
  products.onBrandFilter(e({},1))
  products.onCategoryFilter(e({value:2}))
  products.onQuickFilter(e({value:'offShelf'}))
  assert.equal(products.data.activeProductFilters.length,4)
  assert.equal(products.data.viewList.length,0)
  products.onTabChange(e({tab:'selected'}))
  assert.deepEqual(products.data.activeProductFilters,['搜索：1瓶装'])
  products.onClearProductFilters()
  assert.deepEqual(products.data.activeProductFilters,[])
  assert.equal(products.data.tab,'selected'); assert.equal(products.data.viewList.length,original.length)
  ok('combined product conditions remain visible; segment changes retain search and clear keeps the current segment')

  const xml = fs.readFileSync(path.join(ROOT,route,'promotion-groups/index.wxml'),'utf8')
  assert.match(xml,/activeTier === ti/)
  assert.match(xml,/id="group-prices"/)
  assert.match(xml,/保存并生效/)
  assert.match(xml,/留存草稿/)
  assert.match(xml,/tier\.prices\[product\.id\]/)
  assert.match(xml,/product\.spec/)
  ok('templates connect found controls, the price area and per-product tier fields')
  x.done()
  console.log('AQUAFLOW_SUITE_OK 8')
}
run().catch(err=>{ console.error(err); process.exit(1) })
