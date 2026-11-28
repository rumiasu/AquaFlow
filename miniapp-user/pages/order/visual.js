// 仅供订单页面展示使用；不修改原错误对象，code/resultUnknown 仍由原流程判断。
const { displayMessage } = require('../../utils/display-message')
function errorText(error, fallback = '暂时无法完成，请稍后重试') {
  if (error && error.resultUnknown) return '结果尚未确认，请核对原订单，勿重复下单'
  return displayMessage(error && error.message, fallback)
}

// 缺值与合法 0 必须分开；不承担计价，只格式化已经读到的金额。
function money(value) {
  return ['number', 'string'].includes(typeof value) && String(value).trim() !== '' && Number.isFinite(Number(value))
    ? Number(value).toFixed(2) : '待核实'
}

// Preserve the service's date (including non-today deliveries); only split its known display format.
function deadlineParts(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  const match = /^(\d{1,2}月\d{1,2}日)\s+(\d{2}:\d{2})$/.exec(text)
  return match ? { day: match[1], time: match[2] } : { day: '', time: text }
}

// 再订只打开原商品的确认页，当前价格与可售状态在确认页重读。
function canReorder(order) {
  return !!(order && order.id && [3, 4, 5].includes(Number(order.status)))
}

module.exports = { errorText, money, deadlineParts, canReorder }
