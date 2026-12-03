const assert=require('node:assert/strict'), fs=require('node:fs'),path=require('node:path')
const {test: nodeTest, after}=require('node:test')
let registered=0
const test=(...args)=>{registered++;return nodeTest(...args)}
after(()=>console.log('AQUAFLOW_SUITE_OK '+registered))
const {ROOT,loadPage,createWx,createApp}=require('./harness')
const {parseWxml,renderElements}=require('./wxml-tree')
const paths={
  detail:'miniapp-user/pages/order/detail',
  result:'miniapp-user/pages/order/success',
  card:'miniapp-user/components/OrderCard/index'
}
const trees=Object.fromEntries(Object.entries(paths).map(([k,v])=>[k,parseWxml(fs.readFileSync(path.join(ROOT,v+'.wxml'),'utf8'))]))
const base=Object.freeze({
  id:71,stationId:5,status:5,statusText:'已取消',paymentMethod:2,paymentStatus:3,payState:'REFUNDED',payStateText:'已退款',payHint:'已退款',
  items:[],totalAmount:'20.00',canRepay:false,canCancel:false
})
function card(row){
  let cfg;global.Component=o=>{cfg=o}
  const file=path.join(ROOT,paths.card+'.js')
  delete require.cache[require.resolve(file)]
  require(file)
  const component={data:{...cfg.data,order:row},setData(values){Object.assign(this.data,values)}}
  cfg.observers.order.call(component,row)
  return component
}
async function eachView(row){
  const wx=createWx(),app=createApp()
  const detail=loadPage(paths.detail+'.js',{wx,app,stubs:{
    'api/order':{getOrderDetail:()=>Promise.resolve({data:row})},
    'api/orderImage':{getOrderImages:()=>Promise.resolve({data:[]})},
    'api/station':{getStationPublicPhone:()=>Promise.resolve({data:{}})},
    'api/product':{getProductDetail:()=>Promise.resolve({data:{}})}
  }})
  await detail.loadOrder(row.id)
  const result=loadPage(paths.result+'.js',{wx,app,stubs:{'api/order':{},'api/template':{},'api/product':{}}})
  result.applyOrderFacts(row)
  const views={detail,result,card:card(row)}
  const render=Object.fromEntries(Object.entries(views).map(([k,page])=>[k,renderElements(trees[k],page.data,{includeText:true}).map(x=>x.text)]))
  return {views,render}
}
const state='现金退款已登记'
const info='不代表现金已交付；如未收到，请向水站核对。'
for(const [name,delta] of [
  ['ordinary cancelled paid-cash façade returned generic REFUNDED',{}],
  ['wire shape numeric paymentMethod as string and only bare text', {paymentMethod:'2',payHint:''}],
  ['bare server hint with missing secondary label', {payStateText:undefined}]
]){
 test(name,async()=>{
    const row={...base,...delta},prior=JSON.stringify(row)
    const {views,render}=await eachView(row)
    assert.equal(views.card.data.payStatusText,state)
    assert.equal(views.detail.data.payStatusText,state)
    assert.equal(views.detail.data.payHint,info)
    assert.equal(views.result.data.payStateText,state)
    assert.equal(views.result.data.heroTitle,'已取消')
    assert.equal(views.result.data.heroDesc,info)
    assert.equal(views.result.data.heroTone,'warn')
    assert.equal(views.result.data.canRepay,false)
    assert.equal(views.result.data.paymentStatus,3)
    assert(!render.card.includes('已退款'))
    assert(render.card.includes(state))
    assert(render.detail.includes(state)&&render.detail.includes(info))
    assert(render.result.includes(info))
    assert.equal(JSON.stringify(row),prior)
 })
}
for(const [name,delta] of [
 ['uncollected cash cancellation (no refund)',{paymentStatus:4,payState:'CANCELLED',payStateText:'已取消',payHint:'支付已取消'}],
 ['active cash collection', {status:1,statusText:'待配送',paymentStatus:1,payState:'PENDING',payStateText:'待收款',payHint:'货到付款',needCollect:true}],
 ['simulated online refund', {paymentMethod:1,payStateText:'已退款',payHint:'已退款'}],
 ['ticket plus cash service fee', {paymentMethod:3,ticketCashAmount:5,ticketFeePaymentMethod:2}],
 ['ticket split fields with cash method (not ordinary)', {ticketCashAmount:0,ticketFeePaymentMethod:2}],
 ['partial or already-completed delivery outside cancellation evidence', {status:4,statusText:'已完成'}],
 ['new backend specialized confirmation in state', {payStateText:'现金退还已确认',payHint:'已退款'}],
 ['new backend specialized confirmation in description', {payStateText:'已退款',payHint:'水站已确认交付现金。'}],
 ['missing channel', {paymentMethod:null}],
 ['unknown enum', {payState:'NOT_KNOWN'}],
 ['no server text', {payStateText:null,payHint:null}],
]){
 test(name,async()=>{
  const row={...base,...delta},expectState=row.payStateText||'',expectHint=row.payHint||''
  const {views,render}=await eachView(row)
  assert.equal(views.card.data.payStatusText,expectState)
  assert.equal(views.detail.data.payStatusText,expectState)
  assert.equal(views.detail.data.payHint,expectHint)
  assert.equal(views.result.data.payStateText,expectState)
  assert.equal(views.result.data.heroDesc,expectHint||expectState)
  assert(!render.card.includes(state))
  assert(!render.result.includes(info))
 })
}
