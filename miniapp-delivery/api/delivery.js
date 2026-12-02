// 配送相关接口
const { get, post, put } = require('../utils/request')
const { API } = require('../config/api')

// 获取待配送列表（本站 status=1 的单：已派给我但未接单 + 全站还没派出去的）
const getPendingOrders = (params = {}) => {
  return get(API.DELIVERY_PENDING, params)
}

// 获取配送中订单
const getDeliveringOrders = (params = {}) => {
  return get(API.DELIVERY_DELIVERING, params)
}

// 获取订单详情
const getOrderDetail = (id) => {
  return get(`${API.DELIVERY_ORDERS}/${id}`)
}

// 接单
const acceptOrder = (id, quoteToken) => {
  return quoteToken ? post(`${API.DELIVERY_ORDERS}/${id}/accept-quoted`, { quoteToken })
    : post(`${API.DELIVERY_ORDERS}/${id}/accept`)
}

// 完成配送
const completeOrder = (id, data) => {
  return post(`${API.DELIVERY_ORDERS}/${id}/complete`, data)
}

// 获取已配送待付款订单（未收款）
const getDeliveredUnpaid = () => {
  return get(API.DELIVERY_DELIVERED_UNPAID)
}

// 收款确认
const confirmCollection = (id) => {
  return post(`${API.DELIVERY_ORDERS}/${id}/confirm-offline-pay`)
}

// 拒单入池
const rejectOrder = (id, reason) => {
  return post(`${API.DELIVERY_REJECT}/${id}`, { reason })
}

// 转让订单
const transferOrder = (id, data) => {
  return post(`${API.DELIVERY_TRANSFER}/${id}`, data)
}

// 撤回转单（2026-09-29 拍板：转单是双方同意制，发起人反悔的正门在「发起处 + 订单详情」）。
// 后端判权 = 发起人本人或本站站长（OrderWorkflowServiceImpl#cancelTransfer）。
// ⚠️ 路径形状是 /orders/transfer/{id}/cancel —— id 段在 transfer 之后，
// 别按 /orders/{id}/xxx 的惯例拼，否则 404（同 cancel-dispatch 注释那条坑）。
const cancelTransferOrder = (id) => {
  return post(`${API.DELIVERY_ORDERS}/transfer/${id}/cancel`)
}

// 退回站长
const returnToStation = (id, data) => {
  return post(`${API.DELIVERY_RETURN}/${id}`, data)
}

// 普通反馈：clientRequestId 标识本次现场事件；未知结果只重放原键原文，回执含 id/orderId/clientRequestId。
const reportOrder = (id, data) => {
  return post(`${API.DELIVERY_REPORT}/${id}`, data)
}

// 今日统计
const getTodayStats = () => {
  return get(API.DELIVERY_STATS_TODAY)
}

// 当前配送员今日已完成
const getCompletedToday = () => {
  return get(API.DELIVERY_COMPLETED_TODAY)
}

// 配送历史
const getDeliveryHistory = (params = {}) => {
  return get(API.DELIVERY_HISTORY, params)
}

// 转让记录
const getTransferRecords = direction => {
  return get(API.DELIVERY_TRANSFERS, direction ? { direction } : undefined)
}

// 获取水站所有配送中订单（站长协调用）
const getStationDeliveringOrders = () => {
  return get(API.DELIVERY_STATION_DELIVERING)
}

// 分配订单给指定配送员（站长用）
const assignOrder = (id, data) => {
  return post(`${data && data.quoteToken ? API.DELIVERY_ASSIGN_QUOTED : API.DELIVERY_ASSIGN}/${id}`, data)
}

// 获取水站配送员列表
const getStaffList = (stationId) => {
  return get(API.STAFF, { stationId })
}
const getTransferCandidates = () => get('/api/delivery/transfer-candidates')

// 获取「分配给我、我还没接单」的列表（与上面那支合并成「待配送」页签）
const getAssignedToMe = () => {
  return get(API.DELIVERY_ASSIGNED_TO_ME)
}

// 响应转单（同意/拒绝）
const respondTransfer = (id, data) => {
  // 2026-11-07: 页面传 action；旧代码读取不存在的 accept 会把同意转单误发成拒绝。
  // 只接受明确动作，未知输入不发请求。
  const action = data && data.action
  if (action !== 'claim' && action !== 'reject') throw new Error('转单操作无效，请刷新后重试')
  // #50: 传递data参数到后端
  return post(`${API.DELIVERY_TRANSFER}/${id}/${action}`, data)
}

// 获取待我确认的转单列表
const getTransferList = () => {
  return get(API.DELIVERY_TRANSFERS + '/incoming')
}

// 空桶回收记录
const getBarrelRecords = () => {
  return get(API.DELIVERY_BARREL_RECORDS)
}

// 外派订单：指派给其他水站配送
const dispatchOrder = (id, data) => {
  return post(`${API.DELIVERY_ORDERS}/${id}/dispatch`, data)
}

// 解决订单：拒单并取消，触发退款
const resolveOrder = (id, data) => {
  return post(`${API.DELIVERY_ORDERS}/${id}/resolve`, data)
}

// ==================== 抢单池 & 外派 ====================

// 获取抢单池列表
const getPoolOrders = () => {
  return get(API.DELIVERY_POOL)
}

// 从抢单池抢单（后端路由 /api/delivery/orders/{id}/claim-pool，{id} 在路径中间）
const claimPoolOrder = (id, data) => {
  return post(`${API.DELIVERY_ORDERS}/${id}/${data && data.quoteToken ? 'claim-pool-quoted' : 'claim-pool'}`, data)
}

// 本站外派出去的单（首页「外派」页签的两个子页签都读它）：
// 每行带后端下发的 dispatchKind（POOL = 一键外派 / DIRECTED = 指定外派）与 deliveryStationName。
const getDispatchTracking = () => {
  return get(API.DELIVERY_DISPATCH_TRACKING)
}

// 取消外派
// ⚠️ 以下路由的 {id} 在路径中间（/orders/{id}/xxx），必须用 DELIVERY_ORDERS 拼接，
// 不能把 id 追加在末尾，否则请求会打到不存在的路径（返回"系统错误，请联系管理员"）。
const cancelDispatch = (id) => {
  return post(`${API.DELIVERY_ORDERS}/${id}/cancel-dispatch`)
}

// [2026-09-27 产品裁定 docs/design/31 §8.2/§8.3] 把本单的**站间计价**改成「按挂牌价」。
// 只有**卖票站**（本单归属站）调得动 —— 差价由它自己承担，所以改价权只该在它手上（后端判权）。
// {orderId} 在路径中间，走 config/api.js 的构造函数（路径只有那一处定义）。
const priceByListed = (orderId) => {
  return post(API.MANAGER_INTER_STATION_PRICE_LISTED(orderId))
}

// 指定水站外派：目标水站将订单调解退回原归属站
const directedReturn = (id) => {
  return post(`${API.DELIVERY_ORDERS}/${id}/directed-return`)
}

// 原归属站：同意退回（变回普通待分配）
const approveDirectedReturn = (id, requestId) => {
  return post(`${API.DELIVERY_ORDERS}/${id}/directed-return/approve`, { requestId })
}

// 原归属站：拒绝所见申请，保留原配送状态和指派
const rejectDirectedReturn = (id, requestId) => {
  return post(`${API.DELIVERY_ORDERS}/${id}/directed-return/reject`, { requestId })
}

// 原归属站：被退回待确认的订单列表
const getDirectedReturns = () => {
  return get(API.DELIVERY_DIRECTED_RETURNS)
}

// 目标水站：被其他水站**指定外派**给本站的订单列表（首页「外派 → 指定外派」子页签）
const getDirectedIncoming = () => {
  return get(API.DELIVERY_DIRECTED_INCOMING)
}

// 配送员转单（退回站长）：站长同意 -> 变普通待分配
const approveStaffReturn = (id) => {
  return post(`${API.DELIVERY_ORDERS}/return/${id}/approve`)
}

// 配送员转单（退回站长）：站长拒绝 -> 恢复申请前状态（未接单仍待配送，已接单才配送中）
const rejectStaffReturn = (id) => {
  return post(`${API.DELIVERY_ORDERS}/return/${id}/reject`)
}

// ==================== 取消申请（已接单订单的取消须站长审批） ====================

// 站长「审批」页：customer（客户发起）/ station（站内发起）两组待决策申请
const getPendingApprovals = () => {
  return get(API.DELIVERY_PENDING_APPROVALS)
}

// 配送员发起取消申请：订单已被接单，取消需站长同意（不立即取消，仅提交申请）
const requestCancel = (id, data) => {
  return post(`${API.DELIVERY_ORDERS}/${id}/cancel-request`, data || {})
}

// 站长同意取消申请：走完整退款链（退水票/支付/押金、回补库存），订单置已取消
const approveCancelRequest = (id, requestId) => {
  return post(`${API.DELIVERY_ORDERS}/cancel-request/${id}/approve`, { requestId })
}

// 站长驳回取消申请：订单保持原状态，由原配送员继续履约
const rejectCancelRequest = (id, requestId) => {
  return post(`${API.DELIVERY_ORDERS}/cancel-request/${id}/reject`, { requestId })
}

// 站长拒单（简化版）
const stationReject = (id, data) => {
  return post(`${API.DELIVERY_ORDERS}/${id}/station-reject`, data)
}

module.exports = {
  getPendingOrders,
  getDeliveringOrders,
  getCompletedToday,
  getOrderDetail,
  acceptOrder,
  completeOrder,
  getDeliveredUnpaid,
  confirmCollection,
  rejectOrder,
  transferOrder,
  cancelTransferOrder,
  returnToStation,
  reportOrder,
  getTodayStats,
  getDeliveryHistory,
  getTransferRecords,
  getStationDeliveringOrders,
  assignOrder,
  getStaffList,
  getTransferCandidates,
  getAssignedToMe,
  getBarrelRecords,
  respondTransfer,
  getTransferList,
  dispatchOrder,
  resolveOrder,
  getPoolOrders,
  claimPoolOrder,
  getDispatchTracking,
  cancelDispatch,
  stationReject,
  directedReturn,
  approveDirectedReturn,
  rejectDirectedReturn,
  getDirectedReturns,
  getDirectedIncoming,
  approveStaffReturn,
  rejectStaffReturn,
  getPendingApprovals,
  requestCancel,
  approveCancelRequest,
  rejectCancelRequest
}
