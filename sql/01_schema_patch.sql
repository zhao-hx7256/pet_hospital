-- ============================================================
-- 宠物医院管理系统 - 数据库补丁
-- 修复：账单缺少支付时间，导致"本月收入"无法准确统计
-- 执行：mysql -uroot -p123456 pet_hospital < sql/01_schema_patch.sql
-- 本脚本可重复执行
-- ============================================================
USE pet_hospital;

-- 1. bill 增加支付时间（幂等：已存在则跳过）
SET @col_exists = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = 'pet_hospital' AND TABLE_NAME = 'bill' AND COLUMN_NAME = 'paid_at'
);
SET @sql = IF(@col_exists = 0,
  'ALTER TABLE bill ADD COLUMN paid_at DATETIME NULL COMMENT ''实际收款时间'' AFTER pay_status',
  'SELECT ''paid_at 已存在，跳过'' AS msg');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. 回填历史已支付账单：用创建时间作为支付时间
UPDATE bill SET paid_at = created_at
WHERE pay_status = '已支付' AND paid_at IS NULL;

-- 3. 常用索引
SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = 'pet_hospital' AND TABLE_NAME = 'bill' AND INDEX_NAME = 'idx_bill_pay'
);
SET @sql = IF(@idx_exists = 0,
  'ALTER TABLE bill ADD INDEX idx_bill_pay (pay_status, paid_at)',
  'SELECT ''idx_bill_pay 已存在，跳过'' AS msg');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 4. 修复脏数据：历史账单的 record_id 指向了不存在的就诊记录（treatment 表当时是空的）
--    不清理的话，一旦新就诊记录拿到相同的自增 ID，就会"继承"这些旧账单，导致无法开单
UPDATE bill b
SET b.record_id = NULL
WHERE b.record_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM treatment t WHERE t.id = b.record_id);

-- 5. 就诊记录表 doc_id 允许为空（未分配医生时也能先记录诊疗）
ALTER TABLE treatment MODIFY COLUMN doc_id INT NULL COMMENT '医生ID';

-- 5. 药品补一个更新时间，便于库存管理
SET @col_exists = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = 'pet_hospital' AND TABLE_NAME = 'medicine' AND COLUMN_NAME = 'update_time'
);
SET @sql = IF(@col_exists = 0,
  'ALTER TABLE medicine ADD COLUMN update_time DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT ''最后更新时间''',
  'SELECT ''update_time 已存在，跳过'' AS msg');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT '数据库补丁执行完成' AS result;
