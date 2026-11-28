const assert = require('assert')
const { loadPage, createApp } = require('./harness')
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
async function main() {
  let session = true, response = { data: [{ id: 1, statusText: '待处理' }] }, calls = 0
  const app = createApp({ globalData: { isLogin: true, userInfo: { staffId: 7, stationId: 2 } } })
  const page = loadPage('miniapp-delivery/pages/my-problem-receipts/index.js', { app, stubs: {
    'utils/request': { captureSession: () => ({}), currentSession: () => session,
      get: async url => { assert.equal(url, '/api/delivery/my-problem-receipts'); calls++; return response } }
  } })
  await page.onShow(); assert.equal(page.data.items[0].statusText, '待处理')
  response = { data: [{ id: 1, statusText: '核实结案（无需补偿）' }] }
  await page.load(); assert.equal(page.data.items[0].statusText, '核实结案（无需补偿）')
  response = {}; await page.load(); assert(page.data.error); assert.equal(page.data.items.length, 0)
  const pending = deferred(); response = pending.promise; const old = page.load(); page.onHide()
  pending.resolve({ data: [{ id: 9 }] }); await old; assert.equal(page.data.items.length, 0)
  session = false; response = { data: [{ id: 10 }] }; await page.onShow(); assert.equal(page.data.items.length, 0)
  assert(calls >= 4); console.log('PASS delivery problem receipt state, errors, and stale-session guards')
  const staff = createApp({globalData:{isLogin:true,userInfo:{role:'DELIVERY',staffId:7,stationId:2}}})
  const ok = data => ({code:0,data})
  const facts = { businessDate:'2026-11-18',receipts:[
    {id:1,orderId:8,createdAt:'2026-11-17T10:00:00',staffNote:'本单报收20元'},
    {id:2,orderId:8,createdAt:'2026-11-18T09:00:00',staffNote:'联系不上'},
    {id:3,orderId:9,createdAt:null,staffNote:'门牌待核实'}] }
  const work = loadPage('miniapp-delivery/pages/my-problem-receipts/index.js',{app:staff,stubs:{
    'utils/request':{captureSession:()=>({}),currentSession:()=>true,get:async url=>{assert.equal(url,'/api/delivery/my-handover');return ok(facts)}},
    'api/delivery':{getDeliveringOrders:async()=>ok([{id:5,addressSnapshot:'东巷 401'}]),
      getDeliveredUnpaid:async()=>ok([{id:8,addressSnapshot:'东巷 502',needCollect:true,collectAmount:36,deliveryTime:'2026-11-17T12:00:00'},
        {id:10,needCollect:true,collectAmount:11,deliveryTime:'2026-11-18T10:00:00'}])}
  }})
  work.onLoad({view:'handover'}); await work.onShow()
  assert.deepEqual(work.data.sections.map(s=>s.title),['在送订单','今天待跟进','以前待跟进','日期待核实'])
  const original = work.data.sections[2].rows[0]
  assert.equal(original.cash,'订单应收 ¥36.00 · 整单待确认'); assert.equal(original.receipts.length,2)
  assert.strictEqual(original.canOpen,true)
  assert(!work.data.sections[3].rows[0].canOpen)
  work.onHide(); assert.deepEqual(work.data.sections,[])
  console.log('PASS handover groups outstanding work and retains separate receipts and amounts'); console.log('AQUAFLOW_SUITE_OK 2')
}
main().catch(e => { console.error(e); process.exitCode = 1 })
