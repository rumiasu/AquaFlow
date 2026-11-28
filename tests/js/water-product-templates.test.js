'use strict'
const assert = require('assert'), fs = require('fs'), path = require('path')
const { loadPage, createWx, createApp, armWatchdog, ROOT } = require('./harness')
const { parseWxml, renderElements } = require('./wxml-tree')
const { WATER_PRODUCT_TEMPLATES: templates, TEMPLATE_IMAGE, templatesWithImages, matchingCatalogProducts } = require('../../miniapp-delivery/utils/water-product-templates')
const done = armWatchdog(), tests = [], test = (name, run) => tests.push({ name, run })
const event = id => ({ currentTarget: { dataset: { id } } })
function fixture(list = []) {
  const wx = createWx(), calls = [], state = {}, app = createApp({ globalData: { isLogin: true,
    userInfo: { staffId: 1, stationId: 11, role: 'STATION_MANAGER' } } })
  const api = {
    getCatalog: async () => ({ code: 0, data: list }), getMySubmissions: async () => ({ code: 0, data: [] }),
    getPresetImages: async () => state.getPresets ? state.getPresets() : ({ code: 0, data: state.presets || [] }),
    createMyProduct: async payload => { if (state.create) return state.create(payload); calls.push(['create', payload]); return { code: 0, data: 91 } },
    updateMyProduct: async (id, payload) => { calls.push(['update', id, payload]); return { code: 0 } },
    updateCatalogSetting: async (id, payload) => { calls.push(['setting', id, payload]); return { code: 0 } },
    inboundProducts: async (id, payload) => { calls.push(['inbound', id, payload]); return { code: 0 } },
    setCatalogStock: async (id, quantity) => { calls.push(['stock', id, quantity]); return { code: 0 } },
    selectCatalogProduct: async (id, payload) => { calls.push(['select', id, payload]); list.find(row => row.id === id).selected = true; return { code: 0 } }
  }
  let draftSerial = 0
  const page = loadPage('miniapp-delivery/pages/station-mgmt/products/index.js', { wx, app, stubs: {
    'config/api': { API: { GENERAL_UPLOAD: '/api/common/upload' }, getTransportConfig: () => ({ mode: 'cloudContainer', env: 'synthetic-env', service: 'synthetic-service' }) },
    'api/station-mgmt': api, 'api/business-rules': { recordLoss: async (id, payload) => { calls.push(['loss', id, payload]); return { data: { affectedOrders: [] } } } },
    'utils/upload-recovery-page': { wrapUploadRecovery: page => page },
    'utils/upload': {
      uploadDraft: (intent, fresh) => { if (fresh) draftSerial++; return 'synthetic-draft-' + draftSerial },
      chooseImages: options => { state.choose = options }, isUploadSessionCurrent: () => true,
      upload: async () => { calls.push(['upload']); return { code: 0, data: '/synthetic-photo', objectName: 'public/common/synthetic-photo.png' } }
    },
    'utils/request': { get: async () => ({ code: 0, data: [] }) }
  } })
  // Model native setData dotted paths; the shared lightweight harness only shallow-merges.
  page.setData = function (patch, callback) {
    for (const [key, value] of Object.entries(patch)) {
      const keys = key.split('.'); let target = this.data
      for (const part of keys.slice(0, -1)) target = target[part]
      target[keys.at(-1)] = value
    }
    if (callback) callback()
  }
  page.setData({ list }); page.loadPkgRows = async () => {}
  return { page, wx, calls, app, api, state }
}
const validBusiness = page => page.setData({ 'editForm.spec': 'SYNTH 已核实净容量', 'editForm.price': '12.50', 'editForm.deposit': '50', 'editForm.quantity': '0' })
const catalog = (extra = {}) => ({ id: 17, name: templates[0].name, brand: '普利思', spec: '18.5L', category: 1,
  status: 1, selected: false, ownerStationId: null, displayName: templates[0].name, ...extra })

test('three evidence-backed water types carry identity data and no commercial defaults', () => {
  assert.strictEqual(templates.length, 3)
  assert.deepStrictEqual(templates.map(row => row.waterType), ['饮用纯净水', '饮用天然泉水', '饮用天然矿泉水'])
  for (const item of templates) {
    assert.strictEqual(item.brand, '普利思'); assert.strictEqual(item.spec, '16.8L'); assert.strictEqual(item.unit, '桶')
    assert(item.sourceUrl.startsWith('https://www.pulisi.com/product/'))
    for (const key of ['price', 'deposit', 'quantity', 'enabled', 'ticketPrice']) assert(!Object.hasOwn(item, key))
  }
})
for (const template of templates) test(template.id + ': choosing pre-fills an editable draft without writes or uploads', () => {
  const t = fixture(); t.page.onUseWaterTemplate(event(template.id))
  const form = t.page.data.editForm
  assert.strictEqual(form.name, template.name); assert.strictEqual(form.brand, template.brand)
  assert.strictEqual(form.spec, '16.8L'); assert.strictEqual(form.imageUrl, TEMPLATE_IMAGE)
  for (const key of ['price', 'deposit', 'quantity']) assert.strictEqual(form[key], '')
  assert.strictEqual(form.enabled, false); assert.strictEqual(form.ticketEnabled, false)
  assert.strictEqual(t.calls.length, 0); assert.strictEqual(t.page.data.showEdit, true)
})
test('edited identity/spec and confirmed zero stock save through existing station API, off shelf', async () => {
  const t = fixture(); t.page.onUseWaterTemplate(event(templates[0].id)); validBusiness(t.page)
  t.page.onEditFieldInput({ currentTarget: { dataset: { field: 'spec' } }, detail: { value: '按实物核对的规格' } })
  t.page.onEditFieldInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '本站核实名称' } })
  await t.page.onSaveEdit()
  assert.strictEqual(t.calls.length, 1, JSON.stringify({ form: t.page.data.editForm, toasts: t.wx.__calls.toast })); const payload = t.calls[0][1]
  assert.strictEqual(payload.spec, '按实物核对的规格'); assert.strictEqual(payload.name, '本站核实名称')
  assert.strictEqual(payload.imageUrl, TEMPLATE_IMAGE); assert.strictEqual(payload.quantity, 0)
  assert.strictEqual(payload.price, 12.5); assert.strictEqual(payload.deposit, 50)
  assert.strictEqual(payload.enabled, 0); assert.strictEqual(payload.ticketEnabled, 0)
  assert(payload.description.includes('以实物标签为准')); assert(!('stationId' in payload))
})
for (const [field, value] of [['price', ''], ['price', '0'], ['price', '-1'], ['price', '12junk'],
  ['deposit', ''], ['deposit', '0'], ['quantity', ''], ['quantity', '-1'], ['quantity', '1.5'], ['spec', ''], ['spec', ' ']]) {
  test('template save rejects unconfirmed or malformed ' + field + '=' + value, async () => {
    const t = fixture(); t.page.onUseWaterTemplate(event(templates[0].id)); validBusiness(t.page)
    t.page.setData({ ['editForm.' + field]: value }); await t.page.onSaveEdit()
    assert.strictEqual(t.calls.length, 0); assert.equal(t.page.data.addFieldError.field, field); assert(t.page.data.addFieldError.message); assert.strictEqual(t.page.data.showEdit, true)
  })
}
test('a selected 18.5L public SKU is separate from the 16.8L template', () => {
  const t = fixture([catalog({ selected: true })]); t.page.onUseWaterTemplate(event(templates[0].id))
  assert.strictEqual(t.page.data.showEdit, true); assert.strictEqual(t.page.data.editForm.spec, '16.8L')
  assert.strictEqual(t.calls.length, 0)
})
test('a different capacity creates an editable draft without selecting the public SKU', async () => {
  const t = fixture([catalog()]); await t.page.onUseWaterTemplate(event(templates[0].id))
  assert.deepStrictEqual(t.calls, []); assert.strictEqual(t.page.data.showEdit, true)
  assert.strictEqual(t.page.data.editForm.spec, '16.8L'); assert.strictEqual(t.page.data.editForm.enabled, false)
})
test('even with an exact public SKU, explicit edit opens a station draft with editable capacity', () => {
  const t = fixture([catalog({ spec: '16.8L' })]); t.page.onEditWaterTemplate(event(templates[0].id))
  assert.strictEqual(t.calls.length, 0); assert.strictEqual(t.page.data.showEdit, true)
  t.page.onEditFieldInput({ currentTarget: { dataset: { field: 'spec' } }, detail: { value: '实物新规格' } })
  assert.strictEqual(t.page.data.editForm.spec, '实物新规格'); assert.strictEqual(t.page.data.editForm.price, '')
})
test('different capacity, water type, owner, status or category never guesses a public SKU match', () => {
  for (const extra of [{ spec: '18.9L' }, { name: templates[1].name }, { brand: '其它品牌' },
    { ownerStationId: 11 }, { status: 0 }, { category: 2 }]) {
    assert.deepStrictEqual(matchingCatalogProducts({ ...templates[0], spec: '18.5L' }, [catalog(extra)]), [])
    const t = fixture([catalog(extra)]); t.page.onUseWaterTemplate(event(templates[0].id))
    assert.strictEqual(t.page.data.showEdit, true); assert.strictEqual(t.calls.length, 0)
  }
})
test('public duplicates of another capacity do not select the wrong SKU', () => {
  const t = fixture([catalog(), catalog({ id: 18 })]); t.page.onUseWaterTemplate(event(templates[0].id))
  assert.strictEqual(t.page.data.showEdit, true); assert.strictEqual(t.calls.length, 0)
  assert.strictEqual(t.page.data.editForm.spec, '16.8L')
})

test('brand photo preview and persistent object key survive template creation separately', async () => {
  const t = fixture(), objectName = 'catalog/synthetic-original.png', path = 'https://images.example.test/photo.png?synthetic=1'
  t.state.presets = [{ key: templates[0].imagePresetKey, objectName, path }]
  await t.page.loadWaterTemplateImages(); t.page.onUseWaterTemplate(event(templates[0].id))
  assert.strictEqual(t.page.data.editForm.imageUrl, path)
  assert.strictEqual(t.page.data.editForm.imageObjectName, objectName)
  assert.strictEqual(t.page.data.editForm.spec, '16.8L')
  validBusiness(t.page); await t.page.onSaveEdit()
  assert.strictEqual(t.calls.length, 1); assert.strictEqual(t.calls[0][1].imageObjectName, objectName)
  assert.strictEqual(t.calls[0][1].enabled, 0)
})
const verifiedPulisiPhotos = [
  ['catalog-sample-20261023-pulisi-purified-87bf702c165d.png', 'https://www.pulisi.com/data/upload/image/20201207/1607307675540169.png', 'pulisi-mineral.webp'],
  ['catalog-sample-20261023-pulisi-spring-f576447ab103.png', 'https://www.pulisi.com/data/upload/image/20200928/1601258020255537.png', 'pulisi-spring.webp'],
  ['catalog-sample-20261023-pulisi-mineral-cef12b0ef29a.png', 'https://www.pulisi.com/data/upload/image/20200928/1601257945414406.png', 'pulisi-pure.webp']
]
for (const [index, [objectName, photo, legacyFile]] of verifiedPulisiPhotos.entries()) {
  test(templates[index].id + ': station, curated template and legacy draft keep their respective image sources', async () => {
    const t = fixture([catalog({ id: index + 4, name: templates[index].name, spec: '16.8L', imageUrl: photo, imageObjectName: objectName })])
    t.page.setData({ tab: 'all' }); await t.page.loadData()
    const tree = parseWxml(fs.readFileSync(path.join(ROOT, 'miniapp-delivery/pages/station-mgmt/products/index.wxml'), 'utf8'))
    const rendered = renderElements(tree, { ...t.page.data, uploadRecoveryCases: [] }, { includeText: true })
    assert.strictEqual(t.page.data.viewList[0].imageUrl, photo)
    // WXML投影保留属性绑定原文；同时钉住目录状态与可见图片节点，不当作原生图片加载。
    assert(rendered.some(row => row.tag === 'image' && row.attrs.src === '{{catalogDisplaySources[item.thumbUrl] || item.thumbUrl}}' && row.attrs.mode === 'aspectFit'))
    const product = t.page.data.directory.visible.find(row => row.productId === index + 4)
    assert.equal(product.imageUrl, require('../../miniapp-delivery/utils/archive-product-presets').find(row => row.id === templates[index].id).imageUrl)
    assert(!rendered.some(row => row.text === '暂无图片'))
    t.state.presets = [{ key: templates[index].imagePresetKey, objectName, path: photo }]
    await t.page.loadWaterTemplateImages(); t.page.onEditWaterTemplate(event(templates[index].id))
    assert.strictEqual(t.page.data.editForm.imageUrl, photo)
    validBusiness(t.page); await t.page.onSaveEdit()
    assert.strictEqual(t.calls.length, 1); assert.strictEqual(t.calls[0][1].imageObjectName, objectName)
    assert.strictEqual(t.calls[0][1].imageUrl, photo)
  })
  test(templates[index].id + ': both packages retain the identical valid legacy brand asset', () => {
    const a = fs.readFileSync(path.join(ROOT, 'miniapp-user/assets/product', legacyFile))
    const b = fs.readFileSync(path.join(ROOT, 'miniapp-delivery/assets/product', legacyFile))
    assert(a.equals(b)); assert.strictEqual(a.toString('ascii', 0, 4), 'RIFF')
    assert.strictEqual(a.toString('ascii', 8, 12), 'WEBP')
  })
}
test('a same-name station custom product keeps its own missing image instead of borrowing the public template', async () => {
  const t = fixture([catalog({ ownerStationId: 11, selected: true, imageUrl: null, imageObjectName: null })])
  t.state.presets = [{ key: templates[0].imagePresetKey, objectName: verifiedPulisiPhotos[0][0], path: verifiedPulisiPhotos[0][1] }]
  await t.page.loadData(); await t.page.loadWaterTemplateImages()
  assert.strictEqual(t.page.data.viewList[0].imageUrl, null)
  const tree = parseWxml(fs.readFileSync(path.join(ROOT, 'miniapp-delivery/pages/station-mgmt/products/index.wxml'), 'utf8'))
  const rendered = renderElements(tree, { ...t.page.data, uploadRecoveryCases: [] }, { includeText: true })
  assert(!rendered.some(row => row.tag === 'image' && row.attrs.src === '{{item.imageUrl}}'))
  assert.strictEqual(t.calls.length, 0)
})
test('missing signed preview keeps a labelled fallback and never turns a URL into an object key', () => {
  const rows = templatesWithImages([{ key: templates[0].imagePresetKey, objectName: 'catalog/real-key.png', path: null },
    { key: templates[1].imagePresetKey, objectName: 'https://images.example.test/not-a-key', path: 'https://images.example.test/photo.png' }])
  assert.strictEqual(rows[0].imageUrl, TEMPLATE_IMAGE); assert.strictEqual(rows[0].imageObjectName, 'catalog/real-key.png')
  assert.strictEqual(rows[1].imageUrl, TEMPLATE_IMAGE); assert.strictEqual(rows[1].imageObjectName, '')
  const offlinePhoto = templatesWithImages([{ key: templates[0].imagePresetKey, objectName: 'catalog/real-key.png', path: '/assets/product/pulisi-mineral.webp' }])[0]
  assert.strictEqual(offlinePhoto.imageUrl, '/assets/product/pulisi-mineral.webp')
  assert.strictEqual(offlinePhoto.imageObjectName, 'catalog/real-key.png')
})
test('late preset response updates cards without replacing the active form image', async () => {
  const t = fixture(); let resolve
  t.state.getPresets = () => new Promise(r => { resolve = r })
  const pending = t.page.loadWaterTemplateImages(); t.page.onUseWaterTemplate(event(templates[0].id))
  t.page.setData({ 'editForm.imageUrl': '/synthetic-user-photo', 'editForm.imageObjectName': 'public/user-photo.png' })
  resolve({ code: 0, data: [{ key: templates[0].imagePresetKey, objectName: 'catalog/template.png', path: 'https://images.example.test/template.png' }] })
  await pending
  assert.strictEqual(t.page.data.editForm.imageUrl, '/synthetic-user-photo')
  assert.strictEqual(t.page.data.editForm.imageObjectName, 'public/user-photo.png')
})
test('a published package image previews and saves without the previous remote object key', async () => {
  const localPath = '/assets/product/library/pulisi-purified-168.webp'
  const t = fixture()
  t.state.presets = [{ key: templates[0].imagePresetKey, objectName: '', path: localPath }]
  await t.page.loadWaterTemplateImages()
  t.page.onUseWaterTemplate(event(templates[0].id))
  assert.strictEqual(t.page.data.editForm.imageUrl, localPath)
  validBusiness(t.page)
  await t.page.onSaveEdit()
  assert.strictEqual(t.calls[0][1].imageObjectName, '')
  assert.strictEqual(t.calls[0][1].imageUrl, localPath)
  const read = app => fs.readFileSync(path.join(ROOT, app, localPath))
  assert(read('miniapp-delivery').equals(read('miniapp-user')))
})
test('preset picker preserves an explicit COS key instead of only a temporary preview URL', () => {
  const t = fixture(); t.page.openAdd()
  t.page.onPickPresetImage({ currentTarget: { dataset: { path: 'https://images.example.test/preview.png', objectName: 'catalog/photo.png' } } })
  assert.strictEqual(t.page.data.editForm.imageObjectName, 'catalog/photo.png')
  assert.strictEqual(t.page.data.editForm.imageUrl, 'https://images.example.test/preview.png')
})
test('unknown template and unbound context create no draft or write', () => {
  const t = fixture(); t.page.onUseWaterTemplate(event('forged-template'))
  assert.strictEqual(t.page.data.showEdit, false)
  t.app.canAccessStationBusiness = () => false; t.page.onUseWaterTemplate(event(templates[0].id))
  assert.strictEqual(t.page.data.showEdit, false); assert.strictEqual(t.calls.length, 0)
})
test('ordinary add/edit clears template identity and preserves existing editable description', () => {
  const t = fixture(); t.page.onUseWaterTemplate(event(templates[0].id)); t.page.openAdd()
  assert.strictEqual(t.page.data.editTemplateId, ''); assert.strictEqual(t.page.data.editForm.name, '')
  t.page.openEdit({ currentTarget: { dataset: { item: catalog({ ownerStationId: 11, description: '本站原说明' }) } } })
  assert.strictEqual(t.page.data.editTemplateId, ''); assert.strictEqual(t.page.data.editForm.description, '本站原说明')
})
test('repeated save while original creation is pending sends only once', async () => {
  const t = fixture(); t.page.onUseWaterTemplate(event(templates[0].id)); validBusiness(t.page)
  let resolve; t.state.create = payload => { t.calls.push(['create', payload]); return new Promise(r => { resolve = r }) }
  const first = t.page.onSaveEdit(); await t.page.onSaveEdit(); assert.strictEqual(t.calls.length, 1)
  resolve({ code: 0, data: 91 }); await first
})
for (const mode of ['add', 'edit']) for (const [field, value] of [['price', '12junk'], ['deposit', '50oops'], ['quantity', '1.5'], ['ticketPrice', '3junk']]) {
  test('ordinary ' + mode + ' rejects lossy conversion of ' + field, async () => {
    const t = fixture()
    if (mode === 'add') t.page.openAdd()
    else t.page.openEdit({ currentTarget: { dataset: { item: catalog({ ownerStationId: 11, price: 12, deposit: 50, quantity: 0 }) } } })
    t.page.setData({ 'editForm.name': 'SYNTH product', 'editForm.price': '12', 'editForm.deposit': '50', 'editForm.quantity': '0',
      'editForm.ticketEnabled': field === 'ticketPrice', ['editForm.' + field]: value })
    await t.page.onSaveEdit()
    assert.strictEqual(t.calls.length, 0); assert.strictEqual(t.page.data.showEdit, true)
  })
}
test('malformed station override cannot become a different valid price through blur and save', async () => {
  const t = fixture()
  t.page.setData({ setting: { id: 17, category: 1, salePrice: '12junk', depositPrice: '', ticketPrice: '' } })
  t.page.onPriceBlur({ currentTarget: { dataset: { field: 'salePrice' } } })
  assert.strictEqual(t.page.data.setting.salePrice, '12junk')
  await t.page.onSaveSetting(); assert.strictEqual(t.calls.length, 0)
})
for (const field of ['salePrice', 'depositPrice', 'ticketPrice']) test('station settings reject malformed ' + field + ' before writing', async () => {
  const t = fixture(); t.page.setData({ setting: { id: 17, category: 1, salePrice: '', depositPrice: '', ticketPrice: '', [field]: '12junk' } })
  await t.page.onSaveSetting(); assert.strictEqual(t.calls.length, 0)
})
test('explicit zero station prices still clear overrides without changing shelf policy', async () => {
  const t = fixture(); t.page.setData({ setting: { id: 17, category: 1, salePrice: '0', depositPrice: '0', ticketPrice: '0' } })
  await t.page.onSaveSetting()
  assert.deepStrictEqual(t.calls, [['setting', 17, { enabled: 0, ticketEnabled: 0, priorityDisplay: 0, salePrice: 0, depositPrice: 0, ticketPrice: 0 }]])
})
for (const mode of ['in', 'check', 'loss']) test('stock ' + mode + ' rejects fractional quantity instead of truncating', async () => {
  const t = fixture(); t.page.setData({ stationId: 11, showInventory: true, stockMode: mode, stockInput: '1.5', setting: { id: 17, quantity: 10 } })
  t.page.onSubmitStock(); await Promise.resolve(); assert.strictEqual(t.calls.length, 0)
})
test('busy picker blocks template switching; closing and reopening isolates its late callback', async () => {
  const t = fixture(); t.page.onUseWaterTemplate(event(templates[0].id)); const oldDraft = t.page._uploadDraftId
  await t.page.uploadImage(); const oldChoice = t.state.choose
  t.page.onUseWaterTemplate(event(templates[1].id))
  assert.strictEqual(t.page._uploadDraftId, oldDraft)
  assert.strictEqual(t.page.data.editForm.name, templates[0].name)
  t.page.closeEdit(); t.page.onUseWaterTemplate(event(templates[1].id))
  assert.notStrictEqual(t.page._uploadDraftId, oldDraft)
  await oldChoice.success({ tempFilePaths: ['synthetic-old-photo'], uploadSession: {} })
  assert.strictEqual(t.calls.length, 0); assert.strictEqual(t.page.data.editForm.name, templates[1].name)
  assert.strictEqual(t.page.data.editForm.imageUrl, TEMPLATE_IMAGE)
})
test('current template can still explicitly replace its neutral illustration by normal upload', async () => {
  const t = fixture(); t.page.onUseWaterTemplate(event(templates[0].id)); await t.page.uploadImage()
  await t.state.choose.success({ tempFilePaths: ['synthetic-current-photo'], uploadSession: {} })
  assert.deepStrictEqual(t.calls, [['upload']]); assert.strictEqual(t.page.data.editForm.imageUrl, '/synthetic-photo')
})
test('both miniapp packages contain identical compact original neutral artwork', () => {
  const a = fs.readFileSync(path.join(ROOT, 'miniapp-user', TEMPLATE_IMAGE)), b = fs.readFileSync(path.join(ROOT, 'miniapp-delivery', TEMPLATE_IMAGE))
  assert(a.equals(b)); assert.strictEqual(a.toString('ascii', 0, 4), 'RIFF')
  assert.strictEqual(a.toString('ascii', 8, 12), 'WEBP'); assert(a.length > 1000 && a.length < 50000)
})
for (const file of ['pages/home/index.wxml', 'pages/shop/index.wxml', 'pages/order/create.wxml', 'pages/order/detail.wxml']) {
  test(file + ': generic image is honestly labelled, real product photos keep their current view', () => {
    const tree = parseWxml(fs.readFileSync(path.join(ROOT, 'miniapp-user', file), 'utf8'))
    const find = node => node.attrs && node.attrs.class === 'product-image-note' ? node : (node.children || []).map(find).find(Boolean)
    const note = find(tree); assert(note)
    const render = imageUrl => renderElements({ tag: '#root', attrs: {}, children: [note] }, { item: { imageUrl } }, { includeText: true })
    assert(render(TEMPLATE_IMAGE).some(row => row.text.includes('示意图')))
    assert.strictEqual(render('/assets/product/real-photo.webp').length, 0)
  })
}
test('full catalog shows photos before filtering and supports independent filters and a no-write preview', () => {
  const t = fixture(), tree = parseWxml(fs.readFileSync(path.join(ROOT, 'miniapp-delivery/pages/station-mgmt/products/index.wxml'), 'utf8'))
  const render = () => renderElements(tree, { ...t.page.data, uploadRecoveryCases: [] }, { includeText: true })
  const choose = (field, value) => t.page.onDirectoryFilter({ currentTarget: { dataset: { field, value } } })
  t.page.setData({ loading: false })
  t.page.onBrowseDirectory()
  const full = t.page.data.directory.visible
  assert(full.some(row => row.packaging === 'barrel'))
  assert(full.some(row => row.packaging === 'bottle'))
  assert(!full.some(row => row.templateId === 'ganten-natural-15-disposable'))
  assert.deepEqual(Array.from(t.page.data.directory.groups, group => group.label), ['全部', '桶装', '瓶装'])
  choose('packaging', 'bottle')
  const bottles = t.page.data.directory.visible
  assert(bottles.some(row => row.templateId === 'archive-p-45-case' && row.spec === '4.5L×4瓶/箱'))
  assert(bottles.some(row => row.templateId === 'archive-p-45-pack' && row.spec === '4.5L×4瓶/包'))
  assert(bottles.every(row => row.packaging === 'bottle'))
  choose('packaging', '')
  assert(!full.some(row => row.templateId === 'pulisi-spring-380-single' || row.templateId === 'ganten-mineral-348-single'))
  assert(full.every(row => !row.referenceOnly))
  assert.equal(full.length, 29)
  assert(render().some(row => row.tag === 'image' && row.attrs.src === '{{catalogDisplaySources[item.thumbUrl] || item.thumbUrl}}'))
  assert(full.every(row => row.thumbUrl === row.imageUrl && row.thumbUrl.endsWith('.webp') && fs.existsSync(path.join(ROOT, 'miniapp-delivery', row.thumbUrl))))
  const templatesWithPhotos = require('../../miniapp-delivery/utils/archive-product-presets')
  const urls = new Set(templatesWithPhotos.flatMap(product => [product.imageUrl, ...product.photos.map(photo => photo.url)]))
  for (const url of urls) {
    const file = fs.readFileSync(path.join(ROOT, 'miniapp-delivery', url))
    assert.equal(file.toString('ascii', 8, 12), 'WEBP', url)
    assert.equal(file.toString('ascii', 12, 16), 'VP8X', url)
    assert(file[20] & 0x10, 'expected WebP alpha: ' + url)
    const customer = path.join(ROOT, 'miniapp-user', url)
    if (fs.existsSync(customer)) assert(file.equals(fs.readFileSync(customer)), 'Shared cover mismatch: ' + url)
  }
  const sections = t.page.data.directory.sections
  assert.deepEqual(Array.from(sections, ({ packaging, brand }) => packaging + '/' + brand), [
    'barrel/普利思', 'barrel/娃哈哈', 'barrel/农夫山泉',
    'bottle/普利思', 'bottle/娃哈哈', 'bottle/农夫山泉'
  ])
  assert.equal(new Set(sections.map(section => section.anchor)).size, sections.length)
  assert.deepEqual(Array.from(sections.flatMap(section => section.items), row => row.key), Array.from(full, row => row.key))
  const brand = t.page.data.directory.brands.find(brand => brand.value === '农夫山泉')
  const selectBrand = value => t.page.onDirectoryBrandFilter({ currentTarget: { dataset: { value } } })
  selectBrand(brand.value)
  assert(t.page.data.directory.visible.length && t.page.data.directory.visible.every(row => row.brand === brand.value))
  choose('packaging', 'bottle')
  assert(t.page.data.directory.visible.every(row => row.brand === brand.value && row.packaging === 'bottle'))
  selectBrand('')
  assert.equal(t.page.data.directoryFilters.packaging, 'bottle')
  choose('packaging', '')
  assert.equal(t.page.data.directory.visible.length, full.length)
  assert(full.every(row => row.displayName && row.brand && row.displayName.startsWith(row.brand)))
  assert(full.every(row => !/\d+\s*(?:mL|L)/i.test(row.displayName)))
  assert(full.some(row => row.displayName.includes('长白雪') && row.spec === '535mL×24瓶/箱'))
  assert(full.some(row => row.displayName.includes('黑虎泉') && row.spec === '350mL×6瓶/箱'))
  assert(!render().some(row => row.attrs.bindchange === 'onProductChoiceChange'))
  choose('volume', '16.8L')
  assert(t.page.data.directory.visible.length > 1)
  choose('brand', '普利思')
  assert(t.page.data.directory.visible.every(row => row.brand === '普利思' && row.volume === '16.8L'))
  choose('waterType', '纯净水')
  assert.equal(t.page.data.directory.visible.length, 1)
  const item = t.page.data.directory.visible.find(row => row.templateId === 'pulisi-purified-185')
  t.page.onDisplayImageError({ currentTarget: { dataset: { src: item.thumbUrl } } })
  const fallback = t.page.data.directory.visible.find(row => row.key === item.key)
  assert.equal(fallback.thumbUrl, item.imageUrl)
  assert(t.page.data.brokenImages[item.imageUrl])
  assert(render().some(row => row.text === '照片暂缺'))
  t.page.onViewDirectoryPhoto({ currentTarget: { dataset: { key: item.key } } })
  assert.equal(t.page.data.archivePhoto.photos[0].url, item.imageUrl)
  const nativePanel = tree.children.flatMap(node => node.children || []).find(node => node.tag === 'page-container')
  assert(nativePanel.attrs.show.includes('archivePhoto'), 'the native host opens for photo-only preview')
  assert.equal(t.calls.length, 0)
  t.page.closeProductPanel()
  assert.equal(t.page.data.archivePhoto, null)
  t.page.onOpenDirectoryItem({ currentTarget: { dataset: { key: item.key } } })
  assert.equal(t.page.data.editForm.spec, '16.8L')
  assert.equal(t.page.data.editForm.enabled, false)
  assert.equal(t.calls.length, 0)
  t.page.setData({ showAddDetails: true }); assert(render().some(row => row.attrs['data-field'] === 'spec' && row.attrs.bindinput === 'onEditFieldInput'))
  t.page.onClearDirectoryFilters()
  assert.equal(t.page.data.directory.visible.length, full.length)
})

test('all seven reusable barrel templates prefill editable water prices without a deposit', async () => {
  for (const [id, recommendation, useDefault] of [['ref-wahaha-spring-168',20,true],['wahaha-pure-168-store',18,false],['wahaha-pure-189-merchant',20,true],['pulisi-spring-185',14,false],['pulisi-mineral-185',18,true],['pulisi-purified-185',14,false],['nongfu-natural-19-reusable',28,true]]) {
    const t = fixture()
    t.page.setData({ loading: false })
    t.page.onBrowseDirectory()
    const row = t.page.data.directory.visible.find(x => x.templateId === id)
    assert.equal(row.recommendedPrice, recommendation)
    t.page.onUseDirectoryItem({ currentTarget: { dataset: { key: row.key } } })
    assert.equal(t.page.data.editForm.price, String(recommendation))
    assert.equal(t.page.data.editForm.deposit, '')
    assert.equal(t.calls.length, 0)
    if (!useDefault) t.page.onEditFieldInput({ currentTarget: { dataset: { field: 'price' } }, detail: { value: '19.50' } })
    assert.equal(t.page.data.editForm.price, useDefault ? String(recommendation) : '19.50')
    t.page.setData({ 'editForm.deposit': '50', 'editForm.quantity': '0' })
    await t.page.onSaveEdit()
    const create = t.calls.find(x => x[0] === 'create')
    assert(create)
    assert.equal(create[1].price, useDefault ? recommendation : 19.5)
    assert.equal(create[1].enabled, 0)
  }
  const pure = { brand: '娃哈哈', name: '娃哈哈 饮用纯净水', spec: '16.8L', enabled: 0, pricingConfirmed: 0 }
  const first = fixture([catalog(pure)])
  await first.page.loadData()
  first.page.onBrowseDirectory()
  const matched = first.page.data.directory.visible.find(x => x.productId === 17)
  assert(matched && matched.recommendedPrice === 18)
  await first.page.onUseDirectoryItem({ currentTarget: { dataset: { key: matched.key } } })
  assert.equal(first.page.data.editForm.price, '18')
  assert.deepEqual(first.calls, [['select', 17, {}]])
  const existing = fixture([catalog({ spec: '16.8L', selected: true, enabled: 1, pricingConfirmed: 1, salePrice: 22 })])
  existing.page.setData({ loading: false })
  const source = existing.page.data.list?.[0] || catalog({ spec: '16.8L', selected: true, enabled: 1, pricingConfirmed: 1, salePrice: 22 })
  existing.page.openEdit({ currentTarget: { dataset: { item: source, recommendedPrice: 18 } } }, true)
  assert.equal(existing.page.data.editForm.price, '22')
  assert(!existing.page.data.editForm.recommendedPrice)
})

test('brand navigation counts the approved assortment without reintroducing station goods', () => {
  const t = fixture([
    catalog({ id: 21, brand: '京度', selected: true, enabled: 0 }),
    catalog({ id: 22, brand: '京度', selected: true, ownerStationId: 11 }),
    catalog({ id: 23, brand: '农夫山泉', selected: true }),
  ])
  t.page.setData({ loading: false })
  t.page.onBrowseDirectory()
  const { sections, total } = t.page.data.directory
  assert.equal(total, 29)
  assert.deepEqual(Array.from(t.page.data.directory.brands.slice(1), row => row.value), ['普利思', '娃哈哈', '农夫山泉'])
  const count = sections.find(section => section.brand === '农夫山泉').totalCount
  t.page.onDirectoryFilter({ currentTarget: { dataset: { field: 'volume', value: '19L' } } })
  const filtered = t.page.data.directory.sections[0]
  assert.equal(filtered.brand, '农夫山泉')
  assert.equal(filtered.items.length, 1)
  assert.equal(filtered.totalCount, count)
  assert.equal(t.page.data.directory.total, total)
})

test('tapping an unselected public card reads its details without adopting the product', () => {
  const t = fixture([catalog({ spec: '16.8L', imageUrl: '/assets/product/legacy-photo.webp', description: '旧描述' })])
  t.page.setData({ loading: false })
  t.page.onBrowseDirectory()
  const item = t.page.data.directory.visible.find(row => row.productId === 17)
  assert.match(item.imageUrl, /af-catalog-/)
  assert.notEqual(item.description, '旧描述')
  t.page.onOpenDirectoryItem({ currentTarget: { dataset: { key: item.key } } })
  assert.equal(t.page.data.archivePhoto.spec, '16.8L')
  assert(t.page.data.archivePhoto.photos.length)
  assert.equal(t.page.data.showEdit, false)
  assert.equal(t.calls.length, 0)
})
test('the same public SKU at 16.8L/桶 is offered once while other capacities keep their own photos', () => {
  const { publishedTemplates, catalogChoices } = require('../../miniapp-delivery/utils/product-choices')
  const publicRows = [catalog({ spec: '16.8L/桶', imageUrl: null }), catalog({ id: 19, spec: '18.9L', imageUrl: '/assets/other.webp' })]
  const barrelTemplates = publishedTemplates().filter(row => row.category === 1)
  const rows = catalogChoices(publicRows, barrelTemplates).filter(row => row.brand === '普利思' && row.model === templates[0].waterType)
  assert.deepEqual(rows.map(row => row.productId), [17])
  const dup = { ...publicRows[0], id: 22, selected: true }
  assert.deepEqual(catalogChoices([publicRows[0], dup], barrelTemplates).filter(row => row.productId).map(row => row.productId), [22])
  assert.match(rows[0].imageUrl, /^\/assets\/product\/library\/af-catalog-/)
  const renamed = { ...publicRows[0], platformName: publicRows[0].name, platformSpec: publicRows[0].spec, name: '本站纯净水', spec: '本站大桶', selected: true }
  const renamedChoices = catalogChoices([renamed], barrelTemplates).filter(row => row.brand === '普利思' && row.model === templates[0].waterType)
  assert.equal(renamedChoices.length, 1); assert.equal(renamedChoices[0].productId, renamed.id)
  assert.equal(renamedChoices[0].spec, '本站大桶'); assert.equal(renamedChoices[0].selected, true)
})

test('product choices omit unpictured SKUs and replace generic images only with an exact match', () => {
  const { publishedTemplates, catalogChoices } = require('../../miniapp-delivery/utils/product-choices')
  const publicRows = [
    catalog({ spec: '16.8L', imageUrl: TEMPLATE_IMAGE }),
    catalog({ id: 18, spec: '18.5L', imageUrl: TEMPLATE_IMAGE }),
    catalog({ id: 19, spec: '18.9L', imageUrl: '/assets/product/barrel-water.webp' }),
    catalog({ id: 20, spec: '20L', imageUrl: null }),
    catalog({ id: 21, spec: '21L', imageUrl: 'https://images.example.test/broken.webp' })
  ]
  const rows = catalogChoices(publicRows, publishedTemplates(), { [publicRows[4].imageUrl]: true })
  assert.deepEqual(rows.filter(row => row.productId).map(row => row.productId), [17])
  assert.match(rows[0].imageUrl, /^\/assets\/product\/library\/af-catalog-/)
})

test('the image picker rejects unreviewed server images and drops a failed approved photo', () => {
  const t = fixture()
  const old = 'https://images.example.test/old.webp'
  t.page.setData({ presetReady: true, presetImages: [{ key: 'old', path: old }] })
  t.page.openPresetPicker()
  const approved = t.page.data.visiblePresetImages[0].path
  assert.equal(t.page.data.visiblePresetImages.length, 29)
  assert(!t.page.data.visiblePresetImages.some(item => item.path === old || item.path === TEMPLATE_IMAGE))
  t.page.onDisplayImageError({ currentTarget: { dataset: { src: approved } } })
  assert(!t.page.data.visiblePresetImages.some(item => item.path === approved))
})

test('approved catalog images recover offline when all native package URLs fail', async () => {
  const t = fixture()
  const files = new Map()
  t.page.setData({ loading: false })
  const png = Buffer.from('89504e470d0a1a0a', 'hex')
  t.wx.env = { USER_DATA_PATH: 'wxfile://usr' }
  t.wx.getFileSystemManager = () => ({
    access({path, success, fail}) { files.has(path) ? success() : fail() },
    writeFile({filePath, data, encoding, success}) {
      assert.equal(encoding, 'base64')
      const bytes = Buffer.from(data, encoding)
      assert(bytes.subarray(0, 8).equals(png))
      files.set(filePath, bytes)
      success()
    }
  })
  const presets = require('../../miniapp-delivery/utils/archive-product-presets')
  const urls = [...new Set(presets.flatMap(x => [x.imageUrl, ...x.photos.map(y => y.url)]))]
  assert.equal(urls.length, 36)
  const fail = (src, displaySrc = src) => t.page.onDisplayImageError({ currentTarget: { dataset: { src, displaySrc } } })
  await Promise.all(urls.map(x => fail(x)))
  assert.equal(files.size, 36)
  assert.deepEqual(t.page.data.brokenImages, {})
  assert.equal(Object.keys(t.page.data.catalogDisplaySources).length, 36)
  for (const url of urls) {
    assert.match(t.page.data.catalogDisplaySources[url], /^wxfile:\/\/usr\/af-catalog-[a-f0-9]{16}\.png$/)
    fail(url) // Stale error from the original package path is ignored.
  }
  t.page.onBrowseDirectory()
  assert.equal(t.page.data.directory.visible.length, 29)
  assert(t.page.data.directory.visible.every(x => t.page.data.catalogDisplaySources[x.thumbUrl]))
  assert.equal(t.calls.length, 0)
  const chosen = t.page.data.directory.visible[0]
  t.page.onUseDirectoryItem({ currentTarget: { dataset: { key: chosen.key } } })
  assert.equal(t.page.data.editForm.imageUrl, chosen.thumbUrl) // Never persist the wxfile display path.
})

const pickPhoto = (page, key) => {
  const item = page.data.visiblePresetImages.find(photo => photo.key === key)
  assert(item, key)
  page.onPickPresetImage({ currentTarget: { dataset: item } })
}

test('disposable barrel gallery selection drafts category 2 and saves without a barrel deposit', async () => {
  const t = fixture()
  t.page.setData({ loading: false })
  t.page.openPhotoTemplates()
  t.page.onPresetGroupChange({ currentTarget: { dataset: { group: '瓶装' } } })
  assert(t.page.data.visiblePresetImages.every(item => item.group === '瓶装'))
  pickPhoto(t.page, 'archive-p-45-case')
  const { editForm, editCategoryIndex, categoryNames } = t.page.data
  assert.strictEqual(editForm.category, 2)
  assert.strictEqual(categoryNames[editCategoryIndex], '瓶装水')
  assert.strictEqual(editForm.spec, '4.5L×4瓶/箱')
  assert.strictEqual(editForm.deposit, '')
  assert.strictEqual(editForm.enabled, false)
  assert.strictEqual(t.calls.length, 0)
  t.page.setData({ 'editForm.price': '14', 'editForm.quantity': '0' })
  await t.page.onSaveEdit()
  assert.strictEqual(t.calls[0][0], 'create')
  assert.strictEqual(t.calls[0][1].category, 2)
  assert.strictEqual(t.calls[0][1].deposit, 0)
  assert.match(t.calls[0][1].imageUrl, /af-catalog-/)
})

test('known public SKU picked by photo requires explicit selection before a write', () => {
  const t = fixture([catalog({ spec: '16.8L/桶' })])
  t.page.setData({ loading: false })
  t.page.openPhotoTemplates()
  pickPhoto(t.page, 'pulisi-purified-185')
  assert.strictEqual(t.page.data.productChoice.item.productId, 17)
  assert.strictEqual(t.page.data.showEdit, false)
  assert.strictEqual(t.calls.length, 0)
})

test('gallery shows verified units and passes them to drafts while leaving unverified package sizes editable', () => {
  const t = fixture()
  t.page.setData({ loading: false })
  const cases = [
    ['ref-wahaha-spring-168', '16.8L'], ['wahaha-pure-168-store', '16.8L'],
    ['archive-p-9-spring', '9L'], ['archive-w-596-24', '596mL×24瓶/箱'],
    ['ref-pulisi-spring-550-12', '550mL×12瓶/包']
  ]
  for (const [id, spec] of cases) {
    t.page.openPhotoTemplates()
    const card = t.page.data.visiblePresetImages.find(row => row.key === id)
    assert.strictEqual(card.specLabel, spec || '规格按实物填写', id)
    pickPhoto(t.page, id)
    assert.strictEqual(t.page.data.editForm.spec, spec, id)
    assert.strictEqual(t.page.data.editForm.price, ({ 'ref-wahaha-spring-168': '20', 'wahaha-pure-168-store': '18' })[id] || '')
    t.page.closeEdit()
  }
  assert.strictEqual(t.calls.length, 0)
})

test('the archive distinguishes cartons and bags and changing photos preserves station inputs', async () => {
  const t = fixture()
  t.page.setData({ loading: false })
  t.page.openPhotoTemplates()
  pickPhoto(t.page, 'ref-pulisi-spring-550-24')
  assert.strictEqual(t.page.data.editForm.spec, '550mL×24瓶/箱')
  t.page.setData({ 'editForm.name': '本站名称', 'editForm.spec': '已核实规格', 'editForm.price': '17' })
  t.state.getPresets = async () => { throw new Error('offline') }
  await t.page.openPresetPicker()
  assert(t.page.data.presetError)
  pickPhoto(t.page, 'ref-pulisi-spring-550-12')
  assert.strictEqual(t.page.data.editForm.name, '本站名称')
  assert.strictEqual(t.page.data.editForm.spec, '已核实规格')
  assert.strictEqual(t.page.data.editForm.price, '17')
  assert.match(t.page.data.editForm.imageUrl, /af-catalog-v1127-p-550-12/)
  assert.strictEqual(t.calls.length, 0)
})

test('only reviewed retail templates can draft; uncertain deposits and empty buckets open photo references', () => {
  const t = fixture()
  t.page.setData({ loading: false })
  const rows = require('../../miniapp-delivery/utils/archive-product-presets')
  assert.equal(rows.length, 29)
  assert.equal(rows.filter(row => row.referenceOnly || row.catalogDataOnly).length, 0)
  for (const row of rows) {
    if (row.catalogDataOnly) { assert.equal(row.imageUrl, ''); assert(row.referenceOnly) }
    else assert(fs.existsSync(path.join(ROOT, 'miniapp-delivery', row.imageUrl.slice(1))))
    assert(!Object.hasOwn(row, 'price'))
    for (const photo of row.photos) assert(fs.existsSync(path.join(ROOT, 'miniapp-delivery', photo.url.slice(1))))
  }
  for (const [id, spec, label] of [
    ['archive-p-45-pack', '4.5L×4瓶/包', '共 16瓶'],
    ['archive-p-45-case', '4.5L×4瓶/箱', '每箱4瓶'],
    ['archive-p-533-12', '533mL×12瓶/包', '每包12瓶'],
    ['archive-p-533-24', '533mL×24瓶/包', '每包24瓶'],
    ['archive-w-55-4', '5.5L×4桶/包', '每包4桶']
  ]) {
    t.page.openPhotoTemplates()
    const row = t.page.data.visiblePresetImages.find(row => row.key === id)
    assert(row.note.includes(label), row.note)
    assert(row.photoCount >= 1)
    pickPhoto(t.page, id)
    assert.strictEqual(t.page.data.editForm.category, 2)
    assert.strictEqual(t.page.data.editForm.spec, spec)
    assert.strictEqual(t.page.data.editForm.enabled, false)
    assert.strictEqual(t.page.data.editForm.price, '')
    t.page.closeEdit()
  }
  assert.strictEqual(t.calls.length, 0)
})

test('archive assets use portable paths and persist only a matching catalog COS key when available', () => {
  const { publishedTemplates } = require('../../miniapp-delivery/utils/product-choices')
  const { photoGallery, archivePhotoKey } = require('../../miniapp-delivery/utils/product-photo-presets')
  const rows = require('../../miniapp-delivery/utils/archive-product-presets')
  for (const row of rows) for (const photo of row.photos) {
    if (photo.displayOnly) assert.match(photo.url, /^\/pages\/station-mgmt\/products\/catalog-photos\/af-catalog-[a-z0-9-]+\.webp$/)
    else assert(archivePhotoKey(photo.url), photo.url)
  }
  const row = rows.find(x => x.key === 'p-168-mineral'), key = archivePhotoKey(row.imageUrl)
  const objectName = 'public/catalog/archive-20261121/' + key + '-123456abcdef.webp'
  const good = { key, objectName, path: 'https://example.invalid/image.webp?signature=temporary' }
  for (const invalid of [{ ...good, objectName: 'public/other.webp' }, { ...good, path: null }, { ...good, key: 'wrong-key' }]) {
    assert.strictEqual(publishedTemplates([invalid]).find(x => x.id === row.id).imageObjectName, '')
  }
  const templates = publishedTemplates([good])
  assert.strictEqual(templates.find(x => x.id === row.id).imageObjectName, objectName)
  assert.strictEqual(templates.find(x => x.id === row.id).imageUrl, row.imageUrl)
  assert(!photoGallery(templates, [good], false).some(photo => photo.key === key))
})

test('preset images are available at identical package paths and known duplicate server rows are hidden', () => {
  const { createHash } = require('node:crypto')
  const { publishedTemplates } = require('../../miniapp-delivery/utils/product-choices')
  const { photoGallery } = require('../../miniapp-delivery/utils/product-photo-presets')
  const gallery = photoGallery(publishedTemplates(), [
    { key: 'ganten-mineral-45', path: 'https://synthetic.invalid/old.webp' },
    { key: 'ref-pulisi-spring-380-24', path: 'https://synthetic.invalid/carton.webp' },
    { key: 'new-key', path: '/assets/product/library/pulisi-spring-45.webp' }
  ], false)
  assert.equal(gallery.length, 29)
  assert(!gallery.some(row => ['ganten-natural-15-disposable', 'ganten-mineral-45', 'new-key'].includes(row.key)))
  const fingerprints = new Set()
  for (const photo of gallery) {
    const local = photo.path.slice(1)
    const customer = fs.readFileSync(path.join(ROOT, 'miniapp-user', local))
    const staff = fs.readFileSync(path.join(ROOT, 'miniapp-delivery', local))
    assert(customer.equals(staff), local)
    assert.strictEqual(staff.toString('ascii', 8, 12), 'WEBP')
    fingerprints.add(createHash('sha256').update(staff).digest('hex'))
  }
  assert.strictEqual(fingerprints.size, gallery.length)
})

test('three-brand archive is complete without guessing images, variants or sale terms', () => {
  const rows = require('../../miniapp-delivery/utils/archive-product-presets')
  const { publishedTemplates, directoryChoices, directoryState } = require('../../miniapp-delivery/utils/product-choices')
  assert.deepEqual([...new Set(rows.map(r => r.brand))].sort(), ['农夫山泉','娃哈哈','普利思'].sort())
  const matches = new Map(rows.map(r => [r.key,r]))
  const carton = matches.get('miniapp-2b46ae32b91c'), film = matches.get('miniapp-efb30f9e838d')
  assert.equal(carton.spec, '5L×4桶/箱'); assert.equal(film.spec, '5L×4桶/包')
  assert.notEqual(carton.imageUrl, film.imageUrl)
  assert.match(matches.get('p-550-12').imageUrl, /af-catalog-v1127-p-550-12/)
  for (const r of rows) {
    assert(r.name && r.brand && r.spec && r.waterType)
    assert(!['price','deposit','quantity','enabled'].some(key => Object.hasOwn(r,key)))
    if (/^0\./.test(r.spec)) assert.fail(r.spec)
    if (r.catalogDataOnly) assert.equal(r.photos.length,0)
  }
  const templates = publishedTemplates()
  assert(!templates.some(row => ['普利思','娃哈哈','农夫山泉'].includes(row.brand)
    && (!rows.some(r=>r.id===row.id) || /^\d{3}mL$/.test(row.spec))))
  const register = directoryChoices([], templates, {})
  const curated = register.filter(r => ['普利思','娃哈哈','农夫山泉'].includes(r.brand))
  assert.equal(curated.length, 29)
  assert.equal(register.length, 29)
  assert(curated.every(r => !r.referenceOnly && r.imageUrl && r.spec !== '按实物填写'))
  for (const id of ['archive-p-empty','archive-p-12-mineral','archive-w-189-natural',
    'archive-p-15l-spring','archive-miniapp-04843fecceeb','wahaha-natural-store','source-cde9823f9bb9']) {
    assert(!register.some(r => r.templateId === id), id)
  }
})

test('catalog list keeps borderless rows and a right-hand action alongside the spec', () => {
  const base=path.join(ROOT,'miniapp-delivery/pages/station-mgmt/products');
  const wxml=parseWxml(fs.readFileSync(path.join(base,'index.wxml'),'utf8'));
  const find=(p,cls)=>p.attrs?.class===cls?p:(p.children||[]).map(c=>find(c,cls)).find(Boolean);
  const card=find(wxml,'directory-card');
  assert.equal(find(wxml,'directory-results').tag,'view', 'search controls and cards share the normal page scroll');
  assert(find(wxml,'directory-rail'));
  assert(find(find(wxml,'directory-facets'),'directory-brand-strip'));
  assert(find(wxml,'directory-search'));
  assert(find(wxml,'directory-rail-tools'));
  assert(card);
  assert.deepEqual(card.children.filter(x=>x.tag!=='#text').map(x=>x.attrs.class),['directory-photo','directory-card-info']);
  const image=find(card,'directory-photo').children.find(node => node.tag==='image');
  assert.equal(image.attrs.mode,'aspectFit');
  assert(find(find(card,'directory-card-meta'),'directory-card-actions').children.some(x=>x.attrs?.catchtap==='onUseDirectoryItem'));
  const css=fs.readFileSync(path.join(base,'index.wxss'),'utf8');
  assert.match(css,/\.add-directory \.directory-card \{align-items:stretch[^}]*border:0/);
  assert.match(css,/--directory-rail-width:150rpx/);
  assert.match(css,/\.add-directory \.directory-card-name \{font-size:30rpx;font-weight:500/);
  assert.match(css,/\.add-directory \.directory-card-meta \{display:flex/);
  assert.match(css,/\.add-directory \.directory-action-face \{[^}]*border-radius:999rpx;background:var\(--directory-pill\)/);
  assert.match(css,/\.directory-photo-image,\.add-directory \.directory-photo-failed \{position:absolute;inset:0;width:100%;height:100%/);
});

;(async () => {
  let failed = 0
  for (const t of tests) { try { await t.run(); console.log('PASS ' + t.name) } catch (e) { failed++; console.error('FAIL ' + t.name + ': ' + e.stack) } }
  done(); if (failed) process.exitCode = 1; else console.log('AQUAFLOW_SUITE_OK ' + tests.length)
})().catch(e => { done(); console.error(e); process.exitCode = 1 })
