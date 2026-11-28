const { showBusinessModal } = require('../../utils/business-dialog')
const { get, post } = require('../../utils/request')
const { API, BINDING_STATUS } = require('../../config/api')
const { STORAGE_KEYS } = require('../../utils/storage-keys')

// V1: 配送员"等待审批状态"展示页。用于:
  //   PENDING: 绑定申请中等待站长批准(可撤回)
  //   PENDING_UNBIND: 主动申请解绑,等待站长确认(不可撤回,仅等待)
  // 如果被拒绝 → 跳回 apply-bind 重新申请
  // 如果已加入水站 → 跳首页
const appearance = require('../../utils/spring-appearance')

Page({
  data: { moreExpanded: false, sceneImageFailed: false,
    mode: 'PENDING',          // PENDING / PENDING_UNBIND
    stationName: '',
    applyStationName: '',
    hint: '', refreshLoading: false, refreshError: '', statusReady: false
  },

  // Decorative image failure never changes the binding result.
  onSceneImageError() { this.setData({ sceneImageFailed: true }) },

  onLoad() {
    this.refresh(true)
  },

  onToggleMore() { this.setData({ moreExpanded: !this.data.moreExpanded }) },

  onRefresh() {
    this.refresh(false)
  },

  onShow() { appearance.show(this); if (this._bindingHidden) { this._bindingHidden = false; this.refresh(true) } },
  onHide() { appearance.hide(this); this._bindingHidden = true; this._withdrawPrompt = null; this._bindingSeq = (this._bindingSeq || 0) + 1 },
  onUnload() { appearance.hide(this); this.onHide() },

  bindingSnapshot() {
    const app = getApp(), g = app.globalData || {}, u = g.userInfo || {}
    return { app, generation: app._loginGeneration || 0, identity: JSON.stringify([!!g.isLogin, u.staffId, u.stationId, u.role, u.bindStatus]), seq: this._bindingSeq }
  },
  bindingCurrent(snapshot) {
    const now = this.bindingSnapshot()
    return !this._bindingHidden && snapshot.app === now.app && snapshot.generation === now.generation && snapshot.identity === now.identity && snapshot.seq === now.seq
  },

  async refresh(silent) {
    this._bindingSeq = (this._bindingSeq || 0) + 1
    let active = this.bindingSnapshot()
    const app = active.app
    const userInfo = { ...((app.globalData && app.globalData.userInfo) || wx.getStorageSync(STORAGE_KEYS.USER_INFO) || {}) }
    this.setData({ refreshLoading: true, refreshError: '', statusReady: false, applyStationName: '' })
    try {
      // 优先从服务器拿最新 bind 状态
      const optionalRead = error => { if (error && error.sessionChanged) throw error; return null }
      const [bindRes, meRes] = await Promise.all([
        get(API.BIND_STATUS).catch(optionalRead),
        get(API.ME).catch(optionalRead)
      ])

      if (!this.bindingCurrent(active)) return
      const validState = value => value && typeof value === 'object' && !Array.isArray(value) && Object.values(BINDING_STATUS).includes(value.bindingStatus || value.bindStatus)
      const bindData = bindRes && validState(bindRes.data) ? bindRes.data : null
      const meData = meRes && validState(meRes.data) ? meRes.data : null
      if (!bindData && !meData) throw new Error('申请状态尚未读取')
      let bindStatus = userInfo.bindStatus || BINDING_STATUS.UNBOUND
      let stationId = userInfo.stationId || null
      let applyStationId = userInfo.applyStationId || null

      if (bindData) {
        bindStatus = bindData.bindingStatus || bindData.bindStatus
        if (Object.prototype.hasOwnProperty.call(bindData, 'stationId')) stationId = bindData.stationId
        if (Object.prototype.hasOwnProperty.call(bindData, 'applyStationId')) applyStationId = bindData.applyStationId
      }
      if (meData) {
        const m = meData
        if (m.bindingStatus) bindStatus = m.bindingStatus
        if (Object.prototype.hasOwnProperty.call(m, 'stationId')) stationId = m.stationId
        if (m.bindStatus) bindStatus = m.bindStatus
      }

      if (bindStatus === BINDING_STATUS.BOUND && !stationId) throw new Error('绑定资料不完整')
      // 落盘最新状态
      app.setLoginState({
        accessToken: app.globalData.accessToken,
        refreshToken: app.globalData.refreshToken,
        staffId: userInfo.staffId,
        nickname: (meData && meData.nickname) || userInfo.nickname,
        phone: (meData && meData.phone) || userInfo.phone,
        role: (meData && (meData.staffRole || meData.role)) || userInfo.role,
        stationId,
        bindingStatus: bindStatus,
        applyStationId
      })
      active = this.bindingSnapshot()

      // 判定跳转
      if (bindStatus === BINDING_STATUS.BOUND && stationId) {
        if (!silent) wx.showToast({ title: '已加入水站', icon: 'success' })
        setTimeout(() => {
          if (this.bindingCurrent(active)) app.routeByRole(false)
        }, silent ? 0 : 1500)
        return
      }

      if (bindStatus === BINDING_STATUS.REJECTED || bindStatus === BINDING_STATUS.UNBOUND) {
        if (!silent && bindStatus === BINDING_STATUS.REJECTED) {
          showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',  confirmText: '知道了',
            title: '绑定申请未通过',
            content: '可查看站长的说明，再申请加入水站。',
            showCancel: false,
            success: () => {
              if (this.bindingCurrent(active)) wx.redirectTo({ url: '/pages/station-mgmt/apply-bind/index' })
            }
          })
          return
        }
        wx.redirectTo({ url: '/pages/station-mgmt/apply-bind/index' })
        return
      }

      // PENDING 或 PENDING_UNBIND → 继续显示
      const mode = bindStatus === BINDING_STATUS.PENDING_UNBIND ? 'PENDING_UNBIND' : 'PENDING'
      this.setData({
        mode,
        statusReady: true,
        stationName: '',
        // 2026-10-24：解绑展示当前绑定站，不能借用以前另一个水站的绑定申请名称。
        applyStationName: mode === 'PENDING_UNBIND'
          ? (bindData && bindData.stationName || meData && meData.stationName
            || (String(userInfo.stationId) === String(stationId) ? userInfo.stationName : '') || (stationId ? '水站编号：' + stationId : ''))
          : (bindData && bindData.applyStationName || (String(userInfo.applyStationId) === String(applyStationId) ? userInfo.applyStationName : '')
            || (applyStationId ? '水站编号：' + applyStationId : ''))
      })
    } catch (err) {
      if (!this.bindingCurrent(active)) return
      this.setData({ refreshError: '申请进度暂未更新，可再查一次。' })
      if (!silent) wx.showToast({ title: '未能更新申请进度', icon: 'none' })
    } finally { if (this.bindingCurrent(active)) this.setData({ refreshLoading: false }) }
  },

  /**
   * 退出出口。本页是 redirectTo 进来的（页面栈无上一页）：
   * PENDING 时还能靠「撤回申请」自己走出来，**PENDING_UNBIND 撤回被禁用**，
   * 没有这个按钮就只能干等站长，属于用户报的"卡死"的一部分。
   */
  onLogout() {
    showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
      title: '退出登录',
      content: '退出后需重新登录。',
      confirmText: '退出',
      success: (res) => {
        if (res.confirm) getApp().logout()
      }
    })
  },

  onWithdraw() {
    if (this.data.mode === 'PENDING_UNBIND' || !this.data.statusReady || this.data.refreshLoading || this.data.refreshError || this._withdrawPrompt || this._withdrawFlight) return
    const snapshot = this.bindingSnapshot(), prompt = this._withdrawPrompt = {}
    showBusinessModal({ title: '撤回申请', content: '确定要撤回当前绑定申请吗？', confirmText: '确认撤回',
      success: async res => {
        if (this._withdrawPrompt !== prompt) return
        this._withdrawPrompt = null
        if (!res.confirm || !this.bindingCurrent(snapshot) || this._withdrawFlight || !this.data.statusReady) return
        const flight = this._withdrawFlight = {}; wx.showLoading({ title: '撤回中...' })
        try {
          await post(API.BIND_CANCEL)
          if (!this.bindingCurrent(snapshot)) return
          const app = getApp(), userInfo = (app.globalData && app.globalData.userInfo) || wx.getStorageSync(STORAGE_KEYS.USER_INFO) || {}
          app.setLoginState({ accessToken: app.globalData.accessToken, refreshToken: app.globalData.refreshToken, ...userInfo,
            bindStatus: BINDING_STATUS.UNBOUND, applyStationId: null, applyStationName: '' })
          const updated = this.bindingSnapshot()
          wx.showToast({ title: '已撤回', icon: 'success' })
          setTimeout(() => { if (this.bindingCurrent(updated)) wx.redirectTo({ url: '/pages/station-mgmt/apply-bind/index' }) }, 1200)
        } catch (err) { if (this.bindingCurrent(snapshot)) wx.showToast({ title: err.message || '撤回失败', icon: 'none' }) }
        finally { if (this._withdrawFlight === flight) this._withdrawFlight = null; wx.hideLoading() }
      }, fail: () => { if (this._withdrawPrompt === prompt) this._withdrawPrompt = null }
    })
  }
})
