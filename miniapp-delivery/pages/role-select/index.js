const { post, captureSession, currentSession } = require('../../utils/request')
const { API, BINDING_STATUS } = require('../../config/api')
const { STORAGE_KEYS } = require('../../utils/storage-keys')
const navigation = require('../../utils/navigation')

// V1: 选择身份后调用 /api/auth/select-role 创建对应 staff 记录
// - STATION_MANAGER: 创建 staff(station_id=null,bind_status=UNBOUND),继续到创建水站
// - DELIVERY: 创建 staff(station_id=null,bind_status=UNBOUND),继续到申请绑定水站
const appearance = require('../../utils/spring-appearance')

Page({
  onHide() { appearance.hide(this) },
  data: { selecting: false, chosenRole: '', roleError: '', bannerImageFailed: false },
  onUnload() { appearance.hide(this); this._unloaded = true },

  /**
   * 身份**已生效**（已挂到水站上）时不应再停留在这里改选：后端 selectRole 会直接拒绝，
   * 让用户点两次才发现被拒是坏体验。生效前（如从 apply-bind / create-station 返回重选）
   * 则正常留在此页。
   */
  onShow() {
    appearance.show(this)
    const app = getApp()
    if (typeof app.isIdentityEffective === 'function' && app.isIdentityEffective()) {
      app.routeByRole(false)
    }
  },

  onBannerImageError() { this.setData({ bannerImageFailed: true }) },

  onChooseRole(event) {
    if (this.data.selecting || this._unloaded) return
    const role = event?.currentTarget?.dataset?.role
    if (role === 'STATION_MANAGER' || role === 'DELIVERY') {
      this.setData({ chosenRole: role, roleError: '' })
    }
  },

  onContinueRole() {
    if (this.data.chosenRole === 'STATION_MANAGER') return this.onSelectStationManager()
    if (this.data.chosenRole === 'DELIVERY') return this.onSelectDelivery()
  },

  onSelectStationManager() { return this.selectRole('STATION_MANAGER') },

  onSelectDelivery() { return this.selectRole('DELIVERY') },

  async selectRole(role) {
    if (this.data.selecting || this._unloaded) return
    const session = captureSession()
    this.setData({ selecting: true, roleError: '' })
    wx.showLoading({ title: '处理中...' })
    try {
      const app = getApp()
      const prevUserInfo = (app.globalData && app.globalData.userInfo) || wx.getStorageSync(STORAGE_KEYS.USER_INFO) || {}
      // V1 规则：把登录阶段暂存的 pending openid 传给后端，绑定到新建的 staff
      const payload = {
        role,
        nickname: prevUserInfo.nickname || '',
        phone: prevUserInfo.phone || ''
      }
      if (prevUserInfo._pendingOpenid) {
        payload._pendingOpenid = prevUserInfo._pendingOpenid
      }
      const res = await post(API.SELECT_ROLE, payload)
      if (this._unloaded || !currentSession(session)) return
      const data = res && res.data ? res.data : null
      if (!data) throw new Error('服务器未返回身份信息')

      const u = app.setLoginState(data)

      // V1: 无论选什么，都不应有默认 station_id，严格按绑定状态走
      if (role === 'STATION_MANAGER') {
        // 站长必须先创建水站；如果 create-station 之前已经有 stationId(极少见)则进首页
        if (u.stationId) {
          app.routeByRole(false)
        } else {
          navigation.open('/pages/station-mgmt/create-station/index', { mode: 'replace', guard: true, owner: app })
        }
        return
      }

      if (role === 'DELIVERY') {
        // DELIVERY 无默认 station_id → 必须去申请绑定水站
        if (u.bindStatus === BINDING_STATUS.BOUND && u.stationId) {
          app.routeByRole(false)
          return
        }
        if (u.bindStatus === BINDING_STATUS.PENDING || u.bindStatus === BINDING_STATUS.PENDING_UNBIND) {
          navigation.open('/pages/bind-wait/index', { mode: 'replace', guard: true, owner: app })
          return
        }
        // UNBOUND / REJECTED → 申请绑定
        navigation.open('/pages/station-mgmt/apply-bind/index', { mode: 'replace', guard: true, owner: app })
        return
      }

      this.setData({ roleError: '请选择员工身份后再试。' })
    } catch (err) {
      if (!this._unloaded && currentSession(session)) {
        this.setData({ roleError: err && err.statusCode === 403
          ? '暂时无法确认身份，请稍后重试。'
          : (err && err.message) || '身份未设置成功，请重试。' })
      }
    } finally {
      wx.hideLoading()
      if (!this._unloaded) this.setData({ selecting: false })
    }
  }
})
