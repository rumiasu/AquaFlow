const { get, captureSession, currentSession } = require('../../utils/request')
const appearance = require('../../utils/spring-appearance')
const { getDeliveringOrders, getDeliveredUnpaid } = require('../../api/delivery')
const { moneyText } = require('../../utils/collection-confirmation')

function handoverSections(day, delivering, unpaid, receipts) {
  const orders = new Map()
  function add(id) {
    const key = String(id)
    if (!orders.has(key)) orders.set(key, { id, dates: [], receipts: [] })
    return orders.get(key)
  }
  function collection(order) {
    if (order.needCollect === true) {
      const amount = moneyText(order.collectAmount != null ? order.collectAmount : order.paymentMethod === 2 ? order.totalAmount : null)
      return (amount ? '订单应收 ' + amount : '应收金额待核实') + ' · 整单待确认'
    }
    return order.payStateText || '收款情况待核实'
  }
  for (const order of delivering) {
    const row = add(order.id)
    row.inTransit = true
    row.canOpen = true
    row.address = order.addressSnapshot
    row.cash = collection(order)
  }
  for (const order of unpaid) {
    if (order.needCollect === false) continue
    const row = add(order.id)
    row.canOpen = true
    row.address = order.addressSnapshot || row.address
    row.cash = collection(order)
    row.dates.push(order.deliveryTime)
  }
  for (const receipt of receipts) {
    const row = add(receipt.orderId)
    row.receipts.push(receipt)
    row.dates.push(receipt.createdAt)
  }
  const sections = ['在送订单', '今天待跟进', '以前待跟进', '日期待核实'].map(title => ({ title, rows: [] }))
  for (const row of orders.values()) {
    const dates = row.dates.map(date => typeof date === 'string' ? date.slice(0, 10) : '')
    const validDay = date => /^\d{4}-\d{2}-\d{2}$/.test(date)
    const group = row.inTransit ? 0 : dates.some(d => validDay(d) && d < day) ? 2 :
      dates.length && dates.every(d => d === day) ? 1 : 3
    sections[group].rows.push(row)
  }
  return sections.filter(s => s.rows.length)
}

Page({
  // 2026-11-08: wait for a successful read before presenting an empty receipt list.
  data: { loading: true, error: '', items: [], handover: false, sections: [], businessDate: '' },
  onLoad(options) {
    if (options && options.view === 'handover') this.setData({ handover: true })
  },
  onShow() {
    appearance.show(this)
    this._visible = true
    const app = getApp()
    if (!app.canAccessStationBusiness()) { app.routeByRole(true); return }
    if (this.data.handover && String((app.globalData.userInfo || {}).role).toUpperCase() !== 'DELIVERY') this.setData({ handover: false })
    if (wx.setNavigationBarTitle) wx.setNavigationBarTitle({ title: this.data.handover ? '收工交接' : '我的反馈' })
    return this.load()
  },
  onHide() { appearance.hide(this); this._visible = false; this._version = (this._version || 0) + 1; this.setData({ items: [], sections: [], businessDate: '', error: '', loading: true }) },
  onUnload() { appearance.hide(this); this._visible = false; this._version = (this._version || 0) + 1 },
  async load() {
    const version = this._version = (this._version || 0) + 1, session = captureSession()
    const current = () => this._visible && version === this._version && currentSession(session) && getApp().canAccessStationBusiness()
    this.setData({ loading: true, error: '', items: [], sections: [], businessDate: '' })
    try {
      if (this.data.handover) {
        const [summary, delivering, unpaid] = await Promise.all([get('/api/delivery/my-handover'), getDeliveringOrders(), getDeliveredUnpaid()])
        if (!current()) return
        if (![summary, delivering, unpaid].every(result => result && [0, 200].includes(result.code)) ||
            !summary.data || !/^\d{4}-\d{2}-\d{2}$/.test(summary.data.businessDate) || !Array.isArray(summary.data.receipts) ||
            summary.data.receipts.some(r => !r || !r.id || !r.orderId) || ![delivering, unpaid].every(r => Array.isArray(r.data) && r.data.every(o => o && o.id))) {
          throw Error('交接记录未读全，请重新读取')
        }
        const { businessDate, receipts } = summary.data
        this.setData({ loading: false, businessDate, sections: handoverSections(businessDate, delivering.data, unpaid.data, receipts) })
        return
      }
      const response = await get('/api/delivery/my-problem-receipts')
      if (!current()) return
      if (!response || !Array.isArray(response.data)) throw new Error('反馈记录不完整，请重试')
      this.setData({ items: response.data, loading: false })
    } catch (e) {
      if (current()) this.setData({ error: (e && e.message) || '反馈加载失败', loading: false })
    }
  },
  onHandoverOrder(e) {
    const id = String(e.currentTarget.dataset.id)
    if (this.data.sections.some(section => section.rows.some(row => String(row.id) === id && row.canOpen)))
      wx.navigateTo({ url: '/pages/order/detail?id=' + encodeURIComponent(id) })
  }
})
