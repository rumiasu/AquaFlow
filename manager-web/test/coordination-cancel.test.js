import test from 'node:test';
import assert from 'node:assert/strict';
import {coordination} from '../public/coordination.js';

test('PC cancellation buttons send only the request displayed on that row', async (t) => {
  const writes = [];
  let html = '', queue = 'station-delivering', approvals = {};
  let nodes = [];
  const button = (dataset) => ({dataset, isConnected:true, tagName:'BUTTON',
    disabled:false, addEventListener(_,fn){this.click=()=>fn({preventDefault(){}});}});
  const container = {
    get innerHTML(){return html;},
    set innerHTML(value){
      nodes.forEach(n=>{n.isConnected=false;}); html=value;
      nodes = [...value.matchAll(/data-queue="([^"]+)"|data-dispatch-action="([^"]+)"/g)]
        .map(([, q, a])=>q ? button({queue:q}) : button({dispatchAction:a}));
    },
    querySelectorAll(sel){ const key=sel==='[data-queue]'?'queue':sel==='[data-dispatch-action]'?'dispatchAction':''; return nodes.filter(n=>key in n.dataset); },
    querySelector(){return null;}
  };
  globalThis.confirm = () => true;
  t.after(() => { delete globalThis.confirm; });
  const api = { tokens:true, async get(path){queue=path.split('/').at(-1);return queue==='pending-approvals'?approvals:[];},
    async command(...args){writes.push(args);} };
  await coordination({api,user:{stationId:1},current:()=>true,container,openOrder(){}});
  const show = () => nodes.find(n=>n.dataset.queue==='pending-approvals').click();
  approvals = {customer:[{id:41}],station:[{id:42,transferPendingSubKind:'CANCEL_REQUEST',transferPendingRequestId:9}]};
  await show();
  assert(!html.includes('0:approve'));
  assert.match(html, /#9/);
  const old = nodes.find(n=>n.dataset.dispatchAction==='1:approve');
  approvals = {customer:[{id:41,transferPendingRequestId:27}],station:[{id:42,transferPendingSubKind:'CANCEL_REQUEST',transferPendingRequestId:10}]};
  await show();
  await old.click();
  assert.deepEqual(writes,[]);
  await nodes.find(n=>n.dataset.dispatchAction==='0:approve').click();
  await nodes.find(n=>n.dataset.dispatchAction==='1:reject').click();
  assert.deepEqual(writes,[
    ['/api/delivery/orders/cancel-request/41/approve','POST',{requestId:27}],
    ['/api/delivery/orders/cancel-request/42/reject','POST',{requestId:10}]
  ]);
});
