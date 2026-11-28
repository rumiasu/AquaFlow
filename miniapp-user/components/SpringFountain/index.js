const motion = require('../../utils/spring-motion')

// The street vignette responds once to a tap; product browsing stays still.
const scenes = {
  light: { photo: '/assets/spring/lane-day.webp' },
  dark: { photo: '/assets/spring/lane-night.webp' }
}

Component({
  properties: { appearance: String, active: Boolean, motion: { type: String, value: 'light' } },
  data: { scene: scenes.light, photoReady: false, inView: true, touches: [] },
  lifetimes: {
    ready() {
      this._observer = motion.observe(this, '.fountain', inView => {
        if (inView !== this.data.inView) this.setData({ inView })
        if (!inView) this.clearTouch()
      })
    },
    detached() {
      if (this._observer) this._observer.disconnect()
      this.clearTouch(false)
    }
  },
  observers: {
    appearance(value) {
      const scene = value === 'dark' ? scenes.dark : scenes.light
      if (this.data.scene.photo !== scene.photo) {
        this.clearTouch(false)
        this.setData({ scene, photoReady: false, touches: [] })
      }
    },
    active(value) { if (!value) this.clearTouch() },
    motion(value) { if (value === 'still') this.clearTouch() }
  },
  methods: {
    onPhotoLoad(e) {
      if (e.currentTarget.dataset.src !== this.data.scene.photo) return
      this.setData({ photoReady: true })
      this.triggerEvent('artstate', { failed: false })
    },
    onPhotoError(e) {
      if (e.currentTarget.dataset.src !== this.data.scene.photo) return
      this.setData({ photoReady: false })
      this.triggerEvent('artstate', { failed: true })
    },
    clearTouch(update = true) {
      this._touchId = (this._touchId || 0) + 1
      if (this._touchTimer) clearTimeout(this._touchTimer)
      this._touchTimer = null
      if (update && this.data.touches.length) this.setData({ touches: [] })
    },
    onTouchWater(event) {
      if (!this.data.active || !this.data.inView || !this.data.photoReady || this.data.motion === 'still') return
      this.clearTouch(false)
      const key = this._touchId
      const point = event.changedTouches && event.changedTouches[0]
      const place = rect => {
        if (this._touchId !== key || !this.data.active || !this.data.inView || this.data.motion === 'still') return
        const x = rect && point && Number.isFinite(point.clientX) ? (point.clientX - rect.left) * 100 / rect.width : 65
        const y = rect && point && Number.isFinite(point.clientY) ? (point.clientY - rect.top) * 100 / rect.height : 70
        const top = this.data.appearance === 'dark' ? 38 : 8
        this.setData({ touches: [{ key, x: Math.max(8, Math.min(92, x)), y: Math.max(top, Math.min(92, y)) }] })
        this._touchTimer = setTimeout(() => this.clearTouch(), 1400)
      }
      if (this.createSelectorQuery) this.createSelectorQuery().select('.fountain').boundingClientRect(place).exec()
      else place(null)
    }
  }
})
