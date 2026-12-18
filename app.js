// 必须在其它 require 之前：db.js 和 routes/ai.js 都要读环境变量
require('dotenv').config();

const path = require('path');
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const db = require('./config/db');
const { requireAuth, requireStaff, requireOwner, requireRole, JWT_SECRET } = require('./middleware/auth');
const { errorHandler, wrap, reqStr, AppError } = require('./utils/http');
const ownerCode = require('./services/owner-code');

const app = express();

app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

/* ---------------------------- 登录 ---------------------------- */
app.post('/api/login', wrap(async (req, res) => {
    const username = reqStr(req.body.username, '用户名', 50);
    const password = reqStr(req.body.password, '密码', 100);

    const [rows] = await db.query('SELECT * FROM user WHERE username = ?', [username]);
    if (rows.length === 0) return res.status(401).json({ error: '用户名或密码不正确' });

    const user = rows[0];
    // 数据库里存在历史明文密码，兼容处理；新密码均走 bcrypt
    const stored = String(user.password || '');
    const isHash = stored.startsWith('$2a$') || stored.startsWith('$2b$') || stored.startsWith('$2y$');
    const ok = isHash ? await bcrypt.compare(password, stored) : password === stored;
    if (!ok) return res.status(401).json({ error: '用户名或密码不正确' });

    // 命中明文密码时顺手升级为哈希，不改明文登录体验
    if (!isHash) {
        try {
            const hash = await bcrypt.hash(password, 10);
            await db.query('UPDATE user SET password=? WHERE user_id=?', [hash, user.user_id]);
        } catch (e) { /* 升级失败不影响本次登录 */ }
    }

    const token = jwt.sign(
        { kind: 'staff', userId: user.user_id, username: user.username, role: user.role },
        JWT_SECRET,
        { expiresIn: '12h' }
    );
    res.json({ token, kind: 'staff', role: user.role, name: user.real_name || user.username });
}));

/* ---------------------- 宠物主人登录（免登录接口） ---------------------- */
// 演示环境不接短信，验证码由接口直接返回、页面显示；详见 services/owner-code.js
app.post('/api/portal/send-code', wrap(async (req, res) => {
    const phone = ownerCode.normPhone(req.body.phone);
    if (!ownerCode.validPhone(phone)) throw new AppError('手机号格式不正确', 400);

    const [[owner]] = await db.query(
        'SELECT id, name FROM owner WHERE phone = ? LIMIT 1', [phone]);

    const r = ownerCode.sendCode(phone);
    if (!r.ok) throw new AppError(r.error, 429);

    res.json({
        ok: true,
        exists: !!owner,                     // false = 新客户，前端要多问一个姓名
        name: owner ? owner.name : '',
        code: r.code,                        // 演示模式才有；生产模式是 undefined
        demo: r.demo
    });
}));

app.post('/api/portal/login', wrap(async (req, res) => {
    const phone = ownerCode.normPhone(req.body.phone);
    const v = ownerCode.verifyCode(phone, req.body.code);
    if (!v.ok) throw new AppError(v.error, 400);

    let [[owner]] = await db.query(
        'SELECT id, name, phone FROM owner WHERE phone = ? LIMIT 1', [phone]);

    // 新客户：验证码通过即建档，顺手完成注册
    if (!owner) {
        const name = reqStr(req.body.name, '姓名', 30);
        const [ins] = await db.query(
            'INSERT INTO owner (name, phone) VALUES (?, ?)', [name, phone]);
        owner = { id: ins.insertId, name, phone };
    }

    const token = jwt.sign(
        { kind: 'owner', ownerId: owner.id, name: owner.name, role: '主人' },
        JWT_SECRET,
        { expiresIn: '12h' }
    );
    res.json({
        token, kind: 'owner', role: '主人',
        ownerId: owner.id, name: owner.name, phone: owner.phone
    });
}));

// 校验当前登录态（前端刷新页面时可用），员工与主人共用
app.get('/api/me', requireAuth, wrap(async (req, res) => {
    if (req.user.kind === 'owner') {
        const [[o]] = await db.query(
            'SELECT id, name, phone FROM owner WHERE id = ?', [req.user.ownerId]);
        if (!o) return res.status(401).json({ error: '账号不存在，请重新登录' });
        return res.json({ kind: 'owner', ownerId: o.id, name: o.name, phone: o.phone, role: '主人' });
    }
    const [[user]] = await db.query(
        'SELECT user_id, username, role, real_name FROM user WHERE user_id=?', [req.user.userId]);
    if (!user) return res.status(401).json({ error: '账号不存在，请重新登录' });
    res.json({ ...user, kind: 'staff' });
}));

/* ---------------------------- 业务路由 ---------------------------- */
// 员工后台：除登录外全部需要 token，且必须员工身份（主人 token 不能调管理接口）。
// 第二层是角色白名单——前端藏菜单只是"不显示"，这里才是真正拦住的地方。

/** 读放开、写收口：GET 直接放行，其余方法再过一遍角色校验 */
function guardWrites(roleCheck) {
    return (req, res, next) => (req.method === 'GET' ? next() : roleCheck(req, res, next));
}

app.use('/api/owners', requireAuth, requireStaff,
    requireRole('管理员', '前台'), require('./routes/owners'));
// 宠物档案：医生写病历时也要看，所以全体员工只读
app.use('/api/pets', requireAuth, requireStaff, require('./routes/pets'));
// 医生名单谁都要看（排班、预约），但增删改只有管理员能动
app.use('/api/doctors', requireAuth, requireStaff,
    guardWrites(requireRole('管理员')), require('./routes/doctors'));
app.use('/api/appointments', requireAuth, requireStaff,
    requireRole('管理员', '前台', '医生'), require('./routes/appointments'));
app.use('/api/records', requireAuth, requireStaff,
    requireRole('管理员', '前台', '医生'), require('./routes/records'));
// 药品库存只给药房和管理员，前台/医生看不到进价与库存
app.use('/api/medicines', requireAuth, requireStaff,
    requireRole('管理员', '药房管理员'), require('./routes/medicines'));
app.use('/api/bills', requireAuth, requireStaff,
    requireRole('管理员', '前台'), require('./routes/bills'));
// 经营汇总对所有员工可见，但不含客户个人信息（见 services/stats.js）
app.use('/api/stats', requireAuth, requireStaff, require('./routes/stats'));

// 主人自助端：只认主人身份，数据范围在路由里按 ownerId 收窄
app.use('/api/portal', requireAuth, requireOwner, require('./routes/portal'));

// 叫号大屏：免登录只读公开信息（号票 / 诊室 / 宠物名 / 优先级，不含主人姓名与手机号）
app.use('/api/queue/display', require('./routes/queue-display'));
// 叫号工作台：仅员工身份（管理员 / 前台 / 医生），号码与宠物名属院内数据
app.use('/api/queue', requireAuth, requireStaff,
    requireRole('管理员', '前台', '医生'), require('./routes/queue'));

// B 端院内工作台：咨询工作台 / 预检单 / 预约工单 / 规则设置 / 驾驶舱
// 咨询与预检：前台、管理员、医生都能处理；工单与规则设置收口到前台与管理员
app.use('/api/consult', requireAuth, requireStaff,
    requireRole('管理员', '前台', '医生'), require('./routes/consult'));
app.use('/api/intake', requireAuth, requireStaff,
    requireRole('管理员', '前台', '医生'), require('./routes/intake'));
app.use('/api/workorders', requireAuth, requireStaff,
    requireRole('管理员', '前台'), require('./routes/workorders'));
app.use('/api/settings', requireAuth, requireStaff,
    requireRole('管理员', '前台'), require('./routes/settings'));
app.use('/api/workbench', requireAuth, requireStaff, require('./routes/workbench'));

// 预检 H5：主人凭一次性 token 访问，不走员工登录
app.use('/api/intake-h5', require('./routes/intake-h5'));

// AI 助手：员工和主人都会用（主人侧导诊自动按登录身份查档案）
app.use('/api/ai', requireAuth, require('./routes/ai'));

/* ---------------------------- 兜底 ---------------------------- */
// 未匹配的 /api 一律返回 JSON，否则前端 res.json() 会因 HTML 报错页崩溃
app.use('/api', (req, res) => {
    res.status(404).json({ error: `接口不存在：${req.method} ${req.originalUrl}` });
});

app.use(errorHandler);

const PORT = Number(process.env.PORT) || 3000;
const server = app.listen(PORT, () => {
    console.log(`服务器运行在 http://localhost:${PORT}`);
});

process.on('SIGINT', () => {
    console.log('\n正在关闭服务...');
    server.close(() => process.exit(0));
});

module.exports = app;
