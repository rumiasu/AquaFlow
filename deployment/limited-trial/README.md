# 现有微信云托管的临时测试付款更新

写给负责更新现有测试服务的工程师。当前沿用 `prod-d6gibkmt3c8bd08e9 / springboot-96ib` 和已确认全为测试数据的 `aquaflow_trial`。

1. 从本次精确提交用 Java17 执行 `gradlew bootJar`，沿用现有普通上传包和 Java17 基础镜像，替换为本次 JAR；若重新组成上下文，只放 Dockerfile、entrypoint.sh、.dockerignore、app.jar，不含本地配置。原 `prod` 启动方式不变。
2. 更新后端及顾客体验版，保留现有 DB、JWT、微信登录、TLS 等有效配置。客户端当前 trial 路由已指向该服务，无需填写 `paymentSandbox`。
3. 只新增一个服务端变量 `PAYMENT_TEST_MODE=true`。默认关闭；保持旧 `MOCK_WECHAT_PAY=false`、开发登录关闭。无需新服务、UUID、marker 表或逐顾客白名单，不需要执行准备 SQL。

测试付款在现有后端确认事务中写订单、流水、水票及押金，页面刷新读取同一份后端数据；不是客户端本地修改 paid。三入口均先读取本人渠道能力，显示“测试付款（不扣真实款）”；release 拒绝模拟，取消/错误不当成功。真实微信支付、商户、SDK及通知不在本轮接入。

测试模式允许所有正常登录顾客支付自己的测试订单；这正是该服务端开关的含义。真实业务部署前关闭它；关闭后当前真实微信渠道仍不可用，不会自动变成真实支付。

## 当前版本的数据库结构前置检查

测试付款开关本身不要求新增准备 SQL，但更新到当前 JAR 前仍须核对已有业务结构。先在操作者核准的实际目标库运行 [只读 v80–v87 预检](schema-preflight-v80-v87-readonly.sql)，检查输出的当前库、版本、表、列和完整索引；不得用本机测试库通过替代云库证据。预检不修改数据，也不替代应用启动守卫。

| 版本 | 当前仓库的迁移文件 | 主要结构 |
|---|---|---|
| v80 | `migration_v80_historical_asset_claim.sql` | 历史资产认领、活动客户生成列及防重索引 |
| v81 | `migration_v81_scoped_refusal_refund.sql` | 拒付范围、分次退押金付款凭据与关联索引 |
| v82 | `migration_v82_partial_station_aftercare.sql` | 部分退款后的站间售后凭据 |
| v83 | `migration_v83_deposit_refund_original_time.sql` | 原款成功与退款占用、付款时间凭据 |
| v84 | `migration_v84_station_product_image.sql` | 本站商品图片覆盖列 |
| v85 | `migration_v85_station_pricing_confirmation.sql` | 本站定价确认列；当前报价/下单仍可采用有效参考价，不以确认标记单独阻断 |
| v86 | `migration_v86_historical_asset_claim_photo.sql` | 历史资产认领照片凭据 |
| v87 | `migration_v87_inventory_cost_snapshots.sql` | 库存与出入库流水的可空 `DECIMAL(18,2)` 成本快照 |

存量库必须先备份，再按 [SQL 正本](../../AquaFlow-backend/sql/README.md) 和实测缺口选用适用增量。尤其 v87 含非幂等 `ALTER TABLE`，仅对确认缺失的列分别执行相应语句；不得整套重跑、向历史数据填 0 成本或重导 T002。结构齐备后再由获授权操作者更新应用并核启动守卫及业务；本说明不代表已迁移或已部署。

临时账号实际配置为 `TEST_LOGIN_ENABLED` 与 `TEST_LOGIN_ACCOUNTS_JSON`（每个获准账号含 `passwordHash` 等绑定信息），不存在独立 `TEST_LOGIN_PASSWORD` 属性；默认关闭。完整语义以 `.env.example`、`TemporaryTestLogin` 和当前启动校验为准，不将明文密码写入交付包。

体验版也支持邀请码注册测试账号。先对试用库应用 v102，再配置 `TEST_LOGIN_ENABLED=true`、`TEST_REGISTRATION_ENABLED=true`，保留 `PAYMENT_TEST_MODE=true`。在微信云托管配置彼此不同的 `TEST_CUSTOMER_REGISTRATION_CODE` 和 `TEST_MANAGER_REGISTRATION_CODE`，各使用至少 12 位的随机值。每个邀请码只可成功注册一次，发给下一名测试者前更换该角色的值。顾客注册后进入顾客端首页。站长注册时创建并绑定一座以「测试 ·」开头的新水站，随后进入员工端工作台。关闭测试登录会停用已签发的测试会话。

未付微信或水票订单在无活跃原款凭据且仍待配送时，按 `app.order.wechat-pay-timeout-minutes`（保留旧键名，默认30分钟）自动取消并释放库存/桶容量；现金货到付款、已付单及有待核实原款的单不自动取消。水票仍在支付时扣减，不在建单时扣票。

以下是旧基线构建诊断资料，保留用于查已有包的权限/传输问题，不再作为当前测试付款的手工准备要求。

---

# 单站受限体验部署材料（草案，未部署）

基线 `c19a316732adadf308f4ba4abcd7e780c01dd543`。只供独立评审；没有服务、账号、环境或上线许可随此包创建。后端真实微信支付/退款仍未接入，禁止开启模拟支付或公网开发登录。本材料不是生产发布方案。

## 先复用已有内容

| 已有正本 | 本包如何使用 |
|---|---|
| `AquaFlow-backend/.env.example`、`application-prod.yml` | 继续作为变量语义和后端配置正本；trial是小程序环境，不另造Spring trial profile。本包只给必需变量的空值填写模板。 |
| `RequiredConfigChecker`、各schema启动guard | 继续执行原启动校验；额外入口只对本模板的空值/占位与危险覆盖先拒绝，不替代Spring最终值校验。 |
| `scripts/check-prod-config.js`、`check-jar-no-local-config.js` | 后续交付使用既有静态检查，不另写一套配置/JAR扫描器。准确JAR另经授权构建和检查。 |
| `SystemController /api/system/health`、`scripts/smoke-check.js` | 复用原存活探针与GET冒烟；本轮不运行联网冒烟。 |
| `sql/schema.sql`、`sql/README.md`及既有增量 | 不新增SQL、不重写迁移体系。新空库与存量库分开办理，见下。 |
| 既有trial路由、六条体验清单 | 保留已完成的隔离/禁开发登录成果；补可执行的受限操作稿，不重复改业务。 |

准确c19树中未找到Dockerfile/Compose或Spring trial profile，所以只补最小Dockerfile及入口。`miniapp-delivery/cloudbaserc.json`是旧脚手架，不代表已有Java云托管接线。没有读或复制本地私有配置、真实数据或旧凭据。

## 文件及安全默认值

- Dockerfile只复制准确审过的 `app.jar` 与入口，构建上下文白名单排除其他文件。**不含JAR**；必须后续把准确版本且已通过既有包检查的JAR以app.jar放入独立构建上下文。不得用旧阶段JAR冒充c19。
- `JRE_IMAGE`没有默认值；必须选定经审查、带digest的Linux Java17 JRE镜像，具备`/bin/sh`、`install`与`java`，支持非root UID10001及可写`/tmp`。2026-10-15 对固定004基础镜像完成的权限验证见下节；其他基础镜像及平台架构仍须单独核验。应用为PID1（exec），工作目录/tmp，日志按当前控制台配置处理；外部持久化/日志收集须由平台落实，不依赖临时容器文件。
- 固定prod/8080、dev-login=false、mock=false、forward-headers=none、sql.init=never；保持既有桶权益模型，先装完整结构。入口拒绝本模板不支持的JVM/配置覆盖、额外命令参数；不接受通过它临时关模型或绕启动守卫。合法调优须另行审查显式命令，不能把真实秘密拼进参数。
- v1独审返修：`INDEPENDENT_BARREL_RIGHTS_ENABLED`及真正的`AQUAFLOW_BARREL_INDEPENDENT_RIGHTS_ENABLED`环境别名均只能为字面true；同时覆盖Boot规范去连字符形式`AQUAFLOW_BARREL_INDEPENDENTRIGHTSENABLED`。未设置时补为true，显式空值/false/冲突立即拒绝，不能用另一项true掩盖。启动命令固定实际属性`--aquaflow.barrel.independent-rights-enabled=true`。APP前缀不是c19模型属性，不列为有效映射。依据与离线边界见VALIDATION。
- `trial.env.example`所有九个必需值为空，有效值应只经核准平台的安全配置通道注入。无需把填好后的文件提交Git或回传Library。CORS来源另核，不能默认设`*`。
- `entrypoint.sh --check-only`只检形状，不启动Java、不连网/库、不验证凭据有效性，输出只含键名。缺值时普通启动同样先退出2，无默认账号/数据库或地址回退。Spring的最终值与schema守卫仍是第二道现有校验；形状检查不能证明它们通过。
- `transport-plan.example.json`是配置工作表，模式未选、云环境/服务标识为空，**两端运行代码不读取它**。JSON传输候选v1已在隔离副本实现，包括顾客App启动缓存校验和员工App退出；每端实际配置位于`config/api.js`，默认仍为HTTPS且地址为空。云模式缺标识或SDK能力会明确拒绝，无失败回退。候选只经离线mock验证，不能把它当实际云已接通，配置见`TRANSPORT-DESIGN.md`。

## 目录权限与重新封包

本目录的 `Dockerfile` 是现有构建来源。2026-10-15 的006故障复现表明：即使两个文件已设 `0644`，`COPY --chmod=0644` 自动创建的 `/opt/aquaflow` 仍可能是 `0644 root:root`，缺少目录遍历权限，`10001:10001` 无法读取入口。现在先显式创建 `0755` 目录，再复制两个 `0644` 文件；切换到实际运行用户后，构建必须通过目录遍历、两文件可读与入口语法检查。不要只检查ZIP中的文件mode，或改用root掩盖问题。

仓库没有生成诊断ZIP的自动脚本。重新封包时，从本目录取 `Dockerfile`、`entrypoint.sh`、`.dockerignore`，配合准确审过的JAR；保留 `JRE_IMAGE` 的显式选择，若为已批准的诊断包固定FROM，则只替换该镜像声明，保持后续权限指令。ZIP根目录直接放这四个文件，普通文件设Unix `0644`、目录设 `0755`，不要带本地配置或已填写的环境文件。封包后核对CRC与内容哈希，独立核验目录权限，不能依赖归档mode替代镜像内检查。

已交付的权限修复包为 [AquaFlow-diagnostic-3818623-pinned004-dirpermfix-verified-20261015.zip](https://chatgpt.com/api/library/files/libfile_407c6ce185608191a70c52f6c9cfb544/download)，Library v0，SHA256 `ef088c52c1214286405ccddf49bc3e9beece8f0037364c1bbc88aa076fcf3423`。它逐字节复用3818623的诊断JAR和本目录入口；914f139仅改测试矩阵文档。包内含完整权限及运行证据，验证边界见 [VALIDATION.md](VALIDATION.md)。此记录不代表部署授权或云服务健康。

## 健康检查与接入

平台存活探针：容器8080，GET `/api/system/health`，期望HTTP200与项目成功封装内`data.status=UP`。端点固定、不查库；不以它证明数据库就绪、微信登录或业务可用。启动等待窗口/探针频率按批准实例实测后设定，本包不虚构已验证数值。

未来实际部署获批后，先核准确JAR版本和日志无启动guard拒绝，再复用`node scripts/smoke-check.js <核准HTTPS地址> --prod`区分存活、连库和认证拒绝。该工具只适合有可访问HTTPS入口的路线；仅云调用不能拿公网探针失败当业务坏了，应由获准体验端通过相同云传输做等价只读检查，不为跑脚本自动开放公网。平台内部HTTP探针仍可作存活检查。

单实例运行。现有内存限流/作业未按多实例验收；云平台自动扩缩到多实例不能默认开启。代理/云网关可能汇聚连接IP导致共享429，不改forward-header信任或取消限流来掩盖。

## 数据库初始化、迁移与回退（操作说明，不是执行授权）

1. 用户/运维确认独立试用目标、实际MySQL版本/字符比较规则、连接隔离和空库事实。现有基线为MySQL8.4；平台若提供8.0等版本，先核schema和guard兼容性，不能只因都是MySQL宣称通过。数据库与应用同一核准私网连接方案，不能默认公网开库。
2. **新空库**：由核准操作者创建目标库，再明确选中该目标安装准确c19 `schema.sql`。不要直接运行 `init.sql`，它在第20–21行固定创建/选择`aquaflow`；不要批量跑历史迁移。没有附自动建库或一键DROP脚本。应用运行账号权限与初始化DDL账号分别按平台落实。
3. **存量库**：先停写、备份并核已安装形状，只按 `sql/README.md`顺序执行适用增量；不向存量库导入完整schema充当升级。v72–v79 凭据/索引/版本/审计及以下 v80–v87 结构都要与当前源码一致，不因草稿协议关闭省表。已有脚本/各阶段执行证据保持原样，不认历史“全部已执行”覆盖未知新目标。
4. 启动schema守卫并核准只读连库/401证据后，按`CLIENT-TRIAL.md`准备少量合成业务。真实微信身份仅用于具名体验授权，业务数据不复制真实库；合成资产来源必须明确，不伪装真实支付渠道到账。
5. 回退先停止新请求并保留现时数据库/日志/版本证据。仅在证明旧应用识别当前结构和全部新业务凭据后回退应用镜像；不得新业务后回旧模型、删表、删幂等封锁、抹退款/安排审计。需要恢复库时，另批准确目标/时间点及数据丢失取舍，恢复到核准目标并核对资产/库存/资金；不能把换镜像当数据回滚。不可恢复则保持停用并修复，不自动清库重来。

既有backup-restore-drill只支持其精确本机隔离目标，不擅自改为云恢复工具；prod-startup-check有演练库重建行为，不在云试用库或生产目标上运行。回滚/备份目的地与平台操作仍待用户授权。

## 验证范围与剩余条件

本包提供无网络shell拒启/形状测试及文件约束测试，按现有 `AQUAFLOW_SUITE_OK N` 规范计数。首次准备件只做这些离线检查；2026-10-15 另完成权限修复包的容器构建和隔离网络Java启动验证，并将相同构建指令固化到本目录，详见VALIDATION。真实环境配置、平台账号资格、双端云环境共享、数据库初始化、微信登录、健康/就绪、手机扫码和真实收退款不在此次权限验证范围。JSON传输候选的下一步是独立审查；获准启用环境后仍须验证环境关联、同主体共享及真实微信登录。运行双端未触碰。

<a id="water-templates-20261021"></a>
## 2026-10-21 水商品模板增量的体验版交付

本节给更新两端体验版的工程师使用，不是上传/部署执行记录。前文c19草案及旧“尚未配置”结论保留原时点；当前仓库两端 `config/api.js` 的 trial 已选云容器且有非密标识，不应再次覆盖为草案空值。本轮没有修改连接方式、环境标识、凭据、AppID或用户正在手测的20cbdc6副本。

| 本次需更新的部分 | 实际原因 |
|---|---|
| 员工小程序 `wxc6211615c79da9f9` | 商品模板、可编辑表单及当前待办修复；包含新的约12KB示意图 |
| 顾客小程序 `wx12632a1cdca9fbcc` | 同路径示意图及首页/商城/结算/订单详情的“示意图”标识；员工新建商品后顾客须能解析图片 |
| 后端与数据库 | 本次无接口、Java或SQL变化；复用原商品创建/选用与包内路径解析，不因本增量更新JAR或跑旧种子/迁移。实际云后端必须已经提供当前既有商品API，不能以源码存在当成部署版本已核实 |
| 图片存储 | 图片随两个代码包上传；无需另传COS、开新桶或配凭据。勿把本地包内路径换成开发机器文件路径 |

准备和用户操作路径：

1. 从本次准确提交的源码包解压到独立目录，保留现手测目录；核 `miniapp-user/project.config.json` 与 `miniapp-delivery/project.config.json` 的上述AppID，两端 `assets/product/barrel-neutral-template.webp` 字节一致。不要复制 `project.private.config.json`、本地登录缓存或后端配置。源码ZIP供解压，不是微信云后端部署包。
2. 在拥有对应小程序开发权限的微信开发者工具中分别导入两个目录，先确认源码SHA、普通编译和包体积检查。只有既有trial云连接目标被操作者核实后，才在获准时执行工具里的“上传”，填写同一版本说明及准确提交短SHA；客户包先就绪，员工创建新模板商品后才不会遇到顾客包缺图。当前devtools编译的develop路由成功不证明trial连接成功。
3. 上传后，由拥有权限的操作者到对应小程序公众平台“版本管理”，核对刚上传的开发版本与备注，设为体验版并核体验成员资格。两个AppID分别操作；上传员工端不会替顾客端更新。只走体验版本，不提交审核或发布正式版；实际上传仍须本轮之外的明确执行指令。本轮未读取用户会话、扫码认证或调用上传CLI。
4. 员工体验端进入“我的 → 商品与库存 → 全部目录”，使用模板检查带入资料，按实物改规格；确认本站售价、押金和实际库存后保存，先保留未上架。公共目录有精确同款时优先选用，需改公共基础资料时用“按实物修改”另存本站商品。不要为验证模板插入真实库存或自动上架。
5. 由获准的合成试用站数据检查两端同一商品图片与“示意图”标识、名称/规格和站级经营数据；随后再由站长明确决定是否上架。实体手机结果、真实云API版本和当前试用数据本轮未验，不拿本地离线测试替代。

本节是可以照做的准备说明。未创建或修改平台环境、存储授权、微信凭据、云后端及真实水站数据，也未确认上传成功。若上传界面要求登录、成员授权或指向不同环境，保留当前版本并由操作者确认该具体目标，不自动重新认证或切生产。

## 本轮候选新增：v88 报价确认版本

原 v80–v87 预检继续保留；另运行 schema-preflight-v88-readonly.sql 核对 dispatch_agreement.offer_version。先核准真实目标并备份，按 AquaFlow-backend/sql/README.md 仅安装缺失的 v88 增量；列定义冲突停止，不重跑整套迁移。新后端缺该列会拒绝启动，不自动DDL。结构准备后确认全部新后端实例及流量切换完成，再更新两端。旧/新后端写实例混部未验收，新前端不能靠旧服务忽略报价确认字段继续运行。本目录仍不是云端迁移或部署完成记录。

## 2026-11-03 水票服务费组合付款与看板更新（v90）

本轮更新须同时更新后端和两端，旧2e205后端包不包含这些能力。付款开关沿用现有规则，不新增微信渠道或凭据。存量测试库须在已完成v89后安装v90四表：先只读 `precheck_v90_ticket_service_payment.sql`，按 `sql/README.md` 执行 `migration_v90_01_order_ticket_payment.sql` 至 `migration_v90_04_ticket_delivery_benefit.sql`（整文件工具可改用同内容的 `migration_v90_ticket_service_payment.sql`），再只读 `verify_v90_ticket_service_payment.sql`。不能把完整schema作为存量升级，也不重导215条演示数据。四表及核验通过后，使用本轮最终CI提交的JAR按既有上传方式更新后端，再更新两端开发者工具项目。

水票只抵水费，配送/楼层等余款单独选择现有付款方式；指定档位赠一次配送费权益默认关闭。新增补偿建议与执行已停用，原凭据与有理由结案保留；今日看板改为昨日同一时刻对比，订单金额不冒充实收净额。完整规则、取消退款和更新检查见 `docs/development/20261103-ticket-service-payment-progress.md`。未代用户执行迁移、云部署、真机视觉验收或真实微信收退款；新业务发生后不能直接回退不认识预留/分项凭据的旧后端。
