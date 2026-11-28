const { showBusinessModal } = require('../../utils/business-dialog')
const { captureSession, isCurrentSession } = require('../../utils/token')
const { getAddresses, deleteAddress, setDefaultAddress } = require('../../api/address')
const { selectedAddressStorage } = require('../../utils/storage')
const { formatAddress } = require('../../utils/address')

// 只生成展示文案，不改写错误对象及其业务判断元数据。
function failureView(error) {
  const message = String(error && error.message || '')
  const code = error && (error.code || error.statusCode)
  const denied = String(code) === '403' || /权限|无权|客户账号|客户身份|HTTP\s*403|FORBIDDEN/i.test(message)
  const login = String(code) === '401' || /登录|身份已变化|HTTP\s*401|UNAUTHORIZED/i.test(message)
  return { denied: denied || login, text: denied ? '当前账号无权查看或修改收货地址，请使用客户账号登录。'
    : login ? '登录状态已失效，请重新登录后查看地址。' : '地址未能读取，请检查网络后重试。' }
}
const appearance = require('../../utils/spring-appearance')

Page({
  data: { loading: true, loaded: false, loadError: '', accessDenied: false, addresses: [], from: '',
    mutationPending: false, actionMessage: '', actionUnknown: false },
  onLoad(options) { this.setData({ from: options && options.from || '' }) },
  onShow() { appearance.show(this); this._disposed = false; this.loadAddresses() },
  onHide() { appearance.hide(this); this._readId = (this._readId || 0) + 1; this.setData({ loading: false }) },
  onUnload() { appearance.hide(this); this._disposed = true; this._readId = (this._readId || 0) + 1 },
  onPullDownRefresh() { return this.loadAddresses().finally(() => wx.stopPullDownRefresh()) },
  onRetry() { return this.loadAddresses() },
  onLogin() { wx.navigateTo({ url: '/pages/login/index' }) },
  ensurePageSession() {
    if (!this._pageSession) { this._pageSession = captureSession(); return true }
    if (isCurrentSession(this._pageSession)) return true
    this._readId = (this._readId || 0) + 1
    const patch = { loading: false, accessDenied: true, loadError: '登录身份已变化，请退出本页后重新进入。' }
    if (this.data.mutationPending) patch.actionUnknown = false; patch.actionMessage = this.data.mutationPending ? '登录身份已变化，请重新登录后继续。' : this.data.actionMessage
    this.setData(patch)
    return false
  },
  async loadAddresses() {
    if (!this.ensurePageSession()) return
    const readId = this._readId = (this._readId || 0) + 1
    this.setData({ loading: true, loadError: '' })
    try {
      const res = await getAddresses()
      if (readId !== this._readId || this._disposed || !this.ensurePageSession()) return
      if (!res || !Array.isArray(res.data)) throw new Error('地址数据不完整')
      const addresses = res.data.map(a => Object.assign({}, a, { addressText: formatAddress(a) }))
      this.setData({ addresses, loaded: true, accessDenied: false, actionUnknown: false,
        actionMessage: this.data.actionUnknown ? '地址列表已更新，请核对刚才的操作结果。' : this.data.actionMessage })
    } catch (error) {
      if (readId !== this._readId || this._disposed || !this.ensurePageSession()) return
      console.error('Load addresses error:', error)
      const view = failureView(error)
      this.setData({ loadError: view.text, accessDenied: view.denied })
    } finally {
      if (readId === this._readId && !this._disposed) this.setData({ loading: false })
    }
  },
  onSelectAddress(e) {
    if (this._disposed || !this.ensurePageSession()) return
    if (this.data.loading || this.data.loadError || this.data.mutationPending || this.data.actionUnknown) return
    if (this.data.from === 'home' || this.data.from === 'order') {
      const address = e.currentTarget.dataset.item
      // 2026-11-17：选址暂存失败原本没有反馈，用户看见按钮无反应。
      if (selectedAddressStorage.set(address, this._pageSession)) wx.navigateBack()
      else {
        const message = '未能应用所选地址，请重新选择。'
        this.setData({ actionMessage: message })
        wx.showToast({ title: message, icon: 'none' })
      }
    }
  },
  onAddAddress() {
    if (!this.ensurePageSession() || this._disposed || this.data.mutationPending || this.data.actionUnknown || this.data.accessDenied) return
    wx.navigateTo({ url: '/pages/address/edit' })
  },
  onEditAddress(e) {
    if (!this.ensurePageSession() || this._disposed || this.data.loading || this.data.loadError || this.data.mutationPending || this.data.actionUnknown || this.data.accessDenied) return
    if (!this.data.addresses.some(row => String(row.id) === String(e.currentTarget.dataset.id))) return
    wx.navigateTo({ url: '/pages/address/edit?id=' + e.currentTarget.dataset.id })
  },
  onMoreAddress(e) {
    if (!this.ensurePageSession() || this._disposed || this.data.mutationPending || this.data.actionUnknown || this.data.accessDenied || this.data.loading || this.data.loadError) return
    const id = e.currentTarget.dataset.id, session = captureSession(), readId = this._readId
    const row = this.data.addresses.find(item => String(item.id) === String(id))
    if (!row) return
    const actions = row.isDefault ? ['删除地址'] : ['设为默认', '删除地址']
    wx.showActionSheet({ itemList: actions, success: res => {
      if (this._disposed || readId !== this._readId || !isCurrentSession(session) || this.data.loading || this.data.loadError || this.data.mutationPending || this.data.actionUnknown) return
      const current = this.data.addresses.find(item => String(item.id) === String(id))
      if (!current || !!current.isDefault !== !!row.isDefault) return
      const event = { currentTarget: { dataset: { id } } }
      if (actions[res.tapIndex] === '设为默认') this.onSetDefault(event)
      else if (actions[res.tapIndex] === '删除地址') this.onDeleteAddress(event)
    } })
  },
  onDeleteAddress(e) {
    if (this.data.mutationPending || this.data.actionUnknown || this.data.accessDenied || this.data.loading || this.data.loadError) return
    const { id } = e.currentTarget.dataset
    showBusinessModal({ cancelColor: '#637083',  title: '删除收货地址', content: '删除后将不能再选择此地址，确认删除吗？',
      confirmText: '删除', confirmColor: '#BD3328',
      success: res => { if (res.confirm) this.changeAddress(id, 'delete') } })
  },
  onSetDefault(e) { return this.changeAddress(e.currentTarget.dataset.id, 'default') },
  async changeAddress(id, action) {
    if (!this.ensurePageSession()) return
    if (this.data.mutationPending || this.data.actionUnknown || this.data.accessDenied || this.data.loading || this.data.loadError) return
    // 使写入前开始的读取失效，避免旧列表覆盖操作后的刷新。
    this._readId = (this._readId || 0) + 1
    this.setData({ mutationPending: true, loading: false, actionMessage: action === 'delete' ? '正在删除地址…' : '正在设置默认地址…' })
    try {
      await (action === 'delete' ? deleteAddress(id) : setDefaultAddress(id))
      if (this._disposed || !this.ensurePageSession()) return
      this.setData({ actionMessage: action === 'delete' ? '地址已删除。' : '默认地址已设置。' })
      await this.loadAddresses()
    } catch (error) {
      if (this._disposed || !this.ensurePageSession()) return
      console.error('Change address error:', error)
      const view = failureView(error)
      const known = error && (error.businessRejected === true || String(error.code || error.statusCode) === '401' || String(error.code || error.statusCode) === '403')
      this.setData({ accessDenied: view.denied, actionUnknown: false,
        actionMessage: view.denied ? view.text : known ? (action === 'delete' ? '删除未完成，请核对地址后重试。' : '操作未通过，请重试。') : '连接中断，正在更新地址列表…' })
      if (!view.denied && !known) {
        await this.loadAddresses()
        if (!this._disposed && this.ensurePageSession()) this.setData({ actionMessage: this.data.loadError
          ? '地址列表未能更新，请重新读取后继续。' : action === 'delete' && this.data.addresses.some(row => String(row.id) === String(id))
            ? '地址列表已更新；该地址仍在列表中，未能确认删除，请核对后再操作。' : '地址列表已更新，请核对操作结果。' })
      }
    } finally {
      if (!this._disposed) this.setData({ mutationPending: false })
    }
  }
})
