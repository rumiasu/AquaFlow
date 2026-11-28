# AquaFlow 数据库初始化

## v76：协议凭据与本人资料请求准备（2026-10-08）

`migration_v76_agreement_and_account_requests.sql` 只通过 CREATE TABLE IF NOT EXISTS 新增 `agreement_document`、`agreement_acknowledgement`、`account_data_request`；当前 `schema.sql` 已吸收。不回填历史同意，不改用户、员工、资产、台账或令牌，不发布协议，不执行注销。协议正文仍为未启用草稿；两种事件分别表示条款接受/隐私告知确认，不表示全部个人信息处理获同意。

存量库在明确目标、备份并核对结构后安装本增量与一致代码；新库只安装当前基线。资料请求默认关闭，正式主体/联系渠道/受理人和处理规则确认前不可启用；协议发布门禁另看 [模块规格](../../docs/design/协议版本与账户资料请求.md)。作者阶段仅作静态准备；2026-10-08统一验收已在独立合成库验证双执行、约束及真实HTTP/事务，并按本轮新备份精确恢复。真实业务库未执行，详见 [统一验收回执](../../docs/audit/2026-10-08-v76-v78-统一验收.md)。

## 文件说明

| 文件 | 用途 | 说明 |
|------|------|------|
| `schema.sql` | 数据库结构基线 | 当前库完整 DDL（表结构以 `schema.sql` 为准、无视图），2026-09-11 从实际库重新导出，2026-09-12 校正漂移，2026-09-15 清理废弃对象，2026-09-16 加入商品与库存重构的 3 列 + 2 个唯一键 + `product_submission`（v31），2026-09-27 加入 `inter_station_settlement`（v67），2026-09-28 增加 `orders.customer_note`（v68），2026-09-30 加入 `staff_bind_code`（v69），2026-10-01 吸收独立桶权益及业务凭据（v71），2026-10-03 吸收随单押金凭据与未付分配字段（v74），2026-11-04 吸收剩余票多次退出结构（v91）及随单实收/原退还申请关联（v92） |
| `init.sql` | 一键初始化入口 | 创建数据库 + schema，**只建结构，不含种子数据** |
| `seed_platform_pulisi_185.sql` | 可选公共商品初始化 | 只补缺失的三款普利思18.5L公共SKU；需显式确认参考金额，缺参拒绝；不更新存量、不选品上架、不写库存，见下节 |
| `seed_product_image_library_candidates.sql` | 可选图库参考资料 | 登记未发布的候选图片与来源，订正已核实的候选图描述；没有新建商品或上架操作。 |
| `activate_product_image_library_pulisi_168.sql` | 可选图库图片更新 | 双端同批图片资源均已发布后可更新三款普利思 16.8L 图库预设，并为符合条件的同款通用商品对齐图片。 |
| `seed_archive_catalog_images_20261121.sql` | 可选图库参考资料 | 水站档案室 v11 的 42 张图片，只新增同键不存在的未发布图库记录。需 v95，不改商品表。 |
| `activate_archive_catalog_cos_20261121.sql` | 可选图库更新 | 已核实 39 个 COS 私有对象内容与线上签名读取后执行；严格匹配旧键和哈希，待核资料仍未发布。 |
| `verify_archive_catalog_cos_20261121.sql` | 只读核对 | 列出本批图库记录是未发布、已绑定 COS、缺失还是有冲突；不能代替对象实际读取。 |
| `seed_dev_account.sql` | **过期开发样本，不可执行** | 仍引用已删除的 `customer.station_id` / `deposit_balance`、`water_type` 及旧资产结构；保留作历史参考，撤下当前开发初始化推荐 |
| `seed_new_user_83.sql` | 测试用户 | 测试用户数据 |
| `archive/` | **历史脚本归档区** | 8 个 V1 前的种子脚本，均已过期不可执行，详见 `archive/README.md` |

> ⚠️ 原 `seed_full_data.sql` / `seed_v2_part*` / `init_delivery.sql` 已于 2026-09-11 移入 `archive/`。
> 它们停留在 V1 大迁移之前（引用 `factory` / `water_type` / `staff.password` 等已删对象），
> 修的成本 ≈ 重写，不再维护。

## 初始化方式

所有环境统一：**只建结构，基础数据由管理员手动创建。**

```bash
cd AquaFlow-backend/sql
mysql -u root -p < init.sql
```

或只建结构（库已存在时）：

```bash
mysql -u root -p aquaflow < schema.sql
```

初始化后按依赖顺序手动建基础数据：

`seed_dev_account.sql` 不兼容当前基线，不用它为当前版本造数；在明确核准的隔离开发环境使用现有开发登录和现行业务API准备合成身份/数据，操作边界见 [本地联调](../../docs/operations/02-本地运行-笔记本当服务器.md)。不将历史脚本自动接回 `init.sql`，不在业务库用种子伪造收款、押金或票资产。

1. `station` 水站
2. `staff` 员工（`role` 仅 `STATION_MANAGER` / `DELIVERY`）
3. `product` 商品 → `inventory` 库存（含水票开关 `ticket_enabled`、`ticket_price`）
4. 顾客端注册下单

### 可选：公共商品目录三款18.5L（2026-10-21）

新库不会自动产生商品。站长已有前端资料模板，可直接另存本站商品；需要公共SKU时，在明确目标库、备份并核对现行结构后，**单独选择执行** `seed_platform_pulisi_185.sql`，不接回 `init.sql`，也不重跑v52/v53/v55/v56等历史目录脚本。旧脚本可能修改存量参考价、名称、图片和状态，不能用来代替本次只补缺失数据。

脚本只新增 `product.owner_station_id IS NULL` 的三款身份，按现有模板的同品牌、水种、18.5L及明确名称/别名匹配；已有同款即保留全部资料、金额及状态，已下架/停售也不会复活。18.9L不并品，站属私有商品不阻止创建公共身份。多个既有同款不自动合并或删除，交管理员核实。默认公共目录可选，**不等于本站已选用或上架**；不创建任何 `inventory`，不改站长售价/押金/库存/水票或历史凭据。首次并发初始化可能被既有唯一键拒绝，核实后重跑，不用 `--force` 或 `INSERT IGNORE` 绕过。

三款的参考售价和桶押金分别由目录维护者按已确认经营资料显式提供，不内置价格。售价可按既有规则显式为0；缺参/空串与0区分。三款均为桶装水，押金遵守现有桶装商品创建的正值约束；这不是所有商品的通用禁零规则。本站0清除覆盖、非桶装无押金等行为保持原样。

下面是**故意不可写入的准备模板**，将六个NULL分别替换为已确认的参考金额后，在同一连接内执行。不得把测试里的12/50复制成市场报价；未确认时保留NULL，脚本拒绝且不插入任何SKU。

```sql
-- 由mysql客户端显式选择已核准且已备份的目标库；脚本内部没有USE。
SET @af_pulisi_purified_price = NULL, @af_pulisi_spring_price = NULL,
    @af_pulisi_mineral_price = NULL, @af_pulisi_purified_deposit = NULL,
    @af_pulisi_spring_deposit = NULL, @af_pulisi_mineral_deposit = NULL;
SOURCE seed_platform_pulisi_185.sql;
```

确认出现 `AQUAFLOW_PUBLIC_CATALOG_SEED_OK`，`inserted_public_products` 首次为缺失数量0—3，重复为0；再查三款身份与参考金额，核已有行和本站库存配置未变。脚本单条INSERT保证新增原子性；唯一键保证不会插入相同标准身份，不会因重跑刷新已有行更新时间。可在事务内执行、核查后COMMIT；并发运行不作为日常用法。若需回退，按本次备份及实际新增ID处理，先核是否已有库存/订单/资产引用，**不能按品牌批量删除**。

中性图 `/assets/product/barrel-neutral-template.webp` 已在d2dd414及此前模板版双端包内；它不是品牌包装照，18.5L是历史厂商资料起点，需按实物核对，出处及编辑入口见 [商品素材§5](../../docs/design/14-商品图片库与常见水种清单.md#5-2026-10-21-首批可编辑水商品模板)。更改容量/水种时沿页面明确另存本站商品，不改公共SKU身份。

升级只认一个源码候选：若尚未装d2dd414认领功能，按 [C13联调顺序](../../docs/development/01-测试体系.md#c-13-双端认领的开发联调顺序2026-10-21) 核结构/增量（含v80）→匹配后端→能力检查→双端；随后按需初始化公共目录、由站长选用/确认经营设置及实际入库。仅公共目录seed批次（2a4d314、44215be）不改Java运行代码、结构或双端源码，无需迁移或重新部署；后续C-03批次另需下述v81及匹配后端/双端，不能混用升级结论。真实库是否已执行未知，本批代码和合成测试不能证明云库已有商品。

## 注意事项

- `schema.sql` 全部使用 `CREATE TABLE IF NOT EXISTS`，重复执行安全，不会覆盖已有表
- 基线**只含表、不含视图**。原视图 `v_station_exception_stats`（水站桶异常近 30 天统计）已随 2026-09-15 的清理移出基线：它只有 0 处代码引用，属人工查看用的临时产物，需要时直接查 `order_barrel_exception` 即可
- `init.sql` 中的 `SOURCE` 依赖相对路径，**必须在 `sql/` 目录下执行**
- 不再有任何随 init 自动灌入的种子数据 —— 期望是"建完是空库"，避免误把测试数据带进验收/生产
- 当前库已有真实业务数据，需要造数请用对账/导出功能，而不是种子脚本

---

## 基线之后必须补跑的迁移（已有库升级）

### ⚠️ 库存预留这条链（v63/v64/v65）：**先跑只读探针，再按 ROUTE 决定跑哪个**

`sql/probe_inventory_reservation_state.sql`（**只读，不改任何数据**）会先校验库名，再打印**十一个计数** +
`need_snapshot_columns`，并给出一行 `state`（**8 类** + 一个非业务分支 `状态? · 库名未通过校验`）+ 一行 `ROUTE`。
计数 = `inflight` / `cred_active` / `missing_cred` / `restore_pending` / `wrong_station` / `mirror_bad` /
`terminal_order_cred` / `delivered_order_cred` / `stock_gap_pairs` / `cred_without_inv_row` / `need_mismatch`
（**判据是数据转换状态与转换证据，不是"表在不在、有没有两列"**）；
其中 `terminal_order_cred` 仍只数**已完成(4) / 已取消(5)**，新增的 `delivered_order_cred` 数的是
**已送达(3) 单上仍挂活跃凭据**的条数（状态 3 = 货已出库，本就不该有活跃预留）；
`need_mismatch`（预留越界 / 快照与明细量不一致）**不再是"存量差异、迁移不修"，而是阻断项**
（探针会打出 `state = 状态6`，末尾还会给一份**带现成 UPDATE 语句**的修复清单）：

| 探针状态 | 含义 | 路径 |
|---|---|---|
| 状态1 · 从未转换（连表都没有） | 老库第一次上这套模型 | **v63** →（可选）v64 验空操作（v63 建表自带 need 两列，无需 v65） |
| 状态5-M · 混合转换 | 有凭据，也有还需要恢复实物的老明细 | （**缺 need 两列则先 v65**）**v63**（恢复实物 + 建凭据）→ **v64**（通常空操作） |
| 状态2/3 · 旧版 v63 已执行、或 R1 形状（有错站凭据，和/或**已送达(3)、终态(4/5)** 单上仍挂活跃凭据） | 凭据挂在归属站、物理已恢复 | （**缺 need 列则先 v65**）→ **v64** 搬错站/补漏/补位，并释放不该有的活跃凭据（终态 4/5 无条件释放、**已送达(3) 要先拿出库证据**，拿不到则 DML 之前中止）。**不要先跑 v63**（会被路由预检中止） |
| 状态4-P · 部分转换 | 还有**在途(1,2)** 明细没有凭据、但没有待恢复实物 | （缺列先 v65）**v63** → **v64**（通常空操作）。⚠️ **已送达(3) 没有活跃凭据不是缺陷**（货已出库），任何脚本都不许给它补 |
| 状态4-M · 已转换但镜像漂移 | 明细镜像 ≠ 活跃凭据预留量 | （缺列先 v65）**v63**（重写全部在途/已送达单的镜像）→ v64 验空操作 |
| 状态4-OK · 已转换完成 | 形态类计数（`restore_pending` / `wrong_station` / `terminal_order_cred` / `delivered_order_cred` / `missing_cred` / `mirror_bad` / `need_mismatch`）都为 0 | （**缺 need 列则先 v65**）可跑 v63 + v64 各一遍；判据是 **`newly_created_violations = 0` 且 `worsened_preexisting_diffs = 0`**（两者相加才是提交门禁；有合法待补位时 v63 会顺带补位，指纹不一定一模一样） |
| 状态5-D · 混合且异常 | 既有错站凭据、又有待恢复实物的明细 | **停手**：两种脚本都不安全（可能被手工删过凭据行）⇒ 按探针列出的明细人工核对 |
| 状态6 · 需求快照异常 | 活跃凭据的 `need_qty` 与真相源不一致，或 `reserved_qty < 0` / `> need_qty`（**阻断项**，不再是"存量差异"） | **停在预检，不要执行 v63/v64**（两者都会在 DML 之前中止）。按探针末尾打印的、**带现成 UPDATE 语句**的清单把 `need_qty` 改回真相源（= 对应 `order_item.quantity`；`need_time` = `orders.create_time`），改完**重跑探针确认 `need_mismatch = 0`**（中止 marker：`__ABORT_V63_DIRTY_NEED_SNAPSHOT__` / `__ABORT_V64_DIRTY_NEED_SNAPSHOT__`） |
| 状态? · 库名未通过校验 | 缺 `inventory` / `inventory_record` / `orders` / `order_item` 中的表 | **先确认库名**，不要执行任何迁移（v63/v64 在同样条件下也会在第 0 步预检中止）。⚠️ 这一行是**非业务分支**（不在上面 8 类业务状态里），探针把它排在**最前面**判定 —— 库名不对时后面所有计数都不可信 |

> ⚠️ **存量账实差异（`stock_gap_pairs` / `cred_without_inv_row`）不是迁移的职责**（`need_mismatch` 已移出这一类、改为**阻断项**，见状态6）：
> 探针会把它们打出来，迁移跑完它们**仍然在**，交给对账 **E11/E16** 与人工处置（坏需求快照那条对应 **E15**，
> 但迁移侧要求**先人工把它修到 `need_mismatch = 0`** 再谈跑哪个脚本，不留给对账事后发现）。
> 门禁按"**新造**差异"口径判定（`preexisting_diffs_left_to_reconcile` 不拦），而且**存量差额不许变大**：
> 门禁逐键比较 `magnitude`，**`newly_created_violations`（新出现的差异键）+ `worsened_preexisting_diffs`（原有键数值变大）**
> 相加才是 `precommit_violations_must_be_zero`。
>
> **判据的先后（先看什么、先修什么）**：库名未通过校验 → 表不存在（状态1）→ **坏需求快照（状态6，阻断，先修到 0）** → 其余形态分类（状态5-D 与状态6 都是"停手、人工处置"分支）。

> **不要再写"所有状态都按 v65 → v63 → v64 安全执行"**（二次验收 M2 已否定该说法）；
> 通用链路里唯一固定的是 **v64 必须排在 v63 之后**（v64 假设表与列都齐）。
>
> ⚠️ **必跑清单不是一条直线：走到第 48–50 步（v63 / v64 / v65）时先跑只读探针，按它打印的 `ROUTE` 决定顺序。**
> 判据是 `sql/probe_inventory_reservation_state.sql`（**只读**）：**缺 `need_qty`/`need_time` 两列的库要把 v65 前插**，
> 走 **`v65 → v63 → v64`**；两列已齐的库走 **`v63 → v64`**（v65 不用跑）。
> **跳过探针、只按清单从上往下执行，会在 v63 的预检处中止** —— 那正是探针与 `ROUTE` 存在的意义；
> 逐状态的路径（状态1 / 状态5-M / 状态2/3 / 状态4-P / 状态4-M / 状态4-OK / 状态5-D / 状态6）见本节上面的「探针状态 → 路径」表。
> ⚠️ 第 3 步（桶权益模型）**必须排在**第 10 步（v25 退役旧欠桶表）之前；顺序颠倒或重复执行不会报 1146 —— 两个脚本开头都带 v25 门禁，旧表已退役时整体 skip 并打印提示。

`schema.sql` 是**新建库**的权威基线。对于**已经存在的老库**，以下迁移脚本必须按顺序补跑，
否则代码依赖的表/列/索引不存在，后端会在运行时崩溃：

| 顺序 | 文件 | 用途 |
|------|------|------|
| 1 | `migration_order_transfer.sql` | 转单表 `order_transfer` |
| 2 | `migration_inventory_record.sql` | 库存流水表 `inventory_record` |
| 3 | `migration_aq_bucket_right_v1_ddl.sql` + `migration_aq_bucket_right_v1_backfill.sql` | 桶权益模型（lot / over / record_lot）。**注意**：`_backfill.sql` 会顺手建一张人工核对用的差异登记表 `migration_diff_bucket_right`，它**不属于基线**、无任何代码引用，跑完核对一遍即可 DROP（真实库已于 2026-09-15 删除）。⚠️ **必须排在第 10 步（v25 退役旧表）之前**；两个脚本开头都带 v25 顺序门禁 —— 旧表已退役（`customer_owed_barrel` 不在原名下、且 `customer_barrel_over` 已在）时整体 skip 并打印提示，故顺序颠倒/重复执行都不会报 1146、也不会拿回填去覆盖在跑的 `customer_barrel_over` |
| 4 | `migration_aq009_deposit_timing.sql` | 押金改为支付成功时入账 |
| 5 | `migration_aq056_payment_fk.sql` | `payment_record` 外键 |
| 6 | `migration_fix_ticket_account_uk.sql` | 水票账户唯一键修正 |
| 7 | `migration_v22_drop_station_offline_payment.sql` | 删除 `station.offline_payment_enabled` |
| 8 | `migration_v23_fix_payment_ticket_uk.sql` | **[DEF-3]** 修正 `uk_ticket_consume`（纳入 `source`）与 `uk_payment_order_status`（降级为普通索引）。**2026-09-14 已在真实库执行**（此前从未执行：真实库上「取消已付款订单」与「水票退款」都会撞唯一键而失败，已用事务回滚法复现并复测通过） |
| 9 | `migration_v24_fix_garbled_column_comments.sql` | 归一化导出期编码事故造成的乱码列/表注释（16 列 + 6 表），并补齐停在旧口径的 `orders` 注释。**已在真实库执行** |
| 10 | `migration_v25_retire_customer_owed_barrel.sql` | 归档旧欠桶台账 `customer_owed_barrel`：备份为 `bak_v25_customer_owed_barrel` 后改名为 `bak_v25_customer_owed_barrel_retired`（**不 DROP**，改名后同名引用会立刻报错，作为误引用哨兵）。**已在真实库执行** |
| 11 | `migration_v26_deposit_record_order_index.sql` | 为 `deposit_record` 增加 `idx_deposit_record_order(related_order_id, type)` —— 支付/退款路径按订单查押金流水，原来无索引（全表扫描）。**已在真实库执行** |
| 12 | `migration_v27_station_adjustment.sql` | 站长资产调整单：新增 `station_adjustment`（人工补录/订正的单据头）与 `reconciliation_result`（对账结果落表）；给 `barrel_record` / `deposit_record` / `ticket_record` 各加 `adjustment_id` 及调整场景唯一键（`uk_record_adjustment` / `uk_deposit_adjustment` / `uk_ticket_adjustment`）。纯新增、不改既有列、不动数据。**2026-09-14 已在真实库执行**（执行前已 `mysqldump` 备份至 `backup/`；存量行数执行前后一致：`barrel_record` 4 / `deposit_record` 7 / `ticket_record` 4） |
| 13 | `migration_v28_payment_active_order_uk.sql` | **[AQ-053] 资金防重**：为 `payment_record` 增加 STORED 生成列 `active_order_id`（仅当 `status in (1,2)` 时取 `order_id`，否则 NULL）与唯一键 `uk_payment_active_order`，使「同一订单最多一条活跃流水」由数据库强制。修复并发重复提交导致重复扣票 + 重复入账押金（`payment_record` 原唯一键因与退款冲正流水冲突已降级为普通索引）。**执行前务必先跑脚本第 1 步预检**：若历史数据已有同一订单多条活跃流水，加唯一键会失败，须人工核对后处理（脚本不自动删资金数据）。**2026-09-14 已在真实库执行**（预检 0 行重复；执行后 17 行未变，并已用回滚事务验证：同订单再插活跃流水被 `Duplicate entry` 拒绝） |
| 14 | `migration_v29_customer_barrel_over_owed_since.sql` | **欠桶台账**：给 `customer_barrel_over` 增加可空列 `owed_since`（本次欠桶起始时间），用于站长端"欠桶台账"算天数与下单标红。语义：over 由 ≤0 变 >0 写入、回到 ≤0 清空、已是正数再增加**不重置**（复用 `update_time` 会因每次部分回收被刷新而永远显示"今天"）。纯新增、可空、不改数据；**只用于展示，不参与任何校验**（欠桶的物理约束仍是 `占用 = 权益 + over ≥ 0`）。脚本内含存量近似回填（`over_qty > 0` 的行用 `update_time` 兜底）。**2026-09-15 已在真实库执行**（执行前已 `mysqldump` 备份至 `backup/`） |

| 15 | `migration_v30_alert_log.sql` | **分级告警**：新增 `alert_log` —— 按「谁该处理」投递（`SYSTEM` 系统故障→系统管理员；`OPERATION` 运营故障→该站站长，见 `constant/AlertType`）。原因：此前所有"通知"都只是 `log.info`，桶异常产生后**站长根本不知道**（`recordReturn` 里那行推送甚至是注释掉的）。落库负责"可追责"；外部渠道（系统告警 webhook / 站长微信订阅消息）未接入时记 `notify_status=LOGGED`。纯新增 1 张表、不改既有列与数据。**2026-09-16 已在真实库执行**（执行前已 `mysqldump` 备份至 `backup/`） |

| 16 | `migration_v31_catalog_and_station_pricing.sql` | **商品与库存重构**（规格见 `docs/design/12-商品与库存重构.md`）：`product` 加 `owner_station_id`（NULL=通用商品库、非空=该站自定义）+ 两个 STORED 生成列及唯一键（`preset_uk`=名称\|品牌\|规格，`station_uk`=站号:名称\|品牌\|规格）+ 归属索引；`inventory` 加 `sale_price`/`deposit_price`（站级售价/押金覆盖，NULL 或 ≤0 = 回落 `product` 参考值，计价唯一入口 `util/PriceUtil`）；新增 `product_submission`（站长自定义商品上报通用库）。纯新增列/表，**不动任何存量数据**（存量商品 `owner_station_id` 保持 NULL = 通用库）。**2026-09-16 已在真实库执行**（执行前已 `mysqldump` 备份至 `backup/aquaflow_before_v31_20260916-225048.sql`；脚本自带 6 项校验全部通过，行数未变：product 2 / inventory 2 / orders 20，库对象 38→39） |

| 17 | `migration_v32_station_operating_status.sql` | **水站营业状态（软状态）+ 站长留言**（规格见 `docs/design/13-营业状态与公告.md`）：`station` 加 `operating_status`（1 正常运营 / 2 休息中 / 3 配送延迟 / 4 暂停配送可预约，见 `constant/StationOperatingStatus`）、`status_note`（站长留言 ≤100 字）、`status_update_time`。**软状态一律不阻断下单**，只作提示（商城/下单页横幅 + 下单响应 `warnings`）；硬状态仍是 `station.status`（2 停业 = 下单直接被拒）。纯新增 3 个可空/带默认列，存量水站自动为 `1 正常运营`。**2026-09-17 已在真实库执行**（执行前已 `mysqldump` 备份至 `backup/aquaflow_before_v32_20260917-085327.sql`；校验：三列就绪、2 个水站均为 1、行数未变 station 2 / staff 3 / orders 20；并用「事务内改状态 → 校验 → ROLLBACK」验证读写路径且零残留） |
| 18 | `migration_v33_payment_idempotency.sql` | **在线购票幂等键**：`payment_record` 加 `idempotency_key varchar(64)` + 唯一键 `uk_payment_idempotency(customer_id, idempotency_key)`。原因：在线购票是**无订单支付**（`order_id` 为 NULL），`uk_payment_active_order` 建在生成列 `active_order_id` 上、**MySQL 唯一键中 NULL 互不冲突 → 该路径零保护**；连点两次「买票」落两条待收款流水，站长在「待确认收款」看到两行、两条都确认即**入账两次水票**（`confirmPayment` 的乐观锁只保证**单条**流水确认一次，管不住重复流水）。唯一键必须带 `customer_id` —— 只按 token 唯一会让客户端传别人的 token 取回别人的支付记录（跨客户泄露）。纯新增 1 列 + 1 个唯一键，存量行 `idempotency_key` 全为 NULL → **对存量数据与全部订单支付零影响**。**2026-09-17 已在测试库执行并验证幂等（二次执行全 skip）；**2026-09-18 已在真实库执行（二次执行全 skip、校验 0 条不平）** |
| 19 | `migration_v34_delivery_fee_and_floors.sql` | **配送计费与配送范围的前置字段（Phase 0，只加列、不改任何业务逻辑）**：`station` 加 `lat`/`lng`（配送范围要算「站点→客户」距离，而原先只有 `address` 有坐标）；`address` 加 `floor`/`has_elevator`（楼层费依据，见 `docs/design/17` §4.4 —— **NULL=未确认 与 0=确认无电梯必须区分**，混同会向客户乱收费）；`orders` 与 `payment_record` 各加 `delivery_fee`/`floor_fee`。⚠️ 费用**绝不并入 `water_amount`**（污染水费口径）或 **`deposit_amount`**（那是**可退押金**，退款路径按它释放押金余额，混入会导致取消订单**多退钱**）。本版 `total_amount` 的构成**一个字都没改**（仍是 水费 + 押金）；把费用并入总额是 Phase 1 的事，届时必须同改 `PaymentServiceImpl.quote` 与 `OrderServiceImpl.createOrder`。纯新增 8 列、**不动任何存量数据**（脚本自带校验 B/C/D：费用列全 0、金额汇总未变、坐标与楼层全 NULL）。**2026-09-17 已在测试库执行并验证幂等（二次执行全 skip）；**2026-09-18 已在真实库执行（二次执行全 skip、校验 0 条不平）** |
| 20 | `migration_v35_station_delivery_config.sql` | **站级配送计费配置（Phase 1 · P1-B）**：新增 `station_delivery_config`（起送量 / 配送范围 / 运费 / 楼层费，规格见 `docs/design/17`）。只存**经营参数**，算出来的钱落 `orders.delivery_fee` / `floor_fee`（下单快照）—— 站长改配置不能改到历史订单的金额。**一行一个水站；没有行 = 没配过**。当前报价/下单会拒绝未保存配置的站，站长须先保存；明确保存全零费用仍合法。编辑建议中的 `defaults()` 不代表配置已保存。门槛处理方式三选一（WARN 仅提示 / REJECT 不接单 / FEE 加收费用），**默认 WARN** —— 默认绝不能是 REJECT（本仓欠桶硬拦 `MAX_OWED_BUCKETS` 就是按产品决定移除、改成只提醒不阻断的）。纯新增 1 张表、不动任何存量数据。**2026-09-17 已在测试库执行并验证幂等（二次执行全 skip）；**2026-09-18 已在真实库执行（二次执行全 skip、校验 0 条不平）** |
| 21 | `migration_v36_ticket_package_and_lot.sql` | **水票档位套餐 + 批次单价快照（Phase 1 · P1-D）**：新增 `ticket_package`（站级档位：10/20/100 张一组，**定价结构不是促销引擎**）与 `ticket_lot`（照抄 `customer_barrel_lot` 的批次模型）；`ticket_account` 加 `right_amount`（Σ 剩余×批次单价）、`ticket_record` 加 `unit_price`/`ticket_lot_id`、`payment_record` 加 `ticket_package_id`。**为什么必须有批次**：档位意味着票价分段，站长改一次档位价之后，「客户账户里那 100 张票值多少钱」与「退票按什么价退」就无从回答 —— 桶账早就用 `customer_barrel_lot.unit_price` 解决过同一问题（"2026 年 30 元买的，2027 年退就退 30 元"），水票照抄。**单价取实付均价**（`payment_record.amount / ticket_qty`），不取站级单张价 —— 用后者记，客户按 8 元买的票会按 9 元退，水站每张多退 1 元。**存量回填**：已有余额的账户按「站级水票价 → product.ticket_price → product.price」推断单价生成批次并标记为推断值（退票需二次确认），脚本自带 3 项校验（E8 数量/金额等式 + 存量覆盖）。⚠️ 是**纯新增 + 存量派生**：不改任何既有列含义、不动任何水票余额。**2026-09-17 已在测试库执行（二次执行全 skip、校验 0 条不平）；**2026-09-18 已在真实库执行（二次执行全 skip、校验 0 条不平）** |
| 22 | `migration_v37_staff_earning_and_payroll.sql` | **配送员计件工资（Phase 2）**：新增 `staff_piece_rate`（站级计件单价，`product_id=0` = 该站默认价）、`staff_earning`（收益明细）、`staff_payroll`（结算单 草稿→已确认→已发放）。配送员工钱此前在系统里**完全不存在**，而真实水站就是按桶计件。四条口径：**发钱的是站长不是平台**（不做平台结算单/佣金/骑手钱包，也不做打款提现 —— 发钱是线下动作，系统只落 `paid_time`+`operator_id` 留痕）；**计件单位是桶不是单**且按 `order_item` 逐商品计；**方向由 kind 决定、调用方一律传正数**（唯一例外 `ADJUST`）；**归属站 = 履约站**。⚠️ `staff_earning.auto_uk` 的 **NULL 是有意的**（NULL = 人工调整，本来就允许无限多条），自动收益幂等由该生成列唯一键兜底 —— 与 `uk_ticket_consume` 那个"NULL 导致零保护"的坑形状相同但**语义相反**，别当成同一个错误去"修"。⚠️ **工钱不进客户对账**，走独立等式 **E-PAY**，告警分级是 `OPERATION` 而不是 `SYSTEM`。纯新增 3 张表、**不动任何存量数据**（脚本自带 E-PAY/孤儿/空表三项校验）。**2026-09-17 已在测试库执行（二次执行全 skip、校验 0 条不平）；**2026-09-18 已在真实库执行（二次执行全 skip、校验 0 条不平）** |
| 23 | `migration_v38_platform_product_images.sql` | **平台通用库预设商品图（挂图，不改名）**：把 `product.owner_station_id IS NULL` 的通用库商品 `image_object_name` 从 NULL 改为**包内本地资源路径** `/assets/product/barrel-water.webp`。⚠️ **纯数据迁移、无 DDL**（该列早已存在）。⚠️ **只挂图、不改 name/brand/spec** —— 原计划"改名成通用名"被推翻：`product_id` 被 **15 张表**引用（含 `order_item` / `deposit_record` / `ticket_record` / `customer_barrel_*`），且 `inventory` 已有 2 条真实选用记录（station_id=1, product_id=1/2），改名会**篡改历史订单与资产记录的留痕**。⚠️ 值以 `/` 开头即视为**本地资源路径**，由 `util/ProductImageResolver.resolve()` 原样直通、不经 COS；将来接 COS 只需把该列换成对象键，**代码零改动**。若把本地路径丢给 `CosUtil.generatePublicUrl`，COS 未配置时异常被吞 → `imageUrl` 恒 null → 前端静默显示占位图且不报错。UPDATE 带 `image_object_name IS NULL` 条件故天然幂等。**2026-09-17 已在真实库执行**（执行前已 `mysqldump` 备份至 `backup/aquaflow_before_v38_20260917-224458.sql`；影响 2 行，二次执行影响 0 行；校验：站内自定义商品未被波及、product 总行数 2 未变、`preset_uk` 保持原值） |
| 24 | `migration_v39_inventory_cost_price.sql` | **进货成本（Phase 3）**：`inventory` 加 `cost_price`（站级当前进货成本，NULL=未填）。原因：站长**看不到自己赚多少** —— 此前全仓 `cost_price\|成本\|进价\|毛利` 零命中，而"这桶水进价多少、这单赚几块"是水站最日常的问题。⚠️ 成本落在 **`inventory`（站×商品）** 而不是 `product`（通用库）：进货价是每个水站自己的事，放通用库等于替站长定价、也等于把 A 站的成本泄露给 B 站。⚠️ **刻意不做**供应商表/采购单/应付账款/批次成本核算（`docs/design/16` §D4）—— 当时的历史口径是**成本改后重算历史毛利**；现已由本文 v87「可选入库成本快照」取代，当前报表使用出库成本快照，历史未知不回填。⚠️ 编号用 **v39**：`v38` 已被商品图片库工作流占用。纯新增 1 个可空列、**不动任何存量数据**（脚本自带三项校验）。**2026-09-17 已在测试库执行（二次执行全 skip）；**2026-09-18 已在真实库执行（二次执行全 skip、校验 0 条不平）** |

| 25 | `migration_v40_customer_privilege.sql` | **客户特权（Phase 3）**：新增 `customer_privilege`（站长在客户画像里逐个授予的特权，配 `constant/PrivilegeType`）。产品决定是**不做个人/企业客户的显式区分**，差异化一律落到"站长给这个客户开特权"，所以没有 `customer.type` 这类横向分层字段 —— 要按客户分层就加一行特权，不要改客户表。⚠️ **未实现的类型（折扣率 / 免配送次数 / 允许退票）在授予时直接拒绝**、也不出现在 `grantableTypes` 里，避免出现"配了也不生效"的悬空开关：`PrivilegeType.isImplemented`（能不能授予）与 `isMoneyAffecting`（该不该用账户+流水实现）是两个必须分开的概念。已接进计费链路的是 `NO_MIN_ORDER`（免起送门槛）。纯新增 1 张表、**不动任何存量数据**。**2026-09-17 已在测试库执行并验证幂等；**2026-09-18 已在真实库执行（二次执行全 skip、校验 0 条不平）** |

| 26 | `migration_v41_drop_orders_batch_id.sql` | **删除 `orders.batch_id`（挂空列清收，`docs/design/20` §6）**：该列恒为 NULL，全项目无 `batch` 表、无读写点（复核含 `*.xml` mapper —— 本仓曾因只 grep `*.java` 把 `first_barrel_order` 误判成孤儿列），其余命中全在**不执行的历史文件**里（`sql/archive/**`、`reset_data.sql`）。⚠️ **破坏性 DROP，必须先上代码再执行**（`entity/Orders.java` 删字段、`schema.sql` 删列）—— 老代码若还有以该列名的 SELECT/INSERT，DROP 之后立刻 1054。⚠️ **脚本自带护栏**：列存在时先数非 NULL 行，**有值就中止 DROP**（挂空列的前提不成立，宁可留着），列已不存在则 skip。⚠️ **连带改动**：`migration_v24` 里那条 `MODIFY COLUMN batch_id`（修乱码注释）已删除 —— MySQL 在**解析期**校验列名，留着会让 v24 在已跑过 v41 的库上必报 1054，把一个只改注释的脚本变成不可重复执行的脚本。**2026-09-18 已在真实库执行**（执行前 `mysqldump` 备份至 `backup/aquaflow_before_v33-v40_20260918-094707.sql`；`orders` 20 行、合计 830.00 未变；二次执行 skip；v24 在 v41 之后再跑无错误） |

| 27 | `migration_v42_piece_rate_two_items.sql` | **工资只有两项（v42）**：`staff_piece_rate` 删掉 `return_bucket_amount` / `per_order_amount` / `penalty_per_bucket` —— 站长实际只用「每桶计件价 + 楼层补贴」，回桶与单量能并进桶价，而"少收空桶自动扣钱"会引发劳资纠纷（本仓对欠桶一贯**只提醒不扣钱**）。⚠️ 删的是**配置项不是记录**：少收空桶仍有订单 `barrel_discrepancy` + 异常单留痕，只是不再折算成扣款；`EarningKind` 的 RETURN_BUCKET/ORDER_BONUS/PENALTY 三个常量**保留但停用**（历史流水还要显示）。⚠️ 破坏性 DROP，先上代码再执行；脚本第 1 步会把这三列**非零**的存量配置打印出来留档（真实库当时该表为空），执行前已 `mysqldump` 到 `backup/aquaflow_before_v42_20260918-124503.sql`。**2026-09-18 已在真实库执行**（二次执行全 skip；`staff_earning` / `staff_payroll` 均 0 行，金额流水未受影响） |
| 28 | `migration_v43_floor_report.sql` | **配送员上报楼层 + 楼层凭证（v43）**：`orders` 加 `reported_floor int NULL`（选填上报），`order_image.type` 注释补取值 **3 楼层凭证**（只改注释）。为什么：楼层补贴是给配送员的钱，只有他知道自己爬了几层 —— 只认客户在地址里填的楼层，等于拿别人的话给自己发工资。填了以他报的为准、没填沿用地址；与地址不一致时在收益明细 `note` 里标记（防虚报的痕迹）；照片不强制，配送员与站长都可传。⚠️ **不影响向客户收的楼层费**（下单时按地址快照）。纯加 1 个可空列、存量订单全 NULL = 口径与升级前完全一致。**2026-09-18 已在真实库执行**（执行前 `mysqldump` 到 `backup/aquaflow_before_v43_20260918-151923.sql`；orders 20 行、合计 830.00 未变；二次执行 skip） |
| 29 | `migration_v44_earning_items.sql` | **站长自定义工资条目（v44）**：新增 `staff_earning_item`（站级加项/扣项字典，`uk(station_id,name)` —— 同站两个"高温补贴"会让月底汇总直接对不上账），`staff_earning` 加 `item_id`（NULL=非按条目录入）与 `item_name`（**写入时的名称快照**：条目改名不改写已经发生过的工资历史，与 `order_item.product_name` 同口径）。为什么：v42 之后工资只有两项自动收益，其余加减钱只能走自由文本的人工调整 —— 每次重新打字、月底汇总不出来、打错字也没人拦，而这笔钱**会真的从人家工资里扣掉**。⚠️ **方向由条目决定：传了 `itemId` 就只收正数**（负数直接拒，不静默取绝对值）；⚠️ **被流水用过的条目只能停用、不能删**（删掉它，那些流水在界面上就成了"无条目的人工调整"）；⚠️ 条目**不参与任何自动计算、不进对账等式**，金额照旧走 E-PAY，`itemSummary` 只汇总带条目的流水（**不等于**未结合计）。同批修掉一个越权：`POST /api/manager/payroll/adjust` 原本完全不校验 `staffId` 与本站的关系，而「我的工资」自助查询按设计只按 `staff_id` 过滤 → 任何站长传一个别站配送员 id 就能改那个人的未结工资；现按「本站员工 **或** 在本站有过收益」的**并集**放行（跨站外派照旧能记账）。纯新增 1 张表 + 2 个可空列，存量流水全 NULL = 口径与升级前完全一致（脚本自带 4 项校验）。**2026-09-18 已在测试库执行（二次执行 skip）** |
| 30 | `migration_v45_file_info_station.sql` | **file_info 站隔离（v45）**：补 `station_id`（**NULL = 平台级文件、全站可见** —— 这个 NULL 有语义，不是脏数据）+ `idx_file_station`；存量按 `uploader_id → staff.station_id` 回填，**查不到就保持 NULL**（宁可少隔离几条历史记录也不猜 —— 猜错就是把 A 站文件暴露给 B 站）。为什么：`GET /api/files` 此前**没有任何水站过滤**，而本表连 `station_id` 都没有 → 任何站长 token 都能列出**全部水站**的文件名与 COS 预签名 URL（跨租户泄露，2026-09-16 死端点评估 §6.4/§8.23 登记为"接线前必须先修"）。配套：`FileInfoMapper` 的 `listAll()/listByCategory()`（无站过滤）换成 `listVisible(stationId)/listVisibleByCategory(stationId, category)`（本站 **或** 平台级），上传按登录态写归属站，删除加"他站文件无权操作"。纯新增 1 个可空列 + 1 个索引 + 1 次有条件 UPDATE。**2026-09-18 已在测试库与真实库执行**（真实库执行前 `mysqldump` 到 `backup/aquaflow_before_v45_20260918-165302.sql`；回填 1 行、orders 20 行/830.00 未变；二次执行 skip） |
| 31 | `migration_v46_feedback_anonymous.sql` | **客户反馈匿名提交（v46）**：`feedback` 加 `anonymous tinyint NOT NULL DEFAULT 0`（0 实名 / 1 匿名）。为什么：反馈此前只有实名一种形态，而站长端「客户反馈」页会显示客户姓名 —— 客户要报"某配送员态度差""水站乱收费"这类**针对水站本身**的问题时，实名等于**当着被投诉方的面投诉他**，这类问题就永远不会被报上来。⚠️ **匿名 = 「站长不知道是谁」，不是「前端不显示」**：脱敏钉在**查询 SQL** 上（`FeedbackMapper.listCustomerFeedbackByStation` 用 `CASE WHEN f.anonymous = 1 THEN NULL` 把 `customer_id` 与 JOIN 出的姓名一起置空），**不在 Java 里 setCustomerId(null)** —— Java 置空只保护当前这一版这一个调用点，下一个人把 `c.name` 加回 select 就静默泄露（编译/运行都不报错）。⚠️ `content` / `category` / `contact` / `create_time` **照常下发**：匿名保护的是身份不是内容，`contact` 由客户自己选填（留了就是他主动同意被联系）。⚠️ 顾客自己的 `GET /api/feedback/my` **不脱敏**（那是他自己的记录，脱了「我的反馈」就变空白）。⚠️ 顾客端**自动错误上报保持实名**（报障的价值是站长能复现/追问），只有「客服/反馈」页的手动提交才有匿名开关。⚠️ 站长端列表**刻意不 select `anonymous`**（响应里该字段恒为 null），页面只按"有没有姓名/客户号"显示「匿名顾客」，免得前端据标志位自造身份文案。纯新增 1 个 NOT NULL DEFAULT 0 列、**不动任何存量行**（存量全落 0 = 实名，可见性与升级前完全一致）。**2026-09-18 已在测试库执行**（两遍：第一遍 ADD，第二遍 `skip: feedback.anonymous 已存在`；`HEX(COLUMN_COMMENT)` 与 `schema.sql` 逐字节一致） |
| 32 | `migration_v47_order_settle_station.sql` | **订单「结算站」显式化（v47）**：`orders` 加 `settle_station_id bigint NULL`（结算站 = **本单营收归谁**：水费 + 配送费 + 楼层费）+ `idx_orders_settle_station`；存量按 `coalesce(delivery_station_id, station_id)` 回填（= 升级前代码一直在推导的那个值，所以回填后看板/客户画像/毛利/应收的数字与升级前**逐字一致**）。为什么：2026-09-18 产品裁定「配送费要改、**水费也一起给实际配送站**、毛利报表之类的也要**本站化**」—— 而"营收归谁"此前**没有任何一列表达**，每个查询各自推导：看板/客户画像用 `coalesce(delivery_station_id, station_id)`（履约站口径），毛利表与应收账款却用 `station_id`（归属站口径）→ 同一笔钱在两张报表里归两个站，跨站外派单必然对不上账，而两种写法**都能编译、都不报错**。取值：下单 = `station_id`；抢单/定向外派 = 履约站；取消外派/召回/退回池/指定退回-同意 = 回 `station_id`。⚠️ **押金、水票、桶权益仍按归属站**（`customer_deposit_account`/`ticket_*`/`customer_barrel_*` 一行不动 —— 那是"客户买在哪个站的资产"，与"这单营收归谁"是两件事）。⚠️ 读取一律 `coalesce(settle_station_id, delivery_station_id, station_id)`，但**这是防御不是常态**：正常路径必须写本列，全靠回退等于让它退化成装饰。纯新增 1 个可空列 + 1 个索引 + 1 次列注释订正（`orders.station_id` 原注释写着"交易/营收归属"，v47 后营收不再归它 —— 只改注释、逐字复刻 `bigint DEFAULT NULL`，注释已一致则 skip）+ 1 次有条件 UPDATE（只写 `is null` 的行，二次执行 0 行）。**2026-09-18 已在测试库与真实库执行**（真实库执行前 `mysqldump` 到 `backup/aquaflow_before_v47_20260918-204427.sql`；回填 20 行；二次执行三个 skip + 回填 0 行；核对 0 不一致 / 0 空值，orders 20 行/830.00 与 47 表未变） |
| 33 | `migration_v48_customer_offline_payment_limits.sql` | **货到付款的客户级约束（v48）**：`customer_station_config` 加 `offline_payment_single_limit decimal(10,2) NULL`（**NULL = 不限**，用于"特殊允许的客户可以大额"）+ `offline_payment_allow_first_order tinyint NOT NULL DEFAULT 0`（**默认 0 = 首单不给货到付款**）。为什么：2026-09-18 产品裁定「货到付款…如果做也要对**首单和大额**订单设限（特殊允许的客户可以大额）」，且这些约束「最好是给站长定，在设置是否允许货到付款时**就给弹出来**」—— 此前只有"开关"一层，等于要么全放、要么全禁。**"欠款即停"不加列**：判据是"该客户在本站还有逾期未结的现金单"（`payment_status = 1 且 status <> 5 且 due_date < 今天`），用现有列现算。纯加 2 列、无 UPDATE/DELETE，存量客户 `single_limit = NULL`（= 不限，行为不变）、`allow_first_order = 0`（**这是新引入的约束**：升级后站长需在界面上给"已合作但系统里还没订单的老客户"逐个放开，属产品要的效果、不是数据问题）。唯一判据 `PaymentServiceImpl.offlinePaymentBlockReason`，下单与报价都调它。**2026-09-18 已在测试库与真实库执行**（真实库执行前 `mysqldump` 到 `backup/aquaflow_before_v48_20260918-234717.sql`；首跑加 2 列、二次执行两个 skip；核对存量未变：`customer_station_config` 1 行、`orders` 20 行/830.00，与执行前一致） |
| 34 | `migration_v49_drop_cod_limits.sql` | **撤回 v48 的「首单是否放行 / 单笔上限」两列（v49）**：产品 2026-09-18 第四批裁定「既然目前还由站长审核，这两个先不做了」—— 货到付款本来就只能由站长**逐个客户**开通（默认关闭、无批量开关），站长审核已是第一道闸，再加"首单/额度"两层是重复设防。**保留「欠款即停」**（判据是"该客户在本站有逾期未结的现金单"，用现有列现算，不依赖被删的两列）。⚠️ 脚本自带护栏：**只要有一行配过这两项（`single_limit` 非空 或 `allow_first_order ≠ 0`）就中止**，不执行 DROP。回滚 = 重新执行 v48（纯加列、幂等）。 |
| 35 | `migration_v50_enterprise_apply.sql` | **企业身份申请（v50）**：新增一张表 `customer_enterprise_apply`（客户申请 → 站长审核）。产品口径「企业和普通用户分离…不建议做成入口，在订水时检测到大额订单，弹出确认是否是企业，可申请企业身份」—— 所以**不做独立入口**：报价时金额超过阈值且客户还是个人身份，响应里带一句 `enterpriseHint`，客户据此提交申请；站长在客户列表里审核，通过后 `customer.customer_type` 置 2 并把企业资料写进既有的 `company_info`（唯一键 `uk_company_customer`）。**整个功能由 `app.enterprise.enabled` 控制（默认关闭，环境变量 `ENTERPRISE_IDENTITY_ENABLED`）**：关掉时报价**不再下发该字段**、`/api/enterprise/**` 一律返回业务错误「企业身份功能当前未开启」（不是把入口藏起来但接口还能调），站长待审列表返回空列表而不报错；关掉**不影响已经是企业身份的历史客户**。纯加一张表，无 UPDATE/DELETE。用例 `EnterpriseIdentityIntegrationTest`（开关开）+ `EnterpriseIdentityDisabledIntegrationTest`（开关关）。⚠️ 阈值口径已由 v51 重做（只算水），见下一行。 |
| 36 | `migration_v51_station_enterprise_config.sql` | **站级「企业身份提示阈值」（v51）**：新增一张表 `station_enterprise_config`（一站一行）。把 v50 的「订单总额 ≥ 500 元」改成**只算水**的两条口径 —— 产品 2026-09-19 第五批裁定「企业的只看水，押金不算，水超过 30 桶就可以吧。也可以由水站设置」+「桶数或金额，站长也可以自行设置范围，可以任选其一也可都选」：① 桶数 = 本单桶装水（`product.category=1`）数量合计；② 金额 = 本单**水费**（不含押金/配送费/楼层费）。**两项都配 = 任一满足即提示**，只配一项 = 只按那一项。⚠️ **「没有行」与「有行但两项都空」语义不同**：前者 = 还没配过 → 用平台默认（`app.enterprise.large-order-barrels`，默认 **30 桶**）；后者 = 站长明确表示**本站不提示**。纯加一张表，无 UPDATE/DELETE，**不改任何既有表列、不动存量数据**。⚠️ 平台级总开关**没有前端入口**（产品：「平台级的暂时不做前端可视化了」），界面上能改的只有这张表的站级阈值。用例 `EnterpriseIdentityIntegrationTest`（10 例，含押金不算/按站配置）、`EnterpriseIdentityDefaultThresholdIntegrationTest`（平台默认 30 桶边界）、`EnterpriseIdentityDisabledIntegrationTest`。 |
| 37 | `migration_v52_jinan_barrel_catalog.sql` | **济南主流桶装水入库（v52）**：把平台通用库从 **2 行扩到 26 行** —— 站长「选品」界面此前只有 2 条不带水种的泛化种子（`农夫山泉 19L 桶装水` / `娃哈哈 18.9L 桶装水`），而济南货架真实在卖的是普利思 / 泉娃 / 百脉泉 / 趵突泉 / 百圣泉 / 冰露 / 涵露 / 七星台 / 泉城茗水 / 爱茶说 / 泰山甘泉 / 好山好水 + 全国品牌（农夫山泉 / 娃哈哈 / 怡宝 / 景田百岁山 / 乐百氏 / 崂山）。**商品名一律带水种**（`{品牌} {水种} {规格} 桶装水`）—— 同品牌同规格下纯净水与天然矿泉水是**不同的品、价格差近一倍**（普利思 12 vs 16）；而**图仍用 v38 那张通用图**（水种差异体现在名字与价格，不体现在视觉）。⚠️ **改动存量两处**：① 既有 2 行**改名补水种**（安全前提已逐项核实：`order_item` 有 `product_name_snapshot`/`brand_snapshot`/`spec_snapshot` 三个快照列且 20 条历史订单全部已快照，`OrderMapper`/`DashboardMapper`/`GrossProfitMapper` 展示全走快照，引用按 `product_id` 不按名；执行后实测快照**仍是旧名**。唯一可见副作用是 `CustomerMapper.listFavoriteProducts` 用 `ifnull(p.name, …)` **活名优先** → 客户画像「常用商品 TOP3」标签跟着变新名）；② 该 2 行**押金 30 → 50**（依据两个独立来源：水立多济南站、爱企查"大品牌约50"），⚠️ **这是唯一影响真实金额的改动** —— station 1 的 `inventory.deposit_price` 为 NULL，按 `PriceUtil.calcDeposit` 回落到 `product.deposit`，客户首单缺桶押金由 30/桶 变 50/桶。卖法**只落到既有列**（`price` 参考零售价 / `deposit` 押金 / `ticket_enabled`+`ticket_price` 水票开关与**面值**）；`ticket_price` 设为等于零售价 —— 票的面值就是"一张抵一桶的钱"，而「买十赠一」是**赠**不是**降价**，归宿是站级 `ticket_package`（v36）。**刻意不做**：一次性桶（本仓无任何列能表达「一次性」，判据只有 `category=1`，硬建行会让它计入 `totalNeededBuckets` 并向客户要回桶 → **凭空生成桶异常单**；需先加"复用方式"维度并同改 `OrderServiceImpl`/`BarrelLedgerService`/回桶核对）、站级水票档位（v36）、起送量/运费（v35）—— 后两者是站长自己的经营参数。**一行没动 `inventory`**。⚠️ **编号说明**：起草时曾命名 v50，但 v50/v51 已被并行工作流占用，故顺延 v52（内容与已执行数据无差异）—— 教训：写迁移前先 `ls migration_v*.sql` 看最大编号，别凭本清单尾部猜。**2026-09-19 已在真实库执行**（执行前 `mysqldump` 到 `backup/aquaflow_before_v52_20260919-190753.sql`；新增 24 行，二次执行新增 0 行；核对 26 行全部 `category=1`+本地图+`preset_uk` 非空+0 重复品；`orders` 20 行/830.00 未变、`order_item` 快照未回改、`inventory` 4 行未变） |
| 38 | `migration_v53_jinan_brand_expansion.sql` | **济南水站货架扩充 + 一次性桶归类（v53）**：通用库 **26 → 52 行**、品牌 **34 个**。按「每个品牌能查到的都写进去」补齐 8 个济南本地新品牌（云恬 / 畅饮吧 / 一山一水 / 山下泉 / 天地矿泉 / 圣境甘泉 / 惬尔 / 艺韵）+ 8 个全国品牌（雀巢 / 泉阳泉 / 恒大 / 雪峪系 / 象牙山冰点 / 润田翠 / 阿尔卑斯 / 乐百氏）。**收录规则（本轮新立）**：只收济南水站/配送商**明确在售**的品牌 —— 排除①无济南在售证据（康师傅/屈臣氏/昆仑山）②B2B 定制代工（鹤知源/甘雨露/普利森/达利园）③配送平台（水鲤鲤/好柿到家/水立多，是渠道不是水品牌）④其他城市本地品牌（北纬39度/汇云山泉/悦玛泉）⑤证据不足（艾珂）。★ **核心决定：一次性桶归入 `category=2`（瓶装水）** —— 划分口径「规格 < 16L 记为一次性桶、≥ 16L 记为循环桶」，有直接证据的以证据为准。理由：`category=1` 是**唯一**的桶判据，一次性桶（免押、不回收）走它会被记账成"客户持有可回收桶"，而押金填 0 也拦不住。⚠️ **但实测推翻了"零桶逻辑"的推断**：下单侧确实干净（`delivery_bucket_qty=NULL` / 押金 0 / `first_barrel_order=0`，已由回归用例锁住），**配送侧不干净** —— `BarrelLedgerService.applyDelivery` 的「本单送出」按 `order_item` 数量统计、**完全不看 category**，`delta = delivered(2) − returned(0) − rightPurchase(0) = +2` → `over += 2` → `owed != 0` → **仍生成桶异常单**。⇒「归类为瓶装水」只挡住下单侧。**这是既有潜伏缺陷，与本迁移无关**（真实库 `inventory` 只有 category=1 商品 4 行、`customer_barrel_over` 全为 category=1 且 `over_qty=0`，从未触发；但任何瓶装水/饮水器售出并完成配送即会污染桶账）。发现与修复方向记录在 `DisposableBarrelLedgerBoundaryIntegrationTest` 的 `@Disabled` 用例（A: `applyDelivery` 内按 category 过滤；B: `completeDelivery` 以 `delivery_bucket_qty == null` 为闸，但混合单仍有洞）。⚠️ **改动存量 1 行**：`好山好水 天然水 15L 桶装水` **订正为** `好山好水 天然水 15L 一次性桶`（`category` 1→2、押金 50→0、`sort`→600）—— v52 按循环桶入库是错的，水立多章丘站在售页明确标注该品「免押金」。**2026-09-19 已在真实库执行**（执行前 `mysqldump` 到 `backup/aquaflow_before_v53_20260919-192349.sql`；订正 1 行 + 新增 26 行，二次执行全为 0 行；核对 52 行 = 桶装水 42 + 瓶装水 10，押金分布 41×50 + 1×30 + 10×0，`order_item` 20 行未变）。⚠️ **编号说明**：已先 `ls migration_v*.sql` 确认磁盘最大号为 v52 再取 v53（v38/v52 两次撞号的教训已落为纪律） |
| 39 | `migration_v54_ticket_record_account.sql` | **统一水票（v54）**：`ticket_record` 新增**可空列** `account_product_id` —— 「这一笔水票变动落在**哪个账户**」。产品裁定（2026-09-19）：「定制优先，**统一水票**是可以设置项，比如买 10 张都打 9.5 折、30 张统一 9 折这种，定制和统一都有的情况下，定制优先，**统一的仅在没有定制水票的桶时生效**」。统一票 = **站级通用票账户**，用 `product_id = 0` 表达（水票四张表的 `product_id` 都**没有外键**，实测 `KEY_COLUMN_USAGE` 为空 → 零结构障碍）；本站是否开通 = **有没有上架的 `product_id=0` 档位**（不新增开关列，避免多一处会与档位状态打架的真值）。扣票选账户的**唯一判据**是 `util/TicketScope`（定制余额 >0 → 只用定制，**不够也不拿统一票补差额**；否则若配了统一票且商品是桶装水 → 扣统一票）。★ **为什么要加这一列**：`uk_ticket_consume(order_id, product_id, source)` 用 `product_id` 保证"同一单同一商品只扣一次"，统一票的流水若也写 `product_id=0`，同单两个走统一票的商品会**撞唯一键 → 第二条被当成并发重复静默跳过 → 少扣一张票**；而且退款**必须回到当初扣的那个账户**（退款时刻余额已变，重新判定会算出另一个账户）。取值语义：`NULL` = 与 `product_id` 同账户（**存量行全部如此**，读侧把 NULL 解释为"= product_id"，与升级前逐字一致）、`0` = 站级通用票、其它 = 定制票账户（新流水一律显式写）。**纯新增可空列：不改任何既有列/含义、不动任何存量数据、不带索引**。用例 `UnifiedTicketIntegrationTest`。**2026-09-19 已在真实库 + `aquaflow_test` 执行**（执行前 `mysqldump` 到 `backup/aquaflow_before_v54_20260919_222556.sql`；列 `column_ready=1`、`total_records=0`、`records_with_account=0`，二次执行输出 `skip: ticket_record.account_product_id 已存在`） |
| 40 | `migration_v55_platform_product_brand_images.sql` | **平台商品图去统一化（v55）**：把「有官网实拍图且能精确对应」的 **5 行**从统一通用图换成品牌图 —— 普利思（纯净水/天然泉水/天然矿泉水，源 `www.pulisi.com`）+ 崂山（矿泉水/山泉水，源 `www.laoshan.com.cn`）。**背景**：用户 2026-09-19 指令「你之前把图都统一修了吗，改回来吧，每个都先用官网图，后期我再改」；核对属实 —— 通用库 52 行的图**完全一致**（v38 给最初的 2 行挂上 + v52/v53 的 INSERT 逐行写死同一张 `barrel-water.webp`），站长选品时无法凭图区分品牌。**匹配键用 `brand + name LIKE` 而非自增 id**（换库/重灌种子后依然成立）；每条 UPDATE 带「目标值≠现值」条件 → 幂等。**刻意只改 5 行**：素材库（`assets/product-preset-sources/`）只采了 5 个品牌且能用的仅两条线 —— 娃哈哈是「多规格组合图+纯黑底」不可用、农夫山泉只有 4L 一次性桶图（库里那行是 19L 循环桶）、景田百岁山只有瓶装与 4.5L 图；**其余 29 个品牌尚无素材**，其中济南本地小品牌多数**根本没有官网**（实测：云恬/一山一水/天地矿泉 只有招商软文与黄页；百脉泉 `sdbaimaiquan.com`、泉娃 `quanwa.com` 有官网，产品图待采）⇒「每行都挂自己品牌的官网图」需另行采集。⚠️ **前端配套**：两端包内各存 5 个文件（微信包内资源不能跨小程序共享），生成脚本 `assets/product-preset-sources/tools/build-brand-images.py`（可复跑）。⚠️ **版权**：图采自品牌官网、**未经授权**，仅适用于开发/内测，上线前必须替换。⚠️ **源图命名有历史错误**：`崂山18.9L-绿标.jpg` 实际是 3.78L 山泉小桶、`蓝桶.jpg` 实际是崂山山泉大桶、`蓝桶2.jpg` 实际是崂山矿泉水大桶 —— 脚本以**实际画面内容**为准。**2026-09-19 已在真实库执行**（执行前 `mysqldump` 到 `backup/aquaflow_before_v55_20260919-225104.sql`；5 行各影响 1 行，**二次执行全为 0 行**；校验 52 行守恒 = 47 行通用图 + 5 行品牌图，站内自定义商品未被波及）。⚠️ **编号说明**：已先 `ls migration_v*.sql` 确认磁盘最大号为 v54（并发工作流的水票账户）再取 v55 |
| 41 | `migration_v56_platform_catalog_sort_and_delist.sql` | **平台货架整理：按品牌重排 + 无品牌图的下架（v56）**：① 按**品牌拼音升序**重排 `sort`（同品牌内：桶装水在前 → 参考价升序 → id），用 `FIELD(brand, …)` **显式声明**品牌顺序 —— 不依赖数据库排序规则（中文拼音序在 `utf8mb4_general_ci` 下不可靠）。修掉的历史问题：v52/v53 的 sort 分段（10–280 / 290–450 / 600–680）导致**同一品牌被排到货架两端**（乐百氏 260 与 450、农夫山泉 210 与 600、怡宝 240 与 620、泉阳泉 390/630/640、艺韵 360 与 670），且 `sort=600` **有重复值**、排序不稳定。② 把**没有品牌官网图**的 **47 行** `status` 置 0（下架），只留 v55 换过图的 **5 行在架**（普利思 3 + 崂山 2）。⚠️ **下架的真实语义（读代码得到，非推测）**：`status = 0` 正是本仓既有下架口径（`ProductMapper.softDeleteOwned` 注释"软删除(停用/下架)"），**不做物理删除**（`product.id` 是 15 张业务表的锚点）；**客户端** `listSellableByStation` / `listSellableByStationWithInventory` 的 WHERE 都带 `p.status = 1` → 立即停售；**站长端** `CatalogServiceImpl.listCatalog` 的底层 SQL **不过滤 `product.status`**，故**同批改了 Service**（`listCatalog` 加过滤）：通用库商品须 `status = 1`，或**本站已选用**（`inventoryId != null`，否则站长看不到自己已上架的商品、无法再管库存与站级价）；本站自定义商品不受平台下架影响。⚠️ **副作用（须知情）**：station 1 已选用的 `product_id=1`（农夫山泉 19L）、`product_id=2`（娃哈哈 18.9L）**都没品牌图、本次一并下架** → 会**从客户端商城消失**；站长端仍可见（属「本站已选用」豁免），库存与历史订单不受影响；若要恢复售卖，把那两行 `status` 置回 1 即可（回滚 SQL 在脚本头部）。**2026-09-20 已在真实库执行**（执行前 `mysqldump` 到 `backup/aquaflow_before_v56_20260920-091750.sql`；校验：在架恰 **5 行且全部持有品牌图**、`sort` 无重复、行数守恒 **52**、二次执行下架影响 **0 行**；**2026-09-30 起带哨兵：重跑不会重新下架**，人工把 `status` 置回 1 的行保持原样且有 `skip:` 提示） |
| 42 | `migration_v57_clear_selfmade_images.sql` | **清空「平台自制图」的引用（v57）**：商品图口径收紧为**只用品牌官网实拍图**。背景：用户 2026-09-20 指令「只要官网图片，你自己加的先不要」—— 两份自制图（`/assets/product/barrel-water.webp` 通用桶装水、`/assets/product/barrel-purified.webp` 饮用纯净水桶）已连同**两端小程序包内的物理文件**一起删除（各 2 份共 4 个文件），`constant/ProductImageKeys` 的预设清单同步清空（站长选图面板暂时为空，前端空列表显示「暂无预设图」）。⚠️ **为什么还要改数据**：库里仍有 **47 行**的 `image_object_name` 指着这两个路径 —— 文件没了就是**死链**，将来这些商品重新上架时界面会去加载不存在的包内资源（表现为**静默无图**、不报错、很难查），故置为 NULL 让"没有图"在数据层如实反映。**影响范围只有这 47 行且全部已下架**（`status = 0`），在架 5 行的品牌官网图不受影响。脚本带安全闸：若待清理行里**还有在架的**直接终止（防止把在架商品悄悄变成无图）。**不做物理删行** —— `product.id` 是 15 张业务表的锚点，仓规永不物理删商品。**2026-09-20 已在真实库执行**（执行前 `mysqldump` 到 `backup/aquaflow_before_v57_20260920-093138.sql`；影响 47 行，**二次执行影响 0 行**；校验：全仓无残留自制图引用、在架 5 行均持有官网图且无空图、行数守恒 52 = 5 在架 + 47 下架） |
> 脚本幂等性以各文件的预检和执行前提为准；不能由此表推定全部可重复执行。尤其 v87 含非幂等 `ALTER TABLE`，必须先只读核列，仅执行确实缺失列的对应语句。
> 执行方式务必带库名：`mysql -uroot <库名> < 脚本.sql`。
>
> **真实库（`aquaflow`）已走完本清单（2026-09-14 实测；2026-09-15 补 v29、2026-09-16 补 v30/v31、2026-09-17 补 v32、**2026-09-18 补 v33~v37 / v39 / v40，并执行 v41、v42、v43、v44、v45、v47**（各批都先 `mysqldump` 到 `backup/`））**：第 1〜7 步、9〜13 步确认生效，
> 第 8 步（v23）此前**从未执行**，已于 2026-09-14 补跑。核对方法（只读）：
> 逐个对象查 `information_schema`（表 / 列 / `STATISTICS`），不要凭"应该跑过了"推断——
> v23 的遗漏正是这样被发现的：真实库仍存在唯一键 `uk_payment_order_status`，
> 且 `uk_ticket_consume` 未纳入 `source`，导致取消已付款订单与退水票在真实库上必然失败
> （`aquaflow_test` 由 `schema.sql` 建库，因此测试全绿、问题只在真实库暴露）。
>
> ✅ 原先登记的「已知例外」两处 **2026-09-30 已整改**（F-07；脚本自带护栏，不再需要执行前人工绕开）：
> `migration_aq056_payment_fk.sql` 的 `ADD CONSTRAINT` 改为 `information_schema` 预检 + `PREPARE`，
> 重跑打印 `skip: fk_payment_order 已存在`（不再报 1061）；本清单第 3 步的两个脚本开头都加了
> 「旧表 `customer_owed_barrel` 已随第 10 步退役 ⇒ 整体 skip（退出码 0，且不碰 `customer_barrel_over`）」的门禁，
> 顺序颠倒时不再报 1146。历史留档见 当时的审计报告（已移出仓库） 的 P0-6。

---

| 43 | `migration_v58_station_ticket_discount.sql` | **水站「统一折扣」档位（v58）**：新增一张表 `station_ticket_discount`（`station_id` + `qty` 唯一），**只存折扣、不存价格**。产品 2026-09-20 澄清纠正 v54 的形态：「统一水票，**在站长端是特殊化的**，但在**用户端看起来没区别**，执行上**也不是统一定价**，而是**对应水怎么统一打折、统一打几折**的区别，**不是专门卖统一水票**」→ 「统一」统一的是**折扣率**（站级一处配：买 10 张 9.5 折、30 张 9 折），价格按**各款水自己的水票价**折算（农夫山泉按农夫山泉的价、娃哈哈按娃哈哈的价）。★ **为什么价格不落库**：一落库就会与"各款水的价"分叉 —— v54 把统一票做成"站级一个价（8.55/张、全站通用）"正是这么错的。判据链（唯一实现 `TicketTierService`）：该商品 `inventory.ticket_enabled=1` 且水票价 > 0 → 走**定制**（散买按站级水票价、档位按 `ticket_package` 的绝对价目表）；否则若它是**桶装水**且本站有**上架**的折扣档 → 走**统一折扣**；其余不能用票。**「有没有上架的档位」就是统一折扣的开关**（不另设开关列）。⚠️ **真实库实测 `ticket_record` / `ticket_account` / `ticket_package` 均为 0 行**（功能上线但没人配过、没人买过）→ 本次形态收口**零数据迁移成本**。纯加一张表 + 一个唯一键，不改任何既有表、不动存量数据。端点 `/api/ticket-discounts`（`GET` 列表 / `GET /presets` 平台预设 / `POST` upsert / `DELETE`，全 `@RequireRole("STATION_MANAGER")`）。用例 `StationTicketDiscountIntegrationTest`（6 例，含★「同一 9.5 折、20 元的水折出 19.00、12 元的水折出 11.40」）。⚠️ **执行记录订正（2026-09-20）**：本行原写「已在真实库执行」，但当日复验 `information_schema` 时 `aquaflow` 与 `aquaflow_test` **都只有 49 张表（恰好缺本表）**，且 `alert_log` id=4/5 留有 10:32 的实证 500（`Table 'aquaflow.station_ticket_discount' doesn't exist` ← `StationTicketDiscountMapper.countOnShelf`）—— 即当时**并未真正执行**（判据：以库为准，不以本表为准）。**已于 2026-09-20 11:51 补执行**：执行前备份 `backup/aquaflow_before_v58_20260920-115146.sql`；`table_ready=1`、`uk_station_ticket_discount` 2 列、`rows_now=0`；**二次执行同样干净**（幂等）；`HEX(TABLE_COMMENT)` 校验中文未写坏。同批**重建了 `aquaflow_test`**（现两库各 50 张表，列级与索引差异均为 0） |
| 44 | `migration_v59_drop_ticket_account_product.sql` | **撤回 v54 的 `ticket_record.account_product_id`（v59，破坏性 DROP）**：v54 加那一列，是因为当时把统一水票理解成**站级通用票账户**（`product_id = 0`），于是"订单行商品"与"扣票账户"可能不同，需要额外一列自证（否则 `uk_ticket_consume(order_id, product_id, source)` 的逐项幂等会把同单第二个走统一票的商品当成重复而静默跳过）。产品 2026-09-20 拍板「按统一折扣买的票**进该商品的账户、只能抵那款水**」之后，两者**恒等**，这一列不再承载任何信息 —— 留着就是一张永远等于 `product_id` 的死列。★ **破坏性操作按规程走**：**先上代码**（`TicketAccountServiceImpl` / `TicketRecordMapper` 已不写不读）、**再执行 SQL**，脚本自带护栏「只要有一行 `account_product_id` 非 NULL 就中止，不执行 DROP」。真实库 `ticket_record` **0 行** → 不可能有值可丢。**✅ 已于 2026-09-26 在真实库执行**（执行前 `mysqldump` 到 `backup/aquaflow_before_v59_20260926-081041.sql`）：执行时 `ticket_record` 已是 **2 行**（E2E 验证留下的），`account_product_id` **非 NULL 0 行** ⇒ 护栏 verdict `ok: 可以安全 DROP`；执行后 `column_left=0`、`total_records=2`（行数不变）。⚠️ **同批修掉了脚本的一个真缺陷**：护栏原来写成 `IF(@has_col>0, (SELECT … WHERE account_product_id IS NOT NULL), 0)`，看着短路，但 MySQL **先把子查询解析出来** ⇒ 列删掉后再跑就 `ERROR 1054`（"可重复执行"是假的）；现已改走 `PREPARE`，重跑打印 `skip: 列本就不存在`、退出码 0（连续两遍实测 exit 0）。**已执行后真实库与 `aquaflow_test` 的表/列差异为 0** |
| 45 | `migration_v60_station_credit_terms.sql` | **账期从「客户级」改为「客户 × 水站级」+ 企业默认账期可一键套用（v60）**：`customer_station_config` 加两列 —— `due_days`（账期天数，NULL = 即时结清不挂账）与 `settlement_cycle`（`IMMEDIATE` 现结 / `MONTHLY` 月结）。★ **为什么必须站级**：原账期在 `company_info.due_days`（`uk_company_customer` 唯一、客户级），而设置端点只校验"该客户归属本站" ⇒ **A 站设的账期会在 B 站生效、B 站还能改掉它**，与 `customer_privilege` 表早已立下的规矩（「特权按 (customer, station) 隔离：A 站给的不在 B 站生效（否则等于跨站送钱）」）冲突，也与 `offline_payment_enabled`（本来就在这张表、本来就是站级）粒度不一致。★ **口径变化**：`due_date` 从"下单日 + N 天"改成 **"当月最后一天 + N 天"**（企业主流：本月消费、下月结账）；两个字段**都满足**（周期 = MONTHLY 且天数 > 0）才挂账，否则 `due_date` 为空 = 即时结清（**与升级前"散户不挂账"的行为一致**）。★ **存量 `company_info.due_days` 不再被任何代码读取** —— 效果等价于"账期一律清空、由站长重设"（2026-09-21 用户裁定），但**不删数据**、可回溯；**不自动搬迁**是有意的：老值没记"是哪个站设的"，复制给所有归属站等于给 B 站凭空授出赊账权（脚本末尾附**逐站可选**的继承 SQL）。★ **读点已全部改齐**（AGENTS §"废弃一列前先全仓 grep 读取点"）：`ReceivableService.resolveDueDate`（下单快照）、`ReceivableMapper.listByCustomer`（台账 `dueDays` 列 —— 曾漏改，被 `ReceivableIntegrationTest` 当场抓红）。★ **平台默认 = 月结 30 天**，站长审核通过企业申请时**一键套用**（`EnterpriseIdentityService.review`），他不需要理解"结算周期"是什么。★ **新增** `POST /api/manager/customers/{id}/credit-terms/recalculate`：把**未结的挂账单**按当前账期重算（因为 `orders.due_date` 是下单时快照、之后只读，站长改了账期会发现"老单没变"）；锚点用**该单自己下单那个月**（不是今天，否则等于延长账期）；每张被改的单在 `orders.special_note` 追加 `[账期重算] 旧→新（操作人 N）` 留痕。★ 纯加两列，**不含任何 UPDATE/DELETE/INSERT**，幂等；回滚 = DROP 两列 + `resolveDueDate` 改回读 `company_info`。**✅ 已于 2026-09-22 在真实库执行**（备份 `backup/aquaflow_before_v60_20260922-080111.sql`）—— 本行原先漏登记"已执行"；**2026-09-26 复核**：真实库里 `customer_station_config.due_days` / `settlement_cycle` **两列都在**，且"测试库有、真实库没有"的列差异为 **0**，与已执行一致。用例 `StationCreditTermsIntegrationTest`（5 例：站级隔离 / 一键套用且只影响本站 / 只对新单生效+重算留痕 / 现结不许重算 / 未支持周期被拒） |
| 46 | `migration_v61_station_pending_launch.sql` | **新注册水站默认「待上线」；3 号位从「配送延迟」改名为「待上线」（v61）**：只改 `station.operating_status` 的**列默认值 1 → 3** 与列注释，**不含任何 UPDATE/DELETE/INSERT**。★ **产品裁定（2026-09-23）**：「水站正常运营需要填完设置啊。营业状态默认是待上线状态，刚注册的一律都是…配送延迟换成待上线吧。」—— 新站注册完没坐标（配送范围整段失效）、没上架商品（客户下不了单）、没保存过配送计费（起送量/运费一条都没生效），这些缺口原先**只表现为"功能静默失效"**；默认「正常运营」等于**替站长宣布"我开张了"**。★ **值 3 的语义被替换（属"删掉一个能力"，AGENTS §0.3）**：原「配送延迟」（爆单/天气/人手不足 → 照常接单但晚送）**从此不存在**，墓碑注释留在 `StationOperatingStatus.PENDING_LAUNCH`；要表达"晚送"请用 2「休息中」或写 `status_note`。**执行前已核对存量数据**：`SELECT operating_status, COUNT(*) FROM station GROUP BY operating_status` → 当时只有 `1 → 2 行`，**没有任何一行是 3**，故换语义不会静默改到存量站；**换库执行前请自己再跑一遍**（脚本刻意不做数据变更 —— 迁移不该替站长猜）。★ 生效范围只有**此后新建**的站（`StationMapper.insert` 不写该列，吃列默认值）；测试夹具 `AbstractIntegrationTest.createStation` 反而**显式写 1**，免得所有用例建的站都变"尚未上线"给每个下单响应塞 warning。★ 站长端选择器选项改由 `GET /api/manager/station-status` 的 `options` 下发（value/text/desc 三者同源于枚举），前端那张手写映射表已删。★ `StationSetupGuideService` 每条引导项新增机器可读 `route`（营业状态页「待填项」点击直达）。★ 已在 `aquaflow` 与 `aquaflow_test` 执行（2026-09-23）；回滚 = 列默认值改回 1 + 枚举 3 号位改回「配送延迟」。用例 `StationOperatingStatusIntegrationTest.newlyCreatedStationDefaultsToPendingLaunch` |
| 47 | `migration_v62_orders_idempotency_scope.sql` | **下单幂等的作用域收口（v62，架构评审问题 5）**：① 加可空列 `orders.request_digest`（SHA-256 十六进制，存"这一次下单意图"的业务字段指纹）；② 唯一键从**单列** `idx_orders_idempotency_key(idempotency_key)` 换成 **`uk_orders_idem_customer(customer_id, idempotency_key)`**。★ **三条原缺陷**（都在当前代码里可复现）：㈠ 命中查询 `findByIdempotencyKey(key)` 是全局单列，**两个客户用同一个键会把别人的订单 id 返回给调用者**（越权信息泄露）；㈡ 客户端不传键时服务端自己生成 UUID ⇒ 每次重试都是新键 ⇒ 幂等形同虚设（已改为**必传 + 跨重试复用**，缺键直接拒）；㈢ "同键不同内容"没有冲突语义 ⇒ 换个金额/商品用同一个键提交会拿回一张无关的旧单（现按 `request_digest` 比对：相等返回原单、不等拒绝）。★ **两处必须同时上**：只改代码不改键 → 第二个客户永远建不了单（撞旧唯一键）；只改键不改代码 → 跨客户复用键仍返回别人的单。★ **可空列的语义**：存量单 `request_digest` 为 NULL ⇒ 命中时**只按键返回原单、不与本次请求比对**（历史单不会被误判成"内容不同"）。★ **不含任何 UPDATE/DELETE/INSERT**，两次执行结果一致（加列/删键/加键各自 information_schema 预检 + PREPARE）。★ **不需要去重预检**：旧键比新键更严，满足旧键的数据必然满足新键（该推理**只对本方向成立**，将来把作用域改窄必须先查重）。★ 回滚见脚本尾部：加回旧键前必须先查"是否存在跨客户同名键"的行。**✅ 已于 2026-09-26 在真实库执行**（执行前 `mysqldump` 到 `backup/aquaflow_before_v62_20260926-075619.sql`）：执行后 `orders.request_digest` 列存在、唯一键已是 `uk_orders_idem_customer(customer_id, idempotency_key)`、旧单列索引 `idx_orders_idempotency_key` 已消失；**第二遍打印 skip 且退出码 0**（幂等）。⚠️ **本库原先漏跑了它**：代码里的建单 INSERT 已经在写 `request_digest`（`OrderMapper.xml`），补跑之前**下单会直接 1054 失败** —— 补跑后端到端实测：同键两次建单返回**同一张单**、同键只有 1 行、`request_digest` 非空。用例 `OrderCreationIntegrationTest`（新增：跨客户同键不串单 / 同键不同内容被拒 / 缺键被拒） |
| 48 | `migration_v63_inventory_reservation.sql` | ⚠️ **本行不是线性顺序：先跑只读探针、按 `ROUTE` 决定 v65 是否前插（顺序说明见「基线之后必须补跑的迁移」小节开头）**。**库存预留凭据（v63，架构评审问题 4）**：新增 `inventory_reservation` —— 「这份货是为哪张单、留在哪个站」的凭据。★ **要解决的两个实测场景**：㈠ 跨站外派后取消 —— 旧实现"下单扣**归属站**、取消按**当时履约站**回补" ⇒ A=8、B=12（A 少的永不回来、B 凭空多 2）；㈡ 缺货下单 —— 库存 3 下单 10 只记 `deducted_qty=3`，剩下 **7 桶永不落账**（补货后完成配送也不补扣）；两者**库存对账等式都抓不到**（缺的事件等式两边同时缺）。★ **新模型**：下单**预留**（占可用量 = `quantity − Σ活跃 reserved_qty`，**不动实物**）→ 入库/盘点增加按 FIFO 补预留 → **完成配送才出库**（锚定当时履约站；预留或实物不足**直接拒绝完成**，不许静默少扣）→ 换站搬凭据（旧站释放 + 新站按可用量重建）→ 取消**只释放**（`refundOrder` 里那块 `increaseStock` + `REFUND_RESTORE` 已删）。★ **唯一键建在生成列上**（`active_order_item_id` 仅 status=1 取值）：**一明细至多一份活跃凭据**，历史行可多条当轨迹（换站 = 已释放 + 新活跃两条）—— 形状同 `uk_payment_active_order`。★ **存量在途单必须把实物加回**：老实现在**下单那一刻**就减了 `inventory.quantity`，新模型只在完成配送时减；本脚本对 `status IN (1,2)` 的**每条明细**（含 `deducted_qty = 0` 的全缺货明细）做三件事，且**全在一个事务里**：① 把 `deducted_qty` 加回**原扣减站** `o.station_id`（老实现在下单那一刻就是从这一站减的，换站不搬库存）；② 补一条 INBOUND 流水（否则 V1-4 等式立刻不平）；③ 在**当前履约站** `coalesce(o.delivery_station_id, o.station_id)` 建活跃凭据，`reserved_qty = min(需求量, 该站当时可用量)`（按 `orders.create_time` FIFO 依次分配）—— 并同步 `order_item.deducted_qty` 镜像；镜像同步范围是 **(1,2,3)**：**已送达(3) 的镜像必须是 0**（货已出库、没有活跃凭据），已完成(4)/已取消(5) 的历史行**刻意不碰**。★ **2026-09-25 返工修订（R2/R3/R5）**：首版有三处错 —— ㈠ 三步各自 autocommit，中断重跑会**再加一次实物**（现改为一个事务 + 凭据先写当去重标记）；㈡ 凭据站别错写成归属站 ⇒ 跨站外派的在途单会被"凭据站别不符"**拒绝完成**（单卡死）；㈢ 只处理 `deducted_qty > 0` 的明细 ⇒ 全缺货明细没有凭据，完成配送的覆盖检查必然失败。★ 已送达(3)/已完成(4)/已取消(5) 的单**一律不动**（货确实出去了），但**DML 之前先预检**：这类单上只要有活跃凭据就中止、把路由指向 v64（marker `__ABORT_V63_USE_V64_FOR_ACTIVE_ON_FINISHED_ORDER__`；`routing_hint` 同时报 `wrong_station_active` 与 `active_on_finished_order` 两个数）—— **任何脚本都不许给已送达(3) 补建活跃预留**（R1：3 = `completeDelivery` 里 `shipForOrder` 已出库、只是现金还没收）。★ 坏需求快照同样**在 DML 之前中止**（marker `__ABORT_V63_DIRTY_NEED_SNAPSHOT__`；判据同状态6：`reserved_qty < 0` 或 `> need_qty` 或 `need_qty <> order_item.quantity`）。★ 脚本末尾回读自查：**判据是"提交前门禁"（`newly_created_violations` + `worsened_preexisting_diffs` = `precommit_violations_must_be_zero`，即"新出现的差异键 + 原有键 `magnitude` 变大"两部分）**，并新增第⑦项"已送达/终态单上不得有活跃预留"；
`quantity <> Σ inventory_record.delta` 那一项**不能当门槛**（v63 只做等量搬运，不修历史漂移）；三类差异键（`RESERVED_GT_STOCK` / `CRED_NO_INV` / `NEED_MISMATCH`）都带 `magnitude`，**存量差额可以留、但不许变大**（原有键数值变大同样算违规）——
跑之前先跑一遍同一条查询留基线，跑完只比较"差额有没有变大"。★ **已在 `aquaflow_test`（从 schema.sql 新建）用一个合成在途单验证**：加回 8→10、流水 8→10、凭据 1 条（站 1 / 预留 2）、双向差额 0 行，**二次执行 `待回填明细数 = 0` 且数值不变**。**✅ 已于 2026-09-26 在真实库执行**（先上代码、执行前 `mysqldump` 到 `backup/aquaflow_before_v63_20260926-075033.sql`，执行前先跑探针判定为**状态1 · 从未转换**）：输出 `待建凭据明细数 = 12（其中当初有扣减的 12 条 / 合计加回 15 桶）`、`newly_created_violations = 0`、`worsened_preexisting_diffs = 0`、`precommit_violations_must_be_zero = 0`，退出码 0；实物按 (站1,商品1)=+12 / (站1,商品3)=+1 / (站1,商品26)=+2 加回，活跃预留分布与之**逐项吻合**；**第二遍 `待建凭据明细数 = 0`、指纹逐项不变**；复探 **状态4-OK**。⚠️ 库存与流水本来就有 **2 行历史差额**（220/20、179/29），迁移前后**数值一模一样**（用备份还原到临时库比对基线）⇒ 等值搬运、没有新造差异。用例 `InventoryReservationIntegrationTest`（E1–E9）+ `InventoryBackfillIntegrationTest`（V03/V04/V06/V10）+ `InventoryReservationBarrierIntegrationTest`（屏障式并发 V01/V02/V05） |
| 49 | `migration_v64_v63_repair_for_already_migrated.sql` | **首版 v63 的补偿/升级（v64；给"已经跑过首版 v63"的库）**：结构与 v63 相同的表，但它修**数据**——脚本步骤 0–6：**⓪ 释放不该有活跃预留的单上的凭据**（分两类：**已完成(4) / 已取消(5)** 无条件释放 —— 这类行既不该存在、也不是"搬站"能修的；**已送达(3)** 则**先要"出库证据"**才释放，证据 = 该单有 `inventory_record` 的 `CONSUME` 流水且 `ref_id = order_id`，**或**该明细有一条**已出库(2)** 的凭据；**拿不到出库证据的在 DML 之前中止**（marker `__ABORT_V64_DELIVERED_ACTIVE_WITHOUT_SHIP_EVIDENCE__`，会打印明细清单 —— 不凭订单状态伪造出库、也不恢复实物）。释放 = `status=3` + `released_qty` 留痕，不动实物、不造库存。缺这一步就会**死路**：搬迁计划只覆盖在途单而门禁不带状态过滤 ⇒ 门禁失败、整笔回滚，而所有文档都指向 v64 —— 2026-09-25 核查 P0-1）；① 把**挂错站**的活跃凭据置为已释放（留痕）、并在**当前履约站**重建一条（形状与运行时 `transferForOrder` 一致；范围**收回在途 (1,2)** —— 已送达/终态单上的活跃凭据归 ⓪ 释放）；② 给**在途(1,2)** 里**没有活跃凭据**的明细补一条零预留凭据（**R1 的核心修复**：原来错误地含已送达(3) —— 3 是 `completeDelivery` 里 `shipForOrder` **先出库**、现金未收才停在 3、之后收款只做 3→4，给它补活跃凭据 = **把已经送出门的货又占住一次**；演练实测可用量 8 → 6，且后续收款不会清掉它）；③ 补齐 `need_qty`/`need_time` 快照；④ **补位**：把每个 (站,商品) 的闲货（实物 − Σ活跃预留）按 `need_time`（下单时间快照）先来先得补给有缺口的凭据（= 把运行时 `backfillReservations` 跑一遍）；⑤ 按活跃凭据重写**在途/已送达单**的 `order_item.deducted_qty` 镜像（已送达(3) 一律归 0、2-0 释放过的终态单也同步；其余历史行**刻意不动**）；⑥ **提交前不变量门禁**（七条：**新出现的差异键** `newly_created_violations` + **原有键数值变大** `worsened_preexisting_diffs` 相加才是 `precommit_violations_must_be_zero`；迁移前就存在的账实差异不拦、只打印，交对账 E11/E15/E16。第③项范围**收回 (1,2)**（不含已送达 3）、第⑦项扩到 **(3,4,5)**）。★ 另有坏需求快照的 **DML 之前阻断**（marker `__ABORT_V64_DIRTY_NEED_SNAPSHOT__`，与 v63 同一判据）。★ **它只增加、不减少任何预留量**（唯一"减少"是释放 3/4/5 上本就不该存在的凭据，其中状态 3 必须先拿出库证据）—— "实物不够"的库不会被它"修平"，那是存量差异，要人工决定补货还是协商取消。★ 全程在**一个事务**里、可重复执行；回滚靠执行前的 `mysqldump`（**不要**手工把已释放的旧凭据改回 `status=1`：会撞唯一键，且同一份货在新旧两站各被承诺一次）。★ 与 v63 的选择关系：**先跑只读探针定路径**，别按"表在不在"猜；唯一固定顺序是 **v64 排在 v63 之后**。**✅ 已于 2026-09-26 在真实库执行**（v63 之后、执行前 `mysqldump` 到 `backup/aquaflow_before_v62_20260926-075619.sql`；**先跑探针定路径**）：本库 v63 已把形态转换做完，v64 输出**全 0**（`plan_move_wrong_station=0 / released_on_terminal_orders=0 / dirty_need_snapshot=0 / preexisting_diffs_left_to_reconcile=0 / newly_created_violations=0`）、**退出码 0（空操作）**，复探仍为 **状态4-OK**。演练记录见 `docs/audit/history/handoff/2026-09-25-迁移路径收尾-回传包（给GPT）.md`（**最新路径表与哈希**）、`docs/audit/history/drill/2026-09-25-二次收口-迁移演练.md`、`docs/audit/history/drill/2026-09-25-v63-v64迁移演练.md`（后两份的 §7 操作卡已标注作废）。★ 汇总输出新增 `released_on_delivered_orders` 与 `worsened_preexisting_diffs`；自查新增 `still_active_on_finished_orders`（期望 0） |
| 50 | `migration_v65_reservation_need_snapshot.sql` | **预留凭据的"需求量快照"列（v65，二次验收 B2）**：给 `inventory_reservation` 加 `need_qty`（= 下单那一刻 `order_item.quantity`）与 `need_time`（= 下单那一刻 `orders.create_time`），并把已有行回填、收紧为 NOT NULL。★ **为什么必须有**：补位原来用普通 SELECT join `orders`/`order_item` 现读"需求量 + 下单时间"，而 REPEATABLE READ 下**当前读看得到刚提交的新凭据，普通读却看不到同一批提交里刚插入的订单明细** —— 新等待单被当成 need=0 静默跳过（有货不分给它，二次验收 B2 的反例）。修法就是让补位只读凭据行自己的快照列。★ **真相源不变**：仍是 `order_item.quantity` / `orders.create_time`（下单后不再变化），这两列是**只读副本**，写入点只有建凭据/换站重建（复制旧凭据），一致性由对账 **E15**（快照 ≠ 明细量）与 **E16**（挂在没有库存行的 (站,商品) 上，内连接看不见）校验。★ **执行方式**：DDL 隐式提交、无法包在一个事务里，所以顺序是"先加可空列 → 事务里回填（只写 NULL 行）→ 校验无 NULL 才收紧 NOT NULL"；中途失败的最坏中间态是"列已加、值为 NULL"，**不满足收紧条件就会跳过收紧并报出来**，直接重跑即可（幂等）。★ 回滚 = 先回代码再 `DROP COLUMN`。★ 与 v63 的关系：**新库不用单独跑它**（v63 建表时自带这两列）；只有"**跑过上一版 v63**"（那时建表还没有这两列）的表才需要 —— 注意"跑过 **v64** 却还缺这两列"**逻辑上不可能**（v64 自己第 0 步就要求列已存在，缺列直接中止）。**本库不需要跑**（2026-09-26 判定）：真实库走的是 v63 首次转换，而 **v63 的 `CREATE TABLE` 自带 `need_qty`/`need_time`**（探针 `need_snapshot_columns = 2`）⇒ 没有"跑过上一版 v63、缺列"这一态。★ 但脚本仍在本机临时库上验过**幂等**（`schema.sql` 建库后手动 DROP 两列 → 第一遍补列 exit 0 → 第二遍打印 `skip: 不满足收紧条件` exit 0），所以旧库真需要它时可以直接跑两遍。★ 与阻断预检的关系（2026-09-25）：`need_qty` 是补位的**分配依据**，一旦与真相源分叉，脚本**不会当场报错**（差异键还是原来那一个、旧门禁看不出来），只会按错的量分货、把错误预留放大 —— 所以 v63/v64 都把它做成 **DML 之前的阻断预检**（marker `__ABORT_V63_DIRTY_NEED_SNAPSHOT__` / `__ABORT_V64_DIRTY_NEED_SNAPSHOT__`），探针会打出 **状态6** 与一份带现成 UPDATE 语句的修复清单；改完重跑探针确认 `need_mismatch = 0` 再迁移 |
| 51 | `migration_v66_barrel_refund_paid.sql` | **退押金「实际交付」两列（v66，2026-09-27 产品拍板 5.a）**：给 `barrel_record` 加 `refund_paid_time`（押金**实际交付**给顾客的时间）与 `refund_paid_by`（把押金交到顾客手上的人 `staff.id`）。★ **要解决什么**：`doRefund` 把押金核销记全了（批次 FIFO、负流水、状态置 3），但**没有任何字段**记"钱什么时候真的交到顾客手上、经谁的手" —— `deposit_record.operator_id` 是**核销**那笔账的人、`handle_time` 是**审批**时间，两者都不等于交钱。于是「站长当场把 50 元给了顾客」与「桶收了、账上显示已退、钱还没给（等下次送水抵）」在系统里**完全同形**，而客户来问"押金退了吗"系统会答"已退"、对账也是平的（**账平 ≠ 钱到手**）。★ **为什么不复用 `operator_id`**：核销的人与交钱的人**可以是两个**（站长核销、配送员下次上门代交），复用会让两件事再也分不开。★ **纯加两个可空列**，无回填、无 UPDATE/DELETE：存量行全 NULL 是**事实**（升级前系统确实没记过交付），**不要**拿 `handle_time` 批量回填冒充交付时间。★ **语义收窄（产品原话「不现场给钱的不要退」）**：第 3 步 = 「押金已核销**并且**已经交到顾客手上」，两件事在**同一次点击**里完成 ⇒ `status = 3 且 refund_paid_time IS NULL` 是**不允许出现**的违规数据、要能查出来（脚本次查打印 `refunded_rows` 与 `refunded_without_delivery`，升级前退过的历史单**必然**落在后者 —— 那是历史欠账，不是错误）。★ 幂等（`information_schema` 预检 + `PREPARE`，重复执行打印 `skip: ... 已存在`）。★ 回滚 = 先回代码再 `DROP COLUMN`。**✅ 已在 `aquaflow_test` 执行并验证幂等（2026-09-27：第一遍 `paid_columns=2`、第二遍两个 skip、退出码 0）**；**✅ 已于 2026-09-28 在真实库 `aquaflow` 执行**（执行前 `mysqldump` 到 `backup/aquaflow_before_v66v67_20260928-115523.sql`，343 KB / 51 张表）：第一遍 `precheck=OK / paid_columns=2 / refunded_rows=53 / refunded_without_delivery=53`、退出码 0；第二遍**全 skip**（幂等复核）、退出码 0。★ `53 / 53` 是**预期内的历史欠账**（升级前系统从没记过交付时间），不是错误 —— 它从此变成一条可查的清单：站长端 `GET /api/barrels/refund-undelivered`（实测站1 **13 笔 / ¥700**），补登记走 `PUT /api/barrels/records/{id}/refund-paid` |
| 52 | `migration_v67_inter_station_settlement.sql` | **站间结算台账（v67）**：新增 `inter_station_settlement` 记录跨站订单结算人工动作；应结金额由订单与支付流水实时计算，避免换站/收款/取消时维护第二套金额真相。脚本只建表、幂等、不回写存量。**已在 `aquaflow_test` 与本地 `aquaflow` 执行并复核**；详细语义与产品选项见 `docs/design/31-站间结算算例-水票计价-决策件.md`。 |
| 53 | `migration_v68_order_customer_note.sql` | **客户订单备注与内部记录分离（v68）**：新增可空 `orders.customer_note`，下单时保存客户原始备注；`special_note` 继续承载配送与站长操作留痕。历史备注不回填，因为文本边界不可可靠判定；详情页对存在旧内部备注的历史单提示暂不可安全区分。仅新增一列，无存量数据修改。当前本地 `aquaflow` 已能查到该列（执行迁移复核时脚本返回已存在；初次探测缺列后出现并发变化，不能归因本次执行）。`aquaflow_test` 已从当前 `schema.sql` 重建，列已包含。 |
| 54 | `migration_v69_staff_bind_code.sql` | **员工绑定的「一次性绑定码」（v69，F-03③）**：新增表 `staff_bind_code`（站长签发 → 员工输码绑定）。★ **要解决什么**：`POST /api/auth/bind-staff` 是**免认证**端点，原凭据「姓名 + 手机号」是**公开信息**，却能**签发员工会话** —— 谁拿到某在职员工的这两项，就能在该员工还没绑微信的窗口期内把账号绑到自己微信上，随后读到本站订单与客户数据。2026-09-30 已做过两层缓解（失败文案统一消除姓名枚举 + 按来源 IP 限流），但**限流只能减慢、不能阻止**：凭据是公开信息时防线就不存在。★ **改成什么**：站长在员工管理里点「生成绑定码」→ 6 位数字码、**10 分钟有效、一次性**、一员工同时只有一个（生成前先清旧的未用码）→ 当面/电话交给员工 → 员工输码绑定。攻击面收敛到"拿到**实时**的那 6 位数"。★ **纯新增 1 张表**，无 UPDATE/DELETE 存量数据；幂等（`CREATE TABLE IF NOT EXISTS` + 预检）；`code` 上有唯一键，生成侧带撞码重试。★ 回滚 = 先回代码再 `DROP TABLE staff_bind_code;`。**✅ 已于 2026-09-30 在真实库 `aquaflow` 执行**（执行前 `mysqldump` 到 `backup/aquaflow_before_v69_20260930-122751.sql`，347,773 bytes）：执行前 52 张表、该表不存在；第一遍 `precheck=OK / table_ready=1 / column_count=9 / uk_code=1 / total_rows=0`、退出码 0；**第二遍输出完全相同（幂等复核）**、退出码 0。执行后 **52 → 53 张表**；表注释 `CHAR_LENGTH=49 / LENGTH=123`（字节 > 字符 ⇒ 中文 UTF-8 完好，未被控制台代码页写坏）。新库走 `schema.sql` 已含此表。决策与两种选择的差别见 `docs/design/16` §9.3。 |
| 55 | `migration_v70_ticket_consume_idempotency.sql` | **站长「手工扣票」的客户端幂等键（v70，台账 F-24）**：`ticket_record` 加可空列 `idempotency_key varchar(64)` + 唯一键 `uk_ticket_consume_idem(customer_id, idempotency_key)`。原因：`POST /api/tickets/consume`（`TicketAccountController.consume` → `TicketAccountServiceImpl.consumeTicket`）的 `orderId` **可选**，站长手工扣票时它是 NULL，而 `uk_ticket_consume(order_id, product_id, source)` 在 `order_id IS NULL` 时**零保护**（MySQL 唯一键中 NULL 互不冲突）⇒ 站长连点两次「扣 10 张」账户被扣 20 张、批次账被 FIFO 消耗两次，`catch (DuplicateKeyException)` 也只在 orderId 非空时才可能触发。**这与 v33（在线购票的无订单支付）是完全同形的坑**，故照抄其形态与判据：① 唯一键**必须带 `customer_id`** —— 只按 key 唯一会让客户端传别人的 key 取回别人的流水（跨客户泄露）；② 调用方 `idempotencyKey` **必传**（缺失/空白一律 code=1，走 `@NotBlank` + `@Valid`），服务端**先按 (customer_id, key) 命中即原样返回、不再扣一次**，并发两条靠唯一键拦下第二条（撞 1062 → 抛可读业务错误 → 整笔回滚，扣减与批次消耗一并撤销）。★ **对存量与订单内扣票零影响**：`idempotency_key` 为 NULL 时整行不参与唯一性判定，订单内扣票（`PaymentServiceImpl` 那条）仍传 NULL、幂等继续由 `uk_ticket_consume` 承担。★ **不碰调整单那条无订单扣票路径**（`adjustTicket` / source='人工调整扣减'，幂等由 `uk_ticket_adjustment` 承担）。★ 脚本骨架照 `migration_v67`（`SET @db := DATABASE();` 预检 + `information_schema` + `PREPARE`，不含 DDL 之外任何 DML）；纯新增 1 列 + 1 个唯一键、**不加外键**、不动任何存量数据；末尾自查期望 `column_ready=1 / uk_cols=2 / non_null_idempotency_rows=0 / legacy_uk_still_there=1`。★ 回滚 = **先回代码**再 `DROP INDEX uk_ticket_consume_idem, DROP COLUMN idempotency_key`。★ 调用方盘点：`miniapp-user` 与 `miniapp-delivery` **都没有调用这个端点**（只有 `archive/legacy-web-frontend` 的留档常量）⇒ 本次**无前端改动**。用例 `TicketConsumeIdempotencyIntegrationTest`（同键只扣一次 / 不同键各扣一次 / 缺键与空白键被拒 / 跨客户同键互不串 / 并发同键只扣一次）。**✅ 已在独立库 `aquaflow_test_f24`（从本 `schema.sql` 字节级重定向新建）验过两个方向**：① 形态已就绪的库上跑 → **两步全 skip、退出码 0**；② 手工 `DROP INDEX uk_ticket_consume_idem, DROP COLUMN idempotency_key` 造出"老库形态"后跑 → 第一遍真正加列 + 加唯一键（`column_ready=1 / uk_cols=2 / non_null_idempotency_rows=0`）、退出码 0，**第二遍全 skip、退出码 0**（幂等）。✅ **已于 2026-09-30 在真实库 `aquaflow` 执行**（执行前 `mysqldump` 到 `backup/aquaflow_before_v70_20260930-*.sql`，349,445 bytes）：执行前 `ticket_record` 25 行、该列不存在；第一遍退出码 0 且三项自查全过（`column_ready=1` / `uk_ticket_consume_idem` 两列 `customer_id → idempotency_key` / 存量 `non_null_idempotency_rows=0`、`ticket_record_rows=25`、旧键仍在=3）；**第二遍双 skip（幂等复核）**、退出码 0。执行后 25 行未变、表数仍 53（本迁移不建表）。|
| 56 | `migration_v71_independent_barrel_rights.sql` | 独立桶权益、订单/退还容量分配、消费组成退款、拒付与跨站交接凭据；只增表、不回填旧资产。部署、历史来源兼容及回退限制见文末 v71 节；本轮仅隔离库验证，未执行真实库。 |
| 57 | `migration_v72_ticket_purchase_intent.sql` | F-75 购票原请求摘要：仅增加 `payment_record.purchase_request_digest` 可空列，基线已吸收。**备份并核实目标后先增列，再部署引用本列的后端**；缺列/列长度不足时启动拒绝。摘要不含现价，历史不回填；存量凭据仅在原字段与可识别定价备注一致时重放，未知来源查原款核实。真实业务库未执行本增量；原购买摘要、同键重放及不同内容拒绝已有隔离 MySQL 幂等回归（准确版本见阶段交付 §8），不能据此宣称本迁移脚本已实际执行或重复执行已验。 |
| 58 | `migration_v73_ticket_purchase_fence.sql` | F-75 未建款购买编号的永久技术封锁凭据；仅增 `ticket_purchase_fence`，新库基线已吸收。建款与终结按同客户/实际支付编号在同一事务持锁，已有款不取消、不退款。先备份并核实目标，停止旧协议建款入口后安装适用 v72/v73 与一致新代码，再开放终结；同名不兼容结构拒启，不静默修补。`closed_time` 永久保留，不按时间清理。真实业务库迁移未执行；`TicketPurchaseFenceIntegrationTest` 的隔离 MySQL 封存/建款竞态回归已随 2026-10-04 阶段归档 CI 通过（准确提交及范围见阶段交付 §8），不能据此宣称本迁移脚本已在真实库执行或幂等性已实测。 |
| 59 | `migration_v74_order_barrel_purchase.sql` | 随单逐商品押金购买及原款退款凭据，分配增加未付数量和预计领取字段；不重写旧订单/资产。先停写、核实并备份，再安装增量结构与新代码；隔离测试库连续执行两次成功，真实库未迁移。部署与回退限制见文末 v74 节。 |
| 60 | `migration_v75_refund_feedback.sql` | 复用feedback追加退款关联说明；6个可空字段、作者/对象/请求键唯一索引及责任站索引，普通反馈保持原语义。不改历史说明/金额/状态；先备份并安装结构，再统一读取协议，最后开放新写入，结构缺失或防重索引不兼容时拒启。隔离库重复执行通过并恢复原结构/数据；**本地开发库 `aquaflow` 已于 2026-10-06 执行并通过启动验证**（Guard 放行），真实业务库未执行。已有新关联数据后不能继续使用旧通用并集查询或删关联字段，见 design/35 §9。 |
| 61 | `migration_v76_agreement_and_account_requests.sql` | 协议正文快照/分类型本人确认/本人资料请求三表，schema已吸收；不回填历史接受、不执行资料处理或注销。正式协议和请求受理默认关闭，先核准目标与备份、安装结构再上匹配代码；本轮独立合成库双执行、约束及真实HTTP/事务验证通过并精确恢复，真实业务库未执行。 |
| 62 | `migration_v77_exception_closeout.sql` | 拒付状态/追加审计与退款争议状态/追加审计四表，schema已吸收；不覆盖原判断、不免债、不收退款。缺状态按原事实解释，结构缺失由只读启动护栏拒启；安装须目标/备份确认。本轮独立合成库双执行及真实角色/并发事务通过并精确恢复，真实业务库未执行；发生新业务后不能回忽略撤销/解除/争议状态的旧代码或删新表。 |
| 63 | `migration_v78_customer_confirmation_relief.sql` | 退桶原提交快照/安排版本、变更审计及取消处理结果三旁表，schema已吸收；为存量detail补初始安排，重跑保留既有快照/版本/审计。本轮独立合成库双执行、存量夹具及实际HTTP/并发/守恒验证通过，已按本轮新备份恢复原始结构/数据；真实业务库未执行，不等同生产部署放行。 |
| 64 | `migration_v79_payroll_adjust_intent.sql` | 工资人工录入持久意图：可空64字区分大小写键、内容摘要及站级唯一键；旧键保留NULL，不改存量金额、不打款。schema已吸收；存量库先核精确目标/备份与停止旧录入，再安装一致代码。2026-10-08独立合成库实际双执行、字段/索引与旧金额NULL键保留已验；真实业务库未执行。 |
| 65 | `migration_v80_historical_asset_claim.sql` | C-13 历史资产认领不可变清单及核对终态；客户＋请求键／内容摘要、待核对或已通过的站级永久防重。schema 已吸收；只有旁表，未回填／搬真实资产，不造支付。独立新建合成库双执行成功，业务／护栏验证见健康度最新批次；真实库未执行。存量环境先核精确目标与可恢复备份，再安装结构和匹配代码，缺结构拒启；存在新申请后不删表或回退不认识申请的代码。 |
| 66 | `migration_v81_scoped_refusal_refund.sql` | C-03 商品/金额范围、不可变实退及原请求恢复凭据；保留旧整笔退款唯一性，新分次凭据与资产终态同事务。schema已吸收；存量库须先备份停写、装v81再装匹配代码，不能以旧版本处理已经发生的分次退款。 |
| 67 | `migration_v82_partial_station_aftercare.sql` | C-04 原消费实退逐笔责任方案/双方核对/付款方实际交付及不可变原键审计，不执行转款，不加到账确认。schema已吸收，旧库须先备份停写装结构，再换匹配代码；已有责任/实付不删表回退。 |
| 68 | `migration_v83_deposit_refund_original_time.sql` | C-08 可信原支付 UTC 时刻、未知退款原请求保全、实退 UTC 旁证；旧数据不回填时间。schema 已吸收，先安装结构再换匹配后端，未有可信原款仍待核，不启用真实渠道。 |
| 69 | `migration_v84_station_product_image.sql` | 补列既有编号：本站商品图片覆盖。先只读核查 `inventory.image_object_name_override`，按脚本前提选用；不改已有图片或复制资产。 |
| 70 | `migration_v85_station_pricing_confirmation.sql` | 每站每商品的成功定价确认标记；仅回填已有站级正价格覆盖或本站自定义价格的可证据记录，不改价格、押金、库存、上架或更新时间。先执行一次增量，再安装配套后端/员工端；可重复执行。真实库未执行。 |
| 71 | `migration_v86_historical_asset_claim_photo.sql` | 历史认领可选照片旁表；按客户与申请凭据关联，不改既有资产。新库 schema 已包含，存量库需先核对目标并安装增量，再启用配套功能；本次未执行真实库迁移。 |
| 72 | `migration_v87_inventory_cost_snapshots.sql` | 库存和出入库流水可空成本快照；当前启动守卫要求列存在。含非幂等 ALTER，仅对确认缺失列逐条执行，先核准目标并备份；未知历史成本保留 NULL，不重跑整套、不填 0。 |
| 73 | `migration_v88_dispatch_offer_version.sql` | 外派报价轮次版本；已有协议表先核对列定义并备份，缺列时安装。新后端有只读启动守卫；不改历史金额或自动接受报价。 |
| 74 | `migration_v89_case_handling_action.sql` | 非财务核实结案与顾客可见反馈回复的追加记录，先核目标与表定义、备份，再安装结构和配套后端，最后更新两端。既有财务/桶票记录不变，云端未执行。 |
| 75 | `migration_v90_ticket_service_payment.sql` | 水票服务费组合凭据、按批次票预留与一次配送费权益。先核目标并备份，安装增量结构后更新后端与两端；无历史实款改写或演示数据重导。 |
| 76 | `precheck_v91_ticket_exit_multiple_refunds.sql` + `migration_v91_ticket_exit_multiple_refunds.sql` + `verify_v91_ticket_exit_multiple_refunds.sql` | 同一原购票款允许多笔剩余票退出：先逐句执行只读预检，只有 `v91_precheck_result=GO` 才执行**单句 ALTER**（不含 session 变量/PREPARE），把 `ticket_exit_refund` 从 `original_payment_id` 单列主键改为自增 `id` 主键，增加非唯一原款索引、可空请求键及 `(original_payment_id, idempotency_key)` 唯一键；最后逐句执行只读核验并核对行数。**不改写任何历史退款金额/票数**；新后端按原款行锁累计数量与金额，累计不超过原款，最后一张补齐尾差。执行前必须停写、备份并记录行数；未知/部分迁移结构一律 STOP，不猜修。**本次未执行真实库或云端迁移。** |
| 77 | `migration_v92_barrel_delivery_allocation.sql` | 新增明确配送实收来源及原退还申请分配两表，无历史回填。核对目标、备份及现有结构后安装；隔离旧版本交接写流量，全部后端切换后再启用配套两端。详见本文 v92 说明；v91 与本迁移独立，互不依赖。 |
| 78 | `migration_v93_staff_sessions.sql` | 给员工登录会话增加可空唯一标识，旧凭据保留。核对目标、备份后先安装结构，再整体切换认证实例，之后才启用网页。旧实例登录会全量撤销凭据，切换期间避免混用。 |
| 79 | `migration_v94_01_station_delivery_hours.sql` + `migration_v94_02_order_delivery_deadline.sql` | 核对目标库和现有列、备份后，依次各执行一条 ALTER，再切换后端及两端。水站默认每天 08:00–20:00，营业中 60 分钟，打烊后从下次开门起 2 小时；历史订单的时限留空。新建库已含此结构。 |
| 80 | `migration_v95_product_image_library.sql` | 切换含 v95 的后端前建统一商品图库；初始选图清单兼容旧小程序。候选导入、两端资源与精确挂图见 [图库素材与数据交接](catalog-image-assets/README.md)。 |
| 81 | `migration_v96_station_delivery_minutes.sql` | 核实目标库的 v94 结构与现有列后执行一次。新站默认 08:00–17:00。已有营业时间和订单时限原样保留，历史整小时承诺在读取时换算为分钟。先迁移，再更新后端和两个小程序。 |
| 82 | `migration_v97_address_create_receipt.sql` | 给新增地址保留按客户隔离的请求回执。先建表再更新后端和顾客端。已有地址与旧客户端调用均兼容，无需回填。 |
| 83 | `migration_v98_station_product_promotion.sql` | 库存行新增本站促销价、展示名称和规格。先加列，再更新后端与双端。旧行默认不促销、使用商品库资料，无需回填，可重复执行。 |
| 84 | `migration_v99_station_retail_tiers.sql` | 增加本站按件数零售价档位。先升级结构，再更新后端和两端；存量直降仍按旧价，结束或换档后失效。 |
| 85 | `migration_v100_station_mix_promotion.sql` | 本站自选商品合计数量档位。零售与循环桶购票以商品类别区分。可重复，先迁移再发布。 |
| 86 | `migration_v101_ticket_group_items.sql` | 混款购票的逐款实付明细。每笔购票共用一条收款流水，按款出票并保留活动、档位、逐款实付和已退款。先建表，再切换全部收款、出票、退款和报表实例，最后开放活动。已产生混款原款时须保留可读取明细的后端。 |
| 87 | `migration_v102_trial_registered_account.sql` | 创建邀请码注册凭据表，可重复执行。仅在 `aquaflow_trial` 开启测试注册，先建表，再启用后端功能。 |

## 历史迁移演进（脚本已删除，结论保留）

> 以下迁移脚本**均已在开发库执行完毕**，产出已固化到当前 `schema.sql`。
> 为避免与现行基线混淆、避免有人误执行历史脚本，脚本本体已于 2026-09-11 删除，
> 此处保留其结论与架构约定。

### 1. V1 大迁移 —— `migration_v1_final.sql`（2026-08-24，241 行）

- 从旧结构（含 `factory` / `batch` / `risk_alert` / `water_type` / 旧 staff 字段）迁移到 V1 最终结构
- 删除废弃表：`batch_order`、`batch`、`risk_alert`、`station_payment_config`、`stock_transfer`、`factory`、`water_type`
- `water_type`（水类型）由 `product`（商品）替代
- **结论：水厂端在 DB 层的表（`factory`）于此删除**

### 2. 身份与绑定模型 —— `migration_v1_final_binding.sql`（2026-08-24，89 行）

- `station` 删除 `manager_name`：站长关系改由 `staff.role` + `staff.station_id` 表达
- `staff` 删除明文 `password`、`factory_id`
- **架构约定（至今有效）**：
  - `staff.station_id` = 当前归属水站，`NULL` = 未绑定
  - `staff_station_application` = 入站申请历史
  - 禁止字段：`staff.apply_station_id`、`staff.binding_status`、`station.manager_name`、`factory_id`、明文 `password`、`water_type`
  - 禁止角色：`FACTORY_ADMIN` / `factory` / `manager` / `customer.role`

### 3. 测试阶段整改 —— `migration_v2_consolidated_fixes.sql`（68 行）

- **A. 水厂端彻底删除**：`orders.factory_id` 全为 0/NULL、无真实数据、后端仅死字段、前端零引用 → 删列
- C.1 创建缺失的真功能表：`company_info`（企业客户资料）、`customer_notification`（客户通知）等
- **结论：水厂端在 DB 层的最后一处列（`orders.factory_id`）于此删除。至此 DB 层再无水厂痕迹。**

### 4. 双站模型 —— `migration_v16_orders_station_cleanup.sql`（41 行）

- 删除旧的 `orders.station_id`（全为 NULL），将 `owner_station_id` 改名为 `station_id`
- **架构约定（至今有效）**：
  - `orders.station_id` = **订单归属水站**（客户自选）
  - `orders.delivery_station_id` = **实际履约水站**（可被站长切换）
- 重建索引 `idx_orders_station`、`idx_orders_delivery_station`

### 5. 水厂运营平台（历史名词）—— `migration_factory_ops.sql`

- 背景：项目早期曾规划"水厂运营平台"。本脚本为其建表（`stock_transfer` 调拨表、`risk_alert` 风险预警表），
  并给 `orders` / `inventory` 加 `station_id`、给 `customer` 加 `role`
- **该平台从未实现**：后端无任何 factory 业务代码，无 `FACTORY_ADMIN` 角色（实际角色只有 `STATION_MANAGER` / `DELIVERY`）
- 所建两表已在「V1 大迁移」中被 DROP
- 脚本含 `DELETE FROM inventory`，**严禁在任何环境执行**
- 有效产出（`orders.station_id`、`inventory.station_id`）已固化到 `schema.sql`；脚本本体删除

### 6. JWT 认证 —— `migration_v4_jwt_auth.sql`

- 引入 `user_token` 表，支撑 JWT 双 Token 无感续期
- 脚本内曾插入 `FACTORY_ADMIN` 测试账号 —— **该角色从未实现**，属无效数据
- 产出已被 `schema.sql` 吸收；脚本本体删除

### 水厂端清理结论（2026-09-11 复核）

| 检查项 | 结果 |
|--------|------|
| 后端 Java 中的水厂 / factory 业务代码 | 0 处 |
| 小程序端水厂相关代码 | 0 处 |
| DB `factory` 表 | 0 个 |
| DB 全库 `factory_id` 列 | 0 个 |
| `FACTORY_ADMIN` 角色 | 不存在（`staff.role` 实际只有 STATION_MANAGER / DELIVERY） |

> `staff.role` 列注释中的 `FACTORY_ADMIN` 已于同日修正为 `角色：STATION_MANAGER/DELIVERY`。

---

## 已废弃的 Migration

以下历史 migration 已被 `schema.sql` 吸收，不再需要在新环境执行。
⚠️ **2026-09-18 起，下表 19 个脚本已从 `sql/` 顶层移入 `sql/archive/`** —— 它们与在用的迁移混在同一目录时，
"别执行它们"只能靠这段文字提醒；移走后变成目录结构事实（顶层只剩要跑的）。表格保留为**索引**（含每条的判定理由），
文件本体在 `sql/archive/`。

| 文件 | 状态 | 说明 |
|------|------|------|
| migration_full.sql | SUPERSEDED | 被 schema.sql 吸收 |
| migration_v2.sql | SUPERSEDED | 被 schema.sql 吸收 |
| migration_v3.sql | SUPERSEDED | 被 schema.sql 吸收 |
| migration_v5_audit_log.sql | SUPERSEDED | 被 schema.sql 吸收 |
| migration_v6_file_manage.sql | SUPERSEDED | 被 schema.sql 吸收 |
| migration_v7_water_type_image.sql | SUPERSEDED | 被 schema.sql 吸收 |
| migration_v8_stock_index.sql | SUPERSEDED | 被 schema.sql 吸收 |
| migration_v9_barrel_discrepancy.sql | SUPERSEDED | 被 schema.sql 吸收 |
| migration_v10_feedback.sql | SUPERSEDED | 被 schema.sql 吸收 |
| migration_v11_user_function_fixes.sql | SUPERSEDED | 被 schema.sql 吸收 |
| migration_p0_v12_payment_server_rules.sql | SUPERSEDED | 被 schema.sql 吸收 |
| migration_p0_v12b_barrel_type.sql | DUPLICATE | 与 v11 重复 |
| migration_p0_v12c_orders_snapshot_coords.sql | DUPLICATE | 与 v11 重复 |
| migration_p1_v13_barrel_asset_owed.sql | SUPERSEDED | 被 schema.sql 吸收 |
| migration_p5_6_station_asset_isolation.sql | SUPERSEDED | 被 schema.sql 吸收 (P5.6 资产站点隔离) |
| migration_p6_station_select.sql | SUPERSEDED | 被 schema.sql 吸收 (P6 客户选站) |
| barrel_record.sql | DUPLICATE | 与 migration_full.sql 重复 |
| order_template.sql | DUPLICATE | 与 migration_full.sql 重复 |
| fix_add_openid.sql | DUPLICATE | 与 add_openid.sql 重复 |

> 另：`schema_v1_final.sql`（24 张表）为 V1 大迁移的中间产物，同样已被 `schema.sql` 取代，
> 仅作历史参考，**不要用于初始化新环境**。


## 未列入迁移表的脚本（**不是必跑项**，逐条说明为什么）

> 本表的用途：让运维一眼分清「这个脚本是废弃的 / 一次性的 / 还是我漏跑了」。
> **老库升级只按上一节的必跑清单**；本节这些**默认都不跑**。
>
> **自己判断某个脚本要不要跑的判据**：看它改的表/列**在 `schema.sql` 里有没有**
> —— 有就说明当前基线已包含它（新库无需执行）；没有才需要单独评估。
> ```bash
> grep -n "列名或表名" schema.sql
> ```

### A. 文件头自述 `STATUS: SUPERSEDED BY schema.sql`（新环境无需执行）

| 文件 | 它原来做什么 |
|---|---|
| `add_delivery_person.sql` | 给 `batch` 加 `delivery_person_id`（该表与列均已在基线里） |
| `add_special_note.sql` | 给 `orders` 加 `special_note`（已在基线里） |

### B. 早期结构迁移：内容已被 `schema.sql` 吸收，**只对"基线之前就存在的老库"有意义**

| 文件 | 它原来做什么 |
|---|---|
| `migrate_missing_tables.sql` | 早期补建 `product` 等表 |
| `migration_fix_schema_alignment.sql` | 修 `barrel_record` / `ticket_account` / `address` 与 Mapper 对齐（**AGENTS §4 记录的那条"清单漏列"就是它**） |
| `migration_notification_barrel_return.sql` | 建 `customer_notification` + 补 `barrel_record` 退桶审批字段 |
| `migration_p20_barrel_owed.sql` | 建 `customer_barrel_owed`（**该表已停用**，欠桶现读 `customer_barrel_over`） |
| `migration_v1_alignment.sql` / `migration_v1_converge_inventory.sql` / `migration_v1_cos_converge.sql` | V1 收敛三件套（对齐增量 / `water_type_id`→`product_id` / 文件存储统一） |
| `migration_v13_remove_customer_binding.sql` | 移除"客户永久绑定水站"（改成按 `(customer_id, station_id)` 隔离） |
| `migration_v14_add_order_amounts.sql` | 补 `orders` 金额列（`total_amount` / `water_amount` / `deposit_amount`） |
| `migration_v15_order_item_water_type.sql` | 给 `order_item` 加 `water_type_id` |
| `migration_v18_offline_payment.sql` | 线下支付权限（站级总开关 + 客户×水站授权） |
| `migration_v19_fix_barrel_asset_backfill.sql` | 补录历史已完成订单的桶资产（当时只把配送中标 DELIVERED、没转资产） |
| `migration_v20_address_region.sql` | 地址省市区拆分 |

### C. 一次性数据校准 / 收尾：**只对当年那个库有意义，换库不要跑**

| 文件 | 它当时修什么 |
|---|---|
| `migration_aq_bucket_right_v2_fix_p0_customer1.sql` | P0 校准：**顾客 1** 押金穿底（以付款凭证为准）—— 写死了具体客户，换库跑没有意义 |
| `migration_aq_bucket_right_v3_reconcile_v2.sql` | 为「物理桶守恒」对账 E5 补流水落库所需字段 |
| `migration_aq_bucket_right_v4_e5_baseline.sql` | E5 的**迁移基线**（2026-09-11 之前的配送从没写过 `barrel_record`） |
| `cleanup_ticket_account_orphan_uk.sql` | 隔离收尾：清 `ticket_account` 的孤儿唯一键 `uk_customer_water` |

> ⚠️ **`grep` 覆盖率由门禁兜住**：`scripts/check-sql-catalog.js` 要求 `sql/*.sql` 的每个文件都在本文件中被点名
> —— 将来新增迁移却忘了登记，**门禁会红**（而不是等运维在升级时才发现"不知道这个要不要跑"）。
## 严禁在生产环境执行的 SQL

| 文件 | 原因 |
|------|------|
| reset_data.sql | 包含 `TRUNCATE` 多张表，会清空所有数据 |
| reconcile_order_814.sql | 一次性数据修复脚本 |
| archive/init_delivery.sql | 测试数据脚本（已归档，且不可执行） |
| archive/seed_test_user_86.sql | 测试用户数据（已归档，且不可执行） |
| archive/seed_full_data.sql | 全量测试数据，含明文密码（已归档，且不可执行） |
| seed_dev_account.sql | 已过期，不可用于当前基线；另含按客户删除多表数据，生产严禁执行 |
| seed_new_user_83.sql | 测试用户数据 |
| clear_data.sql | **分批 `DELETE` 清空所有业务表数据**（表结构不动、自增重置）—— 比 `reset_data.sql` 更「安静」，但效果同样是全库清空 |
| reset_passwords.sql | 把**所有员工密码**重置为 `123456`（清空 `password_hash` 交给 `PasswordInitializer` 重发）—— **仍严禁在生产执行**，且后果自 2026-09-29 起变了：`PasswordInitializer` 已带 `@Profile("!prod")`（关雷记录见 `config/PasswordInitializer.java` 与 `docs/design/16` §9.3），生产**不再重发任何默认口令**，清空 = 员工全部失去密码登录；在本地/测试库执行则是把账号交给任何知道这六个数字的人 |

## v74：随单押金与组成原款凭据（2026-10-03）

文件 `migration_v74_order_barrel_purchase.sql`，基线已吸收。新增 `order_barrel_purchase`、`order_barrel_refund`；在 `barrel_right_reservation` 增加默认零的 `pending_qty`、`pending_pickup_qty`。不删表、列、数据，不回填旧订单或伪造收款，既有独立购买路径保留。

升级存量 v71–v73 库：先核实目标、停写并 `mysqldump` 备份，再安装本增量结构与一致的新代码，核对结构后恢复写入。新代码启用模型时要求 v74 完整结构，缺失即拒启；不能用关闭模型的方式让已有新业务回旧路径。新库只安装当前 `schema.sql`，不用重复导入全库基线到存量库。

已在本任务自建隔离库 `aquaflow_test_codex_combined_20261003` 验证：用修改前基线安装、备份 `before-v74.sql` 后连续执行两次本迁移，均成功；未执行真实业务库。随单收款、退还、取消的回归证据位于 `.gradlehome/codex-combined-deposit-20261003/`。发生新业务后回退须保留原款、权益、分配与申请凭据，不能直接回旧代码或删新表。

2026-10-04 补验仅在本任务新建专用库：从准确 v71–v73 本地基准升级，本迁移执行两次后指纹相同；升级前及当前资产备份分别恢复到独立新库，逐表结构和逐行内容一致。同 v74 归档包与新包的只读业务及永久封存兼容也已实际验证，真实业务库仍未迁移，安全生产回退未获批准。范围和限制见 `docs/audit/2026-10-04-本地阶段交付.md` §9.3。

## v71：独立桶权益及业务交接凭据（2026-10-01）

文件 `migration_v71_independent_barrel_rights.sql`，新库已吸收到 `schema.sql`。只 CREATE TABLE IF NOT EXISTS 新凭据表，不删旧表/列、不重写历史订单或客户资产，不执行历史回填。表字段以脚本为准，不能重复把 schema.sql 全库导入真实存量库。新订单/退还以保留终态的分配/申请凭据识别版本；历史订单延续旧规则。

部署顺序：先暂设 `INDEPENDENT_BARREL_RIGHTS_ENABLED=false`，部署兼容新旧来源的后端；备份真实业务库并核对原款、桶批次、暂存/欠桶、历史待配送/待退款、已结清站间款；执行适用的 v71 增量脚本；使用现行双路径版本时，须在启用前继续安装适用的 v72/v73 及 v74 结构（详见上方 v74 节），核对所有凭据结构；完成营业切换核对后启用开关及两端新入口。结构未安装完整而开关开启时后端拒绝启动，防止在半安装结构上经营。建议先清结历史活动流程。

回退限制：未产生新业务时可关闭切换开关并保留表；一旦存在预付未领容量、新申请、外派协议或返还债务，不能直接回退旧代码、DROP 新表，或按旧“权益=已拿桶”解释资产。开关是部署及首次启用的控制，不是经营中的暂停按钮；关闭后新建订单仍会按旧模型处理，不能用于已有新资产客户继续营业。产生新业务后保持新模型开启，在兼容版本完成收口；需要停业时关闭业务入口，不能以关闭模型开关替代。恢复经营前按来源核实，不能靠自动重发首次资格修账。

默认未付预留 15 分钟（可由 `aquaflow.barrel.unpaid-timeout-minutes` 配置）；仅持有新桶权益分配凭据、没有活跃付款请求的未付桶装水订单超时取消。其他未付订单仍使用现有人工取消，不承诺自动过期。未知支付由站长核实；已付等待订单不自动取消。审批/退款超时只待办不伪造退款完成。真实微信渠道未接入，模拟模式只准本地联调。

验证只在独立 `aquaflow_test_business20261001b`、`aquaflow_test_business20261001c` 执行，本轮没有应用真实业务库迁移。两库均完成基线安装和 v71 重复执行；实际回归记录见 design/16 §11.6。

## v77：拒付纠错与退款争议结案（2026-10-08）

新增 `customer_refusal_resolution/customer_refusal_action/refund_dispute/refund_dispute_action`，DDL与当前schema逐表一致；CREATE IF NOT EXISTS不等于能修正不兼容的旧结构，启动护栏必须另核字段/默认值/二进制幂等键/完整唯一索引/主键/自增审计ID/InnoDB。保留原拒付和实际退款事实，不回填历史撤销，不自动收退款或改变财务、桶票与库存。

存量库在明确精确目标并备份后，按清单装v76/v77和一致应用；新库只装当前基线。注销前检查已读取异常状态，不应以资料请求默认关闭为由遗漏v77。跨站资产解除只认资产站，原债权站纠错不解其他有效案；争议结案可重提，仅沟通状态。安装和回滚需保留新增业务审计，不直接删表或回不认识新状态的旧代码。详见 [拒付规格](../../docs/design/拒付复核与恢复-安全实施建议.md)、[退款规格§9](../../docs/design/35-退押金实际交付-决策件.md#9-退款异议与后补说明的反馈复用2026-10-05)。

v76/v77尚未执行：双执行、结构护栏和合成事务/数据守恒待统一验证，恢复必须核本次运行前备份与恢复指纹。客户减负任务已写入v78草稿并在清单登记；冻结交接后再合并schema及验证存量快照/并发，当前登记不作为已验证迁移。本节不授权连接业务库、执行生产SQL或启用正式协议/受理。

## 2026-10-08 全体冻结的v78合入

v78三张CREATE TABLE已与迁移逐字合入schema；原提交快照INSERT SELECT仅用于增量旧库，不放进空基线。清单v76→v77→v78按实际文件顺序保留，客户减负作者已冻结。当前只合入DDL，迁移重复执行、结构护栏、存量快照及真实并发尚未运行；先核独占安全合成库身份和本次备份后验证，结束精确恢复本次结构/数据，不能沿用旧空库回执或声称生产已迁移。

## 2026-10-08 本地统一验收完成

上文v77/v78“未执行、未运行”为冻结准备时点；当前本轮三迁移已仅在 `127.0.0.1:3306/aquaflow_test_assetsecurity_20261008` 各执行两次，确认v78补齐原提交且保留既有版本和审计，真实HTTP/MySQL/角色/并发及稳定最终源码全量通过。10:36 UTC最终恢复本轮新备份的原始67表/0行，dump摘要一致、目标无占用、全局设置未改。详见 [统一验收回执](../../docs/audit/2026-10-08-v76-v78-统一验收.md)。真实业务库未迁移；正式协议、资料受理及真实配置未启用。本节不授权生产执行，也不支持有新业务后直接删表或回旧代码。

## v81：本案商品/金额冻结与实际分次退款（2026-10-21）

`migration_v81_scoped_refusal_refund.sql` 新增本案范围和实退旁表、案件审计快照；原退款凭据增加可空分次编号及生成列。旧不带分次编号的购买/退还唯一键仍有效，带编号的每个原购买/退还/实退组合也唯一；不删旧流水、不回填或猜测历史实退。不改债务、赊账开关或线上支付能力。

存量环境：核准目标及可恢复备份 → 停止旧退款/案件写入 → 核对既有增量（含v80） → 安装v81 → 安装同一候选后端，核对结构护栏和退款资格能力 → 更新同候选双端 → 恢复办理。新库只用当前schema；不要向存量库重复导入全库基线。旧双端不声明`scopedRefunds=true`时，部分退款资格不可用，不能先提示交部分款再走旧整笔命令。核心登录、选站和商品不因新端缺少范围能力而写入新业务。

争议12、原申请50的示例：本次实际交38，账户减38，原申请保留12待退及原桶权益占用；原键可查/重放同一凭据，不能换键多退。核清解冻仅改本案与审计，不顺便出钱；其后实退12才一次性结束原申请及桶权益。受理、网络未知、部分实退都不是整笔已退款。历史缺原单/来源/固定金额保持待核，不猜原渠道、金额或扩大到已证明无关商品。

一旦新实退已发生，**禁止直接回退不认识分次凭据的旧后端**；原始账、凭据和剩余责任必须保留。故障应暂停相关写入，按当前结构修复前进，或在确认所有外部实际交款已对齐后按完整备份与业务回溯计划处理，不能删新表假装回退完成。这里没有执行真实库迁移、真实退款或微信部署。

## v82：部分售后按实际责任分担（2026-10-21）

新增`station_aftercare`与`station_aftercare_action`，只记录原消费实退凭据的责任方案、对方核对及实际付款方的交付登记；原结清、原付款、客户退款/资产均不重写。明确0分担合法；缺金额不等于0。方案逐笔合计受该笔真实消费实退金额约束，改方案须原版本与新键，核定后不可覆盖。原键与原版本/金额/说明绑定，状态改变后仍可恢复原回执。无收款方到账确认、强制凭证上传或资金审核，不调用真实转账。

新库只用当前schema；存量先核准目标与可恢复备份，停止相关责任/退款写入，核齐既有增量（含v81），装v82，再换同候选后端和员工端。结构护栏缺字段/金额类型/完整唯一键或区分大小写键时拒启。客户包只随统一候选交接，本批不改客户源码；旧员工端不具新入口，但不会执行新责任命令。

未进入逐笔责任协商的原整单取消/全退继续既有返还规则。已进入本流程后，后续实退继续逐笔核对，未分担部分明确待协商，不能再自动叠加整单追收；原结清冲销后仍从站间台账的待处理售后订单或按原订单编号查询进入。这里不替两站确定责任比例、最终协调者或期限；客户原实退已独立留存，不因内部待协商变成功或消失。现仅真实现金/已完成线上退款的消费实退凭据可成为金额依据，水票回补不伪造现金，缺原款/未完成/受理均待核。真实线上渠道仍关闭。

已产生责任核定或实付后，不能直接回退不认识旁表的旧后端：它可能再次整单追收且丢失新责任入口。暂停相关写入、保留原审计和实付记录修复前进；不要删除新表当作回退。真实数据库、微信和生产未执行本增量或部署。


## v83：原支付时间与超期线下实退（2026-10-21）

`migration_v83_deposit_refund_original_time.sql` 新建 `payment_original_success`、`payment_original_refund_hold`，并为原 `barrel_return_payout` 增加可空 UTC 秒/纳秒。旧记录原字段及时间保持原样，新字段 NULL；不按订单创建、资产认领或换桶时间猜测原支付时间。可信证据只允许未来服务端已验签并匹配的支付成功适配器写入，当前没有 HTTP 补录、商户解析或真实交易入口。

原支付成功后365天内优先原渠道；严格超过365天且核对原归属/实付/剩余额度后，可由资产站在退桶交接后沿原页面登记实际现金退款。未知原请求先持久保全原键/原交易/原额及查询计划；同原款存在未知结果时禁止再付现金，不按时间自动清除。未来真实渠道接线必须把已验证终态与实际退款凭据同事务收口；本批没有人工清除入口。缺真实时间、跨微信收款责任站、优惠实付口径不明或余额冲突均保留待核，不猜政策。其他独立且已核实原款可部分办理，待退不消失。

存量升级只做一轮：核准精确目标与可恢复备份、停止相关写入 → 核齐既有增量（含v80）→ v81 → v82 → v83 → 同候选后端/结构护栏与能力检查 → 同候选双端 → 恢复办理。新库只导入当前schema，不把schema全库覆盖存量。公共三SKU seed另按可选目录节确认六项经营初值后执行，不覆盖已有/本站价格库存，未执行不能声称真实库已有数据。已有实退/原请求/责任记录后保留旁表，不能退回不认识这些凭据的旧版本。

独立合成库v83双执行dump一致，旧合成实退记录字段未变且UTC仍NULL；增量与全新schema的相关字段/索引一致。结束恢复原备份逐字节一致、触发器/其他连接均0并停容器。真实库、微信和真实支付均未操作。

## v84 本站商品图片覆盖（2026-10-25）

已有库须先执行 `migration_v84_station_product_image.sql`，再更新后端和员工端。该脚本幂等新增 inventory 图片覆盖列，不修改公共商品、不重写已有数据。新建库的 schema.sql 已包含此列。NULL 回落商品原图，空串恢复请求在服务端归一化为 NULL。此轮交付未执行真实库迁移。

若数据库控制台把脚本分句到不同会话，导致 `PREPARE` 报 near NULL，不要反复执行整段脚本。先在目标库同一会话确认：

```sql
SELECT DATABASE() AS target_database;
SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLUMN_COMMENT
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'inventory'
  AND COLUMN_NAME = 'image_object_name_override';
```

确认当前库名正确后，若查询已有该列且定义为 `VARCHAR(512)`、可空、默认 `NULL`，无需再迁移；若没有该列，在同一目标库单独执行下面这一条，再重复上面的列查询核对：

```sql
ALTER TABLE inventory ADD COLUMN image_object_name_override VARCHAR(512) DEFAULT NULL COMMENT '本站商品图覆盖，NULL使用商品原图';
```

这是 v84 的手动等价路径，不要在列已存在时再次执行 `ALTER`。若列已存在但类型、可空性、默认值或注释不符，先停止并核实库结构；本说明不代表本轮已检查或修改生产数据库。

## v85 本站定价确认（2026-10-27）

存量库需要先执行一次 `migration_v85_station_pricing_confirmation.sql`，再更换匹配后端和员工端；新库使用已包含该字段的 `schema.sql`。此轮未对 aquaflow_trial 或其他真实业务库执行 DDL。

`inventory.pricing_confirmed` 是每站每商品的一位标记。公共商品的选用/库存操作不会确认；站长成功保存本站商品设置后在同一事务写 1，包含明确接受当前默认价和 0 押金的场景。价格继续通过原唯一计价入口计算，留空仍省略请求字段、0 仍恢复商品默认值；该标记不改变业务金额。图片或其他同事务错误会一起回滚，失败请求不写确认。

历史记录只有站级正售价/押金覆盖、或本身属于本站且有有效自定义价格时回填 1。只有库存行、上架状态或公共参考价不能证明本站确认，保持 0，第一次重新成功保存后再隐藏参考提示。回填不会猜测历史确认时刻，采用布尔标记并保留原更新时间。重复执行保持已有确认和全部业务字段。迁移不会使全局价格等同于本站已保存价。


## v87 可选入库成本快照

`migration_v87_inventory_cost_snapshots.sql` 添加 `inventory.cost_amount`（当前实物总成本池）与 `inventory_record.cost_amount`（变动成本快照）两个可空 `DECIMAL(18,2)` 列。先正常备份并只读核对目标库与列定义，仅缺列时单独执行对应 `ALTER`，两列均已符合定义时跳过；已有列定义不符则停止核实。脚本不含 `SET/PREPARE`，不能当成可重复整份连跑的迁移。历史不回填，明确 0 与未知 `NULL` 区分。

先迁移再安装配套后台；`InventoryCostSchemaGuard` 启动时只读校验两列，不自动 DDL。未安装或定义不符会拒绝启动，所以仅替换 JAR 不能完成升级。旧的当前单价仅留存兼容，报表不再用它补写历史。入库成本选填，不新增独立必填设置；期间成本不完整时仅展示收入。合成库验证不代表云库已迁移，本轮未对业务库执行 SQL。

## v88 外派报价确认版本

`migration_v88_dispatch_offer_version.sql` 增加 `dispatch_agreement.offer_version BIGINT NOT NULL DEFAULT 1`。已有协议金额、状态和原接受凭据不回算；旧记录获得初始版本1。
先运行 `deployment/limited-trial/schema-preflight-v88-readonly.sql` 核对真实目标与列定义并完成备份。缺列才执行本增量；已有列仅在定义完全符合时跳过，定义冲突停止核实，不靠重复执行修正。
新库 schema 已含此列。配套新后端在已有协议表却缺失/不符列定义时拒绝启动，不会自动DDL。
先完成结构准备，再确认全部配套后端实例和流量已切换，最后更新两端；不要以旧后端能忽略新列推断旧/新写实例混部已安全验收。
本轮只在已备份的专用本机合成库验证，不代表目标云库已迁移、服务已部署或真实业务已验收。

## v89 非财务办理记录

`migration_v89_case_handling_action.sql` 仅新建追加式处理记录表 case_handling_action，不改现有反馈、订单、钱、桶或水票。已有库须先核对实际目标并保留可恢复备份，执行 `deployment/limited-trial/schema-preflight-v89-readonly.sql`。表不存在才运行本增量；表已存在时核对列、InnoDB、两个唯一索引，结构不同停止核查，不能通过重跑CREATE假称修复。

先准备结构，再将配套后端全部实例更新，最后更新顾客/员工两端。缺表时新办理接口明确拒绝；旧后端无新路径，小程序不假成功。创建表不会修改原反馈或将异常自动结案。多个已有关系站各有自己的回复及结案记录，客户本人可查看各站回复；站长不能借匿名反馈获取客户身份。本轮未执行云端迁移或发布。

- 水票服务费v90只读预检：`precheck_v90_ticket_service_payment.sql`；核对目标、v89表、现有v90结构和活跃原款唯一键后，执行`migration_v90_ticket_service_payment.sql`（仅四张新表，无清库/演示导入），再执行`verify_v90_ticket_service_payment.sql`，要求安装4表、异常分项/hold为0。完成后才更新后端，再更新两端；未在云库执行。

- 若SQL控制台一次只执行一条语句，v90使用以下四个单条文件，按顺序逐个执行：`migration_v90_01_order_ticket_payment.sql`、`migration_v90_02_order_ticket_hold.sql`、`migration_v90_03_ticket_delivery_offer.sql`、`migration_v90_04_ticket_delivery_benefit.sql`。它们与上面的v90主迁移完全相同，只需选择一种执行方式；之后统一运行只读核验文件。

## v91 剩余水票多次退出

`ticket_exit_refund` 从「原款单行主键」改成「自增 id 主键 + 原款非唯一索引 + 可空请求键 + `(original_payment_id, idempotency_key)` 唯一键」。同一原购票款在部分退出、售后回补后再退出时不再被旧凭据挡住；新后端在原款行锁内累计数量与金额，累计不超过原款，最后一张补齐尾差。历史退款行不改写，`idempotency_key` 保持 `NULL`。

**执行顺序（DMC 可逐句执行，禁止跨句 session 变量/PREPARE）：**

1. 核对目标库：`SELECT DATABASE();`
2. 逐句执行 `precheck_v91_ticket_exit_multiple_refunds.sql`，确认 `v91_precheck_result` 为 `GO: exact v90 old structure...`。预检要求 `refund_payment_id` 是**单列**唯一索引，并核对列数、`non_unique`、`sub_part`、`index_type`、排序方向；复合唯一、前缀或属性不符一律 STOP。
3. 停止旧后端及所有写入 `ticket_exit_refund` / 退票凭据的进程；完成可恢复备份（例如 `mysqldump`），并记录预检输出的 `existing_rows`。
4. 仅在精确旧结构成立时，执行 `migration_v91_ticket_exit_multiple_refunds.sql` 中**唯一一条 ALTER**。
5. 逐句执行 `verify_v91_ticket_exit_multiple_refunds.sql`：
   - `v91_verify_result` 必须为 `GO: v91 structure verified...`；
   - `rows_after` 必须等于预检记录的 `existing_rows`；
   - 核对列类型、nullable、auto_increment、主键、唯一索引列序及 `idempotency_key` 的 `ascii/ascii_bin`。
6. 结构核验通过后，再部署匹配后端。旧后端不认识 `idempotency_key`，新后端在缺列时会报 SQL 错误；迁移后不得新旧后端混跑剩余票退出路径。

**停止条件：** 任何 `STOP`、缺表、列/索引与诊断不一致、未知或部分迁移结构，都必须停下人工核实；不得猜修、不得直接跑 ALTER、不得重写历史数据。新库 `schema.sql` 已含新结构。本轮未对真实业务库或云库执行。

## v92 随单实收与原退还申请关联

`migration_v92_barrel_delivery_allocation.sql` 仅新增两张凭据表：`barrel_delivery_receipt` 标记新配送流水确有逐商品实收输入，`barrel_return_delivery_allocation` 记录工作人员将其中确定数量用于哪张原退还申请。申请唯一，来源累计分配量在订单锁内校验；不会再次减少实物，不改变原退款 hold、金额或渠道。v91 与本迁移独立，互不依赖。

执行前核对实际目标与可恢复备份；两表不存在才安装，已存在时核对列类型、长度、非空、时间默认值、InnoDB 和索引定义，结构不符应停止核实。特别是 `input_kind` 应为 `VARCHAR(32)`，两表 `create_time` 均应为 `DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP`；正常 INSERT 不显式填写时间，不能把缺默认值或固定历史时间的同类型字段视为就绪。可用 `precheck_v92_barrel_delivery_allocation.sql` 只读检查。新库 `schema.sql` 已含两表，重复 CREATE 不会修正不符的旧定义；启动守卫只核查而不自动迁移。

上线顺序：先准备并核实 v92 结构，再停止或隔离旧版本相关写流量；确认所有配送/交接写实例及其路由均已切换到配套后端，最后开放流量并更新配套两端。不能用“表已创建”替代写实例切换：早期旧版交接仍会直接减少实物，旧版配送也不产生新来源标记。发生 v92 关联业务后，不可简单回滚旧 JAR 继续写；应先停相关写入、保留新表及全部关联凭据，核对兼容恢复方案。此处仅为发布要求，本轮没有执行云端迁移、切流或部署。

历史配送流水不回填“精确输入”凭据：多商品旧总量曾按比例分摊，不能据此自动认定现场逐商品事实。旧流水缺证据时原申请与原批次保留，界面提供关联订单和客户桶流水的核实入口；不得把同一批已经入账的桶改成到店再登记。此轮只在全新断网临时测试库执行，未迁移云库或部署。
