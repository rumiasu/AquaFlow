const { getDiscoverStations } = require('../../api/station')
const { captureSession, isCurrentSession } = require('../../utils/token')
const { stationName, stationText } = require('../../utils/station-view')
const { discoveryScope, discoveryKey } = require('../../utils/station-discovery')

// 游客只读所选范围的水站，不预设下单站或请求需要鉴权的商品目录。
Component({
  properties: { appearance: String },
  data: { open: false, locating: false, locationError: false, loading: false, error: false, stations: [], scope: null, scopeReady: false },
  lifetimes: {
    attached() { this._alive = true },
    detached() { this._alive = false; this._location = null; this._read = (this._read || 0) + 1 }
  },
  pageLifetimes: {
    hide() { this._visible = false; if (!this._location) this.close() },
    show() { this._visible = true; return this.finishLocation() }
  },
  methods: {
    open() {
      if (this.data.open) return
      this.setData({ open: true })
      return this.locate()
    },
    close() {
      this._location = null
      this._scopeSession = null
      this._read = (this._read || 0) + 1
      if (this._alive) this.setData({ open: false, locating: false, locationError: false,
        loading: false, error: false, stations: [], scope: null, scopeReady: false })
    },
    retry() { if (!this.data.loading) return this.load() },
    async locate() {
      if (!this.data.open || this._location || this.data.loading) return
      const request = { session: captureSession(), done: false, scope: null }
      this._location = request
      this.setData({ locating: true, locationError: false, error: false, stations: [], scope: null, scopeReady: false })
      try {
        const result = await new Promise((resolve, reject) => {
          wx.getLocation({ type: 'gcj02', success: resolve, fail: reject })
        })
        if (result) request.scope = discoveryScope({ lat: result.latitude, lng: result.longitude })
      } catch (_) { request.scope = null }
      request.done = true
      if (this._location === request) return this.finishLocation()
    },
    finishLocation() {
      const request = this._location
      if (!request || !request.done || !this._alive || this._visible === false) return
      this._location = null
      if (!isCurrentSession(request.session)) { this.close(); return }
      this._scopeSession = request.session
      this.setData({ locating: false, locationError: !request.scope, scope: request.scope })
      if (request.scope) return this.load()
    },
    async load() {
      const session = captureSession()
      if (this._scopeSession && !isCurrentSession(this._scopeSession)) this.setData({ scope: null, stations: [] })
      const seq = this._read = (this._read || 0) + 1
      const scope = discoveryScope(this.data.scope), scopeKey = discoveryKey(scope)
      this.setData({ scopeReady: !!scope })
      if (!scope) { this.setData({ loading: false, error: false, stations: [] }); return }
      const current = () => this._alive && this._visible !== false && this.data.open && seq === this._read && isCurrentSession(session)
        && scopeKey === discoveryKey(this.data.scope)
      if (this._visible === false) { this.setData({ loading: false }); return }
      this.setData({ loading: true, error: false, stations: [] })
      try {
        const res = await getDiscoverStations(scope)
        if (!current()) return
        if (!res || res.code !== 0 || !Array.isArray(res.data)
          || res.data.some(s => !s || !Number.isSafeInteger(s.id) || s.id <= 0 || !Number.isInteger(s.status))) {
          throw new Error('invalid station response')
        }
        const stations = res.data.filter(s => s.status === 1)
          .map(s => ({ id: s.id, name: stationName(s), address: stationText(s.address, '') }))
        this.setData({ stations, error: false })
      } catch (error) {
        if (current()) {
          console.warn('[guestStationGuide] 所选范围水站读取失败:', error && error.message)
          this.setData({ stations: [], error: true })
        }
      } finally {
        if (current()) this.setData({ loading: false })
      }
    },
    login() { this.close(); this.triggerEvent('login') }
  }
})
