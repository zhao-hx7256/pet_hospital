-- ============================================================
-- 叫号排队（可重复执行）
-- 一条记录 = 一张当日号票。状态流转：
--   等待 → 叫号中 → 就诊中 → 完成
--            ↓
--          过号（可重新激活为 叫号中）
-- ============================================================

CREATE TABLE IF NOT EXISTS queue_ticket (
    id          INT AUTO_INCREMENT PRIMARY KEY,
    ticket_no   VARCHAR(10)  NOT NULL COMMENT '当日号票，如 A012',
    queue_date  DATE         NOT NULL COMMENT '所属日期，跨天重新从 A001 开始',
    owner_id    INT          NOT NULL,
    pet_id      INT          NOT NULL,
    doc_id      INT          NULL     COMMENT '为空表示还没分配医生',
    appoint_id  INT          NULL     COMMENT '由哪条预约签到生成',
    status      VARCHAR(10)  NOT NULL DEFAULT '等待' COMMENT '等待/叫号中/就诊中/过号/完成',
    room        VARCHAR(20)  NULL     COMMENT '诊室，如 2诊室',
    created_at  DATETIME     DEFAULT CURRENT_TIMESTAMP,
    called_at   DATETIME     NULL,
    finished_at DATETIME     NULL,
    UNIQUE KEY uk_no (queue_date, ticket_no),
    KEY idx_doc_date (doc_id, queue_date),
    KEY idx_status (queue_date, status),
    CONSTRAINT fk_q_owner FOREIGN KEY (owner_id) REFERENCES owner(id),
    CONSTRAINT fk_q_pet   FOREIGN KEY (pet_id)   REFERENCES pet(id),
    CONSTRAINT fk_q_doc   FOREIGN KEY (doc_id)   REFERENCES doctor(id),
    CONSTRAINT fk_q_app   FOREIGN KEY (appoint_id) REFERENCES appointment(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='叫号排队';

-- 医生加诊室字段：大屏要播报"A012 请到 2 诊室"
-- MySQL 8 不支持 ADD COLUMN IF NOT EXISTS，这里用 information_schema 判断，保证可重复执行
SET @has_room := (
    SELECT COUNT(*) FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'doctor' AND COLUMN_NAME = 'room');
SET @sql := IF(@has_room = 0,
    'ALTER TABLE doctor ADD COLUMN room VARCHAR(20) NULL COMMENT ''诊室'' AFTER phone',
    'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 没有诊室的医生先按顺序分配，之后可以在医生管理里改
UPDATE doctor SET room = CONCAT((id - 1) % 4 + 1, '诊室') WHERE room IS NULL OR room = '';

