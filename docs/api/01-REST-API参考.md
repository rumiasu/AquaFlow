# REST API 参考

> **本文写给：接入方与工程师** —— 端点、响应契约与公开路径白名单。
> 跑起来见 [CONTRIBUTING.md](../../CONTRIBUTING.md)。

> **文档头**
>
> | 项 | 值 |
> |---|---|
> | 文档名 | REST API 参考 |
> | 状态 | 已实施 |
> | 适用对象 | 后端 / 两个小程序端 |
> | 相关代码 | `controller/**`（端点真相源）、`config/WebMvcConfig.java`（白名单与限流）、`common/Result.java`（响应体） |
> | 关联迁移 | 无 |
> | 上位文档 | `docs/architecture/01-系统架构.md` |
> | 下位文档 | 无 |

> ⚠️ **端点清单的真相源是 `controller/**` 上的注解，不是本文。**
> 下表按注解登记；当前数量和双向一致性由 `scripts/check-api-doc.js` 读取源码核对。
> 代码改动后本文会过期 —— 冲突时以注解为准。

---

## 1. 通用约定

### 1.1 响应体

所有接口返回统一信封：

```json
{ "code": 0, "message": "ok", "data": { } }
```

| `code` | 含义 | HTTP 状态 |
|---|---|---|
| `0` | 成功 | 200 |
| `1` | 业务错误（前置条件不满足、权限不足、状态非法…） | **仍是 200** |
| `404` | 路由不存在 | 200 |
| `500` | 系统异常 | 200 |

> ⚠️ **调用方必须判响应体的 `code`，不要判 HTTP 状态码。**
> 唯一的例外是**未认证**：那是真 401，会被拦截器直接拦下，不会走到 Controller。

### 1.2 身份与站点

- 身份一律从服务端解析的登录态（`AuthContext`）取，**不信任请求参数里的用户 ID 或站点 ID**。
- 客户 ID 必须由登录态覆盖，或与订单所有者严格比对。
- 站点归属校验以登录态里的 `stationId` 为准。
- 公告更新/删除只允许记录的 `stationId` 明确等于登录站；`stationId=NULL` 的系统公告及他站公告均返回 `code=1`，拒绝时不调用写 Mapper。创建公告仍强制绑定登录站，请求体不能把系统公告或他站公告改成本站归属。

### 1.3 幂等

- 下单等创建类接口带客户端幂等键（`idempotencyKey`）。
- **无订单支付**（在线购票及独立资产款，`order_id` 为 NULL）必须传客户端幂等键；一单一活跃流水键不保护 NULL 订单，须由带客户作用域的支付/购买幂等键保护。

### 1.4 指定退回审批的申请绑定

原归属站站长调用 `POST /api/delivery/orders/{id}/directed-return/approve` 或 `POST /api/delivery/orders/{id}/directed-return/reject` 时，必须提交 `{"requestId":123}`。`requestId` 是正整数，取自所见订单行的 `transferPendingRequestId`（对应 `order_transfer.id`），两张审批列表 `GET /api/delivery/orders/station-pending` 与 `GET /api/delivery/orders/directed-returns` 均下发该值；没有待审批指定退回申请时该值为空。

客户端在打开确认弹窗时固定此编号，确认时原样提交。服务在同一订单锁内核对归属站、原配送安排、当前待审批申请及编号，然后执行原有同意/拒绝流程。同意仍将订单退回归属站待分配，并搬回结算站、待收款与库存预留；拒绝仍保留原配送状态和指派。同轮相反决策只能成功一次。

缺请求体、缺编号、空编号或非正数均返回 HTTP 200、`code=1`，提示「请刷新后重新打开指定退回申请再处理」。过期、已处理或其他订单的编号返回 `code=1` 与刷新提示，不改变订单、申请、待收款或库存预留；不得静默改为审批最新一轮。客户端展示错误并刷新列表，让站长重新打开申请后确认，不自动替换编号重试。退回站长的 STAFF 审批沿用其独立契约。

### 1.5 配置与支付未知状态、文件和公告保存结果（2026-10-10 修补契约）

客户端读取 `GET /api/enterprise/manager/config` 失败，或成功信封中缺少明确布尔值 `enabled`，只表示企业设置未核实，提供局部重试，不推断功能关闭、不阻塞客户查询。只有成功的 `enabled=false` 才隐藏企业入口。阈值、平台默认值和审批规则不变；恢复后的未编辑表单回填当前配置，已输入草稿仅保留在同一登录周期。

客户原单支付回读只接受对象详情中的已知 `paymentStatus`：`0/1` 未付、`2` 已付、`3/4` 已关闭。缺详情、非对象详情、缺字段、`null`、空字符串或非法枚举均为未知，继续保留原订单与待确认文案，不据此认定未付；支付、重试和原单恢复流程不变。

文件管理上传在读取文件字节、调用对象存储之前核实登录水站，登记复用核实后的站别；保留原角色、类型/大小/分类校验及上传错误信封。公告 PUT 的 UPDATE 同时限定路径编号和登录站；零行时仅在回读确认仍属本站且请求四字段均相同的情况下视为同值保存成功，否则返回 `code=1` 与刷新提示。公告 DELETE 及对象存储删除降级不变。本段契约已通过对应前端回归及后端真实 HTTP/MySQL 定向验证（含两种更新行数模式），不代表真实COS成功上传、真机或发布验收，见 [本批验证记录](../audit/2026-10-08-四路收尾统一验收.md#unknown-states-closeout-20261010)。

---

## 2. 认证

| 项 | 说明 |
|---|---|
| 方式 | JWT 双 Token：access token 30 分钟 + refresh token 7 天 |
| 传递 | 请求头 `Authorization: Bearer <token>` |
| 续期 | access token 过期返回 401，客户端用 refresh token 换新 |
| 失效 | token 记录在 `user_token` 表，可服务端失效（登出、改密） |

**三种登录入口**：

| 入口 | 端点 | 适用 |
|---|---|---|
| 顾客微信登录 | `POST /api/auth/wx-login` | 顾客端 |
| 员工微信登录 | `POST /api/auth/wx-login-staff` | 站长 / 配送员端 |
| 姓名 + 密码 | `POST /api/auth/login` | 员工 |
| 开发登录 | `POST /api/auth/dev-login` | **仅非生产环境**，且需 `DEV_LOGIN_ENABLED=true` |
| 临时测试登录 | `POST /api/auth/test-login` | 顾客 / 员工；仅受限测试环境，默认关闭，见 `deployment/limited-trial/TEMPORARY-TEST-LOGIN.txt` |

> ⚠️ `wx.login` 的 code 只能用**签发它的那个 appid + secret** 换取 openid，
> 配置错配只回 `40013 invalid appid`，日志没有指向性。故代码强制显式指定端（`CUSTOMER` / `STAFF`）。

**登录限流**：`/api/auth/{login,test-login,wx-login,wx-login-staff,dev-login,refresh,change-password}`
按**来源 IP** 限流（默认 20 次/分钟），超限返回 **HTTP 429 + `{code:1,message}`**。
⚠️ 计数是**单实例内存态**，多实例部署前必须换成集中式计数器。

---

## 3. 公开路径白名单

`config/WebMvcConfig.java` 中的白名单**是匿名访问的唯一依据**。列在其中的路径不会被 `AuthInterceptor` 拦截。

| 免登录路径 | 用途 |
|---|---|
| `/api/auth/login`、`/api/auth/test-login`、`/api/auth/wx-login`、`/api/auth/wx-login-staff`、`/api/auth/dev-login`、`/api/auth/refresh`、`/api/auth/bind-staff` | 登录与续期 |
| `/api/agreements/current`、`/api/agreements/documents/{versionId}` | 打包协议目录/指定正文只读；确认记录与资料请求仍须认证 |
| `/api/ui-assets/scene-home-water` | 固定场景图临时地址；公开读取、仅固定对象，受公开接口限流 |
| `/api/stations/discover`、`/api/station/discover` | 客户找新站；`lat/lng/province/city`，无有效条件返回空；范围见[配送范围 §3.1](../design/17-配送计费与配送范围.md#31-客户找新站的发现范围2026-11-07) |
| `/api/stations/public`、`/api/station/public` | 选站列表 |
| `/api/stations/search`、`/api/station/search` | 搜站 |
| `/api/stations/{id}/public-phone`、`/api/station/{id}/public-phone` | 水站公开电话 |
| `/api/stations/{id}/status`、`/api/station/{id}/status` | 营业状态横幅（顾客端未登录时也要能看到；只返回 id / 名称 / 状态文案，**不含站长私有字段**） |
| `/api/system/health` | 存活探针（F-46）：不查库、固定结构；网关/容器 liveness 与 `scripts/smoke-check.js` 的存活判据用 |

其余 `/api/**` 全部需要登录。

> ⚠️ **`/api/stations` 与 `/api/station` 是同一组端点的双前缀**（兼容历史单数写法，见
> `StationController` 的类级 `@RequestMapping({...})`）。下表用 `／` 分隔这两个等价路径。
> 新增端点时**不要**只注册一个前缀。

> ⚠️ 下表的「角色」列来自 `@RequireRole` 注解。**注解不是匿名访问的判据** ——
> 类级注解照样可能出现在上面的白名单里（例如 `/api/stations/public`）。
> 判断一个端点是否真的免登录，**只认白名单**。

---

## 4. 授权与站点归属

- 授权由 AOP 切面统一保护，切点 `execution(public * controller..*.*(..))`，
  校验 `@RequireRole` 与 `@RequireStation`；**切面对每个方法都会执行，但无注解 = 放行**
  （`RequireRoleAspect` 的 `requireRole == null` 分支）—— 新增方法**不写注解就是裸的**，
  这不是"自动获得保护"，恰恰是要开发者主动二选一（历史越权事故见 `SECURITY.md` §5.2）。
- 角色只有两种：`STATION_MANAGER`（站长）、`DELIVERY`（配送员）；顾客身份走 `customer` 体系。
- **跨站隔离**：涉及本站数据的端点以登录态 `stationId` 校验归属。
- **跨租户可见面收窄**：下发给其他水站的字段只带「钱货去向」文案与快照金额，
  不带本 station 的成本、库存与联系方式；客户画像由 `util/CustomerProfileMask` 单点抹除。

---

## 5. 端点清单

以下按业务域分组。**方法 / 路径 / 角色 / 实现方法**四列中，
「实现方法」的格式是 `Controller.方法名`，可直接定位到源码。

（端点映射与 controller 数量以 `node scripts/check-api-doc.js` 实跑为准；不手写会漂移的计数。）

### 认证与账号

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| `POST` | `/api/auth/bind-staff` | — | `LoginController.bindStaff` |
| `POST` | `/api/auth/change-password` | — | `LoginController.changePassword` |
| `POST` | `/api/auth/create-station` | — | `LoginController.createStationAndBind` |
| `POST` | `/api/auth/dev-login` | — | `DevLoginController.devLogin` |
| `POST` | `/api/auth/login` | — | `LoginController.login` |
| `POST` | `/api/auth/test-login` | — | `LoginController.testLogin` |
| `POST` | `/api/auth/test-register` | — | `LoginController.testRegister`，仅配置邀请码的隔离体验环境可注册 |
| `POST` | `/api/auth/logout` | — | `LoginController.logout` |
| `GET` | `/api/auth/me` | — | `LoginController.me` |
| `POST` | `/api/auth/refresh` | — | `LoginController.refresh` |
| `POST` | `/api/auth/select-role` | — | `LoginController.selectRole` |
| `POST` | `/api/auth/update-profile` | 本人会话 | `LoginController.updateProfile`；员工本人仅改姓名与电话，不写状态、角色、水站或密码；停用竞态返回业务拒绝。 |
| `POST` | `/api/auth/wx-login` | — | `LoginController.wxLogin` |
| `POST` | `/api/auth/wx-login-staff` | — | `LoginController.wxLoginStaff` |
| `GET` | `/api/delivery/bind/applications` | {"DELIVERY","STATION_MANAGER"} | `DeliveryBindingController.getMyApplications` |
| `POST` | `/api/delivery/bind/apply` | {"DELIVERY","STATION_MANAGER"} | `DeliveryBindingController.applyBind` |
| `POST` | `/api/delivery/bind/cancel` | {"DELIVERY","STATION_MANAGER"} | `DeliveryBindingController.cancelApply` |
| `GET` | `/api/delivery/bind/status` | {"DELIVERY","STATION_MANAGER"} | `DeliveryBindingController.getBindStatus` |
| `POST` | `/api/delivery/bind/unbind-request` | {"DELIVERY","STATION_MANAGER"} | `DeliveryBindingController.unbindRequest` |
| `GET` | `/api/manager/bind/applications` | "STATION_MANAGER" | `DeliveryBindingController.getBindApplications` |
| `POST` | `/api/manager/bind/approve` | "STATION_MANAGER" | `DeliveryBindingController.approveBind` |
| `POST` | `/api/manager/bind/reject` | "STATION_MANAGER" | `DeliveryBindingController.rejectBind` |
| `POST` | `/api/manager/bind/release` | "STATION_MANAGER" | `DeliveryBindingController.release` |
| `POST` | `/api/manager/bind/unbind-confirm` | "STATION_MANAGER" | `DeliveryBindingController.unbindConfirm` |
| `POST` | `/api/manager/bind/unbind-reject` | "STATION_MANAGER" | `DeliveryBindingController.unbindReject` |
| `GET` | `/api/manager/staff` | "STATION_MANAGER" | `DeliveryBindingController.getManagerStaff` |
| `POST` | `/api/manager/staff/{staffId}/bind-code` | "STATION_MANAGER" | `DeliveryBindingController.generateBindCode`（F-03③：为本站员工签发绑微信的**一次性**码，10 分钟有效、用一次即废；站别只认登录态） |

### 客户与地址

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| `GET` | `/api/addresses` | — | `AddressController.list` |
| `POST` | `/api/addresses` | — | `AddressController.save` |
| `DELETE` | `/api/addresses/{id}` | — | `AddressController.delete` |
| `GET` | `/api/addresses/{id}` | — | `AddressController.getById` |
| `PUT` | `/api/addresses/{id}` | — | `AddressController.update` |
| `PUT` | `/api/addresses/{id}/profile` | 顾客本人；版本化合并，成功返回完整地址 | `AddressController.updateProfile` |
| `PUT` | `/api/addresses/{id}/default` | — | `AddressController.setDefault` |
| `GET` | `/api/customer/exceptions` | — | `CustomerExceptionController.myExceptions` |
| `GET` | `/api/customer/exceptions/{id}` | — | `CustomerExceptionController.myExceptionDetail` |
| `GET` | `/api/customer/notifications` | — | `CustomerNotificationController.list` |
| `POST` | `/api/customer/notifications/read-all` | — | `CustomerNotificationController.markAllRead` |
| `GET` | `/api/customer/notifications/unread` | — | `CustomerNotificationController.unread` |
| `GET` | `/api/customer/notifications/unread-count` | — | `CustomerNotificationController.unreadCount` |
| `POST` | `/api/customer/notifications/{id}/read` | — | `CustomerNotificationController.markRead` |
| `GET` | `/api/customers` | {"STATION_MANAGER"} | `CustomerController.list` |
| `POST` | `/api/customers` | {"STATION_MANAGER"} | `CustomerController.save` |
| `GET` | `/api/customers/stats` | {"STATION_MANAGER"} | `CustomerController.getStats` |
| `GET` | `/api/customers/{id}` | {"STATION_MANAGER"} | `CustomerController.getById` |
| `PUT` | `/api/customers/{id}` | {"STATION_MANAGER"} | `CustomerController.update` |
| `GET` | `/api/customers/{id}/assets` | {"STATION_MANAGER"} | `CustomerController.getStationAssets` |
| `GET` | `/api/customers/{id}/offline-payment` | {"STATION_MANAGER"} | `CustomerController.getOfflinePaymentConfig` |
| `PUT` | `/api/customers/{id}/offline-payment` | {"STATION_MANAGER"} | `CustomerController.updateOfflinePaymentConfig` |
| `GET` | `/api/customers/{id}/offline-payment/summary` | {"STATION_MANAGER"} | `CustomerController.offlinePaymentSummary` |
| `GET` | `/api/customers/{id}/profile` | {"STATION_MANAGER"} | `CustomerController.getProfile` |

客户地址搜索解释（2026-10-09）：`GET /api/customers?keyword=` 和 `GET /api/manager/order-assist/customers?keyword=` 在原有姓名、电话、全部档案地址与本站订单快照的排序结果中，新增只读可空字段 `matchedAddressText`（实际匹配的单条地址）和 `matchedAddressSource`（`PROFILE` 档案地址 / `ORDER_HISTORY` 本站历史订单地址）。姓名/电话优先命中、无关键字或没有单条可解释命中时为空；不下发全部历史快照。原 `addressText` 仍为默认优先的第一条档案地址，历史命中且没有当前档案地址时该字段为空。命中解释不代表当前配送地址，代客下单仍须从原地址接口明确选地址；候选范围、排序、角色与 `adjustmentEligible` 均沿用原契约。

### 商品与库存

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| `GET` | `/api/inventory` | {"STATION_MANAGER"} | `InventoryController.list` |
| `POST` | `/api/inventory/inbound` | {"STATION_MANAGER"} | `InventoryController.inbound` |
| `POST` | `/api/inventory/inbound-with-receipt` | {"STATION_MANAGER"} | `InventoryController.inboundWithReceipt` |
| `POST` | `/api/inventory/inbound-with-cost-receipt` | {"STATION_MANAGER"} | `InventoryController.inboundWithReceipt` |
| `GET` | `/api/inventory/records` | {"STATION_MANAGER"} | `InventoryController.records` |
| `GET` | `/api/manager/catalog` | "STATION_MANAGER" | `ManagerCatalogController.list` |
| `GET` | `/api/manager/catalog/preset-images` | "STATION_MANAGER" | `ManagerCatalogController.presetImages` |
| `DELETE` | `/api/manager/catalog/{productId}` | "STATION_MANAGER" | `ManagerCatalogController.remove` |
| `PUT` | `/api/manager/catalog/{productId}` | "STATION_MANAGER" | `ManagerCatalogController.updateSetting` |
| `GET` | `/api/manager/catalog/promotion-groups` | "STATION_MANAGER" | `ManagerCatalogController.promotionGroups`，查询本站混款活动 |
| `PUT` | `/api/manager/catalog/promotion-groups` | "STATION_MANAGER" | `ManagerCatalogController.saveGroup`，新建或更新本站活动及档位 |
| `PUT` | `/api/manager/catalog/promotion-groups/{id}/end` | "STATION_MANAGER" | `ManagerCatalogController.endGroup`，结束本站活动 |
| `POST` | `/api/manager/catalog/{productId}/select` | "STATION_MANAGER" | `ManagerCatalogController.select` |
| `POST` | `/api/manager/catalog/{productId}/stock` | "STATION_MANAGER" | `ManagerCatalogController.setStock` |
| `GET` | `/api/manager/my-products` | "STATION_MANAGER" | `ManagerMyProductController.list` |
| `POST` | `/api/manager/my-products` | "STATION_MANAGER" | `ManagerMyProductController.create`；图片仅接受规范 public/ 商品对象键、包内资源或合法永久图片，拒绝私有业务照片引用。 |
| `GET` | `/api/manager/my-products/submissions` | "STATION_MANAGER" | `ManagerMyProductController.submissions` |
| `DELETE` | `/api/manager/my-products/{id}` | "STATION_MANAGER" | `ManagerMyProductController.delete` |
| `PUT` | `/api/manager/my-products/{id}` | "STATION_MANAGER" | `ManagerMyProductController.update` |
| `POST` | `/api/manager/my-products/{id}/submit` | "STATION_MANAGER" | `ManagerMyProductController.submit` |
| `GET` | `/api/products` | {"STATION_MANAGER"} | `ProductController.list` |
| `GET` | `/api/products/on-sale` | {"STATION_MANAGER"} | `ProductController.listOnSale` |
| `GET` | `/api/products/sale-by-station` | {"STATION_MANAGER"} | `ProductController.listOnSaleByStation` |
| `GET` | `/api/products/with-stock` | {"STATION_MANAGER"} | `ProductController.listWithStock` |
| `GET` | `/api/products/{id}` | {"STATION_MANAGER"} | `ProductController.getById` |

本站商品设置沿用 `PUT /api/manager/catalog/{productId}`。日常售价使用 `salePrice`（0 恢复参考价）。一次性包装商品（category=2）通过 `promotionTiers: [{"minQty": 10, "unitPrice": 8}, {"minQty": 20, "unitPrice": 7}]` 保存整套数量促销，起购数量为至少 2 的整数且各不相同，有单笔限购时须在限购数量以内，单价随件数严格下降并低于日常价。购买同款数量达到某档后，该行全部按最高达到档的单价成交。多件装的一件按一个销售包装计。单品活动按该款数量计算。空数组或 `promotionActive:false` 结束，未传保留。存量单件直降的 `promotionPrice` 可读可结束，替换为新档位时清除。循环桶的数量优惠由原水票套餐按购票张数和套餐总价办理。非循环桶不再新增售票或向顾客展示可购水票档位；已购水票的核销、退款、已建购票款重放仍按原凭据。

站长可用 `GET /api/manager/catalog/promotion-groups` 查询本站活动。用 `PUT` 同一路径提交 `{id?,name,members:[{productId,promotionTiers:[{minQty,unitPrice}]}]}`，新建不传 id；返回包含字符串 id 和商品类别 category。每组至少两款本站上架且同类的商品，组内门槛一致，各款各设单价。循环桶购票的门槛最高为 5000 张。一款商品同时只参加一组。普通单只合计一次性商品组的销售件数，循环桶组仅在购买水票时合计张数。一次性商品未达首档时按日常价购买；混款水票尚未达到首档时可以继续选票。目录下发 `promotionGroupId`、`promotionGroupName` 和该款的 `promotionTiers`。单独档位在成组期间保留，移出或用 `PUT /api/manager/catalog/promotion-groups/{id}/end` 结束后恢复。

已选共享商品可传 `stationProductName` 和 `stationProductSpec` 保存本站展示资料，各最多 100 字，空串恢复模板。员工列表的 `platformName`、`platformSpec` 是原始资料。员工商品清单与顾客本站商品清单、详情均按站下发 `name`、`spec`、`regularPrice`、`promotionActive`、`promotionPrice`、升序 `promotionTiers` 和单件价 `effectivePrice`；新单保存当时的名称、规格和成交价。顾客目录、详情包含 `hasTicketPackages`，表示本站当前是否有这款循环桶可购的多张水票档位（至少2张，适用商品专属套餐优先，否则统一折扣）。

### 订单

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| `GET` | `/api/manager/order-assist/customers` | {"STATION_MANAGER"} | `ManagerOrderAssistController.customers` |
| `GET` | `/api/manager/order-assist/customers/{customerId}/addresses` | {"STATION_MANAGER"} | `ManagerOrderAssistController.addresses` |
| `GET` | `/api/manager/order-assist/customers/{customerId}/last-order` | {"STATION_MANAGER"} | 上一张归属本站且已送达或已完成的订单，返回门牌快照、商品与数量。代单重新核价。 |
| `POST` | `/api/manager/order-assist/quote` | {"STATION_MANAGER"} | `ManagerOrderAssistController.quote` |
| `GET` | `/api/order-images/by-order/{orderId}` | {"STATION_MANAGER","DELIVERY","customer"} | `OrderImageController.getByOrderId` |
| `POST` | `/api/order-images/upload` | {"STATION_MANAGER","DELIVERY","customer"} | `OrderImageController.upload` |
| `GET` | `/api/order-templates` | — | `OrderTemplateController.listByCustomerId` |
| `POST` | `/api/order-templates` | — | `OrderTemplateController.save` |
| `POST` | `/api/order-templates/from-order` | — | `OrderTemplateController.setFromOrder` |
| `GET` | `/api/order-templates/quick` | — | `OrderTemplateController.getQuickOrder` |
| `DELETE` | `/api/order-templates/{id}` | — | `OrderTemplateController.delete` |
| `PUT` | `/api/order-templates/{id}/default` | — | `OrderTemplateController.setDefault` |
| `PUT` | `/api/order-templates/{id}/toggle` | — | `OrderTemplateController.toggleEnabled` |
| `GET` | `/api/orders` | {"STATION_MANAGER","DELIVERY"} | `OrderController.list` |
| `POST` | `/api/orders/create` | {"STATION_MANAGER","DELIVERY"} | `OrderController.createOrder` |
| `GET` | `/api/orders/my-station` | {"STATION_MANAGER","DELIVERY"} | `OrderController.getMyLatestStation` |
| `GET` | `/api/orders/{id}` | {"STATION_MANAGER","DELIVERY"} | `OrderController.getById` |
| `PUT` | `/api/orders/{id}/customer-cancel` | {"STATION_MANAGER","DELIVERY"} | `OrderController.customerCancel` |

### 配送履约

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| `GET` | `/api/delivery/barrel-records` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.getBarrelRecords` |
| `GET` | `/api/delivery/earnings` | {"DELIVERY","STATION_MANAGER"} | `DeliveryEarningController.myEarnings` |
| `GET` | `/api/delivery/earnings/payrolls` | {"DELIVERY","STATION_MANAGER"} | `DeliveryEarningController.payrolls` |
| `GET` | `/api/delivery/earnings/payrolls/{id}` | {"DELIVERY","STATION_MANAGER"} | `DeliveryEarningController.payrollDetail` |
| `GET` | `/api/delivery/history` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.getDeliveryHistory` |
| `GET` | `/api/delivery/my-problem-receipts` | {"DELIVERY","STATION_MANAGER"} | `DeliveryProblemReadController.listMine`；本人配送反馈只读回执，可传 partialCashOrderId 核对本人在该单最近一次部分报收 |
| `GET` | `/api/delivery/my-handover` | DELIVERY | `DeliveryProblemReadController.handover`；营业日期及本人在当前履约站尚待跟进的现场回执 |
| `GET` | `/api/delivery/transfer-candidates` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.getTransferCandidates`；本站在职接手人编号和姓名，排除本人 |
| `POST` | `/api/delivery/orders/assign/{id}` | "STATION_MANAGER" | `StationDeliveryConsoleController.assignOrder` |
| `GET` | `/api/delivery/orders/assigned-to-me` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.getAssignedToMeOrders` |
| `POST` | `/api/delivery/orders/cancel-request/{id}/approve` | "STATION_MANAGER" | `StationDeliveryConsoleController.approveCancelRequest` |
| `POST` | `/api/delivery/orders/cancel-request/{id}/reject` | "STATION_MANAGER" | `StationDeliveryConsoleController.rejectCancelRequest` |
| `GET` | `/api/delivery/orders/completed-today` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.getCompletedToday` |
| `GET` | `/api/delivery/orders/cross-station` | {"DELIVERY","STATION_MANAGER"} | `StationDeliveryConsoleController.getCrossStationOrders` |
| `GET` | `/api/delivery/orders/delivered-unpaid` | {"DELIVERY","STATION_MANAGER"} | `StationDeliveryConsoleController.getDeliveredUnpaid` |
| `GET` | `/api/delivery/orders/delivering` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.getDeliveringOrders` |
| `GET` | `/api/delivery/orders/directed-incoming` | "STATION_MANAGER" | `CrossStationDispatchController.getDirectedIncoming` |
| `GET` | `/api/delivery/orders/directed-returns` | "STATION_MANAGER" | `CrossStationDispatchController.getDirectedReturns` |
| `GET` | `/api/delivery/orders/dispatch-tracking` | "STATION_MANAGER" | `CrossStationDispatchController.getDispatchTracking` |
| `GET` | `/api/delivery/orders/pending` | {"DELIVERY","STATION_MANAGER"} | `StationDeliveryConsoleController.getPendingOrders` |
| `GET` | `/api/delivery/orders/pending-approvals` | "STATION_MANAGER" | `StationDeliveryConsoleController.getPendingApprovals` |
| `GET` | `/api/delivery/orders/pool` | "STATION_MANAGER" | `CrossStationDispatchController.getPoolOrders` |
| `POST` | `/api/delivery/orders/reject/{id}` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.rejectOrder` |
| `POST` | `/api/delivery/orders/report/{id}` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.reportOrder`；普通反馈原意图契约见本文末尾 |
| `POST` | `/api/delivery/orders/return/{id}` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.returnToStation` |
| `POST` | `/api/delivery/orders/return/{id}/approve` | "STATION_MANAGER" | `StationDeliveryConsoleController.approveReturn` |
| `POST` | `/api/delivery/orders/return/{id}/reject` | "STATION_MANAGER" | `StationDeliveryConsoleController.rejectReturn` |
| `GET` | `/api/delivery/orders/station-completed` | {"DELIVERY","STATION_MANAGER"} | `StationDeliveryConsoleController.getStationCompletedOrders` |
| `GET` | `/api/delivery/orders/station-delivering` | {"DELIVERY","STATION_MANAGER"} | `StationDeliveryConsoleController.getStationDeliveringOrders` |
| `GET` | `/api/delivery/orders/station-pending` | {"DELIVERY","STATION_MANAGER"} | `StationDeliveryConsoleController.getStationPendingOrders` |
| `GET` | `/api/delivery/orders/station-return` | {"DELIVERY","STATION_MANAGER"} | `StationDeliveryConsoleController.getStationReturnOrders` |
| `GET` | `/api/delivery/orders/station-transfer` | {"DELIVERY","STATION_MANAGER"} | `StationDeliveryConsoleController.getStationTransferOrders` |
| `POST` | `/api/delivery/orders/transfer/{id}` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.transferOrder` |
| `POST` | `/api/delivery/orders/transfer/{id}/cancel` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.cancelTransfer` |
| `POST` | `/api/delivery/orders/transfer/{id}/claim` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.claimTransfer` |
| `POST` | `/api/delivery/orders/transfer/{id}/outsource` | "STATION_MANAGER" | `CrossStationDispatchController.outsourceOrder` |
| `POST` | `/api/delivery/orders/transfer/{id}/reject` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.rejectTransfer` |
| `GET` | `/api/delivery/orders/{id}` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.getOrderDetail` |
| `POST` | `/api/delivery/orders/{id}/accept` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.acceptOrder` |
| `POST` | `/api/delivery/orders/{id}/cancel-dispatch` | "STATION_MANAGER" | `CrossStationDispatchController.cancelDispatch` |
| `POST` | `/api/delivery/orders/{id}/cancel-request` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.requestCancel` |
| `POST` | `/api/delivery/orders/{id}/claim-pool` | "STATION_MANAGER" | `CrossStationDispatchController.claimPoolOrder` |
| `POST` | `/api/delivery/orders/{id}/complete` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.completeOrder` |
| `POST` | `/api/delivery/orders/{id}/confirm-offline-pay` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.confirmOfflinePay` |
| `GET` | `/api/delivery/orders/{id}/cross-station-risk` | {"DELIVERY","STATION_MANAGER"} | `CrossStationDispatchController.getCrossStationRisk` |
| `POST` | `/api/delivery/orders/{id}/directed-return` | "STATION_MANAGER" | `CrossStationDispatchController.directedReturn` |
| `POST` | `/api/delivery/orders/{id}/directed-return/approve` | "STATION_MANAGER" | `CrossStationDispatchController.directedReturnApprove` |
| `POST` | `/api/delivery/orders/{id}/directed-return/reject` | "STATION_MANAGER" | `CrossStationDispatchController.directedReturnReject` |
| `POST` | `/api/delivery/orders/{id}/dispatch` | {"DELIVERY","STATION_MANAGER"} | `CrossStationDispatchController.dispatchOrder` |
| `POST` | `/api/delivery/orders/{id}/resolve` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.resolveOrder` |
| `POST` | `/api/delivery/orders/{id}/station-reject` | "STATION_MANAGER" | `StationDeliveryConsoleController.stationReject` |
| `GET` | `/api/delivery/stats/today` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.getTodayStats` |
| `GET` | `/api/delivery/transfers` | {"DELIVERY","STATION_MANAGER"} | `StationDeliveryConsoleController.getTransferRecords` |
| `GET` | `/api/delivery/transfers/incoming` | {"DELIVERY","STATION_MANAGER"} | `DeliveryTaskController.getIncomingTransfers` |
| `GET` | `/api/manager/delivery-config` | {"STATION_MANAGER"} | `ManagerDeliveryConfigController.get` |
| `PUT` | `/api/manager/delivery-config` | {"STATION_MANAGER"} | `ManagerDeliveryConfigController.save` |

配送计费配置的 `GET` 返回 `snapshot`（含尚未配置的状态），`PUT` 须将该值作为 `expectedSnapshot` 原样传回；保存成功返回新快照。未提供快照或配置已被另一会话修改时返回业务错误，旧表单不得直接覆盖；刷新核对后可重新编辑保存。站别仍从当前站长登录态取得。

### 支付与资金

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| `GET` | `/api/company-info` | — | `CompanyInfoController.getCompanyInfo` |
| `POST` | `/api/company-info` | — | `CompanyInfoController.saveCompanyInfo` |
| `PUT` | `/api/company-info` | — | `CompanyInfoController.updateCompanyInfo` |
| `GET` | `/api/deposit-records` | {"STATION_MANAGER"} | `DepositRecordController.listByCustomerId` |
| `POST` | `/api/deposit-records` | {"STATION_MANAGER"} | `DepositRecordController.add` |
| `GET` | `/api/deposit-records/customer/{customerId}` | {"STATION_MANAGER"} | `DepositRecordController.listByCustomerIdForStaff` |
| `POST` | `/api/enterprise/applications` | {"STATION_MANAGER"} | `EnterpriseController.submit` |
| `GET` | `/api/enterprise/applications/my` | {"STATION_MANAGER"} | `EnterpriseController.myApplications` |
| `GET` | `/api/enterprise/manager/applications` | {"STATION_MANAGER"} | `EnterpriseController.pendingApplications` |
| `PUT` | `/api/enterprise/manager/applications/{id}` | {"STATION_MANAGER"} | `EnterpriseController.review` |
| `GET` | `/api/enterprise/manager/config` | {"STATION_MANAGER"} | `EnterpriseController.stationConfig` |
| `PUT` | `/api/enterprise/manager/config` | {"STATION_MANAGER"} | `EnterpriseController.updateStationConfig` |
| `GET` | `/api/manager/customers/{customerId}/credit-terms` | {"STATION_MANAGER"} | `ManagerReceivableController.creditTerms` |
| `PUT` | `/api/manager/customers/{customerId}/credit-terms` | {"STATION_MANAGER"} | `ManagerReceivableController.setCreditTerms` |
| `POST` | `/api/manager/customers/{customerId}/credit-terms/recalculate` | {"STATION_MANAGER"} | `ManagerReceivableController.recalculate` |
| `GET` | `/api/manager/customers/{customerId}/risk` | {"STATION_MANAGER"} | `ManagerReceivableController.risk` |
| `GET` | `/api/manager/receivables` | {"STATION_MANAGER"} | `ManagerReceivableController.overview` |
| `GET` | `/api/manager/receivables/orders` | {"STATION_MANAGER"} | `ManagerReceivableController.orders` |
| `POST` | `/api/manager/receivables/settle` | {"STATION_MANAGER"} | `ManagerReceivableController.settle` |
| `GET` | `/api/manager/inter-station-settlements` | {"STATION_MANAGER"} | `ManagerInterStationSettlementController.ledger` —— 站间应收应付台账（**谁欠谁、欠多少、按什么价、结没结清**；"欠多少"实时算，表只记人工动作） |
| `POST` | `/api/manager/inter-station-settlements/{orderId}/settle` | {"STATION_MANAGER"} | `ManagerInterStationSettlementController.settle` —— 登记**结清**（幂等；快照当时的金额与计价口径） |
| `POST` | `/api/manager/inter-station-settlements/{orderId}/price-by-listed` | {"STATION_MANAGER"} | `ManagerInterStationSettlementController.priceByListed` —— 改按**挂牌价**结（差价由卖票站承担，写改价快照） |
| `POST` | `/api/manager/inter-station-settlements/{orderId}/reverse` | {"STATION_MANAGER"} | `ManagerInterStationSettlementController.reverse` —— **冲销**已结清的那笔（订单取消后留在台账里等人点，冲销不删原记录） |
| `GET` | `/api/payments` | {"STATION_MANAGER"} | `PaymentController.listAll` |
| `POST` | `/api/payments` | 客户本人 / 本履约站站长代录 | `PaymentController.create`；订单付款方式须与建单确认一致，锁内在幂等返回前校验；不支持从此入口隐式换价或换付款方式。 |
| `GET` | `/api/payments/all` | {"STATION_MANAGER"} | `PaymentController.listAllBackup` |
| `GET` | `/api/payments/by-customer` | {"STATION_MANAGER"} | `PaymentController.listByCustomerId` |
| `GET` | `/api/payments/by-order` | {"STATION_MANAGER"} | `PaymentController.listByOrderId` |
| `GET` | `/api/payments/capabilities` | 客户会话 | `PaymentController.capabilities`；身份仅取登录态，只读本人 `wechatPay` 能力，不创建/确认收款。模拟授权含 version、scope、customerId；云 sandbox 另含 environmentId/serviceId/bindingId，不含凭据或数据库目标。 |
| `GET` | `/api/payments/customer/{customerId}` | {"STATION_MANAGER"} | `PaymentController.listByCustomerIdForStaff` |
| `GET` | `/api/payments/pending` | {"STATION_MANAGER"} | `PaymentController.listPending`；无 `pageSize` 时沿用数组响应，`limit` 默认200、上限500；显式 `pageSize=1..200` 时返回 `{items,nextCursor}`，后续原样传 `cursor`，末页 `nextCursor=null`。按生成时间、流水ID升序继续读取，空生成时间在前；确认或其他记录离开待收集合不导致偏移跳笔。站别只取登录态，确认仍用原端点。新生成或迁入到已读位置之前的款项须刷新从头核对。员工清单每次50笔，仅显示已加载数量。 |
| `POST` | `/api/payments/quote` | 客户会话 | `PaymentController.quote`；仅试算本人订单，客户编号取登录态。 |
| `PUT` | `/api/payments/{id}/cash-confirm` | {"STATION_MANAGER"} | `PaymentController.confirmCashById` |
| `PUT` | `/api/payments/{id}/confirm` | {"STATION_MANAGER"} | `PaymentController.confirm` |
| `PUT` | `/api/payments/{id}/refund` | {"STATION_MANAGER"} | `PaymentController.refund` |

### 水票

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| `GET` | `/api/ticket-discounts` | {"STATION_MANAGER"} | `StationTicketDiscountController.list` |
| `POST` | `/api/ticket-discounts` | {"STATION_MANAGER"} | `StationTicketDiscountController.save` |
| `GET` | `/api/ticket-discounts/presets` | {"STATION_MANAGER"} | `StationTicketDiscountController.presets` |
| `DELETE` | `/api/ticket-discounts/{id}` | {"STATION_MANAGER"} | `StationTicketDiscountController.delete` |
| `GET` | `/api/ticket-packages` | {"STATION_MANAGER"} | `TicketPackageController.listForCustomer` |
| `POST` | `/api/ticket-packages` | {"STATION_MANAGER"} | `TicketPackageController.save` |
| `GET` | `/api/ticket-packages/manage` | {"STATION_MANAGER"} | `TicketPackageController.listForManager` |
| `DELETE` | `/api/ticket-packages/{id}` | {"STATION_MANAGER"} | `TicketPackageController.delete` |
| `GET` | `/api/ticket-records` | {"STATION_MANAGER"} | `TicketRecordController.listByCustomerId` |
| `GET` | `/api/ticket-records/customer/{customerId}` | {"STATION_MANAGER"} | `TicketRecordController.listByCustomerIdForStaff` |
| `GET` | `/api/tickets` | {"STATION_MANAGER"} | `TicketAccountController.listByCustomerId` |
| `POST` | `/api/tickets/add` | {"STATION_MANAGER"} | `TicketAccountController.add` |
| `POST` | `/api/tickets/consume` | {"STATION_MANAGER"} | `TicketAccountController.consume`（站长手工扣票）。**`idempotencyKey` 必传**（v70，缺失/空白 → `code=1`「缺少幂等键 idempotencyKey」）：`orderId` 可空，而不带订单的扣票在数据库层没有兜底（`uk_ticket_consume` 对 `order_id IS NULL` 零保护）⇒ 重复提交会重复扣。服务端按 `(customer_id, idempotencyKey)` 幂等，重试复用同一个键即原样返回、不再扣一次 |
| `GET` | `/api/tickets/customer/{customerId}` | {"STATION_MANAGER"} | `TicketAccountController.listByCustomerIdForStaff` |
| `POST` | `/api/tickets/purchase` | 客户会话 | `TicketAccountController.purchase`；同客户同编号必须保持站、商品、数量、方式、档位不变。摘要不含现价；命中原款先验内容，再跳过商品/价格现状校验。 |
| `GET` | `/api/tickets/purchase-result` | 客户会话 | `TicketAccountController.purchaseResult`；`idempotencyKey` 必传，只查当前客户原购票款。`data=null` 表示当次未查到，不授权换编号重付；有结果含 `paymentId/amount/status/statusText/stationId/productId/quantity/paymentMethod/packageId/unifiedQty`，不发起/确认收款。 |
| `POST` | `/api/tickets/purchase-intent/close` | 客户会话 | `TicketAccountController.closePurchaseIntent`；请求 `{idempotencyKey}`，只结束尚未登记任何款项的原编号，客户身份取登录态；不取消或退款已有款。 |
| `POST` | `/api/tickets/group-quote` | 客户会话 | 传 `{stationId,groupId,items:[{productId,quantity}]}`。按同组张数选档，检查每款可售与桶押金，返回 `minQty`、`quantity`、`amount` 及各款数量、单价、小计。 |
| `POST` | `/api/tickets/group-purchase` | 客户会话 | 在原选购内容上加 `paymentMethod`、`idempotencyKey`、`expectedAmount` 和 `expectedItems:[{productId,quantity,unitPrice}]`。服务端复核报价，生成一笔原款，收款后分款出票。可通过原购票结果接口查回活动和逐款快照。站长待收款、收款流水及客户收款记录以 `ticketGroupItems` 展示原明细。 |

购票恢复：普通错误、超时、一次空查询与本地缓存均不证明原请求已结束。结束接口在事务内与建款共用同客户/编号锁，当前读无任何原款才返回 `{idempotencyKey,closed:true,payment:null}` 并永久封锁此编号；已有购票原款返回 `{idempotencyKey,closed:false,payment:<原款结果>}`，已有非购票款则业务拒绝。已有款的金额、状态和资产不因该端点改变。客户端须核原编号、内容与会话周期，存储保存/删除失败继续保留原凭据；`unifiedQty` 区分统一档与同数量散买。部署协议及结构前提见运维说明，不能把未查到或失败文案当作可换键依据。

### 桶资产

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| `GET` | `/api/barrels/all-records` | {"STATION_MANAGER"} | `BarrelController.getAllRecords` |
| `GET` | `/api/barrels/records` | {"STATION_MANAGER"} | `BarrelController.listRecords` |
| `GET` | `/api/barrels/records/{id}/handover-evidence` | "STATION_MANAGER" | `BarrelController.handoverEvidence` —— 归属站只读核实随单原实收凭据、剩余可关联数量与原单可见性；同商品随单收桶须在 `status=2` 命令显式传 `deliveryReceiptId`，锁内复核并关联原实收，不重复记回桶 |
| `GET` | `/api/barrels/records/{id}/refund-eligibility` | "STATION_MANAGER" | `BarrelController.refundEligibility` —— 归属站交款前只读核对原款、可退金额和渠道；不执行退款，办理时仍重新校验 |
| `PUT` | `/api/barrels/records/{id}/status` | "STATION_MANAGER" | `BarrelController.handleReturn`（`status=3` 时**必须**带 `refundChannel`：`CASH` 当面交付 / `ONLINE` 原路退回；微信退款通道未接入 ⇒ `ONLINE` 明确拒绝，不假装已退） |
| `PUT` | `/api/barrels/records/{id}/refund-paid` | "STATION_MANAGER" | `BarrelController.markRefundPaid` —— 「押金已交顾客」**幂等**确认（重复调用不改原交付时间，只补事实，不动金额与状态） |
| `GET` | `/api/barrels/refund-undelivered` | "STATION_MANAGER" | `BarrelController.refundUndelivered` —— 「已核销未交付」**违规数据**只读清单（口径：`type=2 且 status=3 且 refund_paid_time IS NULL`） |
| `POST` | `/api/barrels/return` | {"STATION_MANAGER"} | `BarrelController.requestReturn` |
| `POST` | `/api/barrels/return-empty` | {"STATION_MANAGER"} | `BarrelController.returnEmpty` |
| `GET` | `/api/barrels/return/pending-confirmations` | 客户会话 | `BarrelController.pendingConfirmations`；只读当前登录客户本人各站已批准且仍需确认的退桶申请，返回 `recordId`、`stationId`、`stationName`；空数组表示当前没有待确认事项，不自动确认或修改申请。 |
| `GET` | `/api/barrels/return/preview` | {"STATION_MANAGER"} | `BarrelController.previewReturn` |
| `GET` | `/api/barrels/summary` | {"STATION_MANAGER"} | `BarrelController.getBarrelSummary` |
| `GET` | `/api/barrels/summary-by-type` | {"STATION_MANAGER"} | `BarrelController.getBarrelSummaryByType` |
| `GET` | `/api/manager/adjustments` | "STATION_MANAGER" | `ManagerAdjustmentController.list` |
| `POST` | `/api/manager/adjustments` | "STATION_MANAGER" | `ManagerAdjustmentController.create` |
| `POST` | `/api/manager/adjustments/preview` | "STATION_MANAGER" | `ManagerAdjustmentController.preview` |
| `GET` | `/api/manager/adjustments/{id}` | "STATION_MANAGER" | `ManagerAdjustmentController.detail` |
| `POST` | `/api/manager/adjustments/{id}/execute` | "STATION_MANAGER" | `ManagerAdjustmentController.execute` |
| `POST` | `/api/manager/adjustments/{id}/reverse` | "STATION_MANAGER" | `ManagerAdjustmentController.reverse` |
| `GET` | `/api/manager/barrel-loss` | {"STATION_MANAGER"} | `ManagerBarrelLossController.stats` |
| `GET` | `/api/manager/exceptions` | "STATION_MANAGER" | `ManagerExceptionController.list` |
| `POST` | `/api/manager/exceptions` | "STATION_MANAGER" | `ManagerExceptionController.create` |
| `GET` | `/api/manager/exceptions/config` | "STATION_MANAGER" | `ManagerExceptionController.getConfig` |
| `PUT` | `/api/manager/exceptions/config` | "STATION_MANAGER" | `ManagerExceptionController.updateConfig` |
| `GET` | `/api/manager/exceptions/stats` | "STATION_MANAGER" | `ManagerExceptionController.stats` |
| `GET` | `/api/manager/exceptions/{id}` | "STATION_MANAGER" | `ManagerExceptionController.getDetail` |
| `POST` | `/api/manager/exceptions/{id}/execute` | "STATION_MANAGER" | `ManagerExceptionController.execute` |
| `POST` | `/api/manager/exceptions/{id}/handle` | "STATION_MANAGER" | `ManagerExceptionController.handle` |
| `POST` | `/api/manager/exceptions/{id}/write-off` | "STATION_MANAGER" | `ManagerExceptionController.writeOff` |
| `GET` | `/api/manager/owed-barrels` | "STATION_MANAGER" | `ManagerOwedBarrelController.list` |

### 组织与人员

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| `GET` | `/api/manager/earning-items` | {"STATION_MANAGER"} | `ManagerPayrollController.listEarningItems` |
| `POST` | `/api/manager/earning-items` | {"STATION_MANAGER"} | `ManagerPayrollController.createEarningItem` |
| `GET` | `/api/manager/earning-items/directions` | {"STATION_MANAGER"} | `ManagerPayrollController.earningItemDirections` |
| `DELETE` | `/api/manager/earning-items/{id}` | {"STATION_MANAGER"} | `ManagerPayrollController.deleteEarningItem` |
| `PUT` | `/api/manager/earning-items/{id}` | {"STATION_MANAGER"} | `ManagerPayrollController.updateEarningItem` |
| `POST` | `/api/manager/earning-items/{id}/status` | {"STATION_MANAGER"} | `ManagerPayrollController.setEarningItemStatus` |
| `GET` | `/api/manager/earnings` | {"STATION_MANAGER"} | `ManagerPayrollController.listEarnings` |
| `GET` | `/api/manager/payroll` | {"STATION_MANAGER"} | `ManagerPayrollController.listPayrolls` |
| `GET` | `/api/manager/payroll/preview` | {"STATION_MANAGER"} | `ManagerPayrollController.previewPayroll` |
| `POST` | `/api/manager/payroll/settle` | {"STATION_MANAGER"} | `ManagerPayrollController.settlePayroll` |
| `GET` | `/api/manager/payroll/{id}/settlement-preview` | {"STATION_MANAGER"} | `ManagerPayrollController.historicalSettlementPreview` |
| `POST` | `/api/manager/payroll/{id}/settle` | {"STATION_MANAGER"} | `ManagerPayrollController.settleHistoricalPayroll` |
| `POST` | `/api/manager/payroll` | {"STATION_MANAGER"} | `ManagerPayrollController.generatePayroll` |
| `POST` | `/api/manager/payroll/adjust` | {"STATION_MANAGER"} | `ManagerPayrollController.adjustEarning` |
| `POST` | `/api/manager/payroll/{id}/confirm` | {"STATION_MANAGER"} | `ManagerPayrollController.confirmPayroll` |
| `POST` | `/api/manager/payroll/{id}/pay` | {"STATION_MANAGER"} | `ManagerPayrollController.payPayroll` |
| `GET` | `/api/manager/piece-rate` | {"STATION_MANAGER"} | `ManagerPayrollController.getPieceRates` |
| `PUT` | `/api/manager/piece-rate` | {"STATION_MANAGER"} | `ManagerPayrollController.savePieceRate` |
| `GET` | `/api/staff` | "STATION_MANAGER" | `StaffController.listAll` |
| `POST` | `/api/staff` | "STATION_MANAGER" | `StaffController.save` |
| `DELETE` | `/api/staff/{id}` | "STATION_MANAGER" | `StaffController.delete` |
| `GET` | `/api/staff/{id}` | "STATION_MANAGER" | `StaffController.getById` |
| `PUT` | `/api/staff/{id}` | "STATION_MANAGER" | `StaffController.update` |
| `GET` | `/api/staff/{id}/profile` | "STATION_MANAGER" | `StaffController.getProfile` |
| `GET` | `/api/stations ／ /api/station` | {"STATION_MANAGER"} | `StationController.listAll` |
| `POST` | `/api/stations ／ /api/station` | {"STATION_MANAGER"} | `StationController.save` |
| `GET` | `/api/stations/mine ／ /api/station/mine` | {"STATION_MANAGER"} | `StationController.getMyStation` |
| `PUT` | `/api/stations/mine/coordinates ／ /api/station/mine/coordinates` | {"STATION_MANAGER"} | `StationController.updateCoordinates` |
| `GET` | `/api/stations/mine/list ／ /api/station/mine/list` | {"STATION_MANAGER"} | `StationController.listMyStations` |
| `GET` | `/api/stations/discover ／ /api/station/discover` | 无（公开） | `StationController.discover`：按坐标或完整省市发现可配送新站，参数与范围见上方公开白名单 |
| `GET` | `/api/stations/public ／ /api/station/public` | {"STATION_MANAGER"} | `StationController.listPublic` |
| `GET` | `/api/stations/search ／ /api/station/search` | {"STATION_MANAGER"} | `StationController.search` |
| `DELETE` | `/api/stations/{id} ／ /api/station/{id}` | {"STATION_MANAGER"} | `StationController.delete` |
| `GET` | `/api/stations/{id} ／ /api/station/{id}` | {"STATION_MANAGER"} | `StationController.getById` |
| `PUT` | `/api/stations/{id} ／ /api/station/{id}` | {"STATION_MANAGER"} | `StationController.update` |
| `PUT` | `/api/stations/{id}/profile ／ /api/station/{id}/profile` | {"STATION_MANAGER"} | `StationController.updateProfile`：本站资料、地址与地图点原子保存 |
| `GET` | `/api/stations/{id}/public-phone ／ /api/station/{id}/public-phone` | {"STATION_MANAGER"} | `StationController.getPublicPhone` |
| `GET` | `/api/stations/{id}/status ／ /api/station/{id}/status` | {"STATION_MANAGER"} | `StationController.getPublicStatus` |

#### 水站资料与地图点融合（2026-10-31）

`PUT /api/stations/{id}/profile` 仅允许当前站长操作其登录态所属水站；返回 `Result<Station>` 回读结果。独立新路径使旧后端明确拒绝新请求，不会忽略新字段后只改文字却返回成功。旧资料与坐标接口保留，新界面不得串两次请求伪装原子保存。

- `address` 非空、最多200字；`coordinateMode` 必须为 `SET/KEEP/CLEAR`。
- `SET`：地图重选，必须同时提供合法 `lat/lng`（纬度±90、经度±180），同一事务、同一SQL更新文字与两坐标。
- `KEEP`：调用方明确确认只补门牌/说明，保留锁内读取的当前地图点；不得夹带坐标。服务端不能从文字判定是否迁址，也不证明点址一致，前端不可把KEEP作为任意改地址的静默默认。地点变化须SET或明确CLEAR。
- `CLEAR`：明确采用无地图点的手填地址，同时清空两坐标；不得夹带坐标。不自动调用设备位置或猜测坐标。
- 可一起提交 `name/phone/status`；未传保留。名称/电话提供时非空且分别限100/30字，状态限1/2。非法参数全部拒绝，其他资料字段亦不写。
- 沿用六位小数坐标存储，回显以成功响应的 `data.address/lat/lng` 为准。失败按body `code`处理，不把旧服务的404或失败回执当保存成功。
- 当前不带版本号CAS或跨超时的请求凭据：数据库锁与单条更新保证一次请求原子一致，不能阻止后到请求覆盖其显式提交字段。超时结果未知时先回读核实，不把它当事务已回滚，也不自动重复写。

顾客地址原路径不变：编辑未传 `isDefault` 保留原默认，0/1显式修改，新增或编辑设默认在客户锁内串行且保持唯一；显式取消允许没有默认地址，不自动改选。坐标两项都空允许手填，半项或越界拒绝。当前schema仍有订单外键、无软删除列，已被订单引用的本人地址删除返回code=1及“该地址已被订单使用，暂不能删除；可编辑原地址或新增地址”，地址与订单原样保留；未引用本人地址才实际删除。

### 运营支撑

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| `GET` | `/api/dashboard/report` | {"STATION_MANAGER"} | `DashboardController.report` |
| `GET` | `/api/manager/alerts` | "STATION_MANAGER" | `ManagerAlertController.list` |
| `GET` | `/api/manager/customers/{customerId}/privileges` | {"STATION_MANAGER"} | `ManagerCustomerPrivilegeController.list` |
| `POST` | `/api/manager/customers/{customerId}/privileges` | {"STATION_MANAGER"} | `ManagerCustomerPrivilegeController.grant` |
| `DELETE` | `/api/manager/customers/{customerId}/privileges/{type}` | {"STATION_MANAGER"} | `ManagerCustomerPrivilegeController.revoke` |
| `GET` | `/api/manager/gross-profit` | {"STATION_MANAGER"} | `ManagerGrossProfitController.report` |
| `PUT` | `/api/manager/gross-profit/cost` | {"STATION_MANAGER"} | `ManagerGrossProfitController.setCost` |
| `GET` | `/api/manager/gross-profit/missing-cost` | {"STATION_MANAGER"} | `ManagerGrossProfitController.missingCost` |
| `GET` | `/api/manager/pending-summary` | {"STATION_MANAGER"} | `ManagerPendingSummaryController.summary` |
| `GET` | `/api/manager/pending-summary/return-record/{recordId}` | {"STATION_MANAGER"} | `ManagerPendingSummaryController.returnRecord`；只读本站原退桶申请 |
| `GET` | `/api/manager/reconciliation` | "STATION_MANAGER" | `ManagerReconciliationController.check` |
| `GET` | `/api/manager/setup-guide` | {"STATION_MANAGER"} | `ManagerSetupGuideController.guide` |
| `GET` | `/api/manager/station-status` | "STATION_MANAGER" | `ManagerStationStatusController.get` |
| `PUT` | `/api/manager/station-status` | "STATION_MANAGER" | `ManagerStationStatusController.update` |
| `PUT` | `/api/manager/station-status/hours` | "STATION_MANAGER" | `ManagerStationStatusController.updateHours` |
| `GET` | `/api/manager/todo-summary` | {"STATION_MANAGER"} | `ManagerTodoController.summary` |

### 协议与本人资料请求（准备能力，正式及受理默认关闭）

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| `GET` | `/api/agreements/current` | 公开正文 | `AgreementController.current`；`audience=CUSTOMER/STAFF`，返回启用状态、提示与当前两类正文 |
| `GET` | `/api/agreements/documents/{versionId}` | 公开正文 | `AgreementController.document`；指定版本只读，旧版本不等于可接受当前条款 |
| `POST` | `/api/agreements/acknowledgements` | 本人真实客户/员工（服务层校验） | `AgreementController.acknowledge`；`type=user/privacy`、`versionId`；仅启用且生效的当前对应正文可记录，当前草稿拒绝 |
| `GET` | `/api/agreements/acknowledgements/my` | 本人真实客户/员工（服务层校验） | `AgreementController.mine`；仅本人事件，拒绝任何查询参数 |
| `GET` | `/api/account/data-requests/options` | 本人真实客户/员工（服务层校验） | `AccountDataRequestController.options`；受理开关/渠道、后端请求类型及客户检查能力，拒绝身份/站别等查询参数 |
| `POST` | `/api/account/data-requests` | 本人真实客户/员工（服务层校验） | `AccountDataRequestController.submit`；`requestType`、可选`note`≤500、必填ASCII请求键`idempotencyKey`≤64；只登记SUBMITTED，新登记默认关闭 |
| `GET` | `/api/account/data-requests/my` | 本人真实客户/员工（服务层校验） | `AccountDataRequestController.mine`；仅允许可选正数`beforeId`，`items`每页最多50、`nextBeforeId`；拒绝其他参数 |
| `GET` | `/api/account/data-requests/{id}` | 本人真实客户/员工（服务层校验） | `AccountDataRequestController.detail`；本人记录与客户CLOSURE的当前只读检查；拒绝查询参数，不执行资料处理 |

协议 `app.agreements.formal-enabled` 默认false；正文SHA256、当前版本、APPROVED审核元数据、真实主体/联系方式及生效时间共同决定是否可确认，开关不能将占位草稿变为正式稿。条款接受与隐私告知确认分事件，后者不表示所有处理获同意。两种微信登录可选 `agreement={termsVersionId,privacyVersionId}`，服务端先核版本再交换code，并随真实身份写入正文快照/事件；响应附 `agreementCatalog/agreementRecorded`。字段缺失或草稿不伪造接受；开发登录、刷新及阅读不记事件，UNSELECTED白名单不扩展。

资料请求 `app.account-data-requests.enabled` 默认false；启用前受理人/渠道须真实完整。请求类型ACCESS/CORRECTION/EXPORT/DELETION/CLOSURE只表达意图，未结事项或检查失败不拒绝受理；没有实际导出、删除、匿名化、注销、处理完成或撤销凭据命令。暂停受理仍可查询本人历史及重放已登记原请求。两端正文/资料页已完成2026-10-08统一验证；2026-10-09当前草稿增量另行定向验证，不以旧CI覆盖本轮增量。客户用户协议r3仅明确新增费用/站方新安排须必要授权、免费原安排免再次确认，r2指定版本仍可读，状态DRAFT、reviewApproved=false、正式及受理开关默认关闭；详见 [协议与资料请求规格](../design/协议版本与账户资料请求.md)。

### 内容与文件

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| `POST` | `/api/feedback` | 登录客户/员工 | `FeedbackController.submit`；普通反馈保留原匿名规则 |
| `GET` | `/api/feedback/customers` | {"STATION_MANAGER"} | `FeedbackController.customerFeedback` |
| `GET` | `/api/feedback/my` | 本人客户/员工 | `FeedbackController.my`；客户含本人关联记录及站长追加说明，员工通用反馈不借此穿透退款责任站权限 |
| `POST` | `/api/feedback/refund-notes` | 本人客户/责任站站长（服务层校验） | `FeedbackController.appendRefundNote`；`refundType`、`refundId`、`idempotencyKey`，说明/联系方式可选；仅追加，不执行资金或状态命令 |
| `GET` | `/api/feedback/refund-notes` | 本人客户/责任站站长（服务层校验） | `FeedbackController.refundNotes`；按原款/申请读说明，停业历史仍可访问 |
| `GET` | `/api/feedback/refund-options` | 本人客户（会话） | `FeedbackController.refundOptions`；`page`默认1，每页200个本人退押金申请及已收原款候选，`hasMore`如实标识；选项不代表退款成功 |
| `GET` | `/api/feedback/refund-disputes` | 本人客户/精确责任站站长（服务层校验） | `FeedbackController.refundDisputes`；`page`默认1、每页200，争议状态与历史，不收退款 |
| `POST` | `/api/feedback/refund-disputes/open` | 客户本人（服务层校验） | `FeedbackController.openDispute`；本人提出/重提，员工不得代提 |
| `POST` | `/api/feedback/refund-disputes/close` | "STATION_MANAGER"；精确责任站 | `FeedbackController.closeDispute`；必填处理结果、OPEN与期望版本；无需客户确认，客户仍可重提 |
| `GET` | `/api/files` | {"STATION_MANAGER"} | `FileManageController.list` |
| `POST` | `/api/files/upload` | {"STATION_MANAGER"} | `FileManageController.upload` |
| `DELETE` | `/api/files/{id}` | {"STATION_MANAGER"} | `FileManageController.delete`；须有明确上传人且为本人，他站文件拒绝；平台可见不等于可删，双 NULL 不放行。 |
| `GET` | `/api/notices` | {"STATION_MANAGER"} | `NoticeController.listPublished` |
| `POST` | `/api/notices` | {"STATION_MANAGER"} | `NoticeController.save` |
| `GET` | `/api/notices/all` | {"STATION_MANAGER"} | `NoticeController.listAll` |
| `DELETE` | `/api/notices/{id}` | {"STATION_MANAGER"} | `NoticeController.delete` |
| `GET` | `/api/notices/{id}` | {"STATION_MANAGER"} | `NoticeController.getById` |
| `PUT` | `/api/notices/{id}` | {"STATION_MANAGER"} | `NoticeController.update` |

客户端自动报障复用 `POST /api/feedback`，保持实名且须本人明确确认。仅 HTTP 200 且业务 `code=0/200` 显示已上报；业务拒绝、401、其他 HTTP 状态、损坏响应及网络失败显示相应失败原因，并释放本登录周期该错误的去重记录，允许再次确认上报。反馈请求直接调用 transport，不递归询问、不自动重发；正在询问/提交或已完成/取消的相同错误仍去重，换会话独立处理，旧确认与回执不影响新会话。

### 检索与通用

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| `POST` | `/api/common/upload` | — | `CommonController.upload` |
| `GET` | `/api/search` | {"STATION_MANAGER"} | `SearchController.search` |
| `GET` | `/api/system/health` | — | `SystemController.health`（公开，见 §3 白名单；静态存活探针，不查库） |
| `GET` | `/api/ui-assets/scene-home-water` | — | `UiSceneController.scene`（公开、固定场景图；返回短期 URL 与刷新时间） |

通用上传成功仍以`data`返回临时预览URL，另附顶级`objectName`为本次实际上传的对象键。商品保存应传`imageObjectName: objectName`，不能把临时URL或`cloud://`文件标识当对象键；未收到可靠对象键时，员工商品上传保持结果待核实。旧的仅预览/证据调用方继续读取字符串`data`，鉴权、上传目录和公共商品归属权限不变。

---

## 6. 已删除的端点

以下端点**曾经存在但已经删除**。旧文档里仍可能出现，不要再调用；
零引用结论登记在 [`../audit/删除登记表.md`](../audit/删除登记表.md)（删除登记表正本）。

| 端点 | 删除原因 |
|---|---|
| `PUT /api/orders/{id}/status` | 状态改写只允许经 `OrderWorkflowServiceImpl` 编排，不开放通用改状态入口 |
| `POST /api/orders`（裸实体整行更新） | 由客户端直传 `Orders` 实体，可改金额 / 履约站（连带结算站）/ 配送员 / 支付方式，且无状态 CAS。订单修改一律走具名业务命令或带 expected-state 的专用列更新（2026-09-25，架构评审问题 2；零调用方） |
| `POST /api/manager/reconciliation/run` | 会写**全平台**对账结果 = 跨租户泄露；现只保留只读的 `GET`，运维记录由定时任务落表 |
| `GET /api/payments/config` | 站点级线下支付总开关已移除，货到付款收敛为客户级授权 |
| `GET /api/barrels/assets` | 被桶权益批次模型取代 |
| `POST /api/barrels/handle-exception` | 被桶异常单闭环取代 |
| `GET /api/dashboard/station-exception*` | 同上 |
| `GET /api/dashboard/today` | 零消费端点，且其 `pendingOrders` 只按状态数、与待分配列表的付款闸门口径分叉（2026-09-27 产品批准，守护用例断言 `code=404`） |
| `GET /api/dashboard/overview` | 同一批删除：只服务于已删的 Vue 管理后台看板 |

---

## 7. 待确认事项

| 待确认内容 | 需要的验证手段 | 影响 |
|---|---|---|
| `/api/auth/bind-staff` 出现在 `AuthInterceptor` 的 `excludePathPatterns` 里（免登录） | 读该方法实现，确认它内部是否有独立的身份校验（如依赖一次性凭据而非登录态） | 若是纯匿名可写端点，等于任何人可发起员工与站点的绑定；需确认或补校验 |
| 端点清单会随代码漂移 | 需要时按 `controller/**` 注解重新生成，或把生成脚本纳入 CI | 本文与代码不一致时**一律以代码为准** |
| 微信支付端点尚未接入 | 取决于商户资质 | 接入后需新增支付回调端点，并在本文补一节回调约定 |

---

## 相关文档

- [`../architecture/01-系统架构.md`](../architecture/01-系统架构.md) —— 分层、横切关注点与模块划分
- [`../architecture/02-领域模型.md`](../architecture/02-领域模型.md) —— 三站语义、状态机与判权表
- [`../development/01-测试体系.md`](../development/01-测试体系.md) —— 断言约定（为什么判 `code` 而不是 HTTP 状态）
- [`../audit/删除登记表.md`](../audit/删除登记表.md) —— 删除登记表正本

## 2026-10-01 v71 业务调整入口

| 方法 | 路径 | 身份与用途 |
|---|---|---|
| `GET` | `/api/barrel-rights/quote` | 客户本人，独立押金报价 |
| `POST` | `/api/barrel-rights/purchase` | 客户本人，创建独立购买意图 |
| `GET` | `/api/barrel-rights` | 客户本人，购买历史与未知结果查询 |
| `PUT` | `/api/barrel-rights/{id}/withdraw` | 客户本人，撤回未确认未交款意图 |
| `PUT` | `/api/barrels/records/{id}/withdraw` | 客户本人，撤回未交接申请 |
| `PUT` | `/api/barrels/records/{id}/approve` | 归属站站长，批准取桶/退款安排 |
| `PUT` | `/api/barrels/records/{id}/customer-confirm` | 客户本人，确认批准安排 |
| `PUT` | `/api/barrels/records/{id}/arrangement` | 客户本人；`BarrelController.changeReturnArrangement`，只改本人未交接申请的安排，不改数量/账务；实现已冻结，统一验收待完成 |
| `PUT` | `/api/barrels/records/{id}/manager-arrangement` | "STATION_MANAGER"；`BarrelController.proposeReturnArrangement`，归属站提新安排，不代客户签确认；实现已冻结，统一验收待完成 |
| `GET` | `/api/payments/{id}/refund-preview` | 授权站长，退款组成与余额预览 |
| `GET` | `/api/manager/business-waiting` | 站长，本站当前缺货、退桶审批提醒、已收桶待退款及站间返还/净桶责任 |
| `GET` | `/api/manager/ticket-exit-batches` | 原款站站长，可按真实批次退剩余票 |
| `GET` | `/api/manager/refusal-cases` | 当事站站长，拒付事实台账 |
| `PUT` | `/api/manager/refusal-cases/{orderId}/confirm-freeze` | 资产站站长，核实冻结本站退款资格；当前待收款/未取消/未撤销/未解除CAS |
| `GET` | `/api/manager/refusal-cases/{orderId}/history` | "STATION_MANAGER"；原债权站或资产站，追加动作历史 |
| `POST` | `/api/manager/refusal-cases/{orderId}/revoke` | "STATION_MANAGER"；原债权站，撤销本案误判；同站原子解除本案冻结 |
| `POST` | `/api/manager/refusal-cases/{orderId}/release-freeze` | "STATION_MANAGER"；资产站，独立解除本案已确认冻结 |
| `GET` | `/api/manager/dispatch-agreements/{orderId}` | 当事站/池接收站站长，服务和桶报价 |
| `PUT` | `/api/manager/dispatch-agreements/{orderId}` | 归属站站长，接受前修改完整报价 |
| `GET` | `/api/manager/station-barrel-balances` | 当事站站长，实际净送桶和争议待办 |
| `POST` | `/api/manager/station-barrel-balances/{orderId}/dispute` | 当事站站长，记录桶争议 |
| `PUT` | `/api/manager/station-barrel-balances/{orderId}/proposal` | 归属站站长，提出处理方案 |
| `POST` | `/api/manager/station-barrel-balances/{orderId}/agree` | 履约站站长，确认处理方案 |
| `POST` | `/api/manager/station-barrel-balances/{orderId}/received` | 双方站长，各确认本方实际交接 |
| `GET` | `/api/manager/inter-station-recoveries` | 当事站站长，冲销后的返还债务 |
| `POST` | `/api/manager/inter-station-recoveries/{orderId}/sent` | 返还付款站站长，实际交付返还款 |
| `POST` | `/api/manager/inter-station-recoveries/{orderId}/received` | 收款站站长，实际收到返还款 |
| `POST` | `/api/inventory/{productId}/loss` | 本站站长，实物损失与受影响预留 |

独立桶权益：`GET /api/barrel-rights/quote`、`POST /api/barrel-rights/purchase`、`GET /api/barrel-rights`、`PUT /api/barrel-rights/{id}/withdraw`。仅实际款确认后生效；请求站/商品/数量及幂等键不可自算金额。

新退还：`PUT /api/barrels/records/{id}/approve` 批准安排；`PUT /api/barrels/records/{id}/customer-confirm` 客户确认；旧 status 收桶/退款命令对新凭据强制阶段闸门。收桶费单独支付和退款。

消费：`GET /api/payments/{id}/refund-preview`、`PUT /api/payments/{id}/refund`，scope 为 WATER/SERVICE/ALL_CONSUMPTION；购票剩余退款还须 expectedTicketQty、expectedTicketAmount，与已确认余额变化不符时整笔回滚。无订单购票批次还须 idempotencyKey（≤64 字符）：同键同数量/金额重试返回原结果，同键换内容或换键但余额/累计上限已变则拒绝。

站长：`GET /api/manager/business-waiting`、`GET /api/manager/ticket-exit-batches`、`GET /api/manager/refusal-cases`、`PUT /api/manager/refusal-cases/{orderId}/confirm-freeze`；`GET/PUT /api/manager/dispatch-agreements/{orderId}` 每单报酬和桶安排；`GET /api/manager/station-barrel-balances` 与 `{orderId}/dispute`、`proposal`、`agree`、`received` 处理实际桶争议及双方交接；`GET /api/manager/inter-station-recoveries` 与 `{orderId}/sent`、`received` 处理已付款返还。新库存损失 `POST /api/inventory/{productId}/loss` 必传预期实物、目标实物及原因。

注解、DTO 与当前源码为端点正本；资金手工登记要求实际已交付，系统不自动转账。

### 站长日常责任读数（2026-10-02）

`GET /api/manager/pending-summary` 与业务等待页使用同源的责任计数。新增 `waitingStock` 默认 P0；`returnRefund`、`recoverySend`、`recoveryReceive`、`barrelHandover`、`barrelDispute` 默认 P1，保留现有级别覆盖。每项 `available` 表示数量已核对；结构未就绪时相关 `count` 为 null、`available=false`，整体 `complete=false`。`p0Total` 仍是非零 P0 项的数量，不能当各项总单数。读取失败或未知不能解释为已全部处理完。

`GET /api/manager/business-waiting` 返回 `stock`、`returns`、`recoveries`、`barrels` 当前责任列表，以及 `counts`、`limit`、`schemaAvailable`。`counts` 含 `waitingStock`、`returnsTotal`、`returnRefund`、`recoveriesTotal`、`recoverySend`、`recoveryReceive`、`barrelsTotal`、`barrelHandover`、`barrelDispute`；总数不受列表展示上限影响。行保留原 `orderId` 或 `recordId`，附 `responsibleStationId`、`waitingSinceTime`、`waitingSinceLabel`、`waitingReason`、`nextAction`、`nextActionText`。各站只见自己当前可办理的动作，历史终态不计入责任；缺货按履约站，客户资产退款仍按归属站。

`GET /api/manager/pending-summary/return-record/{recordId}` 仅站长可调，站别取登录态；查询限制本站且 `type=2`，返回原 `BarrelRecord`、`returnDetail` 与沿用桶账的 `owedBuckets`。已收口原申请仍可查看，不受历史列表上限影响。此端点只读，审批、收桶、退款继续调用原业务命令；其他站的编号不能穿透读取。

### 站长管理只读展示补充（2026-10-06）

- 本站客户搜索 `/api/manager/order-assist/customers` 的每项新增 `adjustmentEligible`；只在客户与登录站有绑定时为 true。搜索归属仍为绑定∪本站订单，资产调整的创建/执行继续再次校验绑定。
- `/api/customers/{id}/assets` 同样下发本站 `adjustmentEligible`，用于预选客户再次核对；未取得明确 true 时新建页不允许试算或提交。
- `/api/manager/adjustments` 的本站单据补 `customerName`、`customerPhone`，不改变单据站别权限。
- `/api/manager/pending-summary` 新增 `businessWaitingTotal`，为六类业务责任数量之和（事项数，不是去重订单数）；任何分类不可用时为 null。管理菜单应收角标使用 `overdueReceivable`（逾期客户数），退桶角标使用 `barrelReturn`，未知显示“未核对”。
- 2026-10-11：`barrelReturn` 按登录站 `barrel_record.type=2/status=1` 全量 COUNT，保持原待审定义；新增 `refundDispute`（“退款争议待处理”，默认 P1），按 `refund_dispute.responsible_station_id=登录站 AND status=OPEN` 全量 COUNT。基础退款已完成仍可有 OPEN 争议，CLOSED 不计，重提 OPEN 再计；与 `/api/feedback/refund-disputes` 的持久责任清单同源。该项独立于原六类 `businessWaitingTotal`，首页待办和客户反馈入口角标消费；查询失败或缺失计数不返回成功零值。
- 异常列表 `/api/manager/exceptions` 的待处理筛选使用 `status=STAFF_RECORDED`，与首页待办同源，并继续用 `page/size` 翻页；近30天统计独立于历史列表筛选。

站长历史页的现行查询范围：

- 订单页使用 `GET /api/orders` 的 `page/pageSize` 服务端分页，可筛客户、状态与下单起止日期，结束日包含当天。页面每页取回 20 条；跨站履约汇总另列，不随本页客户、日期、状态筛选变化。
- 水票购买收款历史先读取支付记录，再按 `orderId` 为空且 `ticketQty > 0`、生成日期进行本地筛选。全站读取最近 200 笔支付，不能称为全部购票历史；选择客户后读取该客户本站全部支付记录，每次“显示更多”仅展开已取回的 50 条，不是服务端分页。此页不是持券余额或补票记录。
- 工资结算单历史 `GET /api/manager/payroll` 默认读取本站最近 100 张，单页 `limit` 限于 1～500；可带正数 `beforeId`，按本站 `id DESC` 严格读取 `id < beforeId`，末页之后返回空数组；非正游标明确返回业务错误“读取位置无效”。仍返回原数组，站别只取登录态，他站ID仅作数值边界，不授权他站读取。员工姓名/编号和结算期间相交日期均在已加载资料内筛选；继续加载后才扩大读取范围，不改变生成结算单的期间。读取失败保留原资料与游标并标明未重新核对，不能由本地筛选消除读取失败。
- 资产调整列表只支持客户过滤和 `page/size`，默认 20、最多 100；调整类型、状态和日期不是现行接口的筛选参数。资产摘要是只读查询，刷新不得改变客户选择、表单内容或幂等意图；试算显示的内容必须与实际提交内容属于同一客户、站别和表单版本。

### 本人注销前只读检查（2026-10-05）

| 方法 | 路径 | 身份与用途 |
|---|---|---|
| `GET` | `/api/customer/account/closure-check` | 客户本人，全事实站只读清结检查，不执行注销 |

`GET /api/customer/account/closure-check` 仅已认证客户本人可访问，不接受任何身份/站别查询参数；员工与他人不可代查。无写命令、无新表或迁移。

返回 `complete`、`clear`、`message`、`checkedAt`、固定用途提示、全部事实站的最小站名/状态及 `blockingItems`。项目只带站别、类别、数量/金额、人工清结入口，不下发客户姓名/电话/openid或原流水详情。`clear=true` 仅表示本次完整读取未发现未结事项，不代表可注销或已经注销。任何结构、查询、事务完成或结果形状失败均 `complete=false, clear=false`，提示“检查未完成”，不展示部分结论。

事实站含停业站、仅有独立资产且未绑定/无水单的站；全量聚合不套用历史展示条数上限。未结订单、待收款、付款凭据、独立/随单押金购买、真实押金余额、桶/水票批次、回桶占用/欠桶、退还与异常分别检查，不跨站或商品相抵。未知站别状态、历史或凭据不完整标为人工核实，`complete=false, clear=false` 并提示“检查未完成”，不新造欠款。入口转现有客服，并明确原事实站，避免把当前选择站的资产页面误当隐藏站清结结果。实际注销/匿名化/资料留存和导出规则仍按design/16 §12 C-10待拍板，当前没有该命令。

### 资产、员工与工资写命令边界（2026-10-08）

资产调整 `clientToken` 必填且最多64字符；同键完整请求不一致拒绝，金额/单价必须可按分无损保存。试算、创建、执行均核本站绑定；冲正保留原单关联与原子执行。员工 CRUD 仅本站站长，创建的站别/配送员角色由服务器限定，更新只接受白名单且防越站/改站长/改本人。工资生成先认本站历史收益，无收益时才核本站现员工角色；转站或已删除员工的本站历史清结仍保留。以上不是新增跨站调整入口，当前源码与事务校验仍为正本。

### 异常结案写命令（2026-10-08 已编写，后端待验）

拒付撤销/解除请求为非负 `expectedVersion`、必填 `idempotencyKey`≤64及必填 `reason`≤1000；退款争议写请求再带 `refundType/refundId`，不接受身份、站别或金额。本人/原责任站来自会话和原凭据，同键只重放原回执，同键改内容/版本拒绝；新动作采用锁与版本/状态CAS，审计失败整笔回滚。未知结果须用原键、原理由和原版本查回重试。

债权站撤销不免债、不恢复赊账；跨站资产站独立复核，处理一案不解除其他有效案。争议CLOSED只是责任站已登记处理结果，客户可重新OPEN；不改实收/退款事实、资金资产、原退款资格或再次退款。新增v77结构和启动护栏未执行后端/DB验证；客户减负的免费原安排、安排更新、取消可见/CAS和首次须知免勾选仍由另一任务实施中，此处不声称已通过。

安排变更当前DTO：`pickupMode=STORE/PICKUP/COMBINED`、可选`companionOrderId`、`expectedVersion`≥1、必填`idempotencyKey`≤64及`reason`≤200；不接受资产数量、退款金额或服务费改写。v78与流程已冻结且DDL已合入schema，当前登记不代表后端编译或真实事务已通过。

### 2026-10-08 冻结接口与认证事务补充

退还批准 `/api/barrels/records/{id}/approve`、本人授权 `/api/barrels/records/{id}/customer-confirm` 增加expectedVersion：v1保留旧客户端兼容，安排变更后的v2+必须带当前版本；旧确认不得授权新安排。免费原安排批准后可交接，新增收费或站方实质新安排仍需授权。两种安排PUT只变安排版本，原申请资产、金额/原款和初始幂等内容保留，已付旧服务费先实际原款退款；变更不执行收费/退款。

`GET /api/orders/{id}` 现附 `customerCancelRequest`（准确请求ID、状态文案、结果说明、提交/处理时间）；待处理时canCancel=false。提出请求不暂停配送；批准取消成功后送达必须在副作用前拒绝，完成配送可保留自动关闭原因，不新造售后。

员工微信换码异常分类在WeChatLoginService专用入口保留：BusinessException原样抛出，其他RuntimeException保留原业务前缀；认证事务不捕获失败，协议事件和会话写入共同回滚。草稿不记录接受、UNSELECTED不记正式事件，公开白名单/权限不扩展。新增回滚专项已编写，当前编译和真实HTTP证据尚待统一运行。

### 2026-10-08 本地统一验收结果

上述“后端待验/尚待运行”为冻结记录。当前接口已完成真实HTTP/MySQL多角色及并发专项、稳定最终源码全量回归；运行输入与测试策略无漂移，矩阵按本次完整XML更新。客户确认联表写入两张表的合法两行计数已修，仍保留状态/版本CAS、收费与站方新安排授权、金额/数量和原款/占用边界；没有修改接口路径或扩大权限。详情及精确恢复见 [v76–v78统一验收回执](../audit/2026-10-08-v76-v78-统一验收.md)。

真实配置、微信、真机、生产迁移/部署未在本轮验证或启用，正式协议及资料受理保持准备状态。通用订单读取风险仍待另行复核，本轮全量通过不表示该未测面已关闭。


## 2026-10-08 四路收尾只读入口与录入契约

| 方法 | 路径 | 调用方与归属 | 参数与行为 |
|---|---|---|---|
| `GET` | `/api/customer-assets/stations` | 顾客本人，身份由JWT取，不接受customerId | `afterStationId=0`、`limit=20`；本人关联站的去重目录，含历史、零余额和停业站；只读，不产生绑定。 |
| `GET` | `/api/customer-assets/stations/{stationId}` | 顾客本人且与站有关联 | 不相关站拒绝；查看站不改变全局下单站，购买仍显式校验站别。 |
| `GET` | `/api/manager/business-waiting/returns` | 站长当前站 | `scope=ACTIVE`或`ALL`，可选`beforeId`；固定50条，申请ID倒序，返回`stationId/scope/limit/items/nextBeforeId`。 |
| `GET` | `/api/manager/refusal-cases/page` | 站长当前资产站或债权站 | `scope=ACTIVE`或`ALL`；`beforeId`与`orderId`互斥，定位返回LOOKUP；固定50条，不新增写权限。 |

`POST /api/manager/payroll/adjust`须带`idempotencyKey`，站级同键同内容重放原工资条目；改员工、条目、金额或说明拒绝，金额最多两位小数并受现有列精度约束。发布前须装v79，历史清结权限沿用。通用订单列表/详情按当前角色、本人任务和履约站过滤，跨站保留收件快照而抹客户档案；指定退回必须有真实申请，等待期间不越过履约闸门，批准/拒绝核原状态与精确申请。正式协议及资料处理仍关闭。统一验证进行中，不以作者静态检查冒称HTTP/MySQL通过。


## 2026-10-28 可选入库成本与收入视图

`POST /api/inventory/inbound-with-cost-receipt?stationId=...` 为本站站长入口，与原入库回执契约一致：`clientRequestId` 必填，每个 `items` 行带 `productId/quantity`，可选 `costAmount` 表示本次该行的进货总成本。省略或 `null` 保持未知；0 有效；金额非负、最多两位小数且不得超过数据库金额精度。同编号同数量同成本重放原回执，改成本也视为改内容并拒绝；结果未知时沿原编号和内容核对。旧 `/inbound-with-receipt` 保留兼容，新员工端使用独立的新路径，避免旧后台忽略成本后误报成功。

`GET /api/inventory` 与 `/api/inventory/records` 新增的 `costAmount` 只向本站站长返回，站号取登录态；顾客可售商品使用不含成本字段的 `StationProductVO`。`GET /api/manager/gross-profit` 的 `incomeBasisNote` 说明销售收入包含尚未收款的订单水费/服务费与已收票款，不等于到账现金；计算口径未改。新增 `costComplete`；所选期间任一商品缺实际出库成本时，`totalCost/totalProfit/netProfit` 与所有明细的 `profit` 均为 `null`，收入仍沿原订单、真实票款与退款口径给出。商品目录中无关的未填成本不影响完整期间。旧 `PUT /cost` 保留路径并返回业务拒绝，提示入库时选填；`GET /missing-cost` 保留兼容，不再形成补价任务。

## 2026-10-11 合作款经营摘要与停业站接入边界

`GET /api/manager/gross-profit`保留原路径、站长权限和销售利润字段；站别只取登录态，`from/to`仍按原订单创建日期（含结束日）筛选。新增`cooperation`：`available`说明结构是否已安装；不可用时只有说明，不编零金额。已安装时分别给出原接受报酬`agreedPayAmount/agreedReceiveAmount`、本站外派原报价差额`quoteDifferenceAmount`、客户消费登记实收/实际退款`customerReceivedAmount/customerRefundedAmount`、待结`pendingPayAmount/pendingReceiveAmount`、历史交款`settledPayAmount/settledReceiveAmount`、返还待交/待收`recoveryPendingPayAmount/recoveryPendingReceiveAmount`、已登记交出/已确认收到`recoverySentPayAmount/recoveryReceivedAmount`及待收方确认`recoveryAwaitingConfirmationAmount`。`recordedCashNetAmount`是这些合作订单截至查询时的登记消费及站间净现金，只加减已登记收退/交款/已确认收到返还；约定、报价差额及待结不参加净现金计算。它不是期间现金发生额或净利润；`rows/scopeNote`供页面原样展示。押金、桶款、买票款、渠道成本和责任分摊不纳入此摘要。冲销不抹原结清时间及历史交款；未收到返还确认不计为收到。

硬停业`station.status!=1`的目标站不能经`dispatch/outsource`两个入口新接定向单，不能`claim-pool`新抢单；外派仍未接受/分配时首次`accept/assign`同样拒绝。原已承担的履约及本站历史单仍按既有流程处理；软营业说明不因此硬阻断。写入前站行锁与停业更新串行，失败保留订单/待收款/库存原状；不改客户原款、旧申请付款或历史清结入口。


## C-13 历史资产认领（2026-11-08 仅追加资产）

| 方法 | 路径 | 身份 | 处理 |
|---|---|---|---|
| `POST` | `/api/asset-claims` | 客户本人 | `HistoricalAssetClaimController.submit`；客户ID只取登录态，未绑定可申请，不立即绑定／记账 |
| `GET` | `/api/asset-claims` | 客户本人 | `HistoricalAssetClaimController.mine`；必填stationId，最近100条原申请结果 |
| `GET` | `/api/asset-claims/{id}` | 客户本人 | `HistoricalAssetClaimController.detail`；跨客户及员工访问拒绝 |
| `POST` | `/api/asset-claims/photo` | 客户本人 | `HistoricalAssetClaimController.uploadPhoto`；multipart字段stationId/clientToken/file，单张JPG/PNG/WebP不超过5MB；按本人及原申请凭据幂等保存私有对象，已提交无照申请不能事后追加 |
| `GET` | `/api/asset-claims/photo` | 客户本人 | `HistoricalAssetClaimController.myPhoto`；stationId/clientToken必填，只读本人照片状态；返回exists及一小时签名url，签名暂不可用时exists=true/url=null |
| `GET` | `/api/manager/asset-claims/{id}/photo` | STATION_MANAGER | `HistoricalAssetClaimController.claimPhoto`；先核本站原申请权限，再取其凭证的私有短期链接；跨站、客户与配送员拒绝 |
| `GET` | `/api/manager/asset-claims` | STATION_MANAGER | `HistoricalAssetClaimController.pending`；本站最早100条待核对，只返回主动提交的材料 |
| `GET` | `/api/manager/asset-claims/{id}` | STATION_MANAGER | `HistoricalAssetClaimController.managerDetail`；只查本站原申请和决定，供未知结果恢复 |
| `POST` | `/api/manager/asset-claims/{id}/review` | STATION_MANAGER | `HistoricalAssetClaimController.review`；通过时核对／绑定／资产追加同事务，无第三次客户确认 |

提交示例：`{"stationId":1,"clientToken":"claim-uuid","confirmed":true,"depositBalance":75.00,"note":"本人核对、尚未入账的历史材料","items":[{"productId":2,"rights":2,"tickets":3,"unitPrice":30.00}]}`。`rights`是本次追加的桶资产数量，`tickets`是本次追加的水票，`depositBalance`是本次追加的真实历史押金金额，均不是审批后账户总额。至少一类追加量大于零，纯押金可传空items；金额不能从桶数×单价推算。unitPrice可省略，沿既有人工补录作当前价推断；票沿MANUAL/INFERRED/isMigrated，不能凭此生成线上原款。数量精确校验不截断小数，note≤500字，items≤100行且商品不重复、须属于本站，clientToken≤64字且区分大小写。

新请求不需要也不应提交`held`。兼容旧请求时它可选、须为可保存非负整数，只按旧规范保存为请求证据并参与原摘要匹配，**不参与资产非空判断、入账或差额计算**；缺失/null不会补0或补rights，也不在新快照中生成held。已有快照不改写。审批只追加桶资产、押金、水票，不生成OVER_ADJUST，不重算或清零既有over、owed_since，不登记/推断历史实物数量；全局桶模型的派生显示仍沿原有规则，不是本次盘点结果。

核对体：`{"approve":true,"note":"已核对"}`，驳回必须说明差异。PENDING→APPROVED或REJECTED，终态不可互换；相同决定及说明重放返回原结果，不重记账。同键异清单、同站第二份待核对／已通过申请被拒；驳回保留历史，可新键重申请。通过后资产用完也不释放永久防重。商品顺序、整数表示和可保存的等值金额按规范化摘要比较；原键恢复在后续商品配置变化后仍返回原结果。

本站既有桶／票／押金历史、正负over、活跃付款或权益占用不再作为空账前提。审批者须确认清单是尚未入账的增量；系统在原余额上追加，原批次、历史流水、差额与办理中记录保持原样，不冲销或释放占用。同一客户先锁客户，再锁申请；桶按商品顺序加锁并走既有账本增量入口，审批CAS、绑定与全部资产写入共用事务。任意账本失败回滚本次决定、绑定及之前所有写入，客户端查原申请并用原意图重试，不换键补记。已有绑定保留原赊账配置，新绑定默认不开赊账。 写入审计快照前先用无损upsert固定票/押金零账户，再当前读，已有余额与更新时间不变；中性账户/既有over=0锁行不表示登记实物或差额。认领审批和独立调整执行仅对数据库死锁/锁等待冲突作最多5次完整事务重试，每次回滚完才以原凭据重开；嵌套执行由最外层事务接管，业务拒绝不重试，达到上限保留原意图供查询/重试。

兼容和升级边界：
- 不新增DDL，不回填旧request_json/request_digest，不批量修改账目。仍要求既有v80认领表和v86照片表、二进制幂等键、完整唯一索引及生成防重表达式，启动保护继续生效。
- 旧PENDING申请含held时按新规则只追加其中资产；仅held大于零的旧申请仍可查询、原键恢复及驳回，但不得批准为空入账的已生效申请，应驳回后按新清单重填。已经APPROVED/REJECTED的决定和账本不重新计算，相同决定重放只返回原结果。
- 旧原键重试必须保留原held证据，不能删掉或改值后当同一请求；新键不能以held-only建立申请。旧已批准的历史差额保持原样。
- 后端与顾客/站长两端需配套更新。旧站长端可能无法解析缺held的新记录，旧后端也可能无法审批新快照；不可用伪造held换取兼容。升级时停止旧版本写入/审核并确认所有实例和两端配套，再开放新申请；已有新快照后不要直接回退旧后端，回退需先核对兼容方案，不能改历史JSON凑旧格式。

本批不执行任何真实数据库迁移/数据修复，不接收真实支付、不新增收款／退款执行入口；照片仍按原流程可选，不要求额外客户确认。


### C-13 两端批次的目录与状态文案（2026-10-21）

| 方法 | 路径 | 身份 | 处理 |
|---|---|---|---|
| `GET` | `/api/asset-claims/products` | 客户本人 | `HistoricalAssetClaimController.products`；必填stationId且站须存在；返回本站已配置、属通用库／本站的商品，含下架／停售；含id/name/spec/category及可空imageUrl，图片优先本站覆盖；不返回价格、库存、未选用通用商品或异站私有商品 |

申请响应新增服务端`statusText`，两端不重复定义状态中文。提交校验与目录所有权一致，遗留异常库存引用不扩大异站商品资格。站长名称复用既有`getCatalog`。本批无新迁移／交易入口，沿f76859f事务，v80必需；新页面须配本批目录／文案增量。旧f76859f的products路径可被{id}匹配而返回“参数格式不正确：id”，前端已按服务不可用处理；缺能力／越权／畸形结果不冒充成功或0。核心页只增加静态入口。

### C-03 范围与原实退恢复扩展（2026-10-21）

沿用上述三个原入口，不增设可执行线上支付入口：

- `PUT /api/manager/refusal-cases/{orderId}/confirm-freeze` 可传 `{expectedVersion,idempotencyKey,reason?,items:[{productId,amount}]}`。仅原资产站站长；本案有效原单商品、正数精确金额，合计不得超有效欠款。同键原版本/原内容重放返回原SCOPE凭据；修改须新键及当前版本。没有新体的历史命令保留原CAS。清单返回`freezeScope`、`scopeProducts`、`scopeEditable`；无原单证据保持待核。历史`scopeJson`为该次不可变范围，不能用当前范围覆盖旧审计。
- `GET /api/barrels/records/{id}/refund-eligibility?scopedRefunds=true` 声明新客户端能力，返回`partialRefundsSupported`及`totalRefundAmount/paidRefundAmount/remainingRefundAmount/availableRefundAmount/frozenRefundAmount`。`refundAmount`为本次上限；未知证据不冒充冻结金额，`available=false`并保留原因。未声明的旧端遇部分款不得办理。
- `PUT /api/barrels/records/{id}/status` 仍传`status:3/refundChannel:CASH/cashDeliveryConfirmed:true`。支持分次的现金请求新增`payoutRequestKey`和`expectedRefundAmount`（本次实际交付金额，正数且不大于锁内可退上限）。同键绑定原记录、员工/站、交付人、金额和说明，不可换内容。原记录查询/list中的`refundProgress={total,paid,remaining,verified,receipts:[{id,requestKey,amount,...}]}`是恢复依据；新键客户端必须找到自己的键与金额，不能以别人实退或整单终态代替。旧不带键的`expectedRefundAmount`仍是整笔精确守卫。

分次后原申请仍RECEIVED并保留桶占用，界面同时显示已退/待退；最终实退才REFUNDED。解冻不触发付款或免债。无第三遍客户确认、强制上传或到账门禁。线上原款能力仍关闭，不允许客户端改交现金绕过渠道责任。

### C-04 逐笔部分售后责任（2026-10-21）

以下均`STATION_MANAGER`，站点取当前会话，只允许原归属站/结算站。不是转账或客户到账确认：

| 方法 | 路径 | 语义 |
|------|------|------|
| `GET` | `/api/manager/inter-station-aftercare/{orderId}` | 原实际消费退款、双方责任方案/版本/动作历史与可操作能力；未知原款不授权交付 |
| `POST` | `/api/manager/inter-station-aftercare/{refundPaymentId}/propose` | `{expectedVersion,idempotencyKey,amount,reason}`，提出/补充未核定方案；金额0—原笔实退金额，说明责任事实 |
| `POST` | `/api/manager/inter-station-aftercare/{refundPaymentId}/agree` | `{expectedVersion,idempotencyKey,reason?,amount:null}`，仅方案提出站的另一站核定该具体责任，不登记资金 |
| `POST` | `/api/manager/inter-station-aftercare/{refundPaymentId}/paid` | `{expectedVersion,idempotencyKey,amount,reason?}`，仅应分担付款站登记已实际交付的核定正额；无收款方确认 |

每笔`amount`表示`otherStationId`向该笔实际客户退款站`refundStationId`分担的金额，其余由实际退款站承担。不改变原结清报价或按已结整单报酬自动追收。动作回执`{id,orderId,refundPaymentId,action}`；历史含本次原请求键/操作者/金额/版本/说明，未知结果按自己的原键查询或重放，不能以别人的PAID终态认领成功。明确拒绝不等于现金未交付，原PAID请求的未知上下文应保留。

`GET /api/manager/inter-station-settlements`另返回`aftercarePendingOrders`（最多200）和`aftercareHasMore`，与原结清合计分列。原单冲销后仍可发现未核定/未交付责任；超出列表可按原订单编号核对，不将截断当零。未协商的责任保留待处理，客户实退独立留存。原全退/取消返还已有流程不新增收款确认；只有已进入逐笔责任模式的订单继续按逐笔实退核对，避免同时整单返还重复追收。


### C-08 原支付期限与实际退款（2026-10-21）

沿C-03资格与实际现金退款原路由，无新增可执行线上交易入口。新资格额外返回`channelPendingRefundAmount`（原渠道/原款证据待核的金额）、`pendingChannelReason`、`expiredOriginalCash`（存在已核超365天现金来源）；已核范围下`remainingRefundAmount = availableRefundAmount + frozenRefundAmount + channelPendingRefundAmount`。`disputeRetainedAmount`仅说明争议覆盖，不可重复相加。旧后台缺新字段按原有能力处理，不从旧响应推断超期资格。旧员工端遇超期原微信或混合来源不可办理现金。

必须实际交付后才发送原现金命令和原键/本次金额；同键恢复自己的不可变实退。原渠道结果未知、原时间缺失、原款余额不足或跨微信收款责任站均不得改交现金；其他独立原款的可退部分不吞掉剩余责任。可信原时间仅未来服务端已验签匹配支付对象可记录，没有客户端时间/商户补录接口，也未启用真实渠道。


## 普通配送反馈原意图契约（2026-10-24）

`POST /api/delivery/orders/report/{id}` 保持原站别/本人任务授权。请求在原有 `reason`、`reasonKey`、可选 `note` 之外接受可选 `clientRequestId`（8–64位字母、数字、横线或下划线）。同一次原反馈必须保存并复用编号与完整内容；后续真实新事件使用新编号，不能仅按订单和原因永久合并。

成功响应 `data={id, orderId, clientRequestId}`，`id` 为原异常记录。按同员工/订单/编号作用域重试返回同记录，即使原异常已经处理也不重开；同键改内容、回执损坏/重复或原异常缺失均明确拒绝，不能自动另建。订单行锁与回执当前读串行化，异常、备注和专用 `DELIVERY_REPORT / RECEIPT` 回执同事务提交；该回执必须永久保留，见[运维责任](../operations/01-部署与运维.md)。

新前端仅凭三项匹配的回执结束原意图；超时不表示失败，原键POST可核实或完成原反馈。无键旧请求仍兼容原行为，不保证重试幂等；旧无键未知记录不能自动补键重放。本契约仅普通配送反馈，不改变客户拒付、资金处理或补偿流程。后端应先支持此契约再同步对应小程序版本；本说明不代表已部署或真实渠道验收。

## 库存入库原编号回执（2026-10-27 补登记）

员工端 `POST /api/inventory/inbound-with-receipt?stationId=<本站>` 仅允许本站站长。
请求体为 `clientRequestId`（16–80 位字母、数字、横线或下划线）与 `items`；每项包含
`productId` 和正整数 `quantity`，每次 1–200 个不重复商品。首次入库仍核对通用/本站商品权限。

成功 `data={clientRequestId, stationId, items, status:"APPLIED"}`，商品按编号排序。
同一员工、站别、原编号及相同内容重试返回原回执，不再增加库存、流水或补位；同键改内容、
重复或损坏回执均拒绝。站行锁与库存、流水和回执处于同一事务，未知结果应保存原编号核实，
不能自动换编号另开入库。旧 `POST /api/inventory/inbound` 继续兼容原行为，不提供该原编号保证。


### 顾客地址显式清空（2026-11-01）

`PUT /api/addresses/{id}/profile` 仅当前顾客本人可用，不能变更归属。普通字段省略或 null 保留已存值；非 null 值合并写入。
`clearFloor: true` 将楼层清为未确认，`clearElevator: true` 将电梯清为未确认，二者独立。
`clearCoordinates: true` 同时清纬度和经度；重选点必须同时提供 lat/lng，范围为 [-90,90]/[-180,180]，明确 0 合法。
清空标志与相应非 null 设值同时出现时业务拒绝（code=1），不进行部分保存。isDefault 只允许 0/1，省略保留，由原客户锁保证默认唯一。
成功 data 是完整已存地址，包含 id、customerId 及可空字段；小程序按该回执核对，不以空成功体宣称清空成功。
旧 `PUT /api/addresses/{id}` 继续沿用其 null 楼层/电梯保留语义。新小程序连接旧后端时新路由明确失败并提示服务需更新；不退回旧路径写第二次。
该改动不回写历史订单金额或快照，不改变楼层/电梯未确认时的收费政策，也不引入地址表迁移。

### 外派报价原确认命令（v88配套）

| 方法 | 路径 | 权限与调用契约 | 实现 |
|---|---|---|---|
| `POST` | `/api/delivery/orders/{id}/accept-quoted` | 配送员/站长；`{quoteToken}`，仍保留原订单/分配权限 | `DeliveryTaskController.acceptQuoted` |
| `POST` | `/api/delivery/orders/assign-quoted/{id}` | 站长；`{deliveryStaffId,riskAcknowledged?,quoteToken}` | `StationDeliveryConsoleController.assignQuoted` |
| `POST` | `/api/delivery/orders/{id}/claim-pool-quoted` | 站长；`{deliveryStaffId,quoteToken}`，仍拒绝不符合原抢单规则的单 | `CrossStationDispatchController.claimQuoted` |

读取当事方协议或池/定向列表时，OFFERED 的 `quoteToken` 绑定当前接收站、订单、归属/目标、报价轮次、服务报酬、桶模式/金额/必要净桶条目和备注。
调用方发送用户实际已查看的 token，不得先自动读取新 token 再代替用户接受变价。缺失、过期或不匹配返回业务 code=1，须刷新查看并主动重新确认。
规范化数值精度及桶条目展示排序不构成变价，null 与0不混同；取消/再外派、接收目标变化和报价ABA通过轮次失效。
旧接单/分配/抢单命令保留，但不能首次接受新模型的跨站OFFERED报价；同站订单、禁用新模型且无协议的旧流程及已接受后的正常配送继续沿用原契约。
quoted 新路径让旧后端明确拒绝，不会把 token 当未知字段忽略后静默接受新价格。成功仍为 code=0 的普通写回执；失败事务不保留订单/指派/库存/桶票/支付/协议变化。
该契约不增加付款方式转换、自动接受差价、桶权益转移权限或真实支付能力；需要配套新后端全部实例就绪后再更新小程序。

### 非财务核实结案与普通反馈回复（v89配套）

| 方法 | 路径 | 权限与契约 | 实现 |
|---|---|---|---|
| `GET` | `/api/manager/exceptions/{id}/resolution` | 本站站长；能力、版本及办理历史 | `ManagerExceptionController.resolution` |
| `POST` | `/api/manager/exceptions/{id}/resolve` | 本站站长；expectedVersion/idempotencyKey/reason，理由最多500字。仅未处理且无数量差异、欠水、待补偿值的非拒付异常可核实结案 | `ManagerExceptionController.resolve` |
| `GET` | `/api/feedback/{id}/handling` | 普通反馈本人可读各站回复；关联站长只读本站线，匿名身份不下发 | `FeedbackController.handling` |
| `POST` | `/api/feedback/{id}/reply` | 关联站长；expectedVersion/idempotencyKey/reason，最多1000字 | `FeedbackController.reply` |
| `POST` | `/api/feedback/{id}/close` | 关联站长；回复结果并结案，同样三字段；不处理任何退款或资产 | `FeedbackController.closeFeedback` |

同一原对象行锁内先验权限、再查原回执，随后校验版本/状态并追加持久凭据。相同键同内容重放原结果，改内容或版本拒绝；不同键同版本竞争仅一笔可成。核实结案为独立VERIFIED状态，不等同IGNORED；未执行补偿不得关闭。反馈回复由顾客“我的反馈→查看水站回复与结果”读取，不发送短信或微信订阅通知。回复和结案都是客户可见文本，不能填写内部敏感资料。原匿名读脱敏保持不变。

### 本人历史工资只读查询（2026-11-02）

员工端 `/api/delivery/earnings/payrolls` 每页20张，`beforeId` 可省略，提供时必须为正整数；响应 `payrolls`、`hasMore`、`nextBeforeId`，只按登录员工及严格递减的id分页。初次收益响应仍提供首批工资单；后续页使用首批最后id。客户端不能用时间或offset替代游标。

`/api/delivery/earnings/payrolls/{id}` 返回本人 `payroll` 和 `items`。单据不属于本人或不存在均业务拒绝，顾客角色不能访问两接口。身份及站别均不接受客户端覆盖，不执行结算、发薪或退款。原收益接口的 `from`/`to` 仍按含结束日口径查询，可用于历史期间。

### 水票服务费与档位配送权益（v90）

| 方法 | 路径 | 权限与用途 |
| --- | --- | --- |
| `GET` | `/api/manager/ticket-delivery-offers` | 站长读取本站可配置的生效商品档位与统一折扣档；无配置默认关闭 |
| `PUT` | `/api/manager/ticket-delivery-offers` | 站长仅配置本站实际档位，body为kind(CUSTOM/UNIFIED)、tierKey、productId(统一档为0)、enabled；不追溯改变已发权益 |

订单报价与创建新增 `ticketFeePaymentMethod`（1当前线上渠道 / 2已授权货到付款）；创建可带 `ticketFeeQuoteAmount`、`ticketDeliveryCreditQuote`，服务端重算并在变化时拒绝。水票只能全额抵对应水费，不支持部分票补水费；配送、楼层、历史押金现金分项独立，独立桶押金仍走既有规则。报价返回ticketFeeMethods、ticketFeeAmount、ticketDeliveryCredit，ticketPay.payableAmount为实际余款。

新订单的order_ticket_payment保存分项，order_ticket_hold保存原批次占用。payment_record仅记录实际余款（零余款为零元非现金水票凭据），一单仍只有一条活跃收款凭据。订单needCollect/collectAmount及ticketFeePaymentMethod均为服务端投影。未付线上服务费不安排配送，货到服务费可先配送但整单不伪记已付款。

退款预览scope同时给expectedTicketQty与expectedRefundAmount；纯票回补的现金金额为0，不能视作非法。回补原批次票与实际服务费退款分开留痕。档位一次配送权益绑定实际购票凭据和实际用票批次，只抵一次配送费，不抵楼层费；交付前取消释放，已交付用过的权益不恢复、不折现金。

### 2026-11-03 看板今日同时刻比较

`GET /api/dashboard/report?range=today` 使用同一次上海业务时间：当前日零点到当前时刻，与昨日零点到昨日同一时刻比较，窗口左闭右开。新增 `asOfText`（HH:mm）、`comparisonNote`、`orderAmountNote`；`summary.grossAmount` 仍为按创建时间和结算站统计的未取消订单金额，不是实收净额，不减售后退款。`compare.grossAmount` 上期金额0时不返回百分比：已有订单显示“昨日同期为 0”，无订单显示“昨日同期暂无记录”。近7/30天维持既有日历窗口，上期完整周期，本期含尚未结束的今日。

### 2026-11-05 员工端我的页桶数

`GET /api/delivery/stats/today` 新增 `deliveringBarrels`（本人当前配送中的桶装水数量）和 `completedBarrels`（本人今日实际送达的桶装水数量），均在原任务权限、状态与时间范围内累计订单明细 `quantity`，只计商品分类为桶装水的明细。今日送达仍按服务端上海业务日的实际送达事件统计，包含已送达待收款及已完成订单，后续补收款不挪动送达日期；取消或退回待配送的订单不计入这两项。原 `deliveringCount`、`completedCount` 保留为订单数，`returnBarrels` 仍是独立的回桶统计，不与送水桶数相加。

`GET /api/manager/gross-profit` 的 `deliveryBucketQty`、`deliveryBucketQtyKnown`、`deliveryBucketUnknownOrders` 与看板使用相同的下单快照口径。按当前登录站长的结算站归集，依次回退到配送站、归属站，按创建日期筛选未取消订单。汇总 `orders.delivery_bucket_qty`，空集或快照全为明确的 0 时返回 0。任一纳入订单缺快照时，数量为 null，已核实标记为 false，并返回缺快照的订单数。旧 `barrelCount` 仍返回同值供兼容，新版「我的」只读快照字段。已确认缺历史快照时，桶数格显示“待核实”。真实读取失败仍可重试。

「我的」传当天日期，按北京时间整日统计，显示“今日下单桶数”。看板「今日」截至查询时刻。相同日期窗口内两者的桶数可对照。退货和售后退款沿用既有规则，订单变为取消状态后才从下单桶数中排除。配送员统计继续按原任务范围及 `BarrelScope` 商品分类累计，桶数与单数分别返回。

### 客户订单备注投影（2026-11-07）

顾客读取 `GET /api/orders` 和 `GET /api/orders/{id}` 时，`specialNote` 仅呈现明确保存的客户下单备注 `customerNote`，不返回员工内部混合备注、桶差异备注或客户风险备注原文。历史订单没有客户备注快照但存在旧混合备注时，`legacyNoteUnavailable` 为 true；旧文本不推测拆分。员工读取仍按原有权限返回原有视图。`POST /api/order-templates/from-order` 新建模板时仅复制客户备注快照，不复制来源不明的旧混合备注。

### 2026-11-11 购票实收与兑水成本分列

`GET /api/manager/gross-profit` 新增 `orderIncome`（订单水费及服务费）、`profitComparable`（本轮是否具备展示合计利润的对应条件）和 `profitUnavailableReason`。`costComplete` 只反映本期订单成本资料是否完整，与收入和成本能否对应分开判断。期间有正额购票实收凭据或未取消的票付订单时，当前聚合不能逐批对应原款与兑水成本，`profitComparable=false`；同日或同数量也不推定对应。组合用票按 `order_ticket_payment` 凭据识别，票抵水费不重复计入订单收入。完整退票的正额原款仍保留票活动判据；零元赠票本身不计作实收。

无法对应时，`netProfit`、`totalProfit` 和明细利润为 null，利润率不展示；已知订单收入、购票实收、出库成本及工钱保留。纯购票且本期没有订单出库的商品成本为本期实际的 0，不把未来兑水成本算成 0，也不把无出库误报为缺成本。纯非票期间仍在成本完整时按订单水费及服务费减出库成本与工钱显示净利。`totalIncome` 保留原合计收入兼容值，页面按两个来源分列；新版员工端仅在 `profitComparable=true` 且金额完整时展示利润，旧响应缺标记时展示已知收入。产品规则正本见 [design/16 §12](../design/16-范围决策与实施路线图.md#利润首屏的水票跨期口径2026-11-11-已批准)。
