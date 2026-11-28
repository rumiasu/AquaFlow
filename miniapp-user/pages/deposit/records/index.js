// 押金流水（顾客查自己在本站的押金变动）。
//
// 后端契约（DepositRecordController.java:56-63，2026-09-18 核对）：
//   · stationId **必传**；缺失时返回 code=1 + message「请选择水站」，**不是**空列表、也不是全部数据。
//   · 返回的是**裸数组**（Result<List<DepositRecord>>），没有分页对象 —— 别去找 records 字段。
//   · 排序由后端给出（DepositRecordMapper.listByCustomerAndStation：order by create_time desc），前端不再排。
//
// 金额一律**原样展示正负**：扣减类流水在后端以负数落库（DepositRecordServiceImpl.java:56-64），
// 这是对账等式1「余额 == SUM(deposit_record.amount)」的前提。
// **禁止 Math.abs** —— 那会让「退押金 -60」和「入账 +60」在界面上长得一模一样，
// 而本页存在的唯一理由就是回答"余额为什么变"。
//
// 类型中文文案由后端下发（entity/DepositRecord.java 的派生 getter getTypeText() → constant/DepositType.textOf，
// 与 Orders.getStatusText / PaymentRecord.getMethodText 同一路数）。**前端绝不自建 type→中文 映射表**：
// 历史上两端各写一套，后端调口径前端不跟随（PayMethod 的 2=水票/2=现金 写反曾导致新客下单 100% 失败，见 AGENTS.md §6）。
// 该 getter 是 2026-09-18 随本页一起补的；**后端必须重启后才下发生效**（部署时前后端一起上）。
// 拿不到 typeText 时本页明确提示类型未提供，**不会**退化成自己编的中文。
//
// 路径常量按本仓惯例写在页面顶部：本批不允许改 config/api.js 与 api/*.js，故直接走 utils/request。
// 资产查看站由 asset-view-station 统一管理，与桶详情、我的资产共用只读查看范围。
// 必须同源，否则「余额」与「解释余额的流水」会来自两个水站，
// 客户看到的就是"余额没变但流水在动"。

const { get } = require('../../../utils/request')
const assetViewStation = require('../../../utils/asset-view-station')
const { formatMoney, formatTime } = require('../../../utils/format')
const { isCurrentSession } = require('../../../utils/token')

const DEPOSIT_RECORDS = '/api/deposit-records'

// 时间缺失或无法解析时不显示 NaN；有效时间仍使用项目原格式。
function recordTime(value) {
  if (value == null || (typeof value !== 'string' && typeof value !== 'number')
    || (typeof value === 'string' && !value.trim()) || !Number.isFinite(new Date(value).getTime())) return '日期未提供'
  return formatTime(value) || '日期未提供'
}

// 只为相邻同日记录添加标题；保留服务端顺序、金额和原时间文案。
function dateHeaders(records) {
  let previous = null
  return records.map(record => {
    const match = /^(\d{4}-\d{2}-\d{2})\s/.exec(record.timeText || '')
    const dateLabel = match ? match[1] : '日期未提供'
    const showDateHeader = dateLabel !== previous
    previous = dateLabel
    return { ...record, dateLabel, showDateHeader }
  })
}

const appearance = require('../../../utils/spring-appearance')

Page({
  data: {
    loading: true,
    loaded: false,
    needLogin: false,
    records: [],
    // 展示可读失败说明，保留原错误对象；与“确实没有流水”分开渲染。
    // 「界面空白」与「确实没有」无法区分是本仓惯犯（AGENTS.md §8.22）——
    // 这里失败走 error-card，空列表走 empty，两条路径在 wxml 里互斥。
    errorText: '',
    // 本地判断的"没选水站"，只用来决定是否给「去选水站」按钮；
    // 提示文案仍然由后端下发（前端不复制「请选择水站」这句话，后端改文案这里自动跟随）。
    needStation: false,
    stationName: ''
  },

  onLoad(options) { assetViewStation.init(this, options) },
  onShow() { appearance.show(this); assetViewStation.activate(this); return this.loadRecords() },
  onHide() { appearance.hide(this); assetViewStation.suspend(this) },
  onUnload() { appearance.hide(this); assetViewStation.suspend(this) },
  onAssetStationChange(e) { if (assetViewStation.select(this, e.detail)) return this.loadRecords() },

  onPullDownRefresh() {
    this.loadRecords().then(() => wx.stopPullDownRefresh())
  },

  async loadRecords() {
    const context = assetViewStation.beginRead(this)
    const stationId = context.stationId
    const needLogin = !context.session.loggedIn || !context.session.customerId
    this.setData({ needLogin })
    if (needLogin) { this.setData({ records: [], loaded: false, loading: false, errorText: '请先登录后查看本人押金流水。' }); return }
    const keep = this._recordsScope && this._recordsScope.stationId === stationId
      && isCurrentSession(this._recordsScope.session) && this.data.loaded
    if (!keep) this.setData({ records: [], loaded: false })
    this.setData({
      loading: true,
      errorText: '',
      needStation: !stationId
    })
    try {
      // stationId 缺失时**故意照发**（utils/request 会过滤掉 null 的 query 参数）：
      // 让后端自己说「请选择水站」，前端不自造文案。
      const res = await get(DEPOSIT_RECORDS, stationId ? { stationId } : {})
      if (!assetViewStation.current(this, context)) return
      if (!res || res.code !== 0 || !Array.isArray(res.data) || res.data.some(r => !r
        || !['number','string'].includes(typeof r.amount) || typeof r.amount === 'string' && !r.amount.trim()
        || !Number.isFinite(Number(r.amount)))) throw new Error('押金流水暂未加载，请重试')
      const list = res.data
      this._recordsScope = context
      this.setData({ records: dateHeaders(list.map(r => this.decorate(r))), loaded: true })
    } catch (err) {
      if (assetViewStation.current(this, context)) {
        const denied = /无权|权限|登录/.test(err && err.message || '')
        this.setData({ records: keep && !denied ? this.data.records : [], loaded: !!keep && !denied,
          errorText: !stationId ? '请先选择要查看的水站。' : denied ? '当前账号无法查看本站押金流水，请核对账号和水站。'
            : (keep ? '刷新失败，以下为上次读取的流水。' : '') + '押金流水暂未加载，请重试。' })
      }
    } finally {
      if (assetViewStation.current(this, context)) this.setData({ loading: false })
    }
  },

  // 纯展示预处理：wxml 不能调 Page 方法，也不能用 Math./Date.（见 AGENTS.md §6），
  // 所以金额文案、正负号、时间文案都在这里算好。
  decorate(record) {
    const amount = record.amount
    const num = (amount === null || amount === undefined) ? 0 : Number(amount)
    return {
      id: record.id,
      // 正负号来自后端落库值（增加为正、扣减为负），这里只给正数补一个显示用的 '+'，
      // 没有任何算术、更没有取绝对值。
      amountText: (num > 0 ? '+' : '') + formatMoney(amount),
      amountState: num > 0 ? 'in' : (num < 0 ? 'out' : 'flat'),
      // 类型只取原文或明确缺失；方向按原带符号金额呈现，不自建类型映射。
      typeText: record.typeText || '类型未提供',
      directionText: num > 0 ? '增加' : num < 0 ? '扣减' : '金额未变化',
      timeText: recordTime(record.createTime),
      note: record.note || '',
      orderText: record.relatedOrderId ? ('订单 #' + record.relatedOrderId) : ''
    }
  },

  onGoSelectStation() {
    // 本页切换只改变资产查看范围；首页与商品页仍负责下单站选择。
    const picker = this.selectComponent('#asset-station-view')
    if (picker) picker.openPicker()
  },

  onRetry() {
    this.loadRecords()
  },
  onLogin() { wx.navigateTo({ url: '/pages/login/index' }) }
})
