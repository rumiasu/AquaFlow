'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path')
const { loadPage, createWx, createApp, armWatchdog, ROOT } = require('./harness')
const { parseWxml, renderElements } = require('./wxml-tree')
const { captureSession, beginSession } = require('../../miniapp-user/utils/token')
const { stationStorage } = require('../../miniapp-user/utils/storage')
const assetScope = require('../../miniapp-user/utils/asset-view-station')
const done = armWatchdog()
const ok = data => ({ code: 0, data })
const event = data => ({ currentTarget: { dataset: data } })
const template = { id: 21, stationId: 7, enabled: 1, name: '店里', addressId: 41,
  specialNote: '送前打电话', items: [{ productId: 51, productName: '店用水', quantity: 2 }] }
let count = 0
async function test(name, body) { await body(); count++; console.log('PASS ' + name) }
function checkout({ rows = [template], products = [{ id: 51 }], station = 7, readTemplates } = {}) {
  const calls = [], page = loadPage('miniapp-user/pages/order/create.js', { wx: createWx(), app: createApp(),
    stubs: { 'utils/station': { resolveStationId: async () => station },
      'api/template': { getTemplates: async id => { calls.push(['templates', id]); return readTemplates ? readTemplates() : ok(rows) } },
      'api/product': { getStationProducts: async id => { calls.push(['catalog', id]); return ok(products) } } } })
  page._templateCheckout = { id: 21, stationId: 7, session: captureSession() }
  page.loadItemsProducts = async () => { calls.push(['items', page.data.items]); page.setData({ loading: false }) }
  page.loadAddress = async id => calls.push(['address', id])
  page.loadBarrel = async () => {}
  return { page, calls }
}
const tick = () => new Promise(resolve => setImmediate(resolve))
;(async () => {
  await test('enabled saved list opens its own station and carries no personal note or address in the link', async () => {
    const wx = createWx(), page = loadPage('miniapp-user/pages/template/index.js', { wx })
    page._session = captureSession()
    page.setData({ loading: false, templates: [template], stationId: 7 })
    page.onOrderTemplate(event({ id: 21 }))
    assert.equal(wx.__calls.nav[0].url, '/pages/order/create?stationId=7&templateId=21')
    page.setData({ stationId: 8 }); page.onOrderTemplate(event({ id: 21 }))
    page.setData({ stationId: 7, templates: [{ ...template, enabled: 0 }] }); page.onOrderTemplate(event({ id: 21 }))
    assert.equal(wx.__calls.nav.length, 1)
  })
  await test('checkout reads the current saved list and on-sale catalog, then uses its note, items and exact address', async () => {
    const { page, calls } = checkout(); await page.loadCheckoutTemplate()
    assert.deepEqual(calls, [['templates',7],['catalog',7],['items',[{ productId:51,quantity:2 }]],['address',41]])
    assert.equal(page.data.note,'送前打电话'); assert(page._templateReady)
  })
  await test('a changed station, disabled list or unsold product cannot silently become an order', async () => {
    const changed = checkout({station:8}); await changed.page.loadCheckoutTemplate()
    assert.equal(changed.calls.length,0); assert.match(changed.page.data.productsError,/水站/)
    const disabled = checkout({rows:[{...template,enabled:0}]}); await disabled.page.loadCheckoutTemplate()
    assert(!disabled.page._templateReady); assert.match(disabled.page.data.productsError,/停用/)
    const missing = checkout({products:[]}); await missing.page.loadCheckoutTemplate()
    assert(!missing.page._templateReady); assert.equal(missing.page.data.templateNeedsEdit,true)
    assert.match(missing.page.data.productsError,/店用水/)
  })
  await test('a legacy list without an address and a deleted saved address both require a fresh choice', async () => {
    const page = loadPage('miniapp-user/pages/order/create.js',{stubs:{'api/address':{getAddresses:async()=>ok([{id:99,isDefault:1,detail:'家里'}])}}})
    page._templateCheckout = { id:21 }; await page.loadAddress(null); assert.equal(page.data.address,null)
    await page.loadAddress(41); assert.equal(page.data.address,null)
    await page.loadAddress(99); assert.equal(page.data.address.id,99)
  })
  await test('changing accounts while reading a saved list discards the original note, address, and items', async () => {
    let reply
    const { page, calls } = checkout({ readTemplates: () => new Promise(resolve => { reply = resolve }) })
    const reading = page.loadCheckoutTemplate()
    await tick(); beginSession(); reply(ok([template])); await reading
    assert(!page._templateReady); assert(!page.data.note)
    assert.deepEqual(calls.map(request => request[0]), ['templates', 'catalog'])
    page.setData({pendingOrderId:123, address:{id:41,detail:'上个账号地址'}, showDetailPopup:true})
    page.onShow()
    const view = renderElements(parseWxml(fs.readFileSync(path.join(ROOT,'miniapp-user/pages/order/create.wxml'),'utf8')),page.data,{includeText:true})
    assert(view.some(node=>node.attrs.bindtap==='onBackToTemplates'))
    assert(!view.some(node=>node.attrs.bindtap==='onSubmit'||node.attrs.bindtap==='onChooseAddress'||(node.text||'').includes('上个账号地址')))
  })
  await test('editing a saved list keeps its specific products, quantities and address, and never adopts a default for a missing address', async () => {
    const choices = [{ id: 75, isDefault: 1 }, { id: 41 }], goods = [{ id: 52, name:'瓶装水' },{ id: 51, name:'桶装水' }]
    const page = loadPage('miniapp-user/pages/template/index.js',{stubs:{
      'utils/station':{resolveStationId:async()=>7}, 'api/product':{getStationProducts:async()=>ok(goods)}, 'api/address':{getAddresses:async()=>ok(choices)} }})
    const items = [{productId:51,quantity:2},{productId:52,quantity:3}]
    for (const [oldId, expected] of [[41,41],[42,null],[null,null]]) {
      page.onEditTemplate(event({template:{...template,addressId:oldId,items}}))
      await tick()
      assert(page.data.formReady, page.data.formLoadError || '等待清单可编辑')
      assert.equal(page.data['form.addressId'],expected) // The page harness records native dotted setData updates by key.
      assert.deepEqual(page.data.form.items.map(row=>[row.productId,row.quantity]), [[51,2],[52,3]])
    }
  })
  await test('a ticket top-up deep link opens a purchase in the order station even after viewing another wallet', async () => {
    const wx = createWx(), app = createApp()
    const create = loadPage('miniapp-user/pages/order/create.js',{wx,app})
    create.setData({stationId:7}); create.onGoBuyTicket()
    assert.equal(wx.__calls.nav[0].url,'/pages/ticket/index?stationId=7&purchase=1')
    const ticket = loadPage('miniapp-user/pages/ticket/index.js',{wx,app,stubs:{
      'api/ticket':{getTicketAccounts:async()=>ok([]), getTicketRecords:async()=>ok([])},
      'api/product':{getStationProducts:async id=>{assert.equal(id,7);return ok([])}} }})
    ticket.onLoad({stationId:'8'}); let opened = 0
    ticket.onShowPurchase=()=>{opened++;assert.equal(ticket.data.currentStationId,7)}
    ticket.onLoad({stationId:'7',purchase:'1'}); await ticket.loadData(); await ticket.loadData()
    assert.equal(opened,1)
  })
  await test('refund help calls the viewed ticket station and discards its phone if the view switches', async () => {
    const wx=createWx(), numbers=[], requests=[]; wx.makePhoneCall=o=>numbers.push(o.phoneNumber)
    const page=loadPage('miniapp-user/pages/ticket/index.js',{wx,stubs:{'api/station':{getStationPublicPhone:id=>new Promise(resolve=>requests.push([id,resolve]))}}})
    stationStorage.set({id:7,name:'订水站'}); page.onLoad({stationId:'8'}); page.onExitHelp()
    assert.equal(requests[0][0],8); requests[0][1](ok({id:8,phone:'13000000008'})); await tick()
    assert.deepEqual(numbers,['13000000008'])
    page.onExitHelp(); assetScope.select(page,{id:7}); requests[1][1](ok({id:8,phone:'13000000008'})); await tick()
    assert.equal(numbers.length,1)
  })
  await test('order deposit links use the asset station and only a specific verified barrel product', async () => {
    const wx=createWx(), page=loadPage('miniapp-user/pages/order/detail.js',{wx})
    page._orderId=100;page._detailSeq=1;page._detailContext={id:100,seq:1,session:captureSession()}
    page.setData({order:{id:100,stationId:7,deliveryStationId:8},items:[{productId:51,quantityUnit:'桶'},{productId:52,quantityUnit:'瓶'},{productId:53,quantityUnit:'桶'}]})
    page.onViewOrderBarrels(event({id:53}));page.onViewOrderBarrels(event({id:52}));page.onViewOrderBarrels(event({}))
    page.setData({order:{id:100,deliveryStationId:8}})
    page.onViewOrderBarrels(event({id:53}));page.onViewOrderBarrels(event({}))
    assert.deepEqual(wx.__calls.nav.map(n=>n.url),['/pages/barrel/index?from=order&stationId=7&productId=53','/pages/barrel/index?from=order&stationId=7'])
  })
  await test('an order with several eligible barrels selects the tapped product, while a legacy order leaves the choice open', async () => {
    const page = loadPage('miniapp-user/pages/barrel/index.js')
    page.onLoad({from:'order',stationId:'7'})
    page.setData({orderAssetPick:true,stationReturnQty:4,refreshing:false,
      summary:{independentRights:true},returnProductOptions:[{id:51},{id:53}]})
    page.syncReturnRecovery=()=>null
    const previews=[]; page.refreshPreview=()=>previews.push(page.data['returnForm.productId'])
    page.onShowReturnModal(event({productId:'53'}))
    assert.equal(page.data['returnForm.productId'],53)
    page.onShowReturnModal(event({productId:'99'})); assert.deepEqual(previews,[53])
    page.onShowReturnModal(event({})); assert.equal(page.data['returnForm.productId'],null)
    assert.deepEqual(previews,[53])
  })
  console.log('AQUAFLOW_SUITE_OK '+count)
})().catch(error=>{console.error(error);process.exitCode=1}).finally(done)
