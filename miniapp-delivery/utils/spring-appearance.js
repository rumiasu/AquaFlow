// Shared with the employee app. Each mini-program keeps its own device preference.
const key = 'aquaflow_spring_appearance'
const choices = [
  { id: 'system', label: '跟随系统' },
  { id: 'light', label: '日间' },
  { id: 'dark', label: '夜间' }
]
const observers = new Map()
let systemTheme = 'light'
let preference = 'system'
let listening = false

function valid(value) { return choices.some(choice => choice.id === value) }

function readPreference() {
  try {
    const stored = wx.getStorageSync(key)
    preference = valid(stored) ? stored : 'system'
  } catch (_) { /* Preserve the in-memory choice if storage cannot be read. */ }
}

function readSystemTheme() {
  try {
    let info = wx.getAppBaseInfo && wx.getAppBaseInfo()
    if ((!info || !info.theme) && wx.getSystemInfoSync) info = wx.getSystemInfoSync()
    if (info && (info.theme === 'light' || info.theme === 'dark')) systemTheme = info.theme
  } catch (_) { /* Older clients use the last known theme or the day palette. */ }
}

function snapshot() {
  const appearance = preference === 'system' ? systemTheme : preference
  return { appearance, appearancePreference: preference }
}

function refresh() {
  const current = snapshot()
  observers.forEach((options, page) => {
    const changed = page.data.appearance !== current.appearance
    if (changed || page.data.appearancePreference !== current.appearancePreference) {
      page.setData(current, () => {
        if (changed && observers.has(page) && page.data.appearance === current.appearance && page.onSpringAppearanceChange) {
          page.onSpringAppearanceChange(current.appearance)
        }
      })
    }
    if (options.nav !== false && (changed || !options.navApplied) && wx.setNavigationBarColor) {
      const night = current.appearance === 'dark'
      wx.setNavigationBarColor({ frontColor: night ? '#ffffff' : '#000000', backgroundColor: night ? (options.darkNavColor || '#102623') : '#ffffff', fail() {} })
      options.navApplied = true
    }
    if (options.tab) options.tab.call(page, current.appearance)
    else if (page.getTabBar) {
      const tab = page.getTabBar()
      if (tab && tab.setAppearance) tab.setAppearance(current.appearance)
    }
  })
}

function onSystemTheme(event) {
  if (!event || (event.theme !== 'light' && event.theme !== 'dark')) return
  systemTheme = event.theme
  if (preference === 'system') refresh()
}

function show(page, options = {}) {
  if (typeof wx === 'undefined') return
  readPreference()
  readSystemTheme()
  observers.set(page, options)
  if (!listening && wx.onThemeChange) {
    wx.onThemeChange(onSystemTheme)
    listening = true
  }
  refresh()
}

function hide(page) {
  observers.delete(page)
  if (!observers.size && listening && wx.offThemeChange) {
    wx.offThemeChange(onSystemTheme)
    listening = false
  }
}

function select(value) {
  if (!valid(value)) return false
  try { wx.setStorageSync(key, value) } catch (_) { return false }
  preference = value
  if (value === 'system') readSystemTheme()
  refresh()
  return true
}

function readCurrentAppearance() {
  readPreference()
  readSystemTheme()
  return snapshot().appearance
}

module.exports = { choices, show, hide, select, readCurrentAppearance }
