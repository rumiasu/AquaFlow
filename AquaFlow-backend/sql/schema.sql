-- ============================================================
-- AquaFlow 数据库结构基线（初始化用）
--
-- 生成时间：2026-09-11（2026-09-12 校正漂移，2026-09-15 清理废弃对象）
-- 来源：从开发环境实际数据库导出（37 张业务表，无视图）
--
-- 说明：
--   1. 本文件是当前库结构的唯一基线，已包含桶权益模型相关表
--      （customer_barrel_lot / customer_barrel_over / barrel_record_lot /
--        order_transfer 等），旧版本基线缺失这些表，请勿再使用。
--   2. 全部使用 CREATE TABLE IF NOT EXISTS，重复执行不会覆盖或清空已有表。
--      ⚠️ 因此本文件**只能用于新建空库**：对已存在的表，改列/删列不会生效，
--      结构性变更必须另写幂等迁移脚本（见 sql/README.md）。
--   3. 不含备份表（bak_* / *_bak_*）与任何测试数据。
--   4. 水厂端已彻底移除：无 factory 表、无各表 factory_id 列、无 FACTORY_ADMIN 角色。
--      演进过程见 sql/README.md「历史迁移演进」。
--   5. [2026-09-12 已归档] 旧欠桶台账 customer_owed_barrel 已从基线中移除：
--      该表 0 行、全仓零读写，已由 migration_v25 备份并改名为 bak_v25_customer_owed_barrel_retired。
--      欠桶一律读 customer_barrel_over（按 customer×station×product，over>0 为欠桶、<0 为水站暂存）。
--   6. [2026-09-12 校正] 与真实库逐列比对后修掉三处漂移：
--      · station.offline_payment_enabled —— 真实库已 DROP（v22 已执行），本文件此前仍保留 → 已删。
--        货到付款的唯一控制点是 customer_station_config.offline_payment_enabled（站长按客户开通）。
--      · orders 的 payment_method / address_snapshot_lat / address_snapshot_lng /
--        delivery_station_id 四列注释是**导出时编码坏掉的乱码**（真实库里同样是乱码）→ 已按代码语义重写。
--      · orders.status / payment_status 注释停在旧口径（"3已完成"、无 4/5）→ 已补齐。
--   7. [2026-09-12 补索引] deposit_record 增加 idx_deposit_record_order(related_order_id, type)：
--      它是"按订单查押金流水"的唯一条件，而 applyDepositOnPaid（每次支付成功都调）与
--      refundOrder 都走它做幂等/释放判定，原来没有索引（migration_v26 已在真实库执行）。
--   8. [2026-09-15 清理] 移出两个非业务对象，本文件与真实库从此一致（均为 37 张表、0 视图）：
--      · 表 migration_diff_bucket_right —— 桶权益迁移期的一次性人工核对登记表，
--        由 migration_aq_bucket_right_v1_backfill.sql 建、全仓 0 处代码引用、迁移早已完成。
--      · 视图 v_station_exception_stats —— 近 30 天桶异常统计，同为 0 引用的人工查看产物。
--      两者此前只存在于基线与真实库、不参与运行，删除不影响任何读写路径。
--   9. [2026-09-18 加列] orders 补 `settle_station_id`（结算站，v47，见
--      sql/migration_v47_order_settle_station.sql）：
--      "这单营收归谁"此前**没有一列表达**，每个查询各自推导 —— 看板/客户画像按
--      coalesce(delivery_station_id, station_id)、毛利表与应收账款却按 station_id，
--      同一笔钱在两张报表里归两个站。语义：水费 + 配送费 + 楼层费归结算站；
--      **押金 / 水票 / 桶权益仍按 station_id（归属站）**。
--      读一律 `coalesce(settle_station_id, delivery_station_id, station_id)`（防御性回退，
--      正常路径必须写本列）。⚠️ 本文件只建空表：已存在的库改列不生效，必须另跑 v47 迁移。
--
-- 初始化：mysql -u root -p aquaflow < sql/schema.sql
-- ============================================================

SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

CREATE TABLE IF NOT EXISTS `address` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT '主键',
  `customer_id` int DEFAULT NULL COMMENT '关联客户ID',
  `name` varchar(50) DEFAULT NULL,
  `phone` varchar(20) DEFAULT NULL,
  `province` varchar(50) DEFAULT NULL COMMENT '省',
  `city` varchar(50) DEFAULT NULL COMMENT '市',
  `district` varchar(50) DEFAULT NULL COMMENT '区/县',
  `is_default` tinyint DEFAULT '0',
  `label` varchar(50) DEFAULT NULL COMMENT '标签(家/公司/父母等)',
  `detail` varchar(255) NOT NULL COMMENT '详细地址',
  `lat` decimal(10,6) DEFAULT NULL COMMENT '纬度(地图解析后存)',
  `lng` decimal(10,6) DEFAULT NULL COMMENT '经度(地图解析后存)',
  `floor` int DEFAULT NULL COMMENT '楼层（楼层费依据；NULL=未填，不收楼层费只提示）',
  `has_elevator` tinyint DEFAULT NULL COMMENT '有无电梯: NULL=未确认(不收楼层费) 0=无电梯 1=有电梯。⚠️ NULL 与 0 必须区分',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='地址表';
CREATE TABLE IF NOT EXISTS address_create_receipt (
  customer_id BIGINT NOT NULL,
  idempotency_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  request_digest CHAR(64) CHARACTER SET ascii NOT NULL,
  address_id BIGINT NOT NULL,
  PRIMARY KEY (customer_id, idempotency_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='新增地址回执，保留原请求身份';
CREATE TABLE IF NOT EXISTS `audit_log` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int DEFAULT NULL,
  `username` varchar(50) DEFAULT NULL,
  `role` varchar(20) DEFAULT NULL,
  `module` varchar(50) NOT NULL,
  `action` varchar(50) NOT NULL,
  `target` varchar(100) DEFAULT NULL,
  `detail` text,
  `ip` varchar(50) DEFAULT NULL,
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_module` (`module`),
  KEY `idx_create_time` (`create_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='审计日志表';
CREATE TABLE IF NOT EXISTS `barrel_record` (
  `id` int NOT NULL AUTO_INCREMENT,
  `customer_id` int NOT NULL,
  `station_id` bigint DEFAULT NULL,
  `type` int DEFAULT NULL,
  `related_order_id` bigint DEFAULT NULL,
  `operator_id` bigint DEFAULT NULL,
  `product_id` bigint NOT NULL,
  `quantity` int NOT NULL,
  `status` int NOT NULL DEFAULT '1',
  `deposit_refund` decimal(10,2) DEFAULT '0.00',
  `note` varchar(500) DEFAULT NULL,
  `handle_note` varchar(500) DEFAULT NULL,
  `client_token` varchar(64) DEFAULT NULL COMMENT '客户端幂等token(纯还桶/退桶防重复提交)',
  `confirmed_by` bigint DEFAULT NULL COMMENT '确认收到空桶的操作人(DEF-7)',
  `confirmed_time` datetime DEFAULT NULL COMMENT '确认收到空桶时间',
  `over_before` int DEFAULT NULL COMMENT '变更前over(可负)',
  `over_after` int DEFAULT NULL COMMENT '变更后over(可负)',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `handle_time` datetime DEFAULT NULL,
  `delivered_qty` int NOT NULL DEFAULT '0' COMMENT '本单送出满桶数(仅type=8配送收发明细)',
  `returned_qty` int NOT NULL DEFAULT '0' COMMENT '本单收回空桶数(仅type=8配送收发明细)',
  `adjustment_id` bigint DEFAULT NULL COMMENT '站长资产调整单ID（station_adjustment.id），NULL=非调整产生',
  `refund_paid_time` datetime DEFAULT NULL COMMENT '押金**实际交付**给顾客的时间(v66); NULL 且 status=3 = 违规数据(先核销未交付)',
  `refund_paid_by` bigint DEFAULT NULL COMMENT '把押金交到顾客手上的人(staff.id, v66); 可以与 operator_id(核销人)不同——配送员代交',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_record_client_token` (`client_token`),
  -- [AQ-ADJ] 一张调整单最多一条桶流水，作为「重复执行」的数据库级兜底
  UNIQUE KEY `uk_record_adjustment` (`adjustment_id`),
  KEY `idx_customer_id` (`customer_id`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE IF NOT EXISTS `barrel_record_lot` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `record_id` bigint NOT NULL COMMENT 'barrel_record.id',
  `lot_id` bigint NOT NULL COMMENT 'customer_barrel_lot.id',
  `qty` int NOT NULL,
  `unit_price` decimal(10,2) NOT NULL COMMENT '核销时的批次单价快照',
  `amount` decimal(10,2) NOT NULL COMMENT 'qty × unit_price',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_rl` (`record_id`,`lot_id`),
  KEY `idx_rl_lot` (`lot_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='退桶的权益批次核销明细; 纯还桶不写本表';
CREATE TABLE IF NOT EXISTS `company_info` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `customer_id` bigint NOT NULL,
  `company_name` varchar(200) DEFAULT NULL,
  `contact_person` varchar(100) DEFAULT NULL,
  `contact_phone` varchar(100) DEFAULT NULL,
  `payment_method` varchar(50) DEFAULT NULL,
  `due_days` int DEFAULT NULL,
  `create_time` datetime DEFAULT NULL,
  `update_time` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_company_customer` (`customer_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE IF NOT EXISTS `customer` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT '主键',
  `name` varchar(100) NOT NULL COMMENT '客户名/公司名',
  `phone` varchar(30) DEFAULT NULL COMMENT '联系电话',
  `note` varchar(500) DEFAULT NULL COMMENT '备注',
  `last_delivery_time` datetime DEFAULT NULL COMMENT '最近配送时间',
  `customer_type` tinyint DEFAULT '1' COMMENT '1个人 2企业',
  `first_order_time` datetime DEFAULT NULL COMMENT '首次下单时间',
  `total_orders` int DEFAULT '0' COMMENT '累计订单数',
  `total_consumption` decimal(10,2) DEFAULT '0.00' COMMENT '累计消费',
  `avg_cycle_days` int DEFAULT NULL COMMENT '平均配送周期',
  `tags` varchar(200) DEFAULT NULL COMMENT '标签',
  `openid` varchar(100) DEFAULT NULL COMMENT 'wechat openid',
  `role` tinyint DEFAULT '2' COMMENT '角色: 1=站长 2=管理员',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  KEY `idx_customer_phone` (`phone`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='客户表';
CREATE TABLE IF NOT EXISTS `customer_barrel_asset` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `customer_id` int NOT NULL COMMENT '客户ID',
  `quantity` int NOT NULL DEFAULT '0' COMMENT '持有桶权益数（= Σ customer_barrel_lot.remain_qty）',
  `right_amount` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT '可退桶款=Σ lot.remain_qty×unit_price',
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `product_id` int NOT NULL DEFAULT '0',
  `station_id` bigint DEFAULT NULL COMMENT '所属水站ID',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_asset` (`customer_id`,`product_id`,`station_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='客户桶权益汇总（按 customer×station×product；数量与可退金额均为派生值，真相源是 customer_barrel_lot）';
CREATE TABLE IF NOT EXISTS `customer_barrel_in_transit` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT 'ID',
  `customer_id` bigint NOT NULL COMMENT 'Customer ID',
  `station_id` bigint NOT NULL COMMENT 'Station ID',
  `product_id` bigint NOT NULL COMMENT 'Product ID',
  `qty` int NOT NULL DEFAULT '0' COMMENT '配送中桶数 = 本单新购权益数(下单时算出的 shortage)',
  `unit_price` decimal(10,2) DEFAULT NULL COMMENT '下单时桶权益单价快照(转为lot.unit_price)',
  `related_order_id` bigint DEFAULT NULL COMMENT 'Related order ID',
  `status` varchar(16) NOT NULL DEFAULT 'PENDING' COMMENT 'PENDING=配送中(已购待送) / DELIVERED=已送达(权益已转押金条, 记录保留可追溯) / CANCELLED=已取消',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'Create time',
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT 'Update time',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_transit_order_product` (`related_order_id`,`product_id`),
  KEY `idx_customer_station` (`customer_id`,`station_id`),
  KEY `idx_order` (`related_order_id`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='客户配送中桶: 已付款买下桶权益但尚未送达; 送达后转为押金条(lot)并计入权益。表名沿用历史命名 in_transit, 对外术语一律称「配送中」';
CREATE TABLE IF NOT EXISTS `customer_barrel_lot` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `lot_no` varchar(32) NOT NULL COMMENT '押金条凭证号 DPyyyymmdd-000001',
  `customer_id` bigint NOT NULL,
  `station_id` bigint NOT NULL,
  `product_id` bigint NOT NULL,
  `unit_price` decimal(10,2) NOT NULL COMMENT '买入当时单价(快照): 2026年30元买的, 2027年退就退30元',
  `qty` int NOT NULL COMMENT '本批购买权益数',
  `remain_qty` int NOT NULL COMMENT '剩余未退权益数',
  `source_type` tinyint NOT NULL DEFAULT '1' COMMENT '1订单购买 2历史迁移 3人工补录',
  `price_source` tinyint NOT NULL DEFAULT '1' COMMENT '1订单实付 2当时商品押金 3当前商品押金(兜底推断)',
  `related_order_id` bigint DEFAULT NULL,
  `deposit_record_id` bigint DEFAULT NULL,
  `status` tinyint NOT NULL DEFAULT '1' COMMENT '1有效 2已退完 3作废',
  `is_migrated` tinyint NOT NULL DEFAULT '0' COMMENT '1=历史迁移批次(单价为推断, 退款需二次确认)',
  `operator_id` bigint DEFAULT NULL,
  `note` varchar(200) DEFAULT NULL,
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_lot_no` (`lot_no`),
  KEY `idx_lot_csp` (`customer_id`,`station_id`,`product_id`,`status`),
  KEY `idx_lot_order` (`related_order_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='桶权益批次(押金条): 金额唯一真相源';
CREATE TABLE IF NOT EXISTS `customer_barrel_over` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `customer_id` bigint NOT NULL,
  `station_id` bigint NOT NULL,
  `product_id` bigint NOT NULL,
  `over_qty` int NOT NULL DEFAULT '0' COMMENT '过占=占用-权益; 正数=欠桶, 负数=多还桶(水站暂存), 均为合法状态',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `owed_since` datetime NULL DEFAULT NULL COMMENT '本次欠桶起始时间: over 由<=0变为>0时写入, 回到<=0时清空, 已是正数再增加不重置; NULL=当前不欠桶(含 over<0 的水站暂存)。仅供站长端欠桶台账/下单提醒展示, 不参与任何校验',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_over` (`customer_id`,`station_id`,`product_id`),
  KEY `idx_over_station` (`station_id`),
  KEY `idx_over_cs` (`customer_id`,`station_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='客户过占桶(按商品, 可负, A水多还不能抵B水欠)';
CREATE TABLE IF NOT EXISTS `customer_deposit_account` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `customer_id` bigint NOT NULL COMMENT '客户ID',
  `station_id` bigint NOT NULL COMMENT '所属水站ID',
  `balance` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT '押金余额',
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_customer_station` (`customer_id`,`station_id`),
  KEY `idx_deposit_station` (`station_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='客户按水站隔离的押金余额';
CREATE TABLE IF NOT EXISTS `customer_notification` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `customer_id` bigint NOT NULL,
  `type` varchar(50) DEFAULT NULL,
  `title` varchar(200) DEFAULT NULL,
  `content` text,
  `related_order_id` bigint DEFAULT NULL,
  `is_read` int DEFAULT '0',
  `create_time` datetime DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE IF NOT EXISTS `customer_station_config` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `customer_id` bigint NOT NULL COMMENT '客户ID',
  `station_id` bigint NOT NULL COMMENT '水站ID',
  `offline_payment_enabled` tinyint NOT NULL DEFAULT '0' COMMENT '该客户在该站是否允许线下支付（货到付款）。全系统唯一控制点，由站长在客户画像里逐个开通；无站点级总闸',
  `due_days` int DEFAULT NULL COMMENT '该客户在该站的账期天数（NULL=即时结清不挂账）。2026-09-21 起账期从客户级 company_info.due_days 改为站级',
  `settlement_cycle` varchar(16) DEFAULT NULL COMMENT '结算周期：IMMEDIATE=现结 / MONTHLY=月结（从当月最后一天起算）。NULL 视为 IMMEDIATE',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_customer_station` (`customer_id`,`station_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='客户水站权限配置';
-- 客户特权（v40）：站长在客户画像里逐个开通。已实现的只有 NO_MIN_ORDER（免起送门槛）。
-- ⚠️ **只承载"不动钱"的类型**：动钱的（折扣率/免配送次数/允许退票）本质是客户资产，
-- 必须做成账户+流水（与水票/押金同类），落在本表表达不了语义 —— 所以接口层对它们直接拒绝授予，
-- 而不是收下一个"配了也不生效"的悬空配置（见 constant/PrivilegeType.isImplemented）。
-- 特权按 (customer, station) 隔离：A 站给的不在 B 站生效（否则等于跨站送钱）。
CREATE TABLE IF NOT EXISTS `customer_privilege` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `customer_id` bigint NOT NULL COMMENT '客户ID',
  `station_id` bigint NOT NULL COMMENT '水站ID —— 特权按 (customer, station) 隔离',
  `type` varchar(32) NOT NULL COMMENT '特权类型；有限枚举，见 constant/PrivilegeType。本版只接受不动钱的类型',
  `value` varchar(64) DEFAULT NULL COMMENT '数值型特权的取值（本版唯一的 NO_MIN_ORDER 不用它，保留给将来的次数/折扣率）',
  `note` varchar(200) DEFAULT NULL COMMENT '站长备注（为什么给这个客户开）',
  `operator_id` bigint DEFAULT NULL COMMENT '授予人（站长员工ID）',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_customer_privilege` (`customer_id`,`station_id`,`type`),
  KEY `idx_privilege_station` (`station_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='站长按客户逐个开通的特权; 只承载不动钱的类型';
CREATE TABLE IF NOT EXISTS `deposit_record` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `customer_id` bigint NOT NULL,
  `station_id` bigint DEFAULT NULL COMMENT '所属水站ID',
  `product_id` bigint DEFAULT NULL COMMENT '桶权益对应商品(按商品隔离)',
  `type` tinyint NOT NULL COMMENT '押金流水类型（见 DepositType）：1新增押金桶 2退押金 3丢桶赔偿 4人工调整 5预收押金 6退桶退押金 7异常补偿 8取消订单释放预收押金',
  `amount` decimal(10,2) NOT NULL COMMENT '金额（退还/释放为负值）',
  `unit_price` decimal(10,2) DEFAULT NULL COMMENT '桶权益买入单价快照',
  `quantity` int DEFAULT NULL COMMENT '本次涉及桶数',
  `related_order_id` bigint DEFAULT NULL COMMENT '关联订单ID。既是"这笔押金属于哪张订单"的唯一凭据，也是入账/释放幂等的依据（按 related_order_id + type 去重），取消退款时必须落库',
  `note` varchar(200) DEFAULT NULL,
  `operator_id` bigint DEFAULT NULL,
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `adjustment_id` bigint DEFAULT NULL COMMENT '站长资产调整单ID（station_adjustment.id），NULL=非调整产生',
  PRIMARY KEY (`id`),
  -- [AQ-ADJ] 一张调整单最多一条押金流水（重复执行的数据库级兜底）。
  -- 此前 deposit_record 没有任何唯一键，幂等完全依赖应用层。
  UNIQUE KEY `uk_deposit_adjustment` (`adjustment_id`),
  KEY `idx_deposit_record_station` (`station_id`),
  KEY `idx_deposit_record_order` (`related_order_id`,`type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE IF NOT EXISTS `feedback` (
  `id` int NOT NULL AUTO_INCREMENT,
  `staff_id` int DEFAULT NULL COMMENT '提交人（配送员）ID',
  `customer_id` int DEFAULT NULL COMMENT '客户ID（客户反馈时使用）',
  `category` varchar(50) DEFAULT NULL COMMENT '分类：bug/feature/other',
  `content` text NOT NULL COMMENT '反馈内容',
  `contact` varchar(100) DEFAULT NULL COMMENT '联系方式',
  `anonymous` tinyint NOT NULL DEFAULT '0' COMMENT '是否匿名(v46); 0=实名 1=匿名。判据是"站长不知道是谁"：站长端列表必须在 SQL 层把 customer_id 与姓名置 NULL，详见 FeedbackMapper',
  `refund_type` varchar(24) DEFAULT NULL COMMENT '退款关联类型；普通反馈为空(v75)',
  `refund_id` bigint DEFAULT NULL COMMENT '原款/退押金申请ID；按类型解释',
  `responsible_station_id` bigint DEFAULT NULL COMMENT '服务端判权的责任站',
  `actor_key` varchar(40) COLLATE utf8mb4_bin DEFAULT NULL COMMENT '服务端作者CUSTOMER:id或STAFF:id',
  `idempotency_key` varchar(64) COLLATE utf8mb4_bin DEFAULT NULL COMMENT '关联说明请求键，普通反馈不使用',
  `request_digest` varchar(64) DEFAULT NULL COMMENT '原说明/联系方式指纹；同键不可改内容',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_feedback_refund_note` (`actor_key`,`refund_type`,`refund_id`,`idempotency_key`),
  KEY `idx_feedback_refund_station` (`responsible_station_id`,`refund_type`,`refund_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='意见反馈';
CREATE TABLE IF NOT EXISTS `file_info` (
  `id` int NOT NULL AUTO_INCREMENT,
  `file_name` varchar(255) NOT NULL COMMENT '原始文件名',
  `file_size` bigint DEFAULT '0' COMMENT '文件大小（字节）',
  `file_type` varchar(50) DEFAULT '' COMMENT '文件类型（image/video/document/other）',
  `mime_type` varchar(100) DEFAULT '' COMMENT 'MIME 类型',
  `object_name` varchar(500) NOT NULL COMMENT '腾讯云 COS 对象键（如 public/product/abc.jpg）',
  `category` varchar(50) DEFAULT 'general' COMMENT '业务分类（general/banner/product/other）',
  `station_id` bigint DEFAULT NULL COMMENT '归属水站(v45); NULL=平台级文件(全站可见) —— 列表查询必须带水站条件，见 FileInfoMapper',
  `uploader_id` int DEFAULT NULL COMMENT '上传人员工ID',
  `uploader_name` varchar(50) DEFAULT '' COMMENT '上传人姓名',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_category` (`category`),
  KEY `idx_file_station` (`station_id`,`category`),
  KEY `idx_file_type` (`file_type`),
  KEY `idx_create_time` (`create_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='文件管理（COS 对象登记）';
CREATE TABLE IF NOT EXISTS `inventory` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT '主键',
  `station_id` bigint DEFAULT NULL COMMENT '所属水站ID',
  `product_id` bigint NOT NULL COMMENT '商品ID',
  `quantity` int NOT NULL DEFAULT '0' COMMENT '在库实物数量（≠可用量！可用量 = 本列 − inventory_reservation 里本站该商品活跃凭据的 reserved_qty 之和，见 v63 与 docs/design/28）',
  `enabled` int NOT NULL DEFAULT '1',
  `sale_price` decimal(10,2) DEFAULT NULL COMMENT '本站售价; NULL=回落 product.price(通用库参考价)。计价唯一入口 util/PriceUtil#calcUnitPrice',
  `promotion_price` decimal(10,2) DEFAULT NULL COMMENT '原本站单件直降活动价',
  `promotion_tiers_json` json DEFAULT NULL COMMENT '本站按销售件数计算的零售单价档位',
  `promotion_group_id` varchar(36) DEFAULT NULL COMMENT '本站自选混款活动编号',
  `promotion_group_name` varchar(100) DEFAULT NULL COMMENT '混款活动名称',
  `group_promotion_tiers_json` json DEFAULT NULL COMMENT '本款在混款活动中的阶梯单价',
  `station_product_name` varchar(100) DEFAULT NULL COMMENT '本站商品名称覆盖，NULL使用商品库名称',
  `station_product_spec` varchar(100) DEFAULT NULL COMMENT '本站商品规格覆盖，NULL使用商品库规格',
  `pricing_confirmed` tinyint NOT NULL DEFAULT '0' COMMENT '本站定价成功确认：0未知/未确认，1已确认',
  `image_object_name_override` varchar(512) DEFAULT NULL COMMENT '本站商品图覆盖，NULL使用商品原图',
  `cost_amount` decimal(18,2) DEFAULT NULL COMMENT '当前库存总成本；NULL含未知成本',
  `cost_price` decimal(10,2) DEFAULT NULL COMMENT '本站进货成本单价（NULL=未填，毛利报表会标注未填而不是按 0 算成全额毛利）。⚠️ 成本变了之后历史毛利会用新成本重算 —— 见 migration_v39 头注释',
  `deposit_price` decimal(10,2) DEFAULT NULL COMMENT '本站押金(仅桶装水使用); NULL=回落 product.deposit。下单时必须快照进 customer_barrel_in_transit.unit_price',
  `ticket_enabled` int NOT NULL DEFAULT '0',
  `ticket_price` decimal(10,2) NOT NULL DEFAULT '0.00',
  `priority_display` int NOT NULL DEFAULT '0' COMMENT '优先展示: 0 否 1 是',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_inventory_station_product` (`station_id`,`product_id`),
  KEY `idx_inventory_product` (`product_id`),
  CONSTRAINT `fk_inventory_product` FOREIGN KEY (`product_id`) REFERENCES `product` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='库存表';
CREATE TABLE IF NOT EXISTS `inventory_record` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `station_id` bigint NOT NULL COMMENT '水站ID',
  `product_id` bigint NOT NULL COMMENT '商品ID',
  `delta` int NOT NULL COMMENT '库存变动量：正=入库/回补，负=消耗/出库',
  `cost_amount` decimal(18,2) DEFAULT NULL COMMENT '变动成本快照；NULL未知，历史不回填',
  `type` varchar(32) NOT NULL COMMENT 'INBOUND入库 / CONSUME完成配送出库 / CANCEL_RESTORE取消回补 / REFUND_RESTORE退款回补 / ADJUST盘点调整。⚠️ 下单只"预留"、不写本表（预留/释放不动 quantity，凭据表即它们的流水）—— v63 起',
  `ref_id` bigint DEFAULT NULL COMMENT '关联单据ID（订单ID等）',
  `operator_id` bigint DEFAULT NULL COMMENT '操作人员工ID',
  `note` varchar(255) DEFAULT NULL COMMENT '备注',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_inv_record_station_product` (`station_id`,`product_id`,`create_time`),
  KEY `idx_inv_record_ref` (`ref_id`),
  KEY `idx_inv_record_type` (`type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='库存流水';
CREATE TABLE IF NOT EXISTS `inventory_reservation` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `order_id` bigint NOT NULL COMMENT '订单ID',
  `order_item_id` bigint NOT NULL COMMENT '订单明细ID（出库量按它算需求量）',
  `product_id` bigint NOT NULL COMMENT '商品ID',
  `station_id` bigint NOT NULL COMMENT '★ 这份凭据当前挂在哪个站：换站时改它，而不是订单的归属站（v63）',
  `need_qty` int NOT NULL COMMENT '★ 需求量快照（= 下单那一刻 order_item.quantity，v65）：补位排序/分配只读它，不再 join order_item —— 见 docs/design/28 §11.9（旧快照下 join 读不到刚提交的新明细）',
  `need_time` datetime NOT NULL COMMENT '★ 业务需求时间快照（= 下单那一刻 orders.create_time，v65）：FIFO 排序依据；换站重建时从旧凭据复制（凭据 id 会变、需求时间不变）',
  `reserved_qty` int NOT NULL DEFAULT '0' COMMENT '已预留在库量（≤ need_qty；差额=缺货待补，由入库按 FIFO 补齐）',
  `shipped_qty` int NOT NULL DEFAULT '0' COMMENT '已出库量（完成配送时一次性写满）',
  `released_qty` int NOT NULL DEFAULT '0' COMMENT '已释放量（取消/换站时旧凭据作废的量）',
  `status` tinyint NOT NULL COMMENT '1=预留中 2=已出库 3=已释放（只前进，见 constant/ReservationStatus）',
  `active_order_item_id` bigint GENERATED ALWAYS AS ((case when (`status` = 1) then `order_item_id` else NULL end)) STORED COMMENT '生成列：仅"预留中"取 order_item_id，用于唯一键「一条明细至多一份活跃凭据」',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_reservation_active_item` (`active_order_item_id`),
  KEY `idx_reservation_station_product_status` (`station_id`,`product_id`,`status`),
  KEY `idx_reservation_order` (`order_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='库存预留凭据：货为哪张单留在哪个站（v63，见 docs/design/28）';
CREATE TABLE IF NOT EXISTS `notice` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `station_id` bigint DEFAULT NULL,
  `publisher_id` bigint DEFAULT NULL,
  `title` varchar(200) NOT NULL COMMENT '标题',
  `content` text COMMENT '内容',
  `type` tinyint DEFAULT '1' COMMENT '类型: 1=系统公告 2=水站通知 3=促销活动',
  `status` tinyint DEFAULT '1' COMMENT '1=发布 0=下架',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_status_time` (`status`,`create_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='公告表';
CREATE TABLE IF NOT EXISTS `order_barrel_exception` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT 'Exception ID',
  `order_id` bigint NOT NULL COMMENT 'Order ID',
  `customer_id` bigint NOT NULL COMMENT 'Customer ID',
  `station_id` bigint NOT NULL COMMENT 'Station ID',
  `delivery_staff_id` bigint DEFAULT NULL COMMENT 'Delivery Staff ID',
  `delivery_qty` int NOT NULL DEFAULT '0' COMMENT 'Expected delivery quantity',
  `return_qty` int NOT NULL DEFAULT '0' COMMENT 'Actual return quantity',
  `discrepancy` int NOT NULL DEFAULT '0' COMMENT 'Difference = delivery - return (positive=shortage, negative=overage)',
  `category` varchar(32) NOT NULL COMMENT 'Category: RETURN_SHORT/RETURN_OVER/RETURN_REFUSE/RETURN_DAMAGE/STATION_SHORTAGE/CUSTOMER_REFUSE/OTHER',
  `type` varchar(32) DEFAULT NULL COMMENT 'Specific type',
  `staff_action` varchar(16) DEFAULT 'FULL' COMMENT 'Field action: FULL/PARTIAL/REFUSE/OWE',
  `staff_note` varchar(500) DEFAULT NULL COMMENT 'Delivery staff note',
  `water_given` int DEFAULT '0' COMMENT 'Actual water given quantity',
  `water_owed` int DEFAULT '0' COMMENT 'Owed water quantity',
  `manager_action` varchar(16) DEFAULT 'IGNORE' COMMENT 'Mediation action: REFUND_TICKET/REFUND_CASH/WAIVE_DEPOSIT/ADJUST_ASSET/RESCHEDULE/IGNORE',
  `refund_ticket_qty` int DEFAULT '0' COMMENT 'Refund ticket quantity',
  `refund_cash_amount` decimal(10,2) DEFAULT NULL COMMENT 'Refund cash amount',
  `adjust_asset_qty` int DEFAULT '0' COMMENT 'Adjust barrel asset quantity (positive/negative)',
  `adjust_product_id` bigint DEFAULT NULL COMMENT 'Adjusted product ID',
  `manager_note` varchar(500) DEFAULT NULL COMMENT 'Station manager note',
  `suggested_ticket_qty` int DEFAULT '0' COMMENT 'Suggested refund ticket quantity',
  `suggested_cash_amount` decimal(10,2) DEFAULT NULL COMMENT 'Suggested refund cash amount',
  `status` varchar(16) NOT NULL DEFAULT 'STAFF_RECORDED' COMMENT 'Status: STAFF_RECORDED/MANAGER_PENDING/MANAGER_APPROVED/EXECUTING/EXECUTED/IGNORED',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'Create time',
  `decided_at` datetime DEFAULT NULL COMMENT 'Manager decision time',
  `executed_at` datetime DEFAULT NULL COMMENT 'Execution complete time',
  PRIMARY KEY (`id`),
  KEY `idx_order` (`order_id`),
  KEY `idx_station_status` (`station_id`,`status`),
  KEY `idx_customer_station` (`customer_id`,`station_id`),
  KEY `idx_staff_created` (`delivery_staff_id`,`created_at`),
  KEY `idx_category_status` (`category`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='Order barrel exception record table';
CREATE TABLE IF NOT EXISTS `order_image` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT '主键',
  `order_id` bigint NOT NULL COMMENT '订单ID',
  `object_name` varchar(500) NOT NULL COMMENT 'COS 对象键',
  `type` tinyint NOT NULL DEFAULT '1' COMMENT '类型：1正常送达 2异常 3楼层凭证（防虚报楼层补贴，配送员与站长都可传）',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  PRIMARY KEY (`id`),
  KEY `idx_order_image_order` (`order_id`),
  CONSTRAINT `fk_order_image_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='订单图片表';
CREATE TABLE IF NOT EXISTS `order_item` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `order_id` bigint NOT NULL COMMENT '订单ID',
  `product_id` bigint NOT NULL COMMENT '商品ID',
  `product_name_snapshot` varchar(100) NOT NULL COMMENT '商品名称快照',
  `brand_snapshot` varchar(100) DEFAULT NULL COMMENT '品牌快照',
  `spec_snapshot` varchar(100) DEFAULT NULL COMMENT '规格快照',
  `price` decimal(10,2) NOT NULL COMMENT '单价',
  `quantity` int NOT NULL COMMENT '数量',
  `deposit` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT '押金',
  `subtotal` decimal(10,2) NOT NULL COMMENT '小计',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `deducted_qty` int DEFAULT NULL COMMENT '当前活跃预留凭据的预留量镜像（inventory_reservation.status=1 的 reserved_qty；无活跃凭据=0。旧口径「下单时实际扣减量」已废，见 v63 / docs/design/28）',
  PRIMARY KEY (`id`),
  KEY `idx_order_item_order` (`order_id`),
  KEY `idx_order_item_product` (`product_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='订单商品明细';
CREATE TABLE IF NOT EXISTS `order_template` (
  `id` int NOT NULL AUTO_INCREMENT,
  `customer_id` int NOT NULL,
  `station_id` bigint DEFAULT NULL COMMENT '所属水站ID',
  `name` varchar(100) DEFAULT NULL COMMENT '模板名称(如:家里/公司)',
  `quantity` int DEFAULT '1',
  `address_id` int DEFAULT NULL,
  `special_note` varchar(500) DEFAULT NULL,
  `enabled` int NOT NULL DEFAULT '1',
  `is_default` tinyint DEFAULT '0' COMMENT '是否默认模板 0=否 1=是',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_customer_id` (`customer_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE IF NOT EXISTS `order_template_item` (
  `id` int NOT NULL AUTO_INCREMENT,
  `template_id` int NOT NULL COMMENT '模板ID',
  `quantity` int NOT NULL DEFAULT '1' COMMENT '桶数',
  `product_id` int NOT NULL DEFAULT '0',
  `station_id` bigint DEFAULT NULL COMMENT '所属水站ID',
  PRIMARY KEY (`id`),
  KEY `idx_template_id` (`template_id`),
  KEY `idx_template_item_station` (`station_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE IF NOT EXISTS `order_transfer` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `order_id` bigint NOT NULL COMMENT '订单ID',
  `kind` varchar(20) NOT NULL COMMENT 'STAFF 配送员转单 / DIRECTED 站间指定外派退回',
  `sub_kind` varchar(30) DEFAULT NULL COMMENT 'RETURN_STATION/TRANSFER/REDISPATCH/DIRECTED_RETURN',
  `from_staff_id` bigint DEFAULT NULL COMMENT '发起方配送员ID',
  `to_staff_id` bigint DEFAULT NULL COMMENT '目标配送员ID',
  `from_station_id` bigint DEFAULT NULL COMMENT '发起方水站ID',
  `to_station_id` bigint DEFAULT NULL COMMENT '目标水站ID',
  `status` varchar(20) NOT NULL DEFAULT 'PENDING' COMMENT 'PENDING/APPROVED/REJECTED/CANCELLED',
  `reason` varchar(255) DEFAULT NULL COMMENT '原因/备注',
  `operator_id` bigint DEFAULT NULL COMMENT '操作人员工ID',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_ot_order` (`order_id`),
  KEY `idx_ot_order_status` (`order_id`,`status`),
  KEY `idx_ot_pending` (`status`,`kind`),
  KEY `idx_ot_from_staff` (`from_staff_id`),
  KEY `idx_ot_to_staff` (`to_staff_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='订单转单记录';
CREATE TABLE IF NOT EXISTS `orders` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT '主键',
  `customer_id` bigint NOT NULL COMMENT '客户ID',
  `address_id` bigint NOT NULL COMMENT '地址ID',
  `quantity` int NOT NULL COMMENT '数量',
  `source` tinyint NOT NULL COMMENT '来源：1电话 2微信 3小程序',
  `status` tinyint NOT NULL DEFAULT '1' COMMENT '状态：1待配送 2配送中 3已送达 4已完成 5已取消（连续编号，历史 1/3/4/5/6 已废弃）',
  `payment_status` tinyint DEFAULT '1' COMMENT '支付状态：0未支付 1待收款 2已付款 3已退款 4已取消。注意列默认值是 1（待收款），与 PaymentStatus.UNPAID=0 不同，CAS 的 expected 必须按库实际值取',
  `payment_method` tinyint DEFAULT NULL COMMENT '支付方式: 1=微信 2=现金(货到付款) 3=水票（水票下单即视同已付）',
  `settlement_status` tinyint DEFAULT '1' COMMENT '1未结算 2已结算',
  `due_date` date DEFAULT NULL COMMENT '应付款日期',
  `delivery_bucket_qty` int DEFAULT '0' COMMENT '送出空桶数',
  `delivery_deadline` datetime DEFAULT NULL COMMENT '接单时确定的最迟送达时间（业务时区）',
  `delivery_timing_pending` tinyint(1) NOT NULL DEFAULT '0' COMMENT '待预付款成功后确定配送时限',
  `return_bucket_qty` int DEFAULT '0' COMMENT '回收空桶数',
  `delivery_staff_id` bigint DEFAULT NULL COMMENT '配送员ID',
  `guard_info` varchar(200) DEFAULT NULL COMMENT '门卫信息',
  `delivery_time_request` varchar(100) DEFAULT NULL COMMENT '配送时间要求',
  `special_note` varchar(200) DEFAULT NULL COMMENT '特殊说明',
  `customer_note` varchar(500) DEFAULT NULL COMMENT '客户备注快照，与内部处理记录分开',
  `receiver_name` varchar(50) DEFAULT NULL COMMENT '收件人姓名快照',
  `receiver_phone` varchar(20) DEFAULT NULL COMMENT '收件人电话快照',
  `address_snapshot` varchar(500) DEFAULT NULL COMMENT '地址快照',
  `address_snapshot_lat` decimal(10,7) DEFAULT NULL COMMENT '地址快照纬度',
  `address_snapshot_lng` decimal(10,7) DEFAULT NULL COMMENT '地址快照经度',
  `station_id` bigint DEFAULT NULL COMMENT '订单归属水站（客户主动选定的站 = 定价方；营收归 settle_station_id，v47）',
  `delivery_station_id` bigint DEFAULT NULL COMMENT '实际履约水站（可被站长外派/抢单切换，为空=在抢单池）',
  `settle_station_id` bigint DEFAULT NULL COMMENT '结算水站(v47)=本单营收归谁：水费+配送费+楼层费。下单=station_id，抢单/外派=履约站，取消外派/召回/退回池=回 station_id；押金/水票/桶权益仍按 station_id。读一律 coalesce(settle,delivery,station)',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  `barrel_discrepancy` int DEFAULT '0' COMMENT '空桶差异',
  `barrel_discrepancy_note` varchar(200) DEFAULT NULL COMMENT '空桶差异说明',
  `exception_flag` tinyint(1) NOT NULL DEFAULT '0' COMMENT 'Has exception',
  `exception_category` varchar(32) DEFAULT NULL COMMENT 'First exception category',
  `exception_count` int NOT NULL DEFAULT '0' COMMENT 'Exception count',
  `barrel_exception_id` bigint DEFAULT NULL COMMENT 'Related barrel exception record ID',
  `in_transit_flag` tinyint(1) NOT NULL DEFAULT '0' COMMENT 'Has in-transit barrels',
  `product_id` bigint NOT NULL DEFAULT '0',
  `total_amount` decimal(10,2) DEFAULT '0.00' COMMENT '订单总金额',
  `water_amount` decimal(10,2) DEFAULT '0.00' COMMENT '水费金额',
  `deposit_amount` decimal(10,2) DEFAULT '0.00' COMMENT '押金金额',
  `delivery_fee` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT '配送费（并入 total_amount 是 Phase 1 的事；勿塞进 water_amount/deposit_amount）',
  `floor_fee` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT '楼层费（向客户收的那一笔；给配送员的楼层补贴是另一笔成本）',
  `reported_floor` int DEFAULT NULL COMMENT '配送员上报的楼层（选填，v43）。NULL=没上报 → 楼层补贴沿用地址楼层；与地址不一致时在收益明细里标记',
  `idempotency_key` varchar(64) DEFAULT NULL COMMENT '幂等键（客户端生成、跨重试复用；作用域=(customer_id, idempotency_key)，见 v62）',
  `request_digest` varchar(64) DEFAULT NULL COMMENT '幂等请求摘要(SHA-256)：同键第二次请求用来判断内容是否一致；NULL=升级前(v62 之前)的存量单',
  `first_barrel_order` tinyint(1) DEFAULT '0' COMMENT '是否首次桶装水订单(押金桶无需回桶)',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_orders_idem_customer` (`customer_id`,`idempotency_key`),
  KEY `idx_orders_customer` (`customer_id`),
  KEY `idx_orders_address` (`address_id`),
  KEY `idx_orders_status_time` (`status`,`create_time`),
  KEY `idx_orders_address_status_time` (`address_id`,`status`,`create_time`),
  KEY `idx_orders_station` (`station_id`),
  KEY `idx_orders_delivery_station` (`delivery_station_id`),
  KEY `idx_orders_settle_station` (`settle_station_id`),
  CONSTRAINT `fk_orders_address` FOREIGN KEY (`address_id`) REFERENCES `address` (`id`),
  CONSTRAINT `fk_orders_customer` FOREIGN KEY (`customer_id`) REFERENCES `customer` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='订单表';
-- v73 技术请求封锁永久保留；与 payment_record 编号采用同一排序规则。
CREATE TABLE IF NOT EXISTS ticket_group_item (
  payment_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  group_id VARCHAR(64) NOT NULL,
  group_name VARCHAR(120) NOT NULL,
  product_name VARCHAR(255) NOT NULL,
  min_qty INT NOT NULL,
  quantity INT NOT NULL,
  unit_price DECIMAL(10,2) NOT NULL,
  refunded_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
  credited_at DATETIME NULL,
  PRIMARY KEY (payment_id, product_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ticket_purchase_fence (
  customer_id BIGINT NOT NULL,
  idempotency_key VARCHAR(64) NOT NULL,
  closed_time DATETIME NULL,
  PRIMARY KEY (customer_id, idempotency_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='购票请求编号永久封锁凭据';

CREATE TABLE IF NOT EXISTS `payment_record` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `order_id` bigint DEFAULT NULL COMMENT '订单ID（水票直购等无订单支付时为空）',
  `idempotency_key` varchar(64) DEFAULT NULL COMMENT '客户端幂等键（在线购票等无订单支付用）；NULL=不参与防重。见 migration_v33',
  `purchase_request_digest` varchar(64) DEFAULT NULL COMMENT '购票原请求SHA256摘要，不含价格；存量为空，见v72',
  `customer_id` bigint NOT NULL COMMENT '客户ID',
  `station_id` bigint DEFAULT NULL,
  `amount` decimal(10,2) NOT NULL COMMENT '支付金额（退款冲正流水为负值）',
  `water_amount` decimal(10,2) DEFAULT '0.00' COMMENT '水费金额',
  `barrel_deposit` decimal(10,2) DEFAULT '0.00' COMMENT '桶押金金额',
  `delivery_fee` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT '配送费（与 orders.delivery_fee 对齐口径，供对账等式2）',
  `floor_fee` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT '楼层费（与 orders.floor_fee 对齐口径）',
  `excess_barrels` int DEFAULT '0' COMMENT '超出桶数',
  `payment_method` tinyint NOT NULL COMMENT '支付方式: 1=微信 2=现金(货到付款) 3=水票（水票下单即视同已付）',
  `ticket_water_type_id` bigint DEFAULT NULL COMMENT '在线购票：所购商品ID（即原 water_type；非购票支付为空）',
  `ticket_qty` int DEFAULT NULL COMMENT '在线购票：购买张数',
  `ticket_package_id` bigint DEFAULT NULL COMMENT '在线购票：所购档位（ticket_package.id）。档位价会变，历史流水必须能自证当时是哪个档位',
  `status` tinyint DEFAULT '1' COMMENT '状态: 1=待支付 2=已支付 3=已退款 4=已取消',
  `transaction_no` varchar(100) DEFAULT NULL,
  `operator_id` bigint DEFAULT NULL,
  `note` varchar(200) DEFAULT NULL COMMENT '备注',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `active_order_id` bigint GENERATED ALWAYS AS ((case when (`status` in (1,2)) then `order_id` else NULL end)) STORED COMMENT '仅当流水为活跃态(1待收款/2已付)时等于 order_id，否则 NULL；与 uk_payment_active_order 配合保证一单一条活跃流水',
  PRIMARY KEY (`id`),
  -- [DEF-3] 原为 UNIQUE KEY uk_payment_order_status(order_id,status)，
  -- 与「退款另立负金额冲正流水」的设计冲突：退款把原记录置 REFUNDED 后再插入一条
  -- REFUNDED 冲正流水，(order_id, 已退款) 必然重复 → 水票/现金已付订单永远取消不了。
  -- 改为普通索引（保留按订单+状态的查询性能），防重由应用层保证
  -- （PaymentServiceImpl.createPayment：已有 PAID/PENDING 流水即直接返回）。
  KEY `idx_payment_order_status` (`order_id`,`status`),
  KEY `idx_order_id` (`order_id`),
  KEY `idx_customer_id` (`customer_id`),
  -- [AQ-053] 数据库级防重：把「活跃态(status in 1,2) 的 order_id」落到 STORED 生成列再建唯一键。
  -- 既与退款冲正流水不冲突（退款后原记录与冲正流水均为 REFUNDED，生成列为 NULL，NULL 在唯一键中不参与比较），
  -- 又能在并发重复提交时由数据库兜底。无订单支付（水票直购）order_id 为 NULL，同样不受影响。
  UNIQUE KEY `uk_payment_active_order` (`active_order_id`),
  -- [v33] 在线购票（order_id IS NULL）的幂等键。⚠️ 上面那个 uk_payment_active_order 对它
  -- **零保护**：生成列 active_order_id 在 order_id 为 NULL 时也是 NULL，而 MySQL 唯一键中
  -- NULL 互不冲突。唯一键带上 customer_id 是必需的 —— 单列唯一键下，客户端传别人的 token
  -- 会拿回别人的支付记录（跨客户泄露）。
  -- idempotency_key 为 NULL 时整行不参与唯一性判定，故存量行与全部订单支付不受影响。
  UNIQUE KEY `uk_payment_idempotency` (`customer_id`,`idempotency_key`),
  CONSTRAINT `fk_payment_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='支付记录';
CREATE TABLE IF NOT EXISTS `product` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `owner_station_id` bigint DEFAULT NULL COMMENT '归属水站: NULL=通用商品库(开发者维护, 站长只读); 非NULL=该站自定义商品(仅本站可见, 可完整编辑)',
  `name` varchar(100) NOT NULL COMMENT '商品名称',
  `category` tinyint NOT NULL COMMENT '1 桶装水 2 瓶装水 3 饮水器',
  `brand` varchar(100) DEFAULT NULL COMMENT '品牌',
  `spec` varchar(100) DEFAULT NULL COMMENT '规格',
  `image_object_name` varchar(500) DEFAULT NULL COMMENT '图片: 小程序包内预设图路径(/assets/product/xxx.webp) 或 COS 对象键; 判据=以/开头即本地资源(原样下发), 否则走 COS 签名(v38 起)',
  `description` text COMMENT '商品描述',
  `price` decimal(10,2) NOT NULL COMMENT '基础售价(通用库参考价; 本站售价见 inventory.sale_price)',
  `deposit` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT '押金(只有桶装水使用; 通用库参考押金, 本站押金见 inventory.deposit_price)',
  `max_per_order` int DEFAULT NULL COMMENT '单次购买上限',
  `status` tinyint NOT NULL DEFAULT '1' COMMENT '0 下架 1 正常 2 停售。仅供开发者维护目录时使用, 站长端无"平台停售"概念',
  `sort` int NOT NULL DEFAULT '0' COMMENT '排序',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `ticket_enabled` int DEFAULT '0' COMMENT '是否支持水票支付(商品级默认值; 真正生效的是 inventory.ticket_enabled)',
  `ticket_price` decimal(10,2) DEFAULT '0.00' COMMENT '水票价格(历史列, 实际恒为 0; 真正生效的是 inventory.ticket_price)',
  `preset_uk` varchar(220) GENERATED ALWAYS AS (IF(`owner_station_id` IS NULL,CONCAT(`name`,'|',IFNULL(`brand`,''),'|',IFNULL(`spec`,'')),NULL)) STORED COMMENT '通用库去重键(生成列): 通用库行=名称|品牌|规格, 自定义商品行=NULL。唯一键中 NULL 互不冲突, 故用生成列表达条件唯一',
  `station_uk` varchar(240) GENERATED ALWAYS AS (IF(`owner_station_id` IS NULL,NULL,CONCAT(`owner_station_id`,':',`name`,'|',IFNULL(`brand`,''),'|',IFNULL(`spec`,'')))) STORED COMMENT '站内自定义商品去重键(生成列): 同一站不允许同名同品牌同规格两条; 通用库行=NULL',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_product_preset` (`preset_uk`),
  UNIQUE KEY `uk_product_station` (`station_uk`),
  KEY `idx_product_owner_station` (`owner_station_id`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='商品表(通用商品库 + 各站自定义商品, 靠 owner_station_id 逻辑隔离)';
CREATE TABLE IF NOT EXISTS `product_submission` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `station_id` bigint NOT NULL COMMENT '上报水站',
  `product_id` bigint NOT NULL COMMENT '被上报的商品（product.id，必为本站自定义商品）',
  `submitter_staff_id` bigint DEFAULT NULL COMMENT '上报人（站长）；取不到则 NULL，只影响追溯',
  `note` varchar(200) DEFAULT NULL COMMENT '站长补充说明（规格/品牌/进货渠道等）',
  `status` tinyint NOT NULL DEFAULT '0' COMMENT '0 待处理 / 1 已纳入通用库 / 2 已驳回',
  `handle_note` varchar(200) DEFAULT NULL COMMENT '开发者处置说明',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_submission_status_time` (`status`,`create_time`),
  KEY `idx_submission_product` (`product_id`),
  KEY `idx_submission_station` (`station_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='站长自定义商品上报通用库登记表（平台侧人工处理，站长端只写只读自己的）';
CREATE TABLE IF NOT EXISTS `staff` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `name` varchar(50) NOT NULL,
  `phone` varchar(30) DEFAULT NULL,
  `openid` varchar(100) DEFAULT NULL,
  `password_hash` varchar(255) DEFAULT NULL,
  `role` varchar(30) NOT NULL DEFAULT 'DELIVERY' COMMENT '角色：STATION_MANAGER/DELIVERY',
  `station_id` bigint DEFAULT NULL COMMENT '所属水站 (NULL=未绑定水站)',
  `status` tinyint DEFAULT '1' COMMENT '1在职 2离职',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_staff_openid` (`openid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE IF NOT EXISTS `staff_bind_code` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `staff_id` bigint NOT NULL COMMENT '要绑定微信的员工（staff.id）',
  `station_id` bigint NOT NULL COMMENT '签发它的站长所属水站；用于审计「哪个站给谁发了码」',
  `code` varchar(16) NOT NULL COMMENT '一次性绑定码（6 位数字；用一次即废）',
  `expires_at` datetime NOT NULL COMMENT '过期时间（签发后 10 分钟）',
  `used_at` datetime DEFAULT NULL COMMENT '被使用的时间；NULL = 还没用过',
  `used_openid` varchar(64) DEFAULT NULL COMMENT '用掉它的那个微信 openid（留痕：谁绑的）',
  `created_by` bigint DEFAULT NULL COMMENT '签发人（staff.id，站长）',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_staff_bind_code` (`code`),
  KEY `idx_staff_bind_code_staff` (`staff_id`,`used_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE IF NOT EXISTS `staff_station_application` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `staff_id` bigint NOT NULL COMMENT '申请人 staff.id (必须 DELIVERY)',
  `station_id` bigint NOT NULL COMMENT '申请绑定/解绑的水站',
  `type` tinyint NOT NULL COMMENT '1=绑定申请, 2=解绑申请',
  `status` tinyint NOT NULL COMMENT '1=待审批, 2=已同意, 3=已拒绝, 4=已取消',
  `apply_note` varchar(200) DEFAULT NULL COMMENT '申请说明',
  `handle_staff_id` bigint DEFAULT NULL COMMENT '审批人 (水站 STATION_MANAGER)',
  `handle_note` varchar(200) DEFAULT NULL COMMENT '审批说明',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '申请时间',
  `handle_time` datetime DEFAULT NULL COMMENT '审批时间',
  PRIMARY KEY (`id`),
  KEY `idx_app_staff` (`staff_id`),
  KEY `idx_app_station_status` (`station_id`,`status`),
  KEY `idx_app_type_status` (`type`,`status`),
  KEY `fk_app_handle_staff` (`handle_staff_id`),
  CONSTRAINT `fk_app_handle_staff` FOREIGN KEY (`handle_staff_id`) REFERENCES `staff` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_app_staff` FOREIGN KEY (`staff_id`) REFERENCES `staff` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_app_station` FOREIGN KEY (`station_id`) REFERENCES `station` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='配送员-水站绑定/解绑申请审批';
CREATE TABLE IF NOT EXISTS `station` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `name` varchar(100) NOT NULL,
  `phone` varchar(30) DEFAULT NULL,
  `address` varchar(200) DEFAULT NULL,
  `status` tinyint DEFAULT '1' COMMENT '1营业 2停业（硬状态：停业会真的拒绝下单，且不在公开选站列表里）',
  `operating_status` tinyint NOT NULL DEFAULT '3' COMMENT '营业软状态（不阻断下单，只给顾客提示）: 1正常运营 2休息中 3待上线(新站默认) 4暂停配送可预约; 见 constant/StationOperatingStatus',
  `status_note` varchar(100) DEFAULT NULL COMMENT '站长留言：配合营业状态的一句话说明，展示给顾客（≤100字）',
  `status_update_time` datetime DEFAULT NULL COMMENT '营业状态最近一次修改时间',
  `business_opens_at` time NOT NULL DEFAULT '08:00:00' COMMENT '每日开门时间',
  `business_closes_at` time NOT NULL DEFAULT '17:00:00' COMMENT '每日打烊时间，可跨夜',
  `open_delivery_minutes` int NOT NULL DEFAULT '60' COMMENT '营业中接单后的配送分钟数',
  `closed_delivery_hours` int NOT NULL DEFAULT '2' COMMENT '打烊接单后从下次开门起算的配送小时数',
  `closed_delivery_minutes` int DEFAULT NULL COMMENT '打烊接单后从下次开门起算的配送分钟数',
  `lat` decimal(10,6) DEFAULT NULL COMMENT '纬度（站长地图选点；NULL=未设置，配送范围校验会跳过）',
  `lng` decimal(10,6) DEFAULT NULL COMMENT '经度（站长地图选点；NULL=未设置，配送范围校验会跳过）',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE IF NOT EXISTS `station_exception_config` (
  `station_id` bigint NOT NULL COMMENT 'Station ID',
  `compensation_priority` json DEFAULT NULL COMMENT 'Compensation priority: ["REFUND_TICKET","REFUND_CASH","WAIVE_DEPOSIT"]',
  `auto_suggest_rules` json DEFAULT NULL COMMENT 'Auto suggest rules',
  `notify_templates` json DEFAULT NULL COMMENT 'Notification templates',
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT 'Update time',
  PRIMARY KEY (`station_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='Station exception config table';
-- 站级配送计费配置（v35）：起送量 / 配送范围 / 运费 / 楼层费。
-- **无行 = 未配置**，代码用 StationDeliveryConfig.defaults() 兜底成「全 0、不拦单、只提示」，
-- 所以存量水站的行为与升级前完全一致。算出来的钱落 orders.delivery_fee / floor_fee（下单快照），
-- 不落本表 —— 站长改配置不能改到历史订单的金额。
CREATE TABLE IF NOT EXISTS `station_delivery_config` (
  `station_id` bigint NOT NULL COMMENT '水站ID（一站一行）',
  `min_order_buckets` int DEFAULT NULL COMMENT '起送桶数（与 min_order_amount 取或；都为空=不限）',
  `min_order_amount` decimal(10,2) DEFAULT NULL COMMENT '起送金额（水费口径，不含押金与运费）',
  `min_order_mode` varchar(10) NOT NULL DEFAULT 'WARN' COMMENT '未达起送量: WARN仅提示 / REJECT不接单 / FEE加收费用; 见 constant/DeliveryLimitMode',
  `min_order_fee` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT 'FEE 模式下未达起送量的加收金额',
  `delivery_radius_m` int DEFAULT NULL COMMENT '配送半径(米); NULL=不限范围',
  `over_radius_mode` varchar(10) NOT NULL DEFAULT 'WARN' COMMENT '超范围: WARN / REJECT / FEE',
  `remote_fee` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT 'FEE 模式下超范围的加收金额',
  `base_delivery_fee` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT '基础配送费(未达免运费门槛时收)',
  `free_delivery_buckets` int DEFAULT NULL COMMENT '免运费桶数门槛(与金额门槛取或; 都为空=一直收基础配送费)',
  `free_delivery_amount` decimal(10,2) DEFAULT NULL COMMENT '免运费金额门槛(水费口径)',
  `floor_free_level` int NOT NULL DEFAULT '1' COMMENT '免费楼层(此层及以下不收楼层费)',
  `floor_fee_per_level` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT '每超一层加收金额; 0=本站不收楼层费',
  `floor_fee_mode` varchar(10) NOT NULL DEFAULT 'PER_ORDER' COMMENT '楼层费口径: PER_ORDER按单 / PER_BUCKET按桶; 见 constant/FloorFeeMode',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`station_id`),
  CONSTRAINT `fk_sdc_station` FOREIGN KEY (`station_id`) REFERENCES `station` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='站级配送计费配置(起送量/配送范围/运费/楼层费); 无行=未配置, 等同全0不拦单';
-- 配送员计件单价（v37）：product_id=0 表示该站默认价。
-- 与外卖平台的关键差别：**发钱的是站长不是平台**，所以这是站内台账，没有平台结算单/佣金/骑手钱包；
-- 计件单位是**桶**不是单（一单常 1~3 桶）。
CREATE TABLE IF NOT EXISTS `staff_piece_rate` (
  `station_id` bigint NOT NULL COMMENT '水站ID',
  `product_id` bigint NOT NULL DEFAULT '0' COMMENT '商品ID; 0=该站默认价（按商品可单独定价，18.9L 与 5L 搬运成本不同）',
  `per_bucket_amount` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT '每送一桶的计件价; 0=本站不计件',
  `floor_bonus_per_level` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT '无电梯时每超一层的补贴; 0=不补',
  `floor_free_level` int NOT NULL DEFAULT '1' COMMENT '免费楼层（此层及以下不补）',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`station_id`,`product_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='站级配送计件单价';
-- 站长自定义工资条目（v44）：加项/扣项字典。为什么要有它见 migration_v44 文件头。
-- ⚠️ uk 建在 (station_id, name) 上：同站两个"高温补贴"会让月底汇总直接对不上账。
CREATE TABLE IF NOT EXISTS `staff_earning_item` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `station_id` bigint NOT NULL COMMENT '所属水站',
  `name` varchar(20) NOT NULL COMMENT '条目名称（如 迟到扣款 / 高温补贴）',
  `direction` tinyint NOT NULL DEFAULT '1' COMMENT '方向: 1=加项(补钱) 2=扣项(扣钱); 调用方一律传正数金额',
  `status` tinyint NOT NULL DEFAULT '1' COMMENT '1 启用 0 停用; 停用只挡新录入，历史流水照旧',
  `sort` int NOT NULL DEFAULT '0' COMMENT '展示顺序（小的在前）',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_earning_item_name` (`station_id`,`name`) COMMENT '同站条目名不得重复',
  KEY `idx_earning_item_station` (`station_id`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='站长自定义工资条目(加项/扣项字典)';
-- 配送员收益明细（v37）：一行一个动作，工钱走独立对账等式 E-PAY，**不进客户对账**。
-- ⚠️ auto_uk 的 NULL 是**有意**的：order_id 为 NULL = 人工录入，本来就允许无限多条。
-- 自动收益（完成配送时产生）必须幂等，由 uk_earning_auto 兜底；调整单另由 uk_earning_adjustment 兜底。
-- 这与 uk_ticket_consume / uk_payment_active_order 那个"NULL 导致零保护"的坑形状相同但语义相反。
CREATE TABLE IF NOT EXISTS `staff_earning` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `station_id` bigint NOT NULL COMMENT '结算站 = 履约站(delivery_station_id)：工钱是履约成本，跟出车的人走',
  `staff_id` bigint NOT NULL COMMENT '收益归属人（实际完成配送的人）',
  `order_id` bigint DEFAULT NULL COMMENT '关联订单；NULL=人工调整',
  `kind` varchar(32) NOT NULL COMMENT 'DELIVERY_BUCKET/RETURN_BUCKET/FLOOR_BONUS/ORDER_BONUS/PENALTY/ADJUST; 见 constant/EarningKind',
  `product_id` bigint NOT NULL DEFAULT '0' COMMENT '商品ID（送桶/回桶按商品分行的用）; 0=与商品无关（楼层/单奖/扣减/人工调整）',
  `qty` int DEFAULT NULL COMMENT '数量（桶数/层数）',
  `unit_amount` decimal(10,2) DEFAULT NULL COMMENT '单价快照',
  `amount` decimal(10,2) NOT NULL COMMENT '金额; 扣减类为负数（方向由 kind 决定）',
  `payroll_id` bigint DEFAULT NULL COMMENT '已结算时写入所属结算单; NULL=未结算',
  `adjustment_id` bigint DEFAULT NULL COMMENT '来源资产调整单（人工调整场景的幂等键）',
  `item_id` bigint DEFAULT NULL COMMENT '自定义工资条目ID(v44); NULL=非按条目录入（老数据与自由文本调整）',
  `item_name` varchar(20) DEFAULT NULL COMMENT '条目名称快照(v44): 条目改名不改写已发生的工资历史',
  `note` varchar(200) DEFAULT NULL,
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `auto_uk` varchar(128) GENERATED ALWAYS AS ((case when `order_id` is null then NULL else concat(`order_id`,'-',`staff_id`,'-',`kind`,'-',`product_id`) end)) STORED COMMENT '自动收益去重键(含 product_id); NULL 是有意的=人工录入允许无限多条',
  `idempotency_key` varchar(64) COLLATE utf8mb4_bin DEFAULT NULL COMMENT '人工录入意图键',
  `request_digest` char(64) DEFAULT NULL COMMENT '人工录入内容摘要',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_earning_auto` (`auto_uk`),
  UNIQUE KEY `uk_earning_adjustment` (`adjustment_id`,`staff_id`,`kind`),
  KEY `idx_earning_staff_time` (`station_id`,`staff_id`,`create_time`),
  KEY `idx_earning_payroll` (`payroll_id`),
  UNIQUE KEY `uk_earning_intent` (`station_id`,`idempotency_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='配送员收益明细; 工钱走独立等式不进客户对账';
-- 配送员工资结算单（v37）：草稿 → 已确认 → 已发放。
-- 「算出来」与「发出去」必须分开：只有一个状态时，站长改一条明细就会悄悄改掉已经发过的钱。
CREATE TABLE IF NOT EXISTS `staff_payroll` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `payroll_no` varchar(32) NOT NULL COMMENT '单据号 PRyyyymmdd-000001（拿到自增 id 后生成，与押金条 DP 同款）',
  `station_id` bigint NOT NULL,
  `staff_id` bigint NOT NULL,
  `period_start` date NOT NULL COMMENT '结算期间起（含）',
  `period_end` date NOT NULL COMMENT '结算期间止（含）',
  `total_amount` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT '本期合计; 必须等于本期明细之和（对账 E-PAY）',
  `status` tinyint NOT NULL DEFAULT '1' COMMENT '1 草稿 2 已确认 3 已发放',
  `paid_time` datetime DEFAULT NULL COMMENT '发钱时间（线下转账/现金，系统只留痕）',
  `operator_id` bigint DEFAULT NULL,
  `note` varchar(200) DEFAULT NULL,
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_payroll_no` (`payroll_no`),
  UNIQUE KEY `uk_payroll_period` (`station_id`,`staff_id`,`period_start`,`period_end`) COMMENT '同一人同一期间只能有一张结算单 —— 防止重复结算',
  KEY `idx_payroll_station_status` (`station_id`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='配送员工资结算单; 确认后明细锁定';
CREATE TABLE IF NOT EXISTS `ticket_account` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `customer_id` bigint NOT NULL,
  `remain_quantity` int NOT NULL DEFAULT '0' COMMENT '剩余水票数',
  `right_amount` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT '剩余水票的金额价值 = Σ ticket_lot.remain_qty × unit_price（派生值，真相源是 ticket_lot）',
  `product_id` bigint NOT NULL DEFAULT '0',
  `station_id` bigint NOT NULL COMMENT '所属水站ID',
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_customer_product_station` (`customer_id`,`product_id`,`station_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE IF NOT EXISTS `ticket_record` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `customer_id` bigint NOT NULL,
  `increase_qty` int DEFAULT '0' COMMENT '增加数量',
  `decrease_qty` int DEFAULT '0' COMMENT '消费数量',
  `order_id` bigint DEFAULT NULL COMMENT '关联订单',
  -- [v70] 客户端幂等键：站长手工扣票（/api/tickets/consume 不传 orderId）没有订单可依，
  -- 而 uk_ticket_consume(order_id, product_id, source) 在 order_id IS NULL 时零保护
  -- （MySQL 唯一键中 NULL 互不冲突）。NULL = 不参与防重（存量行与所有订单内扣票都走 NULL）。
  -- 形状照抄 v33（payment_record.idempotency_key），见 migration_v70。
  `idempotency_key` varchar(64) DEFAULT NULL COMMENT '客户端幂等键（站长手工扣票等无订单扣票用）；NULL=不参与防重。见 migration_v70',
  `source` varchar(50) DEFAULT NULL COMMENT '来源：购买/赠送/消费',
  `ticket_source` tinyint DEFAULT '1' COMMENT '票据来源: 1=线上 2=线下',
  `unit_price` decimal(10,2) DEFAULT NULL COMMENT '本次变动的单价（购买=实付均价；消耗=所消耗批次的加权均价；退款=回补批次单价）',
  `ticket_lot_id` bigint DEFAULT NULL COMMENT '关联的水票批次；仅当本次变动只涉及一个批次时有值，跨批次为 NULL（看 unit_price 的加权均价）',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `product_id` bigint NOT NULL DEFAULT '0',
  `station_id` bigint DEFAULT NULL,
  `adjustment_id` bigint DEFAULT NULL COMMENT '站长资产调整单ID（station_adjustment.id），NULL=非调整产生',
  PRIMARY KEY (`id`),
  -- [DEF-3] 原为 UNIQUE KEY uk_ticket_consume(order_id,product_id)，同一订单同一商品
  -- 只能有一条流水：取消水票已付订单时 refundTicket 要插入一条 source='退款' 的回补流水，
  -- 与已有的 source='消费' 消费流水撞唯一键（Duplicate entry 'N-M'），取消直接失败。
  -- 纳入 source 后，消费/退款各一条互不冲突；同时"消费"维度仍唯一，
  -- 仍能兜底并发双扣（consumeTicket 捕获 DuplicateKeyException 幂等跳过）。
  UNIQUE KEY `uk_ticket_consume` (`order_id`,`product_id`,`source`),
  -- [v70] 无订单扣票（站长手工扣票）的唯一兜底：uk_ticket_consume 上面那条对 order_id IS NULL
  -- 【零保护】。必须带 customer_id —— 只按 key 唯一会让客户端传别人的 key 取回别人的流水。
  -- idempotency_key 为 NULL 时整行不参与唯一性判定，故存量行与订单内扣票完全不受影响。
  UNIQUE KEY `uk_ticket_consume_idem` (`customer_id`,`idempotency_key`),
  -- [AQ-ADJ] 调整单幂等键。注意 uk_ticket_consume 对调整记录【零保护】：
  -- 调整场景 order_id 为 NULL，而 MySQL 唯一键中 NULL 互不冲突。
  UNIQUE KEY `uk_ticket_adjustment` (`adjustment_id`,`product_id`,`source`),
  KEY `idx_ticket_record_station` (`station_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
-- 水票档位套餐（v36）：站级定价结构（10/20/100 张一组，越买越便宜）。
-- **不是促销引擎** —— 永远可买、不叠加、不互斥，所以不需要活动/优先级/退款摊分那一套。
-- 档位是站级的：全局档位会让 A 站买的票在 B 站有价差。
CREATE TABLE IF NOT EXISTS `ticket_package` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `station_id` bigint NOT NULL COMMENT '水站ID（档位是站级的，不是全局的）',
  `product_id` bigint NOT NULL COMMENT '商品ID',
  `qty` int NOT NULL COMMENT '本档张数（10 / 20 / 100）',
  `price` decimal(10,2) NOT NULL COMMENT '本档总价',
  `unit_price` decimal(10,2) NOT NULL COMMENT '均价 = price / qty（冗余落库，用于快照与展示，避免每次相除）',
  `title` varchar(50) DEFAULT NULL COMMENT '展示名（如「100 张超值装」），可空则前端按张数生成',
  `status` tinyint NOT NULL DEFAULT '1' COMMENT '1 上架 0 下架',
  `sort` int NOT NULL DEFAULT '0' COMMENT '排序（小的在前）',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_ticket_package` (`station_id`,`product_id`,`qty`),
  KEY `idx_ticket_package_station_product` (`station_id`,`product_id`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='水票档位套餐(站级定价结构, 非促销引擎)';
-- 水站「统一折扣」档位（v58，2026-09-20）：产品口径「统一水票在站长端是特殊化的，但在用户端
-- 看起来没区别，执行上也不是统一定价，而是对应水怎么统一打折、统一打几折的区别，不是专门卖统一水票」。
-- ⇒ 「统一」统一的是**折扣率**（站级一处配），价格按**各款水自己的水票价**折算。
-- 本表只存折扣、**不存价格** —— 存价格就立刻会与"各款水的价"分叉（v54 把统一票做成"站级一个价"，
-- 就是这么错的）。判据链：该商品 `inventory.ticket_enabled=1` → 走**定制**（散买按站级水票价、
-- 档位按 ticket_package 的绝对价目表）；否则本站有**上架**的统一折扣档 → 走**统一折扣**。
CREATE TABLE IF NOT EXISTS `station_ticket_discount` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `station_id` bigint NOT NULL COMMENT '水站ID（折扣是站级设置）',
  `qty` int NOT NULL COMMENT '本档张数（如 10 / 30 / 100）',
  `discount_per_mille` int NOT NULL COMMENT '折扣千分比：950 = 9.5 折、900 = 9 折（整数运算，避免浮点误差）',
  `title` varchar(32) DEFAULT NULL COMMENT '展示名（可空；为空时一律按「N 张 X 折」生成，不要前后端各写一套）',
  `status` tinyint DEFAULT '1' COMMENT '1 上架 0 下架。本站有没有上架的档位 = 统一折扣是否生效（不另设开关列）',
  `sort` int DEFAULT '0' COMMENT '排序，小的在前',
  `create_time` datetime DEFAULT NULL,
  `update_time` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_station_ticket_discount` (`station_id`,`qty`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='水站统一折扣档位(v58): 某款水没有自己的定制票时, 按这张表把该款水的价打折卖票';
-- 水票批次（v36）：单价快照，照抄 customer_barrel_lot 的模型。
-- 为什么必须有：档位意味着票价分段，站长改了档位价之后，「客户账户里已买的票值多少钱」
-- 与「退票按什么价退」就无从回答。桶账早就解决过同一问题（"2026 年 30 元买的，2027 年退就退 30 元"）。
CREATE TABLE IF NOT EXISTS `ticket_lot` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `lot_no` varchar(32) NOT NULL COMMENT '批次号 TMyyyymmdd-000001（拿到自增 id 后生成，与押金条 DP 同款）',
  `customer_id` bigint NOT NULL,
  `station_id` bigint NOT NULL,
  `product_id` bigint NOT NULL,
  `unit_price` decimal(10,2) NOT NULL COMMENT '买入当时单价快照（档位均价）—— 退票按它退，不按退时的当前价',
  `qty` int NOT NULL COMMENT '本批张数',
  `remain_qty` int NOT NULL COMMENT '剩余未退张数',
  `source_type` tinyint NOT NULL DEFAULT '1' COMMENT '1 在线购买 2 历史迁移 3 人工补录 4 退款回补',
  `price_source` tinyint NOT NULL DEFAULT '1' COMMENT '1 实付均价 2 当时站级水票价 3 当前价推断(兜底)',
  `is_migrated` tinyint NOT NULL DEFAULT '0' COMMENT '1=历史迁移/单价为推断，退票需二次确认',
  `payment_record_id` bigint DEFAULT NULL COMMENT '来源支付流水（在线购买）',
  `status` tinyint NOT NULL DEFAULT '1' COMMENT '1 有效 2 已退完 3 作废',
  `operator_id` bigint DEFAULT NULL,
  `note` varchar(200) DEFAULT NULL,
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_ticket_lot_no` (`lot_no`),
  KEY `idx_ticket_lot_owner` (`customer_id`,`station_id`,`product_id`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='水票批次(单价快照); 余额的真相源是 Σ remain_qty';
CREATE TABLE IF NOT EXISTS `user_token` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL COMMENT '用户ID',
  `user_type` varchar(20) NOT NULL COMMENT '用户类型: staff / customer',
  `refresh_token` varchar(500) NOT NULL COMMENT 'refresh_token字符串',
  `expire_time` datetime NOT NULL COMMENT '过期时间',
  `device_info` varchar(100) DEFAULT NULL COMMENT '设备标识',
  `session_id` char(36) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL COMMENT '员工会话标识，历史凭据为NULL',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_user_token_session` (`session_id`),
  KEY `idx_user` (`user_id`,`user_type`),
  KEY `idx_refresh_token` (`refresh_token`),
  KEY `idx_expire` (`expire_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='用户Token表';

-- ============================================================
-- 站长资产调整单（人工补录 / 历史迁移 / 代客订正 的单据头）
-- 设计依据：站长资产调整单（单据头 + 反向单撤销 + 幂等键 + 纳入对账）。
--   注意：对应设计文档**不在本仓库内分发**，勿在其上写路径引用。
-- ============================================================
CREATE TABLE IF NOT EXISTS `station_adjustment` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `adjust_no` varchar(32) NOT NULL COMMENT '单据号 ADJyyyymmdd-000001',
  `station_id` bigint NOT NULL COMMENT '发起站=资产所属站；跨站一律拒绝',
  `customer_id` bigint NOT NULL,
  `product_id` bigint DEFAULT NULL COMMENT '桶类调整必填',
  `adjust_type` varchar(32) NOT NULL COMMENT 'BARREL_GRANT/BARREL_REVOKE/OVER_ADJUST/DEPOSIT_GRANT/DEPOSIT_DEDUCT/TICKET_GRANT/TICKET_DEDUCT',
  `qty` int DEFAULT NULL COMMENT '桶/水票数量（绝对值，方向由 adjust_type 决定）',
  `amount` decimal(10,2) DEFAULT NULL COMMENT '押金金额（正数，方向由 adjust_type 决定）',
  `unit_price` decimal(10,2) DEFAULT NULL COMMENT '补录单价快照（桶权益用）',
  `price_source` tinyint DEFAULT NULL COMMENT '1订单实付 2当时商品押金 3当前商品押金(推断)',
  `is_migrated` tinyint NOT NULL DEFAULT '0' COMMENT '1=历史迁移（单价为推断，退款需二次确认）',
  `reason` varchar(200) NOT NULL COMMENT '调整原因（必填）',
  `evidence` varchar(500) DEFAULT NULL COMMENT '证据图 objectName，逗号分隔',
  `before_snapshot` varchar(500) DEFAULT NULL COMMENT '执行前快照 JSON',
  `after_snapshot` varchar(500) DEFAULT NULL COMMENT '执行后快照 JSON',
  `status` varchar(16) NOT NULL DEFAULT 'PENDING' COMMENT 'PENDING/EFFECTIVE/REVERSED/REJECTED',
  `client_token` varchar(64) NOT NULL COMMENT '客户端幂等键',
  `operator_id` bigint NOT NULL COMMENT '发起人（站长）',
  `executor_id` bigint DEFAULT NULL COMMENT '执行人',
  `reverses` bigint DEFAULT NULL COMMENT '本单是反冲哪张单',
  `reversed_by` bigint DEFAULT NULL COMMENT '本单被哪张单反冲',
  `execute_time` datetime DEFAULT NULL,
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_adjust_no` (`adjust_no`),
  UNIQUE KEY `uk_adjust_client_token` (`client_token`),
  KEY `idx_adjust_station_time` (`station_id`,`create_time`),
  KEY `idx_adjust_customer` (`customer_id`,`station_id`),
  KEY `idx_adjust_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='站长资产调整单：人工补录/订正的唯一合法来源';

-- ============================================================
-- 对账结果落表（替代「只打日志」）
-- ============================================================
CREATE TABLE IF NOT EXISTS `reconciliation_result` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `run_date` date NOT NULL COMMENT '对账执行日',
  `check_key` varchar(64) NOT NULL COMMENT '检查项键（E3_rightVsLot / E5_physicalConservation 等）',
  `diff_count` int NOT NULL DEFAULT '0' COMMENT '不平条数',
  `level` varchar(8) NOT NULL DEFAULT 'ERROR' COMMENT 'ERROR/WARN',
  `sample_ids` varchar(500) DEFAULT NULL COMMENT '样本 id，供人工追查',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_recon_run_check` (`run_date`,`check_key`),
  KEY `idx_recon_date` (`run_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='对账结果：每日每检查项一行';

-- ============================================================
-- 分级告警（v30 引入）：按「谁该处理」投递
--   SYSTEM    = 系统故障 → 系统管理员（开发者）：对账不平 / 补偿失败 / 未预期 500
--   OPERATION = 运营故障 → 该水站站长：桶异常待处置 / 补偿已执行
--   投递方向由 constant/AlertType 决定；唯一写入口 service/impl/AlertServiceImpl。
--   ⚠️ 站长端只可查 alert_type='OPERATION' and station_id=本站（ManagerAlertController）；
--      系统告警没有 HTTP 入口，运维直接查表。
-- ============================================================
CREATE TABLE IF NOT EXISTS `alert_log` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `alert_type` varchar(16) NOT NULL COMMENT '告警归属：SYSTEM=系统故障(收件人=系统管理员) / OPERATION=运营故障(收件人=该站站长)；方向由 constant/AlertType 决定',
  `level` varchar(8) NOT NULL DEFAULT 'WARN' COMMENT 'ERROR/WARN/INFO',
  `source` varchar(64) NOT NULL COMMENT '产生位置（类/环节），排查时用来定位',
  `station_id` bigint DEFAULT NULL COMMENT '运营告警的收件水站；系统告警恒为 NULL（也是"不给站长看"的判据）',
  `staff_id` bigint DEFAULT NULL COMMENT '运营告警的收件站长；当时没有站长则为 NULL（只落库不丢）',
  `title` varchar(200) NOT NULL COMMENT '一句话摘要（人看的标题）',
  `content` text COMMENT '详情',
  `related_type` varchar(32) DEFAULT NULL COMMENT '关联业务对象类型，如 ORDER_BARREL_EXCEPTION',
  `related_id` bigint DEFAULT NULL COMMENT '关联业务对象 id',
  `notify_status` varchar(16) NOT NULL DEFAULT 'LOGGED' COMMENT 'LOGGED=只落库+日志 / PUSHED=已推送外部渠道 / FAILED=推送失败',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_alert_type_station_time` (`alert_type`,`station_id`,`create_time`),
  KEY `idx_alert_create_time` (`create_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='分级告警：系统故障→系统管理员；运营故障→水站站长';

SET FOREIGN_KEY_CHECKS = 1;


-- =============================================================================
-- 企业身份申请（v50）：客户申请 → 站长审核 → 转 customer_type=2 + 写 company_info。
-- 受 app.enterprise.enabled 开关控制（默认关闭）。正本说明见 migration_v50_enterprise_apply.sql。
-- =============================================================================
CREATE TABLE IF NOT EXISTS `customer_enterprise_apply` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `customer_id` bigint NOT NULL COMMENT '申请人（客户）',
  `station_id` bigint NOT NULL COMMENT '向哪个站申请（站长审核该站的申请）',
  `company_name` varchar(200) NOT NULL COMMENT '企业名称（必填）',
  `contact_person` varchar(100) DEFAULT NULL COMMENT '联系人',
  `contact_phone` varchar(100) DEFAULT NULL COMMENT '联系电话',
  `tax_no` varchar(64) DEFAULT NULL COMMENT '税号/统一社会信用代码（选填，先攒数据不对接开票）',
  `status` varchar(20) NOT NULL DEFAULT 'PENDING' COMMENT 'PENDING/APPROVED/REJECTED',
  `review_note` varchar(255) DEFAULT NULL COMMENT '站长审核备注（驳回原因等）',
  `reviewer_id` bigint DEFAULT NULL COMMENT '审核人（站长 staff.id）',
  `apply_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `review_time` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_ent_apply_station_status` (`station_id`,`status`),
  KEY `idx_ent_apply_customer` (`customer_id`,`station_id`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='企业身份申请（v50，受 app.enterprise.enabled 开关控制）';

-- =============================================================================
-- 站级企业身份提示阈值（v51）：两条**只算水**的口径，站长按站配。
--   · 桶数口径 = 本单桶装水(product.category=1)数量合计；金额口径 = 本单**水费**（不含押金/配送费/楼层费）。
--   · 两项都配 = 任一满足即提示；只配一项 = 只按那一项；两项都空 = 本站不提示。
--   · **无行 = 还没配过 → 用平台默认**（app.enterprise.large-order-barrels，默认 30 桶）；
--     **有行且两项空 = 站长明确表示本站不提示**。两者语义不同，别合并。
-- 正本说明见 migration_v51_station_enterprise_config.sql。
-- =============================================================================
CREATE TABLE IF NOT EXISTS `station_enterprise_config` (
  `station_id` bigint NOT NULL COMMENT '水站ID（一站一行）',
  `barrel_threshold` int DEFAULT NULL COMMENT '本单桶装水(product.category=1)达到该桶数即提示可申请企业身份；NULL=该项不启用',
  `water_amount_threshold` decimal(10,2) DEFAULT NULL COMMENT '本单水费达到该金额即提示（不含押金/配送费/楼层费）；NULL=该项不启用',
  `operator_id` bigint DEFAULT NULL COMMENT '最后修改人（站长 staff.id）',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`station_id`),
  CONSTRAINT `fk_sec_station` FOREIGN KEY (`station_id`) REFERENCES `station` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='站级企业身份提示阈值(v51); 无行=用平台默认, 有行且两项空=本站不提示';
-- =============================================================================
-- [v67] 站间结算台账 —— 跨站单的「谁欠谁、欠多少、什么时候算办完」
--   · 跨站外派单（归属 A / 履约 B）的**钱在 A**（`payment_record.station_id`=归属站）、
--     **营收算 B**（`coalesce(settle_station_id, delivery_station_id, station_id)`），
--     本表就是把这两者的差额记下来。正本说明见 migration_v67_inter_station_settlement.sql
--     与 `docs/design/31-站间结算算例-水票计价-决策件.md`（§6.2 算法 / §8 已拍板口径）。
--   · **金额由代码算好后写快照，本表不自算任何金额、不参与客户侧对账**；
--     两站净额相加恒为 0（闭合）是可作断言的不变式。
--   · `basis`：1 本单营收（非票单）/ 2 水票折算实付（默认）/ 3 水票按挂牌价（卖票站可选）。
--   · `fee_amount` **v67 不计入 amount**（「票覆盖的配送费/楼层费要不要一起结」仍是
--     `docs/design/31` §8.4 第 3 问，产品未答）—— 单独记一列，拍板后一个 UPDATE 即启用。
--   · 不加外键：与 `orders.station_id` / `barrel_record.station_id` 一致（本来就没有）。
-- =============================================================================
CREATE TABLE IF NOT EXISTS `inter_station_settlement` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `order_id` bigint NOT NULL COMMENT '订单ID（一单一笔，见 uk_inter_settle_order）',
  `from_station_id` bigint NOT NULL COMMENT '付款方 = 归属站（票钱/微信款收在它手上）',
  `to_station_id` bigint NOT NULL COMMENT '收款方 = 结算站 = coalesce(settle_station_id, delivery_station_id, station_id)（谁送谁收）',
  `amount` decimal(10,2) NOT NULL COMMENT '本单应付金额（一律正数；方向由 from→to 表达）',
  `basis` tinyint NOT NULL COMMENT '计价依据: 1本单营收(非票单,水费+配送费+楼层费) 2水票折算实付(默认) 3水票按挂牌价(卖票站可选)',
  `ticket_qty` int NOT NULL DEFAULT '0' COMMENT '本单用票张数（仅 basis=2/3）',
  `unit_price` decimal(10,4) DEFAULT NULL COMMENT '采用的单价快照（仅 basis=2/3）: 2=逐张 ticket_record.unit_price 求和后折算, 3=order_item.price',
  `fee_amount` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT '票覆盖的配送费+楼层费（仅 basis=2/3）; ⚠️ v67 不计入 amount —— 「费用要不要一起结」待拍板(docs/design/31 §8.4 第3问), 单独记以便拍板后一个 UPDATE 启用',
  `status` tinyint NOT NULL DEFAULT '1' COMMENT '1待结清 2已结清 3已冲销(订单取消)',
  `snapshot_time` datetime NOT NULL COMMENT '计价快照时间; 此后批次被消耗/回补都不改本行金额',
  `settled_time` datetime DEFAULT NULL COMMENT '**什么时候算办完**: 付款方登记结清的时间',
  `settled_by` bigint DEFAULT NULL COMMENT '登记结清的人（staff.id）',
  `settle_note` varchar(200) DEFAULT NULL COMMENT '结清凭据说明（转账流水号/经手人）—— 线下动作只留痕, 系统不假装打款',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_inter_settle_order` (`order_id`),
  KEY `idx_inter_settle_from` (`from_station_id`,`status`),
  KEY `idx_inter_settle_to` (`to_station_id`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='站间结算台账(v67): 跨站单的谁欠谁/欠多少/什么时候算办完; 金额由代码算, 本表只存快照, 不参与客户侧对账';

-- 2026-10-01：独立押金与权益分配。
-- 2026-10-01：独立押金与权益分配。只新增凭据，不推断/重发历史首次资格。
-- 部署顺序：保持 INDEPENDENT_BARREL_RIGHTS_ENABLED=false，应用结构后再启用新建业务。
-- 旧待配送/待退款单沿用原凭据；新订单以 ORDER 分配记录识别新口径。
CREATE TABLE IF NOT EXISTS barrel_right_purchase (
  id bigint NOT NULL AUTO_INCREMENT,
  customer_id bigint NOT NULL,
  station_id bigint NOT NULL,
  product_id bigint NOT NULL,
  quantity int NOT NULL,
  unit_price decimal(10,2) NOT NULL,
  amount decimal(10,2) NOT NULL,
  payment_id bigint NOT NULL,
  lot_id bigint DEFAULT NULL,
  idempotency_key varchar(64) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'PENDING',
  create_time datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(id), UNIQUE KEY uk_right_purchase_intent(customer_id,idempotency_key),
  UNIQUE KEY uk_right_purchase_payment(payment_id), UNIQUE KEY uk_right_purchase_lot(lot_id),
  KEY idx_right_purchase_owner(customer_id,station_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS barrel_return_detail (
  record_id bigint NOT NULL,
  customer_id bigint NOT NULL,
  station_id bigint NOT NULL,
  idempotency_key varchar(64) NOT NULL,
  pickup_mode varchar(16) NOT NULL COMMENT 'STORE / PICKUP / COMBINED',
  companion_order_id bigint DEFAULT NULL,
  required_barrels int NOT NULL DEFAULT 0,
  received_barrels int NOT NULL DEFAULT 0,
  pickup_fee decimal(10,2) NOT NULL DEFAULT 0,
  fee_payment_id bigint DEFAULT NULL,
  status varchar(16) NOT NULL DEFAULT 'APPLIED',
  approved_time datetime DEFAULT NULL,
  customer_confirmed_time datetime DEFAULT NULL,
  received_time datetime DEFAULT NULL,
  refund_due_time datetime DEFAULT NULL,
  note varchar(200) DEFAULT NULL,
  PRIMARY KEY(record_id), UNIQUE KEY uk_return_intent(customer_id,idempotency_key),
  UNIQUE KEY uk_return_fee_payment(fee_payment_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS barrel_return_lot_hold (
  record_id bigint NOT NULL, lot_id bigint NOT NULL, quantity int NOT NULL,
  unit_price decimal(10,2) NOT NULL, amount decimal(10,2) NOT NULL,
  PRIMARY KEY(record_id,lot_id), KEY idx_return_held_lot(lot_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS barrel_purchase_refund (
  payment_id bigint NOT NULL, purchase_id bigint NOT NULL,
  return_record_id bigint NOT NULL, amount decimal(10,2) NOT NULL,
  payout_id bigint DEFAULT NULL,
  legacy_return_record_id bigint GENERATED ALWAYS AS (IF(payout_id IS NULL,return_record_id,NULL)) STORED,
  PRIMARY KEY(payment_id), UNIQUE KEY uk_purchase_return(purchase_id,legacy_return_record_id),
  UNIQUE KEY uk_return_payout_source(purchase_id,return_record_id,payout_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS barrel_return_fee_refund (
  original_payment_id bigint NOT NULL PRIMARY KEY, refund_payment_id bigint NOT NULL UNIQUE,
  record_id bigint NOT NULL, amount decimal(10,2) NOT NULL, operator_id bigint NOT NULL,
  note varchar(500) NULL, create_time datetime NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS barrel_right_reservation (
  id bigint NOT NULL AUTO_INCREMENT,
  customer_id bigint NOT NULL,
  station_id bigint NOT NULL,
  product_id bigint NOT NULL,
  owner_type varchar(16) NOT NULL COMMENT 'ORDER / RETURN',
  owner_id bigint NOT NULL,
  quantity int NOT NULL,
  pickup_qty int NOT NULL DEFAULT 0 COMMENT '本请求占用的未领取/暂存容量',
  pending_qty int NOT NULL DEFAULT 0 COMMENT '尚未实收的本单补购数量',
  pending_pickup_qty int NOT NULL DEFAULT 0 COMMENT '尚未实收部分的预计领取量',
  status varchar(16) NOT NULL DEFAULT 'ACTIVE' COMMENT 'ACTIVE / RELEASED / DELIVERED / REFUNDED',
  create_time datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(id), UNIQUE KEY uk_right_reservation_owner(owner_type,owner_id,product_id),
  KEY idx_right_reservation_available(customer_id,station_id,product_id,status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- 拒付不扣押金、不撤权益；跨站资产冻结必须由资产站另行确认。
CREATE TABLE IF NOT EXISTS customer_refusal_case (
  order_id BIGINT NOT NULL PRIMARY KEY,
  exception_id BIGINT NOT NULL,
  customer_id BIGINT NOT NULL,
  asset_station_id BIGINT NOT NULL,
  debt_station_id BIGINT NOT NULL,
  asset_freeze_confirmed TINYINT NOT NULL DEFAULT 0,
  operator_id BIGINT NOT NULL,
  asset_confirmed_by BIGINT NULL,
  asset_confirmed_time DATETIME NULL,
  note VARCHAR(500) NULL,
  create_time DATETIME NOT NULL,
  KEY idx_refusal_customer (customer_id,asset_station_id,debt_station_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS consumption_refund (
  original_payment_id BIGINT NOT NULL, refund_payment_id BIGINT NOT NULL PRIMARY KEY,
  order_id BIGINT NOT NULL, scope VARCHAR(24) NOT NULL,
  water_amount DECIMAL(10,2) NOT NULL, delivery_fee DECIMAL(10,2) NOT NULL, floor_fee DECIMAL(10,2) NOT NULL,
  operator_id BIGINT NOT NULL, note VARCHAR(500) NULL, create_time DATETIME NOT NULL,
  KEY idx_consumption_original (original_payment_id), KEY idx_consumption_order (order_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS ticket_exit_refund (
  id BIGINT NOT NULL AUTO_INCREMENT,
  original_payment_id BIGINT NOT NULL,
  refund_payment_id BIGINT NOT NULL,
  idempotency_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  quantity INT NOT NULL,
  amount DECIMAL(10,2) NOT NULL,
  operator_id BIGINT NOT NULL,
  create_time DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_ticket_exit_refund_payment (refund_payment_id),
  UNIQUE KEY uk_ticket_exit_request (original_payment_id, idempotency_key),
  KEY idx_ticket_exit_original (original_payment_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS inter_station_recovery (
  order_id BIGINT NOT NULL PRIMARY KEY, from_station_id BIGINT NOT NULL, to_station_id BIGINT NOT NULL,
  amount DECIMAL(10,2) NOT NULL, status VARCHAR(16) NOT NULL,
  sender_confirmed_by BIGINT NULL, sender_confirmed_time DATETIME NULL,
  receiver_confirmed_by BIGINT NULL, receiver_confirmed_time DATETIME NULL,
  note VARCHAR(500) NULL, create_time DATETIME NOT NULL,
  KEY idx_recovery_parties (from_station_id,to_station_id,status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS dispatch_agreement (
    offer_version BIGINT NOT NULL DEFAULT 1 COMMENT '外派报价轮次版本',
  order_id BIGINT NOT NULL PRIMARY KEY, source_station_id BIGINT NOT NULL, target_station_id BIGINT NULL,
  service_amount DECIMAL(10,2) NOT NULL, net_barrels INT NOT NULL, barrel_mode VARCHAR(24) NOT NULL,
  actual_net_barrels INT NULL, actual_barrel_items VARCHAR(2000) NULL,
  barrel_disputed TINYINT NOT NULL DEFAULT 0, dispute_note VARCHAR(500) NULL,
  resolution_note VARCHAR(500) NULL, resolution_proposed_by BIGINT NULL, resolution_confirmed_by BIGINT NULL,
  source_barrel_confirmed_by BIGINT NULL, target_barrel_confirmed_by BIGINT NULL,
  barrel_amount DECIMAL(10,2) NOT NULL, barrel_items VARCHAR(2000) NOT NULL, status VARCHAR(24) NOT NULL,
  quoted_by BIGINT NULL, accepted_by BIGINT NULL, accepted_time DATETIME NULL,
  closed_by BIGINT NULL, closed_time DATETIME NULL, close_note VARCHAR(500) NULL,
  note VARCHAR(500) NULL, create_time DATETIME NOT NULL,
  KEY idx_dispatch_parties (source_station_id,target_station_id,status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 随单押金与独立购买并存。仅增表/列，不改写任何历史订单或资产。
-- 执行前备份并核实目标；先安装结构，再部署一致后端与小程序。
CREATE TABLE IF NOT EXISTS order_barrel_purchase (
  id bigint NOT NULL AUTO_INCREMENT,
  order_id bigint NOT NULL, customer_id bigint NOT NULL, station_id bigint NOT NULL,
  product_id bigint NOT NULL, quantity int NOT NULL,
  unit_price decimal(10,2) NOT NULL, amount decimal(10,2) NOT NULL,
  payment_id bigint DEFAULT NULL, lot_id bigint DEFAULT NULL,
  refunded_qty int NOT NULL DEFAULT 0, refunded_amount decimal(10,2) NOT NULL DEFAULT 0,
  status varchar(16) NOT NULL DEFAULT 'PENDING',
  PRIMARY KEY(id), UNIQUE KEY uk_order_barrel_product(order_id,product_id),
  UNIQUE KEY uk_order_barrel_lot(lot_id), KEY idx_order_barrel_payment(payment_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS order_barrel_refund (
  id bigint NOT NULL AUTO_INCREMENT, purchase_id bigint NOT NULL,
  original_payment_id bigint NOT NULL, refund_payment_id bigint NOT NULL,
  return_record_id bigint DEFAULT NULL, quantity int NOT NULL, amount decimal(10,2) NOT NULL,
  reason varchar(16) NOT NULL COMMENT 'CANCEL / RETURN',
  payout_id bigint DEFAULT NULL,
  legacy_return_record_id bigint GENERATED ALWAYS AS (IF(payout_id IS NULL,return_record_id,NULL)) STORED,
  PRIMARY KEY(id), UNIQUE KEY uk_order_barrel_refund(refund_payment_id,purchase_id),
  UNIQUE KEY uk_order_barrel_return(purchase_id,legacy_return_record_id),
  UNIQUE KEY uk_return_payout_source(purchase_id,return_record_id,payout_id),
  KEY idx_order_barrel_original(original_payment_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- v76: only new evidence/request records; no historical acceptance or account changes.
CREATE TABLE IF NOT EXISTS agreement_document (
  version_id VARCHAR(90) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  audience VARCHAR(16) NOT NULL, document_type VARCHAR(16) NOT NULL,
  content_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  body_json LONGTEXT NOT NULL, create_time DATETIME NOT NULL,
  PRIMARY KEY(version_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS agreement_acknowledgement (
  id BIGINT NOT NULL AUTO_INCREMENT,
  actor_type VARCHAR(16) NOT NULL, actor_id BIGINT NOT NULL,
  version_id VARCHAR(90) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  event_type VARCHAR(48) NOT NULL, action_source VARCHAR(24) NOT NULL,
  create_time DATETIME NOT NULL,
  PRIMARY KEY(id), UNIQUE KEY uk_agreement_actor_version(actor_type,actor_id,version_id,event_type),
  KEY idx_agreement_actor(actor_type,actor_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS account_data_request (
  id BIGINT NOT NULL AUTO_INCREMENT,
  actor_type VARCHAR(16) NOT NULL, actor_id BIGINT NOT NULL,
  request_type VARCHAR(16) NOT NULL, note VARCHAR(500) NOT NULL DEFAULT '',
  idempotency_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  request_digest CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'SUBMITTED', create_time DATETIME NOT NULL,
  PRIMARY KEY(id), UNIQUE KEY uk_account_request_idem(actor_type,actor_id,idempotency_key),
  KEY idx_account_request_actor(actor_type,actor_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- v77：拒付纠错/资产解冻及退款争议结案。只新增审计与状态表，不改原款/原判断/资产事实。
-- 先核准完整目标并备份；本文件仅准备，真实库执行另行授权。基线由统一收尾者合并。
CREATE TABLE IF NOT EXISTS customer_refusal_resolution (
  order_id BIGINT NOT NULL PRIMARY KEY,
  judgment_revoked TINYINT NOT NULL DEFAULT 0,
  asset_freeze_released TINYINT NOT NULL DEFAULT 0,
  version BIGINT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS customer_refusal_action (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT NOT NULL,
  station_id BIGINT NOT NULL,
  operator_id BIGINT NOT NULL,
  actor_key VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  action VARCHAR(24) NOT NULL,
  reason VARCHAR(1000) NOT NULL,
  idempotency_key VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  request_digest VARCHAR(64) NOT NULL,
  from_version BIGINT NOT NULL,
  to_version BIGINT NOT NULL,
  create_time DATETIME NOT NULL,
  scope_json longtext DEFAULT NULL,
  UNIQUE KEY uk_refusal_action (actor_key,order_id,idempotency_key),
  KEY idx_refusal_action_order (order_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS refund_dispute (
  refund_type VARCHAR(24) NOT NULL,
  refund_id BIGINT NOT NULL,
  customer_id BIGINT NOT NULL,
  responsible_station_id BIGINT NOT NULL,
  status VARCHAR(16) NOT NULL,
  version BIGINT NOT NULL DEFAULT 0,
  last_result VARCHAR(1000) NULL,
  update_time DATETIME NOT NULL,
  PRIMARY KEY (refund_type,refund_id),
  KEY idx_refund_dispute_station (responsible_station_id,status,update_time),
  KEY idx_refund_dispute_customer (customer_id,update_time)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS refund_dispute_action (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  refund_type VARCHAR(24) NOT NULL,
  refund_id BIGINT NOT NULL,
  customer_id BIGINT NOT NULL,
  responsible_station_id BIGINT NOT NULL,
  actor_key VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  operator_id BIGINT NOT NULL,
  action VARCHAR(24) NOT NULL,
  reason VARCHAR(1000) NOT NULL,
  idempotency_key VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  request_digest VARCHAR(64) NOT NULL,
  from_version BIGINT NOT NULL,
  to_version BIGINT NOT NULL,
  create_time DATETIME NOT NULL,
  UNIQUE KEY uk_refund_dispute_action (actor_key,refund_type,refund_id,idempotency_key),
  KEY idx_refund_dispute_history (refund_type,refund_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- v78：原退还安排版本、变更审计与取消处理结果；新库无存量快照回填。
CREATE TABLE IF NOT EXISTS barrel_return_arrangement (
  record_id BIGINT NOT NULL PRIMARY KEY,
  initial_pickup_mode VARCHAR(16) NOT NULL,
  initial_companion_order_id BIGINT NULL,
  version INT NOT NULL DEFAULT 1,
  requires_confirmation TINYINT NOT NULL DEFAULT 0,
  confirmed_version INT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS barrel_return_arrangement_change (
  record_id BIGINT NOT NULL,
  version INT NOT NULL,
  actor_key VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  operator_id BIGINT NOT NULL,
  idempotency_key VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  request_digest VARCHAR(64) NOT NULL,
  reason VARCHAR(200) NOT NULL,
  before_snapshot JSON NOT NULL,
  after_snapshot JSON NOT NULL,
  create_time DATETIME NOT NULL,
  PRIMARY KEY(record_id,version),
  UNIQUE KEY uk_return_arrangement_action(actor_key,record_id,idempotency_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS order_cancel_result (
  request_id BIGINT NOT NULL PRIMARY KEY,
  result_note VARCHAR(300) NOT NULL,
  automatic TINYINT NOT NULL DEFAULT 0,
  operator_id BIGINT NOT NULL,
  create_time DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- C-13：客户提交时已确认，站长通过时同事务绑定/期初入账。
-- 只建旁表，不搬真实数据、不创建订单/付款、不自动运行。
CREATE TABLE IF NOT EXISTS historical_asset_claim (
  id BIGINT NOT NULL AUTO_INCREMENT,
  customer_id BIGINT NOT NULL,
  station_id BIGINT NOT NULL,
  client_token VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  request_digest VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  request_json JSON NOT NULL,
  status VARCHAR(16) COLLATE utf8mb4_bin NOT NULL DEFAULT 'PENDING',
  reviewer_id BIGINT NULL,
  review_note VARCHAR(500) NULL,
  create_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  review_time DATETIME NULL,
  active_customer_id BIGINT GENERATED ALWAYS AS
    (CASE WHEN status IN ('PENDING','APPROVED') THEN customer_id ELSE NULL END) STORED,
  PRIMARY KEY(id),
  UNIQUE KEY uk_asset_claim_token(customer_id,client_token),
  UNIQUE KEY uk_asset_claim_once(station_id,active_customer_id),
  KEY idx_asset_claim_pending(station_id,status,id),
  CONSTRAINT ck_asset_claim_status CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  CONSTRAINT ck_asset_claim_review CHECK
    ((status='PENDING' AND reviewer_id IS NULL AND review_time IS NULL)
     OR (status<>'PENDING' AND reviewer_id IS NOT NULL AND review_time IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- v86：历史认领的可选私有凭证，使用客户与申请凭据关联。
CREATE TABLE IF NOT EXISTS historical_asset_claim_photo (
  customer_id BIGINT NOT NULL,
  station_id BIGINT NOT NULL,
  client_token VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  object_name VARCHAR(512) NOT NULL,
  create_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (customer_id, client_token)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- v81: scoped dispute holds and actual partial refund evidence.
CREATE TABLE IF NOT EXISTS customer_refusal_freeze_scope (
  order_id bigint NOT NULL, product_id bigint NOT NULL,
  amount decimal(10,2) NOT NULL,
  PRIMARY KEY(order_id,product_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS barrel_return_payout (
  id bigint NOT NULL AUTO_INCREMENT, record_id bigint NOT NULL,
  actor_key varchar(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  request_key varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  request_digest char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  amount decimal(10,2) NOT NULL, payer_id bigint NOT NULL,
  final_payout tinyint NOT NULL DEFAULT 0, create_time datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  recorded_epoch_second bigint DEFAULT NULL, recorded_nano int DEFAULT NULL,
  PRIMARY KEY(id), UNIQUE KEY uk_return_payout_key(record_id,request_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- v82：逐笔实际消费退款的站间分担与不可变动作。
CREATE TABLE IF NOT EXISTS station_aftercare (
  refund_payment_id bigint NOT NULL, order_id bigint NOT NULL,
  refund_station_id bigint NOT NULL, other_station_id bigint NOT NULL,
  refund_amount decimal(10,2) NOT NULL, proposed_amount decimal(10,2) NOT NULL,
  proposed_station_id bigint NOT NULL, proposed_by bigint NOT NULL,
  reason varchar(1000) NOT NULL, status varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  agreed_by bigint DEFAULT NULL, agreed_time datetime DEFAULT NULL,
  paid_by bigint DEFAULT NULL, paid_time datetime DEFAULT NULL,
  create_time datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  update_time datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY(refund_payment_id), KEY idx_aftercare_order(order_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS station_aftercare_action (
  id bigint NOT NULL AUTO_INCREMENT, refund_payment_id bigint NOT NULL,
  actor_key varchar(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  request_key varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  request_digest char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  action varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  amount decimal(10,2) NOT NULL, reason varchar(1000) NOT NULL,
  from_version bigint NOT NULL, to_version bigint NOT NULL,
  create_time datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(id), UNIQUE KEY uk_aftercare_action(refund_payment_id,actor_key,request_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- v83：可信原成功时间与未知原请求；不回填历史时间。
CREATE TABLE IF NOT EXISTS payment_original_success (
 payment_id bigint NOT NULL, customer_id bigint NOT NULL, station_id bigint NOT NULL, order_id bigint DEFAULT NULL,
 amount decimal(10,2) NOT NULL, payer_total_cents int NOT NULL,
 binding_digest char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 transaction_digest char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 request_digest char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 success_epoch_second bigint NOT NULL, success_nano int NOT NULL,
 create_time datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(payment_id), UNIQUE KEY uk_original_success_tx(binding_digest,transaction_digest)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS payment_original_refund_hold (
 payment_id bigint NOT NULL, request_key varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 binding_reference varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 binding_digest char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 original_transaction_reference varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 original_amount decimal(10,2) NOT NULL, amount decimal(10,2) NOT NULL,
 currency char(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 request_digest char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 create_time datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(payment_id,request_key), UNIQUE KEY uk_original_refund_request(binding_digest,request_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Append-only non-financial exception resolution and customer-visible feedback replies.
-- No existing rows are changed. Check target and table absence/definition before execution.
CREATE TABLE IF NOT EXISTS case_handling_action (
 id bigint NOT NULL AUTO_INCREMENT,
 kind varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 case_id bigint NOT NULL,
 station_id bigint NOT NULL,
 actor_id bigint NOT NULL,
 version bigint NOT NULL,
 action varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 reason varchar(1000) NOT NULL,
 idempotency_key varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 request_digest varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 create_time datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(id),
 UNIQUE KEY uk_case_handling_version(kind,case_id,station_id,version),
 UNIQUE KEY uk_case_handling_request(kind,case_id,station_id,actor_id,idempotency_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- v90: ticket water + separately collected service fees; no historical money rewrite.
-- Install after verifying target and recoverable backup. CREATE only; no deletion/seed/payment.
CREATE TABLE IF NOT EXISTS order_ticket_payment (
 order_id BIGINT NOT NULL PRIMARY KEY,
 customer_id BIGINT NOT NULL, station_id BIGINT NOT NULL,
 water_amount DECIMAL(12,2) NOT NULL, delivery_fee DECIMAL(12,2) NOT NULL,
 floor_fee DECIMAL(12,2) NOT NULL, delivery_credit DECIMAL(12,2) NOT NULL DEFAULT 0,
 deposit_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
 cash_due DECIMAL(12,2) NOT NULL, cash_method INT NULL,
 voucher_payment_id BIGINT NULL,
 state VARCHAR(20) NOT NULL DEFAULT 'HELD',
 create_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 paid_time DATETIME NULL, cancel_time DATETIME NULL,
 KEY idx_ticket_payment_owner(customer_id,station_id,state)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS order_ticket_hold (
 id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
 order_id BIGINT NOT NULL, lot_id BIGINT NOT NULL, product_id BIGINT NOT NULL,
 quantity INT NOT NULL, unit_price DECIMAL(12,4) NOT NULL,
 state VARCHAR(20) NOT NULL DEFAULT 'HELD',
 create_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 update_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 UNIQUE KEY uk_order_ticket_lot(order_id,lot_id),
 KEY idx_ticket_hold_lot(lot_id,state), KEY idx_ticket_hold_order(order_id,state)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS ticket_delivery_offer (
 station_id BIGINT NOT NULL, product_id BIGINT NOT NULL,
 tier_kind VARCHAR(16) NOT NULL, tier_key BIGINT NOT NULL,
 enabled TINYINT NOT NULL DEFAULT 0,
 update_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 PRIMARY KEY(station_id,product_id,tier_kind,tier_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS ticket_delivery_benefit (
 payment_id BIGINT NOT NULL PRIMARY KEY,
 customer_id BIGINT NOT NULL, station_id BIGINT NOT NULL, product_id BIGINT NOT NULL,
 tier_kind VARCHAR(16) NOT NULL, tier_key BIGINT NOT NULL,
 state VARCHAR(20) NOT NULL DEFAULT 'PENDING',
 order_id BIGINT NULL,
 create_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 update_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 KEY idx_delivery_benefit_owner(customer_id,station_id,product_id,state),
 KEY idx_delivery_benefit_order(order_id,state)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- v92: exact delivery receipt provenance and explicit return allocation.
-- CREATE only. Verify target/backup and existing definitions first; never backfill old receipts.
-- v91 is reserved by the parallel ticket-refund repair; this migration has no v91 dependency.
CREATE TABLE IF NOT EXISTS barrel_delivery_receipt (
 record_id BIGINT NOT NULL,
 input_kind VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 create_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(record_id),
 CONSTRAINT chk_delivery_receipt_kind CHECK (input_kind IN ('ITEMIZED','SINGLE_PRODUCT_TOTAL'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='逐商品实收来源凭据；历史按比例分摊流水不回填';
CREATE TABLE IF NOT EXISTS barrel_return_delivery_allocation (
 return_record_id BIGINT NOT NULL,
 delivery_record_id BIGINT NOT NULL,
 quantity INT NOT NULL,
 operator_id BIGINT NOT NULL,
 create_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(return_record_id),
 KEY idx_return_delivery_source(delivery_record_id,return_record_id),
 CONSTRAINT chk_return_delivery_quantity CHECK (quantity > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='原退还申请引用已入账配送实收；不再次改实物或原退款批次';

CREATE TABLE IF NOT EXISTS product_image_library (
  image_key VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT '图库稳定键',
  label VARCHAR(120) NOT NULL COMMENT '站长选图名称',
  brand VARCHAR(80) DEFAULT NULL,
  spec VARCHAR(80) DEFAULT NULL COMMENT '含包装数；规格未核实时为空或只写已核对部分',
  image_ref VARCHAR(500) NOT NULL COMMENT '已发布：包内路径或持久图片引用；参考：素材包相对路径',
  source_kind VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  source_url VARCHAR(512) DEFAULT NULL COMMENT '原始出处页面；用户提供的文件留空',
  source_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  asset_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  review_note VARCHAR(255) DEFAULT NULL COMMENT '规格、包装或使用范围的复核说明',
  published TINYINT NOT NULL DEFAULT 0,
  sort_order SMALLINT NOT NULL DEFAULT 0,
  PRIMARY KEY (image_key),
  KEY idx_product_image_published (published, sort_order, image_key),
  CONSTRAINT chk_product_image_published CHECK (published IN (0,1)),
  CONSTRAINT chk_product_image_source CHECK (source_kind IN ('internal','manufacturer','merchant','user')),
  CONSTRAINT chk_product_image_reference CHECK (published = 0 OR image_ref NOT LIKE 'catalog-image-assets/%')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='平台商品图库；参考素材不向站长或顾客展示';

-- 初次部署保持旧预设可用，不依赖小程序先更新。历史引用不改。
INSERT INTO product_image_library (image_key,label,brand,image_ref,source_kind,source_url,published,sort_order) VALUES
  ('barrel-neutral-template','通用桶装水示意图',NULL,'/assets/product/barrel-neutral-template.webp','internal',NULL,1,10),
  ('pulisi-purified-photo','普利思 · 纯净水','普利思','catalog-sample-20261023-pulisi-purified-87bf702c165d.png','manufacturer','https://www.pulisi.com/product/128.html',1,20),
  ('pulisi-spring-photo','普利思 · 天然泉水','普利思','catalog-sample-20261023-pulisi-spring-f576447ab103.png','manufacturer','https://www.pulisi.com/product/130.html',1,30),
  ('pulisi-mineral-photo','普利思 · 天然矿泉水','普利思','catalog-sample-20261023-pulisi-mineral-cef12b0ef29a.png','manufacturer','https://www.pulisi.com/product/129.html',1,40)
ON DUPLICATE KEY UPDATE image_key = product_image_library.image_key;

CREATE TABLE IF NOT EXISTS trial_registered_account (
  account VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  password_hash VARCHAR(60) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_type VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id BIGINT NOT NULL,
  station_id BIGINT DEFAULT NULL,
  invite_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (account),
  UNIQUE KEY uk_trial_registered_identity (user_type, user_id),
  UNIQUE KEY uk_trial_registered_invite (invite_hash),
  CONSTRAINT chk_trial_registered_role CHECK (
    (user_type = 'customer' AND station_id IS NULL)
    OR (user_type = 'staff' AND station_id IS NOT NULL AND station_id > 0)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
