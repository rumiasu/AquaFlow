import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import vm from 'node:vm'; import {fileURLToPath} from 'node:url';
const dir=fileURLToPath(new URL('../public/',import.meta.url));
async function setup(){
 let handlers={}, html='', selected=['11','12'], valid=true, back, reads=0, writes=0, lost=0, notes=[], opens=0, pendingOpen;
 const user={staffId:2,stationId:3};let me={...user,userType:'staff',role:'STATION_MANAGER'};
 let orders=[11,12].map(orderId=>({orderId,customerId:7,totalAmount:'15.00',canRegisterCash:true,canViewOrder:true,paymentStatus:1,settlementStatus:1,status:3}));
 const api={epoch:1,tokens:{},clear(){this.epoch++;this.tokens=null;},get:async path=>{
  if(path==='/api/auth/me')return me;
  if(path.includes('/orders?')){reads++;return orders;}
  return {customers:[{customerId:7,customerName:'Synthetic'}]};
 }};
 const controls=[{disabled:false,isConnected:true},{disabled:false,isConnected:true}];
 const container={querySelector:()=>({selected,disabled:controls[0].disabled}),querySelectorAll:()=>controls,prepend:node=>notes.push(node.textContent)};
 const scope={URLSearchParams,FormData:class{constructor(form){this.form=form;}getAll(){return this.form.disabled ? [] : this.form.selected;}},document:{createElement:()=>({setAttribute(){}})},
  esc:String,money:String,facts:()=>'',params:(path,q)=>path+'?'+new URLSearchParams(q),positive:x=>/^[1-9]\d*$/.test(String(x)),rows:x=>x,table:(headers,rows)=>rows.flat().join(''),
  screen:()=>({show:s=>{html=s;handlers={};},listen:(selector,event,fn)=>handlers[selector]=fn,submit:async()=>{writes++;return true;}})};
 vm.createContext(scope);vm.runInContext(fs.readFileSync(dir+'reports.js','utf8').replace(/^import .*;\r?\n/,'').replaceAll('export async function','async function')+'\nglobalThis.run=receivables;',scope);
 await scope.run({api,user,container,current:()=>valid,onSessionLost:()=>lost++,openOrder:async(id,callback,options)=>{opens++;assert.equal(options.readOnly,true);if(pendingOpen)await pendingOpen();if(!options.canShow())return;back=callback;html='readonly detail';}});
 await handlers['[data-receivable]']({dataset:{receivable:'7'}});
 return {api,user,controls,opens:()=>opens,delayOpen:fn=>pendingOpen=fn,select:ids=>{if(!controls[0].disabled)selected=ids;},change:fn=>fn(orders),me:fn=>fn(me),navigate:()=>valid=false,open:(id='11')=>handlers['[data-receivable-order]']({dataset:{receivableOrder:id}}),back:()=>back(),html:()=>html,notes:()=>notes,reads:()=>reads,writes:()=>writes,lost:()=>lost,handler:s=>handlers[s]};
}
test('unchanged selection restored only after fresh read, repeat return preserves deliberate deselection',async()=>{
 const h=await setup();await h.open();assert.equal(h.html(),'readonly detail');await h.back();assert.equal(h.reads(),2);assert.equal((h.html().match(/ checked>/g)||[]).length,2);assert.equal(h.writes(),0);
 h.select(['12']);await h.open();await h.back();assert.equal((h.html().match(/ checked>/g)||[]).length,1);assert.match(h.html(),/value="12" checked/);assert.equal(h.writes(),0);
});
for(const [kind,mutate] of Object.entries({paid:r=>r.paymentStatus=2,amount:r=>r.totalAmount='16.00',permission:r=>r.canRegisterCash=false,customer:r=>r.customerId=8,settled:r=>r.settlementStatus=2,canceled:r=>r.status=5,malformed:r=>r.totalAmount='NaN'}))test('return drops '+kind+' without automatic submission',async()=>{
 const h=await setup();await h.open();h.change(rows=>mutate(rows[0]));await h.back();assert.equal((h.html().match(/ checked>/g)||[]).length,1);assert.match(h.html(),/value="12" checked/);assert.equal(h.notes().length,1);assert.equal(h.writes(),0);
});
test('missing row drops selection and empty selection stays empty',async()=>{
 const h=await setup();await h.open();h.change(rows=>rows.splice(0,1));await h.back();assert.equal((h.html().match(/ checked>/g)||[]).length,1);h.select([]);await h.open();await h.back();assert.equal((h.html().match(/ checked>/g)||[]).length,0);
});
for(const kind of ['epoch','logout','navigation','station','actor'])test('obsolete '+kind+' does not restore',async()=>{
 const h=await setup();await h.open();if(kind==='epoch')h.api.epoch++;if(kind==='logout')h.api.tokens=null;if(kind==='navigation')h.navigate();if(kind==='station')h.user.stationId=4;if(kind==='actor')h.user.staffId=9;await h.back();assert.equal(h.html(),'readonly detail');assert.equal(h.reads(),1);assert.equal(h.writes(),0);
});
for(const [kind,mutate] of Object.entries({station:me=>me.stationId=4,actor:me=>me.staffId=9,role:me=>me.role='DELIVERY'}))test('fresh identity '+kind+' invalidates session',async()=>{
 const h=await setup();await h.open();h.me(mutate);await h.back();assert.equal(h.lost(),1);assert.equal(h.api.tokens,null);assert.equal(h.reads(),1);assert.equal(h.writes(),0);
});
test('login retry retains only the current username; fresh entry and stale failure cannot carry it',async()=>{
 const app=fs.readFileSync(dir+'app.js','utf8');const source=app.slice(app.indexOf('function login('),app.indexOf('function shell('));let markup='',form,shells=0,reject;
 const root={set innerHTML(value){markup=value;form={querySelector:()=>({}),values:{username:'alice',password:'secret'}};},querySelector:()=>form};
 const scope={root,api:{login:()=>Promise.reject(Error('denied'))},generation:0,user:null,view:'home',esc:s=>String(s).replace(/"/g,'&quot;'),FormData:class{constructor(f){this.f=f;}get(key){return this.f.values[key];}},shell:()=>shells++};
 vm.createContext(scope);vm.runInContext(source+'\nglobalThis.enter=login;',scope);scope.enter();await form.onsubmit({preventDefault(){},currentTarget:form});assert.match(markup,/value="alice"/);assert.doesNotMatch(markup,/value="secret"/);assert.equal(shells,0);
 scope.enter();assert.match(markup,/value=""/);scope.api.login=()=>new Promise((_,r)=>reject=r);const pending=form.onsubmit({preventDefault(){},currentTarget:form});scope.enter();reject(Error('late'));await pending;assert.match(markup,/value=""/);assert.doesNotMatch(markup,/late/);
 assert.match(app,/if\(!readOnly\) fulfillment/);
});
test('failed return fetch does not restore stale selections; explicit retry fetches again',async()=>{
 const h=await setup();await h.open();const get=h.api.get;h.api.get=async path=>{if(path.includes('/orders?'))throw Error('offline');return get(path);};
 await assert.rejects(h.back(),/offline/);assert.equal(h.html(),'readonly detail');assert.equal(h.writes(),0);h.api.get=get;await h.back();assert.equal((h.html().match(/ checked>/g)||[]).length,2);
});
test('late return response after navigating away is discarded',async()=>{
 const h=await setup();await h.open();const get=h.api.get;let release,started;const entered=new Promise(r=>started=r);
 h.api.get=async path=>{const result=await get(path);if(path.includes('/orders?')){started();await new Promise(r=>release=r);}return result;};
 const pending=h.back();await entered;h.navigate();release();await pending;assert.equal(h.html(),'readonly detail');assert.equal(h.writes(),0);
});
test('A then B cannot create reverse-order reads; source selections and submit stay frozen',async()=>{
 const h=await setup();let release;h.delayOpen(()=>new Promise(r=>release=r));
 const a=h.open('11');await h.open('12');assert.equal(h.opens(),1);assert.ok(h.controls.every(node=>node.disabled));
 h.select(['12']);await h.handler('#receivable-collect')({selected:['12']});assert.equal(h.writes(),0);
 release();await a;await h.back();assert.equal((h.html().match(/ checked>/g)||[]).length,2);
});
test('failed detail read unlocks source for changed intent and explicit retry',async()=>{
 const h=await setup();h.delayOpen(()=>Promise.reject(Error('offline')));await assert.rejects(h.open(),/offline/);
 assert.ok(h.controls.every(node=>!node.disabled));h.select(['12']);h.delayOpen(null);await h.open('12');await h.back();assert.match(h.html(),/value="12" checked/);assert.equal((h.html().match(/ checked>/g)||[]).length,1);
});
test('returning to ledger invalidates pending detail commit within same app route',async()=>{
 const h=await setup();let release;h.delayOpen(()=>new Promise(r=>release=r));const pending=h.open();await h.handler('#receivable-back')();const ledger=h.html();release();await pending;assert.equal(h.html(),ledger);assert.notEqual(h.html(),'readonly detail');
});
test('app detail checks report navigation predicate after GET before replacing screen',async()=>{
 const app=fs.readFileSync(dir+'app.js','utf8'),source=app.slice(app.indexOf('async function detail('),app.lastIndexOf('login();'));
 let resolve;const container={innerHTML:'source'};const scope={api:{get:()=>new Promise(r=>resolve=r)},encodeURIComponent};vm.createContext(scope);vm.runInContext(source+';globalThis.open=detail;',scope);
 const result=scope.open(11,()=>{}, {container,current:()=>true},{readOnly:true,canShow:()=>false});resolve({});await result;assert.equal(container.innerHTML,'source');
});
process.on('beforeExit',()=>console.log('MANAGER_RETURN_MOCK_COMPLETE'));
