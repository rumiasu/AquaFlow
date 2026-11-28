const { itemUnit } = require('./order-item-view')

// 只做已接订单的装车清点。明细缺失的一户整单标出，避免把半份清单显示为总数。
function tripLoad(orders, selectedIds) {
  const selected = new Set(selectedIds.map(String))
  const rows = orders.map(order => ({
    id: String(order.id), address: order.addressText || order.addressSnapshot || '本单地址待核对',
    checked: selected.has(String(order.id))
  }))
  const products = new Map(), missing = []
  orders.forEach((order, index) => {
    const row = rows[index]
    if (!row.checked) return
    const items = order.items
    if (!Array.isArray(items) || !items.length || items.some(item => !item || !item.productId ||
        !(item.productNameSnapshot || item.productName) || !Number.isSafeInteger(Number(item.quantity)) ||
        Number(item.quantity) <= 0)) {
      missing.push(row)
      return
    }
    for (const item of items) {
      const unit = itemUnit(item), spec = item.specSnapshot || item.productSpec || ''
      const key = JSON.stringify([String(item.productId), spec, unit])
      const product = products.get(key) || {
        key, name: item.productNameSnapshot || item.productName, spec, unit, quantity: 0, stops: []
      }
      product.quantity += Number(item.quantity)
      const last = product.stops[product.stops.length - 1]
      if (last && last.id === row.id) last.quantity += Number(item.quantity)
      else product.stops.push({ id: row.id, address: row.address, quantity: Number(item.quantity) })
      products.set(key, product)
    }
  })
  return { tripChoices: rows, tripSelectedIds: rows.filter(row => row.checked).map(row => row.id),
    tripProducts: [...products.values()], tripMissing: missing }
}

module.exports = { tripLoad }
