/**
 * 六对象已有 A01 根因的限定文字色回归。node tests/js/a01-muted-text-contrast.test.js
 * 只读实际 token / WXSS / WXML；4.5:1 使用未舍入 WCAG sRGB 计算。
 * 静态检查不代替同版本原生像素、字级、状态覆盖或 A01 完整验收。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const {loadPage,createWx,createApp}=require('./harness')
const { parseWxml, renderElements } = require('./wxml-tree')
const { themePalettes, resolveValue } = require('./staff-theme-colors')
const ROOT = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..', '..')
function read(rel, stack = []) {
  if (stack.includes(rel)) throw new Error('cyclic WXSS import: ' + rel)
  const source = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  if (!rel.endsWith('.wxss')) return source
  return source.replace(/^\s*@import\s+['"]([^'"]+)['"]\s*;?/gm, (_, imported) =>
    read(path.posix.normalize(path.posix.join(path.posix.dirname(rel), imported)), [...stack, rel]))
}
const PAGES = [
  { path: "miniapp-user/components/ProductSelector/index.wxss", selectors: [".product-price"] },
  {
    "path": "miniapp-user/pages/order/create.wxss",
    "selectors": [
      ".fee-hint",
      ".popup-desc",
      ".detail-item-meta"
    ]
  },
  {
    "path": "miniapp-user/pages/order/detail.wxss",
    "selectors": [
      ".status-sub",
      ".pay-badge.default",
      ".label",
      ".pay-hint",
      ".item-spec",
      ".item-qty"
    ]
  },
  {
    "path": "miniapp-delivery/pages/order/complete.wxss",
    "selectors": [
      ".head-subtitle",
      ".success-subtitle",
      ".cust-tag",
      ".goods-empty",
      ".money-meta-item",
      ".item-spec",
      ".reason-qty-label",
      ".reason-hint",
      ".collect-sub-text",
      ".section-tip",
      ".photo-add-text",
      ".note-count",
      ".modal-desc",
      ".floor-unit"
    ]
  },
  {
    "path": "miniapp-delivery/pages/station-mgmt/customers/index.wxss",
    "selectors": [
      ".af-choice",
      ".customer-phone",
      ".customer-phone.muted",
      ".stat-label",
      ".empty",
      ".loading",
      ".modal-stat",
      ".ent-entry-desc",
      ".ent-empty",
      ".ent-item-time",
      ".ent-item-line"
    ]
  },
  {
    "path": "miniapp-user/pages/barrel/index.wxss",
    "selectors": [
      ".stat-label",
      ".stat-unit",
      ".bucket-time",
      ".record-summary",
      ".af-action--secondary",
      ".info-tip",
      ".rights-purchase-note",
      ".return-tip",
      ".preview-placeholder",
      ".af-action--quiet",
      ".preview-storage text"
    ]
  },
  {
    "path": "miniapp-delivery/pages/station-mgmt/barrel-return/index.wxss",
    "selectors": [
      ".page-scope",
      ".record-number",
      ".status.neutral",
      ".muted",
      ".card-foot",
      ".read-state",
      ".alert-tip",
      ".empty",
      ".notice",
      ".timeline-copy",
      ".time-label",
      ".step-hint"
    ]
  },
  {
    "path": "miniapp-delivery/pages/role-select/index.wxss",
    "selectors": [
      ".role-desc",
      ".footer-tip"
    ]
  }
]

function rules(raw) {
  const source = raw.replace(/\/\*[\s\S]*?\*\//g, '')
  const result = []
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declarations = {}
    match[2].split(';').forEach(part => {
      const colon = part.indexOf(':')
      if (colon >= 0) declarations[part.slice(0, colon).trim()] = part.slice(colon + 1).trim()
    })
    match[1].trim().split(',').forEach(selector => result.push({ selector: selector.trim(), declarations }))
  }
  return result
}
function property(sheet, selector, name) {
  let value
  for (const rule of sheet) if (rule.selector === selector && name in rule.declarations) value = rule.declarations[name]
  assert(value, selector + ' missing ' + name)
  return value
}
function color(value, palette) {
  value = resolveValue(value, palette)
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(value)
  assert(hex, 'unsupported opaque color ' + value)
  const digits = hex[1].length === 3 ? hex[1].split('').map(x => x + x).join('') : hex[1]
  return [0, 2, 4].map(i => parseInt(digits.slice(i, i + 2), 16))
}
function luminance(rgb) {
  const v = rgb.map(x => x / 255).map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
  return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]
}
function contrast(a, b) {
  const x = luminance(a), y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
const appearances = Object.fromEntries(['miniapp-user', 'miniapp-delivery'].map(app => [app, themePalettes(app, ROOT)]))
const palettes = Object.fromEntries(Object.entries(appearances).map(([app, modes]) => [app, modes.light]))
let passed = 0, failed = 0
function test(name, action) {
  try { action(); passed++; console.log('  PASS ' + name) }
  catch (error) { failed++; console.log('  FAIL ' + name + ': ' + error.message) }
}

// These are the actual opaque light surfaces in the bounded pages; active/tinted
// warning or primary controls retain their more-specific foreground declarations.
for (const page of PAGES) {
  const palette = palettes[page.path.split('/')[0]]
  const sheet = rules(read(page.path.split('/')[0] + '/app.wxss') + '\n' + read(page.path))
  const wxml = read(page.path.replace('.wxss', '.wxml')).replace(/<!--[\s\S]*?-->/g, '')
  const classValues = Array.from(wxml.matchAll(/\bclass="([^"]*)"/g)).map(m => m[1])
  for (const selector of page.selectors) test(page.path + ' ' + selector, () => {
    const firstClass = /\.([\w-]+)/.exec(selector)[1]
    assert(classValues.some(value => value.split(/\s+/).includes(firstClass)), 'WXML lacks target ' + firstClass)
    const foreground = color(property(sheet, selector, 'color'), palette)
    for (const token of ['--bg-card', '--bg-color', '--bg-gray', '--warning-bg']) {
      const background = color(palette[token], palette)
      const ratio = contrast(foreground, background)
      assert(ratio >= 4.5, token + ' contrast ' + ratio.toFixed(9) + ':1 < 4.5:1')
    }
  })
}

const knownFacts = [
  ['customer-order', 'miniapp-user/pages/order/detail.wxml', '订单编号', 'miniapp-user/pages/order/detail.wxss', '.label'],
  ['manager-customers', 'miniapp-delivery/pages/station-mgmt/customers/index.wxml', '未填写电话', 'miniapp-delivery/pages/station-mgmt/customers/index.wxss', '.customer-phone.muted'],
  ['order-delivery same-order customer readback', 'miniapp-user/pages/order/detail.wxml', '订单编号', 'miniapp-user/pages/order/detail.wxss', '.label'],
  ['return-refund manager amount', 'miniapp-delivery/pages/station-mgmt/barrel-return/index.wxml', '应退押金', 'miniapp-delivery/pages/station-mgmt/barrel-return/index.wxss', '.muted'],
  ['barrel-rights', 'miniapp-user/pages/barrel/index.wxml', '我的桶', 'miniapp-user/pages/barrel/index.wxss', '.stat-label'],
  ['barrel-return-station', 'miniapp-user/pages/barrel/index.wxml', '办理水站', 'miniapp-user/pages/barrel/index.wxss', '.return-tip'],
  ['roles-stations', 'miniapp-delivery/pages/role-select/index.wxml', '水站建好或入站申请通过后，身份就生效', 'miniapp-delivery/pages/role-select/index.wxss', '.footer-tip']
]
for (const [object, wxml, fact, wxss, selector] of knownFacts) test('known A01 binding ' + object, () => {
  assert(read(wxml).replace(/<!--[\s\S]*?-->/g, '').includes(fact), 'necessary fact absent')
  const palette = palettes[wxml.split('/')[0]]
  const foreground = color(property(rules(read(wxss)), selector, 'color'), palette)
  for (const background of ['#FFFFFF', 'var(--af2-surface-order)', 'var(--af2-surface-physical)', 'var(--af2-surface-money)']) {
    assert(contrast(foreground, color(background, palette)) >= 4.5, object + ' readable semantic surface')
  }
})

test('role selection keeps both role descriptions and the activation condition readable in both appearances', () => {
  const sheet = rules(read('miniapp-delivery/pages/role-select/index.wxss'))
  const page = parseWxml(read('miniapp-delivery/pages/role-select/index.wxml'))
  const footer = page.children[0].children.find(item => item.attrs?.class === 'footer-tip')
  assert(footer)
  for (const [mode, palette] of Object.entries(appearances['miniapp-delivery'])) {
    const elements = renderElements({ children: [footer] }, { appearance: mode, selecting: false }, { includeText: true })
    assert(elements.some(item => item.text.includes('水站建好或入站申请通过后，身份就生效')))
    for (const [label, surface, background] of [
      ['.footer-tip', '.lv2-page', 'background'],
      ['.role-desc', '.lv2-role .role-card', 'background'],
      ['.role-desc', '.lv2-role .role-card:active', 'background']
    ]) {
      const textColor = color(property(sheet, label, 'color'), palette)
      const surfaceColor = color(property(sheet, surface, background), palette)
      const ratio = contrast(textColor, surfaceColor)
      assert(ratio >= 4.5, mode + ' ' + label + ' on ' + surface + ': ' + ratio + ':1')
    }
  }
})

// 2026-11-08: My barrels consistently show ownership in both model paths. Bind to the actual
// summary label and value, so unrelated text cannot make a missing label pass.
test('barrel summary binds current rights and legacy labels to the contrasted stat text', () => {
  const hasClass = (node, name) => (node.attrs?.class || '').split(/\s+/).includes(name)
  const findCard = node => hasClass(node, 'stats-card') ? node : (node.children || []).map(findCard).find(Boolean)
  const card = findCard(parseWxml(read('miniapp-user/pages/barrel/index.wxml')))
  assert(card, 'barrel summary card missing')
  for (const [independentRights, label, quantity, unit] of [
    [true, '我的桶', '7', '个'], [false, '我的桶', '7', '个']
  ]) {
    const rendered = renderElements({ children: [card] }, { summary: {
      independentRights, rightBuckets: 7, heldBuckets: 9, occupiedBuckets: 1,
      availableRights: 5, owedBuckets: 0, depositBalance: 12
    } }, { includeText: true })
    const firstText = name => rendered.find(node => node.className.split(/\s+/).includes(name))?.text
    assert.strictEqual(firstText('stat-label'), label)
    assert.strictEqual(firstText('stat-number'), quantity)
    assert.strictEqual(firstText('stat-unit'), unit)
  }
})

test('selected customer choices and retry surfaces retain readable text', () => {
  const sheet = rules(read('miniapp-delivery/app.wxss') + '\n' + read('miniapp-delivery/pages/station-mgmt/customers/index.wxss'))
  const palette = palettes['miniapp-delivery']
  for (const selector of ['.af-choice--selected .af-choice__face', '.ent-empty.ent-state-action']) {
    const ratio = contrast(color(property(sheet, selector, 'color'), palette), color(property(sheet, selector, 'background'), palette))
    assert(ratio >= 4.5)
  }
})

test('approved shared palette preserves disabled and decorative semantic roles', () => {
  for (const modes of Object.values(appearances)) for (const [mode, palette] of Object.entries(modes)) {
    const card = color(palette['--spring-card'], palette)
    for (const [role, expected] of [['--text-secondary', '--spring-muted'], ['--text-regular', '--spring-muted'], ['--text-placeholder', '--spring-hint']]) {
      const foreground = color(palette[role], palette)
      assert.deepEqual(foreground, color(palette[expected], palette), mode + ' ' + role)
      assert(contrast(foreground, card) >= 4.5, mode + ' ' + role + ' on card')
    }
  }
  for (const [rel, selector, name, expected] of [
    ['miniapp-delivery/pages/station-mgmt/customers/index.wxss', '.badge.act-lost', 'background', 'var(--text-secondary)'],
    ['miniapp-delivery/pages/order/complete.wxss', '.btn-confirm-busy', 'background', 'var(--text-secondary)'],
    ['miniapp-user/pages/barrel/index.wxss', '.modal-btn.confirm.disabled', 'background', 'var(--bg-gray)'],
    ['miniapp-delivery/pages/station-mgmt/barrel-return/index.wxss', '.primary-button[disabled]', 'color', 'var(--text-secondary)'],
    ['miniapp-delivery/pages/role-select/index.wxss', '.role-arrow', 'color', 'var(--text-placeholder)'],
    ['miniapp-user/pages/order/detail.wxss', '.status-card.status-5', 'border-left', '8rpx solid var(--text-secondary)']
  ]) assert.strictEqual(property(rules(read(rel)), selector, name), expected)
  const checkout=parseWxml(read('miniapp-user/pages/order/create.wxml'))
  const defaults=loadPage('miniapp-user/pages/order/create.js',{wx:createWx(),app:createApp()}).data
  const data={...defaults,loading:false,products:[{}],submitState:'idle'}
  const action=patch=>renderElements(checkout,{...data,...patch},{includeText:true}).find(n=>n.attrs.bindtap==='onSubmit'&&n.className.split(/\s+/).includes('checkout-submit'))
  assert(action({blocked:true}).className.split(/\s+/).includes('is-disabled'))
  assert(!action({blocked:false}).className.split(/\s+/).includes('is-disabled'))
  const actions=rules(read('miniapp-user/styles/actions.wxss'))
  for(const palette of Object.values(appearances['miniapp-user'])) {
    const disabled='.af-action.is-disabled'
    const foreground=color(property(actions,disabled,'color'),palette)
    const background=color(property(actions,disabled,'background'),palette)
    assert(contrast(foreground,background)>=4.5)
  }
  const sheet = rules(read('miniapp-user/pages/barrel/index.wxss')), palette = palettes['miniapp-user']
  const selector = '.modal-btn.confirm.disabled'
  assert(contrast(color(property(sheet, selector, 'color'), palette), color(property(sheet, selector, 'background'), palette)) >= 4.5)
  assert.strictEqual(property(sheet, selector + ' text', 'color'), 'var(--text-regular)')
})

if (failed) { console.log('A01_MUTED_TEXT_FAILED ' + failed); process.exitCode = 1 }
else { console.log('AQUAFLOW_SUITE_OK ' + passed) }
