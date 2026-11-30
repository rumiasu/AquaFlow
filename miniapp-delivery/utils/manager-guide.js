const guideSteps = [
  { target: 'status', icon: 'building', title: '今天能接单了吗？', text: '点首页左上角的营业状态，查看营业时间和开站准备。还有必填项时，点「看水站状态」查看并补齐。', detail: '已经开站，也可以从这里查看当前设置。', action: '看水站状态' },
  { target: 'products', icon: 'products', title: '新到一批水，记在哪里？', text: '在「商品库存」找到这款水，点「补货 / 盘点」。到货填这次新到的数量，盘点填实际数到的总数。', detail: '改价时先核对规格，再点「改售价」。', action: '去商品库存' },
  { target: 'phone', icon: 'phone', title: '顾客打电话订水', text: '代客下单时，先找客户和门牌，再选水。提交前，和顾客核对数量、金额和付款方式。', detail: '需要送前打电话，就记在「配送备注」里。', action: '去代客下单' },
  { target: 'orders', icon: 'truck', title: '这单派给哪位师傅？', text: '首页打开「待分配」，核对门牌和商品，再从名单里选师傅。姓名旁可以看待接和在送的单数。', detail: '派出后，可从「查全部订单」看这单由谁配送。', action: '看待分配订单' },
  { target: 'payments', icon: 'wallet', title: '收到的钱，怎样记？', text: '在「确认收款」打开这一笔，核对订单、金额和实际到账情况，收齐后再确认。', detail: '师傅只收到一部分时，先看原单的上报记录。', action: '看待确认收款' },
  { target: 'returns', icon: 'barrel', title: '顾客申请退桶押金', text: '打开退还申请，先看商品、份数和应交桶数。需要收桶时，再按已确认的安排交接。', detail: '交桶和退款分别留有记录，进度在原申请里查看。', action: '看退还申请' }
]

function guideStorageKey(user) {
  return user && user.staffId && user.stationId
    ? `manager-guide-v1:${user.staffId}:${user.stationId}` : ''
}

module.exports = { guideSteps, guideStorageKey }
