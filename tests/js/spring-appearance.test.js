const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createWx, loadPage } = require('./harness')
const { themePalettes, contrast } = require('./staff-theme-colors')

for (const app of ['miniapp-user', 'miniapp-delivery']) {
  const file = require.resolve(`../../${app}/utils/spring-appearance`)
  delete require.cache[file]
  const appearance = require(file)
  const theme = require(`../../${app}/theme.json`)
  const palettes = themePalettes(app)
  for (const mode of ['light', 'dark']) {
    const colors = palettes[mode]
    assert.equal(colors['--spring-canvas'].toLowerCase(), theme[mode].navCanvas.toLowerCase())
    assert.equal(colors['--spring-jade'].toLowerCase(), theme[mode].tabActive.toLowerCase())
    assert.equal(theme[mode].tabActive.toLowerCase(), mode === 'dark' ? '#a2e6ce' : '#0753ca')
    assert.ok(contrast(colors['--spring-muted'], colors['--spring-soft'], colors) >= 4.5)
    assert.ok(contrast(colors['--spring-on-deep'], colors['--spring-action'], colors) >= 4.5)
  }
  const wx = createWx()
  global.wx = wx
  let phone = 'dark'
  let systemChanged
  let subscribeCount = 0
  const calls = []
  wx.getAppBaseInfo = () => ({ theme: phone })
  wx.onThemeChange = (fn) => { subscribeCount++; systemChanged = fn }
  wx.offThemeChange = (fn) => { assert.equal(fn, systemChanged); systemChanged = null }
  wx.setNavigationBarColor = (options) => calls.push(options)
  const tabChanges = []
  wx.setTabBarStyle = options => tabChanges.push(options)
  wx.setTabBarItem = options => {
    for (const key of ['iconPath', 'selectedIconPath']) assert.ok(fs.existsSync(app + '/' + options[key]))
  }
  const redraws = []
  const page = { route: 'pages/home/index', data: { appearance: 'light' },
    setData(next, done) { Object.assign(this.data, next); if (done) done() },
    onSpringAppearanceChange(theme) { redraws.push(theme) } }

  appearance.show(page, { nav: true })
  assert.deepEqual(page.data, { appearance: 'dark', appearancePreference: 'system' })
  assert.equal(calls.at(-1).frontColor, '#ffffff')
  appearance.show(page)
  assert.equal(subscribeCount, 1)
  assert.deepEqual(redraws, ['dark'])
  function assertNativeAppearance(mode) {
    const expected = theme[mode]
    assert.equal(calls.at(-1).backgroundColor.toLowerCase(), expected.navCanvas.toLowerCase())
    if (app === 'miniapp-user') {
      const actual = tabChanges.at(-1)
      for (const [key, token] of [['color', 'tabText'], ['selectedColor', 'tabActive'], ['backgroundColor', 'tabSurface']]) {
        assert.equal(actual[key].toLowerCase(), expected[token].toLowerCase())
      }
    }
  }
  assertNativeAppearance('dark')
  systemChanged({ theme: 'light' })
  assert.equal(page.data.appearance, 'light')
  assertNativeAppearance('light')
  assert.equal(appearance.select('dark'), true)
  phone = 'light'
  systemChanged({ theme: phone })
  assert.deepEqual(page.data, { appearance: 'dark', appearancePreference: 'dark' })
  assert.equal(appearance.select('not-a-theme'), false)
  const write = wx.setStorageSync
  wx.setStorageSync = () => { throw new Error('storage unavailable') }
  assert.equal(appearance.select('light'), false)
  assert.equal(page.data.appearance, 'dark')
  wx.setStorageSync = write
  appearance.hide(page)
  assert.equal(systemChanged, null)
  appearance.show(page)
  assert.deepEqual(page.data, { appearance: 'dark', appearancePreference: 'dark' })
  assert.equal(appearance.select('system'), true)
  assert.equal(page.data.appearance, 'light')
  phone = 'dark'
  systemChanged({ theme: phone })
  assert.equal(page.data.appearance, 'dark')
  appearance.hide(page)
  const config = require(`../../${app}/app.json`)
  assert.equal(config.darkmode, true)
  assert.ok(fs.existsSync(`${app}/${config.themeLocation}`))
}

const wx = createWx()
wx.getAppBaseInfo = () => ({ theme: 'dark' })
const page = loadPage('miniapp-user/pages/mine/appearance.js', { wx })
page.onShow()
assert.equal(page.data.appearance, 'dark')
page.onHide()
const mine = loadPage('miniapp-user/pages/mine/index.js', { wx })
mine.onMenuTap({ currentTarget: { dataset: { url: '/pages/mine/appearance' } } })
assert.equal(wx.__calls.nav.at(-1).url, '/pages/mine/appearance')
assert.ok(require('../../miniapp-user/app.json').pages.includes('pages/mine/appearance'))

const motion = require('../../miniapp-user/utils/spring-motion')
global.wx = wx
assert.equal(motion.read(), 'light')
assert.equal(motion.select('rich'), true)
motion.show(page)
assert.equal(page.data.springMotion, 'rich')
assert.equal(page.data.springVisible, true)
motion.hide(page)
assert.equal(page.data.springVisible, false)
assert.equal(motion.select('still'), true)
assert.equal(motion.select('high'), false)
motion.show(page)
assert.equal(page.data.springMotion, 'still')

let fountain
global.Component = config => { fountain = config }
require('../../miniapp-user/components/SpringFountain/index.js')
let intersection, disconnected = false
const selections = []
const artStates = []
const component = {
  data: { ...fountain.data, active: true, photoReady: true, motion: 'rich' },
  setData(values) { Object.assign(this.data, values) },
  triggerEvent(name, detail) { artStates.push({ name, detail }) },
  createIntersectionObserver() {
    return { relativeToViewport() { return this }, observe(_, callback) { intersection = callback }, disconnect() { disconnected = true } }
  },
  createSelectorQuery() {
    return { select() { return this }, boundingClientRect(callback) { selections.push(callback); return this }, exec() {} }
  }
}
Object.assign(component, fountain.methods)
fountain.lifetimes.ready.call(component)
component.onTouchWater({ changedTouches: [{ clientX: 245, clientY: 90 }] })
component.onTouchWater({ changedTouches: [{ clientX: 210, clientY: 95 }] })
selections[0]({ left: 10, top: 15, width: 300, height: 100 })
assert.equal(component.data.touches.length, 0)
selections[1]({ left: 10, top: 15, width: 300, height: 100 })
assert.equal(Math.round(component.data.touches[0].x), 67)
assert.equal(component.data.touches[0].y, 80)
intersection({ intersectionRatio: 0 })
assert.equal(component.data.inView, false)
assert.equal(component.data.touches.length, 0)
component.onTouchWater({ changedTouches: [{ clientX: 245, clientY: 90 }] })
assert.equal(selections.length, 2)
fountain.lifetimes.detached.call(component)
assert.equal(disconnected, true)

const dayPhoto = component.data.scene.photo
assert.match(dayPhoto, /\/lane-day\.webp$/)
assert.ok(fs.existsSync(`miniapp-user${dayPhoto}`))
component.setData({ appearance: 'light', inView: true })
component.onTouchWater({ changedTouches: [{ clientX: 205, clientY: 35 }] })
component.setData({ appearance: 'dark' })
fountain.observers.appearance.call(component, 'dark')
const nightPhoto = component.data.scene.photo
assert.match(nightPhoto, /\/lane-night\.webp$/)
assert.ok(fs.existsSync(`miniapp-user${nightPhoto}`))
selections[2]({ left: 10, top: 15, width: 300, height: 100 })
component.onPhotoLoad({ currentTarget: { dataset: { src: dayPhoto } } })
assert.equal(component.data.photoReady, false)
assert.equal(component.data.touches.length, 0)
assert.deepEqual(artStates, [])
component.onPhotoLoad({ currentTarget: { dataset: { src: nightPhoto } } })
assert.equal(component.data.photoReady, true)
assert.deepEqual(artStates, [{ name: 'artstate', detail: { failed: false } }])
component.setData({ appearance: 'light' })
fountain.observers.appearance.call(component, 'light')
component.onPhotoLoad({ currentTarget: { dataset: { src: dayPhoto } } })
component.onTouchWater({ changedTouches: [{ clientX: 205, clientY: 35 }] })
selections[3]({ left: 10, top: 15, width: 300, height: 100 })
assert.equal(component.data.touches[0].y, 20)
component.clearTouch()
component.setData({ motion: 'still' })
const beforeStillTouch = selections.length
component.onTouchWater({ changedTouches: [{ clientX: 205, clientY: 35 }] })
assert.equal(selections.length, beforeStillTouch)
assert.deepEqual(component.data.touches, [])

console.log('AQUAFLOW_SUITE_OK 6')
