# 宠物医院管理系统 — Bug 测试与修复报告

- 测试日期：2026-11-12
- 技术栈：Express 5 + MySQL 8（mysql2）+ 原生 HTML/CSS/JS
- 测试方式：接口黑盒测试（curl / Node fetch）+ 数据库直查 + 页面级渲染测试（jsdom）+ 无头浏览器截图核对

---

## 一、先说结论

本轮共定位 **28 个问题**（含 1 处脏数据），其中：

| 级别 | 数量 | 说明 |
| --- | --- | --- |
| P0 严重（功能错误 / 安全） | 9 | 金额对不上、数据查不到、无鉴权、明文密码等 |
| P1 数据正确性 | 10 | 负数金额、负库存、非法状态、重复收款等 |
| P2 体验与健壮性 | 9 | 英文报错、404 返回 HTML、XSS、假数据等 |

已全部修复，并补充了自动化测试：
- 接口冒烟测试 **55 项断言全通过**
- 页面渲染测试 **43 项断言全通过**

代码备份在 `backup_20261112/`，可随时对比改动前后。

---

## 二、你提到的「控制台和收费管理金额对不上」

这是两个独立缺陷叠加的结果，不是一个 bug。

### 原因 1：控制台的「本月收入」根本没有加载

`dashboard.html` 里有这个卡片，但 JS 里从头到尾没有给 `monthIncome` 赋值：

```html
<div class="number" id="monthIncome">¥0</div>   <!-- 永远显示 ¥0 -->
```

`loadStats()` 只请求了 `/pets`、`/appointments`、`/medicines` 三个接口，**金额一次都没取过**。

### 原因 2：收费管理的「本月总收入」其实统计的是「全部时间」

```js
// 修复前
function calcMonthTotal() {
    const total = allBills.filter(b => b.pay_status === '已支付')
                           .reduce((sum, b) => sum + parseFloat(b.total_amount), 0);
}
```

没有任何时间过滤，标签却写着「本月」。而且 `bill` 表当时**没有收款时间字段**，只有 `created_at`（开单时间），即使想按月筛也筛不准——开单和收款可能跨月。

### 修复

1. 数据库补 `paid_at`（实际收款时间），并回填历史账单：`sql/01_schema_patch.sql`
2. 新增统一统计接口 `GET /api/stats`，金额口径只有一处：

```sql
SELECT COALESCE(SUM(total_amount), 0)
FROM bill
WHERE pay_status = '已支付'
  AND DATE_FORMAT(COALESCE(paid_at, created_at), '%Y-%m') = DATE_FORMAT(CURDATE(), '%Y-%m')
```

3. 控制台和收费管理**都调用这个接口**，前端不再自己算钱 → 结构上不可能再对不上。

### 验证

页面渲染测试直接比对两个页面的 DOM 文本：

```
✓ 两页「本月收入」一致（¥635.00 / ¥635.00）
✓ 金额与接口一致（期望 ¥635.00）
```

再用 SQL 手算核对：本月 3 笔已收款 260 + 220 + 155 = 635，一致。

---

## 三、其余问题清单

### P0 严重

| # | 位置 | 现象 | 根因 | 修复 |
| --- | --- | --- | --- | --- |
| 1 | dashboard.html | 本月收入恒为 ¥0 | 从未赋值 | 改读 `/api/stats` |
| 2 | bills.html | 「本月总收入」统计全部已支付账单 | 无时间过滤 | 改用 `/api/stats`，另加月份筛选 |
| 3 | routes/records.js | 就诊记录永远返回 `[]` | 查的是不存在的表 `medical_record`，实际表名 `treatment`；且 `catch` 里 `res.json([])` 把错误吞了 | 改用 `treatment`，补全增删改查 |
| 4 | middleware/auth.js | 不登录就能读写全部数据 | 中间件是空壳 `next()`，且**没有任何路由引用它** | 实现 JWT 校验，全部业务路由挂 `requireAuth` |
| 5 | public/js/*.js | 请求从不带 token | 只把 token 存进 localStorage，fetch 没带 Authorization | 统一封装 `App.api()` 自动带 token，401 自动跳登录 |
| 6 | routes/medicines.js | 编辑药品 404，前端报 `Unexpected token '<'` | 前端会发 `PUT /api/medicines/:id`，后端没有这个路由，Express 返回 HTML 错误页，前端 `res.json()` 解析 HTML 直接抛异常 | 补 `PUT`，并让 404 统一返回 JSON |
| 7 | app.js | 密码明文存储、明文比对；`bcryptjs` 装了没用 | `if (password !== user.password)` | 改为 bcrypt，兼容旧明文并在登录成功后自动升级为哈希 |
| 8 | app.js | JWT 密钥硬编码 | `'your-secret-key'` 写死在代码里 | 改读 `process.env.JWT_SECRET` |
| 9 | bill 表数据 | 3 条历史账单的 `record_id` 指向不存在的就诊记录（1、2） | 建账单时可以手输任意 ID，且当时 `treatment` 表是空的 | 补丁脚本清理脏数据（置 NULL），代码里校验存在性 |

> 第 9 条有个隐藏后果：`treatment` 表当时为空，自增从 1 开始。新建的第一条就诊记录拿到 `id=1`，就"继承"了这些旧账单，导致开单被判定为「已结算」。测试时确实复现了，已通过清理脏数据 + 唯一性校验解决。

### P1 数据正确性

| # | 位置 | 现象 | 修复 |
| --- | --- | --- | --- |
| 10 | POST /api/bills | `registration_fee: -100` 能成功入账，总金额为负 | 金额校验：必须是数字、≥0、两位小数 |
| 11 | POST /api/bills | `registration_fee: "abc"` 静默变成 0 | 非数字直接报错「必须是有效金额」 |
| 12 | POST /api/bills | 总金额为 0 也能开单 | 拒绝「总金额必须大于 0」 |
| 13 | POST /api/medicines | 库存可以填 -50 | 校验 0 ≤ stock ≤ 999999 |
| 14 | PUT /api/appointments/:id/status | 状态可以写成任意字符串 | 白名单：待就诊 / 已完成 / 已取消 |
| 15 | POST /api/appointments | 时间填「昨天下午」直接抛 MySQL 英文错误 | 统一 `dateTime()` 校验并规范化格式，支持 `datetime-local` 的 `T` 分隔 |
| 16 | PUT /api/bills/:id/pay | 同一账单可以重复收款；不存在的账单也返回「收款成功」 | 先查存在性，已支付返回 409；`UPDATE ... WHERE pay_status<>'已支付'` 兜底并发 |
| 17 | 同一就诊记录 | 可以重复开多张已结算账单 | 已存在已支付账单时拒绝开单 |
| 18 | 统计口径 | 已过期药品（`is_expired`）不计入控制台「库存预警」，只算临期和低库存 → 控制台 1 条、药品页 2 条 | 预警 = 已过期 + 30 天内到期 + 库存 < 10，接口分别返回三个数，页面直接展示 |
| 19 | dashboard.html | 今日预约用 `new Date().toISOString()` 取日期（UTC），北京时间 08:00 前会算成昨天 | 改为 SQL `DATE(appoint_time) = CURDATE()` |
| 20 | POST /api/pets | 年龄/体重无范围，库里存在 `age=100` 的宠物 | 年龄 0–100、体重 0–200 |

### P2 体验与健壮性

| # | 位置 | 现象 | 修复 |
| --- | --- | --- | --- |
| 21 | 所有接口 | SQL 报错原文（英文）直接返回前端：`Cannot delete or update a parent row: a foreign key constraint fails...` | 统一错误处理，按 MySQL 错误码翻译成中文，真实原因只打日志 |
| 22 | 任意 404 | 返回 HTML，前端 `res.json()` 崩溃 | `/api/*` 统一返回 `{ error: "接口不存在：..." }` |
| 23 | 删除主人/宠物/医生 | 有外键就报英文错误，用户不知道怎么办 | 先返回 409 + 中文说明（名下有几只宠物/几条记录），前端二次确认后用 `?cascade=1` 级联删除或 `?unbind=1` 解绑 |
| 24 | bills.html | 创建账单要**手输「就诊记录ID」**，而系统根本没有能创建就诊记录的入口 | 改为下拉选择就诊记录，自动带出诊疗费；并新增「就诊记录」页面补齐流程 |
| 25 | doctors | 没有医生管理页面；`/api/doctors` 也没有 `PUT` | 新增 `doctors.html` + `PUT /api/doctors/:id` |
| 26 | 所有列表 | `innerHTML` 直接拼数据库内容，存在 XSS | 统一 `App.escapeHtml()` 转义 |
| 27 | owners.html | 搜索时 `o.phone.includes(kw)`，phone 为 null 直接报错 | 全部转 `String(x || '')` 后匹配 |
| 28 | medicines.html | 新增药品时库存填 0 被判为「未填写」 | 改为 `value === ''` 判空 |

### 顺带修掉的「假数据 / 误导文案」

| 位置 | 原文案 | 问题 | 现在 |
| --- | --- | --- | --- |
| 控制台 | 在院宠物 | 统计的是宠物总数，不是住院数 | 在册宠物 |
| 控制台 | ↑ 较昨日 | 写死的假数据，永远显示上涨 | 真实对比昨日预约数 |
| 控制台 | 本月收入 | 恒为 0 | 真实数据 + 与上月对比 |
| 收费页 | 本月总收入 | 统计全部 | 本月 + 月份筛选 |

---

## 四、新增与调整

### 新增接口

| 接口 | 说明 |
| --- | --- |
| `GET /api/stats` | 统一统计：今日/昨日预约、待就诊、在册宠物、库存预警（过期/临期/低库存）、本月收入、上月收入、今日收入、待收款、近 12 个月收入趋势 |
| `GET /api/me` | 校验当前登录态 |
| `PUT /api/medicines/:id` | 药品编辑（原先缺失） |
| `PATCH /api/medicines/:id/stock` | 入库 / 出库（`delta` 正负） |
| `PUT /api/bills/:id` | 未支付账单改价 |
| `DELETE /api/bills/:id` | 未支付账单作废 |
| `PUT /api/doctors/:id` | 医生编辑 |
| `PUT/DELETE /api/records/:id` | 就诊记录编辑/删除（原先只有 GET 且查错表） |

### 新增页面

- `doctors.html` — 医生管理（预约必须有医生可选）
- `records.html` — 就诊记录，支持从预约「转就诊」、一键「开账单」

### 前端重构

新增两个公共文件，消除 7 个页面各写一遍的重复代码：

- `public/css/style.css` — 公共样式（原本是空文件，样式全散落在各页面 `<style>` 里）
- `public/js/api.js` — 请求封装、登录态、金额/日期格式化、HTML 转义、侧边栏渲染、Toast 提示

副作用修复：`API_URL` 不再硬编码 `http://localhost:3000`，改为跟随当前域名。

### 数据库变更（`sql/01_schema_patch.sql`，可重复执行）

| 变更 | 原因 |
| --- | --- |
| `bill` 新增 `paid_at DATETIME` | 准确统计本月收入 |
| `bill` 新增索引 `idx_bill_pay(pay_status, paid_at)` | 统计查询走索引 |
| `bill.record_id` 脏数据清理 | 指向不存在的就诊记录 |
| `treatment.doc_id` 改为可空 | 未分配医生时也能先记诊疗 |
| `medicine` 新增 `update_time` | 库存变动可追溯 |

---

## 五、测试覆盖

### 接口冒烟测试 `npm test`（55 项）

跑的是真实业务流程：主人 → 宠物 → 医生 → 预约 → 就诊 → 开账单 → 收款 → 统计核对 → 级联删除，并覆盖上述所有异常输入。脚本自带清理，不会留脏数据。

```
[1] 登录与鉴权        6 项
[2] 统计接口          1 项
[3] 基础档案          8 项
[4] 预约              7 项
[5] 就诊记录          4 项
[6] 账单与金额       10 项
[7] 收款与统计一致性  7 项
[8] 药品库存          9 项
[9] 级联删除保护      4 项
```

其中关键一条：

```
✓ 本月收入按实际收款增加 250.5
✓ 统计接口「本月收入」与账单本月已收合计一致
```

### 页面渲染测试 `npm run test:ui`（43 项）

用 jsdom 真实加载 8 个页面，执行页面脚本、真实调用后端接口，断言：无 JS 报错、侧边栏渲染、列表有数据、用户名回显、两页金额一致。

---

## 六、遗留 / 下一步

### 可以继续做的

1. **角色权限**：登录已返回角色（管理员/医生/前台/药房管理员），`requireRole()` 已备好但还没启用。例如：药房管理员只能进药品页，前台不能删账单。
2. **药品与账单联动**：现在开账单时药品费是手填的。可以做成「选择药品 + 数量 → 自动扣库存、自动算金额」。
3. **分页**：目前所有列表都是全量返回，数据量大了会慢。
4. **密码强度 / 修改密码**：目前所有演示账号密码都是 123456。

### 关于 Dify 两个助手的接入（下一步）

现有代码已经为此留好了位置，建议两个助手都走 **服务端转发**，不要把 Dify 的 API Key 放前端：

| 助手 | 前端入口 | 后端接口 | 给 Dify 的上下文 |
| --- | --- | --- | --- |
| 导诊小助手 | 预约页 / 新增预约弹窗旁「不确定挂什么科？」 | `POST /api/ai/triage` | 宠物种类、年龄、体重、主诉文本 |
| 数据分析小助手 | 控制台右侧「问一句」对话框 | `POST /api/ai/insight` | `/api/stats` 的结果 + 近 12 个月趋势（先把数据算好再给模型，比让它自己查库稳） |

关键点：
- Dify 用「工作流」还是「对话型应用」决定前端是单轮还是多轮，多轮需要传 `conversation_id`；
- 后端只做转发 + 超时 + 兜底，`DIFY_API_KEY` 放 `process.env`；
- 数据分析助手建议让后端先把 SQL 结果查出来，把 JSON 丢给模型做解读，避免让模型生成 SQL（有注入和幻觉风险）。

需要的话，下一步我可以直接把这两个接口和前端对话框搭出来。
