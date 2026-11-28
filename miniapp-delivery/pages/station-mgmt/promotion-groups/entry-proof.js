const { getTransportConfig } = require('../../../config/api')
let transfer, catalogTransfer, serial = 0
const CATALOG_AGE = 30000
const sameId = (a, b) => a != null && b != null && String(a) === String(b)
const positiveId = value => (typeof value === 'number' || typeof value === 'string') &&
  /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value)) ? Number(value) : null
const validCategory = category => category === 1 || category === 2
const onShelf = p => p && p.selected === true && Number(p.enabled) === 1 && Number(p.status) === 1
const belongs = (p, station) => p && (p.ownerStationId == null || sameId(p.ownerStationId, station))
const canPrefill = (p, category, station) => onShelf(p) && belongs(p, station) && validCategory(category) &&
  Number(p.category) === category && !p.promotionGroupId && p.promotionActive !== true &&
  Array.isArray(p.promotionTiers) && !p.promotionTiers.length

function transport() {
  // Only the test harness lacks the platform config; real configurations fail closed if unresolved.
  if (typeof __wxConfig === 'undefined') return ''
  const c = getTransportConfig()
  return c.mode === 'cloudContainer' ? [c.mode, c.env, c.service, c.resourceAppid] : [c.mode, c.baseUrl]
}
function merchant() {
  const app = getApp(), data = app.globalData || {}, staff = data.userInfo || {}
  const station = positiveId(staff.stationId), user = positiveId(staff.staffId || staff.id)
  if (data.isLogin === false || !station || !user || typeof app.isStationManager !== 'function' ||
      !app.isStationManager() || !app.canAccessStationBusiness()) return null
  try {
    return { app, station, key: JSON.stringify([transport(), station, user]),
      session: JSON.stringify([app._loginGeneration || 0, staff.role, staff.bindStatus]) }
  } catch (_) { return null }
}
const sameMerchant = (a, b) => !!a && !!b && a.app === b.app && a.key === b.key && a.session === b.session

// A URL alone is not proof that this came from the manager's current single-product editor.
function offerEntry(actor, product, category) {
  if (!sameMerchant(actor, merchant()) || !canPrefill(product, category, actor.station)) return ''
  const token = String(++serial) + '-' + Date.now()
  transfer = { token, actor, id: product.id, category, expires: Date.now() + 30000 }
  return token
}
function releaseEntry(token) { if (transfer && transfer.token === token) transfer = null }
function consumeEntry(token, actor) {
  if (!transfer || transfer.token !== token) return null
  const entry = transfer
  releaseEntry(token)
  return entry.expires >= Date.now() && sameMerchant(entry.actor, actor) ? entry : null
}
// Share only a recent response from the same login and station across this one navigation.
function offerCatalog(actor, snapshot) {
  if (!snapshot || !Array.isArray(snapshot.rows) || Date.now() - snapshot.at > CATALOG_AGE ||
      !sameMerchant(actor, snapshot.actor) || !sameMerchant(actor, merchant())) return ''
  const token = 'catalog-' + (++serial) + '-' + Date.now()
  catalogTransfer = { ...snapshot, token }
  return token
}
function releaseCatalog(token) { if (catalogTransfer?.token === token) catalogTransfer = null }
function consumeCatalog(token, actor) {
  if (!catalogTransfer || catalogTransfer.token !== token) return null
  const item = catalogTransfer
  releaseCatalog(token)
  return Date.now() - item.at <= CATALOG_AGE && sameMerchant(item.actor, actor) ? item : null
}
module.exports = { sameId, positiveId, validCategory, onShelf, belongs, canPrefill, merchant, sameMerchant,
  offerEntry, consumeEntry, releaseEntry, offerCatalog, consumeCatalog, releaseCatalog }
