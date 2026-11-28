'use strict'
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const repo=path.resolve(__dirname, '../..')
const {loadPage,createWx,createApp,armWatchdog}=require(path.join(repo,'tests/js/harness'))
const {parseWxml,renderElements,validateConditionalSiblings}=require(path.join(repo,'tests/js/wxml-tree'))
const source=fs.readFileSync(path.join(repo,'miniapp-delivery/pages/station-mgmt/delivery-config/index.wxml'),'utf8'),tree=parseWxml(source)
const styles=fs.readFileSync(path.join(repo,'miniapp-delivery/pages/station-mgmt/delivery-config/index.wxss'),'utf8')
const tests=[],test=(name,run)=>tests.push({name,run})
function fixture(){const calls=[],scrolls=[],wx=createWx(),app=createApp({globalData:{isLogin:true,accessToken:'synthetic',userInfo:{staffId:1,stationId:11,role:'STATION_MANAGER'}}})
wx.getWindowInfo=()=>({windowHeight:740});wx.pageScrollTo=o=>scrolls.push(o)
const page=loadPage(path.join(repo,'miniapp-delivery/pages/station-mgmt/delivery-config/index.js'),{wx,app,stubs:{'utils/request':{
get:async url=>({code:0,data:url.includes('setup-guide')?{items:[{key:'stationPosition',label:'水站选点',level:'P0',levelText:'必填',done:false,why:'用于配送范围',where:'水站资料',route:'/pages/station-mgmt/station-info/index'},{key:'deliveryFee',label:'配送计费',level:'P0',done:false,route:'/pages/station-mgmt/delivery-config/index'},{key:'optional',level:'P1',done:false,route:'/pages/station-mgmt/delivery-config/index'}],summaryText:'1 项待完善',p0PendingCount:1}:{config:{},configured:true,snapshot:'layout-snapshot'}}),
put:async (url,body)=>{calls.push({url,body});return{code:0}}}}})
page.setData=function(patch,cb){for(const[k,v]of Object.entries(patch)){const keys=k.split('.');let t=this.data;for(const key of keys.slice(0,-1))t=t[key];t[keys.at(-1)]=v}if(cb)cb()}
page._feeOwner=JSON.stringify([true,true,1,'STATION_MANAGER',11,null]);page.setData({loading:false,configReady:true,configSnapshot:'layout-snapshot'});return{page,wx,calls,scrolls}}
const ev=(field,value)=>({currentTarget:{dataset:{field,value}},detail:{value}})
test('four navigation anchors share one save and only the active editor explanation',()=>{validateConditionalSiblings(tree);const t=fixture(),nodes=renderElements(tree,t.page.data,{includeText:true});assert.equal(nodes.filter(n=>n.className.split(' ').includes('af-choice') && n.attrs.bindtap==='onSectionTap').length,4);assert.equal(nodes.filter(n=>n.attrs.bindtap==='onSave').length,1);assert.equal(nodes.filter(n=>n.attrs.class==='option-desc selected-mode-desc').length,1);for(const id of ['minOrder','range','delivery','floor'])assert(nodes.some(n=>n.attrs.id==='fee-'+id))})
test('switching handling modes and navigation keeps all unsaved amounts',()=>{const t=fixture();t.page.onInput(ev('minOrderFee','7.50'));t.page.onInput(ev('remoteFee','8.25'));t.page.onPickMode(ev('minOrderMode','FEE'));t.page.onPickMode(ev('minOrderMode','WARN'));t.page.onPickMode(ev('overRadiusMode','REJECT'));t.page.onSectionTap({currentTarget:{dataset:{section:'floor'}}});assert.equal(t.page.data.form.minOrderFee,'7.50');assert.equal(t.page.data.form.remoteFee,'8.25');assert.equal(t.page.data.activeSection,'floor');assert.equal(t.calls.length,0)})
test('with a positive radius, saving retains mode-hidden input and distinguishes zero from empty',async()=>{const t=fixture();t.page.onInput(ev('deliveryRadiusM','3000'));t.page.load=()=>{};t.page.setData({'form.minOrderFee':'7.50','form.remoteFee':'8.25','form.floorFreeLevel':'0','form.baseDeliveryFee':'0'});await t.page.onSave();assert.equal(t.calls.length,1);const p=t.calls[0].body;assert.equal(p.minOrderFee,7.5);assert.equal(p.remoteFee,8.25);assert.equal(p.floorFreeLevel,0);assert.equal(p.baseDeliveryFee,0);assert.equal(p.minOrderBuckets,null);assert.equal(Object.keys(p).length,14);assert.equal(p.expectedSnapshot,'layout-snapshot');assert.equal(t.calls[0].url,'/api/manager/delivery-config')})
test('positive radius and FEE still require and locate the actual fee field without saving',async()=>{const t=fixture();t.page.onInput(ev('deliveryRadiusM','3000'));let target;t.page.scrollToFeeTarget=s=>target=s;t.page.onPickMode(ev('overRadiusMode','FEE'));await t.page.onSave();assert.equal(target,'#fee-field-remoteFee');assert.equal(t.page.data.fieldError,'remoteFee');assert.equal(t.page.data.activeSection,'range');assert.equal(t.calls.length,0)})
test('unlimited hides and skips the fee draft, preserves saved values, and restores the draft on switching back', async () => {
  const t = fixture(), { page } = t
  await page.load()
  page.setData({ savedForm: { ...page.data.savedForm, overRadiusMode: 'FEE', remoteFee: '6' } })
  page.onSectionTap({currentTarget:{dataset:{section:'range'}}})
  page.onInput(ev('deliveryRadiusM','1800'))
  page.onPickMode(ev('overRadiusMode','FEE'))
  page.onInput(ev('remoteFee',''))
  assert(renderElements(tree,page.data).some(n=>n.attrs.id==='fee-field-remoteFee'))
  const toggle = enabled => page.onThresholdToggle({currentTarget:{dataset:{field:'deliveryRadiusM',enabled}}})
  toggle('off')
  assert(!renderElements(tree,page.data).some(n=>n.attrs['data-field']==='overRadiusMode'||n.attrs.id==='fee-field-remoteFee'))
  assert.equal(page.data.deliveryRangeActive,false)
  page.onInput(ev('baseDeliveryFee','3'))
  page.load = async () => page.setData({ form:{ ...page.data.form, deliveryRadiusM:'0', overRadiusMode:'FEE', remoteFee:'6' }, configured:true })
  await page.onSave()
  const sent = t.calls[0].body
  assert.equal(sent.deliveryRadiusM,null)
  assert.equal(sent.overRadiusMode,'FEE')
  assert.equal(sent.remoteFee,6)
  assert.equal(sent.baseDeliveryFee,3)
  assert.equal(page.data.saveError,'')
  assert.equal(page.data.hasUnsavedChanges,false)
  assert.equal(page.data.form.remoteFee,'')
  assert.equal(page.data.savedForm.remoteFee,'6')
  toggle('on')
  assert.equal(page.data.form.deliveryRadiusM,'1800')
  assert.equal(page.data.deliveryRangeActive,true)
  assert(renderElements(tree,page.data).some(n=>n.attrs.id==='fee-field-remoteFee'))
  await page.onSave()
  assert.equal(t.calls.length,1)
  assert.equal(page.data.fieldError,'remoteFee')
})
test('a typed zero, like explicit unlimited, does not activate or validate the remote fee', async () => {
  const t=fixture()
  t.page.onInput(ev('deliveryRadiusM','1800')); t.page.onPickMode(ev('overRadiusMode','FEE'))
  t.page.onInput(ev('remoteFee',''))
  t.page.onInput(ev('deliveryRadiusM','0'))
  assert.equal(t.page.data.deliveryRangeActive,false)
  assert.match(t.page.data.firstDeliveryPreview,/不限配送距离/)
  await t.page.onSave()
  assert.equal(t.calls.length,1)
  assert.equal(t.calls[0].body.deliveryRadiusM,0)
})
test('anchor location subtracts measured sticky navigation height',()=>{const t=fixture();t.wx.createSelectorQuery=()=>{const q={in:()=>q,select:()=>q,boundingClientRect:()=>q,selectViewport:()=>q,scrollOffset:()=>q,exec:cb=>cb([{top:300},{height:64},{scrollTop:100}])};return q};t.page.scrollToFeeTarget('#fee-floor');assert.equal(t.scrolls[0].scrollTop,324)})
test('missing anchor measurement preserves form and never invents a scroll offset',()=>{const t=fixture();t.wx.createSelectorQuery=()=>{const q={in:()=>q,select:()=>q,boundingClientRect:()=>q,selectViewport:()=>q,scrollOffset:()=>q,exec:cb=>cb([null])};return q};t.page.scrollToFeeTarget('#fee-floor');assert.equal(t.scrolls.length,0);assert.equal(t.page.data.form.floorFreeLevel,'1')})
test('keyboard offset counts only unconsumed height, and blur clears stale offset without losing draft',()=>{const t=fixture();t.page.captureFeeWindow();t.page.onFeeFieldFocus(ev('floorFeePerLevel',''));t.page.onFeeKeyboardHeightChange({detail:{height:260}});assert.equal(t.page.data.feeKeyboardOffset,260);t.page.onInput(ev('floorFeePerLevel','2.50'));t.page.onFeeFieldBlur(ev('floorFeePerLevel',''));assert.equal(t.page.data.feeKeyboardOffset,0);assert.equal(t.page.data.form.floorFeePerLevel,'2.50');assert.equal(t.page.data.hasUnsavedChanges,true);t.page.onFeeKeyboardHeightChange({detail:{height:260}});assert.equal(t.page.data.feeKeyboardOffset,0);t.page.onHide();assert.equal(t.page.data.feeKeyboardOffset,0)})
test('rapid focus after blur keeps the original viewport baseline until a hidden-keyboard resize arrives',()=>{const t=fixture();t.page.captureFeeWindow();t.page.onFeeFieldFocus(ev('baseDeliveryFee',''));t.page.onFeeKeyboardHeightChange({detail:{height:260}});t.page.onFeeFieldBlur(ev('baseDeliveryFee',''));t.wx.getWindowInfo=()=>({windowHeight:480});t.page.onFeeFieldFocus(ev('freeDeliveryAmount',''));assert.equal(t.page._feeWindowHeight,740);t.page.onFeeKeyboardHeightChange({detail:{height:260}});assert.equal(t.page.data.feeKeyboardOffset,0)})
test('fee inputs all release keyboard spacer on blur, and the page does not lock scrolling',()=>{const inputs=[];function walk(node){if(node.tag==='input'&&node.attrs.bindkeyboardheightchange==='onFeeKeyboardHeightChange')inputs.push(node);for(const child of node.children||[])walk(child)}walk(tree);assert.equal(inputs.length,10);assert(inputs.every(node=>node.attrs.bindblur==='onFeeFieldBlur'));assert(!source.includes('<page-meta'))})
test('detail task bar shows all setup facts assigned to this route, including optional and completed facts',async()=>{const t=fixture();await t.page.loadSetup();assert.equal(t.page.data.moduleSetupReady,true);assert.deepEqual(Array.from(t.page.data.moduleSetupTasks,i=>i.key),['deliveryFee','optional']);assert.equal(t.page.data.form.floorFreeLevel,'1')})

test('rule overview folds four summaries without turning them into setup gates',()=>{const t=fixture();t.page.setData({showRuleDetails:true,ruleSummaries:[{key:'minOrder',label:'01 起送条件',text:'不限',stateText:'默认值待确认'},{key:'range',label:'02 配送范围',text:'不限',stateText:'默认值待确认'},{key:'delivery',label:'03 配送费',text:'基础费',stateText:'默认值待确认'},{key:'floor',label:'04 楼层费',text:'默认口径',stateText:'默认值待确认'}]});const nodes=renderElements(tree,t.page.data,{includeText:true});assert.equal(nodes.filter(n=>n.attrs.class==='fee-rule-summary').length,4);assert.equal(nodes.filter(n=>n.attrs.bindtap==='onSave').length,1);assert(nodes.some(n=>n.text==='默认值待确认'))})

test('fee page folds full summaries and opens only the selected editor',()=>{const t=fixture();assert.equal(t.page.data.expandedSection,'minOrder');assert.equal(t.page.data.showRuleDetails,false);let nodes=renderElements(tree,t.page.data,{includeText:true});assert.equal(nodes.filter(n=>n.attrs.class==='fee-editor-fields').length,1);assert.equal(nodes.filter(n=>n.attrs.class==='fee-rule-summary').length,0);t.page.setData({showRuleDetails:true,ruleSummaries:['minOrder','range','delivery','floor'].map(key=>({key,label:key,text:'summary',stateText:'saved'}))});nodes=renderElements(tree,t.page.data,{includeText:true});assert.equal(nodes.filter(n=>n.attrs.class==='fee-rule-summary').length,4);t.page.onSectionTap({currentTarget:{dataset:{section:'floor'}}});assert.equal(t.page.data.activeSection,'floor');assert.equal(t.page.data.expandedSection,'floor');nodes=renderElements(tree,t.page.data,{includeText:true});assert.equal(nodes.filter(n=>n.attrs.class==='fee-editor-fields').length,1);assert(nodes.some(n=>n.attrs.id==='fee-field-floorFeePerLevel'));assert(!nodes.some(n=>n.attrs.id==='fee-field-baseDeliveryFee'))})

test('explicit threshold choices preserve zero and send null only when disabled',async()=>{const t=fixture();t.page.load=async()=>t.page.setData({configReady:true,configured:true});t.page.loadSetup=async()=>{};t.page.onInput(ev('freeDeliveryBuckets','0'));t.page.onThresholdToggle({currentTarget:{dataset:{field:'freeDeliveryBuckets',enabled:'on'}}});t.page.onInput(ev('minOrderBuckets','5'));t.page.onThresholdToggle({currentTarget:{dataset:{field:'minOrderBuckets',enabled:'off'}}});await t.page.onSave();assert.equal(t.calls[0].body.freeDeliveryBuckets,0);assert.equal(t.calls[0].body.minOrderBuckets,null);assert.equal(t.page.data.form.minOrderBuckets,'5')})

test('enabled threshold cannot save blank and locates its exact field',async()=>{const t=fixture();let target;t.page.scrollToFeeTarget=s=>target=s;t.page.onInput(ev('deliveryRadiusM',''));t.page.onThresholdToggle({currentTarget:{dataset:{field:'deliveryRadiusM',enabled:'on'}}});await t.page.onSave();assert.equal(target,'#fee-field-deliveryRadiusM');assert.equal(t.page.data.fieldError,'deliveryRadiusM');assert.equal(t.calls.length,0)})

test('successful post without a confirmed readback remains visibly uncertain',async()=>{const t=fixture();t.page.load=async()=>t.page.setData({configReady:false,configured:false});t.page.loadSetup=async()=>{};await t.page.onSave();assert(t.page.data.saveError.includes('回读未能确认'));assert.equal(t.page.data.configured,false)})

test('stale configured readback keeps the submitted draft visible instead of claiming success',async()=>{const t=fixture();t.page.setData({'form.baseDeliveryFee':'3'});const actual={...t.page.data.form,baseDeliveryFee:'1'};t.page.load=async()=>t.page.setData({configReady:true,configured:true,form:actual,savedForm:actual,savedThresholdEnabled:{...t.page.data.thresholdEnabled}});t.page.loadSetup=async()=>{};await t.page.onSave();assert(t.page.data.saveError.includes('回读内容与本次修改不一致'));assert.equal(t.page.data.form.baseDeliveryFee,'3');assert.equal(t.page.data.hasUnsavedChanges,true)})

test('narrow fee controls wrap labels and preserve fixed-footer safe-area clearance',()=>{assert.match(styles,/\.fee-choice\s*\{[^}]*min-width:0[^}]*white-space:normal/s);assert.match(styles,/\.fee-rule-summary-copy\s*\{[^}]*overflow-wrap:anywhere/s);assert.match(styles,/padding-bottom:calc\(104px \+ env\(safe-area-inset-bottom\)\)/)})

test('manual scroll activates the section under the sticky header and bottom selects floor',()=>{const t=fixture();t.page._feeSections=[{key:'minOrder',top:100},{key:'range',top:500},{key:'delivery',top:900},{key:'floor',top:1400}];t.page._feeNavHeight=64;t.page._feePageHeight=1700;t.page._feeScrollTop=450;t.page.syncFeeSection();assert.equal(t.page.data.activeSection,'range');t.page._feeScrollTop=960;t.page.syncFeeSection();assert.equal(t.page.data.activeSection,'floor')})
test('programmatic scrolling holds requested section until a manual touch takes control',()=>{const t=fixture();t.page._feeSections=[{key:'minOrder',top:100},{key:'range',top:500}];t.page._feeScrollTop=0;t.page._feeProgramUntil=Date.now()+10000;t.page.setData({activeSection:'range'});t.page.syncFeeSection();assert.equal(t.page.data.activeSection,'range');t.page.onFeeManualScroll();t.page.syncFeeSection();assert.equal(t.page.data.activeSection,'minOrder')})
test('repeated pixel events are throttled and unchanged active sections do not call setData',async()=>{const t=fixture();let updates=0,reads=0;const original=t.page.setData;t.page.setData=(p,cb)=>{updates++;original.call(t.page,p,cb)};t.page._feeSections=[{key:'minOrder',top:0}];const sync=t.page.syncFeeSection;t.page.syncFeeSection=()=>{reads++;sync.call(t.page)};for(let i=0;i<30;i++)t.page.onPageScroll({scrollTop:i});await new Promise(r=>setTimeout(r,110));assert.equal(reads,1);assert.equal(updates,0);t.page.onUnload()})

;(async()=>{const done=armWatchdog();let failures=0;try{for(const t of tests){try{await t.run();console.log('PASS '+t.name)}catch(e){failures++;console.log('FAIL '+t.name+': '+e.stack)}}if(failures)process.exitCode=1;else console.log('AQUAFLOW_SUITE_OK '+tests.length)}finally{done()}})()
