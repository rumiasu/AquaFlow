// 站长数据看板（综合报表）
const { getDashboardReport } = require('../../../api/station-mgmt')
const navigation = require('../../../utils/navigation')

const RANGES = [
  { key: 'today', label: '今日' },
  { key: '7d', label: '近7天' },
  { key: '30d', label: '近30天' }
]

// 原生 Canvas 不继承 WXSS 颜色；轴线、文字和图例必须和当前页面一起换色。
const PLOT_COLORS = {
  light: { grid: '#dbe4f2', label: '#465971', ink: '#142641', accent: '#0753ca', segments: ['#0753ca', '#008879', '#526989', '#7d5396', '#67675e'] },
  dark: { grid: '#405e53', label: '#c1d5c9', ink: '#f0f6ef', accent: '#a2e6ce', segments: ['#a2e6ce', '#e1be89', '#8aafcf', '#c9a9bf', '#babab0'] }
}

// 2026-11-10: 历史快照缺失是未知，不得转成零或差评；其余报表仍可阅读。
function bucketNumber(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  if (typeof value === 'string' && !/^\d+$/.test(value)) return null
  const number = Number(value)
  return Number.isSafeInteger(number) && number >= 0 ? number : null
}
function validBucket(row) {
  if (!row) return false
  const qty = row.deliveryBucketQty, count = row.deliveryBucketUnknownOrders
  if (qty === null) return row.deliveryBucketQtyKnown === false && bucketNumber(count) !== null && Number(count) > 0
  if (bucketNumber(qty) === null) return false
  return (row.deliveryBucketQtyKnown === undefined || row.deliveryBucketQtyKnown === true)
    && (count === undefined || bucketNumber(count) === 0)
}
function validBucketComparison(d, summary) {
  if (!d || d.unit !== '桶') return false
  if (d.current !== summary.deliveryBucketQty && !(bucketNumber(d.current) !== null && bucketNumber(d.current) === bucketNumber(summary.deliveryBucketQty))) return false
  if (d.current === null || d.previous === null) return d.known === false
    && (d.current === null || bucketNumber(d.current) !== null)
    && (d.previous === null || bucketNumber(d.previous) !== null)
    && d.deltaDir === 'flat' && (d.good === null || d.good === undefined)
    && typeof d.deltaText === 'string' && d.deltaText.trim().length > 0
  return bucketNumber(d.current) !== null && bucketNumber(d.previous) !== null
    && (d.known === undefined || d.known === true)
}

const appearance = require('../../../utils/spring-appearance')

Page({
  data: {
    loading: true,
    error: '',
    ranges: RANGES,
    range: '7d',
    report: null,
    dashboardArtFailed: false,
    // ===== 图表数据（JS 预计算，模板只取字段） =====
    trendChart: null,          // {labels, values, max}
    trendMetric: 'buckets',
    trendTitle: '下单桶数',
    trendUnit: '桶',
    metricSwitchable: true,
    payChart: null,            // 环形图数据
    hourChart: null,           // {bars:[{label,height,orders}]}
    analysisExpanded: false, recordsExpanded: false, scopeExpanded: false,
    recordsPreviewCount: 3
  },

  onDashboardArtError() {
    this.setData({ dashboardArtFailed: true })
  },

  onLoad(options) {
    if (options && options.range === 'today') this.setData({ range: 'today' })
  },

  onShow() {
    appearance.show(this)
    const app = getApp()
    if (!app.canAccessStationBusiness()) {
      app.routeByRole(true)
      return
    }
    // 页面已经打开时，由页内加载状态反馈报表请求。
    navigation.show(this)
    this.loadData()
  },

  onHide() {
    appearance.hide(this)
    navigation.hide(this)
    this._reportSeq = (this._reportSeq || 0) + 1
  },

  onUnload() {
    appearance.hide(this)
    this.onHide()
    navigation.dispose(this)
  },

  onPullDownRefresh() {
    this.loadData().then(() => wx.stopPullDownRefresh())
  },

  onSpringAppearanceChange() {
    if (this.data.report && !this.data.loading) this.prepareCharts(this.data.report)
  },

  onRangeChange(e) {
    const key = e.currentTarget.dataset.key
    if (!key || key === this.data.range) return
    this.setData({ range: key })
    this.loadData()
  },

  onMetricChange(e) {
    const key = e.currentTarget.dataset.key
    const report = this.data.report
    if (!['buckets', 'orders', 'amount'].includes(key) || key === this.data.trendMetric
        || this.data.loading || !report || !this.data.metricSwitchable) return
    // 2026-10-23：只重画曾把单量按金额曲线显示；同一份报表须同时重算值和标题。
    this.setData({ trendMetric: key }, () => {
      if (this.data.report === report && !this.data.loading) this.prepareCharts(report)
    })
  },

  onToggleScope() {
    this.setData({ scopeExpanded: !this.data.scopeExpanded })
  },

  onToggleRecords() {
    this.setData({ recordsExpanded: !this.data.recordsExpanded })
  },

  async loadData() {
    const seq = this._reportSeq = (this._reportSeq || 0) + 1
    this.setData({ loading: true, error: '', report: null })
    try {
      const res = await getDashboardReport(this.data.range)
      if (seq !== this._reportSeq) return
      if (!res || res.code !== 0 || !res.data) {
        this.setData({ error: (res && res.message) || '报表加载失败', report: null })
        return
      }
      if (seq !== this._reportSeq) return
      const summary = res.data.summary
      const known = value => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== ''))
        && Number.isFinite(Number(value))
      const fields = ['orderCount', 'grossAmount', 'paidAmount', 'newCustomers', 'cancelledOrders']
      const groups = { trend: ['orders', 'amount'], statusDistribution: ['cnt', 'share'], payMethodDistribution: ['cnt', 'share'], topProducts: ['qty', 'revenue', 'share'], topCustomers: ['orders', 'amount'], staffPerformance: ['totalOrders', 'completedOrders', 'completeRate'], hourDistribution: ['orders'] }
      if (!summary || !fields.every(key => known(summary[key])) || !Object.keys(groups).every(key => Array.isArray(res.data[key]) && res.data[key].every(row => row && groups[key].every(field => known(row[field]))))) throw new Error('报表加载不完整，请重试')
      const report = this.decorate(res.data)
      // Canvas位于!loading分支，渲染完成后再绘制，旧报表回调不能覆盖新周期。
      this.setData({ report, loading: false }, () => {
        if (seq === this._reportSeq && this.data.report === report) this.prepareCharts(report)
      })
    } catch (err) {
      if (seq !== this._reportSeq) return
      this.setData({ error: err.message || '加载失败', report: null })
    } finally {
      if (seq === this._reportSeq) this.setData({ loading: false })
    }
  },

  /** 文案/配色/百分比统一在 JS 算好，模板只取字段（wxml 不做计算，避免兼容问题） */
  decorate(r) {
    const money = (v) => v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? '待核实' : Number(v).toFixed(2)
    const s = r.summary || {}

    r.grossAmountText = money(s.grossAmount)
    r.paidAmountText = money(s.paidAmount)
    r.pendingAmountText = money(s.pendingAmount)
    r.avgOrderAmountText = money(s.avgOrderAmount)
    r.completeRate = Number(s.completeRate) || 0
    r.cancelRate = Number(s.cancelRate) || 0

    // 核心指标卡：环比方向/文案由后端给（deltaDir, good），这里只补展示用文本
    const c = r.compare || {}
    // 2026-11-10：旧报表未下发桶快照时，整页被拒。桶数或环比缺证据只影响对应展示。
    const bucketValid = validBucket(s)
    const bucketQty = bucketValid ? bucketNumber(s.deliveryBucketQty) : null
    const bucketComparison = bucketValid && validBucketComparison(c.deliveryBucketQty, s) ? c.deliveryBucketQty : null
    const mk = (key, label, valueText) => {
      const bucketMetric = key === 'deliveryBucketQty'
      const d = (bucketMetric ? bucketComparison : c[key]) || {}
      const unknownBucket = bucketMetric && (!bucketComparison || d.known === false)
      const hasPrevious = (typeof d.previous === 'number' || typeof d.previous === 'string' && d.previous.trim() !== '')
        && Number.isFinite(Number(d.previous))
      const deltaText = typeof d.deltaText === 'string' ? d.deltaText.trim() : ''
      const showComparison = hasPrevious || !!deltaText
      return {
        key, label, valueText,
        showComparison, hasPrevious,
        comparisonPending: !showComparison && (!bucketMetric || bucketQty !== null),
        deltaText,
        deltaDir: unknownBucket ? 'flat' : (d.deltaDir || 'flat'),
        good: unknownBucket ? null : d.good,
        previousText: this.fmtValue(d.previous, d.unit)
      }
    }
    r.metricCards = [
      mk('deliveryBucketQty', '下单桶数', bucketQty === null ? '待核实' : String(bucketQty)),
      mk('orderCount', '订单数', String(Number(s.orderCount) || 0)),
      mk('grossAmount', '订单金额', '¥' + r.grossAmountText),
      // [2026-09-27 产品裁定 1.b，正本 docs/design/32] 标签原为「已收款」——
      // 站长读它 = "本站收到了多少钱"，而这格的算法是"**已付款订单**的金额合计"
      // （payment_status = 2），两者在没有外派、也没有预售时数值相同，所以一直没被看出来。
      // 改的是名字不是算法；口径说明由服务端下发（report.paidAmountNote），前端不自造这句话。
      // 标签取 5 个字是**版式限制**（指标卡那一格只有那么大，22rpx 字号），
      // 完整口径在下面那行说明里 —— 两处合起来读才不会误解。
      mk('paidAmount', '订单已付款', '¥' + r.paidAmountText),
      mk('newCustomers', '新客户', String(Number(s.newCustomers) || 0)),
      mk('cancelledOrders', '取消单', String(Number(s.cancelledOrders) || 0))
    ]
    r.paymentMetric = r.metricCards.find(card => card.key === 'paidAmount')
    r.primaryMetrics = ['orderCount', 'grossAmount', 'deliveryBucketQty']
      .map(key => r.metricCards.find(card => card.key === key))
    r.secondaryMetrics = r.metricCards.filter(card => ['newCustomers', 'cancelledOrders'].includes(card.key))

    r.statusDistribution = (r.statusDistribution || []).map((x, i) => ({
      ...x, idx: i, width: Math.max(4, Number(x.share) || 0)
    }))

    r.topProducts = (r.topProducts || []).map((x, i) => ({
      ...x, idx: i, rank: i + 1,
      qty: Number(x.qty) || 0,
      width: Math.max(4, Number(x.share) || 0),
      revenueText: money(x.revenue)
    }))

    r.topCustomers = (r.topCustomers || []).map((x, i) => ({
      ...x, idx: i, rank: i + 1, amountText: money(x.amount)
    }))

    r.staffPerformance = (r.staffPerformance || []).map((x, i) => {
      const qty = validBucket(x) ? bucketNumber(x.deliveryBucketQty) : null
      return {
        ...x, idx: i,
        totalOrders: Number(x.totalOrders) || 0,
        completedOrders: Number(x.completedOrders) || 0,
        deliveryBucketQty: qty,
        deliveryBucketText: qty === null ? '桶数待核实' : '下单 ' + qty + ' 桶',
        width: Math.min(100, Number(x.completeRate) || 0)
      }
    })

    // [2026-09-19 IA 重组 C2] 原有两行派生字段（owedCustomers / hasPending）只为已删除的
    // 「欠桶客户 TOP」与待收款横幅服务，一并删除。后端响应里仍有这两个字段（不改后端），
    // 前端不再读它 —— 别为了"看起来没浪费"又把它们渲染出来。
    r.hasData = Number(s.orderCount) > 0
    r.comparisonNote = r.comparisonNote || '对比上一周期'
    r.allComparisonsPending = r.metricCards.every(card => !card.showComparison)
    r.emptyTitle = r.range === 'today' ? '截至当前暂无订单' : '所选周期内暂无订单'
    r.emptyCare = r.range === 'today' ? '可切换时间范围查看。' : '可切换时间范围查看。'
    return r
  },

  fmtValue(v, unit) {
    if (v === null || v === undefined || v === '') return '待核实'
    if (unit === '元') return '¥' + Number(v).toFixed(2)
    return String(v) + (unit ? ' ' + unit : '')
  },

  // ==================== 图表数据准备 ====================

  onToggleAnalysis() {
    this.setData({ analysisExpanded: !this.data.analysisExpanded }, () => { if (this.data.analysisExpanded && this.data.report) this.prepareCharts(this.data.report) })
  },
  prepareCharts(report) {
    const today = report.range === 'today'
    const metric = today ? 'buckets' : this.data.trendMetric
    const rows = (today ? report.hourDistribution : report.trend) || []
    const buckets = metric === 'buckets'
    const values = rows.map(row => buckets ? (validBucket(row) ? bucketNumber(row.deliveryBucketQty) : null) : Number(row[metric]))
    const hasUnknown = values.includes(null)
    const hasValues = values.some(value => value !== null)
    const max = Math.max(4, Math.ceil(Math.max(0, ...values) / 4) * 4)
    const title = { buckets: '下单桶数趋势', amount: '订单金额趋势', orders: '订单量趋势' }
    const unit = { buckets: '桶', amount: '元', orders: '单' }
    this.setData({
      trendTitle: today ? '今日下单桶数 · 按小时' : report.label + title[metric],
      trendUnit: unit[metric],
      trendChart: { labels: rows.map(row => row.label), values, max, hasUnknown, hasValues, line: !today && metric !== 'orders' },
      metricSwitchable: !today
    }, () => this.drawTrend())

    // 2) 支付方式环形图
    const pay = report.payMethodDistribution || []
    const palette = (PLOT_COLORS[this.data.appearance] || PLOT_COLORS.light).segments
    const total = pay.reduce((sum, x) => sum + (Number(x.cnt) || 0), 0)
    let acc = 0
    const segs = pay.map((x, i) => {
      const pct = total > 0 ? (Number(x.cnt) || 0) / total : 0
      const seg = {
        methodText: x.methodText,
        cnt: Number(x.cnt) || 0,
        amountText: x.amountText,
        share: Number(x.share) || 0,
        color: palette[i % palette.length],
        start: acc * Math.PI * 2,
        sweep: pct * Math.PI * 2
      }
      acc += pct
      return seg
    })
    this.setData({ payChart: { segs, total, hasData: total > 0 } }, () => this.drawDonut())

    // 3) 时段分布条（任何范围都展示，供排班参考）
    const hours = report.hourDistribution || []
    const hmax = Math.max(1, ...hours.map(h => Number(h.orders) || 0))
    this.setData({
      hourChart: {
        bars: hours.map(h => ({
          label: h.label,
          orders: Number(h.orders) || 0,
          height: Math.round((Number(h.orders) || 0) / hmax * 100)
        })),
        maxCount: hmax
      }
    })
  },

  // ==================== Canvas 绘制 ====================

  getCanvas(id, cb) {
    wx.createSelectorQuery().in(this)
      .select(id)
      .fields({ node: true, size: true })
      .exec((res) => {
        if (!res || !res[0] || !res[0].node) return
        const { node, width, height } = res[0]
        const dpr = (wx.getSystemInfoSync().pixelRatio) || 2
        node.width = width * dpr
        node.height = height * dpr
        const ctx = node.getContext('2d')
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.scale(dpr, dpr)
        cb(ctx, width, height)
      })
  },

  drawTrend() {
    const chart = this.data.trendChart
    if (!chart || !chart.hasValues) return
    this.getCanvas('#trendCanvas', (ctx, w, h) => {
      if (chart !== this.data.trendChart) return
      const colors = PLOT_COLORS[this.data.appearance] || PLOT_COLORS.light
      ctx.clearRect(0, 0, w, h)
      const padL = 34, padR = 12, padT = 16, padB = 26
      const cw = w - padL - padR
      const ch = h - padT - padB
      const n = chart.values.length
      const max = Math.max(1, chart.max)

      // 网格 + 纵轴刻度
      ctx.strokeStyle = colors.grid
      ctx.fillStyle = colors.label
      ctx.lineWidth = 1
      ctx.font = '12px sans-serif'
      ctx.textAlign = 'right'
      ctx.textBaseline = 'middle'
      for (let i = 0; i <= 4; i++) {
        const y = padT + ch * i / 4
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke()
        ctx.fillText(String(Math.round(max * (4 - i) / 4)), padL - 6, y)
      }

      const slot = cw / n
      if (!chart.line) {
        // 柱状
        const barW = Math.max(2, Math.min(26, slot * 0.6))
        chart.values.forEach((v, i) => {
          if (v === null) return
          const bh = max > 0 ? (v / max) * ch : 0
          const x = padL + slot * i + (slot - barW) / 2
          const y = padT + ch - bh
          ctx.fillStyle = v > 0 ? colors.accent : colors.grid
          this.roundRect(ctx, x, y, barW, Math.max(bh, 1), Math.min(3, barW / 2))
          ctx.fill()
        })
      } else {
        ctx.strokeStyle = colors.accent
        ctx.lineWidth = 2
        ctx.fillStyle = colors.accent
        let previous = null
        chart.values.forEach((value, i) => {
          const point = value === null ? null : { x: padL + slot * (i + 0.5), y: padT + ch * (1 - value / max) }
          if (point) {
            if (previous) {
              ctx.beginPath()
              ctx.moveTo(previous.x, previous.y)
              ctx.lineTo(point.x, point.y)
              ctx.stroke()
            }
            ctx.beginPath()
            ctx.arc(point.x, point.y, 2.5, 0, Math.PI * 2)
            ctx.fill()
          }
          previous = point
        })
      }

      // 横轴标签（点太多时隔一个显示）
      ctx.fillStyle = colors.label
      ctx.textAlign = 'center'
      ctx.textBaseline = 'top'
      const skip = n > 16 ? 3 : (n > 8 ? 2 : 1)
      chart.labels.forEach((lb, i) => {
        if (i % skip !== 0 && i !== n - 1) return
        ctx.fillText(lb, padL + slot * i + slot / 2, padT + ch + 6)
      })
    })
  },

  drawDonut() {
    const chart = this.data.payChart
    if (!chart || !chart.hasData) return
    this.getCanvas('#payCanvas', (ctx, w, h) => {
      const colors = PLOT_COLORS[this.data.appearance] || PLOT_COLORS.light
      ctx.clearRect(0, 0, w, h)
      const cx = w / 2, cy = h / 2
      const r = Math.min(w, h) / 2 - 6
      const ring = r * 0.38
      const rad = r - ring / 2
      ctx.lineWidth = ring
      chart.segs.forEach(s => {
        ctx.beginPath()
        ctx.strokeStyle = s.color
        ctx.arc(cx, cy, rad, s.start - Math.PI / 2, s.start + s.sweep - Math.PI / 2)
        ctx.stroke()
      })
      ctx.fillStyle = colors.ink
      ctx.font = 'bold 16px sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(String(chart.total), cx, cy - 8)
      ctx.fillStyle = colors.label
      ctx.font = '12px sans-serif'
      ctx.fillText('总单数', cx, cy + 10)
    })
  },

  roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2)
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.arcTo(x + w, y, x + w, y + h, r)
    ctx.arcTo(x + w, y + h, x, y + h, r)
    ctx.arcTo(x, y + h, x, y, r)
    ctx.arcTo(x, y, x + w, y, r)
    ctx.closePath()
  }
})
