const appearance = require('../../utils/spring-appearance')
const motion = require('../../utils/spring-motion')

Page({
  data: { appearance: 'light', appearancePreference: 'system', springMotion: 'light' },
  onShow() { appearance.show(this, { nav: true }); this.setData({ springMotion: motion.read() }) },
  onMotionChange(e) { this.setData({ springMotion: e.detail.value }) },
  onHide() { appearance.hide(this) },
  onUnload() { appearance.hide(this) }
})
