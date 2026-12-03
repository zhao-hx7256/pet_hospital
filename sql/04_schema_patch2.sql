-- ============================================================
-- 补丁 2：药品分类 + 宠物年龄单位注释
-- 可重复执行（先查 information_schema 再改）
-- 执行：mysql -uroot -p123456 pet_hospital < sql/04_schema_patch2.sql
-- ============================================================
USE pet_hospital;

DROP PROCEDURE IF EXISTS patch_col;
DELIMITER $$
CREATE PROCEDURE patch_col()
BEGIN
    -- 1. 药品加「分类」字段（疫苗 / 驱虫 / 抗生素 …）
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = 'pet_hospital' AND TABLE_NAME = 'medicine' AND COLUMN_NAME = 'category'
    ) THEN
        ALTER TABLE medicine
            ADD COLUMN `category` VARCHAR(20) NOT NULL DEFAULT '其他' COMMENT '药品分类' AFTER `med_name`;
        ALTER TABLE medicine ADD KEY `idx_med_category` (`category`);
    END IF;

    -- 2. 宠物加「品种」字段（金毛/英短…），种类仍存 狗/猫/兔
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = 'pet_hospital' AND TABLE_NAME = 'pet' AND COLUMN_NAME = 'breed'
    ) THEN
        ALTER TABLE pet ADD COLUMN `breed` VARCHAR(30) DEFAULT NULL COMMENT '品种' AFTER `pet_type`;
    END IF;

    -- 3. pet.age 的单位要写清楚：系统里按「岁」存，不是「月」
    IF EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = 'pet_hospital' AND TABLE_NAME = 'pet'
          AND COLUMN_NAME = 'age' AND COLUMN_COMMENT LIKE '%月%'
    ) THEN
        ALTER TABLE pet MODIFY COLUMN `age` INT DEFAULT NULL COMMENT '年龄(岁)';
    END IF;
    -- 4. pet_type 只存种类（狗/猫/兔），品种另存 breed，把注释说清楚
    IF EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = 'pet_hospital' AND TABLE_NAME = 'pet'
          AND COLUMN_NAME = 'pet_type' AND COLUMN_COMMENT LIKE '%品种%'
    ) THEN
        ALTER TABLE pet MODIFY COLUMN `pet_type` VARCHAR(30) NOT NULL COMMENT '种类(狗/猫/兔等)';
    END IF;
END$$
DELIMITER ;

CALL patch_col();
DROP PROCEDURE patch_col;

SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, COLUMN_COMMENT
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = 'pet_hospital'
  AND ((TABLE_NAME = 'medicine' AND COLUMN_NAME IN ('med_name', 'category'))
    OR (TABLE_NAME = 'pet' AND COLUMN_NAME IN ('pet_type', 'breed', 'age', 'weight')));
