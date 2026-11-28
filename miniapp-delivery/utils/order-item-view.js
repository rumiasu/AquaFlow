// Mirrored in both independent miniapp packages; keep the two files identical.
// Match both the packaged photo and its verified capacity. A reused picture
// alone is insufficient to label a station's custom item as a disposable jug.
const disposableSpecs = {
  'ganten-natural-15-disposable': '15l', 'pulisi-spring-45': '4.5l',
  'pulisi-large-handle': '6.5l', 'nongfu-natural-4-disposable': '4l',
  'laoshan-green-handle': '3.78l', 'laoshan-pink-single': '5l'
}
function itemUnit(item) {
  const row = item || {}
  const category = typeof row.category === 'number' || typeof row.category === 'string' ? Number(row.category) : NaN
  if (category === 1) return '桶'
  if (category === 2) {
    const name = String(row.productNameSnapshot || row.name || '')
    const spec = String(row.specSnapshot || row.spec || '').trim()
    if (/组合装/.test(name)) return '组'
    if (/箱装/.test(name) || /(?:\d\s*(?:ml|l|毫升|升)\s*[×x*]\s*\d+\s*(?:瓶)?|\d+\s*瓶\s*\/\s*箱)$/i.test(spec)) return '箱'
    if (/一次性桶/.test(name)) return '桶'
    const photo = /^\/assets\/product\/library\/([\w-]+)\.webp$/.exec(row.imageUrl || '')
    if (photo && disposableSpecs[photo[1]] === spec.replace(/\s+/g, '').toLowerCase()) return '桶'
    return '瓶'
  }
  if (category === 3) return '台'
  return row.barrelItem === true ? '桶' : '件'
}

function withItemUnits(items) {
  return (Array.isArray(items) ? items : []).filter(row => row && typeof row === 'object')
    .map(row => ({ ...row, quantityUnit: itemUnit(row) }))
}

function orderSummary(order, fallback = '商品明细待确认') {
  const row = order || {}
  const supplied = typeof row.itemSummary === 'string' ? row.itemSummary.trim() : ''
  if (supplied) return { text: supplied, meta: '' }
  const items = withItemUnits(row.items).filter(item => Number.isFinite(Number(item.quantity)) && Number(item.quantity) > 0)
  if (items.length) return {
    text: items.map(item => `${item.productNameSnapshot || item.productName || item.waterTypeName || '商品'} ${Number(item.quantity)}${item.quantityUnit}`).join('，'),
    meta: ''
  }
  const pieces = Number(row.quantity), barrels = Number(row.deliveryBucketQty)
  return {
    text: row.firstProductName || row.productName || row.waterTypeName || fallback,
    meta: Number.isFinite(pieces) && pieces > 0 ? `等 ${pieces} 件`
      : Number.isFinite(barrels) && barrels > 0 ? `含 ${barrels} 桶` : ''
  }
}

module.exports = { itemUnit, withItemUnits, orderSummary }
