const { get, post, request } = require('../utils/request')
const { API } = require('../config/api')
const { withOnlinePayment } = require('../utils/payment-channel')
const { captureSession, isCurrentSession } = require('../utils/token')
const orderIntent = require('../utils/orderIntent')

const getOrders = (params = {}) => {
  // customerId 从 JWT 获取，不再前端传参
  const session = captureSession()
  return get(API.ORDERS, params).then(result => {
    const rows = Array.isArray(result) ? result : result && result.data
    // 只归并实际读到的本人精确 key；第一页为空或没命中不代表原单不存在。
    if (isCurrentSession(session) && Array.isArray(rows)) rows.forEach(order => orderIntent.reconcileKnownOrder(order, session))
    return result
  })
}

const getOrderDetail = (id) => {
  const session = captureSession()
  return get(`${API.ORDERS}/${id}`).then(result => {
    const order = result && result.data
    if (isCurrentSession(session) && order && String(order.id) === String(id)) orderIntent.reconcileKnownOrder(order, session)
    return result
  })
}

const createOrder = (data) => {
  // customerId/source 等由各业务页显式传入，这里不做覆盖
  return post(API.CREATE_ORDER, data)
}

const paymentFlights = new Map()
const createPayment = (data, channel = {}) => {
  const { orderId, ...rest } = data
  // 2026-10-26：页面各自的 paying 标记挡不住列表/详情同时付款；跨页面按原会话、原单单飞。
  // 超时后仍重试原 orderId，服务端订单锁和唯一键负责持久幂等。
  const session = captureSession()
  const key = `${session.epoch}:${orderId}`
  const existing = paymentFlights.get(key)
  if (existing) return existing
  const flight = withOnlinePayment(data, () => post(`${API.PAYMENTS}`, { orderId, ...rest }), channel)
  const result = flight.then(value => {
    paymentFlights.delete(key)
    return value
  }, error => {
    paymentFlights.delete(key)
    throw error
  })
  paymentFlights.set(key, result)
  return result
}

const cancelOrder = (id) => {
  return request({ url: `${API.ORDERS}/${id}/customer-cancel`, method: 'PUT', retryUnauthorized: false, reportSystemFailure: false })
}

const getMyLatestStation = () => {
  return get(API.MY_STATION)
}

module.exports = { getOrders, getOrderDetail, createOrder, createPayment, cancelOrder, getMyLatestStation }
