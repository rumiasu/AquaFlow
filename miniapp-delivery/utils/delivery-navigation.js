/** 导航和复制地址均使用同一份订单快照。 */
function openDeliveryLocation(order, current) {
  if (!current()) return
  const address = order && order.addressSnapshot
  if (!address) {
    wx.showToast({ title: '本单地址未提供，请核实', icon: 'none' })
    return
  }

  const recover = error => {
    if (!current() || /cancel/i.test(error && error.errMsg || '')) return
    wx.showModal({ title: '地图暂时打不开', content: address, confirmText: '复制地址', cancelText: '关闭',
      success: result => {
        if (!result.confirm || !current()) return
        wx.setClipboardData({ data: address,
          success: () => { if (current()) wx.showToast({ title: '地址已复制', icon: 'success' }) },
          fail: () => { if (current()) wx.showToast({ title: '地址未能复制，请重试', icon: 'none' }) } })
      } })
  }
  const open = (latitude, longitude, name, locationAddress) => {
    if (current()) wx.openLocation({ latitude, longitude, name, address: locationAddress, scale: 18, fail: recover })
  }
  const lat = Number(order.addressSnapshotLat), lng = Number(order.addressSnapshotLng)
  if (Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0 && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
    open(lat, lng, address, address)
    return
  }
  wx.showModal({ title: '需手动选择位置', content: '本单位置未提供，请按订单地址选点：' + address,
    confirmText: '选择位置', success: result => {
      if (!result.confirm || !current()) return
      wx.chooseLocation({ success: location => open(location.latitude, location.longitude, location.name, location.address),
        fail: recover })
    } })
}

function orderContactName(order) {
  if (order.receiverPhone) return order.receiverName || '订单联系人'
  if (order.customerPhone) return order.customerName || '下单人'
  return order.receiverName || order.customerName || ''
}

function stockHandoff(order, user) {
  const stationId = Number(order && (order.deliveryStationId || order.stationId))
  const prep = order && order.stockPrep
  const active = Number.isSafeInteger(stationId) && stationId > 0 && [1, 2].includes(order.status) && prep && prep.ready === false
  if (!active) return { stationId: null, products: [], manage: false, call: false }
  const products = (Array.isArray(prep.items) ? prep.items : []).filter(it =>
    it && Number.isSafeInteger(Number(it.productId)) && Number(it.productId) > 0 && Number(it.shortage) > 0
  ).map(it => {
    const row = (Array.isArray(order.items) ? order.items : []).find(row => row && String(row.productId) === String(it.productId))
    return { id: it.productId, label: [it.productName || row && row.productNameSnapshot || '商品', row && (row.specSnapshot || row.spec)].filter(Boolean).join(' · ') }
  })
  const manage = user && user.role === 'STATION_MANAGER' && Number(user.stationId) === stationId
  return { stationId, products, manage: !!manage, call: !manage }
}

function inventoryUrl(order, user, productId) {
  const flow = stockHandoff(order, user)
  if (!flow.manage) return ''
  const base = '/pages/station-mgmt/products/index'
  if (!productId) return flow.products.length ? '' : base
  return flow.products.some(item => String(item.id) === String(productId))
    ? base + '?stockProductId=' + encodeURIComponent(productId) + '&stationId=' + flow.stationId : ''
}

async function callStockStation(order, user, get, current) {
  const flow = stockHandoff(order, user)
  if (!flow.call || !current()) return
  try {
    const res = await get('/api/stations/' + flow.stationId + '/public-phone')
    if (!current()) return
    const data = res && res.data
    if (!data || String(data.id) !== String(flow.stationId) || !data.phone) throw Error()
    wx.makePhoneCall({ phoneNumber: String(data.phone) })
  } catch (_) {
    if (current()) wx.showToast({ title: '水站电话暂未取得', icon: 'none' })
  }
}

module.exports = { openDeliveryLocation, orderContactName, stockHandoff, inventoryUrl, callStockStation }
