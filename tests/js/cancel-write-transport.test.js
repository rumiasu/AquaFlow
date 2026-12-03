const a=require('node:assert/strict')
const {test: nodeTest, after}=require('node:test')
let registered=0
const test=(...args)=>{registered++;return nodeTest(...args)}
after(()=>console.log('AQUAFLOW_SUITE_OK '+registered))
const {createWx,createApp}=require('./harness')
function fixture(){
  const wx=createWx(), app=createApp(), requests=[]
  global.wx=wx;global.getApp=()=>app
  global.__wxConfig={envVersion:'develop'}
  wx.getDeviceInfo=()=>({platform:'devtools'})
  wx.request=o=>{requests.push(o); return {abort(){}} }
  app.globalData.isLogin=true; app.globalData.customerId=7
  app.globalData.accessToken='synthetic-in-memory-access';app.globalData.refreshToken='synthetic-in-memory-renewal'
  return {wx,app,requests}
}
const order=require('../../miniapp-user/api/order')
const request=require('../../miniapp-user/utils/request')
const flush=()=>new Promise(r=>setImmediate(r))
const ends=(o,path)=>new URL(o.url).pathname===path
for(const [http,business] of [[401,401],[200,401]]) {
  test('ordinary cancellation auth loss is one write, then user read can refresh',async()=>{
    const f=fixture()
    const result=order.cancelOrder(120).then(()=>null,e=>e)
    a.equal(f.requests.length,1)
    a(ends(f.requests[0],'/api/orders/120/customer-cancel'))
    a.equal(f.requests[0].method,'PUT')
    f.requests[0].success({statusCode:http,data:{code:business}})
    await flush()
    a.equal(f.requests.length,1,'cancellation never refreshes-and-resends itself')
    a.equal((await result).statusCode,http)
    const query=request.get('/api/orders/120')
    a.equal(f.requests.length,2); a.equal(f.requests[1].method,'GET')
    f.requests[1].success({statusCode:401,data:{code:401}})
    await flush()
    a.equal(f.requests.length,3);a(ends(f.requests[2],'/api/auth/refresh'))
    f.requests[2].success({statusCode:200,data:{code:0,data:{accessToken:'new-a',refreshToken:'new-r'}}})
    await flush()
    a.equal(f.requests.length,4);a.equal(f.requests[3].method,'GET');a.equal(f.requests[3].header.Authorization,'Bearer new-a')
    f.requests[3].success({statusCode:200,data:{code:0,data:{id:120,status:5}}})
    a.equal((await query).data.status,5)
    a.equal(f.requests.filter(r=>r.method==='PUT').length,1)
  })
}
test('ordinary cancellation with no reliable result suppresses generic report modal',async()=>{
  const f=fixture()
  const result=order.cancelOrder(120).then(()=>null,e=>e)
  f.requests[0].success({statusCode:200,data:{code:500,message:'服务异常'}})
  a.equal((await result).backendCode,500)
  a.equal(f.wx.__calls.modal.length,0)
})
