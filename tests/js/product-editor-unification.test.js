'use strict'
// Real product handlers + WXML projection; synthetic API/host callbacks, no live writes or native rendering.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path')
const { fixture } = require('./extreme-product-save.test')
const { ROOT, armWatchdog } = require('./harness')
const { parseWxml, renderElements, validateConditionalSiblings } = require('./wxml-tree')
const repo = process.env.AQUAFLOW_REPO || ROOT
const source = fs.readFileSync(path.join(repo, 'miniapp-delivery/pages/station-mgmt/products/index.wxml'), 'utf8')
const styles = fs.readFileSync(path.join(repo, 'miniapp-delivery/pages/station-mgmt/products/index.wxss'), 'utf8')
const tree = parseWxml(source)
const tests = [], test = (name, run) => tests.push({ name, run })
const item = (extra = {}) => ({ id: 17, selected: true, ownerStationId: 11, name: '合成商品', displayName: '合成商品', category: 1,
  brand: '合成品牌', spec: '18.9L', categoryLabel: '桶装水', price: 12, salePrice: 15, deposit: 40, depositPrice: 50,
  quantity: 10, status: 1, enabled: 1, priorityDisplay: 1, ticketEnabled: 0, refPriceText: '12.00', refDepositText: '40.00', effectivePrice: 15, effectivePriceText: '15.00', ...extra })
const event = row => ({ currentTarget: { dataset: { item: row, id: row.id } } })
const visible = t => renderElements(tree, t.page.data, { includeText: true })
const openOwned = t => { t.page.onOpenSetting(event(item())); t.page.setData({ pkgReady: true }) }
const deferred = () => { let resolve; return { promise: new Promise(r => { resolve = r }), resolve } }
function sheetGeometry(page) { const s = page.data.productEditSheetStyle; return { height: Number(/height:(\d+)px/.exec(s)[1]), bottom: Number(/bottom:(\d+)px/.exec(s)[1]) } }

test('selected cards give direct replenishment and tuck source-appropriate actions into the menu', () => {
  validateConditionalSiblings(tree)
  const t=fixture(), rows=[item(),item({id:18,ownerStationId:null})]
  t.page.setData({loading:false,viewList:rows,list:rows})
  const collapsed=visible(t)
  const refill=collapsed.filter(n=>n.tag==='button'&&n.text==='补货')
  assert.equal(refill.length,2)
  assert(refill.every(n=>n.attrs.catchtap==='onOpenInventory'&&n.className.includes('af-action--primary')))
  assert.equal(collapsed.filter(n=>n.attrs.catchtap==='onProductCardMore').length,2)
  assert(!collapsed.some(n=>n.attrs.catchtap==='onRequestRemoveProduct'))
  for (const row of rows) {
    t.page.onProductCardMore(event(row)); const menu=visible(t)
    assert(menu.some(n=>n.tag==='button'&&n.attrs.catchtap==='onOpenSetting'))
    assert(menu.some(n=>n.text==='盘点校正'&&n.attrs['data-mode']==='check'))
    assert(menu.some(n=>n.attrs.catchtap==='onOpenQuickPrice'))
    assert(menu.some(n=>n.attrs.catchtap==='onRequestRemoveProduct'&&n.text===(row.ownerStationId?'停售':'移除')))
    assert(!menu.some(n=>['openEdit','onDeactivate','onSubmitToPlatform'].includes(n.attrs.catchtap)))
  }
})
test('product editor keeps details and sales separate while inventory is a separate panel', () => {
  validateConditionalSiblings(tree)
  const t = fixture(); openOwned(t); const controls = visible(t)
  assert(!controls.some(n => (n.attrs.class || '').includes('product-edit-group-details')))
  assert(controls.some(n => (n.attrs.class || '').includes('product-edit-group-pricing')))
  assert(!controls.some(n => (n.attrs.class || '').includes('stock-editor')))
  assert(!controls.some(n => n.attrs.bindtap === 'onSubmitStock'))
  assert(!controls.some(n => (n.attrs.class || '').includes('product-image-status')))
  assert(!controls.some(n => (n.attrs.class || '').includes('product-image-caption')))
  assert(source.indexOf('</scroll-view>') < source.indexOf('class="modal-footer product-edit-footer"'))
  assert.match(styles, /\.product-edit-group\s*\{[^}]*border:1rpx solid[^}]*background:var\(--spring-card\)/s)
  assert.match(styles, /\.product-image-action,\.product-image-action\.secondary[^}]*min-width:0[^}]*background:var\(--bg-gray\)/s)
  assert.match(styles, /\.product-edit-group \.product-display-switches\s*\{\s*display:block/s)
  assert.match(styles, /\.product-display-switches \.switch-item\s*\{[^}]*justify-content:space-between/s)
  assert.match(styles, /\.inventory-primary-nav\s*\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/s)
  assert.match(styles, /\.inventory-loss-entry\s*\{[^}]*border-left:4rpx solid/s)
  assert(source.includes('class="inventory-loss-entry"'))
  assert(!source.includes('inventory-operation-nav'))
  assert.match(styles, /\.card \.action\s*\{[^}]*display:flex;[^}]*flex-wrap:wrap/s)
})
test('selected catalog entry opens a short editor without embedding inventory actions', () => {
  const t = fixture(); openOwned(t)
  assert.equal(t.page.data.showEdit, true); assert.equal(t.page.data.showSetting, false)
  assert.equal(t.page.data.editId, 17); assert.equal(t.page.data.setting.id, 17)
  assert.equal(t.page.data.editForm.price, '15'); assert.equal(t.page.data.editForm.deposit, '50')
  assert.equal(t.page.data.editForm.priorityDisplay, true)
  const controls = visible(t)
  assert(!controls.some(n => n.attrs.bindtap === 'onSubmitStock'))
  assert(!controls.some(n => n.attrs['data-field'] === 'quantity'), 'existing inventory is managed with explicit stock commands')
})

test('platform product editor opens on prices while keeping template details reachable', () => {
  const t = fixture()
  t.page.onOpenSetting(event(item({ ownerStationId: null, stationImageEditable: true })))
  assert.equal(t.page.data.productEditorSection, 'pricing')
  assert.equal(t.page.data.productEditorScrollTop, 0)
  const controls = visible(t)
  assert(controls.some(n => n.attrs['data-section'] === 'pricing' && n.className.split(' ').includes('af-choice--selected')))
  assert(controls.some(n => n.attrs['data-section'] === 'details'))
})
test('inventory action opens a standalone panel and restores an unsubmitted stock draft', () => {
  const t = fixture(); const row = item({ displayName: '库存样品' })
  t.page.setData({ list: [row] })
  t.page.onOpenInventory(event(row))
  assert.equal(t.page.data.showInventory, true); assert.equal(t.page.data.showEdit, false)
  assert.equal(t.page.data.setting.id, row.id); assert.equal(t.page.data.stockMode, 'in')
  let controls = visible(t)
  assert(controls.some(n => n.attrs.bindtap === 'onSubmitStock'))
  assert(controls.some(n => n.attrs.bindtap === 'onFilterRecordsByCurrent'))
  t.page.onStockInput({ detail: { value: '4' } })
  t.page.onProductInventoryBeforeLeave()
  assert.equal(t.page.data.showInventory, false); assert.equal(t.page.data.inventoryDraftAvailable, true)
  assert(visible(t).some(n => n.attrs.bindtap === 'onResumeInventoryDraft'))
  t.page.onResumeInventoryDraft()
  assert.equal(t.page.data.showInventory, true); assert.equal(t.page.data.stockInput, '4')
})
test('ticket configuration uses package rows without a separate retail-price input', () => {
  const t = fixture(); openOwned(t); t.page.setData({ 'editForm.ticketEnabled': true, pkgReady: true }); t.page.onToggleAdvancedSales()
  const controls = visible(t), packageIndex = controls.findIndex(n => (n.attrs.class || '').includes('pkg-block'))
  const singleIndex = controls.findIndex(n => (n.attrs.class || '').includes('ticket-retail-setting'))
  assert(packageIndex >= 0 && singleIndex === -1)
  assert(!controls.some(n => n.attrs['data-field'] === 'ticketPrice'))
})

test('blank, zero, or invalid existing ticket prices block every write until explicitly deleted', async () => {
  for (const price of ['', '0', 'not-a-price']) {
    const t = fixture(); openOwned(t)
    t.page.setData({ 'setting.ticketEnabled': true, pkgReady: true,
      pkgRows: [{ key: 'p31', id: 31, qty: '10', price, deleted: false }] })
    await t.page.onSaveSetting()
    assert.equal(t.calls.length, 0, `price ${JSON.stringify(price)} must not update the product`)
    assert.equal(t.packages.length, 0, `price ${JSON.stringify(price)} must not delete or upsert a tier`)
    assert.match(t.page.data.pkgValidationError || '', /水票档位/)
  }
  for (const qty of ['0', 'not-a-count', '1.5']) {
    const t = fixture(); openOwned(t)
    t.page.setData({ 'setting.ticketEnabled': true, pkgReady: true,
      pkgRows: [{ key: 'p31', id: 31, qty, price: '190', deleted: false }] })
    await t.page.onSaveSetting()
    assert.equal(t.calls.length, 0)
    assert.equal(t.packages.length, 0)
    assert.match(t.page.data.pkgValidationError || '', /张数无效/)
  }
})

test('explicit ticket deletion can be undone before save and only an explicit delete reaches DELETE', async () => {
  const undo = fixture(); openOwned(undo)
  undo.page.setData({ 'setting.ticketEnabled': true, pkgRows: [{ key: 'p31', id: 31, qty: '10', price: '190', deleted: false }] })
  undo.page.onRemovePkgRow({ currentTarget: { dataset: { index: 0 } } })
  assert.equal(undo.page.data.pkgRows[0].deleted, true)
  undo.page.onRemovePkgRow({ currentTarget: { dataset: { index: 0 } } })
  await undo.page.onSaveSetting()
  assert(!undo.packages.some(p => p.delete), 'undo must cancel the pending delete')

  const remove = fixture(); openOwned(remove)
  remove.page.setData({ 'setting.ticketEnabled': true, pkgRows: [{ key: 'p31', id: 31, qty: '10', price: '190', deleted: false }] })
  remove.page.onRemovePkgRow({ currentTarget: { dataset: { index: 0 } } })
  await remove.page.onSaveSetting()
  assert.deepEqual(remove.packages, [{ delete: '/api/ticket-packages/31' }])
})

test('a partially filled new ticket tier blocks product creation before any write', async () => {
  const t = fixture(); t.openAdd()
  t.page.setData({ pkgRows: [{ key: 'new-tier', id: null, qty: '10', price: '', deleted: false }] })
  await t.page.onSaveEdit()
  assert.equal(t.calls.filter(call => call[0] === 'create').length, 0)
  assert.equal(t.packages.length, 0)
  assert.match(t.page.data.pkgValidationError || '', /水票档位/)
})

test('an untouched blank new ticket row is ignored and does not block product creation', async () => {
  const t = fixture(); t.openAdd()
  t.page.setData({ pkgRows: [{ key: 'new-tier', id: null, qty: '', price: '', deleted: false }] })
  await t.page.onSaveEdit()
  assert.equal(t.calls.filter(call => call[0] === 'create').length, 1)
  assert.equal(t.packages.length, 0)
})
test('editing tabs show one set of fields at a time and preserve the draft', () => {
  const t = fixture(); openOwned(t)
  assert(visible(t).some(n => n.attrs['data-field'] === 'price'))
  assert(!visible(t).some(n => n.attrs['data-field'] === 'name'))
  t.page.onEditFieldInput({ currentTarget: { dataset: { field: 'price' } }, detail: { value: '16.50' } })
  t.page.onProductSectionTap({ currentTarget: { dataset: { section: 'details' } } })
  assert(visible(t).some(n => n.attrs['data-field'] === 'name'))
  assert(!visible(t).some(n => n.attrs['data-field'] === 'price'))
  t.page.onProductSectionTap({ currentTarget: { dataset: { section: 'pricing' } } })
  assert.equal(t.page.data.editForm.price, '16.50')
})
test('quick price writes only the station sale price for owned and public products', async () => {
  for (const ownerStationId of [null, 11]) {
    const t = fixture(), row = item({ ownerStationId })
    t.page.setData({ list: [row], loading: false })
    t.page.onOpenQuickPrice(event(row))
    assert(visible(t).some(node => node.text === '单买价 ¥15.00'))
    t.page.onQuickPriceInput({ detail: { value: '0' } })
    await t.page.onSaveQuickPrice()
    assert.equal(t.calls.length, 0)
    t.page.onQuickPriceInput({ detail: { value: '16.50' } })
    t.state.catalog = () => ({ code: 0, data: [{ ...row, salePrice: 16.50, effectivePrice: 16.50 }] })
    await Promise.all([t.page.onSaveQuickPrice(), t.page.onSaveQuickPrice()])
    assert.deepEqual(t.calls, [['setting', 17, { salePrice: 16.50 }]])
    assert.equal(t.page.data.quickPrice, null)
  }
})
test('quick price checks a lost response by reading the catalog without repeating the write', async () => {
  const t = fixture(), row = item()
  t.page.setData({ list: [row], loading: false })
  t.page.onOpenQuickPrice(event(row))
  t.page.onQuickPriceInput({ detail: { value: '17' } })
  t.state.setting = () => { throw Object.assign(Error('timeout'), { transportUnknown: true }) }
  await t.page.onSaveQuickPrice()
  assert.equal(t.page.data.quickPrice.checkValue.salePrice, 17)
  t.state.catalog = () => ({ code: 0, data: [{ ...row, salePrice: 17, effectivePrice: 17 }] })
  await t.page.onSaveQuickPrice()
  assert.equal(t.calls.length, 1)
  assert.equal(t.page.data.quickPrice, null)
})
const tierInput = (page, index, field, value) => page.onQuickTierEdit({ currentTarget:{dataset:{index,field}}, detail:{value} })
const bundleRow = extra => item({ category: 2, regularPrice: 15, promotionActive: false, promotionTiers: [], ...extra })
test('quantity tiers round-trip with exact thresholds, independent regular price and explicit end', async () => {
  const t = fixture(), row = bundleRow()
  t.page.setData({list:[row],loading:false}); t.page.onOpenQuickPrice(event(row))
  t.page.onQuickPromotionSwitch({detail:{value:true}})
  tierInput(t.page,0,'minQty','10'); tierInput(t.page,0,'unitPrice','13')
  t.page.onQuickTierEdit({currentTarget:{dataset:{action:'add'}}})
  tierInput(t.page,1,'minQty','20'); tierInput(t.page,1,'unitPrice','11')
  const tiers=[{minQty:10,unitPrice:13},{minQty:20,unitPrice:11}]
  const active = {...row,promotionActive:true,promotionTiers:tiers}
  t.state.catalog=()=>({code:0,data:[active]}); await t.page.onSaveQuickPrice()
  assert.deepEqual(t.calls[0],['setting',17,{promotionTiers:tiers}]); assert.equal(t.page.data.quickPrice,null)
  t.page.setData({list:[active],loading:false});t.page.onOpenQuickPrice(event(active));t.page.onQuickPromotionSwitch({detail:{value:false}})
  t.state.catalog=()=>({code:0,data:[row]});await t.page.onSaveQuickPrice()
  assert.deepEqual(t.calls[1],['setting',17,{promotionTiers:[]}])
})
test('invalid tier quantities, discount prices and incomplete second tier block any write', async () => {
  const t = fixture(), row = bundleRow()
  t.page.setData({list:[row],loading:false}); t.page.onOpenQuickPrice(event(row));t.page.onQuickPromotionSwitch({detail:{value:true}})
  for (const [q,p] of [['1','10'],['2.5','10'],['2','16'],['2','0'],['2','9.123']]){
    tierInput(t.page,0,'minQty',q);tierInput(t.page,0,'unitPrice',p);await t.page.onSaveQuickPrice();assert.equal(t.calls.length,0)
  }
  tierInput(t.page,0,'minQty','10');tierInput(t.page,0,'unitPrice','12')
  t.page.onQuickTierEdit({currentTarget:{dataset:{action:'add'}}})
  for(const [q,p] of [['',''],['10','11'],['20','13']]){
    tierInput(t.page,1,'minQty',q);tierInput(t.page,1,'unitPrice',p);await t.page.onSaveQuickPrice();assert.equal(t.calls.length,0)
  }
})
test('returnable water opens the existing ticket editor; legacy retail promotions may be ended', async () => {
  const row=item({regularPrice:15,promotionActive:true,promotionPrice:12,effectivePrice:12,promotionTiers:[]}),t=fixture()
  t.page.setData({list:[row],loading:false});t.page.onOpenQuickPrice(event(row))
  assert.equal(t.page.data.quickPrice.promoAvailable,false)
  assert(visible(t).some(n=>n.attrs.bindtap==='onQuickTicketTiers'))
  t.page.onQuickLegacyEnd({detail:{value:true}});t.state.catalog=()=>({code:0,data:[{...row,effectivePrice:15,promotionPrice:null,promotionActive:false}]})
  await t.page.onSaveQuickPrice();assert.deepEqual(t.calls[0],['setting',17,{promotionActive:false}])
  t.page.setData({list:[row],loading:false});t.page.onOpenQuickPrice(event(row));t.page.onQuickTicketTiers()
  assert.equal(t.page.data.showEdit,true);assert.equal(t.page.data.showAdvancedSales,true);assert.equal(t.page.data.pkgProductId,row.id)
})
test('barrel poster reads purchasable bundles for this station and never treats retail or a failed lookup as a package', async () => {
  const row=item({regularPrice:15,promotionActive:false,promotionTiers:[]}), t=fixture()
  t.page.setData({list:[row],loading:false});t.page.onOpenQuickPrice(event(row));t.state.catalog=()=>({code:0,data:[row]})
  const tiers=[{qty:10,price:110,source:'CUSTOM'},{qty:20,price:206,source:'UNIFIED',deliveryFeeOnce:true}]
  t.state.ticketRead=url=>{assert.equal(url,'/api/ticket-packages?stationId=11&productId=17');return {code:0,data:[{qty:1,price:15},...tiers]}}
  await t.page.onOpenPromotionPoster();assert.deepEqual(t.page.data.posterProduct.ticketOffers,tiers)
  t.page.onClosePromotionPoster();t.state.ticketRead=()=>({code:1});await t.page.onOpenPromotionPoster()
  assert.equal(t.page.data.posterProduct,null);assert.match(t.page.data.quickPrice.error,/水票档位/)
})
test('poster reads saved prices and station identity, supports pre-sale preparation and rejects removed products', async () => {
  const row = item({ regularPrice: 15, promotionActive: false }), t = fixture()
  t.page.setData({ list: [row], loading: false }); t.page.onOpenQuickPrice(event(row))
  t.page.onQuickPriceInput({ detail: { value: '99' } })
  let fresh = { ...row, name: '本站新名', spec: '12L', effectivePrice: 9, promotionPrice: 9, promotionActive: true }
  t.state.catalog = () => ({ code: 0, data: [fresh] })
  await t.page.onOpenPromotionPoster()
  assert.equal(t.page.data.posterProduct.name, '本站新名'); assert.equal(t.page.data.posterProduct.effectivePrice, 9)
  assert.equal(t.page.data.posterStationName, '合成水站')
  const poster = visible(t).find(n => n.tag === 'product-promotion-poster')
  assert(poster); assert.equal(poster.attrs.bindclose, 'onClosePromotionPoster')
  t.page.onClosePromotionPoster(); assert.equal(t.page.data.quickPrice.value, '99')
  fresh.enabled = 0; await t.page.onOpenPromotionPoster(); assert.equal(t.page.data.posterProduct.effectivePrice, 9)
  t.page.onClosePromotionPoster()
  fresh.selected = false; await t.page.onOpenPromotionPoster(); assert.equal(t.page.data.posterProduct, null)
  fresh.selected = true
  t.state.station = () => ({ code: 0, data: { id: 99, name: '另一站' } })
  await t.page.onOpenPromotionPoster(); assert.equal(t.page.data.posterProduct, null)
  const gate = deferred(); t.state.station = () => gate.promise
  const pending = t.page.onOpenPromotionPoster(); t.page.closeQuickPrice()
  gate.resolve({ code: 0, data: { id: 11, name: '合成水站' } }); await pending
  assert.equal(t.page.data.posterProduct, null); assert.equal(t.calls.length, 0)
})
test('save and make poster opens the verified promotion immediately, including after a lost write response', async () => {
  for (const unknown of [false, true]) {
    const row = bundleRow(), t = fixture()
    t.page.setData({ list: [row], loading: false }); t.page.onOpenQuickPrice(event(row))
    t.page.onQuickPromotionSwitch({ detail: { value: true } })
    tierInput(t.page,0,'minQty','10'); tierInput(t.page,0,'unitPrice','12')
    assert(visible(t).some(n => n.text === '保存并做海报'))
    let catalogReads = 0
    t.state.catalog = () => { catalogReads++; return { code: 0, data: [{ ...row, effectivePrice: 15, promotionActive: true, promotionTiers:[{minQty:10,unitPrice:12}] }] } }
    if (unknown) t.state.setting = () => { throw Object.assign(Error('timeout'), { transportUnknown: true }) }
    await t.page.onQuickPricePosterTap()
    if (unknown) {
      assert.equal(t.page.data.posterProduct, null); assert.equal(t.page.data.quickPrice.posterAfterCheck, true)
      await t.page.onSaveQuickPrice()
    }
    assert.equal(t.calls.length, 1); assert.equal(catalogReads, 1); assert.deepEqual(t.page.data.posterProduct.promotionTiers,[{minQty:10,unitPrice:12}])
    assert.equal(t.page.data.quickPrice.dirty, false)
    t.page.onClosePromotionPoster(); assert.equal(t.page.data.quickPrice.current, '15.00')
  }
})
test('newly saved product opens its poster from its list menu and returns directly to the list', async () => {
  const t = fixture(null, { realCatalog: true }), row = item({ id: 91, enabled: 0, regularPrice: 12, effectivePrice: 12 })
  t.state.catalog = () => ({ code: 0, data: [row] })
  t.openAdd(); await t.page.onSaveEdit(); await t.page.loadData()
  assert.equal(t.calls.filter(call => call[0] === 'create').length, 1)
  assert(!visible(t).some(n => n.attrs.catchtap === 'onCardPromotionPoster'))
  t.page.onProductCardMore(event(row))
  const button = visible(t).find(n => n.attrs.catchtap === 'onCardPromotionPoster'); assert(button)
  await t.page[button.attrs.catchtap](event(row))
  assert.equal(t.page.data.posterProduct.id, 91); assert.equal(t.page.data.posterProduct.enabled, 0)
  t.page.onClosePromotionPoster(); assert.equal(t.page.data.quickPrice, null)
})
test('shared template text saves and clears only the station overrides, keeping brand and source values intact', async () => {
  const edit = (t, field, value) => t.page.onEditFieldInput({ currentTarget: { dataset: { field } }, detail: { value } })
  for (const [name, spec, nameValue, specValue] of [['站内名称', '12L', '站内名称', '12L'], ['', '', '', '']]) {
    const t = fixture(), row = item({ ownerStationId: null, platformName: '公共名称', platformSpec: '18L' })
    t.page.onOpenSetting(event(row)); t.page.setData({ pkgReady: true })
    edit(t, 'name', name); edit(t, 'spec', spec); edit(t, 'brand', '不应写入')
    t.state.catalog = () => ({ code: 0, data: [{ ...row, name: nameValue || row.platformName, spec: specValue || row.platformSpec }] })
    await t.page.onSaveEdit()
    assert.equal(t.calls.length, 1); const [method, id, payload] = t.calls[0]
    assert.equal(method, 'setting'); assert.equal(id, 17)
    assert.equal(payload.stationProductName, nameValue); assert.equal(payload.stationProductSpec, specValue)
    assert(!['name','brand','spec','price'].some(field => Object.hasOwn(payload, field)))
    assert.equal(t.page.data.showEdit, false); assert.equal(t.page.data.editForm.brand, row.brand)
  }
})
test('one owned PUT saves visible prices and priority without overwriting live inventory', async () => {
  const t = fixture(); openOwned(t)
  t.page.onEditFieldInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '新名称' } })
  await t.page.onSaveEdit()
  assert.equal(t.calls.length, 1); const [kind, id, body] = t.calls[0]
  assert.equal(kind, 'edit'); assert.equal(id, 17); assert.equal(body.name, '新名称')
  assert.equal(body.price, 15); assert.equal(body.deposit, 50)
  assert.equal(body.salePrice, 0); assert.equal(body.depositPrice, 0); assert.equal(body.priorityDisplay, 1)
  assert(!Object.hasOwn(body, 'quantity')); assert.equal(body.enabled, 1)
})
test('platform products use the shared image and edit layout while saving only station configuration', async () => {
  const t = fixture(); t.page.onOpenSetting(event(item({ ownerStationId: null, stationImageEditable: true })))
  t.page.setData({ pkgReady: true })
  assert.equal(t.page.data.showSetting, true); assert.equal(t.page.data.showEdit, true)
  t.page.onProductSectionTap({ currentTarget: { dataset: { section: 'details' } } })
  const controls = visible(t)
  assert(controls.some(n => n.attrs.class === 'modal-img product-edit-image'))
  assert(controls.some(n => (n.text || '').includes('商品名称、规格等资料由公共模板维护')))
  for (const field of ['name','brand','spec','description']) assert(controls.some(n => n.attrs['data-field'] === field && n.attrs.disabled))
  assert.equal(controls.find(n => n.attrs.bindtap === 'uploadImage').attrs.disabled, '{{productInactive || saving || (showSetting && !stationImageEditable)}}'); assert.equal(t.page.data.saving, false)
  assert(!controls.some(n => n.attrs.bindtap === 'onRemoveProduct'))
  t.page.onEditFieldInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: 'must not change public template' } })
  assert.equal(t.page.data.editForm.name, '合成商品')
  t.page.onEditFieldInput({ currentTarget: { dataset: { field: 'price' } }, detail: { value: '16' } })
  await t.page.onSaveEdit()
  assert.equal(t.calls.length, 1); assert.equal(t.calls[0][0], 'setting'); assert.equal(t.calls[0][2].salePrice, 16)
  assert(!['name', 'brand', 'spec', 'imageObjectName', 'price', 'quantity'].some(k => Object.hasOwn(t.calls[0][2], k)))
})
test('late platform form mutation cannot attach packages or close the changed editor', async () => {
  const t = fixture(), gate = deferred(); t.page.onOpenSetting(event(item({ ownerStationId: null, ticketEnabled: 1 })))
  t.page.setData({ pkgReady: true }); t.state.setting = () => gate.promise
  const save = t.page.onSaveEdit(); t.page.setData({ 'editForm.price': '99' }); gate.resolve({ code: 0 }); await save
  assert.equal(t.packages.length, 0); assert.equal(t.page.data.showEdit, true)
})

test('a different station owner cannot enter the local editor', () => {
  const t = fixture(); t.page.onOpenSetting(event(item({ ownerStationId: 22 })))
  assert.equal(t.page.data.showEdit, false); assert.equal(t.page.data.showSetting, false); assert.equal(t.calls.length, 0)
})
test('inventory entry rejects another station and an unselected public template', () => {
  const t = fixture()
  t.page.onOpenInventory(event(item({ ownerStationId: 22 })))
  assert.equal(t.page.data.showInventory, false)
  t.page.onOpenInventory(event(item({ ownerStationId: null, selected: false })))
  assert.equal(t.page.data.showInventory, false)
})
for (const kind of ['platform', 'owned', 'resume', 'inventory']) test('reopening ' + kind + ' clears stale keyboard offset and reaches viewport bottom', () => {
  const t = fixture(); t.wx.getWindowInfo = () => ({ windowHeight: 568 }); t.openAdd()
  t.page.onProductKeyboardHeightChange({ detail: { height: 260 } }); t.page.closeEdit()
  // Some hosts omit the final height=0 callback when its focused input is removed.
  if (kind === 'resume') t.page.onResumeProductEditor()
  else if (kind === 'inventory') { t.page.setData({ list: [item()] }); t.page.onOpenInventory(event(item())) }
  else t.page.onOpenSetting(event(item({ ownerStationId: kind === 'platform' ? null : 11 })))
  const g = sheetGeometry(t.page); assert.equal(g.bottom, 0); assert.equal(g.height + g.bottom, 568 - 56)
})
test('physical shortage uses remaining quantity and keeps order-impact confirmation', () => {
  const t = fixture(); const row = item(); t.page.setData({ list: [row] }); t.page.onOpenInventory(event(row)); let modal; t.wx.showModal = o => { modal = o }
  t.page.onStockModeChange({ currentTarget: { dataset: { mode: 'loss' } } })
  t.page.onStockInput({ detail: { value: '8' } }); t.page.onSubmitStock()
  assert.equal(modal.title, '确认登记短缺 / 报损'); assert.equal(modal.confirmText, '确认报损')
  assert(modal.content.includes('从 10 件调整为 8 件')); assert(modal.content.includes('按订单需要顺序减少订单预留'))
  assert(modal.content.includes('补货、协商延期或取消退款'))
  assert.equal(modal.editable, true); assert.equal(t.calls.length, 0)
  assert.equal(t.page.data.stockAfterText, '报损登记后 8 件（少 2 件）')
  assert(!visible(t).some(n => /实盘亏损|＝ 盘点/.test(n.text || '')))
})
test('shortage confirmation requires a reason before calling the loss API', () => {
  const t = fixture(); const row = item(); t.page.setData({ list: [row] }); t.page.onOpenInventory(event(row)); let modal
  t.wx.showModal = o => { modal = o }
  t.page.onStockModeChange({ currentTarget: { dataset: { mode: 'loss' } } })
  t.page.onStockInput({ detail: { value: '8' } }); t.page.onSubmitStock()
  modal.success({ confirm: true, content: '  ' })
  assert.equal(t.calls.length, 0)
  assert.equal(t.page.data.stockConfirmPending, false)
})
test('direct removal still opens original danger confirmation and stale account confirmation does nothing', () => {
  for (const ownerStationId of [11, null]) {
    const t = fixture(); let modal
    t.wx.showActionSheet = () => assert.fail('single removal action must not open a menu')
    t.wx.showModal = o => { modal = o }
    t.page.onRequestRemoveProduct(event(item({ ownerStationId })))
    assert.equal(modal.title, '移除商品'); assert.equal(modal.confirmText, '移除'); assert.equal(modal.confirmColor, '#BD3328')
    assert(modal.content.includes(ownerStationId ? '历史订单仍保留' : '库存必须先核对为 0'))
    modal.success({ confirm: false }); assert.equal(t.calls.length, 0)
    t.app.globalData.userInfo.staffId = 2; modal.success({ confirm: true }); assert.equal(t.calls.length, 0)
  }
})

test('closing a platform editor releases the page scroll lock and restores its save mode on resume', () => {
  const t = fixture(); t.page.onOpenSetting(event(item({ ownerStationId: null }))); t.page.closeEdit()
  assert.equal(t.page.data.showEdit, false); assert.equal(t.page.data.showSetting, false)
  t.page.onResumeProductEditor(); assert.equal(t.page.data.showEdit, true); assert.equal(t.page.data.showSetting, true)
})

test('opening new product after a platform editor resets the shared save mode', async () => {
  const t = fixture(); t.page.onOpenSetting(event(item({ ownerStationId: null }))); t.page.closeEdit(); t.openAdd()
  assert.equal(t.page.data.showSetting, false)
  await t.page.onSaveEdit(); assert.equal(t.calls[0][0], 'create')
})

test('shared editor resumes the most recently closed product with its own stock and mode', () => {
  const t = fixture(); openOwned(t); t.page.onStockInput({ detail: { value: '3' } })
  t.page.closeEdit(); t.page.onOpenSetting(event(item({ id: 18, ownerStationId: null, quantity: 99 }))); t.page.closeSetting()
  t.page.onResumeProductEditor()
  assert.equal(t.page.data.editId, 18); assert.equal(t.page.data.setting.id, 18)
  assert.equal(t.page.data.setting.quantity, 99); assert.equal(t.page.data.stockInput, ''); assert.equal(t.page.data.showSetting, true)
})
test('late inbound receipt after native Back updates the resumed draft and price save never rewrites that quantity', async () => {
  const t = fixture(), gate = deferred(); openOwned(t)
  t.state.inbound = async (station, items, key) => { await gate.promise; t.state.stock = 15; return { code: 0, data: { status: 'APPLIED', stationId: station, items, clientRequestId: key } } }
  const pending = t.page.doInbound(5); t.page.onProductEditorBeforeLeave()
  assert.equal(t.page.data.showEdit, false); assert.equal(t.page.data.inboundBusy, true)
  gate.resolve(); await pending; t.page.onResumeProductEditor()
  assert.equal(t.page.data.setting.quantity, 15); assert.equal(t.page.data.editForm.price, '15')
  await t.page.onSaveEdit(); const saved = t.calls.find(c => c[0] === 'edit')
  assert(saved); assert(!Object.hasOwn(saved[2], 'quantity')); assert.equal(t.state.stock, 15)
})


function imageEditor(t) { t.page.onOpenSetting(event(item({ownerStationId:null,stationImageEditable:true,stationImageObjectName:'public/common/old.jpg',imageObjectName:'public/common/old.jpg',imageUrl:'https://example.com/old.jpg',platformImageObjectName:'catalog-sample-original.png',platformImageUrl:'https://example.com/base.png'})));t.page.setData({pkgReady:true}) }
test('platform image saves a durable station key and requires a stored receipt',async()=>{const t=fixture();imageEditor(t);t.page.setData({'editForm.imageObjectName':'public/common/new.jpg'});t.state.setting=async(id,body)=>({code:0,data:{stationImageSaved:true,stationImageRef:body.imageObjectName}});await t.page.onSaveEdit();assert.equal(t.calls[0][0],'setting');assert.equal(t.calls[0][2].imageObjectName,'public/common/new.jpg');assert(!Object.hasOwn(t.calls[0][2],'name'));assert.equal(t.page.data.showEdit,false)})
test('old backend or mismatching receipt leaves image result visibly unconfirmed',async()=>{for(const response of [{code:0},{code:0,data:{stationImageSaved:true,stationImageRef:'public/common/other.jpg'}}]){const t=fixture();imageEditor(t);t.page.setData({'editForm.imageObjectName':'public/common/new.jpg'});t.state.setting=async()=>response;await t.page.onSaveEdit();assert.equal(t.page.data.showEdit,true);assert(t.page.data.productSaveError.includes('图片保存尚未确认'))}})
test('restore sends explicit empty override and does not alter public metadata',async()=>{const t=fixture();imageEditor(t);t.page.onRestorePlatformImage();assert.equal(t.page.data.editForm.imageUrl,'https://example.com/base.png');t.state.setting=async(id,body)=>({code:0,data:{stationImageSaved:true,stationImageRef:''}});await t.page.onSaveEdit();assert.equal(t.calls[0][2].imageObjectName,'');assert.equal(t.calls[0][0],'setting')})
test('an unready capability blocks changed images while unchanged settings remain editable',async()=>{const t=fixture();imageEditor(t);t.page.setData({stationImageEditable:false,'editForm.imageObjectName':'public/common/new.jpg'});await t.page.onSaveEdit();assert.equal(t.calls.length,0);t.page.setData({'editForm.imageObjectName':'public/common/old.jpg'});await t.page.onSaveEdit();assert.equal(t.calls.length,1);assert(!Object.hasOwn(t.calls[0][2],'imageObjectName'))})

;(async () => {
  const done = armWatchdog(30000), results = []
  try {
    for (const t of tests) { try { await t.run(); results.push({ name: t.name, pass: true }); console.log('PASS ' + t.name) }
      catch (e) { results.push({ name: t.name, pass: false, error: e.message }); console.log('FAIL ' + t.name + ': ' + e.message) } }
    if (process.env.REVIEW_OUTPUT) fs.writeFileSync(process.env.REVIEW_OUTPUT, JSON.stringify(results, null, 2))
    if (results.some(r => !r.pass)) process.exitCode = 1
    else console.log('AQUAFLOW_SUITE_OK ' + tests.length)
  } finally { done() }
})().catch(e => { console.error(e); process.exitCode = 1 })
