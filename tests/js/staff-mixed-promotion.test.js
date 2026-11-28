const assert = require('node:assert/strict')
const { loadPage, createWx, createApp } = require('./harness')
const { posterData, drawPoster } = require('../../miniapp-delivery/components/ProductPromotionPoster/art')
const dataset = (data, value) => ({ currentTarget: { dataset: data }, detail: { value } })
const route = 'miniapp-delivery/pages/station-mgmt/'
const groupsPath = '/api/manager/catalog/promotion-groups'
function deepSet(page) {
  page.setData = function (patch, cb) {
    for (const [key, v] of Object.entries(patch)) {
      const parts = key.replace(/\[(\d+)\]/g, '.$1').split('.')
      let target = this.data
      while (parts.length > 1) target = target[parts.shift()]
      target[parts[0]] = v
    }
    if (cb) cb()
  }
}
async function run() {
  const app = createApp({ _loginGeneration: 1, globalData: { userInfo: { stationId: 4, staffId: 6, role: 'STATION_MANAGER' } } })
  const wx = createWx(), calls = []
  let groups = [], failWrite = false, failRead = false
  const catalog = [2,2,1,1,2].map((category,i) => ({ id:i+1, category, name:'水' + (i+1), enabled:1, selected:true, status:1,
    ticketEnabled:0, regularPrice:20 + i, effectivePrice:20+i, effectiveTicketPrice:18 + i, maxPerOrder:i === 0 ? 12 : 8,
    ...(i === 4 ? {promotionGroupId:'other'} : {}) }))
  const readCatalog = () => catalog.map(p => {
    const group = groups.find(g => g.members.some(m => m.productId === p.id))
    return group ? { ...p, promotionGroupId:group.id, promotionGroupName:group.name, promotionActive:true,
      promotionTiers:group.members.find(m => m.productId === p.id).promotionTiers } : p
  })
  const request = {
    get: async url => {
      if (failRead) throw Error('连接中断')
      return { code:0, data:url === groupsPath ? groups : readCatalog() }
    },
    put: async (url, body) => {
      calls.push({ url, body })
      if (url.endsWith('/end')) groups = groups.filter(g => url !== groupsPath + '/' + g.id + '/end')
      else { const id = body.id || ('g' + body.category); groups = [...groups.filter(g => g.id !== id),{...body,id}] }
      if (failWrite) { failRead=true; throw Error('连接中断') }
    }
  }
  let modal
  const page = loadPage(route+'promotion-groups/index.js',{wx,app,
    stubs:{ 'utils/request':request,'utils/business-dialog':{ showBusinessModal:opts=>{modal=opts} } }})
  deepSet(page)
  await page.onShow()
  const select = id => page.onSelect(dataset({id}))
  const num = (tier,id,value) => page.onNumber(dataset(id ? {tier,id} : {tier},String(value)))
  const editGroup = async (category, a, b) => {
    page.onNew(dataset({category})); page.onName({detail:{value:'任选'+category}})
    select(a); select(5); assert.deepEqual(page.data.draft.ids,[a])
    await page.onSave(); assert.match(page.data.error,/两款/)
    select(b); num(0,null,10); num(0,a,15); num(0,b,16)
    page.onTier(dataset({})); num(1,null,category === 1 ? 5001 : 21); num(1,a,16); num(1,b,14)
    await page.onSave(); assert.match(page.data.error, category === 1 ? /5000/ : /最多可买 20/)
    num(1,null,20)
    await page.onSave(); assert.match(page.data.error,/上一档/)
    num(1,a,13)
    await page.onSave()
  }
  await editGroup(2,1,2)
  assert.equal(page.data.draft,null)
  assert.deepEqual(groups[0].members.map(m=>m.promotionTiers),[
    [{minQty:10,unitPrice:15},{minQty:20,unitPrice:13}],[{minQty:10,unitPrice:16},{minQty:20,unitPrice:14}]])
  assert.equal(page.data.groups[0].posters.length,2)
  console.log('PASS selected mixed groups override quantity limits per product and preserve each tier and price')
  failWrite = true
  await editGroup(1,3,4)
  assert.equal(page.data.check,true); assert.equal(calls.length,2)
  await page.onSave(); assert.equal(calls.length,2)
  failWrite = false; failRead = false; await page.load()
  assert.equal(page.data.check,false); assert.equal(page.data.draft,null); assert.equal(groups.length,2)
  console.log('PASS new mixed ticket group uses ticket prices and a lost response verifies without another write')

  const assist = loadPage(route+'place-order/index.js',{wx,app,stubs:{ 'utils/request':request }})
  assist.data.stationId=4; await assist.loadProducts()
  assist.mutateCart(1,6); assist.mutateCart(2,3)
  assert.deepEqual(assist.data.cartLines.map(l=>l.price),['20','21'])
  assist.onSelectProduct(dataset({id:2})); assist.onChooseTier(dataset({id:2,quantity:10}))
  assert.deepEqual(assist.data.cartLines.map(l=>[l.quantity,l.price]),[[6,'15'],[4,'16']])
  assist.onChooseTier(dataset({id:2,quantity:20})); assert.equal(assist.data.totalQty,10)
  assert.deepEqual(assist.data.activeProduct.peers.map(p=>p.id),[1])
  assist.mutateCart(1,-1); assert.deepEqual(assist.data.cartLines.map(l=>l.price),['21','20'])
  assist.mutateCart(3,10); assert.equal(assist.data.cartLines.find(l=>l.productId===3).price,'22')
  console.log('PASS assist counts only direct-sale peers and restores prices below a threshold')

  const ctx = { measureText:t=>({width:t.length*10}), fillText:t=>texts.push(t) }, texts=[]
  for (const key of ['save','restore','rect','clip','beginPath','fillRect','moveTo','lineTo','quadraticCurveTo','bezierCurveTo','arc','stroke','drawImage']) ctx[key]=()=>{}
  const ticket = posterData({...readCatalog()[2],groupPeerNames:['水4'],posterTierIndex:1},'本站')
  drawPoster(ctx,ticket,null)
  assert.equal(ticket.price,'13'); assert(texts.includes('/ 张')); assert(texts.includes('活动款合计满 20 张 · 本款每张票')); assert(texts.some(t=>t.includes('水4')))
  drawPoster(ctx,posterData(readCatalog()[0],'本站'),null); assert(texts.includes('活动款合计满 10 件 · 本款每瓶单价'))
  drawPoster(ctx,posterData({...readCatalog()[0],unit:'桶',promotionGroupUnit:'桶'},'本站'),null); assert(texts.includes('活动款合计满 10 桶 · 本款每桶单价'))
  console.log('PASS ticket and merchandise posters state mixed threshold, member unit price and participating products')
  page.onEdit(dataset({id:'g2'}))
  assert.equal(page.data.selected.length,2); assert.equal(page.data.draft.tiers[1].prices[2],'14')
  page.onEnd(); modal.success({confirm:true}); await new Promise(resolve=>setImmediate(resolve))
  assert.equal(groups.length,1);assert.equal(groups[0].category,1);assert.equal(page.data.draft,null)
  console.log('PASS reopening and ending an activity preserves the other group')
  const payments = loadPage(route+'payments/index.js',{wx,app})
  const receipt = {ticketQty:10,amount:156,ticketGroupItems:[
    {productId:3,productName:'甲水',quantity:4,unitPrice:15,amount:60}, {productId:4,productName:'乙水',quantity:6,unitPrice:16,amount:96}]}
  assert.deepEqual(payments.decoratePayments([receipt],'pending')[0].ticketLines.map(r=>[r.name,r.qty,r.amount]),[['甲水',4,'¥60.00'],['乙水',6,'¥96.00']])
  assert.equal(payments.decoratePayments([{...receipt,amount:150}],'ticketHistory')[0].ticketLinesError,true)
  console.log('PASS mixed ticket receipts show each purchased quantity and flag totals that disagree')
  console.log('AQUAFLOW_SUITE_OK 6')
}
run().catch(err=>{console.error(err);process.exitCode=1})
