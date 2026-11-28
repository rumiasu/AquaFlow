-- Station-scoped membership lives on the unique inventory row; independent offers remain intact.
SET @af_exists=(SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='inventory' AND column_name='promotion_group_id');
SET @af_ddl=IF(@af_exists=0,'ALTER TABLE inventory ADD COLUMN promotion_group_id varchar(36) DEFAULT NULL COMMENT ''本站自选混款活动编号''','SELECT 1');
PREPARE af_mix FROM @af_ddl;
EXECUTE af_mix;
DEALLOCATE PREPARE af_mix;
SET @af_exists=(SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='inventory' AND column_name='promotion_group_name');
SET @af_ddl=IF(@af_exists=0,'ALTER TABLE inventory ADD COLUMN promotion_group_name varchar(100) DEFAULT NULL COMMENT ''混款活动名称''','SELECT 1');
PREPARE af_mix FROM @af_ddl;
EXECUTE af_mix;
DEALLOCATE PREPARE af_mix;
SET @af_exists=(SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='inventory' AND column_name='group_promotion_tiers_json');
SET @af_ddl=IF(@af_exists=0,'ALTER TABLE inventory ADD COLUMN group_promotion_tiers_json json DEFAULT NULL COMMENT ''本款在混款活动中的阶梯单价''','SELECT 1');
PREPARE af_mix FROM @af_ddl;
EXECUTE af_mix;
DEALLOCATE PREPARE af_mix;
