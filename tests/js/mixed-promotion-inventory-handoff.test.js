const assert = require('node:assert/strict')
const {loadPage,createWx,createApp} = require('./harness')
const route='miniapp-delivery/pages/station-mgmt/'
const app=createApp({_loginGeneration:1,globalData:{isLogin:true,userInfo:{stationId:4,staffId:8,role:'STATION_MANAGER'}}})
const wx=createWx()
const proof=require('../../'+route+'promotion-groups/entry-proof')
const calls=[]
const sku={id:19,name:'水',selected:true,status:1,enabled:1,category:2,regularPrice:12}
const groups=[]
let reads=[sku], writes=0
const opts={wx,app,stubs:{'utils/request':{get:async url=>{calls.push(url);return {data:url.endsWith('promotion-groups')?groups:reads}},put:async()=>{writes++}}}}
const click=dataset=>({currentTarget:{dataset},detail:{value:''}})
async function show(query){const p=loadPage(route+'promotion-groups/index.js',opts);p.onLoad(query);await p.onShow();return p}
async function main(){
  const source=loadPage(route+'products/index.js',opts)
  const mint=()=>({actor:proof.merchant(),at:Date.now(),rows:[sku]})
  source._promoInventory=mint()
  source.onOpenGroupPromotions(click({}))
  const nav=wx.__calls.nav.at(-1)
  const token=new URLSearchParams(nav.url.split('?')[1]).get('catalog')
  assert.ok(token)
  const page=await show({catalog:token})
  assert.deepEqual(calls,['/api/manager/catalog/promotion-groups'])
  page.onNew(click({category:2}))
  assert.equal(page.data.candidates[0].id,19)
  const wrong=proof.offerCatalog(proof.merchant(),mint())
  app.globalData.userInfo.stationId=5
  assert.equal(proof.consumeCatalog(wrong,proof.merchant()),null)
  app.globalData.userInfo.stationId=4
  assert.equal(proof.offerCatalog(proof.merchant(),{...mint(),at:Date.now()-31000}),'')
  calls.length=0;await show({catalog:token})
  assert.equal(calls.length,2,'the input can only be consumed once')
  calls.length=0;await show({groupId:'stale',catalog:proof.offerCatalog(proof.merchant(),mint())})
  assert.equal(calls.length,2,'direct edit always checks the live catalog')
  calls.length=0
  source._promoInventory=mint()
  groups.push({id:'changed',name:'New',category:2,members:[{productId:19,promotionTiers:[{minQty:2,unitPrice:9}]}]})
  reads=[{...sku,promotionGroupId:'changed'}]
  const fresh=await show({catalog:proof.offerCatalog(proof.merchant(),source._promoInventory)})
  assert.equal(calls.length,2,'a changed promotion triggers a live catalog read')
  assert.equal(fresh.data.groups[0].available,true)
  assert.equal(writes,0)
  console.log('PASS: inventory entry skips duplicate catalog GET; replay, expired, cross-station and deep-link guards')
  console.log('AQUAFLOW_SUITE_OK 1')
}
main().catch(e=>{console.error(e);process.exitCode=1})

