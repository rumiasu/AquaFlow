const { itemUnit } = require('./order-item-view')

function promotionGroupCounts(products, quantityOf, completeCatalog = false) {
  const counts = new Map()
  for (const product of products) {
    if (!product || Number(product.category) !== 2 || !product.promotionGroupId) continue
    const id = String(product.promotionGroupId)
    const group = counts.get(id) || { quantity: 0, unit: completeCatalog ? '桶' : '件' }
    if (itemUnit(product) !== '桶') group.unit = '件'
    const quantity = Number(quantityOf(product))
    if (Number.isSafeInteger(quantity) && quantity > 0) group.quantity += quantity
    counts.set(id, group)
  }
  return counts
}

// A barrel ticket offer is redeemed later. Only disposable retail groups count
// towards the current water order. The checkout quote confirms the final sum.
function retailOffer(product, quantity, groupCounts) {
  const base = product.effectivePrice != null ? product.effectivePrice : product.price
  const ticketGroup = !!product.promotionGroupId && Number(product.category) === 1
  const grouped = !!product.promotionGroupId && Number(product.category) === 2
  const tiers = !ticketGroup && Array.isArray(product.promotionTiers) ? product.promotionTiers : []
  const group = grouped && groupCounts && groupCounts.get(String(product.promotionGroupId))
  const eligible = group ? group.quantity : quantity
  const unit = itemUnit(product)
  const countUnit = grouped ? group && group.unit || '件' : unit
  let reached = null
  let next = null
  const labels = []
  for (const tier of tiers) {
    if (!tier || !Number.isSafeInteger(Number(tier.minQty)) || Number(tier.minQty) < 2
        || !Number.isFinite(Number(tier.unitPrice)) || Number(tier.unitPrice) <= 0) continue
    labels.push('满' + tier.minQty + countUnit + ' ¥' + Number(tier.unitPrice) + '/' + unit)
    if (eligible >= tier.minQty && (!reached || Number(tier.minQty) > Number(reached.minQty))) reached = tier
    if (eligible < tier.minQty && (!next || Number(tier.minQty) < Number(next.minQty))) next = tier
  }
  return {
    displayPrice: reached ? reached.unitPrice : base,
    tierText: labels.join(' · '),
    groupProgress: grouped && labels.length ? (product.promotionGroupName || '任选混搭') + ' · '
      + (eligible > 0 ? '已选' + eligible + countUnit + (next ? '，再选' + (next.minQty - eligible) + countUnit + '到下一档' : '，已享最高档')
        : '参加款可合计') : '',
    priceIsPromotional: !!reached || (!ticketGroup && !tiers.length && product.promotionActive === true)
  }
}

module.exports = { retailOffer, promotionGroupCounts }
