-- ============================================================
-- 07 · B 端院内工作台：咨询工作台 / 预检单 / 预约工单 / 夜间托管
-- 复用原有 owner / pet / appointment / queue_ticket 表，
-- 只新增工作台自身的表与字段。脚本可重复执行。
-- ============================================================

-- 1) 咨询会话：一个联系人/宠物在某个渠道上的一次完整咨询
CREATE TABLE IF NOT EXISTS consult_thread (
    id              INT AUTO_INCREMENT PRIMARY KEY,
    channel         VARCHAR(20)  NOT NULL DEFAULT '微信'      COMMENT '电话/微信/美团/抖音/到店/转介绍',
    contact_name    VARCHAR(30)  NULL,
    phone           VARCHAR(20)  NULL,
    owner_id        INT          NULL,
    pet_id          INT          NULL,
    pet_name        VARCHAR(30)  NULL,
    status          VARCHAR(16)  NOT NULL DEFAULT 'pending'   COMMENT 'pending 待处理 / done 已处理 / escalated 需升级 / closed 已关闭',
    priority        VARCHAR(4)   NOT NULL DEFAULT 'P2'        COMMENT 'P0 急症 / P1 优先 / P2 普通 / P3 低',
    dept            VARCHAR(30)  NULL                         COMMENT '建议科室',
    service_type    VARCHAR(30)  NULL                         COMMENT '建议预约服务类型',
    is_emergency    TINYINT(1)   NOT NULL DEFAULT 0,
    auto_handled    TINYINT(1)   NOT NULL DEFAULT 0           COMMENT '是否全程自动处理（FAQ 自动回复）',
    triage_stage    VARCHAR(16)  NOT NULL DEFAULT 'new'       COMMENT 'new/collecting/concluded/faq/handoff/emergency/night_collected',
    summary         VARCHAR(500) NULL                         COMMENT '主诉摘要',
    slots           JSON         NULL                         COMMENT '已采集槽位',
    draft_reply     TEXT         NULL                         COMMENT '建议回复草稿（待员工确认发送）',
    assigned_to     VARCHAR(30)  NULL,
    is_night        TINYINT(1)   NOT NULL DEFAULT 0,
    needs_followup  TINYINT(1)   NOT NULL DEFAULT 0           COMMENT '是否需要次日/人工跟进',
    created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    last_message_at DATETIME     NULL,
    INDEX idx_thread_status  (status, priority),
    INDEX idx_thread_created (created_at),
    INDEX idx_thread_channel (channel),
    INDEX idx_thread_night   (is_night, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 2) 会话消息：customer / assistant / staff / system
CREATE TABLE IF NOT EXISTS consult_message (
    id          INT AUTO_INCREMENT PRIMARY KEY,
    thread_id   INT          NOT NULL,
    role        VARCHAR(12)  NOT NULL,
    content     TEXT         NOT NULL,
    action      VARCHAR(24)  NULL COMMENT 'auto_faq/emergency/handoff/ask/conclude/night_collect/staff_sent/staff_edit/system',
    meta        JSON         NULL,
    created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_msg_thread (thread_id, id),
    CONSTRAINT fk_msg_thread FOREIGN KEY (thread_id) REFERENCES consult_thread(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 3) 结构化预检单：员工端可编辑，主人可通过一次性 token 在 H5 填写
CREATE TABLE IF NOT EXISTS intake_form (
    id              INT AUTO_INCREMENT PRIMARY KEY,
    token           VARCHAR(40)  NOT NULL UNIQUE,
    appointment_id  INT          NULL,
    thread_id       INT          NULL,
    work_order_id   INT          NULL,
    owner_id        INT          NULL,
    pet_id          INT          NULL,
    patient_name    VARCHAR(30)  NULL COMMENT '宠物名（未建档时也保留）',
    contact_name    VARCHAR(30)  NULL,
    phone           VARCHAR(20)  NULL,
    appoint_time    DATETIME     NULL,
    data            JSON         NOT NULL,
    completeness    TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '必填项完整度百分比',
    missing_fields  VARCHAR(255) NULL COMMENT '未填必填项 key，逗号分隔',
    flagged         TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '是否命中红旗症状',
    flag_note       VARCHAR(255) NULL,
    status          VARCHAR(12)  NOT NULL DEFAULT '待补全' COMMENT '待补全/已完整',
    created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_intake_status (status),
    INDEX idx_intake_created (created_at),
    INDEX idx_intake_appoint (appointment_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 4) 预约工单：多渠道来源统一收口，渠道 + 外部单号幂等
CREATE TABLE IF NOT EXISTS work_order (
    id             INT AUTO_INCREMENT PRIMARY KEY,
    order_no       VARCHAR(24)  NOT NULL UNIQUE,
    appointment_id INT          NULL,
    channel        VARCHAR(20)  NOT NULL DEFAULT '到店',
    channel_ref    VARCHAR(64)  NULL COMMENT '渠道外部单号（美团/抖音订单号等）',
    owner_id       INT          NULL,
    pet_id         INT          NULL,
    contact_name   VARCHAR(30)  NULL,
    phone          VARCHAR(20)  NULL,
    pet_name       VARCHAR(30)  NULL,
    service_type   VARCHAR(30)  NOT NULL DEFAULT '挂号',
    dept           VARCHAR(30)  NULL,
    doctor_id      INT          NULL,
    appoint_time   DATETIME     NULL,
    priority       VARCHAR(4)   NOT NULL DEFAULT 'P2',
    status         VARCHAR(12)  NOT NULL DEFAULT '待确认' COMMENT '待确认/已确认/已到院/就诊中/已完成/爽约/已取消',
    conflict_flag  TINYINT(1)   NOT NULL DEFAULT 0,
    conflict_note  VARCHAR(500) NULL,
    intake_form_id INT          NULL,
    no_show_reason VARCHAR(100) NULL,
    note           VARCHAR(500) NULL,
    created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uk_channel_ref (channel, channel_ref),
    INDEX idx_wo_status (status),
    INDEX idx_wo_created (created_at),
    INDEX idx_wo_pet_time (pet_id, appoint_time)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 5) AI 运行日志：规则命中、调用次数、耗时、是否自动发送、是否被员工改判
CREATE TABLE IF NOT EXISTS ai_run_log (
    id           INT AUTO_INCREMENT PRIMARY KEY,
    thread_id    INT          NULL,
    kind         VARCHAR(24)  NOT NULL COMMENT 'emergency/handoff/faq/ask/conclude/night_collect/no_faq',
    rule_hit     TINYINT(1)   NOT NULL DEFAULT 0,
    rule_name    VARCHAR(60)  NULL,
    engine       VARCHAR(30)  NOT NULL DEFAULT 'rule+slot',
    model_calls  INT          NOT NULL DEFAULT 0,
    tokens       INT          NOT NULL DEFAULT 0,
    cost         DECIMAL(10,4) NOT NULL DEFAULT 0,
    latency_ms   INT          NOT NULL DEFAULT 0,
    auto_sent    TINYINT(1)   NOT NULL DEFAULT 0,
    overridden   TINYINT(1)   NOT NULL DEFAULT 0,
    override_note VARCHAR(200) NULL,
    query_text   VARCHAR(200) NULL COMMENT '原始问题（截断），用于未命中问题统计',
    created_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_log_thread (thread_id),
    INDEX idx_log_created (created_at),
    INDEX idx_log_kind (kind),
    INDEX idx_log_overridden (overridden)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 6) FAQ 知识条目（与 Dify 知识库口径一致，本地规则命中保证 0 调用、可统计）
CREATE TABLE IF NOT EXISTS faq_kb (
    id          INT AUTO_INCREMENT PRIMARY KEY,
    category    VARCHAR(30)  NOT NULL DEFAULT '院内咨询',
    question    VARCHAR(200) NOT NULL,
    keywords    VARCHAR(300) NOT NULL COMMENT '逗号分隔，任一命中即候选，命中越多分越高',
    answer      TEXT         NOT NULL,
    auto_reply  TINYINT(1)   NOT NULL DEFAULT 1,
    enabled     TINYINT(1)   NOT NULL DEFAULT 1,
    hit_count   INT          NOT NULL DEFAULT 0,
    created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 7) 运行设置（夜间托管时间、自动发送开关等）
CREATE TABLE IF NOT EXISTS app_setting (
    k          VARCHAR(50) PRIMARY KEY,
    v          VARCHAR(500) NOT NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 8) 叫号队列增加分诊优先级（急症绿色通道置顶）
SET @col_exists = (
    SELECT COUNT(*) FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'queue_ticket' AND COLUMN_NAME = 'priority'
);
SET @sql = IF(@col_exists = 0,
    'ALTER TABLE queue_ticket ADD COLUMN priority VARCHAR(4) NOT NULL DEFAULT ''P2'' AFTER status',
    'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
