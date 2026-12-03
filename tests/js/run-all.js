/**
 * 小程序「流程测试」总跑（契约要求："实际执行页面处理函数并模拟 API/微信回调，
 * 断言请求次数、键、跳转和状态"，而不是 grep 某个字符串）。
 *
 * 跑法：node tests/js/run-all.js
 *
 * 为什么不用 npm 框架：本仓没有 node_modules、两端小程序也没有构建步骤，
 * 引框架就要连带引入依赖与打包配置。这里用 Node 内置能力做最小骨架（见 harness.js）。
 */

const { spawnSync } = require('child_process')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { registryProblems, completion } = require('./suite-registry')

const SUITES = [
  { file: 'cancel-write-transport.test.js', name: 'order cancellation write transport' },
  { file: 'cash-cancel-refund-copy.test.js', name: 'cash cancellation refund status and copy' },
  { file: 'add-product-single-form.test.js', name: 'station single-form product creation' },
  { file: 'inventory-promotion-entry.test.js', name: 'inventory promotion entry' },
  { file: 'mixed-promotion-first-paint.test.js', name: 'mixed promotion first paint' },
  { file: 'mixed-promotion-inventory-handoff.test.js', name: 'mixed promotion inventory handoff' },
  { file: 'station-promotion-functional.test.js', name: 'station promotion save and receipt safety' },
  { file: 'station-promotion-poster.test.js', name: 'station poster amount, export and late rendering' },
  { file: 'staff-mixed-promotion.test.js', name: '站长混款促销选品、分档、海报与代客下单' },
  { file: 'promotion-entry-draft.test.js', name: '混款促销单品入口、分档草稿、结果核对与商品筛选' },
  { file: 'station-discovery.test.js', name: 'scoped station discovery, map city controls and stale context boundaries' },
  { file: 'customer-pending-return.test.js', name: 'customer return confirmation reminders and direct entry' },
  { file: 'customer-workflow-links.test.js', name: 'customer list checkout, asset station links and return handoff' },
  { file: 'delivery-home-address-navigation.test.js', name: 'delivery home snapshot address and navigation' },
  { file: 'delivery-detail-address-navigation.test.js', name: 'delivery detail snapshot address and navigation' },
  { file: 'mine-barrel-stats.test.js', name: 'mine statistics use barrel quantities with scoped sources and unknown-state recovery' },
  { file: 'staff-order-delivery-handoff.test.js', name: 'phone order success navigation and delivery task handoff' },
  { file: 'delivery-task-read-recovery.test.js', name: 'delivery task stale reads and action confirmation recovery' },
  { file: 'manager-entry-navigation.test.js', name: 'manager workbench and application tab navigation' },
  { file: 'cross-station-order-navigation.test.js', name: 'cross-station order detail navigation and event boundaries' },
  { file: 'manager-order-priority.test.js', name: 'manager pending-order hierarchy, collection facts and cross-station scope' },
  { file: 'payment-record-navigation.test.js', name: 'payment record navigation with current access checks' },
  { file: 'delivery-config-concurrency.test.js', name: 'delivery fee snapshots and stale draft recovery' },
  { file: 'selected-address-account.test.js', name: 'customer selected address account isolation' },
  { file: 'submitted-cart-flow.test.js', name: 'confirmed cart consumption' },
  { file: 'companion-orders-pagination.test.js', name: 'active companion order pagination' },
  { file: 'barrel-product-limit.test.js', name: 'per-product return quantity limit' },

  { file: 'order-copy-card-separation.test.js', name: '客户订单与桶押金入口文案、异常独立订单卡片' },
  { file: 'ticket-service-fee-ui.test.js', name: '水票服务费、单次配送权益和分项退款' },
  { file: 'account-history-entry.test.js', name: '两端低频历史申请入口、只读视图和身份隔离' },
  { file: 'self-payroll-history.test.js', name: '本人历史收益日期、工资单游标分页与只读明细、身份隔离' },
  { file: 'night-workflow-regressions.test.js', name: '补偿单次编排、未知结果核对、画像刷新与无需补偿结案' },
  { file: 'delivery-problem-receipts.test.js', name: 'delivery problem receipt state, errors and session guards' },
  { file: 'case-handling-page.test.js', name: '核实结案与顾客可见反馈、版本与未知结果恢复' },
  { file: 'barrel-exception-entry-refresh.test.js', name: '桶异常真实办理入口、按钮对比度、角色与返回刷新' },
  { file: 'workflow-entry-regression.test.js', name: '异常与欠桶办理入口及首页统计间距' },
  { file: 'dispatch-offer-consent.test.js', name: '外派报价原确认版本与旧服务能力拒绝' },
  { file: 'address-explicit-clear.test.js', name: '地址显式清空、版本路由与真实回执' },
  { file: 'save-result-feedback.test.js', name: '资料写入成功、缓存失败与结果未知读回' },
  { file: 'delivery-history-pagination.test.js', name: 'delivery history pagination and stale response recovery' },
  { file: 'guest-station-guide.test.js', name: 'guest station guide loading and session isolation' },
  { file: 'suite-registration.test.js', name: 'suite discovery, exclusions and completion negative controls' },
  { file: 'secret-scan-fail-closed.test.js', name: 'secret scanner distinguishes clean grep from execution failure' },
  { file: 'approved-asset-pages.test.js', name: 'approved asset page contracts' },
  { file: 'delivery-g04-typography-contrast.test.js', name: 'delivery typography and contrast' },
  { file: 'fee-sheet-redesign.test.js', name: 'fee sheet presentation' },
  { file: 'ordinary-form-retry.test.js', name: 'ordinary form retry and confirmed cancellation' },
  { file: 'plain-user-copy.test.js', name: 'plain-language business feedback' },
  { file: 'product-phone-feedback.test.js', name: 'product phone feedback' },
  { file: 'product-simple-upload.test.js', name: 'product simple upload' },
  { file: 'scene-retry.test.js', name: 'scene image retry' },
  { file: 'spring-appearance.test.js', name: 'system light/dark switching, persisted overrides, and appearance entry' },
  { file: 'station-status-loading.test.js', name: 'station loading state' },
  { file: 'station-delivery-hours.test.js', name: 'station delivery-hour drafts and saved status' },
  { file: 'ui-scene.test.js', name: 'UI scene fallback and signed reference' },
  { file: 'login-wordmark.test.js', name: 'approved login wordmark and readable fallback' },
  { file: 'packaging-subpackages.test.js', name: 'subpackage routes, dependencies and brand assets' },
  { file: 'temporary-test-login.test.js', name: '临时测试登录环境、凭据清理、身份与迟到回调' },
  { file: 'layout-order-recovery.test.js', name: '未知提交底栏实测与销毁回调隔离' },
  { file: 'layout-shared-cascade.test.js', name: '共享动作宽度与表单间距级联回归' },
  { file: 'station-barrel-phone-layout.test.js', name: '真机管理入口宽度与桶资产商品图、站别隔离' },
  { file: 'role-notes-increment.test.js', name: '快捷备注原文保留、轻角色分组与原有权限导航' },
  { file: 'u22-date-display.test.js', name: '押金流水合法与缺失日期、相邻分组及金额顺序' },
  { file: 'visual-v2-contract.test.js', name: '视觉v2双色兼容、真实队列与待办、完整管理路由及图片回退' },
  { file: 'claim-photo-transport.test.js', name: '认领照片私有上传传输、会话与原凭据恢复' },
  { file: 'profile-claim-hierarchy.test.js', name: 'profile requests and optional claim photo hierarchy' },
  { file: 'staff-account-request-ui.test.js', name: 'staff profile request states and recovery controls' },
  { file: 'mine-service-hierarchy.test.js', name: '我的资产层级、资料入口与反馈恢复边界' },
  { file: 'copy-clarity-boundaries.test.js', name: '精简界面说明并保留付款及退款状态边界' },
  { file: 'station-pricing-confirmation.test.js', name: '本站首次定价、保存确认、零押金与失败保留' },
  { file: 'ds-qwen-crosscheck.test.js', name: '配送图标、补货权限与金额空值' },
  { file: 'ds-qwen-mediation-recovery.test.js', name: '配送调解结果未知及恢复' },
  { file: 'glm-unknown-money.test.js', name: '商品及货到付款金额未知与真实零值展示' },
  { file: 'business-dialog.test.js', name: '业务弹窗明确字段、编辑初值、队列与安全原生回退' },
  { file: 'shared-delivery-dialog.test.js', name: '配送问题缺省派发接入真实共享弹层与取消/身份保护' },
  { file: 'shared-product-controls.test.js', name: '两端商品选择、未知价格与整数草稿共享合同' },
  { file: 'shared-draft-guard.test.js', name: '原生离页提示不可用时的隔离草稿保留合同' },
  { file: 'duplicate-page-methods.test.js', name: '导航和业务动作禁止重复 Page 方法覆盖' },
  { file: 'shared-draft-session-cleanup.test.js', name: '集成回归：shared-draft-session-cleanup' },
  { file: 'da-session-drafts-v3.test.js', name: '集成回归：da-session-drafts-v3' },
  { file: 'ut-transaction-assets.test.js', name: '集成回归：ut-transaction-assets' },
  { file: 'argon-interactions-crosscheck.test.js', name: '资产切站、真实弹层与收款确认交叉复核' },
  { file: 'ut-shared-dialog-contract.test.js', name: '集成回归：ut-shared-dialog-contract' },
  { file: 'station-profile-atomic.test.js', name: 'station profile address and coordinates' },
  { file: 'station-profile-save-recovery.test.js', name: 'station profile save feedback and safe readback' },
  { file: 'df-package-flows.test.js', name: '集成回归：df-package-flows' },
  { file: 'address-fusion-local.test.js', name: '地址选点、门牌与列表管理' },
  { file: 'ua-address-company-guards.test.js', name: 'U-A 地址与企业编辑身份保护' },
  { file: 'ua-draft-navigation.test.js', name: 'U-A 草稿、取消与页面导航保护' },
  { file: 'ua-template-quantity.test.js', name: 'U-A 常用订水整数提交保护' },
  { file: 'ua-f-claim-components.test.js', name: 'U-A 共享控件与隔离草稿：ua-f-claim-components' },
  { file: 'ua-f-components-drafts.test.js', name: 'U-A 共享控件与隔离草稿：ua-f-components-drafts' },
  { file: 'ua-f-template-privacy.test.js', name: 'U-A 共享控件与隔离草稿：ua-f-template-privacy' },
  { file: 'ua-personal-draft-guard.test.js', name: 'U-A 共享控件与隔离草稿：ua-personal-draft-guard' },
  { file: 'ua-service-account-draft.test.js', name: 'U-A 共享控件与隔离草稿：ua-service-account-draft' },
  { file: 'da-draft-protection.test.js', name: 'D-A 页面草稿与身份隔离' },
  { file: 'da-page-regressions.test.js', name: 'D-A 辅助与审核页面回归' },
  { file: 'da-session-actions.test.js', name: 'D-A 会话与一次操作保护' },
  { file: 'do-package-risk.test.js', name: 'D-O 读取失败、草稿与动作边界回归' },
  { file: 'd26-product-selector.test.js', name: 'D26 商品选择与原请求保护' },
  { file: 'da-product-selector-v2.test.js', name: 'D20 商品选择接入合同' },
  { file: 'da-dialog-contract-v2.test.js', name: 'D21 确认、取消与原生回退' },
  { file: 'photo-recovery-presentation.test.js', name: '照片成功无核实任务、异常证据折叠保留' },
  { file: 'profit-visual-feedback.test.js', name: '利润报表合作款、口径折叠与今日送达卡片' },
  { file: 'payroll-preview-followup.test.js', name: '工资只读预览、实际线下发薪登记与新增员工薪资配置引导' },
  { file: 'behavior-handler-audit.test.js', name: '已注册导航Behavior事件、导入导出及缺失实现反向检查' },
  { file: 'three-flow-regressions.test.js', name: '商品档位返回核对、配送回执生命周期与购票读取中断恢复' },
  { file: 'payment-single-flight.test.js', name: '支付跨页面单飞、原单超时重试、会话隔离与模拟收据' },
  { file: 'payment-sandbox-channel.test.js', name: '独立云模拟渠道身份、三入口前检、体验版授权和正式版拒绝' },
  { file: 'payment-sandbox-entrypoint.test.js', name: '独立模拟镜像入口必需配置、身份错配和覆盖拒绝' },
  { file: 'optional-inbound-cost.test.js', name: '选填入库成本与收入视图' },
  { file: 'gross-profit-presentation.test.js', name: '毛利指标口径说明、布局与空数据展示' },
  { file: 'ticket-package-copies.test.js', name: '套餐默认草稿、1张兼容、多份总价、原款恢复与删除/下架保存' },
  { file: 'delivery-fee-tutorial.test.js', name: '配送计费四条上线教程、草稿推进、明确保存、失败与退出恢复' },
  { file: 'product-inventory-host.test.js', name: '单一原生商品容器、库存可见/关闭、滚动锁、连点、切换、失败与键盘恢复' },
  {file:'fix-grid-regressions.test.js',name:'商品身份/停用恢复、保存输入、申请错误与管理宫格回归'},
  {file:'settings-feedback.test.js',name:'设置模块导航、管理权限与入口、配送上线事实和应收统计布局'},
  { file: 'customer-detail-refresh.test.js', name: '站长客户详情返回刷新、读取代次与原身份边界' },
  { file: 'dashboard-metric-switch.test.js', name: '经营趋势单量/金额切换、周期与原报表绘制绑定' },
  { file: 'return-empty-intent.test.js', name: '纯还桶连点、未知原键、存储及身份恢复边界' },
  { file: 'customer-note-preview.test.js', name: 'independent customer notes, single-line previews, card reuse and safe list boundaries' },
  { file: 'station-directory-read-states.test.js', name: 'staff/application/catalog error and actual-empty view states' },
  { file: 'historical-asset-claim-flow.test.js', name: 'C13 customer claim, manager review and durable unknown-result recovery' },
  { file: 'customer-shop-context.test.js', name: 'shop original station/session reads, cart actions and switch dialog scope' },
  { file: 'coordination-todo-context.test.js', name: 'manager responsibility card identity cache, late reads and page lifecycle offline' },
  { file: 'water-product-templates.test.js', name: 'evidence-backed water templates, editable defaults and explicit station business inputs offline' },
  { file: 'product-image-persistence.test.js', name: 'uploaded product object keys, edit/preset persistence and ambiguous receipt protection offline' },
  { file: 'product-sheet-recovery.test.js', name: '商品长表单滚动结构、键盘几何、本地预览与分级上传回执' },
  { file: 'extreme-product-save.test.js', name: '商品原目标快照、部分创建恢复与原编号入库' },
  { file: 'product-editor-unification.test.js', name: '商品统一编辑入口、本站字段权限、库存命令与贴底重开几何' },
  { file: 'product-first-listing.test.js', name: '商品首次上架、真实初始库存与原入库核对' },
  { file: 'inbound-intent.test.js', name: '持久原入库编号、身份路由隔离和回执匹配' },
  { file: 'extreme-adjustment-map.test.js', name: '调整单原意图与图片草稿隔离、地图会话周期' },
  { file: 'extreme-template-privacy.test.js', name: '常用订单稳定行身份、首次隐私授权官方合同与滚动错误' },
  { file: 'pending-reminder-lifecycle.test.js', name: 'manager reminder latest query and login lifecycle isolation offline' },
  { file: 'customer-home-recovery-view.test.js', name: '首页安全导航、加载恢复、未选站与商品空态' },
  { file: 'phone-catalog-home.test.js', name: '手机目录层级、水站错误出口与脱敏图片诊断' },
  { file: 'station-view-boundary.test.js', name: '服务水站技术占位展示与真实英文名称边界' },
  { file: 'home-failure-layout.test.js', name: '双端首页合并读取提示、已知测试名与财务未知边界' },
  { file: 'customer-profile-visible-states.test.js', name: '顾客地址、公告、企业资料与异常记录可见状态和恢复' },
  { file: 'customer-shared-visible-phase2.test.js', name: '顾客公告详情与公共组件可见状态、真实重试入口和中文错误' },
  { file: 'customer-night-visual-states.test.js', name: '顾客夜间十九路由可见状态、缺值与恢复入口' },
  { file: 'customer-night-review-recovery.test.js', name: '顾客商品清单、退还原请求、异议、切站与模板读取恢复' },
  { file: 'customer-home-station-context.test.js', name: '首页自动选站、公开站列表与营业状态的异步范围保护' },
  { file: 'upload-recovery-lifecycle.test.js', name: 'independent nine upload cases and hidden final GET selection isolation offline' },
  { file: 'upload-r2-review.test.js', name: 'R2 independent GET, durable index, object isolation and wrapper negative checks offline' },
  { file: 'delivery-home-station-identity.test.js', name: 'delivery queues and operating status without a station banner' },
  { file: 'delivery-complete-order-identity.test.js', name: 'normal delivery completion original order identity offline' },
  { file: 'barrel-return-visible-identity.test.js', name: 'return request visible identity and same-station product association offline' },
  { file: 'customer-cod-visible-id.test.js', name: 'same-name customer visible numbers and original COD save context offline' },
  { file: 'customer-scope-copy.test.js', name: 'customer scope names and permission versus current COD result offline' },
  { file: 'customer-cod-context.test.js', name: 'COD customer modal generations, lifecycle and save context' },
  { file: 'trial-deployment-materials.test.js', name: 'limited trial deployment inputs fail closed offline' },
  { file: 'trial-cloud-transport.test.js', name: 'trial cloud JSON transport, refresh replay and local timeout recovery offline' },
  { file: 'trial-cloud-app-lifecycle.test.js', name: 'actual App cloud/HTTPS startup validation and logout lifecycle' },
  { file: 'delivery-complete-stock-prep.test.js', name: 'completion stock prep follows active order status' },
  { file: 'key-text-readability.test.js', name: '下单、资产站点切换与站长待办文字可读性' },
  { file: 'a01-muted-text-contrast.test.js', name: 'bounded six-object normal muted text contrast and preserved controls' },
  { file: 'order-quote-address-binding.test.js', name: '报价原地址绑定、慢地址/切址竞态、隐藏重开与确认闸门' },
  { file: 'order-result-navigation.test.js', name: '顾客原单结果页导航失败、单飞恢复与迟到回调隔离' },
  { file: 'experience-unknown-inputs.test.js', name: '企业设置失败未知状态、局部重试与损坏支付详情' },
  { file: 'experience-fact-states.test.js', name: '企业待审未知/失败、原单支付事实、未领桶退还提示与限定文字对比' },
  { file: 'experience-candidate-regressions.test.js', name: '支付未知事实、当前搜索、退桶试算与原申请、配送核实和下单站别' },
  { file: 'directed-return-decision.test.js', name: '指定退回所见申请绑定、跨轮弹窗与刷新处理' },
  { file: 'customer-native-startup.test.js', name: '用户端 App 注册期冷启动与原生协议模块加载' },
  { file: 'native-home-module-closure.test.js', name: '实际首页原生模块闭包、漏装反例与打包输入' },
  { file: '../../scripts/test-miniapp-environments.js', name: 'trial environment isolation and dev shortcut gates' },
  { file: 'employee-native-startup.test.js', name: '员工端 App 注册期与原生协议草稿加载' },
  { file: 'customer-assets-hierarchy.test.js', name: 'Customer asset hierarchy, honest loading state and station-safe navigation' },
  { file: 'asset-view-station-flow.test.js', name: '本人资产站目录、历史资产切站、购买站别与会话隔离' },
  { file: 'glm-asset-station-name.test.js', name: '三资产页站名异步更新、组件展示与切站保护' },
  { file: 'customer-delivery-arrangement.test.js', name: '客户真实配送安排提示与迟到响应保护' },
  { file: 'historical-business-entry-flow.test.js', name: '完整历史退还与拒付原案分页、定位和原请求恢复' },
  { file: 'payroll-adjust-intent.test.js', name: '人工工资录入原意图、重放和内容变化隔离' },
  { file: 'light-entry-flow.test.js', name: '零资产入口、真实商品单位与收件快照联系' },
  { file: 'payment-records-recovery.test.js', name: '账单用途、首次失败重试、缓存及身份隔离' },
  { file: 'pending-payment-pagination.test.js', name: '待确认收款游标分页与会话保护' },
  { file: 'payment-confirm-singleflight.test.js', name: '待确认收款单次提交、会话与离页保护' },
  { file: 'mixed-product-summary.test.js', name: '历史与转单混合商品逐行单位、失图与迟到响应' },
  { file: 'approval-presentation-flow.test.js', name: '退桶办理状态、原款资格、重复操作与原申请恢复' },
  { file: 'payroll-redesign.test.js', name: '计件工资三页签商品卡、结算状态、更多菜单与失败重试' },
  { file: 'employee-agreement-entry.test.js', name: '员工协议草稿阅读、公开守卫与原登录流程' },
  { file: 'agreement-version-flow.test.js', name: '协议固定版本、草稿关闭、正文一致与阅读无副作用' },
  { file: 'account-data-request-flow.test.js', name: '本人资料请求受理闸门、原申请恢复与会话隔离' },
  { file: 'delivery-detail-actions.test.js', name: '配送订单详情操作层次、原业务判据与迟到响应保护' },
  { file: 'delivery-event-time-view.test.js', name: '真实送达时间、旧单日期未核实与零回桶历史' },
  { file: 'qwen-collection-recovery.test.js', name: '收款金额确认、订单级在途与未知结果核实' },
  { file: 'wb08-report-intent.test.js', name: '普通配送反馈原请求核实、幂等回执与后续新事件' },
  { file: 'scoped-p2-entry-finish.test.js', name: '台账送达取消筛选、资产摘要与空态下一步' },
  { file: 'checkout-consent-closeout.test.js', name: '合并押金授权、报价变化重确认与精确提示去重' },
  { file: 'receivables-order-navigation.test.js', name: 'receivables order navigation and selection' },
  { file: 'receivables-cash-eligibility.test.js', name: '应收原渠道现金登记资格、受限全选与原因提示' },
  { file: 'adjustment-reversal-recovery.test.js', name: '调整撤销资格、持久拒绝原因及真实核实入口' },
  { file: 'combined-return-handover.test.js', name: '随单原实收凭据确认、未知结果与交接核实入口' },
  { file: 'receivables-terms-session.test.js', name: '应收账期客户与会话隔离' },
  { file: 'receivables-collapse-local.test.js', name: 'receivables customer collapse' },
  { file: 'scoped-receivables-login.test.js', name: '应收可信合计确认及未登录单一恢复行动' },
  { file: 'delivery-config-pull-refresh.test.js', name: '配送计费下拉刷新、会话/卸载隔离与双请求收尾' },
  { file: 'delivery-config-layout.test.js', name: '配送计费单页导航、输入保留、字段定位与键盘安全区布局' },
  { file: 'setup-navigation.test.js', name: '上线准备真实进度、模块必填过滤、跳转与保存后刷新' },
  { file: 'customer-home-quote-debounce.test.js', name: '首页报价防抖、同步失效、会话与离页收尾' },
  { file: '../../miniapp_route_check.js', name: '原身份路由检查器、真实导航回调与错误路径保护' },
  { file: 'miniapp-platform-wiring.test.js', name: '原生下拉配置、两端登录入口与协议页动态跳转' },
  { file: 'customer-cancel-action.test.js', name: '客户取消权限、申请/直接取消语义与真实结果确认' },
  { file: 'customer-order-detail-recovery.test.js', name: '客户订单详情失败重试、局部图片错误与会话隔离' },
  { file: 'order-item-units.test.js', name: '混合订单单位、真实桶范围与两端共享显示' },
  { file: 'employee-credential-faults.test.js', name: '员工缺凭据隔离、轮换缓存故障与全队列结算' },
  { file: 'customer-home-cart-persistence.test.js', name: '首页每次选购立即保存、重启恢复与失败保留' },
  { file: 'customer-cart-session.test.js', name: '选购清单客户/水站隔离与冷启动恢复' },
  { file: 'customer-balance-availability.test.js', name: '无钱包占位、真实资产零值/失败、身份隔离与实际点击路由' },
  { file: 'customer-home-order-query.test.js', name: '首页进行中完整分页、最近完成与异步身份保护' },
  { file: 'order-quote-debounce.test.js', name: '数量报价防抖、即时失效、登录与页面收尾' },
  { file: 'customer-order-pagination.test.js', name: '客户订单历史分页、筛选与会话竞态' },
  { file: 'employee-request-session.test.js', name: '员工会话周期、独立续期队列与迟到成功隔离' },
  { file: 'staff-astra-review-regressions.test.js', name: '员工未知送达、绑定隔离、结清守卫与可见事实复审回归' },
  { file: 'manager-closeout-state.test.js', name: '资产调整试算版本、返回资产刷新与工资失败缓存' },
  { file: 'navigation-recovery.test.js', name: '原生导航并发去重、身份栈清理、超时重试与迟到回调' },
  { file: 'navigation-arrival-timeout.test.js', name: 'exact own options and shown page arrival timeout reconciliation' },
  { file: 'navigation-customer-lifecycle.test.js', name: 'actual customer Page show hide unload navigation markers' },
  { file: 'wechat-shared-module-import.test.js', name: '微信共享依赖顶层导入与展开require静态约束' },
  { file: 'order-history-query-boundary.test.js', name: '订单无效筛选、条件快照与在途响应隔离' },
  { file: 'payment-history-cache-boundary.test.js', name: '购票历史客户缓存、失败重试与返回重入隔离' },
  { file: 'ticket-tier-picker-stepper.test.js', name: '票档商品抽屉、草稿切换、整数输入与写操作保护' },
  { file: 'manager-second-batch.test.js', name: '票档位商品上下文、客户日期历史、取回范围与迟到响应' },
  { file: 'manager-first-batch.test.js', name: '统一确认闸门、本站客户选择、分类角标与异常分页' },
  { file: 'backup-safety.test.js', name: '备份完整目标、危险SQL拒绝、二进制执行与默认保留（无库）' },
  { file: 'refund-feedback-flow.test.js', name: '退款关联说明、身份隔离重试与迟到响应' },
  { file: 'exception-closeout-flow.test.js', name: '拒付纠错分权、争议结案重提及原请求恢复' },
  { file: 'return-arrangement-flow.test.js', name: '退桶原申请安排版本、明确关联单与当前授权' },
  { file: 'checkout-presentation.test.js', name: '结算展示规格、提示去重与原报价守卫' },
  { file: 'fee-detail-layout.test.js', name: '费用明细滚动区包含水平内边距且金额不裁切' },
  { file: 'combined-order-deposit.test.js', name: '随单新增押金明确确认、等待与原请求恢复' },
  { file: 'payment-quote-capability.test.js', name: '权威报价失败阻断、重试与独立押金渠道能力' },
  { file: 'first-water-deposit-flow.test.js', name: '首次订水水款、独立押金与原结算返回' },
  { file: 'jar-verification-target.test.js', name: '隔离构建发布物目标与污染包拒绝' },
  { file: 'verification-safety.test.js', name: '验证脚本目标库保护与事务门禁反向样例' },
  { file: 'independent-right-purchase.test.js', name: '独立押金购买与未知付款恢复' },
  { file: 'independent-purchase-recovery.test.js', name: '独立押金原请求、存储与跨会话恢复' },
  { file: 'customer-history-recovery.test.js', name: '独立押金历史凭据与失败恢复' },
  { file: 'page-failure-recovery.test.js', name: '五页加载、失败重试与请求竞态' },
  { file: 'business-pending-flow.test.js', name: '站长业务责任：首页待办、原申请定位与失败重试' },
  { file: 'business-waiting-ticket-flow.test.js', name: '业务待办退票候选按需查询与办理保护' },
  { file: 'ticket-exit-recovery.test.js', name: '退票结果未知的原键恢复、身份隔离与存储失败保护' },
  { file: 'display-reference-regression.test.js', name: '绑定解绑标签、权限内名称与明确编号回退' },
  { file: 'order-create-flow.test.js', name: '客户下单闭环（工作包 B）' },
  { file: 'order-intent-storage-recovery.test.js', name: '下单存储故障原键恢复与真实新意图边界' },
  { file: 'order-legacy-known-upgrade.test.js', name: '旧版已确认订单幂等事实升级归并与未知记录保护' },
  { file: 'delivery-complete-flow.test.js', name: '配送送达页（工作包 C）' },
  { file: 'delivery-detail-return-row.test.js', name: '订单详情页回桶行（首单不给默认回桶值）' },
  { file: 'ticket-purchase-flow.test.js', name: '水票购买（自助预付，不需要水站同意）' },
  { file: 'ticket-purchase-recovery-boundary.test.js', name: '购票原请求恢复、存储失败与永久结束回执' },
  { file: 'request-session-boundary.test.js', name: '客户会话周期、迟到401与启动刷新边界' },
  { file: 'request-report-copy.test.js', name: '上报分支中文结果、原错误保留与统一文案负对照' },
  { file: 'request-malformed-envelope.test.js', name: '两端异步响应损坏、续期与重发收尾' },
  { file: 'notice-draft-flow.test.js', name: '公告发布/草稿（站长端）' },
  { file: 'coordination-assign-flow.test.js', name: '待分配→分配配送员（站长端，2026-09-27 真机事故回归）' },
  { file: 'delivery-mine-entries.test.js', name: 'delivery stats, barrels, earnings and tab bar' },
  { file: 'delivery-coordination-experience.test.js', name: '配送协作条件分支、接单分区、角色动作与安全区' },
  { file: 'barrel-preview-station.test.js', name: '退桶试算的服务水站上下文（2026-09-27 静默失败回归）' },
  { file: 'barrel-return-refund.test.js', name: '退桶审批 · 退押金并当面交付（v66 第 3 步语义收窄）' },
  { file: 'inter-station-ledger.test.js', name: '站间结算台账（v67：谁欠谁 / 欠多少 / 什么时候算办完）' },
  { file: 'modal-copy-limit.test.js', name: '弹窗按钮文案长度（两端静态扫描）' },
  // [2026-09-27] 两端运行时体验走查（docs/audit/history/review/2026-09-27-GPT-两端运行时体验走查.md）的修复回归：
  { file: 'customer-assets-state.test.js', name: '顾客资产加载态与文案（走查 C05 / C06 / C07）' },
  { file: 'customer-order-receivables-truth.test.js', name: '订单事实与应收失败态（体验复核 N02/N03/N09）' },
  { file: 'delivery-runtime-copy.test.js', name: '员工端运行时事实表达（走查 M01–M06 / D01–D07）' },
  { file: 'entry-landing-consistency.test.js', name: '入口 → 落地视图一致性 + 文案禁开发词（走查 M04 / M05 / M06）' },
  { file: 'cloud-upload.mock.test.js', name: 'cloud/HTTPS binary upload and session guards offline' },
  { file: 'page-recovery.test.js', name: 'four actual upload page recovery and stable draft entries offline' },
  { file: 'persistence-page-boundaries.test.js', name: 'restart/storage/lifecycle boundaries through actual page entries' },
  { file: 'page-mutation-controls.test.js', name: 'page recovery guard negative controls without source mutation' },
]

// 2026-11-01: preserve historical files, but never silently omit active tests or count duplicate contracts twice.
const EXCLUDED_SUITES = [
  { file: 'ua-customer-profile-visible-states.test.js', reason: 'Duplicate 49-case suite; canonical customer-profile-visible-states.test.js' },
  { file: 'ua-mine-service-hierarchy.test.js', reason: 'Superseded label contract; canonical mine-service-hierarchy.test.js' }
]
let registryErrors
try {
  const discovered=fs.readdirSync(__dirname,{recursive:true}).filter(f=>f.endsWith('.test.js')).map(f=>f.replace(/\\/g,'/'))
  registryErrors=registryProblems(SUITES,EXCLUDED_SUITES,discovered,file=>fs.existsSync(path.join(__dirname,file)))
} catch (_) {registryErrors=['suite discovery failed']}
if(registryErrors.length) {
  registryErrors.forEach(problem=>console.error('[suite-registry] '+problem))
  process.exit(1)
}
if(process.argv.includes('--check-registry')) {
  console.log('AQUAFLOW_SUITE_REGISTRY_OK '+SUITES.length)
  process.exit(0)
}

// 每个套件跑到底都会打印两行收尾：中文的「全部通过：N 项…」给人看，
// 以及**纯 ASCII 的 `AQUAFLOW_SUITE_OK N` 给本脚本判**。它是"跑完了"的唯一证据，
// 不能只看退出码：卡死的用例会让 Node 事件循环空转后静默退出、退出码仍是 0。
//
// ⚠️ 为什么不直接匹配中文标记：受限沙箱走文件重定向那条路时，子进程写进去的中文会被
// 编码毁成 `?`（实测变成 `?????3 ???????`），于是**正常套件被误判成"未跑完"**。
// ASCII 不受代码页影响 —— 判据必须建在不会被环境改写的东西上。
const DONE_MARK = 'AQUAFLOW_SUITE_OK'
// ⚠️ 不要给这个正则加 `g`：带 g 的正则对象会在多次 .match 之间残留 lastIndex，
// 六个套件循环里就会出现"某一个套件的完成标记莫名匹配不到"（静默、且看输出完全正常）。
const DONE_RE = new RegExp(DONE_MARK + '\\s+(\\d+)')

/**
 * 跑一个套件，返回 { status, errorCode, ran, output, count, via }。
 *
 * `via` 是**这次子进程的输出是怎么拿到的**，两种形态都必须保住"能判卡死、能数件数"：
 *   · 'pipe' —— 正常路径（CI 走这条）：管道抓输出。
 *   · 'file' —— **受限沙箱**（本机 DSH 的 workspace-write 模式）下进程无法创建 named pipe，
 *     `spawnSync` 直接失败并回 `status=null` + `error.code='EPERM'`，**子进程根本没跑**
 *     （2026-09-27 实测：六个套件全报"未通过"，而测试一条都没执行 —— 属环境限制，非仓库缺陷；
 *     CI 在 Linux 上不受影响）。此时**改用文件描述符重定向**：沙箱拦的是管道，文件照写。
 *     早期版本用的是 `stdio:'inherit'`，它能让测试跑起来、也保住退出码，但输出只落终端、
 *     拿不到字符串 ⇒ `DONE_MARK` 判据失效（"打印一半就静默退出"再也抓不到）。别改回去。
 *     ⚠️ 文件路径**没有超时兜底**（原因见下面那段的注释），所以"卡死"只有 CI/管道路径能自动抓住。
 */
function runSuite(full) {
  const r = spawnSync(process.execPath, [full], { encoding: 'utf8', timeout: 180000 })
  const errorCode = r.error && r.error.code

  if (errorCode !== 'EPERM') {
    const output = (r.stdout || '') + (r.stderr || '')
    if (r.stdout) process.stdout.write(r.stdout)
    if (r.stderr) process.stderr.write(r.stderr)
    const m = output.match(DONE_RE)
    return {
      status: r.status,
      errorCode,
      output,
      count: m ? parseInt(m[1], 10) : 0,
      via: 'pipe'
    }
  }

  // —— 沙箱降级：输出重定向到文件，再读回来（与 pipe 路径同等的判据）——
  const log = path.join(
    os.tmpdir(),
    'aquaflow-run-all-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.log'
  )
  let fd = null
  let output = ''
  let status = null
  let liveError = null
  let logError = null
  try {
    fd = fs.openSync(log, 'w')
  } catch (e) {
    // 连日志文件都建不出来：**不能把"没跑成"说成"套件失败"**（那是把环境限制伪装成缺陷）
    logError = 'LOG_OPEN_FAILED:' + (e && e.code)
  }
  if (fd !== null) {
    try {
      // ⚠️ 这条**故意不给 `timeout`**：Windows 上被杀的子进程仍握着这个文件句柄，
      // 一旦触发超时，stdio 会一直等到句柄关闭才返回、且留下半截输出 ——
      // 2026-09-27 实测：给了 timeout 反而把一个正常套件（有完成标记、退出码 0）误判成"未跑完"。
      // 代价是**本机沙箱下"卡死"不会被自动杀掉**（真正的超时判据由上面的 pipe 路径负责，CI 走那条）。
      const live = spawnSync(process.execPath, [full], { stdio: ['ignore', fd, fd] })
      status = live.status
      liveError = live.error && live.error.code
    } catch (e) {
      liveError = 'REDIRECT_FAILED:' + (e && e.code)
    } finally {
      try { fs.closeSync(fd) } catch (e) { /* 已关就忽略 */ }
    }
    // 读回来并立刻删掉：本机不留临时文件，也不让它们有机会被当成测试夹具
    try {
      output = fs.readFileSync(log, 'utf8')
    } catch (e) {
      if (!logError) logError = 'LOG_READ_FAILED:' + (e && e.code)
    }
    try { fs.unlinkSync(log) } catch (e) { /* 没建成就算了 */ }
  }

  if (output) process.stdout.write(output)
  const m = output.match(DONE_RE)
  return {
    status,
    errorCode: liveError,
    logError,
    output,
    count: m ? parseInt(m[1], 10) : 0,
    via: 'file'
  }
}

const failedSuites = []
let total = 0

SUITES.forEach((s) => {
  const full = path.join(__dirname, s.file)
  console.log('===== ' + s.name + ' :: ' + s.file + ' =====')
  const r = runSuite(full)
  const pass = completion(r.status,r.output,r.errorCode,r.logError).passed

  if (r.errorCode === 'ETIMEDOUT') {
    // 用例 await 的 Promise 若永远不 resolve，外部的 timeout 是这里唯一的防线。
    console.log('套件超时未结束（有用例卡住没返回）：判为失败')
  } else if (r.logError || r.errorCode) {
    // **"没跑成"与"跑失败"必须分开报**：把环境限制说成"套件未通过"，下一个人会去改测试，
    // 而真正的问题是沙箱连输出文件都不给写（2026-09-27 实测踩过：误判成"6 个套件全红"）。
    console.log('套件未能运行（' + (r.logError || r.errorCode) + '）：本机沙箱拒绝管道与文件重定向，'
      + '本次拿不到任何结论 —— 判为失败，但**不要**当成"测试有问题"；请到 CI 或换非受限终端复跑')
  } else if (r.status === 0 && r.count === 0) {
    // 退出码 0 但没打印完成标记 = 中途静默退出（有用例卡住 / 进程被提前结束）。
    // 只判退出码会把这种"没跑完"当通过。
    console.log('套件未跑完：退出码 0 但没有输出「' + DONE_MARK + '」完成标记，判为失败')
    if (!r.output) console.log('（该套件这次也没留下任何输出，请复核上面的路径与权限）')
  } else if (r.status !== 0 && r.via === 'file' && !/全部通过|✗|FAIL/.test(r.output)) {
    // 文件路径下被杀掉的子进程可能只留下半截输出。**如实说明"这个结论不完整"**，
    // 别让人把截断的输出当成"这条断言真的失败了"（同 §8「被信任的文本比没有文本更危险」）。
    console.log('（注意：本机沙箱路径的输出可能不完整，以上未必是全貌 —— 建议用 `node tests/js/run-all.js | Tee-Object -FilePath x.log` 复核）')
  } else if (r.status !== 0) {
    // 用例失败时子进程退出码非 0：输出已在上面照原样打出来（便于定位是哪一条）
  }

  if (pass) {
    total += r.count
  } else {
    failedSuites.push(s.file)
  }
})

console.log('')
if (failedSuites.length) {
  console.log('流程测试失败：' + failedSuites.length + ' 个套件未通过')
  console.log('AQUAFLOW_FAILED_SUITES ' + failedSuites.join(', '))
  process.exitCode = 1
} else {
  console.log('流程测试全部通过：' + SUITES.length + ' 个套件，共 ' + total + ' 个计数项')
}

// 收尾清一次历史遗留：每次跑完都会删自己的日志，但被强杀（Ctrl+C / 超时）的那次会留下空文件。
// 只删一天前的，避免误删另一个正在并行跑的实例的日志。
try {
  const keepAfter = Date.now() - 24 * 60 * 60 * 1000
  for (const name of fs.readdirSync(os.tmpdir())) {
    if (!name.startsWith('aquaflow-run-all-')) continue
    const full = path.join(os.tmpdir(), name)
    try {
      if (fs.statSync(full).mtimeMs < keepAfter) fs.unlinkSync(full)
    } catch (e) { /* 删不掉就算了，不影响结论 */ }
  }
} catch (e) { /* tmpdir 不可读也不影响结论 */ }
