-- Run before deploying the quantity-tier backend. NULL retains the existing retail terms.
SET @af_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='inventory' AND COLUMN_NAME='promotion_tiers_json');
SET @af_ddl = IF(@af_exists=0,
 'ALTER TABLE inventory ADD COLUMN promotion_tiers_json JSON DEFAULT NULL COMMENT ''本站按销售件数计算的零售单价档位''', 'SELECT 1');
PREPARE af_retail_tiers FROM @af_ddl;
EXECUTE af_retail_tiers;
DEALLOCATE PREPARE af_retail_tiers;
