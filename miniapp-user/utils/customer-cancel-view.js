// Permission comes from the server; status only selects the action wording.
function cancelView(order) {
  const row = order || {}, request = row.status === 2
  return {
    canCancel: row.canCancel === true,
    label: request ? '申请取消' : '取消订单',
    title: request ? '申请取消订单' : '取消订单',
    confirmText: request ? '提交申请' : '确认取消',
    content: request
      ? '订单正在配送中，取消申请需等待水站处理。提交不代表订单已取消，退款进度请与水站核对。'
      : '确定取消此订单吗？取消不代表退款已到账。水票按原路径退回，现金或微信退款进度请与水站核对。'
  }
}

// The write response has no receipt. A fresh result may confirm current status, not cash movement.
const unconfirmedCancel = '取消结果尚未确认，请刷新确认'
function cancelResultText(order, previous) {
  if (order && order.status === 5) return '订单已取消'
  const request = order && order.customerCancelRequest
  if (request && order.status === 2 && request.status === 'PENDING' && /^[1-9]\d*$/.test(String(request.requestId))
      && String(request.requestId) !== String(previous && previous.customerCancelRequest && previous.customerCancelRequest.requestId)) {
    return '取消申请已提交'
  }
  return unconfirmedCancel
}

module.exports = { cancelView, cancelResultText, unconfirmedCancel }
