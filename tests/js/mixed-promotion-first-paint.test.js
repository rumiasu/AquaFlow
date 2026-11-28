const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { loadPage, createWx, createApp, ROOT } = require('./harness')
const { parseWxml, validateConditionalSiblings } = require('./wxml-tree')
const route = 'miniapp-delivery/pages/station-mgmt/promotion-groups/'
const click = dataset => ({ currentTarget: { dataset } })
const p = id => ({ id, name: '水品 ' + id, spec: '1L', selected: true, category: 2,
  enabled: 1, status: 1, promotionGroupId: 'group', regularPrice: 10 })
const group = { id: 'group', name: '周末混购', category: 2,
  members: [1, 2].map(productId => ({ productId, promotionTiers: [{ minQty: 2, unitPrice: 8 }] })) }
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { resolve, promise } }
async function main() {
  const first = deferred(), second = deferred(), paths = []
  const app = createApp({ _loginGeneration: 3, globalData: { isLogin: true, userInfo: {
    stationId: 4, staffId: 8, role: 'STATION_MANAGER' } } })
  const page = loadPage(route + 'index.js', { app, wx: createWx(), stubs: { 'utils/request': {
    get: url => { paths.push(url); return url.endsWith('promotion-groups') ? first.promise : second.promise },
    put: () => { throw new Error('No writes expected') }
  } } })
  page.onLoad({}); const pending = page.onShow()
  page.load()
  assert.equal(paths.length, 2, 'overlapping onShow/load must not duplicate requests')
  first.resolve({ code: 0, data: [group] })
  await Promise.resolve()
  assert.deepEqual(page.data.provisionalGroups, [{ id: 'group', name: '周末混购', category: 2, memberCount: 2 }])
  assert.equal(page.data.loading, true)
  page.onEdit(click({ id: 'group' })); page.onNew(click({ category: 2 }))
  assert.equal(page.data.draft, null, 'partial reads must remain read-only')
  second.resolve({ code: 0, data: [p(1), p(2)] })
  await pending
  assert.equal(page.data.loading, false)
  assert.equal(page.data.provisionalGroups, null)
  assert.equal(page.data.catalog, undefined, 'large catalog stays on the logic side')
  assert.deepEqual(page.data.groups[0].posters.map(x => x.id), [1, 2])
  page.onEdit(click({ id: 'group' }))
  assert.equal(page.data.picking, false); assert.equal(page.data.selected.length, 2)
  page.onTogglePicker(); assert.equal(page.data.picking, true)
  page.onTogglePicker(); assert.equal(page.data.picking, false)
  assert.deepEqual(page.data.draft.tiers[0].prices, { '1': '8', '2': '8' })
  validateConditionalSiblings(parseWxml(fs.readFileSync(path.join(ROOT,route,'index.wxml'),'utf8')))
  console.log('PASS: activity summary before slow catalog; no premature edits; single request pair; compact editor preserves prices')
  console.log('AQUAFLOW_SUITE_OK 1')
}
main().catch(e => { console.error(e); process.exitCode = 1 })

