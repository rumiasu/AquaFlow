const assert = require('assert')
const path = require('path')
const { parseWxml, renderElements } = require('./wxml-tree')
const Module = require('module')
const { loadPage, createWx, createApp, armWatchdog, ROOT } = require('./harness')
const done = armWatchdog(30000)
const suite = []
const test = (name, fn) => suite.push([name, fn])
const ok = data => ({ code: 0, data })
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
const A = { id: 11, name: '原下单站', status: 1, statusText: '正常站点' }
const B = { id: 22, name: '名称很长的历史资产水站第二营业服务中心', status: 2, statusText: '停业 · 可查看历史资产' }
const summary = (n=2) => ({ independentRights: true, rightBuckets: n+1, occupiedBuckets: n,
  heldBuckets: n+1, availableRights: n, owedBuckets: 0, pendingDeliveryBuckets: 0, pendingReturns: 0,
  storageBuckets: 1, depositBalance: n*60 })
const holding = { productId: 5, productName: '桶装水', independentRights:true, assetQty: 3, heldTotalQty: 3, inTransitQty: 0,
  occupiedQty: 2, owedQty: 0, storageQty: 1, availableRights: 1, deposit: 60 }
function context() {
  const wx = createWx(), app = createApp()
  wx.__storage.set('selectedStation', A)
  app.globalData.accessToken = 'customer-seven'
  delete require.cache[require.resolve(path.join(ROOT,'miniapp-user/utils/asset-view-station.js'))]
  return { wx, app }
}
function page(rel, api={}, env=context()) {
  const stubs = {
    'api/asset-stations': { getAssetStation: api.station || (async id => ok(id===22?B:A)), listAssetStations: api.list || (async () => ok({ stations:[A,B],hasMore:false,nextStationId:null })) },
    'api/barrel': { getBarrelSummary: api.summary || (async () => ok(summary())),
      getBarrelSummaryByType: api.holdings || (async () => ok([holding])), getBarrelRecords: api.records || (async () => ok([])),
      previewBarrelReturn: api.preview || (async () => ok({ refundAmount:60 })), requestBarrelReturn: api.submit || (async () => ok(null)) },
    'api/ticket': { getTicketAccounts: api.accounts || (async () => ok([{remainQuantity:4}])),
      getTicketRecords: api.records || (async () => ok([])), getTicketPackages: api.packages || (async () => ok([])),
      quoteTicketGroup:api.groupQuote, purchaseTicketGroup:api.groupPurchase, getTicketPurchaseResult:api.result },
    'api/product': { getStationProducts: api.products || (async () => ok([{id:5,category:1,name:'水',price:20}])) },
    'api/company': { getCompanyInfo: async () => ok(null) },
    'utils/request': { get: api.deposit || (async () => ok([])) }
  }
  const p = loadPage('miniapp-user/pages/'+rel+'.js',{stubs,...env})
  return { p, env, stubs }
}
const select = (p, station=B) => p.onAssetStationChange({detail:station})

test('product ticket link opens the selected barrel packages without buying or changing its draft; old bottle assets remain visible', async () => {
  const reads = []
  const {p} = page('ticket/index',{
    products:async () => ok([{id:5,category:1,ticketEnabled:0,hasTicketPackages:true,name:'循环桶'}, {id:6,category:2,ticketEnabled:1,name:'一次性水'}]),
    accounts:async () => ok([{productId:6,remainQuantity:2,rightAmount:18}]),
    packages:async (stationId,productId) => {
      reads.push([stationId,productId])
      return ok([{source:'CUSTOM',packageId:70,qty:10,price:150,unitPrice:15},
        {source:'CUSTOM',packageId:71,qty:20,price:280,unitPrice:14}])
    }
  })
  const set = p.setData.bind(p)
  p.setData = (patch,cb) => {
    for (const [key,value] of Object.entries(patch)) if (key.startsWith('buyForm.')) p.data.buyForm[key.slice(8)] = value
    set(patch,cb)
  }
  p.refreshOnlineChannel = () => {}
  p.onLoad({stationId:String(A.id),purchase:'1',productId:'5'})
  await p.loadData()
  assert.deepStrictEqual(reads,[[A.id,5]])
  assert.deepStrictEqual(p.data.buyProducts.map(item => item.id),[5])
  assert.deepStrictEqual(p.data.buyPackages.map(item => [item.qty,item.price]),[[10,150],[20,280]])
  assert.equal(p.data.buyForm.selectedTierKey,''); assert.equal(p._uiDraftEdited,false)
  assert.equal(p.data.accounts[0].productId,6); assert.equal(p.data.totalTickets,2)
})

test('a disabled multi-ticket offer closes its obsolete link without removing single ticket sales', async () => {
  const {p} = page('ticket/index',{products:async () => ok([{id:7,category:1,hasTicketPackages:false,ticketEnabled:1}])})
  p.refreshOnlineChannel = () => {}
  p.onLoad({stationId:String(A.id),purchase:'1',productId:'7'})
  await p.loadData()
  assert.equal(p.data.showPurchase,false); assert(p.data.purchaseNotice.includes('暂无可购水票套餐'))
  assert.deepStrictEqual(p.data.buyProducts.map(row => row.id),[7])
})

const mixedProducts = [
  {id:5,name:'甲',category:1,promotionGroupId:'G',promotionGroupName:'任选水票',hasTicketPackages:false,promotionTiers:[{minQty:10,unitPrice:16},{minQty:20,unitPrice:14}]},
  {id:8,name:'乙',category:1,promotionGroupId:'G',hasTicketPackages:false,promotionTiers:[{minQty:10,unitPrice:10},{minQty:20,unitPrice:8}]},
  {id:9,name:'一次性',category:2,promotionGroupId:'G',promotionTiers:[{minQty:10,unitPrice:5}]}]
const selectQty = (p,id,quantity) => p.onGroupQuantity({currentTarget:{dataset:{id}},detail:{value:String(quantity)}})
function mixedQuote(body) {
  const quantity = body.items.reduce((sum,row) => sum+row.quantity,0), minQty = quantity >= 20 ? 20 : 10
  const items = body.items.map(row => {
    const unitPrice = mixedProducts.find(p => p.id === row.productId).promotionTiers.find(t => t.minQty === minQty).unitPrice
    return {...row,unitPrice,amount:unitPrice*row.quantity}
  })
  return {...body,quantity,minQty,amount:items.reduce((sum,i)=>sum+i.amount,0),items}
}
async function openMixed(api = {}) {
  const {p,env} = page('ticket/index',{products:async()=>ok(mixedProducts),...api})
  p.refreshOnlineChannel = () => {}
  p.onLoad({stationId:String(A.id),purchase:'1',productId:'8'}); await p.loadData()
  return {p,env}
}
test('mixed ticket deep link quotes selected barrel products together and recovers the same cash payment', async () => {
  const sent = [],quotes = []
  let payment
  const {p} = await openMixed({
    groupQuote:async body => { quotes.push(body); return ok(mixedQuote(body)) },
    groupPurchase:async body => {
      sent.push(body); const q = mixedQuote(body)
      payment = {...q,paymentId:608,status:1,paymentMethod:2,items:q.items.slice().reverse()}
      return ok(payment)
    },
    result:async () => ok({...payment,status:2})
  })
  assert.equal(p.data.ticketGroup.id,'G'); assert.deepStrictEqual(p.data.groupSelection.rows.map(r=>r.id),[5,8])
  selectQty(p,5,6); selectQty(p,8,3); await p.loadGroupQuote()
  assert.match(p.data.groupSelection.hint,/再选 1 张/); assert.equal(quotes.length,0)
  selectQty(p,8,4); await p.loadGroupQuote()
  assert.equal(p.data.groupQuote.amount,136); assert.equal(p.data.groupSelection.rows[1].line.amount,40)
  p.onGroupPaymentMethod({currentTarget:{dataset:{id:2}}})
  await p.onGroupSubmit()
  assert.equal(sent.length,1); assert.equal(sent[0].expectedAmount,136)
  assert.deepStrictEqual(sent[0].expectedItems,[{productId:5,quantity:6,unitPrice:16},{productId:8,quantity:4,unitPrice:10}])
  const saved = p.restorePurchaseIntent()
  assert.equal(saved.result.status,1); assert(p.data.purchaseRecoveryText.includes('10 张'))
  assert.equal(p.validPurchaseResult(saved,{...payment,items:payment.items.map(i=>({...i,unitPrice:i.productId===8?16:10}))}),false)
  await p.onQueryPurchaseResult()
  assert.equal(p.data.pendingPurchase,null); assert.equal(sent.length,1)
})
test('a late group quote cannot restore a previous selection or charge a missing member', async () => {
  const slow = deferred(),sent = []
  let request
  const {p} = await openMixed({groupQuote:body=>{request=body;return slow.promise},groupPurchase:b=>sent.push(b)})
  selectQty(p,5,6); selectQty(p,8,4)
  const pending = p.loadGroupQuote()
  selectQty(p,8,3); slow.resolve(ok(mixedQuote(request))); await pending
  assert.equal(p.data.groupQuote,null); await p.onGroupSubmit(); assert.equal(sent.length,0)
  selectQty(p,8,''); assert.equal(p.data.groupSelection.eligible,false)
  selectQty(p,8,5000); assert.equal(p.data.groupSelection.eligible,false)
  p.onClosePurchase()
})
test('ticket balance opens redemption after its group and individual sales close, only for available tickets sold here', async () => {
  const {p,env} = page('ticket/index',{
    products:async () => ok([{id:5,category:1,ticketEnabled:0,hasTicketPackages:false},{id:8,category:1}]),
    accounts:async () => ok([{productId:5,remainQuantity:6,availableQuantity:6},{productId:8,remainQuantity:4,availableQuantity:0},
      {productId:9,remainQuantity:3,availableQuantity:3}])
  })
  p.onLoad({stationId:String(B.id)}); await p.loadData()
  assert.deepStrictEqual(p.data.accounts.map(a=>a.canRedeem),[true,false,false])
  for (const id of [8,9,5]) p.onRedeem({currentTarget:{dataset:{id}}})
  assert.deepStrictEqual(env.wx.__calls.nav.map(n=>n.url),['/pages/order/create?source=ticket&stationId=22&productId=5'])
  assert.equal(env.wx.__storage.get('selectedStation').id,11)
})
test('view station changes never write global order station', async () => {
  const {p,env} = page('barrel/index')
  p.onLoad({}); await p.onShow(); await select(p)
  assert.strictEqual(p.data.viewStationId,22); assert.strictEqual(p.data.stationName,B.name)
  assert.strictEqual(env.wx.__storage.get('selectedStation').id,11)
  assert.strictEqual(env.wx.__calls.storageSet.length,0)
  assert.strictEqual(p.data.orderStationName,A.name)
})
test('detail links carry the viewed station to deposit and purchase', async () => {
  const {p,env} = page('barrel/index'); await select(p)
  p.onDepositRecords(); p.onPurchaseRights()
  assert.deepStrictEqual(env.wx.__calls.nav.map(n=>n.url),['/pages/deposit/records/index?stationId=22','/pages/barrel/purchase?stationId=22'])
})
test('session-local viewing scope survives asset navigation and order station change', async () => {
  const env=context(), first=page('barrel/index',{},env).p; await select(first)
  env.wx.__storage.set('selectedStation',{id:33,name:'新下单站'})
  const second=page('mine/index',{},env).p; await second.onShow()
  assert.strictEqual(second.data.viewStationId,22); assert.strictEqual(second.data.orderStationName,'新下单站')
  second.onMenuTap({currentTarget:{dataset:{url:'/pages/ticket/index'}}})
  assert.strictEqual(env.wx.__calls.nav.pop().url,'/pages/ticket/index?stationId=22')
})
test('same customer logout and relogin clears remembered viewing scope', async () => {
  const {p,env}=page('barrel/index'); await select(p)
  const token=require(path.join(ROOT,'miniapp-user/utils/token')); token.beginSession()
  const mine=page('mine/index',{},env).p; await mine.onShow()
  assert.strictEqual(mine.data.viewStationId,11)
})
test('returning to an existing page follows the later asset choice', async () => {
  const env=context(),mine=page('mine/index',{},env).p
  await select(mine,A);const detail=page('barrel/index',{},env).p
  detail.onLoad({stationId:11});await detail.onShow();await select(detail,B)
  await mine.onShow();assert.strictEqual(mine.data.viewStationId,22)
  assert.strictEqual(env.wx.__storage.get('selectedStation').id,11)
})
test('three independent A-B-A asset-view cycles stay read-only and keep the order station', async () => {
  for (let cycle = 0; cycle < 3; cycle++) {
    const viewed = []
    const env = context()
    const { p } = page('barrel/index', {
      summary: async stationId => { viewed.push(stationId); return ok(summary(stationId === 22 ? 2 : 1)) }
    }, env)
    p.onLoad({ stationId: 11 })
    await p.onShow()
    await select(p, B)
    await select(p, A)
    assert.deepStrictEqual(viewed, [11, 22, 11])
    assert.strictEqual(p.data.viewStationId, 11)
    assert.strictEqual(p.data.orderStationName, A.name)
    assert.strictEqual(env.wx.__storage.get('selectedStation').id, 11)
    assert.strictEqual(env.wx.__calls.storageSet.length, 0)
  }
})
test('explicit route beats global default and reads the correct station', async () => {
  const calls=[], {p,env}=page('deposit/records/index',{deposit:async (_,query)=>{calls.push(query.stationId);return ok([])}})
  p.onLoad({stationId:'22'}); await p.onShow()
  assert.deepStrictEqual(calls,[22]); assert.strictEqual(env.wx.__storage.get('selectedStation').id,11)
})
test('late station A result cannot overwrite station B or its loading state', async () => {
  const slow=deferred(), {p}=page('barrel/index',{summary:id=>id===11?slow.promise:Promise.resolve(ok(summary(0)))})
  const first=p.loadData(); assert.strictEqual(p.data.summary,null)
  await select(p); slow.resolve(ok(summary(9))); await first
  assert.strictEqual(p.data.viewStationId,22); assert.strictEqual(p.data.summary.depositBalance,0); assert.strictEqual(p.data.loading,false)
})
test('latest same-station refresh wins over older response', async () => {
  const slow=deferred();let calls=0
  const {p}=page('barrel/index',{summary:()=>++calls===1?slow.promise:Promise.resolve(ok(summary(1)))})
  const old=p.loadData(); await p.loadData();slow.resolve(ok(summary(8)));await old
  assert.strictEqual(p.data.summary.depositBalance,60)
})
test('failed same-scope barrel refresh labels previous facts and disables return actions', async () => {
  let fail=false; const failOr = data => async()=>{if(fail)throw new Error('离线');return ok(data)}
  const {p}=page('barrel/index',{summary:failOr(summary()),holdings:failOr([holding]),records:failOr([{id:9}])})
  await p.loadData();fail=true;const next=p.loadData()
  assert.strictEqual(p.data.summary.depositBalance,120);assert.strictEqual(p.data.records[0].id,9);await next
  assert.strictEqual(p.data.summaryFailed,true);assert.strictEqual(p.data.holdingsFailed,true);assert.strictEqual(p.data.recordsFailed,true)
  assert.ok(p.data.loadError); assert.strictEqual(p.data.maxReturnQty,0)
  assert.strictEqual(p.data.summaryStale,true);assert.strictEqual(p.data.holdingsStale,true);assert.strictEqual(p.data.recordsStale,true)
})
test('missing barrel quantities cannot turn into invented zero', async () => {
  const {p}=page('barrel/index',{holdings:async()=>ok([{productId:5,assetQty:2}])});await p.loadData()
  assert.strictEqual(p.data.holdingsFailed,true);assert.deepStrictEqual(p.data.customerBarrelAsset,[])
})
test('malformed summary and deposit records are retryable failure, not zero', async () => {
  const {p}=page('barrel/index',{summary:async()=>ok({})});await p.loadData()
  assert.strictEqual(p.data.summary,null);assert.strictEqual(p.data.summaryFailed,true);assert.ok(p.data.loadError)
  const deposit=page('deposit/records/index',{deposit:async()=>ok([{id:1,amount:null}])}).p
  await deposit.loadRecords();assert.deepStrictEqual(deposit.data.records,[]);assert.ok(deposit.data.errorText)
})
test('successful zero and empty responses are not failure', async () => {
  const {p}=page('barrel/index',{summary:async()=>ok(summary(0)),holdings:async()=>ok([]),records:async()=>ok([])})
  await p.loadData();assert.strictEqual(p.data.summary.depositBalance,0);assert.strictEqual(p.data.recordsFailed,false);assert.strictEqual(p.data.holdingsFailed,false)
})
test('ticket station failure clears old accounts and purchase products', async () => {
  const {p}=page('ticket/index',{accounts:async id=>{if(id===22)throw new Error('离线');return ok([{remainQuantity:'4'}])},
    products:async id=>{if(id===22)throw new Error('离线');return ok([{id:5,category:1}])}})
  await p.loadData();assert.strictEqual(p.data.totalTickets,4);await select(p)
  assert.strictEqual(p.data.totalTickets,null);assert.deepStrictEqual(p.data.accounts,[]);assert.deepStrictEqual(p.data.buyProducts,[]);assert.strictEqual(p.data.accountsFailed,true)
})
test('invalid ticket quantity is failure while an empty account list is true zero', async () => {
  let empty=false;const {p}=page('ticket/index',{accounts:async()=>ok(empty?[]:[{remainQuantity:''}])})
  await p.loadData();assert.strictEqual(p.data.accountsFailed,true);assert.strictEqual(p.data.totalTickets,null)
  empty=true;await p.loadData();assert.strictEqual(p.data.accountsFailed,false);assert.strictEqual(p.data.totalTickets,0)
})
test('same-station ticket refresh labels retained balance and shows product loading until responses settle', async () => {
  const slow=deferred(); let refresh=false
  const {p}=page('ticket/index',{accounts:()=>refresh?slow.promise:Promise.resolve(ok([{remainQuantity:4,rightAmount:40,productName:'水'}])),
    products:async()=>ok([{id:5,category:1,name:'水'}])})
  await p.loadData(); refresh=true; const request=p.loadData(); p.onShowPurchase()
  assert.strictEqual(p.data.totalTickets,4); assert.strictEqual(p.data.refreshing,true); assert.strictEqual(p.data.productsLoading,true)
  const tree=parseWxml(require('fs').readFileSync(path.join(ROOT,'miniapp-user/pages/ticket/index.wxml'),'utf8'))
  const texts=()=>renderElements(tree,p.data,{includeText:true}).map(n=>n.text)
  assert.ok(texts().includes('可用水票 · 更新中（上次读取）'))
  assert.ok(texts().includes('正在加载可购买商品…')); assert.ok(!texts().includes('本站暂无可购买水票的商品。'))
  slow.resolve(ok([{remainQuantity:3,rightAmount:30,productName:'水'}])); await request
  assert.strictEqual(p.data.totalTickets,3); assert.strictEqual(p.data.refreshing,false); assert.strictEqual(p.data.productsLoading,false)
  assert.ok(!texts().includes('正在加载可购买商品…')); assert.strictEqual(p.data.buyProducts.length,1)
})
test('ticket refresh distinguishes unknown balance, product failure and successful empty products', async () => {
  const slow=deferred(); let phase=0
  const {p}=page('ticket/index',{accounts:()=>phase===1?slow.promise:Promise.resolve(phase===0?{code:1}:ok([])),
    products:async()=>phase===0?{code:1}:ok([])})
  await p.loadData(); assert.strictEqual(p.data.totalTickets,null); assert.strictEqual(p.data.accountsFailed,true)
  phase=1; const request=p.loadData(); p.onShowPurchase()
  const tree=parseWxml(require('fs').readFileSync(path.join(ROOT,'miniapp-user/pages/ticket/index.wxml'),'utf8'))
  const texts=()=>renderElements(tree,p.data,{includeText:true}).map(n=>n.text)
  assert.ok(texts().includes('可用水票 · 更新中')); assert.ok(texts().includes('—'))
  assert.ok(texts().includes('正在加载可购买商品…')); assert.ok(!texts().includes('本站暂无可购买水票的商品。'))
  slow.resolve(ok([])); await request
  assert.strictEqual(p.data.totalTickets,0); assert.ok(texts().includes('本站暂无可购买水票的商品。'))
  phase=0; await p.loadData(); assert.strictEqual(p.data.productsFailed,true)
  assert.ok(texts().includes('可购商品未能加载，请重试。已有购买可继续查询。'))
  assert.ok(!texts().includes('本站暂无可购买水票的商品。'))
})
test('late ticket refresh cannot clear newer station loading or restore old station facts', async () => {
  const old=deferred(), current=deferred(); let calls=0
  const {p}=page('ticket/index',{accounts:id=>{
    calls++; if (calls===1) return Promise.resolve(ok([{remainQuantity:4}]))
    return id===11 ? old.promise : current.promise
  },products:async id=>ok([{id,category:1,name:'水'}])})
  await p.loadData(); const older=p.loadData(); const newer=select(p)
  assert.strictEqual(p.data.viewStationId,22); assert.strictEqual(p.data.totalTickets,null); assert.strictEqual(p.data.productsLoading,true)
  old.resolve(ok([{remainQuantity:99}])); await older
  assert.strictEqual(p.data.totalTickets,null); assert.strictEqual(p.data.productsLoading,true)
  current.resolve(ok([{remainQuantity:2}])); await newer
  assert.strictEqual(p.data.totalTickets,2); assert.strictEqual(p.data.productsLoading,false); assert.strictEqual(p.data.buyProducts[0].id,22)
})
test('late deposit response is ignored after changing viewed station', async () => {
  const slow=deferred(),{p}=page('deposit/records/index',{deposit:(_,q)=>q.stationId===11?slow.promise:Promise.resolve(ok([{id:22,amount:-60}]))})
  const old=p.loadRecords();await select(p);slow.resolve(ok([{id:11,amount:900}]));await old
  assert.strictEqual(p.data.records[0].id,22);assert.strictEqual(p.data.records[0].amountState,'out')
})
test('hidden page does not publish pending asset read', async () => {
  const slow=deferred(),{p}=page('barrel/index',{summary:()=>slow.promise})
  const read=p.loadData();p.onHide();slow.resolve(ok(summary()));await read
  assert.strictEqual(p.data.summary,null)
})
test('identity change invalidates pending asset read', async () => {
  const slow=deferred(),{p,env}=page('mine/index',{summary:()=>slow.promise})
  const read=p.loadAssets();env.app.globalData.customerId=8;env.app.globalData.accessToken='customer-eight';slow.resolve(ok(summary()));await read
  assert.strictEqual(p.data.deposit,null)
})
test('return preview uses asset station and ignores a previous quantity result', async () => {
  const slow=deferred(),seen=[],{p}=page('barrel/index',{holdings:async()=>ok([{...holding,availableRights:2}]),preview:(product,qty,station)=>{seen.push(station);return qty===1?slow.promise:Promise.resolve(ok({refundAmount:120}))}})
  await select(p);p.setData({returnForm:{productId:5,quantity:1}});const first=p.refreshPreview()
  p.setData({returnForm:{productId:5,quantity:2}});await p.refreshPreview();slow.resolve(ok({refundAmount:60}));await first
  assert.deepStrictEqual(seen,[22,22]);assert.strictEqual(p.data.preview.refundAmount,120)
})
test('switching scope closes unfinished forms and invalidates delayed price list', async () => {
  const slow=deferred(),{p}=page('ticket/index',{packages:()=>slow.promise})
  await p.loadData();p.setData({showPurchase:true,buyForm:{productId:5}});const prices=p.loadBuyPackages(5)
  await select(p);slow.resolve(ok([{price:99}]));await prices
  assert.strictEqual(p.data.showPurchase,false);assert.deepStrictEqual(p.data.buyPackages,[])
})
test('scope cannot change during existing money or arrangement request', async () => {
  const {p}=page('barrel/index');await p.loadData();p.setData({submitting:true});await select(p)
  assert.strictEqual(p.data.viewStationId,11);p.setData({submitting:false});p._arrangementFlight=true;await select(p)
  assert.strictEqual(p.data.viewStationId,11)
})

function picker(api) {
  const env=context();global.wx=env.wx;global.getApp=()=>env.app
  let config;global.Component=c=>{config=c}
  const file=path.join(ROOT,'miniapp-user/components/AssetStationView/index.js'),original=Module._load
  Module._load=function(request){if(request.endsWith('api/asset-stations'))return{listAssetStations:api};return original.apply(this,arguments)}
  try{delete require.cache[require.resolve(file)];require(file)}finally{Module._load=original}
  const events=[],p={data:JSON.parse(JSON.stringify(config.data)),properties:{stationId:11,busy:false},
    setData(v){Object.assign(this.data,v)},triggerEvent(name,data){events.push({name,data})}}
  Object.entries(config.methods).forEach(([key,fn])=>{p[key]=fn.bind(p)});config.lifetimes.attached.call(p)
  return {p,events,env,config}
}
test('picker pages own stopped and zero-asset stations and chooses without writes', async () => {
  const seen=[],{p,events,env}=picker(async cursor=>{seen.push(cursor);return ok(cursor?{stations:[B],hasMore:false,nextStationId:null}:{stations:[A],hasMore:true,nextStationId:11})})
  await p.openPicker();await p.more();p.choose({currentTarget:{dataset:{id:'22'}}})
  assert.deepStrictEqual(seen,[0,11]);assert.strictEqual(events[0].data.status,2);assert.strictEqual(p.data.open,false)
  assert.strictEqual(env.wx.__calls.storageSet.length,0)
})
test('empty asset-station list is successful empty state, not failure or retry', async () => {
  const {p,events,env} = picker(async () => ok({stations:[],hasMore:false,nextStationId:null}))
  await p.openPicker()
  assert.strictEqual(p.data.loading,false)
  assert.strictEqual(p.data.errorText,'')
  assert.deepStrictEqual(p.data.stations,[])
  assert.strictEqual(p.data.hasMore,false)
  assert.strictEqual(events.length,0)
  assert.strictEqual(env.wx.__calls.storageSet.length,0)
  const text = require('fs').readFileSync(path.join(ROOT,'miniapp-user/components/AssetStationView/index.wxml'),'utf8')
  const nodes = renderElements(parseWxml(text), { ...p.data, stationId:null, stationName:'', statusText:'', orderStationName:'', busy:false }, { includeText:true })
  assert.ok(nodes.some(n => n.text === '暂无可查看的资产水站'))
  assert.ok(!nodes.some(n => n.attrs.bindtap === 'retry'))
  assert.ok(!nodes.some(n => n.text.includes('正在加载水站')))
})

test('picker failure has retry, closed or previous-session responses are ignored', async () => {
  let slow=deferred(),{p,env}=picker(()=>slow.promise)
  const read=p.openPicker();p.close();slow.resolve(ok({stations:[B],hasMore:false,nextStationId:null}));await read
  assert.deepStrictEqual(p.data.stations,[])
  slow=deferred();const second=p.openPicker();env.app.globalData.accessToken='new-login';slow.resolve(ok({stations:[B],hasMore:false,nextStationId:null}));await second
  assert.deepStrictEqual(p.data.stations,[])
  const retry=picker(async()=>{throw new Error('列表离线')});await retry.p.openPicker()
  assert.strictEqual(retry.p.data.errorText,'列表离线');assert.strictEqual(retry.p.data.loading,false)
})

test('cached asset station name is revalidated on every activation without changing order station', async () => {
  let name='新站名',calls=0;const {p,env}=page('barrel/index',{station:async id=>{calls++;return ok({...A,id,name})}})
  p.onLoad({});await p.onShow();await new Promise(r=>setImmediate(r));assert.equal(p.data.stationName,'新站名');name='再次改名';p.onHide();await p.onShow();await new Promise(r=>setImmediate(r));assert.equal(p.data.stationName,'再次改名');assert.equal(calls,2);assert.equal(env.wx.__storage.get('selectedStation').name,A.name)
})
test('late previous asset name cannot replace newer station metadata',async()=>{
  const old=deferred();let calls=0;const {p}=page('barrel/index',{station:id=>++calls===1?old.promise:Promise.resolve(ok({...A,id,name:'最新站名'}))});p.onLoad({});await p.onShow();p.onHide();await p.onShow();old.resolve(ok({...A,name:'迟到旧站名'}));await new Promise(r=>setImmediate(r));assert.equal(p.data.stationName,'最新站名')
})
test('service station entry returns to order home without changing viewed or order station',()=>{
  const {p,env}=picker(async()=>ok({stations:[],hasMore:false}));p.openOrderHome();assert.equal(env.wx.__calls.nav.pop().url,'/pages/home/index');assert.equal(env.wx.__storage.get('selectedStation').id,11);assert.equal(env.wx.__calls.storageSet.length,0);assert.equal(p.properties.stationId,11)
})
test('busy asset action blocks service-home navigation',()=>{const {p,env}=picker(async()=>ok({stations:[],hasMore:false}));p.properties.busy=true;p.openOrderHome();assert.equal(env.wx.__calls.nav.length,0)})

;(async()=>{
  let passed=0
  for(const [name,fn] of suite){await fn();passed++;console.log('PASS '+name)}
  done();console.log('AQUAFLOW_SUITE_OK '+passed)
})().catch(error=>{done();console.error(error);process.exitCode=1})
