const key = 'aquaflow_spring_motion'
const choices = [{ id: 'light', label: '轻量' }, { id: 'rich', label: '丰富' }, { id: 'still', label: '静止' }]

function valid(value) { return choices.some(item => item.id === value) }

function read() {
  try {
    const stored = wx.getStorageSync(key)
    if (valid(stored)) return stored
  } catch (_) { /* Lightweight is the safe default. */ }
  return 'light'
}

function select(value) {
  if (!valid(value)) return false
  try { wx.setStorageSync(key, value); return true } catch (_) { return false }
}

function show(page) { page.setData({ springMotion: read(), springVisible: true }) }
function hide(page) { if (page.data.springVisible) page.setData({ springVisible: false }) }

function observe(component, selector, onChange) {
  if (!component.createIntersectionObserver) return null
  try {
    const observer = component.createIntersectionObserver()
    observer.relativeToViewport().observe(selector, result => onChange(result.intersectionRatio > 0))
    return observer
  } catch (_) {
    onChange(false)
    return null
  }
}

module.exports = { choices, read, select, show, hide, observe }
