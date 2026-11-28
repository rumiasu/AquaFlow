const integer = value => (typeof value === 'number' || typeof value === 'string' && /^[1-9]\d*$/.test(value))
  && Number.isSafeInteger(Number(value)) && Number(value) > 0
const money = value => (typeof value === 'number' || typeof value === 'string') && /^\d+(\.\d{1,2})?$/.test(String(value))
  && Number(value) > 0 && Number.isSafeInteger(Math.round(Number(value) * 100))
const groupKey = value => (typeof value === 'string' && value === value.trim() && value.length > 0 && value.length <= 128)
  || typeof value === 'number' && integer(value)

function ticketGroups(products) {
  const groups = new Map()
  for (const p of products) {
    if (Number(p.category) !== 1 || !groupKey(p.promotionGroupId) || !Array.isArray(p.promotionTiers)) continue
    const tiers = p.promotionTiers.filter(t => t && integer(t.minQty) && Number(t.minQty) >= 2 && money(t.unitPrice))
    if (!tiers.length) continue
    const key = String(p.promotionGroupId)
    if (!groups.has(key)) groups.set(key, { id: p.promotionGroupId, name: p.promotionGroupName || '混选水票', rows: [] })
    groups.get(key).rows.push({ id: p.id, name: p.name, spec: p.spec || '',
      tiers, tierText: tiers.map(t => '满' + t.minQty + '张 ¥' + Number(t.unitPrice) + '/张').join(' · ') })
  }
  return Array.from(groups.values())
}

function selection(group, quantities) {
  const rows = group.rows.map(row => ({ ...row, value: Object.prototype.hasOwnProperty.call(quantities, row.id) ? quantities[row.id] : '0' }))
  const invalid = rows.some(row => !/^\d+$/.test(row.value) || !Number.isSafeInteger(Number(row.value)) || Number(row.value) > 5000)
  const items = rows.filter(row => Number(row.value) > 0).map(row => ({ productId: row.id, quantity: Number(row.value) }))
  const quantity = items.reduce((sum, line) => sum + line.quantity, 0)
  const first = Math.min(...group.rows[0].tiers.map(t => Number(t.minQty)))
  const next = group.rows[0].tiers.find(t => Number(t.minQty) > quantity)
  let hint = ''
  if (invalid) hint = '请核对每款张数'
  else if (quantity > 5000) hint = '一次最多购买 5000 张'
  else if (quantity < first) hint = '再选 ' + (first - quantity) + ' 张可享组合价'
  else if (next) hint = '再选 ' + (Number(next.minQty) - quantity) + ' 张到下一档'
  return { rows, quantity, items, hint, eligible: !invalid && quantity >= first && quantity <= 5000 }
}

function itemSignature(items, withPrice) {
  if (!Array.isArray(items) || !items.length) return null
  const seen = new Set(), normalized = []
  for (const item of items) {
    if (!item || !integer(item.productId) || !integer(item.quantity) || Number(item.quantity) > 5000
        || (withPrice && !money(item.unitPrice)) || seen.has(Number(item.productId))) return null
    seen.add(Number(item.productId))
    normalized.push([Number(item.productId), Number(item.quantity), withPrice ? Math.round(Number(item.unitPrice) * 100) : 0])
  }
  return JSON.stringify(normalized.sort((a,b) => a[0] - b[0]))
}

function sameItems(a,b,withPrice = false) {
  const left = itemSignature(a,withPrice)
  return left !== null && left === itemSignature(b,withPrice)
}

function validQuote(body, quote) {
  if (!quote || !integer(quote.stationId) || String(body.stationId) !== String(quote.stationId)
      || !groupKey(quote.groupId) || String(body.groupId) !== String(quote.groupId)
      || !integer(quote.minQty) || !money(quote.amount) || !integer(quote.quantity) || Number(quote.quantity) > 5000
      || !sameItems(body.items,quote.items) || !itemSignature(quote.items,true)) return false
  const cents = n => Math.round(Number(n) * 100)
  return Number(quote.quantity) >= Number(quote.minQty) && Number(quote.minQty) >= 2
    && quote.items.reduce((sum,row) => sum + Number(row.quantity),0) === Number(quote.quantity)
    && quote.items.every(row => money(row.amount) && cents(row.unitPrice) * Number(row.quantity) === cents(row.amount))
    && quote.items.reduce((sum,row) => sum + cents(row.amount),0) === cents(quote.amount)
}

function validExpected(body) {
  return groupKey(body.groupId) && money(body.expectedAmount) && sameItems(body.items,body.expectedItems)
    && itemSignature(body.expectedItems,true) !== null
    && body.items.reduce((sum,row) => sum + Number(row.quantity),0) <= 5000
    && body.expectedItems.reduce((sum,row) => sum + Math.round(Number(row.unitPrice) * 100) * Number(row.quantity),0) === Math.round(Number(body.expectedAmount) * 100)
}

module.exports = { ticketGroups, selection, validQuote, validExpected, sameItems }
