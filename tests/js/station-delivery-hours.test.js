const assert = require('node:assert/strict')
const { test, after } = require('node:test')
const { loadPage, createWx, createApp } = require('./harness')

after(() => console.log('AQUAFLOW_SUITE_OK 15'))

const original = { opensAt: '08:00', closesAt: '17:00', openMinutes: 60, closedMinutes: 120 }
const edit = (page, field, value) => page.onHoursChange({ currentTarget: { dataset: { field } }, detail: { value } })

function setup(write, read = async () => ({
  data: { operatingStatus: 1, statusText: '正常运营', deliveryHours: original }
})) {
  const app = createApp({ canAccessStationBusiness: () => true })
  const page = loadPage('miniapp-delivery/pages/station-mgmt/station-status/index.js', {
    app, wx: createWx(), stubs: { 'api/station-mgmt': {
      getStationStatus: read,
      updateStationDeliveryHours: write,
      getNotices: async () => ({ data: [] })
    } }
  })
  return { page, app }
}

test('hours are loaded from the station and save separately from the status draft', async () => {
  const { page } = setup(async data => ({ data }))
  await page.loadStatus()
  page.onNoteInput({ detail: { value: '休息公告草稿' } })
  edit(page, 'openMinutes', '45')
  edit(page, 'closesAt', '01:00')
  assert.equal(page.data.hoursSaved.openMinutes, 60)
  assert.equal(page.hoursDraftDirty(), true)
  await page.onSaveHours()
  assert.deepEqual(page.data.hoursSaved, { ...original, openMinutes: 45, closesAt: '01:00' })
  assert.equal(page.hoursDraftDirty(), false)
  assert.equal(page.data.noteInput, '休息公告草稿')
})

test('failed save keeps the draft and the last confirmed settings', async () => {
  const { page } = setup(async () => { throw new Error('暂时无法连接') })
  await page.loadStatus()
  edit(page, 'closedMinutes', '95')
  await page.onSaveHours()
  assert.equal(page.data.hoursError, '暂时无法连接')
  assert.equal(page.data.hoursDraft.closedMinutes, 95)
  assert.equal(page.data.hoursSaved.closedMinutes, 120)
  assert.equal(page.data.hoursSaving, false)
})

test('late save readback from another login cannot update this page', async () => {
  let resolve
  const { page, app } = setup(() => new Promise(done => { resolve = done }))
  await page.loadStatus()
  edit(page, 'closedMinutes', '180')
  const saving = page.onSaveHours()
  app._loginGeneration = 1
  resolve({ data: { ...original, closedMinutes: 180 } })
  await saving
  assert.equal(page.data.hoursSaved.closedMinutes, 120)
})

test('changing the unit preserves exact minutes and editing hours saves minute precision', async () => {
  const { page } = setup(async data => ({ data }))
  const changeUnit = value => page.onHoursUnitChange({ currentTarget: { dataset: { field: 'closedMinutes' } }, detail: { value } })
  await page.loadStatus()
  changeUnit(1)
  assert.equal(page.data.hoursInput.closedMinutes, '2')
  assert.equal(page.data.hoursDirty, false)
  edit(page, 'closedMinutes', '1.25')
  changeUnit(0)
  assert.equal(page.data.hoursInput.closedMinutes, '75')
  edit(page, 'closedMinutes', '95')
  changeUnit(1)
  changeUnit(0)
  assert.equal(page.data.hoursDraft.closedMinutes, 95)
  await page.onSaveHours()
  assert.equal(page.data.hoursSaved.closedMinutes, 95)
})

const base={ opensAt:'08:00',closesAt:'20:00',openMinutes:120,closedMinutes:90 }
const view=(op,hours=base)=>({operatingStatus:op,hardStatus:1,statusText:op===3?'待上线':'营业中',note:'',deliveryHours:hours});
const ok=data=>({code:0,data});
const ev=(field,value)=>({currentTarget:{dataset:{field}},detail:{value}});
async function setupOpening(opts={}) {
  const wx=createWx(); const calls={status:[],hours:[],nav:[]}; const op=opts.op??3;
  const app=createApp({globalData:{userInfo:{role:'STATION_MANAGER',staffId:3,stationId:7}}});
  const p=loadPage('miniapp-delivery/pages/station-mgmt/station-status/index.js',{wx,app,stubs:{'api/station-mgmt':{
    getStationStatus:async()=>opts.readStatus ? opts.readStatus() : ok(view(op,opts.hours??base)),
    updateStationStatus:async (...args)=>{calls.status.push(args);return opts.saveStatus?opts.saveStatus():ok(view(1))},
    updateStationDeliveryHours:async input=>{calls.hours.push(input);return opts.saveHours?opts.saveHours(input):ok(input)}
  }}});
  p.onSettingsSection=e=>calls.nav.push(e.currentTarget.dataset.target);
  await p.loadStatus();
  if(op===3) p.onPickStatus({currentTarget:{dataset:{value:1}}})
  return {p,wx,calls};
}
test('pending launch guides to hours without sending either write; confirmed hours still need a second explicit launch tap',async()=>{
  const {p,wx,calls}=await setupOpening();
  p.onHoursChange(ev('opensAt','09:30'));
  await p.onSaveStatus();
  assert.deepEqual(calls.nav,['status-hours']);assert.equal(calls.status.length,0);assert.equal(calls.hours.length,0);
  assert.ok(wx.__calls.toast.some(v=>v.title.includes('先保存')));
  await p.onSaveHours();
  assert.equal(calls.hours[0].opensAt,'09:30');assert.equal(p.data.hoursDirty,false);assert.equal(calls.status.length,0);
  await p.onSaveStatus();
  assert.deepEqual(calls.status,[[1,'']]);
});
test('invalid duration is retained and blocks launch and invalid hours save',async()=>{
  const {p,calls}=await setupOpening();
  p.onHoursChange(ev('openMinutes','0'));
  await p.onSaveStatus(); await p.onSaveHours();
  assert.equal(calls.status.length,0);assert.equal(calls.hours.length,0);assert.ok(p.data.hoursError.includes('1440'));
  assert.equal(p.data.hoursInput.openMinutes,'0');assert.equal(p.data.hoursDirty,true);
});
test('hours write in flight prevents status write even after an additional tap',async()=>{
  let finish;
  const {p,wx,calls}=await setupOpening({saveHours: input=>new Promise(resolve=>{finish=()=>resolve(ok(input))})});
  p.onHoursChange(ev('closedMinutes','105'));
  const hours=p.onSaveHours(); assert.equal(p.data.hoursSaving,true);
  await p.onSaveStatus();
  assert.equal(calls.status.length,0);assert.ok(wx.__calls.toast.some(v=>v.title.includes('等营业时间')));
  finish();await hours;
  assert.equal(calls.status.length,0);assert.equal(p.data.hoursSaving,false);
  await p.onSaveStatus();assert.equal(calls.status.length,1);
});
test('timeout, explicit error receipt, or mismatched readback keep draft and launch cannot proceed',async()=>{
  for(const saveHours of [async()=>{throw Error('timeout')},async input=>({code:-1,data:input,message:'error'}),async input=>ok({...input,openMinutes:121})]){
    const {p,calls}=await setupOpening({saveHours});
    p.onHoursChange(ev('openMinutes','145'));
    await p.onSaveHours();await p.onSaveStatus();
    assert.equal(getOpenMinutes(p),145);assert.equal(p.data.hoursSaved.openMinutes,120);
    assert.ok(p.data.hoursError);assert.equal(calls.status.length,0);assert.equal(calls.hours.length,1);
  }
});
const getOpenMinutes=p=>p.data.hoursDraft.openMinutes;
test('no draft launches directly; operating station can still save ordinary status with dirty hours',async()=>{
  const pending=await setupOpening();await pending.p.onSaveStatus();assert.equal(pending.calls.status.length,1);assert.equal(pending.calls.nav.length,0);
  const active=await setupOpening({op:1});
  active.p.onHoursChange(ev('opensAt','09:00'));active.p.onNoteInput({detail:{value:'说明'}});
  await active.p.onSaveStatus();
  assert.deepEqual(active.calls.status,[[1,'说明']]);assert.equal(active.calls.nav.length,0);assert.equal(active.p.data.hoursDirty,true);
});
test('a pending launch already in flight does not accept a late duration edit or second hours write',async()=>{
  let finish;
  const {p,calls}=await setupOpening({saveStatus:()=>new Promise(resolve=>{finish=()=>resolve(ok(view(1)))})});
  const f=p.onSaveStatus();assert.equal(p.data.saving,true);
  p.onHoursChange(ev('openMinutes','145'));await p.onSaveHours();
  assert.equal(getOpenMinutes(p),120);assert.equal(calls.hours.length,0);
  finish();await f;assert.equal(calls.status.length,1);
});

test('unknown hours write stays blocked after manual reset; only a verified re-read restores launch', async () => {
  let read = view(3)
  const {p:page,wx,calls}=await setupOpening({readStatus:async()=>ok(read),saveHours:async()=>{throw Error('timeout')}})
  edit(page,'opensAt','09:30')
  await page.onSaveHours()
  edit(page,'opensAt',base.opensAt)
  assert.equal(page.hoursDraftDirty(),false)
  await page.onSaveStatus()
  assert.equal(calls.status.length,0)
  assert.ok(wx.__calls.toast.some(v=>v.title.includes('重新核对')))
  read=view(3,{...base,openMinutes:null})
  await page.onReviewHours()
  assert.equal(page.data.hoursResultUnknown,true)
  await page.onSaveStatus()
  assert.equal(calls.status.length,0)
  read=view(3,{...base,opensAt:'09:30'})
  await page.onReviewHours()
  assert.equal(page.data.hoursResultUnknown,false)
  assert.equal(page.data.hoursSaved.opensAt,'09:30')
  assert.equal(page.data.hoursDraft.opensAt,'09:30')
  assert.equal(page.data.picked,1)
  assert.equal(calls.status.length,0)
  await page.onSaveStatus()
  assert.equal(calls.status.length,1)
})
test('known rejection does not create unknown state, but also cannot clear an earlier unknown write', async () => {
  const rejection = Object.assign(Error('rejected'),{businessRejected:true})
  const a=await setupOpening({saveHours:async()=>{throw rejection}})
  edit(a.p,'opensAt','09:30');await a.p.onSaveHours()
  edit(a.p,'opensAt',base.opensAt)
  assert.equal(a.p.data.hoursResultUnknown,false)
  await a.p.onSaveStatus()
  assert.equal(a.calls.status.length,1)
  let tries=0
  const b=await setupOpening({saveHours:async()=>{if(++tries===1)throw Error('timeout');throw rejection}})
  edit(b.p,'opensAt','09:30');await b.p.onSaveHours();await b.p.onSaveHours()
  edit(b.p,'opensAt',base.opensAt)
  assert.equal(b.p.data.hoursResultUnknown,true)
  await b.p.onSaveStatus()
  assert.equal(b.calls.status.length,0)
})
test('a confirmed hours retry wins over an older generic refresh and does not auto-launch', async () => {
  let callsToRead=0, completeRead, completeSave, attempts=0
  const {p:page,calls}=await setupOpening({
    readStatus:()=>++callsToRead===1 ? ok(view(3)) : new Promise(done=>{completeRead=()=>done(ok(view(3)))}),
    saveHours:input=>{if(++attempts===1)throw Error('timeout');return new Promise(done=>{completeSave=()=>done(ok(input))})}
  })
  edit(page,'opensAt','09:30')
  await page.onSaveHours()
  const retry=page.onSaveHours()
  const refresh=page.loadStatus()
  completeSave();await retry
  completeRead();await refresh
  assert.equal(page.data.hoursResultUnknown,false)
  assert.equal(page.data.hoursSaved.opensAt,'09:30')
  assert.equal(page.data.hoursDraft.opensAt,'09:30')
  assert.equal(calls.status.length,0)
})
test('an explicit read-back preserves a separately edited hours draft and still requires it to be saved', async () => {
  let read=view(3), finish
  const {p:page,calls}=await setupOpening({
    readStatus:()=>typeof read==='function' ? read() : ok(read),saveHours:async()=>{throw Error('timeout')}
  })
  edit(page,'opensAt','09:30');await page.onSaveHours()
  edit(page,'opensAt','10:00')
  read=()=>new Promise(done=>{finish=()=>done(ok(view(3,{...base,opensAt:'09:30'})))})
  const verify=page.onReviewHours()
  await page.onSaveStatus();await page.onSaveHours()
  assert.equal(calls.status.length,0);assert.equal(calls.hours.length,1)
  finish();await verify
  assert.equal(page.data.hoursSaved.opensAt,'09:30')
  assert.equal(page.data.hoursDraft.opensAt,'10:00')
  assert.equal(page.data.hoursDirty,true)
  await page.onSaveStatus()
  assert.equal(calls.status.length,0)
})
test('ordinary operating status remains saveable while an hours result is unknown', async () => {
  const {p:page,calls}=await setupOpening({op:1,saveHours:async()=>{throw Error('timeout')}})
  edit(page,'closedMinutes','95');await page.onSaveHours()
  assert.equal(page.data.hoursResultUnknown,true)
  await page.onSaveStatus()
  assert.equal(calls.status.length,1)
})
