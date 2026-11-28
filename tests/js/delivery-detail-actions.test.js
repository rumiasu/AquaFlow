const assert = require('assert'), fs = require('fs'), path = require('path')
const { loadPage, createWx, createApp, armWatchdog, ROOT } = require('./harness')
const { parseWxml, renderElements } = require('./wxml-tree')
const done = armWatchdog(30000), tests = []
const test = (name, run) => tests.push({ name, run })
const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b }); return { promise, resolve, reject } }
const source = 'miniapp-delivery/pages/order/detail.js'
function fixture(extra = {}) {
  const wx = createWx(), modals=[], sheets=[], calls=[]
  wx.showModal = o => modals.push(o); wx.showActionSheet = o => sheets.push(o)
  const app = createApp({ _loginGeneration: 1, globalData: { isLogin:true, accessToken:'a', userInfo:{ role:'DELIVERY',staffId:8,stationId:1 } }, isStationManager() {return this.globalData.userInfo.role==='STATION_MANAGER'} })
  const order = { id:20,status:2,stationId:1,deliveryStaffId:8,items:[],paymentMethod:2,paymentStatus:1,needCollect:true,totalAmount:48,payStateText:'待收款', ...extra.order }
  const api = { getOrderDetail: async () => ({data:order}), getTransferCandidates:async()=>({data:[{id:9,name:'同事'}]}) }
  for(const k of ['confirmCollection','cancelTransferOrder','transferOrder','returnToStation','requestCancel','reportOrder'])api[k]=async(...args)=>{calls.push({name:k,args});return {data:k==='reportOrder'?{id:70,orderId:args[0],clientRequestId:args[1].clientRequestId}:{}}}
  Object.assign(api,extra.api)
  const request={ get:async()=>({data:[]}),post:async(...args)=>{calls.push({name:'post',args});return {data:{id:70}}}, ...extra.request }
  delete require.cache[require.resolve(path.join(ROOT,'miniapp-delivery/utils/delivery-problem.js'))]
  const page=loadPage(source,{wx,app,stubs:{'api/delivery':api,'utils/request':request}})
  page.setData({orderId:20,order,loading:false,isManager:false,hasMoreActions:true})
  return {page,app,wx,order,api,modals,sheets,calls}
}
const more = (t,act) => {t.page.onOpenMoreActions();return t.page.onMoreAction({currentTarget:{dataset:{act}}})}
test('order total stays labelled while only the cash balance disappears after collection', async () => {
  const t = fixture({ order: { paymentMethod: 3, ticketFeePaymentMethod: 2, totalAmount: 24, collectAmount: 4 } })
  const tree = parseWxml(fs.readFileSync(path.join(ROOT, source.replace(/\.js$/, '.wxml')), 'utf8'))
  const facts = () => renderElements(tree, t.page.data, { includeText: true })
    .filter(node => ['fact-amount-label', 'fact-amount', 'fact-collection-amount'].includes(node.className))
    .map(node => node.text)
  await t.page.loadOrderDetail(20)
  assert.deepStrictEqual(facts(), ['订单金额', '¥24.00', '现场待收', '¥4.00'])
  t.order.collectAmount = null
  await t.page.loadOrderDetail(20)
  assert.deepStrictEqual(facts(), ['订单金额', '¥24.00', '现场待收', '待核实'])
  t.order.collectAmount = 24
  await t.page.loadOrderDetail(20)
  assert.deepStrictEqual(facts(), ['订单金额', '¥24.00'])
  assert(renderElements(tree, t.page.data, { includeText: true }).some(node =>
    node.className === 'fact-pay fact-pay-need' && node.text === '现场待收全款'))
  Object.assign(t.order, { needCollect: false, paymentStatus: 2, payStateText: '已付款' })
  await t.page.loadOrderDetail(20)
  assert.deepStrictEqual(facts(), ['订单金额', '¥24.00'])
})
for(const [name,change] of [['hide',t=>t.page.onHide()],['unload',t=>t.page.onUnload()],['login generation',t=>t.app._loginGeneration++],['staff switch',t=>t.app.globalData.userInfo.staffId=99],['station switch',t=>t.app.globalData.userInfo.stationId=2],['order switch',t=>t.page.setData({orderId:21})]]) {
 test('late detail discarded after '+name,async()=>{const d=deferred(),t=fixture({api:{getOrderDetail:()=>d.promise}});const pending=t.page.loadOrderDetail(20);change(t);d.resolve({data:{...t.order,orderNo:'late'}});await pending;assert.notEqual(t.page.data.order.orderNo,'late')})
}
test('new detail wins over slower older success',async()=>{const a=deferred(),b=deferred();let n=0;const t=fixture({api:{getOrderDetail:()=>++n===1?a.promise:b.promise}});const p=t.page.loadOrderDetail(20),q=t.page.loadOrderDetail(20);b.resolve({data:{...t.order,orderNo:'new'}});await q;a.resolve({data:{...t.order,orderNo:'old'}});await p;assert.equal(t.page.data.order.orderNo,'new')})
for (const [name, change] of [['login', t => t.app._loginGeneration++], ['station', t => { t.app.globalData.userInfo.stationId = 2 }], ['order', t => t.page.setData({ orderId: 21 })]]) {
 test('invalidated latest detail unlocks retry for current '+name,async()=>{
  const read=deferred();let calls=0
  const t=fixture({api:{getOrderDetail:id=>++calls===1?read.promise:Promise.resolve({data:{...t.order,id,orderNo:'fresh'}})}})
  const pending=t.page.loadOrderDetail(20);change(t);read.resolve({data:{...t.order,orderNo:'stale'}});await pending
  assert.equal(t.page.data.loading,false);assert.equal(t.page.data.order.id,undefined);assert(t.page.data.detailError.includes('重新加载'))
  assert.equal(t.page.data.hasMoreActions,false)
  await t.page.onRetryDetail();assert.equal(calls,2);assert.equal(t.page.data.detailError,'');assert.equal(t.page.data.order.orderNo,'fresh')
  assert.equal(String(t.page.data.order.id),String(t.page.data.orderId))
 })
}
test('invalidated older detail cannot unlock a newer pending read',async()=>{
 const first=deferred(),second=deferred();let calls=0
 const t=fixture({api:{getOrderDetail:()=>++calls===1?first.promise:second.promise}})
 const old=t.page.loadOrderDetail(20);t.app._loginGeneration++;const current=t.page.loadOrderDetail(20)
 first.resolve({data:{...t.order,orderNo:'stale'}});await old
 assert.equal(t.page.data.loading,true);assert.equal(t.page.data.detailError,'')
 second.resolve({data:{...t.order,orderNo:'fresh'}});await current;assert.equal(t.page.data.loading,false);assert.equal(t.page.data.order.orderNo,'fresh')
})
test('detail retry routes a caller that no longer has station access',async()=>{
 const t=fixture();let routes=0,reads=0
 t.app.canAccessStationBusiness=()=>false;t.app.routeByRole=()=>routes++;t.api.getOrderDetail=async()=>{reads++;return {data:t.order}}
 await t.page.onRetryDetail();assert.equal(routes,1);assert.equal(reads,0)
})
test('first failed detail read stays visible and retries the route order',async()=>{
 let fail=true;const reads=[]
 const t=fixture({api:{getOrderDetail:async id=>{reads.push(id);if(fail)throw Error('暂时无法连接');return {data:{...t.order,id}}}}})
 t.page.setData({order:{}});await t.page.onShow();assert.equal(t.page.data.loading,false);assert(t.page.data.detailError)
 const {parseWxml,renderElements}=require('./wxml-tree')
 const tree=parseWxml(fs.readFileSync(path.join(ROOT,source.replace('.js','.wxml')),'utf8'))
 let view=renderElements(tree,t.page.data,{includeText:true})
 assert(view.some(n=>n.text.includes('订单暂未读取')));assert(view.some(n=>n.attrs.bindtap==='onRetryDetail'));assert.equal(t.page.data.writePending,false)
 fail=false;await t.page.onRetryDetail();assert.deepStrictEqual(reads,[20,20]);assert.equal(t.page.data.detailError,'')
 t.page.setData({loading:true});view=renderElements(tree,t.page.data,{includeText:true})
 assert(view.some(n=>n.text.includes('正在更新订单')));assert(!view.some(n=>n.attrs.bindtap==='onComplete'))
 t.page.setData({loading:false,detailError:'暂时无法连接'});view=renderElements(tree,t.page.data,{includeText:true})
 assert(view.some(n=>n.text.includes('上次读取的内容')))
})
test('stock prep prompt is only actionable in order statuses 1/2; delivered/completed/cancelled orders keep projection only',async()=>{
 const stockPrep={ready:false,itemsWithoutCredential:1,items:[]}
 for(const order of [
   {status:3,paymentStatus:2,payState:'PAID'},
   {status:4,paymentStatus:2,payState:'PAID'},
   {status:5,paymentStatus:4,payState:'CANCELLED'}
 ]){
   for(const role of ['DELIVERY','STATION_MANAGER']){
     const t=fixture({order:{...order,stockPrep}})
     t.app.globalData.userInfo.role=role
     await t.page.loadOrderDetail(20)
     assert.strictEqual(t.page.data.order.stockPrepText,'',JSON.stringify({role,...order}))
     assert.strictEqual(t.page.data.order.stockPrep,stockPrep,'keep backend projection for history/audit')
   }
 }
})
test('stock prep prompt remains visible for pending/delivering missing prep in both roles',async()=>{
 for(const role of ['DELIVERY','STATION_MANAGER'])for(const status of [1,2]){
   const t=fixture({order:{status,paymentStatus:1,payState:'PENDING',stockPrep:{ready:false,itemsWithoutCredential:1,items:[]}}})
   t.app.globalData.userInfo.role=role
   await t.page.loadOrderDetail(20)
   assert.strictEqual(t.page.data.order.stockPrepText,'还缺：有商品还没登记备货',JSON.stringify({role,status}))
 }
})
test('refunded payment status does not hide prep prompts on an order that is still being delivered',async()=>{
 const t=fixture({order:{status:2,paymentStatus:3,payState:'REFUNDED',stockPrep:{ready:false,itemsWithoutCredential:1,items:[]}}})
 await t.page.loadOrderDetail(20)
 assert.strictEqual(t.page.data.order.stockPrepText,'还缺：有商品还没登记备货')
})
test('stock prep ready state remains visible while delivery is pending or in progress',async()=>{
 for(const status of [1,2]){
   const t=fixture({order:{status,paymentStatus:2,payState:'PAID',stockPrep:{ready:true,itemsWithoutCredential:0,items:[]}}})
   await t.page.loadOrderDetail(20)
   assert.strictEqual(t.page.data.order.stockPrepText,'已备齐')
 }
})
test('refreshing the same page from delivering to completed clears the old prep prompt',async()=>{
 let current={status:2,paymentStatus:1,payState:'PENDING',stockPrep:{ready:false,itemsWithoutCredential:1,items:[]}}
 const t=fixture({api:{getOrderDetail:async()=>({data:{id:20,...current}})}})
 await t.page.loadOrderDetail(20)
 assert.strictEqual(t.page.data.order.stockPrepText,'还缺：有商品还没登记备货')
 current={...current,status:4,paymentStatus:2,payState:'PAID'}
 await t.page.loadOrderDetail(20)
 assert.strictEqual(t.page.data.order.stockPrepText,'')
 assert.strictEqual(t.page.data.order.stockPrep,current.stockPrep,'retain projection when refreshed state is terminal')
})
test('old failure cannot toast or clear latest loading',async()=>{const a=deferred(),b=deferred();let n=0;const t=fixture({api:{getOrderDetail:()=>++n===1?a.promise:b.promise}});const p=t.page.loadOrderDetail(20),q=t.page.loadOrderDetail(20);a.reject(Error('old'));await p;assert.equal(t.page.data.loading,true);assert.equal(t.wx.__calls.toast.length,0);b.resolve({data:t.order});await q})
test('token renewal preserves current read',async()=>{const d=deferred(),t=fixture({api:{getOrderDetail:()=>d.promise}});const p=t.page.loadOrderDetail(20);t.app.globalData.accessToken='b';d.resolve({data:{...t.order,orderNo:'renewed'}});await p;assert.equal(t.page.data.order.orderNo,'renewed')})
test('onLoad and onShow initiate only one initial read',async()=>{let n=0;const t=fixture({api:{getOrderDetail:async()=>{n++;return {data:t.order}}}});t.page.onLoad({id:'20'});await t.page.onShow();assert.equal(n,1)})
for(const method of ['loadFloorPhotos','loadDeliveryPhotos','loadPayments']) {
 test(method+' rejects stale supplement after newer detail',async()=>{const d=deferred();let n=0;const t=fixture({request:{get:()=>++n===1?d.promise:Promise.resolve({data:[]})}});t.app.globalData.userInfo.role='STATION_MANAGER';const p=t.page[method](20);await t.page.loadOrderDetail(20);d.resolve({data:[{id:1,type:method==='loadFloorPhotos'?3:1,url:'stale',status:2}]});await p;await tick();assert.ok(!(t.page.data.floorPhotos||[]).includes('stale'));assert.ok(!(t.page.data.deliveryPhotos||[]).includes('stale'));assert.ok(!(t.page.data.payments||[]).some(x=>x.id===1))})
}
test('more cannot call an arbitrary method name',()=>{const t=fixture();let called=0;t.page.onDispatchOrder=()=>called++;more(t,'onDispatchOrder');assert.equal(called,0)})
test('closed sheet ignores a queued second tap',()=>{const t=fixture();let n=0;t.page.onReport=()=>n++;more(t,'onReport');t.page.onMoreAction({currentTarget:{dataset:{act:'onReport'}}});assert.equal(n,1)})
test('sheet closes before original action runs',()=>{const t=fixture();t.page.onReport=()=>assert.equal(t.page.data.showMoreActions,false);more(t,'onReport')})
test('permission changes while sheet open block dispatch',()=>{const t=fixture();let n=0;t.page.onReport=()=>n++;t.page.onOpenMoreActions();t.app.globalData.userInfo.stationId=2;t.page.onMoreAction({currentTarget:{dataset:{act:'onReport'}}});assert.equal(n,0)})
test('loading does not open a stale action sheet',()=>{const t=fixture();t.page.setData({loading:true});t.page.onOpenMoreActions();assert.equal(t.page.data.showMoreActions,false)})
for(const life of ['onHide','onUnload'])test(life+' closes sheet and blocks its old callback',async()=>{const t=fixture();const p=more(t,'onReturnToStation');assert.equal(t.modals.length,1);t.page[life]();t.modals[0].success({confirm:true});await p;assert.equal(t.page.data.showMoreActions,false);assert.equal(t.calls.length,0)})
test('return modal is single flight and can retry after cancel',async()=>{const t=fixture();const p=more(t,'onReturnToStation');more(t,'onReturnToStation');assert.equal(t.modals.length,1);t.modals[0].success({confirm:false});await p;const q=more(t,'onReturnToStation');assert.equal(t.modals.length,2);t.modals[1].success({confirm:false});await q})
test('transfer delayed staff lookup cannot open on old page',async()=>{const d=deferred(),t=fixture({api:{getTransferCandidates:()=>d.promise}});const p=more(t,'onTransfer');t.page.onHide();d.resolve({data:[{id:9,name:'同事'}]});await p;assert.equal(t.sheets.length,0);assert.equal(t.modals.length,0)})
test('长名单可选最后一位，同名有编号，离页会关闭选择',async()=>{
 const list=Array.from({length:8},(_,i)=>({id:8+i,name:'同事'}))
 const t=fixture({api:{getTransferCandidates:async()=>({code:0,data:list})}})
 const p=more(t,'onTransfer');await tick()
 assert.equal(t.sheets.length,0);assert.equal(t.page.data.colleagueNames.length,7)
 assert.match(t.page.data.colleagueNames[6],/#15/)
 t.page.onPickColleague({currentTarget:{dataset:{index:6}}});await tick()
 assert.match(t.modals[0].content,/#15/);t.modals[0].success({confirm:true});await p
 assert.equal(t.calls[0].args[1].deliveryStaffId,15)
 const hidden=fixture({api:{getTransferCandidates:async()=>({data:list})}})
 const pending=more(hidden,'onTransfer');await tick();hidden.page.onHide();await pending
 assert.equal(hidden.page.data.colleaguePickerOpen,false);assert.equal(hidden.calls.length,0)
})
test('cancel request callback from previous login cannot post',async()=>{const t=fixture();global.getCurrentPages=()=>[{selectComponent:()=>({open:o=>t.modals.push(o)})}];const p=more(t,'onRequestCancel');t.app._loginGeneration++;t.modals[0].success({confirm:true,content:'原因'});await p;assert.equal(t.calls.length,0);assert.equal(t.modals.length,1)})
test('withdraw stays available only for personal transfer',async()=>{for(const kind of ['TRANSFER','RETURN','DIRECTED']){const t=fixture({order:{transferPending:true,transferPendingSubKind:kind}});await t.page.loadOrderDetail(20);assert.equal(t.page.data.order.canWithdrawTransfer,kind==='TRANSFER');assert.equal(t.page.data.order.canComplete,true)}})
test('manager does not see personal transfer intermediate label',async()=>{const t=fixture({order:{transferPending:true,transferPendingSubKind:'TRANSFER',transferText:'转单中'}});t.app.globalData.userInfo.role='STATION_MANAGER';await t.page.loadOrderDetail(20);assert.ok(!t.page.data.order.labels.some(x=>x.type==='transfer'))})
for(const [name,change,allowed] of [['cash delivery',{},true],['cash delivered',{status:3},true],['pending',{status:1},false],['completed',{status:4},false],['cancelled',{status:5},false],['wechat',{paymentMethod:1},false],['tickets',{paymentMethod:3},false],['paid',{paymentStatus:2,needCollect:false},false],['refunded',{paymentStatus:3},false],['payment cancelled',{paymentStatus:4},false],['foreign fulfillment',{deliveryStationId:2},false],['other courier',{deliveryStaffId:9},false],['unassigned',{deliveryStaffId:null},false]]) {
 test('collection availability: '+name,async()=>{const t=fixture({order:change});await t.page.loadOrderDetail(20);assert.equal(t.page.data.order.canCollect,allowed)})
}
test('manager may collect a delivered order of current fulfillment station',async()=>{const t=fixture({order:{status:3,deliveryStaffId:9}});t.app.globalData.userInfo.role='STATION_MANAGER';await t.page.loadOrderDetail(20);assert.equal(t.page.data.order.canCollect,true)})
test('collection posts once and refreshes backend facts',async()=>{const t=fixture({order:{status:3}});await t.page.loadOrderDetail(20);const p=t.page.onConfirmCollection();t.page.onConfirmCollection();assert.equal(t.modals.length,1);t.modals[0].success({confirm:true});await p;assert.equal(t.calls.filter(x=>x.name==='confirmCollection').length,1);assert.deepStrictEqual(t.calls[0].args,[20])})
test('collection modal callback after identity change does not post',async()=>{const t=fixture({order:{status:3}});await t.page.loadOrderDetail(20);const p=t.page.onConfirmCollection();t.app.globalData.userInfo.stationId=2;t.modals[0].success({confirm:true});await p;assert.equal(t.calls.length,0)})
test('layout retains all contextual actions and uses a bounded scroll sheet',()=>{const w=fs.readFileSync(path.join(ROOT,source.replace('.js','.wxml')),'utf8'),css=fs.readFileSync(path.join(ROOT,source.replace('.js','.wxss')),'utf8');for(const act of ['onReport','onTransfer','onCancelTransfer','onReturnToStation','onRequestCancel','onRefusalWriteOff'])assert.ok(w.includes('data-act="'+act+'"'));assert.ok(w.includes('bindtap="onConfirmCollection"'));assert.ok(w.includes('class="sheet-actions" scroll-y'));assert.ok(w.includes('catchtouchmove="onSheetTouchMove"'));assert.ok(!w.includes('aux-offline" wx:if'));assert.match(css,/\.sheet-actions\s*\{[^}]*max-height:\s*60vh/s);assert.match(css,/\.action-complete\s*\{[^}]*background:\s*var\(--staff-control-solid,\s*#333\)/s)})

test('native modal failure releases action and allows retry',async()=>{const t=fixture();const p=more(t,'onReturnToStation');t.modals[0].fail();await p;assert.equal(t.page.data.actionBusy,false);const q=more(t,'onReturnToStation');assert.equal(t.modals.length,2);t.modals[1].success({confirm:false});await q})
test('stale same-identity login cannot open actions from old facts',async()=>{const t=fixture();await t.page.loadOrderDetail(20);t.app._loginGeneration++;t.page.onOpenMoreActions();assert.equal(t.page.data.showMoreActions,false);await t.page.onConfirmCollection();assert.equal(t.modals.length,0)})
test('fresh read cancels previous identity modal without trapping busy state',async()=>{const t=fixture();await t.page.loadOrderDetail(20);const p=t.page.onConfirmCollection();t.app._loginGeneration++;await t.page.loadOrderDetail(20);await p;assert.equal(t.page.data.actionBusy,false);t.modals[0].success({confirm:true});assert.equal(t.calls.length,0);const q=t.page.onConfirmCollection();assert.equal(t.modals.length,2);t.modals[1].success({confirm:false});await q})
test('collection failure shows server message and permits retry',async()=>{const t=fixture({api:{confirmCollection:async()=>{throw Error('真实拒绝原因')}}});const p=t.page.onConfirmCollection();t.modals[0].success({confirm:true});await p;assert.equal(t.wx.__calls.toast.at(-1).title,'真实拒绝原因');assert.equal(t.page.data.actionBusy,false)})
test('late collection result does not toast or repaint old page',async()=>{const d=deferred(),t=fixture({api:{confirmCollection:()=>d.promise}});const p=t.page.onConfirmCollection();t.modals[0].success({confirm:true});await tick();t.page.onUnload();let writes=0;t.page.setData=()=>writes++;d.resolve({});await p;assert.equal(writes,0);assert.equal(t.wx.__calls.toast.length,0)})
test('report still uses shared reason keys and saved event intent',async()=>{const t=fixture();const p=more(t,'onReport');t.sheets[0].success({tapIndex:2});await tick();assert.equal(t.modals.length,1);t.modals[0].success({confirm:true});await p;assert.equal(t.calls[0].name,'reportOrder');assert.equal(t.calls[0].args[0],20);assert.equal(t.calls[0].args[1].reason,'客户拒收');assert.equal(t.calls[0].args[1].reasonKey,'customer_refuse');assert.match(t.calls[0].args[1].clientRequestId,/^DR-[\w-]+$/);assert.equal(t.page.data.actionBusy,false)})
test('report reason callback after hide cannot display confirmation or post',async()=>{const t=fixture();const p=more(t,'onReport');t.page.onHide();t.sheets[0].success({tapIndex:2});await p;assert.equal(t.modals.length,0);assert.equal(t.calls.length,0)})
test('shared homepage report keeps default dialogs and onDone',async()=>{const t=fixture();let n=0;const report=require(path.join(ROOT,'miniapp-delivery/utils/delivery-problem.js')).reportDeliveryProblem;const p=report(20,{onDone:()=>n++});t.sheets[0].success({tapIndex:0});await tick();t.modals[0].success({confirm:true});await p;assert.equal(n,1);assert.equal(t.calls[0].args[0],20);assert.equal(t.calls[0].args[1].reason,'电话未接通');assert.equal(t.calls[0].args[1].reasonKey,'customer_unreachable');assert.match(t.calls[0].args[1].clientRequestId,/^DR-[\w-]+$/)})
function withdrawal(extra = {}) {
 const reads=[], writes=[], fresh={transferPending:false,transferPendingSubKind:null,transferText:'',transferTarget:false}
 let applied=false
 const t=fixture({order:{transferPending:true,transferPendingSubKind:'TRANSFER',transferText:'转单中',transferTarget:false},api:{
  getOrderDetail:async id=>{reads.push(id);if(extra.read) return extra.read(t,applied,id);return {data:{...t.order,...(applied?fresh:{})}}},
  cancelTransferOrder:async id=>{writes.push(id);if(extra.write) await extra.write();applied=true}
 }})
 return Object.assign(t,{reads,writes,fresh})
}
async function startWithdrawal(t) {const p=t.page.onCancelTransfer();assert.equal(t.modals.length,1);t.modals[0].success({confirm:true});await tick();return {pending:p}}
test('withdraw sends exactly one write, refreshes same order and replaces pending actions and label',async()=>{
 const t=withdrawal();await t.page.loadOrderDetail(20)
 assert.equal(t.page.data.order.canWithdrawTransfer,true);assert.equal(t.page.data.order.canTransfer,false)
 assert.ok(t.page.data.order.labels.some(x=>x.type==='transfer'&&x.text==='转单中'))
 assert.equal(t.page.data.order.canComplete,true);t.page.onComplete();assert.equal(t.wx.__calls.nav.at(-1).url,'/pages/order/complete?id=20')
 const p=more(t,'onCancelTransfer');more(t,'onCancelTransfer');assert.equal(t.modals.length,1)
 t.modals[0].success({confirm:true});await p
 assert.deepStrictEqual(t.writes,[20]);assert.deepStrictEqual(t.reads,[20,20])
 for(const [k,v] of Object.entries({transferPending:false,transferPendingSubKind:null,canWithdrawTransfer:false,canTransfer:true,canReturn:true,canRequestCancel:true,canComplete:true}))assert.equal(t.page.data.order[k],v,k)
 assert.equal(t.page.data.order.labels.some(x=>x.type==='transfer'),false);assert.equal(t.page.data.cancelTransferBusy,false)
 t.page.onComplete();assert.equal(t.wx.__calls.nav.length,2)
})
test('manager receives no personal intermediate label or withdraw action before and after fresh response',async()=>{
 let response;const t=withdrawal({read:t=>({data:response||t.order})});t.app.globalData.userInfo={role:'STATION_MANAGER',staffId:99,stationId:1}
 for(const data of [t.order,{...t.order,...t.fresh}]){response=data;await t.page.loadOrderDetail(20);assert.equal(t.page.data.order.canWithdrawTransfer,false);assert.equal(t.page.data.order.labels.some(x=>x.type==='transfer'),false);await t.page.onCancelTransfer()}
 assert.equal(t.modals.length,0);assert.equal(t.writes.length,0)
})
test('successful withdraw and failed refresh retain accurate outcome and GET-only recovery',async()=>{
 let broken=true;const t=withdrawal({read:(t,applied)=>{if(applied&&broken)throw Error('详情暂不可用');return {data:{...t.order,...(applied?t.fresh:{})}}}})
 await t.page.loadOrderDetail(20);const {pending}=await startWithdrawal(t);await pending
 assert.deepStrictEqual(t.writes,[20]);assert.equal(t.page.data.detailError,'详情暂不可用');assert.equal(t.page.data.detailOutcomeText,'已撤回转单，订单仍由你配送')
 assert.equal(t.wx.__calls.toast.at(-1).title,'已撤回，但详情刷新失败，请重新加载');assert.equal(t.page.data.cancelTransferBusy,false)
 await t.page.onCancelTransfer();assert.equal(t.modals.length,1)
 await t.page.onRetryDetail();assert.equal(t.page.data.detailError,'详情暂不可用');assert.deepStrictEqual(t.writes,[20])
 broken=false;await t.page.onRetryDetail();assert.deepStrictEqual(t.reads,[20,20,20,20]);assert.deepStrictEqual(t.writes,[20]);assert.equal(t.page.data.detailError,'');assert.equal(t.page.data.detailOutcomeText,'');assert.equal(t.page.data.order.canWithdrawTransfer,false)
})
test('retry entry is present and stale footer is hidden after detail failure',()=>{const w=fs.readFileSync(path.join(ROOT,source.replace('.js','.wxml')),'utf8');assert.ok(w.includes('bindtap="onRetryDetail"'));assert.ok(w.includes('{{detailOutcomeText}}'));assert.ok(w.includes('order.id && !loading && !detailError && !order.transferTarget'));assert.ok(w.includes('!loading && !detailError && order.canAcceptTransfer'))})
test('pending withdraw survives hide/show with feedback, no second modal or write and refreshes on settlement',async()=>{
 const d=deferred(),t=withdrawal({write:()=>d.promise});await t.page.loadOrderDetail(20);const {pending}=await startWithdrawal(t)
 t.page.onHide();const hiddenBusy=t.page.data.cancelTransferBusy;await t.page.onShow()
 const shown={action:t.page.data.actionBusy,cancel:t.page.data.cancelTransferBusy,pending:t.page.data.writePending}
 const second=t.page.onCancelTransfer();if(t.modals.length>1){t.modals[1].success({confirm:true});await tick()}
 t.page.onOpenMoreActions();t.page.onComplete();const feedback=t.wx.__calls.toast.at(-1)
 d.resolve();await Promise.all([pending,second])
 assert.deepStrictEqual(t.writes,[20],JSON.stringify({hiddenBusy,shown,writes:t.writes,modals:t.modals.length}));assert.equal(hiddenBusy,false);assert.deepStrictEqual(shown,{action:true,cancel:true,pending:true});assert.equal(t.modals.length,1);assert.deepStrictEqual(t.writes,[20]);assert.equal(feedback.title,'操作仍在处理中，请稍候');assert.equal(t.wx.__calls.nav.length,0)
 assert.deepStrictEqual(t.reads,[20,20,20]);assert.equal(t.page.data.writePending,false);assert.equal(t.page.data.actionBusy,false);assert.equal(t.page.data.cancelTransferBusy,false);assert.equal(t.page.data.order.canWithdrawTransfer,false);assert.equal(t.page.data.order.canComplete,true)
})
test('failed pending withdraw after hide/show releases busy, shows failure and allows a fresh retry',async()=>{
 const d=deferred(),t=withdrawal({write:()=>d.promise});await t.page.loadOrderDetail(20);const {pending}=await startWithdrawal(t);t.page.onHide();await t.page.onShow();d.reject(Error('撤回未成功'));await pending
 assert.equal(t.page.data.actionBusy,false);assert.equal(t.page.data.cancelTransferBusy,false);assert.equal(t.page.data.writePending,false);assert.equal(t.page.data.order.canWithdrawTransfer,true);assert.equal(t.wx.__calls.toast.at(-1).title,'撤回未成功')
 const retry=t.page.onCancelTransfer();assert.equal(t.modals.length,2);t.modals[1].success({confirm:false});await retry;assert.deepStrictEqual(t.writes,[20])
})
test('write settling while hidden clears busy on return and reads backend state once',async()=>{
 const d=deferred(),t=withdrawal({write:()=>d.promise});await t.page.loadOrderDetail(20);const {pending}=await startWithdrawal(t);t.page.onHide();d.resolve();await pending;assert.deepStrictEqual(t.reads,[20]);await t.page.onShow();assert.deepStrictEqual(t.reads,[20,20]);assert.equal(t.page.data.actionBusy,false);assert.equal(t.page.data.cancelTransferBusy,false);assert.equal(t.page.data.order.canWithdrawTransfer,false)
})
for(const kind of ['unload','identity','order'])test('settled old withdraw cannot refresh or repaint after '+kind,async()=>{
 const d=deferred(),t=withdrawal({write:()=>d.promise});await t.page.loadOrderDetail(20);const {pending}=await startWithdrawal(t)
 if(kind==='unload')t.page.onUnload();else if(kind==='identity'){t.page.onHide();t.app._loginGeneration++;await t.page.onShow()}else {t.page.onHide();t.page.setData({orderId:21});await t.page.onShow()}
 const before=t.reads.length;let paints=0;t.page.setData=()=>paints++;d.resolve();await pending;assert.equal(t.reads.length,before);assert.equal(paints,0);assert.equal(t.wx.__calls.toast.length,0)
})
test('token renewal keeps pending write gate for the same staff and order',async()=>{
 const d=deferred(),t=withdrawal({write:()=>d.promise});await t.page.loadOrderDetail(20);const {pending}=await startWithdrawal(t);t.page.onHide();t.app.globalData.accessToken='renewed';await t.page.onShow();const second=t.page.onCancelTransfer();if(t.modals.length>1)t.modals[1].success({confirm:false});d.resolve();await Promise.all([pending,second]);assert.deepStrictEqual(t.writes,[20]);assert.equal(t.modals.length,1)
})
test('refusal pending first step clears on hide and resumes busy until that write settles',async()=>{
 const d=deferred(),t=fixture({order:{status:3},request:{post:()=>d.promise}});t.app.globalData.userInfo.role='STATION_MANAGER';await t.page.loadOrderDetail(20);const p=t.page.onRefusalWriteOff();t.modals[0].success({confirm:true});await tick();assert.equal(t.page.data.refusalBusy,true);t.page.onHide();assert.equal(t.page.data.refusalBusy,false);await t.page.onShow();assert.equal(t.page.data.refusalBusy,true);d.resolve({data:{id:70}});await p;assert.equal(t.page.data.refusalBusy,false);assert.equal(t.page.data.actionBusy,false);assert.equal(t.modals.length,1)
})
test('resumed successful withdraw with failed fresh read retains outcome and recovers without another write',async()=>{
 const d=deferred();let broken=true;const t=withdrawal({write:()=>d.promise,read:(t,applied)=>{if(applied&&broken)throw Error('刷新断网');return {data:{...t.order,...(applied?t.fresh:{})}}}})
 await t.page.loadOrderDetail(20);const {pending}=await startWithdrawal(t);t.page.onHide();await t.page.onShow();d.resolve();await pending
 assert.deepStrictEqual(t.writes,[20]);assert.deepStrictEqual(t.reads,[20,20,20]);assert.equal(t.page.data.writePending,false);assert.equal(t.page.data.cancelTransferBusy,false);assert.equal(t.page.data.detailError,'刷新断网');assert.equal(t.page.data.detailOutcomeText,'已撤回转单，订单仍由你配送');assert.equal(t.wx.__calls.toast.at(-1).title,'已撤回，但详情刷新失败，请重新加载')
 broken=false;await t.page.onRetryDetail();assert.deepStrictEqual(t.writes,[20]);assert.deepStrictEqual(t.reads,[20,20,20,20]);assert.equal(t.page.data.order.canWithdrawTransfer,false)
})
test('fresh response after resumed write wins over the earlier onShow read',async()=>{
 const write=deferred(),read=deferred();let n=0;const t=withdrawal({write:()=>write.promise,read:(t,applied)=>++n===2?read.promise:Promise.resolve({data:{...t.order,...(applied?t.fresh:{})}})})
 await t.page.loadOrderDetail(20);const {pending}=await startWithdrawal(t);t.page.onHide();const showing=t.page.onShow();write.resolve();await pending;read.resolve({data:t.order});await showing
 assert.deepStrictEqual(t.writes,[20]);assert.deepStrictEqual(t.reads,[20,20,20]);assert.equal(t.page.data.order.transferPending,false);assert.equal(t.page.data.order.canWithdrawTransfer,false);assert.equal(t.page.data.order.canComplete,true);assert.equal(t.page.data.cancelTransferBusy,false)
})
test('return still posts original reason and order id once',async()=>{const t=fixture();const oldTimeout=global.setTimeout;global.setTimeout=()=>0;try{const p=more(t,'onReturnToStation');t.modals[0].success({confirm:true});await p;assert.deepStrictEqual(t.calls[0],{name:'returnToStation',args:[20,{reason:'配送员退回站长'}]})}finally{global.setTimeout=oldTimeout}})
for(const independent of [false,true])test('refusal two-step contract independent='+independent,async()=>{const t=fixture({order:{status:3,independentBusinessRules:independent}});t.app.globalData.userInfo.role='STATION_MANAGER';const p=more(t,'onRefusalWriteOff');assert.equal(t.calls.length,0);t.modals[0].success({confirm:true});await tick();assert.equal(t.calls.length,1);assert.equal(t.modals.length,2);assert.ok(t.modals[1].content.includes(independent?'欠款继续保留':'应收出账'));t.modals[1].success({confirm:false});await p;assert.equal(t.calls.length,1);assert.equal(t.page.data.refusalBusy,false)})
test('refusal second confirmation after logout cannot write off',async()=>{const t=fixture({order:{status:3,independentBusinessRules:true}});t.app.globalData.userInfo.role='STATION_MANAGER';const p=more(t,'onRefusalWriteOff');t.modals[0].success({confirm:true});await tick();t.page.onHide();t.modals[1].success({confirm:true});await p;assert.equal(t.calls.length,1)})
test('continuing a refusal validates the original case and does not create another',async()=>{
 const reads=[]
 const t=fixture({order:{status:3,independentBusinessRules:true},request:{get:async url=>{
  reads.push(url)
  return {data:{kind:'EXCEPTION',caseId:70,orderId:20,canContinueRefusal:true}}
 }}})
 t.app.globalData.userInfo.role='STATION_MANAGER'
 t.page.onLoad({id:20,refusalExceptionId:70})
 const action=t.page.onRefusalWriteOff();await tick()
 assert(reads.includes('/api/manager/exceptions/70/resolution'))
 assert.equal(t.calls.length,0)
 assert.equal(t.modals.length,1)
 t.modals[0].success({confirm:true});await action
 assert.deepEqual(t.calls.map(call=>call.args[0]),['/api/manager/exceptions/70/write-off'])
})

;(async()=>{let failed=0;for(const t of tests){try{await t.run();console.log('PASS '+t.name)}catch(e){failed++;console.error('FAIL '+t.name+' '+e.stack)}}done();console.log('RESULT '+(tests.length-failed)+'/'+tests.length);if(failed)process.exitCode=1;else console.log('AQUAFLOW_SUITE_OK '+tests.length)})()
