const { showBusinessModal } = require('../../utils/business-dialog')
const { customerNotePreview } = require('../../utils/customer-note')
const { deadlineParts, canReorder, orderPayDisplay } = require('../../pages/order/visual')
const { formatTime } = require('../../utils/format')
const { withItemUnits } = require('../../utils/order-item-view')
const { cancelView, cancelResultText, unconfirmedCancel } = require('../../utils/customer-cancel-view')
const { captureSession, isCurrentSession } = require('../../utils/token')
const { cancelOrder, getOrderDetail } = require('../../api/order')

// 仅生成取消反馈文案；保留原错误及其结果未知标记，由原流程判断。
function cancelErrorText(error) {
  const message = error && typeof error.message === 'string' ? error.message.trim() : ''
  const unknown = '取消结果尚未确认，请重新查询订单'
  if (error && error.resultUnknown) return unknown
  return /[\u3400-\u9fff]/.test(message)
    && !/(?:Exception|Error:|HTTP\s*\d*|\bat\s+\S+\(|\bSQL\b|\bSELECT\b|\bINSERT\b|\bUPDATE\b|\bDELETE\b|https?:\/\/|request:fail|errno|stack|[A-Z][A-Z_]{5,})/.test(message)
    ? message : unknown
}

Component({
  properties: {
    order: { type: Object, value: {} },
    appearance: { type: String, value: 'light' },
    trackDetail: { type: Boolean, value: false },
    actionsSuspended: { type: Boolean, value: false }
  },

  data: {
    displayItems: [],
    amountKnown: false,
    amountText: '',
    createTimeText: '',
    addressText: '',
    thumbnail: '',
    customerNotePreview: '',
    statusText: '',
    statusClass: '',
    payStatusText: '',
    payStatusClass: '',
    canRepay: false,
    canReorder: false,
    canCancel: false,
    cancelReview: false,
    cancelLabel: '',
    repayLabel: '去支付'
  },

  lifetimes: {
    detached() { this._detached = true; this._cancelFlight = null }
  },

  observers: {
    'order': function (order) {
      if (!order) {
        this.setData({ canCancel: false, cancelReview: false, cancelLabel: '', canRepay: false, canReorder: false, displayItems: [], customerNotePreview: '',
          statusText: '', statusClass: '', payStatusText: '', payStatusClass: '', amountKnown: false, amountText: '', createTimeText: '', addressText: '', thumbnail: '' })
        return
      }
      // 订单状态与支付态文案、支付入口均由后端计算下发（Orders 派生字段 statusText /
      // payStateText / canRepay / repayLabel）。前端只按状态编码选配色，
      // 不再维护 status -> 文案映射，避免两端各写一套导致漂移。
      const statusClassMap = {
        1: 'warning', 2: 'primary', 3: 'success', 4: 'success', 5: 'cancelled'
      }
      const statusClass = statusClassMap[order.status] || 'default'
      const payClassMap = {
        UNPAID: 'other',
        PENDING: 'warning',
        PAID: 'paid',
        REFUNDED: 'other',
        CANCELLED: 'other'
      }
      const cancel = cancelView(order)
      const sameRecovery = this._cancelReviewId === String(order.id)
      if (!sameRecovery || !cancel.canCancel) this._cancelReviewId = null
      const cancelReview = sameRecovery && cancel.canCancel
      // 展示只读已有金额：有效零值仍显示，缺失或畸形值不冒充0元。
      const isTicket = order.ticketCashAmount != null || Number(order.paymentMethod) === 3
      const amount = isTicket ? order.ticketCashAmount : (order.amount != null ? order.amount : order.totalAmount)
      const numeric = typeof amount === 'number' || (typeof amount === 'string' && /^-?\d+(?:\.\d+)?$/.test(amount.trim()))
      const amountKnown = numeric && Number.isFinite(Number(amount)) && Math.abs(Number(amount)) < 1e21
      const date = order.createTime ? new Date(order.createTime) : null
      const address = String(order.addressSnapshot || order.addressDetail || '').trim()
      const photo = order.firstProductImageUrl || ''
      this.setData({
        displayItems: withItemUnits(order.items),
        deadline: deadlineParts(order.deliveryDeadlineText),
        addressText: address,
        thumbnail: photo === '/assets/product/barrel-neutral-template.webp' ? '' : photo,
        amountKnown, amountText: amountKnown ? Number(amount).toFixed(2) : '',
        amountLabel: isTicket ? '其他费用合计' : '',
        createTimeText: date && Number.isFinite(date.getTime()) ? formatTime(order.createTime) : '',
        customerNotePreview: customerNotePreview(order),
        statusText: order.statusText || '',
        statusClass,
        payStatusText: orderPayDisplay(order).stateText,
        payStatusClass: payClassMap[order.payState] || 'other',
        canRepay: !cancelReview && !!order.canRepay,
        canReorder: canReorder(order),
        canCancel: !cancelReview && cancel.canCancel,
        cancelReview,
        cancelLabel: cancel.label,
        repayLabel: order.repayLabel || '去支付'
      })
    }
  },

  methods: {
    onThumbnailError(e) {
      const { id, src } = e.currentTarget.dataset
      if (this.data.order && String(this.data.order.id) === String(id) && this.data.thumbnail === src) {
        this.setData({ thumbnail: '' })
      }
    },
    onOrderTap() {
      if (this.data.trackDetail) {
        this.triggerEvent('detailopen', { orderId: this.data.order.id })
        return
      }
      wx.navigateTo({ url: `/pages/order/detail?id=${this.data.order.id}` })
    },
    onReorder() {
      if (this.data.actionsSuspended) return
      this.triggerEvent('reorder', { order: this.data.order })
    },
    onPayNow() {
      if (this.data.actionsSuspended || this._cancelFlight || this.data.cancelReview) return
      this.triggerEvent('pay', { order: this.data.order })
    },
    onCancel() {
      const order = this.data.order && { ...this.data.order }, view = cancelView(order)
      if (!order || !order.id || !this.data.canCancel || !view.canCancel || this.data.actionsSuspended || this._cancelFlight || this._detached) return
      const session = captureSession(), flight = {}
      if (!session.loggedIn || !session.customerId) return
      this._cancelFlight = flight
      const current = () => this._cancelFlight === flight && !this._detached && !this.data.actionsSuspended && isCurrentSession(session)
        && this.data.order && String(this.data.order.id) === String(order.id)
        && this.data.order.status === order.status && this.data.order.canCancel === true
      const release = () => { if (this._cancelFlight === flight) this._cancelFlight = null }
      let submitted = false
      showBusinessModal({ confirmColor: '#1264D6', cancelColor: '#637083',
        title: view.title,
        content: view.content,
        confirmText: view.confirmText,
        fail: release,
        success: async (res) => {
          if (submitted) return
          if (!res.confirm || !current()) { release(); return }
          submitted = true
          try {
            try { await cancelOrder(order.id) }
            catch (err) {
              if (err && err.businessRejected === true) {
                if (current()) wx.showToast({ title: cancelErrorText(err), icon: 'none' })
                return
              }
              // No reliable response: only read the original order, never repeat the write.
            }
            if (!current()) return
            let fresh = null
            try {
              const result = await getOrderDetail(order.id)
              const row = result && result.data
              if (row && String(row.id) === String(order.id)) fresh = row
            } catch (_) { /* No authoritative confirmation; keep the card read-only. */ }
            if (!current()) return
            const message = cancelResultText(fresh, order)
            const needsReview = message === unconfirmedCancel
            this._cancelReviewId = String(order.id)
            this.setData({ canCancel: false, canRepay: false, cancelReview: needsReview })
            wx.showToast({ title: message, icon: 'none' })
            if (!needsReview) this.triggerEvent('cancel', { order })
          } finally {
            release()
          }
        }
      })
    }
  }
})
