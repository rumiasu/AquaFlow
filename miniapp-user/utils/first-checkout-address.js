const { captureSession, isCurrentSession } = require('./token')
const { stationStorage } = require('./storage')

// Temporary checkout handoff, not an address preference or a durable order draft.
// Never stores an address, auth token in a URL, or a result after the opener consumes it.
let nextId = 0
let pending = null

function stationCurrent(id) {
  return Number.isSafeInteger(Number(id)) && Number(id) > 0 && Number(stationStorage.getId()) === Number(id)
}

function itemKey(items) {
  if (!Array.isArray(items) || !items.length) return ''
  const rows = items.map(i => [Number(i.productId), Number(i.quantity)])
  if (rows.some(row => row.some(n => !Number.isSafeInteger(n) || n <= 0))) return ''
  return JSON.stringify(rows.sort((a, b) => a[0] - b[0] || a[1] - b[1]))
}

function current(scope) {
  return !!scope && isCurrentSession(scope.session) && stationCurrent(scope.stationId)
}

function open(owner, source, stationId, items, onFailure) {
  if (pending && !current(pending)) pending = null
  // A second tap during navigation must not fall through to the old picker.
  if (pending && pending.owner === owner) return true
  const session = captureSession()
  const key = itemKey(items)
  if (pending || !session.loggedIn || !session.customerId || !stationCurrent(stationId) || !key) return false
  const token = String(++nextId)
  pending = { owner, token, source, stationId: Number(stationId), session, key, editor: null, addressId: null }
  wx.navigateTo({ url: '/pages/address/edit?firstCheckout=' + token, fail: () => {
    if (!pending || pending.token !== token) return
    const stillCurrent = current(pending)
    pending = null
    if (stillCurrent && onFailure) onFailure()
  } })
  return true
}

function bindEditor(token, editor) {
  if (!current(pending) || pending.editor || pending.token !== token) return ''
  pending.editor = editor
  return pending.source
}

function saved(editor, id) {
  if (!current(pending) || pending.editor !== editor || pending.addressId || !Number.isSafeInteger(id) || id <= 0) return false
  pending.addressId = id
  return true
}

function take(owner, source, stationId, items) {
  if (!pending || pending.owner !== owner || pending.source !== source || !pending.addressId) return null
  const scope = pending
  pending = null
  if (!current(scope) || scope.stationId !== Number(stationId)
    || scope.key !== itemKey(typeof items === 'function' ? items() : items)) return { stale: true }
  return { addressId: scope.addressId, stationId: scope.stationId, items: JSON.parse(scope.key).map(([productId, quantity]) => ({ productId, quantity })) }
}

function close(page) {
  if (pending && (pending.owner === page || (pending.editor === page && !pending.addressId))) pending = null
}

module.exports = { open, bindEditor, saved, take, close }
