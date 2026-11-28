const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const {fixture}=require('./extreme-product-save.test')
const {ROOT}=require('./harness')
const {parseWxml,renderElements,validateConditionalSiblings}=require('./wxml-tree')
const root=process.env.AQUAFLOW_REPO||ROOT
const tree=parseWxml(fs.readFileSync(path.join(root,'miniapp-delivery/pages/station-mgmt/products/index.wxml'),'utf8'))
validateConditionalSiblings(tree)
const t=fixture(),p=t.page
const l={id:1,name:'Plain',selected:true,category:2,enabled:1,status:1,price:20,effectivePrice:20,promotionTiers:[],bundleLabels:[],pricingConfirmed:1}
const rows=[l,{...l,id:2,name:'Active',promotionActive:true,bundleLabels:['3件'],promotionTiers:[{minQty:3,unitPrice:18}]},{...l,id:3,enabled:0},{...l,id:4,status:2},{...l,id:5,category:3}]
p.setData({list:rows,viewList:rows,loading:false})
const nodes=renderElements(tree,p.data,{includeText:true})
const chips=nodes.filter(n=>n.className.includes('inventory-promo-chip'))
assert.equal(chips.length,3)
assert.deepEqual(chips.map(n=>n.text),['设促销 ›','多买优惠 ›','售价/促销 ›'])
assert.equal(chips.filter(n=>n.className.includes('is-active')).length,1)
const chip=chips[0];p[chip.attrs.catchtap]({currentTarget:{dataset:{id:1}}})
assert.equal(p.data.quickPrice.id,1)
assert.equal(p.data.quickPrice.promoAvailable,true)
p.closeQuickPrice()
const nav=[]
t.wx.navigateTo=opts=>{nav.push(opts.url);opts.fail({errMsg:'synthetic route unavailable'});opts.complete()}
const global=nodes.find(n=>n.className.includes('inventory-promotions-button'))
p[global.attrs.bindtap]({currentTarget:{dataset:{}}})
assert.deepEqual(nav,['/pages/station-mgmt/promotion-groups/index'])
assert.equal(p._groupNavPending,false)
assert.equal(t.calls.filter(c=>['create','edit','setting'].includes(c[0])).length,0)
console.log('PASS: per-item promotion labels and bounds, correct editor, mixed promotion path, failed navigation unlocks, no writes')
console.log('AQUAFLOW_SUITE_OK 1')
