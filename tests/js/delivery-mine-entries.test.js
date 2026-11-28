const assert=require('node:assert/strict'),fs=require('fs'),path=require('path')
const {loadPage,createWx,createApp,ROOT}=require('./harness'),{parseWxml,renderElements}=require('./wxml-tree')
const read=p=>fs.readFileSync(path.join(ROOT,p),'utf8'),wx=createWx(),app=createApp({_loginGeneration:3,globalData:{isLogin:true,userInfo:{staffId:7,role:'DELIVERY',stationId:3,bindStatus:'BOUND'}}})
const mine=loadPage('miniapp-delivery/pages/mine/index.js',{wx,app});mine.setData({isLogin:true,isManager:false})
mine.onOpenTaskStat({currentTarget:{dataset:{tab:'completed'}}});assert.equal(wx.__calls.nav[0].url,'/pages/home/index');assert.equal(app.globalData.mineDeliveryTabIntent.tab,'completed')
const home=loadPage('miniapp-delivery/pages/home/index.js',{wx,app,stubs:{'utils/tabbar':{syncTabBar:()=>{}}}})
home._syncCollectionRecovery=()=>{};home.loadStationStatus=()=>{};home.loadStationPending=()=>{};home.loadData=()=>{}
home.onShow();assert.equal(home.data.activeTab,'completed');assert.equal(app.globalData.mineDeliveryTabIntent,undefined)
app.globalData.mineDeliveryTabIntent={tab:'delivering',generation:3,identity:'other'};home.onShow();assert.equal(home.data.activeTab,'completed')
let calls=0;const b=loadPage('miniapp-delivery/pages/barrel-records/index.js',{wx,app,stubs:{'api/delivery':{getBarrelRecords:async()=>({code:0,data:[{id:11,deliveryTime:null,returnBucketQty:2,barrelDiscrepancy:0}]})}}})
;(async()=>{
 b.onLoad();await b.onShow();b.onRecordTap({currentTarget:{dataset:{id:11}}});b.onRecordTap({currentTarget:{dataset:{id:11}}});assert.equal(wx.__calls.nav.filter(x=>x.url==='/pages/order/detail?id=11').length,1)
 await b.onShow();b.onRecordTap({currentTarget:{dataset:{id:12}}});assert.equal(wx.__calls.nav.filter(x=>x.type==='navigateTo').length,1)
 const e=loadPage('miniapp-delivery/pages/my-earnings/index.js',{wx,app,stubs:{'utils/request':{get:async()=>{calls++;return {data:{items:[{id:1,kindText:'计件',amount:20,qty:2,unitAmount:10}],payrolls:[{id:1,totalAmount:15,statusText:'已发放'}],periodTotal:20,unsettledTotal:5}}}}}})
 await e.load();assert.equal(e.data.periodTotalText,'20.00');assert.equal(e.data.unsettledTotalText,'5.00');assert.equal(e.data.showSettlement,false);e.onToggleSettlement();assert.equal(e.data.showSettlement,true);assert.equal(calls,1)
 const w=read('miniapp-delivery/pages/my-earnings/index.wxml')
 const earnings = w.indexOf('class="card-title">收益明细</view>')
 const payroll = w.indexOf('class="card-title">结算记录</view>')
 assert(earnings >= 0 && earnings < payroll)
 assert(w.includes('发薪进度见结算记录'));assert(!w.includes('申请工资'))
 const {properties,contrast}=require('./staff-theme-colors')
 const css=read('miniapp-delivery/custom-tab-bar/index.wxss')
 for(const night of [false,true]) {
   const background=properties(css,'.tabbar',...(night?['.tabbar-spring-dark']:[])).background
   for(const selected of [false,true]) {
     const selectors=['.tabbar-text']
     if(selected) selectors.push('.tabbar-item.on .tabbar-text')
     if(night) selectors.push('.tabbar-spring-dark .tabbar-text')
     if(night && selected) selectors.push('.tabbar-spring-dark .tabbar-item.on .tabbar-text')
     assert(contrast(properties(css,...selectors).color,background,{})>=4.5,'底栏活动与普通标签应在不透明背景上可读')
   }
 }
 assert(css.includes('env(safe-area-inset-bottom)'));assert(read('miniapp-delivery/pages/mine/index.wxss').includes('.container.custom-tabbar-page.b2-d11'))
 console.log('AQUAFLOW_SUITE_OK 5')
})().catch(e=>{console.error(e);process.exitCode=1})
