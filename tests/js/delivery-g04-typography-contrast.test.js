/** G04 配送/退还关键文字字号与对比度的窄范围静态回归。 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const root = path.resolve(__dirname, '..', '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

function declarations(css, selector) {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp('(?:^|})\\s*' + escaped + '\\s*\\{([^}]*)}', 'm').exec(source)
  assert.ok(match, '缺少选择器 ' + selector)
  return Object.fromEntries(match[1].split(';').map((part) => part.trim()).filter(Boolean).map((part) => {
    const split = part.indexOf(':')
    return [part.slice(0, split).trim(), part.slice(split + 1).trim()]
  }))
}

function px(css, selector) {
  const value = declarations(css, selector)['font-size']
  const match = /^(\d+(?:\.\d+)?)px$/.exec(value)
  assert.ok(match, selector + ' 字号须使用稳定 px 下限，实际为 ' + value)
  return Number(match[1])
}

const home = read('miniapp-delivery/pages/home/index.wxss')
const detail = read('miniapp-delivery/pages/order/detail.wxss')
const returns = read('miniapp-delivery/pages/station-mgmt/barrel-return/index.wxss')
const rendered = [
  read('miniapp-delivery/pages/home/index.wxml'),
  read('miniapp-delivery/pages/order/detail.wxml'),
  read('miniapp-delivery/pages/station-mgmt/barrel-return/index.wxml')
].join('\n')
const { properties, palettes, contrast } = require('./staff-theme-colors')
const actions = read('miniapp-delivery/styles/actions.wxss')

let passed = 0
function test(name, check) {
  check()
  passed++
  console.log('ok ' + passed + ' ' + name)
}

test('配送状态标签不低于 14px', () => assert.ok(px(home, '.stat-label') >= 14))
test('配送统计单位不低于 12px 且不靠低透明度损失对比度', () => {
  assert.ok(px(home, '.stat-unit') >= 12)
  const rule = properties(home, '.stat-unit', '.spring-work .stat-unit')
  assert.equal(Number(rule.opacity || 1), 1)
  const page = properties(home, '.spring-work')
  for (const tokens of Object.values(palettes)) assert(contrast(rule.color, page.background, tokens) >= 4.5)
})
test('配送首页现金/线下标签不低于 14px', () => assert.ok(px(home, '.aux-tag') >= 14))
test('配送详情现金/线下标签不低于 14px', () => assert.ok(px(detail, '.aux-tag') >= 14))
test('退桶关键操作提示不低于 14px', () => assert.ok(px(returns, '.step-hint') >= 14))
test('退桶时间辅助文字不低于 12px', () => assert.ok(px(returns, '.time-label') >= 12))
test('首页与详情线下标签均达到普通文字 4.5:1', () => {
  for (const css of [home, detail]) {
    const tag = properties(css, '.aux-tag.aux-offline')
    for (const tokens of Object.values(palettes)) assert(contrast(tag.color, tag.background, tokens) >= 4.5)
  }
})
test('完成配送按钮达到普通文字 4.5:1', () => {
  const rule = declarations(actions, '.af-action--primary, button.af-action--primary')
  for (const tokens of Object.values(palettes)) assert(contrast(rule.color, rule.background, tokens) >= 4.5)
})
test('受检样式均绑定到当前 WXML', () => {
  for (const className of ['stat-label', 'stat-unit', 'aux-tag', 'aux-offline', 'af-action--primary', 'time-label', 'step-hint']) {
    assert.ok(rendered.includes(className), 'WXML 未使用 .' + className)
  }
})

console.log('AQUAFLOW_SUITE_OK ' + passed)
