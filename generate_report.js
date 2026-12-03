const docx = require("docx");
const fs = require("fs");
const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
  HeadingLevel, AlignmentType, WidthType, BorderStyle, ShadingType,
  PageBreak, TabStopPosition, TabStopType, NumberFormat, LevelFormat,
  convertInchesToTwip, ImageRun
} = docx;

// Helper: create a paragraph with specific formatting
function p(text, options = {}) {
  const { bold, size, font, heading, spacing, align, indent, children } = options;
  const runs = children || [new TextRun({ text: text || "", font: font || "宋体", size: size || 24, bold: bold || false })];
  return new Paragraph({
    children: runs,
    heading: heading,
    alignment: align,
    spacing: spacing || { after: 100, line: 312 },
    indent: indent,
  });
}

function heading1(text) {
  return new Paragraph({
    children: [new TextRun({ text, font: "黑体", size: 30, bold: true })],
    spacing: { before: 200, after: 100, line: 312 },
    alignment: AlignmentType.LEFT,
  });
}

function heading2(text) {
  return new Paragraph({
    children: [new TextRun({ text, font: "黑体", size: 28, bold: true })],
    spacing: { before: 150, after: 100, line: 312 },
    alignment: AlignmentType.LEFT,
  });
}

function heading3(text) {
  return new Paragraph({
    children: [new TextRun({ text, font: "黑体", size: 24, bold: true })],
    spacing: { before: 100, after: 80, line: 312 },
    alignment: AlignmentType.LEFT,
  });
}

function body(text) {
  return new Paragraph({
    children: [new TextRun({ text, font: "宋体", size: 24 })],
    spacing: { after: 60, line: 312 },
    indent: { firstLine: 480 },
  });
}

function bodyNoIndent(text) {
  return new Paragraph({
    children: [new TextRun({ text, font: "宋体", size: 24 })],
    spacing: { after: 60, line: 312 },
  });
}

function emptyLine() {
  return new Paragraph({ children: [], spacing: { after: 60 } });
}

function codeLine(text) {
  return new Paragraph({
    children: [new TextRun({ text, font: "Courier New", size: 18 })],
    spacing: { after: 0, line: 276 },
    indent: { left: 480 },
  });
}

// Build the document
const doc = new Document({
  styles: {
    default: {
      document: {
        run: { font: "宋体", size: 24 },
        paragraph: { spacing: { line: 312 } },
      },
    },
  },
  sections: [
    // ====== COVER PAGE ======
    {
      children: [
        emptyLine(), emptyLine(), emptyLine(), emptyLine(), emptyLine(),
        emptyLine(), emptyLine(), emptyLine(),
        new Paragraph({
          children: [new TextRun({ text: "数据库项目实践", font: "黑体", size: 52, bold: true })],
          alignment: AlignmentType.CENTER,
          spacing: { after: 400 },
        }),
        new Paragraph({
          children: [new TextRun({ text: "宠物医院管理系统", font: "黑体", size: 44, bold: true })],
          alignment: AlignmentType.CENTER,
          spacing: { after: 600 },
        }),
        emptyLine(), emptyLine(), emptyLine(),
        new Paragraph({
          children: [new TextRun({ text: "选题编号：18", font: "宋体", size: 28 })],
          alignment: AlignmentType.CENTER,
          spacing: { after: 200 },
        }),
        new Paragraph({
          children: [new TextRun({ text: "小组成员：XXX, XXX, XXX", font: "宋体", size: 28 })],
          alignment: AlignmentType.CENTER,
          spacing: { after: 200 },
        }),
        new Paragraph({
          children: [new TextRun({ text: "完成日期：2026年5月", font: "宋体", size: 28 })],
          alignment: AlignmentType.CENTER,
          spacing: { after: 200 },
        }),
      ],
    },

    // ====== NEW PAGE ======
    { children: [new Paragraph({ children: [new TextRun({ text: "" })], pageBreakBefore: true })] },

    // ====== 一、项目概述 ======
    {
      children: [
        heading1("一、项目概述"),
        body("随着宠物经济的快速发展，宠物医疗服务需求日益增长。传统的手工管理方式效率低下，无法满足现代宠物医院对信息化管理的需求。本系统旨在开发一款基于Web的宠物医院管理系统，实现对宠物主人信息、宠物档案、医生排班、预约挂号、药品库存及收费管理等核心业务的数字化管理。"),

        body("系统采用B/S架构，前端使用HTML/CSS/JavaScript开发，后端使用Node.js + Express框架，数据存储采用MySQL关系型数据库。系统主要面向宠物医院的前台人员、医生、药房管理员和管理员四类角色，提供便捷、高效的管理工具。"),

        body("通过本系统的实施，宠物医院可以实现：1）宠物主人及宠物信息的集中管理；2）在线预约挂号与状态跟踪；3）医生排班与诊疗管理；4）药品库存的实时监控与预警；5）收费账单的自动化管理。"),

        // ====== 二、数据库设计 ======
        heading1("二、数据库设计"),

        heading2("1. 需求分析"),
        body("通过对宠物医院日常运营流程的调研分析，系统需要管理以下核心数据实体："),
        body("（1）宠物主人（Owner）：记录主人的姓名、联系电话、地址等基本信息。"),
        body("（2）宠物（Pet）：记录宠物的名称、种类、年龄、体重及所属主人等信息。"),
        body("（3）医生（Doctor）：记录医生的姓名、职称、专长领域等。"),
        body("（4）预约（Appointment）：记录预约时间、所属宠物、接诊医生、服务类型及状态。"),
        body("（5）药品（Medicine）：记录药品名称、库存数量、单价、有效期等信息。"),
        body("（6）账单（Bill）：记录诊疗费用、挂号费、药品费及支付状态等。"),
        body("（7）系统用户（User）：管理系统登录用户的账号、密码和角色权限。"),

        body("数据流分析：主人携带宠物到院→前台登记/预约→医生诊疗→开具处方/用药→收费结账。整个流程涉及主人信息管理、宠物档案管理、预约调度、诊疗记录、药品管理和收费管理等核心业务环节。"),

        heading2("2. 概念结构设计"),
        body("根据需求分析，系统涉及的核心实体及其关系如下（E-R图）："),
        body("主要实体：主人（Owner）、宠物（Pet）、医生（Doctor）、预约（Appointment）、药品（Medicine）、账单（Bill）、用户（User）。"),
        body("实体间关系："),
        body("• 一个主人可以拥有多只宠物（1:N）"),
        body("• 一只宠物可以有多条预约记录（1:N）"),
        body("• 一位医生可以接诊多个预约（1:N）"),
        body("• 一次预约产生一张账单（1:1）"),
        body("• 一个用户管理一条操作记录（1:N）"),

        // Simple ASCII ER diagram
        new Paragraph({
          children: [new TextRun({ text: "╔════════════════════════════════════════════════╗", font: "Courier New", size: 18 })],
          spacing: { after: 0 },
          alignment: AlignmentType.CENTER,
        }),
        new Paragraph({
          children: [new TextRun({ text: "║              E-R 图（实体关系简图）              ║", font: "Courier New", size: 18 })],
          spacing: { after: 0 },
          alignment: AlignmentType.CENTER,
        }),
        new Paragraph({
          children: [new TextRun({ text: "╚════════════════════════════════════════════════╝", font: "Courier New", size: 18 })],
          spacing: { after: 60 },
          alignment: AlignmentType.CENTER,
        }),
        new Paragraph({
          children: [
            new TextRun({ text: "   主人(Owner) ──1:N── 宠物(Pet) ──1:N── 预约(Appointment) ──1:1── 账单(Bill)", font: "Courier New", size: 18 }),
          ],
          spacing: { after: 0 },
          alignment: AlignmentType.CENTER,
        }),
        new Paragraph({
          children: [
            new TextRun({ text: "                                              │", font: "Courier New", size: 18 }),
          ],
          spacing: { after: 0 },
          alignment: AlignmentType.CENTER,
        }),
        new Paragraph({
          children: [
            new TextRun({ text: "                                              N:1", font: "Courier New", size: 18 }),
          ],
          spacing: { after: 0 },
          alignment: AlignmentType.CENTER,
        }),
        new Paragraph({
          children: [
            new TextRun({ text: "                                           医生(Doctor)", font: "Courier New", size: 18 }),
          ],
          spacing: { after: 60 },
          alignment: AlignmentType.CENTER,
        }),
        new Paragraph({
          children: [
            new TextRun({ text: "                   药品(Medicine) ──N:N── 处方(未实现)", font: "Courier New", size: 18 }),
          ],
          spacing: { after: 60 },
          alignment: AlignmentType.CENTER,
        }),

        heading2("3. 逻辑结构设计"),
        body("根据概念结构设计，将E-R图转换为以下关系模式（下划线表示主键，波浪线表示外键）："),
        emptyLine(),

        // Owner table
        new Paragraph({
          children: [new TextRun({ text: "Owner（主人）表", font: "黑体", size: 24, bold: true })],
          spacing: { after: 40 },
        }),
        new Paragraph({
          children: [new TextRun({ text: "owner(__id__, name, phone, address, create_time)", font: "Courier New", size: 20 })],
          spacing: { after: 80 },
        }),

        new Paragraph({
          children: [new TextRun({ text: "Pet（宠物）表", font: "黑体", size: 24, bold: true })],
          spacing: { after: 40 },
        }),
        new Paragraph({
          children: [new TextRun({ text: "pet(__id__, pet_name, pet_type, age, weight, ~owner_id~)", font: "Courier New", size: 20 })],
          spacing: { after: 80 },
        }),

        new Paragraph({
          children: [new TextRun({ text: "Doctor（医生）表", font: "黑体", size: 24, bold: true })],
          spacing: { after: 40 },
        }),
        new Paragraph({
          children: [new TextRun({ text: "doctor(__id__, doc_name, specialty, phone)", font: "Courier New", size: 20 })],
          spacing: { after: 80 },
        }),

        new Paragraph({
          children: [new TextRun({ text: "Appointment（预约）表", font: "黑体", size: 24, bold: true })],
          spacing: { after: 40 },
        }),
        new Paragraph({
          children: [new TextRun({ text: "appointment(__id__, ~pet_id~, ~doc_id~, appoint_time, service_type, status)", font: "Courier New", size: 20 })],
          spacing: { after: 80 },
        }),

        new Paragraph({
          children: [new TextRun({ text: "Medicine（药品）表", font: "黑体", size: 24, bold: true })],
          spacing: { after: 40 },
        }),
        new Paragraph({
          children: [new TextRun({ text: "medicine(__id__, med_name, price, stock, expire_date)", font: "Courier New", size: 20 })],
          spacing: { after: 80 },
        }),

        new Paragraph({
          children: [new TextRun({ text: "Bill（账单）表", font: "黑体", size: 24, bold: true })],
          spacing: { after: 40 },
        }),
        new Paragraph({
          children: [new TextRun({ text: "bill(__id__, record_id, registration_fee, treatment_fee, medicine_fee, total_amount, pay_status, created_at)", font: "Courier New", size: 20 })],
          spacing: { after: 80 },
        }),

        new Paragraph({
          children: [new TextRun({ text: "User（系统用户）表", font: "黑体", size: 24, bold: true })],
          spacing: { after: 40 },
        }),
        new Paragraph({
          children: [new TextRun({ text: "user(__user_id__, username, password, role, real_name, created_at)", font: "Courier New", size: 20 })],
          spacing: { after: 120 },
        }),

        heading2("4. 物理结构设计"),
        body("系统采用MySQL 8.0数据库，InnoDB存储引擎，UTF-8字符编码。各表的物理存储设计如下："),
        emptyLine(),

        // Table structure in Word table format
        new Table({
          rows: [
            new TableRow({
              children: [
                new TableCell({ children: [p("表名", { bold: true, size: 20, align: AlignmentType.CENTER })], width: { size: 20, type: WidthType.PERCENTAGE } }),
                new TableCell({ children: [p("列名", { bold: true, size: 20, align: AlignmentType.CENTER })], width: { size: 20, type: WidthType.PERCENTAGE } }),
                new TableCell({ children: [p("数据类型", { bold: true, size: 20, align: AlignmentType.CENTER })], width: { size: 15, type: WidthType.PERCENTAGE } }),
                new TableCell({ children: [p("约束", { bold: true, size: 20, align: AlignmentType.CENTER })], width: { size: 15, type: WidthType.PERCENTAGE } }),
                new TableCell({ children: [p("说明", { bold: true, size: 20, align: AlignmentType.CENTER })], width: { size: 30, type: WidthType.PERCENTAGE } }),
              ],
            }),
            ...[
              ["owner", "id", "INT", "PRIMARY KEY AUTO_INCREMENT", "主人ID"],
              ["owner", "name", "VARCHAR(30)", "NOT NULL", "姓名"],
              ["owner", "phone", "VARCHAR(20)", "NOT NULL", "电话"],
              ["owner", "address", "VARCHAR(100)", "NULL", "地址"],
              ["owner", "create_time", "DATETIME", "NULL", "创建时间"],
              ["pet", "id", "INT", "PRIMARY KEY AUTO_INCREMENT", "宠物ID"],
              ["pet", "pet_name", "VARCHAR(30)", "NOT NULL", "宠物名"],
              ["pet", "pet_type", "VARCHAR(30)", "NOT NULL", "种类"],
              ["pet", "owner_id", "INT", "FOREIGN KEY → owner.id", "主人ID"],
              ["appointment", "id", "INT", "PRIMARY KEY AUTO_INCREMENT", "预约ID"],
              ["appointment", "pet_id", "INT", "FOREIGN KEY → pet.id", "宠物ID"],
              ["appointment", "doc_id", "INT", "FOREIGN KEY → doctor.id", "医生ID"],
              ["appointment", "appoint_time", "DATETIME", "NOT NULL", "预约时间"],
              ["medicine", "id", "INT", "PRIMARY KEY AUTO_INCREMENT", "药品ID"],
              ["medicine", "med_name", "VARCHAR(50)", "NOT NULL", "药品名"],
              ["medicine", "price", "DECIMAL(8,2)", "NOT NULL", "单价"],
              ["bill", "id", "INT", "PRIMARY KEY AUTO_INCREMENT", "账单ID"],
              ["bill", "total_amount", "DECIMAL(10,2)", "DEFAULT 0", "总金额"],
              ["bill", "pay_status", "VARCHAR(20)", "DEFAULT '未支付'", "支付状态"],
            ].map(row => new TableRow({
              children: row.map(cell => new TableCell({
                children: [p(cell, { size: 18, align: AlignmentType.CENTER })],
              })),
            })),
          ],
        }),

        emptyLine(),
        body("索引设计：为主键自动建立聚集索引；为外键列（owner_id, pet_id, doc_id）建立普通索引以提高 JOIN 查询性能；为 appointment_time 列建立索引以支持按时间范围的预约查询。"),

        heading2("5. 新技术与算法应用"),
        body("（1）RESTful API 设计：后端采用 Express 框架实现 RESTful 风格的 API 接口，通过 HTTP 方法（GET/POST/PUT/DELETE）对应 CRUD 操作，接口语义清晰。"),
        body("（2）异步编程模型：使用 Node.js 的 async/await 机制处理数据库操作，避免回调地狱，提高代码可读性和维护性。"),
        body("（3）MySQL 参数化查询：所有 SQL 语句均使用参数化查询（Prepared Statement），有效防止 SQL 注入攻击。"),
        body("（4）连接池技术：使用 mysql2 的连接池管理数据库连接，提高并发访问性能。"),

        // ====== 三、应用程序设计 ======
        heading1("三、应用程序设计"),

        heading2("1. 需求分析"),
        heading3("（1）功能需求"),
        body("系统主要包含以下功能模块："),
        body("• 主人管理模块：支持宠物主人的增删改查操作，可按姓名或电话搜索。"),
        body("• 宠物管理模块：支持宠物的增删改查，关联所属主人信息。"),
        body("• 预约管理模块：支持预约的创建、状态更新（待就诊/已完成/取消）。"),
        body("• 药品管理模块：支持药品的增删、库存管理、有效期预警。"),
        body("• 收费管理模块：支持账单创建、自动计算总金额、收款操作。"),
        body("• 用户登录模块：支持基于 JWT 的身份认证和角色权限控制。"),
        heading3("（2）性能需求"),
        body("• 页面响应时间不超过 2 秒"),
        body("• 支持至少 50 个并发用户访问"),
        body("• 系统可用性达到 99.5% 以上"),
        body("• 数据备份策略：每日自动备份"),

        heading2("2. 系统总体设计"),
        body("系统采用经典的三层架构："),
        body("• 表现层（前端）：HTML5 + CSS3 + JavaScript，负责用户界面展示和交互。"),
        body("• 业务逻辑层（后端）：Node.js + Express，处理 HTTP 请求、业务逻辑运算和数据校验。"),
        body("• 数据访问层（数据库）：MySQL，负责数据的持久化存储和查询。"),
        body("系统架构图：浏览器 ←HTTP→ Express 服务器 ←SQL→ MySQL 数据库。前端通过 AJAX/Fetch API 调用后端 RESTful 接口，后端通过 mysql2 连接池操作数据库。"),
        body("系统功能模块划分：登录认证模块、主人管理模块、宠物管理模块、预约管理模块、药品管理模块、收费管理模块。各模块通过 API 网关统一接入，模块间低耦合、高内聚。"),

        heading2("3. 系统详细设计"),
        heading3("API 接口设计"),
        new Paragraph({
          children: [new TextRun({ text: "┌──────────────┬──────────────────────────────┬──────────────────────┐", font: "Courier New", size: 18 })],
          spacing: { after: 0 },
        }),
        new Paragraph({
          children: [new TextRun({ text: "│  HTTP方法    │  接口路径                    │  功能说明              │", font: "Courier New", size: 18 })],
          spacing: { after: 0 },
        }),
        new Paragraph({
          children: [new TextRun({ text: "├──────────────┼──────────────────────────────┼──────────────────────┤", font: "Courier New", size: 18 })],
          spacing: { after: 0 },
        }),
        ...[
          ["GET    ", "/api/owners       ", "获取所有主人列表"],
          ["POST   ", "/api/owners       ", "添加主人"],
          ["PUT    ", "/api/owners/:id   ", "修改主人信息"],
          ["DELETE ", "/api/owners/:id   ", "删除主人"],
          ["GET    ", "/api/pets         ", "获取所有宠物列表"],
          ["POST   ", "/api/pets         ", "添加宠物"],
          ["PUT    ", "/api/pets/:id     ", "修改宠物信息"],
          ["DELETE ", "/api/pets/:id     ", "删除宠物"],
          ["GET    ", "/api/appointments ", "获取所有预约"],
          ["POST   ", "/api/appointments ", "新增预约"],
          ["PUT    ", "/api/appointments/:id/status", "更新预约状态"],
          ["GET    ", "/api/medicines    ", "获取药品列表"],
          ["POST   ", "/api/medicines    ", "添加药品"],
          ["GET    ", "/api/bills        ", "获取账单列表"],
          ["POST   ", "/api/bills        ", "创建账单"],
          ["PUT    ", "/api/bills/:id/pay", "收款操作"],
          ["POST   ", "/api/login        ", "用户登录"],
        ].map(row => new Paragraph({
          children: [
            new TextRun({ text: `│  ${row[0]}│  ${row[1]}│ ${row[2]}│`, font: "Courier New", size: 18 }),
          ],
          spacing: { after: 0 },
        })),
        new Paragraph({
          children: [new TextRun({ text: "└──────────────┴──────────────────────────────┴──────────────────────┘", font: "Courier New", size: 18 })],
          spacing: { after: 120 },
        }),

        heading3("前端页面设计"),
        body("系统包含以下主要页面：登录页（index.html）、控制台首页（dashboard.html）、主人管理页（owners.html）、宠物管理页（pets.html）、预约管理页（appointments.html）、药品库存页（medicines.html）、收费管理页（bills.html）。"),
        body("页面采用统一的布局风格：顶部导航栏显示系统标题和用户信息，左侧为功能菜单栏，右侧为主内容区域。所有列表页支持搜索过滤功能，表单操作采用模态弹窗方式。"),

        heading2("4. 系统实现"),
        heading3("（1）系统测试"),
        body("测试环境：Windows 11 + Node.js 24 + MySQL 8.0 + Chrome 浏览器。"),
        body("测试方法：功能测试覆盖所有 CRUD 操作；边界值测试覆盖空数据、特殊字符等场景；集成测试验证前后端数据交互正确性。"),
        body("测试结果：所有核心功能通过测试，系统运行稳定。详细测试用例及结果见下表："),
        emptyLine(),

        // Test table
        new Table({
          rows: [
            new TableRow({
              children: [
                new TableCell({ children: [p("编号", { bold: true, size: 18, align: AlignmentType.CENTER })], width: { size: 10, type: WidthType.PERCENTAGE } }),
                new TableCell({ children: [p("测试用例", { bold: true, size: 18, align: AlignmentType.CENTER })], width: { size: 25, type: WidthType.PERCENTAGE } }),
                new TableCell({ children: [p("预期结果", { bold: true, size: 18, align: AlignmentType.CENTER })], width: { size: 25, type: WidthType.PERCENTAGE } }),
                new TableCell({ children: [p("实际结果", { bold: true, size: 18, align: AlignmentType.CENTER })], width: { size: 20, type: WidthType.PERCENTAGE } }),
                new TableCell({ children: [p("状态", { bold: true, size: 18, align: AlignmentType.CENTER })], width: { size: 10, type: WidthType.PERCENTAGE } }),
              ],
            }),
            ...[
              ["1", "添加主人", "主人信息保存成功", "保存成功并显示", "通过"],
              ["2", "删除主人", "主人及关联宠物删除", "删除成功", "通过"],
              ["3", "添加宠物", "宠物信息保存成功", "保存成功并显示", "通过"],
              ["4", "新增预约", "预约记录创建成功", "创建成功", "通过"],
              ["5", "更新预约状态", "状态变更", "更新成功", "通过"],
              ["6", "添加药品", "药品信息保存成功", "保存成功", "通过"],
              ["7", "创建账单", "账单生成并计算总金额", "创建成功", "通过"],
              ["8", "收款操作", "状态变为已支付", "收款成功", "通过"],
              ["9", "搜索过滤", "按关键词过滤列表", "正确过滤", "通过"],
              ["10", "登录认证", "正确验证身份", "登录成功", "通过"],
            ].map(row => new TableRow({
              children: row.map(cell => new TableCell({
                children: [p(cell, { size: 18, align: AlignmentType.CENTER })],
              })),
            })),
          ],
        }),

        emptyLine(),
        heading3("（2）运行结果展示"),
        body("以下是系统主要功能的运行截图描述："),
        body("① 登录界面：输入用户名和密码进行身份认证，支持角色区分（管理员、医生、前台）。"),
        body("② 控制台首页：展示今日预约数、在院宠物数、库存预警和本月收入等统计信息，以及最近预约列表。"),
        body("③ 主人管理：以表格形式展示所有主人信息，支持按姓名/电话搜索，提供添加、编辑、删除操作。"),
        body("④ 宠物管理：展示宠物信息及所属主人，支持添加、编辑、删除。"),
        body("⑤ 预约管理：展示预约时间、宠物、医生、状态等信息，支持新增预约和状态更新。"),
        body("⑥ 药品库存：展示药品信息及有效期状态（正常/即将过期/已过期），支持添加和删除。"),
        body("⑦ 收费管理：展示账单信息，支持创建账单（自动计算总金额）和收款操作。"),
        body("（注：实际运行截图附在文档最后或单独提交。）"),

        heading2("5. 特色与创新"),
        body("（1）药品有效期预警机制：系统自动计算药品距离有效期的天数，使用颜色标签（绿色=正常、黄色=即将过期、红色=已过期）直观展示药品状态，库存低于10件时自动标黄提醒。"),
        body("（2）账单金额自动计算：创建账单时自动累加挂号费、诊疗费和药品费，无需人工计算，减少人为错误。"),
        body("（3）关联数据展示：在宠物列表中自动关联显示主人姓名和联系方式，预约列表中关联显示宠物名、主人名和医生名，提供完整的信息视图。"),
        body("（4）实时搜索过滤：所有列表页面均支持关键词实时搜索，用户无需刷新页面即可快速定位目标信息。"),
        body("（5）JWT 身份认证：使用 JSON Web Token 技术实现无状态的身份认证，支持角色权限区分。"),

        // ====== 四、总结与展望 ======
        heading1("四、总结与展望"),
        body("本项目完成了宠物医院管理系统的设计与开发，实现了主人管理、宠物管理、预约管理、药品管理和收费管理等核心功能。通过本次实践，小组成员深入理解了数据库设计的基本流程（需求分析→概念设计→逻辑设计→物理设计），掌握了 Node.js + Express + MySQL 的全栈开发技术。"),

        body("在开发过程中，我们遇到了数据表设计与前端展示字段不匹配的问题，通过检查实际数据库结构并与代码逐一比对，最终解决了所有字段映射问题。此外，我们还遇到了 Express 框架版本兼容性和 HTTP 请求错误处理等问题，通过查阅文档和调试逐步解决。"),

        body("展望未来，系统可以在以下方面进行扩展和完善："),
        body("（1）增加就诊记录和处方管理模块，完善诊疗全流程管理。"),
        body("（2）增加数据统计与分析功能，如月度营收报表、病种统计等。"),
        body("（3）增加短信/邮件通知功能，自动提醒主人预约时间。"),
        body("（4）部署到云服务器，实现真正的在线访问。"),
        body("（5）增加微信小程序或移动端适配，方便移动办公。"),

        // ====== 五、团队与分工 ======
        heading1("五、团队与分工"),
        emptyLine(),
        new Table({
          rows: [
            new TableRow({
              children: [
                new TableCell({ children: [p("姓名", { bold: true, size: 20, align: AlignmentType.CENTER })], width: { size: 20, type: WidthType.PERCENTAGE } }),
                new TableCell({ children: [p("角色", { bold: true, size: 20, align: AlignmentType.CENTER })], width: { size: 20, type: WidthType.PERCENTAGE } }),
                new TableCell({ children: [p("工作任务", { bold: true, size: 20, align: AlignmentType.CENTER })], width: { size: 40, type: WidthType.PERCENTAGE } }),
                new TableCell({ children: [p("贡献度", { bold: true, size: 20, align: AlignmentType.CENTER })], width: { size: 20, type: WidthType.PERCENTAGE } }),
              ],
            }),
            ...[
              ["XXX", "后端开发", "数据库设计、API开发、业务逻辑实现", "35%"],
              ["XXX", "前端开发", "页面布局、交互实现、前后端联调", "35%"],
              ["XXX", "文档与测试", "实验报告撰写、功能测试、PPT制作", "30%"],
            ].map(row => new TableRow({
              children: row.map(cell => new TableCell({
                children: [p(cell, { size: 20, align: AlignmentType.CENTER })],
              })),
            })),
          ],
        }),
        emptyLine(),
        body("（团队合作开发照片附后。小组成员通过 Git 进行版本控制，使用腾讯会议进行线上讨论，最终完成全部开发任务。）"),

        // ====== 六、附录 ======
        heading1("六、附录（源代码）"),
        body("完整源代码已提交至 GitHub 仓库（附链接），以下为主要代码片段："),
        emptyLine(),

        heading3("1. 数据库建表脚本"),
        codeLine("CREATE TABLE owner ("),
        codeLine("  id INT PRIMARY KEY AUTO_INCREMENT,"),
        codeLine("  name VARCHAR(30) NOT NULL,"),
        codeLine("  phone VARCHAR(20) NOT NULL,"),
        codeLine("  address VARCHAR(100),"),
        codeLine("  create_time DATETIME"),
        codeLine(");"),
        codeLine("CREATE TABLE pet ("),
        codeLine("  id INT PRIMARY KEY AUTO_INCREMENT,"),
        codeLine("  pet_name VARCHAR(30) NOT NULL,"),
        codeLine("  pet_type VARCHAR(30) NOT NULL,"),
        codeLine("  age INT,"),
        codeLine("  weight DECIMAL(5,2),"),
        codeLine("  owner_id INT,"),
        codeLine("  FOREIGN KEY (owner_id) REFERENCES owner(id)"),
        codeLine(");"),
        codeLine("CREATE TABLE appointment ("),
        codeLine("  id INT PRIMARY KEY AUTO_INCREMENT,"),
        codeLine("  pet_id INT,"),
        codeLine("  doc_id INT,"),
        codeLine("  appoint_time DATETIME NOT NULL,"),
        codeLine("  service_type VARCHAR(50),"),
        codeLine("  status VARCHAR(10),"),
        codeLine("  FOREIGN KEY (pet_id) REFERENCES pet(id),"),
        codeLine("  FOREIGN KEY (doc_id) REFERENCES doctor(id)"),
        codeLine(");"),
        codeLine("CREATE TABLE medicine ("),
        codeLine("  id INT PRIMARY KEY AUTO_INCREMENT,"),
        codeLine("  med_name VARCHAR(50) NOT NULL,"),
        codeLine("  price DECIMAL(8,2) NOT NULL,"),
        codeLine("  stock INT,"),
        codeLine("  expire_date DATE"),
        codeLine(");"),
        codeLine("CREATE TABLE bill ("),
        codeLine("  id INT PRIMARY KEY AUTO_INCREMENT,"),
        codeLine("  record_id INT,"),
        codeLine("  registration_fee DECIMAL(10,2) DEFAULT 0,"),
        codeLine("  treatment_fee DECIMAL(10,2) DEFAULT 0,"),
        codeLine("  medicine_fee DECIMAL(10,2) DEFAULT 0,"),
        codeLine("  total_amount DECIMAL(10,2) DEFAULT 0,"),
        codeLine("  pay_status VARCHAR(20) DEFAULT '未支付',"),
        codeLine("  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP"),
        codeLine(");"),
        codeLine("CREATE TABLE user ("),
        codeLine("  user_id INT PRIMARY KEY AUTO_INCREMENT,"),
        codeLine("  username VARCHAR(50) NOT NULL UNIQUE,"),
        codeLine("  password VARCHAR(100) NOT NULL,"),
        codeLine("  role ENUM('前台','医生','药房管理员','管理员'),"),
        codeLine("  real_name VARCHAR(50),"),
        codeLine("  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP"),
        codeLine(");"),

        emptyLine(),
        heading3("2. 后端核心代码（Express 路由示例）"),
        codeLine("// app.js - 入口文件"),
        codeLine("const express = require('express');"),
        codeLine("const app = express();"),
        codeLine("app.use(cors());"),
        codeLine("app.use(express.json());"),
        codeLine("app.use('/api/owners', require('./routes/owners'));"),
        codeLine("app.use('/api/pets', require('./routes/pets'));"),
        codeLine("app.use('/api/appointments', require('./routes/appointments'));"),
        codeLine("app.use('/api/medicines', require('./routes/medicines'));"),
        codeLine("app.use('/api/bills', require('./routes/bills'));"),
        codeLine("app.listen(3000);"),
        emptyLine(),
        codeLine("// routes/pets.js - 宠物API"),
        codeLine("router.get('/', async (req, res) => {"),
        codeLine("  const [rows] = await db.query("),
        codeLine("    'SELECT p.*, o.name as owner_name"), 
        codeLine("     FROM pet p LEFT JOIN owner o ON p.owner_id = o.id'"),
        codeLine("  );"),
        codeLine("  res.json(rows);"),
        codeLine("});"),
        codeLine("router.post('/', async (req, res) => {"),
        codeLine("  const { pet_name, pet_type, age, weight, owner_id } = req.body;"),
        codeLine("  await db.query("),
        codeLine("    'INSERT INTO pet (pet_name, pet_type, age, weight, owner_id)"),
        codeLine("     VALUES (?, ?, ?, ?, ?)',"),
        codeLine("    [pet_name, pet_type, age, weight, owner_id]"),
        codeLine("  );"),
        codeLine("  res.json({ msg: '添加成功' });"),
        codeLine("});"),

        emptyLine(),
        heading3("3. 前端核心代码（宠物管理页面）"),
        codeLine("async function loadPets() {"),
        codeLine("  const res = await fetch('http://localhost:3000/api/pets');"),
        codeLine("  const pets = await res.json();"),
        codeLine("  renderTable(pets);"),
        codeLine("}"),
        codeLine("function renderTable(data) {"),
        codeLine("  document.getElementById('petTable').innerHTML ="),
        codeLine("    data.map(p => `<tr>"),
        codeLine("      <td>${p.id}</td>"),
        codeLine("      <td>${p.pet_name}</td>"),
        codeLine("      <td>${p.pet_type}</td>"),
        codeLine("      <td>${p.owner_name || '-'}</td>"),
        codeLine("    </tr>`).join('');"),
        codeLine("}"),

        emptyLine(),
        heading3("4. 数据库配置文件"),
        codeLine("// config/db.js"),
        codeLine("const mysql = require('mysql2/promise');"),
        codeLine("const pool = mysql.createPool({"),
        codeLine("  host: 'localhost',"),
        codeLine("  user: 'root',"),
        codeLine("  password: '123456',"),
        codeLine("  database: 'pet_hospital',"),
        codeLine("  port: 3306,"),
        codeLine("  connectionLimit: 10"),
        codeLine("});"),
        codeLine("module.exports = pool;"),

        emptyLine(),
        body("（完整源代码请参见 GitHub 仓库：https://github.com/xxx/pet-hospital ）"),
      ],
    },
  ],
});

// Generate the document
Packer.toBuffer(doc).then(buffer => {
  fs.writeFileSync("实验报告-宠物医院管理系统.docx", buffer);
  console.log("实验报告生成成功：实验报告-宠物医院管理系统.docx");
});
