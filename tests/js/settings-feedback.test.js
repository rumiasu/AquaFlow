'use strict'
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const {loadPage,createWx,createApp,armWatchdog}=require('./harness'),{parseWxml,renderElements,validateConditionalSiblings}=require('./wxml-tree')
const repo=path.resolve(__dirname,'../..'),tests=[],test=(name,run)=>tests.push({name,run})
const markup=file=>parseWxml(fs.readFileSync(path.join(repo,file),'utf8'))
function manager(isManager=true){const wx=createWx(),routes=[],app=createApp({isStationManager:()=>isManager});const p=loadPage('miniapp-delivery/pages/station-mgmt/index.js',{wx,app,stubs:{'utils/request':{get:async()=>({data:{items:[],businessWaitingTotal:0}})},'utils/navigation':{open:r=>routes.push(r),show:()=>{},hide:()=>{},dispose:()=>{}}}});return{p,wx,app,routes}}
test('management keeps distinct routes including phone orders with pending and common actions visible',()=>{const t=manager(),tree=markup('miniapp-delivery/pages/station-mgmt/index.wxml');validateConditionalSiblings(tree);const visible=()=>renderElements(tree,t.p.data,{includeText:true}).filter(n=>n.className?.split(/\s+/).includes('management-tile'));assert.equal(visible().length,7);for(const group of ['aftercare','assets','settings','reports'])t.p.onToggleGroup({currentTarget:{dataset:{group}}});assert.equal(visible().length,21);assert.equal(new Set(visible().map(n=>n.attrs['data-url'])).size,21);assert(visible().some(n=>n.attrs['data-url'].includes('/orders/')));t.p.onToggleGroup({currentTarget:{dataset:{group:'unknown'}}});assert.equal(visible().length,21)})
test('unknown workbench counts have one visible warning, while confirmed zero has no shortcut cards',()=>{
  const t=manager(), tree=markup('miniapp-delivery/pages/station-mgmt/index.wxml')
  const view=data=>renderElements(tree,data,{includeText:true})
  const warnings=nodes=>nodes.filter(n=>n.attrs.class==='entry-unknown')
  const cards=nodes=>nodes.filter(n=>n.className?.split(/\s+/).includes('pending-card'))
  assert.equal(warnings(view(t.p.data)).length,1)
  assert.match(warnings(view(t.p.data))[0].text,/未核对/)
  assert.equal(cards(view(t.p.data)).length,0)
  const zero={...t.p.data,businessWaitingBadgeCount:0,barrelReturnBadgeCount:0,returnHandoverBadgeCount:0,assetClaimBadgeCount:0,receivablesBadgeCount:0,refundDisputeBadgeCount:0}
  assert.equal(warnings(view(zero)).length,0)
  assert.equal(cards(view(zero)).length,0)
  assert(view(zero).some(n=>n.text==='暂无待处理事项'))
  const mixed={...zero,businessWaitingBadgeCount:2,refundDisputeBadgeCount:null}
  assert.equal(cards(view(mixed)).length,1)
  assert.equal(warnings(view(mixed)).length,1)
})
test('delivery role cannot open management destinations or request manager pending data',()=>{const t=manager(false);let reads=0;t.p.loadBadgeCounts=()=>reads++;t.p.onShow();t.p.onNavigate({currentTarget:{dataset:{url:'/pages/station-mgmt/products/index'}}});assert.equal(reads,0);assert.equal(t.routes.length,0)})
test('Mine has one manager directory card and a real station profile row',()=>{const s=fs.readFileSync(path.join(repo,'miniapp-delivery/pages/mine/index.wxml'),'utf8');assert.equal((s.match(/bindtap="onGoStationMgmt"/g)||[]).length,1);assert(s.includes('进入工作台'));assert(!s.includes('商品、收款、客户与水站设置'));const t=loadPage('miniapp-delivery/pages/mine/index.js',{wx:createWx(),app:createApp()});t.setData({isLogin:true,isManager:true,userInfo:{}});const nodes=renderElements(markup('miniapp-delivery/pages/mine/index.wxml'),{...t.data,stationInfo:{name:'合成水站'}},{includeText:true});assert(nodes.some(n=>n.attrs.bindtap==='onGoStationInfo'));assert(nodes.some(n=>n.attrs.bindtap==='onGoStationMgmt'));const no=renderElements(markup('miniapp-delivery/pages/mine/index.wxml'),{...t.data,isManager:false},{includeText:true});assert(!no.some(n=>['onGoStationMgmt','onGoStationInfo'].includes(n.attrs.bindtap)))})
test('Mine profile handler uses the existing authorised details route, never map navigation',()=>{const wx=createWx(),routes=[],app=createApp({isStationManager:()=>true});wx.navigateTo=o=>routes.push(o.url);const p=loadPage('miniapp-delivery/pages/mine/index.js',{wx,app});p.setData({isLogin:true,isManager:true});p.onGoStationInfo();assert.deepEqual(routes,['/pages/station-mgmt/station-info/index']);app.isStationManager=()=>false;p.onGoStationInfo();p.onGoStationMgmt();assert.equal(routes.length,1)})
test('coordination has no duplicate pending card while queue tabs, approval retry, and stock shortcut remain',()=>{const s=fs.readFileSync(path.join(repo,'miniapp-delivery/pages/coordination/index.wxml'),'utf8');assert(!s.includes('class="mgmt-entry"'));assert(!s.includes('本站待办'));assert(!s.includes('v2-todo'));assert(s.includes('bindtap="switchTab"'));assert(s.includes('bindtap="onRetryTodo"'));assert(!s.includes('bindtap="onGoStationMgmt"'));assert(s.includes('bindtap="onGoProducts"'))})
test('delivery readiness grants only managers a checklist and never hides accepted order queues', () => {
  const tree = markup('miniapp-delivery/pages/home/index.wxml')
  validateConditionalSiblings(tree)
  const page = loadPage('miniapp-delivery/pages/home/index.js', { wx: createWx(), app: createApp(), stubs: { 'api/delivery': {} } })
  const data = { ...page.data, isManager: false, activeTab: 'delivering', deliveringOrders: [{ id: 19 }],
    readReady: { ...page.data.readReady, delivering: true, deliveringActions: true } }
  const render = patch => renderElements(tree, { ...data, ...patch }, { includeText: true })
  const stateRow = row => row.className?.split(/\s+/).includes('delivery-launch-state')
  const checklist = row => row.attrs.bindtap === 'openStationPanel' && row.className === 'setup-launch-entry'
  const pending = { stationOperatingStatus: 3, stationStatusText: '待上线' }
  const manager = render({ ...pending, isManager: true })
  assert(manager.some(checklist))
  const waiting = render(pending)
  assert(waiting.some(stateRow))
  assert(waiting.some(x => x.text.includes('联系站长')))
  const checking = render({ stationOperatingStatus: null, stationStatusText: '', stationStatusError: '' })
  assert(!checking.some(stateRow))
  const failed = render({ stationOperatingStatus: null, stationStatusText: '', stationStatusError: '营业状态尚未读取，请重新核实' })
  assert(failed.some(row => stateRow(row) && row.className.split(/\s+/).includes('is-error')))
  assert(failed.some(x => x.text.includes('营业状态暂未读到') && x.text.includes('已接订单可继续配送')))
  const online = render({ stationOperatingStatus: 1, stationStatusText: '营业中' })
  assert(!online.some(stateRow))
  for (const rows of [waiting, checking, failed, online]) {
    assert(!rows.some(checklist))
    assert(!rows.some(x => (x.text || '').includes('已具备上线条件')))
    assert(rows.some(x => x.attrs['data-tab'] === 'assigned'))
    assert(rows.some(x => x.attrs.bindtap === 'onOrderTap' && x.id === 19))
  }
})
test('settings page anchors are module-specific and navigation preserves unsaved input',()=>{for(const folder of ['station-info','station-status','ticket-packages']){const wx=createWx(),scrolls=[];wx.pageScrollTo=x=>scrolls.push(x);wx.createSelectorQuery=()=>{const q={in:()=>q,select:()=>q,boundingClientRect:()=>q,selectViewport:()=>q,scrollOffset:()=>q,exec:cb=>cb([{top:300},{height:50},{scrollTop:100}])};return q};const p=loadPage('miniapp-delivery/pages/station-mgmt/'+folder+'/index.js',{wx,app:createApp()});const form=JSON.stringify(p.data.form||{});p.onSettingsSection({currentTarget:{dataset:{target:p.data.settingsSections[0].target}}});assert.equal(scrolls[0].scrollTop,338);assert.equal(JSON.stringify(p.data.form||{}),form);const source=fs.readFileSync(path.join(repo,'miniapp-delivery/pages/station-mgmt/'+folder+'/index.wxml'),'utf8');for(const section of p.data.settingsSections)assert(source.includes('id="'+section.target+'"'))}})
test('receivables overview has independent main and auxiliary regions without structural selectors',()=>{const source=fs.readFileSync(path.join(repo,'miniapp-delivery/pages/station-mgmt/receivables/index.wxml'),'utf8'),css=fs.readFileSync(path.join(repo,'miniapp-delivery/pages/station-mgmt/receivables/index.wxss'),'utf8');assert(source.includes('receivable-overview-main'));assert(source.includes('receivable-overview-details'));assert(!source.includes('class="hero-item"'));assert(!css.includes('.hero-item:first-child'));const nodes=renderElements(parseWxml(source),{overview:{outstandingAmount:'999999999999.99',overdueAmount:'99999999.99',customerCount:9999,overdueCustomerCount:9999},customers:[],items:[]},{includeText:true});assert(nodes.some(n=>n.text==='¥999999999999.99'));assert(nodes.some(n=>n.text==='9999 家逾期'))})
;(async()=>{const done=armWatchdog();let failures=0;try{for(const t of tests){try{await t.run();console.log('PASS '+t.name)}catch(e){failures++;console.log('FAIL '+t.name+': '+e.stack)}}if(failures)process.exitCode=1;else console.log('AQUAFLOW_SUITE_OK '+tests.length)}finally{done()}})()
