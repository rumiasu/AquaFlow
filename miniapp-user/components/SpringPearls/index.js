const motion = require('../../utils/spring-motion')

Component({
  properties: { active: Boolean, appearance: String, mode: { type: String, value: 'track' }, motion: { type: String, value: 'light' } },
  data: { inView: true, bubbles: [1, 2, 3, 4, 5, 6] },
  lifetimes: {
    ready() {
      this._observer = motion.observe(this, '.pearls', inView => {
        if (inView !== this.data.inView) this.setData({ inView })
      })
    },
    detached() { if (this._observer) this._observer.disconnect() }
  }
})
