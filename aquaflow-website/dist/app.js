const menu=document.querySelector('.menu'),nav=document.querySelector('.navlinks');menu?.addEventListener('click',()=>{const open=menu.getAttribute('aria-expanded')!=='true';menu.setAttribute('aria-expanded',String(open));nav.classList.toggle('open',open);menu.textContent=open?'收起':'菜单'});document.addEventListener('keydown',e=>{if(e.key==='Escape'&&menu?.getAttribute('aria-expanded')==='true'){menu.click();menu.focus()}});
const bottle='<svg class="bottle" viewBox="0 0 32 52" aria-hidden="true"><path d="M12 2h8v7l7 5v33a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V14l7-5V2Z"/><path d="M5 19h22M5 25h22M5 38h22M5 44h22" fill="none"/></svg>';
const row=(t,s,b='')=>`<div class="ui-row">${bottle}<span class="lines"><b>${t}</b><small>${s}</small></span>${b?`<span class="badge">${b}</span>`:''}</div>`;
const demos={customer:[['选择水站','先选水站，再看该站商品。','附近水站',row('示例水站 A','附近 · 商品由水站提供','查看')+row('示例水站 B','附近 · 商品由水站提供','查看')],['选择商品','确认商品、数量和送水地址。','选择商品',row('桶装饮用水','示例商品 · 2 桶','已选择')+'<div class="metric" style="margin-top:15px">送水地址<b style="font-size:14px">示例小区 1 号楼</b></div>'],['查看订单','查看订单状态与本次送水信息。','我的订单',row('本次订水','示例订单','配送中')+row('上次订水','示例订单','已送达')]],delivery:[['查看任务','从待配送订单开始安排送水。','配送任务',row('桶装饮用水 × 2','示例小区 1 号楼','待配送')+row('桶装饮用水 × 1','示例小区 2 号楼','配送中')],['查看收货信息','地址、电话和订单内容集中查看。','订单详情','<div class="metric">送水地址<b style="font-size:14px">示例小区 1 号楼</b></div>'+row('桶装饮用水 × 2','联系人：示例顾客','待送达')],['登记送达与回桶','把本次送达和空桶回收记清楚。','送达登记',row('送水数量','本次配送','2 桶')+row('回收空桶','本次登记','2 桶')+'<div class="metric" style="margin-top:15px">示例状态<b style="font-size:16px">已登记送达</b></div>']],manager:[['处理待办','先处理待配送、待收款等事项。','站长工作台',row('待配送','查看待处理订单','12 单')+row('待收款','查看待核对款项','3 笔')],['查看订单与收款','查同一笔订单，分清金额与待收。','订单记录',row('桶装饮用水 × 2','示例订单','已送达')+'<div class="metrics" style="margin-top:15px"><div class="metric">订单金额<b>—</b></div><div class="metric">现场待收<b>—</b></div></div>'],['查看经营情况','从汇总数据进入需要关注的部分。','经营数据','<div class="metrics"><div class="metric">销售收入<b>—</b></div><div class="metric">销售净利<b>—</b></div></div>'+row('订单记录','按需查看明细','查看')]]};
let role='customer',step=0;const phone=document.querySelector('#demo-phone'),steps=document.querySelector('#demo-steps');
function render(){if(!phone)return;const data=demos[role],d=data[step];phone.innerHTML=`<div class="phone"><div class="phone-top">${d[2]}</div><div class="phone-body" aria-live="polite">${d[3]}</div><div class="phone-bottom"><b>功能示意</b><span>AquaFlow</span></div></div>`;steps.innerHTML=data.map((v,i)=>`<button class="step ${i===step?'active':''}" data-step="${i}" aria-pressed="${i===step}"><span class="step-num">0${i+1}</span><span><b>${v[0]}</b><p>${v[1]}</p></span></button>`).join('');steps.querySelectorAll('[data-step]').forEach(b=>b.onclick=()=>{step=Number(b.dataset.step);render();steps.querySelector(`[data-step="${step}"]`).focus()})}
const tabs = [...document.querySelectorAll('[data-role]')];
const panel = document.querySelector('#demo-panel');
function selectRole(tab) {
  role = tab.dataset.role;
  step = 0;
  for (const option of tabs) {
    const selected = option === tab;
    option.classList.toggle('selected', selected);
    option.setAttribute('aria-selected', String(selected));
    option.tabIndex = selected ? 0 : -1;
  }
  panel.setAttribute('aria-labelledby', tab.id);
  render();
}
tabs.forEach((tab,index) => {
  tab.addEventListener('click', () => selectRole(tab));
  tab.addEventListener('keydown', event => {
    const next = {ArrowLeft:(index + tabs.length - 1) % tabs.length, ArrowRight:(index + 1) % tabs.length, Home:0, End:tabs.length - 1}[event.key];
    if (next === undefined) return;
    event.preventDefault();
    selectRole(tabs[next]);
    tabs[next].focus();
  });
});
render();
