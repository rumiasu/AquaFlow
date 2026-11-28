// 水站管理入口列表（站长）—— 只做路由，不做任何业务判断。
//
// [2026-09-26 IA 重排] 三列彩色宫格 → 行列表；五个分组（订单与客户 / 收款与工资 /
// 桶与库存 / 水站设置 / 经营数据）见 docs/design/29-两端体验与视觉改造方案.md §5。
//
// ⚠️ 本页是站长端所有管理功能的**唯一门**：wxml 里每行一个 `data-url`，少一个就是一个功能
// 彻底点不到，而 page_reach_audit.py / audit_wxml_handlers.py **都验不出来**（前者只验目标页
// 是否注册、后者只验处理函数是否存在）。改 wxml 前后必须逐个 data-url 对照。
// ⚠️ 本页有 tabBar 页做目标：「订单管理」→ pages/coordination/index
// （「水站资料」2026-09-19 起指向自己的 station-info 页，不再是 mine）。
// wx.navigateTo 对 tabBar 页会失败（fail 回调里只有一句 errMsg，界面**毫无反应**，
// 站长会以为"点了没反应=坏了"），必须换 wx.switchTab。
// 这里集中分流，不要在 wxml 里给某张卡单独绑另一个方法 —— 下一个加卡的人一定会漏。
const TAB_BAR_PAGES = ['/pages/coordination/index', '/pages/home/index', '/pages/mine/index']
const { get } = require('../../utils/request')
const { API } = require('../../config/api')
const navigation = require('../../utils/navigation')
const {getCatalog}=require('../../api/station-mgmt')

const appearance = require('../../utils/spring-appearance')

Page({
  data: {
    v2SceneFailed: false,
    expandedGroups: {aftercare:false,assets:false,settings:false,reports:false},
    // 关键入口的待办数量，null 表示尚未核对。
    receivablesBadgeCount: null,
    businessWaitingBadgeCount: null,
    barrelReturnBadgeCount: null,
    returnHandoverBadgeCount: null,
    returnStagesAvailable: false,
    assetClaimBadgeCount: null,
    refundDisputeBadgeCount: null,
    stockAlerts: [], stockAlertCount: null, stockOutCount: null,
    badgeLoading: false,
    badgeError: ''
  },

  onShow() {
    appearance.show(this)
    this._managerHidden=false
    navigation.show(this)
    const app = getApp()
    if (!app.canAccessStationBusiness() || !app.isStationManager()) {
      app.routeByRole(true)
      return
    }
    this.loadBadgeCounts()
    this.loadStockAlerts()
  },

  async loadStockAlerts(){
    const app=getApp(), identity=()=>{const u=app.globalData.userInfo||{};return JSON.stringify([app._loginGeneration||0,u.staffId,u.stationId,u.role])}, owner=identity(), seq=this._stockAlertSeq=(this._stockAlertSeq||0)+1
    const current=()=>seq===this._stockAlertSeq&&!this._managerHidden&&owner===identity()&&app.isStationManager()&&app.canAccessStationBusiness()
    this.setData({stockAlerts:[],stockAlertCount:null,stockOutCount:null})
    try {const res=await getCatalog();if(!current()||!res||res.code!==0||!Array.isArray(res.data))return
      const rows=res.data.filter(r=>r.selected&&r.status!==0&&r.status!==2&&r.enabled===1&&r.quantity!==null&&r.quantity!==''&&Number.isInteger(Number(r.quantity))&&Number(r.quantity)>=0&&Number(r.quantity)<20).sort((a,b)=>a.quantity-b.quantity)
      this.setData({stockAlerts:rows.slice(0,3).map(r=>({id:r.id,name:r.name,qty:r.quantity})),stockAlertCount:rows.filter(r=>Number(r.quantity)>0).length,stockOutCount:rows.filter(r=>Number(r.quantity)===0).length})
    }catch(_){ /* Existing task dashboard still works; do not report fake zero. */ }
  },
  onOpenStockAlert(e){
    const row=this.data.stockAlerts.find(r=>Number(r.id)===Number(e.currentTarget.dataset.id)),app=getApp(),stationId=Number((app.globalData.userInfo||{}).stationId)
    if(!row||!stationId||!app.isStationManager()||!app.canAccessStationBusiness())return
    wx.navigateTo({url:'/pages/station-mgmt/products/index?stockProductId='+encodeURIComponent(row.id)+'&stationId='+stationId})
  },
  onHide() { appearance.hide(this); this._managerHidden=true; this._badgeSeq=(this._badgeSeq||0)+1; navigation.hide(this) },
  onUnload() {
    appearance.hide(this)
    navigation.dispose(this)
    this._badgeSeq = (this._badgeSeq || 0) + 1
    this._stockAlertSeq=(this._stockAlertSeq||0)+1
  },

  /**
   * 加载关键入口的待办数量（角标）。
   * 读取失败显示未核对与重试，不能把未知伪装成零。
   * 复用已有 API，不新增接口。
   */
  async loadBadgeCounts() {
    const app=getApp(), g=app.globalData||{}, u=g.userInfo||{}
    const identity=()=>{const a=getApp(),d=a.globalData||{},v=d.userInfo||{};return JSON.stringify([a._loginGeneration||0,!!d.isLogin,v.staffId,v.stationId,v.role,v.bindStatus])}
    const owner=identity()
    const seq = this._badgeSeq = (this._badgeSeq || 0) + 1
    const current=()=>seq===this._badgeSeq && getApp()===app && owner===identity() && !this._managerHidden && app.canAccessStationBusiness() && app.isStationManager()
    if(!current())return
    this.setData({ badgeLoading: true, badgeError: '', receivablesBadgeCount: null,
      businessWaitingBadgeCount: null, barrelReturnBadgeCount: null, returnHandoverBadgeCount: null, returnStagesAvailable: false,
      assetClaimBadgeCount: null, refundDisputeBadgeCount: null })
    try {
      // 2026-10-06：收款流水、退款对象和 INFO 留痕曾被误作三类待办；只认分类汇总。
      const res = await get(API.MANAGER_PENDING_SUMMARY)
      if (!current()) return
      const data = res.data || {}, items = Array.isArray(data.items) ? data.items : []
      const validCount = n => Number.isSafeInteger(n) && n >= 0 ? n : null
      const countOf = key => {
        const rows = items.filter(it => it.key === key)
        return rows.length === 1 && rows[0].available === true ? validCount(rows[0].count) : null
      }
      const receivables = countOf('overdueReceivable'), returns = countOf('barrelReturn'), disputes = countOf('refundDispute')
      const claims = countOf('assetClaim')
      const handover = countOf('returnHandover')
      const returnStagesAvailable = items.some(it => it.key === 'returnHandover')
      const business = validCount(data.businessWaitingTotal)
      this.setData({
        receivablesBadgeCount: receivables, businessWaitingBadgeCount: business,
        barrelReturnBadgeCount: returns, returnHandoverBadgeCount: handover, returnStagesAvailable,
        assetClaimBadgeCount: claims, refundDisputeBadgeCount: disputes,
        badgeError: [receivables, business, returns, claims, disputes].includes(null) || (returnStagesAvailable && handover === null)
          ? '部分待办数量未核对，点击重试' : ''
      })
    } catch (e) {
      if (current()) this.setData({ badgeError: '待办数量未核对，点击重试' })
    } finally { if (current()) this.setData({ badgeLoading: false }) }
  },

  onV2SceneError() { this.setData({ v2SceneFailed: true }) },

  onToggleGroup(e) {
    const key=e.currentTarget.dataset.group
    if (!['aftercare','assets','settings','reports'].includes(key)) return
    this.setData({expandedGroups:{...this.data.expandedGroups,[key]:!this.data.expandedGroups[key]}})
  },

  onNavigate(e) {
    const app=getApp()
    if (!app.isStationManager() || !app.canAccessStationBusiness()) return
    const { url: entry, returnReview } = e.currentTarget.dataset
    const url = returnReview ? entry + '?scope=REVIEW' : entry
    if (!url) return
    if (TAB_BAR_PAGES.indexOf(url) >= 0) {
      navigation.open(url, { owner: this })
      return
    }
    // ⚠️ 页面栈去重：宫格是**常驻入口**，反复进出同一页（尤其"水站资料"这种办完就回头的页）
    // 会把栈堆到 10 层上限，之后 navigateTo 直接失败、界面**毫无反应**。
    // 栈里已有就回退到它 —— 注意 delta 要**算出来**，不能写死 1：
    // 栈可能是 [宫格, 资料页, 营业状态, 宫格]，此时资料页在 2 层之前，退 1 层会落到"营业状态"。
    const route = url.split('?')[0].replace(/^\//, '')
    const pages = getCurrentPages()
    for (let i = pages.length - 1; i >= 0; i--) {
      if (!url.includes('?') && pages[i] && pages[i].route === route) {
        navigation.back(pages.length - 1 - i, { owner: this })
        return
      }
    }
    // 2026-10-06：栈去重看不到正在打开的页；统一保护连点并给超时重试入口。
    navigation.open(url, { owner: this })
  }
})
