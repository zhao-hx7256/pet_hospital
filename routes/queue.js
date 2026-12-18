/**
 * 叫号排队（员工端）。
 *
 * 设计要点：
 *   1. 号票按「日期 + 序号」重新编号，跨天从 A001 开始；
 *   2. 一位医生同一时间只允许一个「叫号中」，叫下一位时上一位自动置为「过号」；
 *   3. 预计等待时间不是拍脑袋：用该医生历史就诊时间的间隔中位数估算，没有数据才用 15 分钟；
 *   4. 签到支持两种入口——客户自己在自助端签到、前台按预约代签到。
 */
const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { wrap, reqInt, AppError } = require('../utils/http');

const STATUS_LIST = ['等待', '叫号中', '就诊中', '过号', '完成'];
const DEFAULT_MINUTES = 15;   // 没有历史数据时的兜底

function todayStr() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 医生平均每位患者的间隔（分钟）。
 * 取最近 200 条就诊记录，按天分组算相邻时间差，取中位数——比平均值抗异常值。
 */
async function avgMinutes(docId) {
    if (!docId) return DEFAULT_MINUTES;
    const [rows] = await db.query(
        `SELECT DATE(treat_time) AS d, TIME_TO_SEC(TIME(treat_time)) AS s
           FROM treatment
          WHERE doc_id = ? AND treat_time IS NOT NULL
       ORDER BY treat_time DESC
          LIMIT 200`, [docId]);
    if (rows.length < 4) return DEFAULT_MINUTES;

    const byDay = new Map();
    rows.forEach(r => {
        const key = r.d instanceof Date ? r.d.toISOString().slice(0, 10) : String(r.d).slice(0, 10);
        if (!byDay.has(key)) byDay.set(key, []);
        byDay.get(key).push(Number(r.s) || 0);
    });

    const gaps = [];
    byDay.forEach(list => {
        list.sort((a, b) => a - b);
        for (let i = 1; i < list.length; i++) {
            const gap = (list[i] - list[i - 1]) / 60;
            // 过滤明显异常的间隔（0 分钟同时看两个、或超过 4 小时）
            if (gap >= 1 && gap <= 240) gaps.push(gap);
        }
    });
    if (gaps.length < 3) return DEFAULT_MINUTES;

    gaps.sort((a, b) => a - b);
    const mid = Math.floor(gaps.length / 2);
    const median = gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
    return Math.max(3, Math.min(60, Math.round(median)));
}

/** 取号：当天序号 +1，UNIQUE 冲突时重试 */
async function createTicket({ ownerId, petId, docId, appointId, priority }) {
    const date = todayStr();
    const prio = ['P0', 'P1', 'P2', 'P3'].includes(priority) ? priority : 'P2';
    const conn = await db.getConnection();
    try {
        for (let attempt = 0; attempt < 3; attempt++) {
            await conn.beginTransaction();
            try {
                const [[row]] = await conn.query(
                    `SELECT COALESCE(MAX(CAST(SUBSTRING(ticket_no, 2) AS UNSIGNED)), 0) AS m
                       FROM queue_ticket WHERE queue_date = ?`, [date]);
                const ticketNo = 'A' + String(Number(row.m) + 1).padStart(3, '0');

                const [[doc]] = docId
                    ? await conn.query('SELECT room FROM doctor WHERE id = ?', [docId])
                    : [[null]];

                const [ins] = await conn.query(
                    `INSERT INTO queue_ticket
                        (ticket_no, queue_date, owner_id, pet_id, doc_id, appoint_id, status, priority, room)
                     VALUES (?,?,?,?,?,?, '等待', ?, ?)`,
                    [ticketNo, date, ownerId, petId, docId, appointId, prio, doc ? doc.room : null]);

                await conn.commit();
                return { id: ins.insertId, ticketNo, date, priority: prio };
            } catch (e) {
                await conn.rollback();
                if (e.code === 'ER_DUP_ENTRY' && attempt < 2) continue;   // 别人抢先取了同号，重来
                throw e;
            }
        }
        throw new AppError('取号人数较多，请稍后重试', 503);
    } finally {
        conn.release();
    }
}

/* ---------------------------- 签到取号 ---------------------------- */
router.post('/checkin', wrap(async (req, res) => {
    const appointmentId = req.body.appointmentId
        ? reqInt(req.body.appointmentId, '预约ID', { min: 1 }) : null;

    let ownerId, petId, docId, petName;

    if (appointmentId) {
        const [[row]] = await db.query(
            `SELECT a.id, a.status, a.doc_id, a.appoint_time,
                    p.id AS pet_id, p.pet_name, p.owner_id
               FROM appointment a JOIN pet p ON p.id = a.pet_id
              WHERE a.id = ?`, [appointmentId]);
        if (!row) throw new AppError('预约不存在', 404);
        if (row.status === '已取消') throw new AppError('该预约已取消，不能签到');
        if (row.status === '已完成') throw new AppError('该预约已完成就诊，不能重复签到');

        const [[exist]] = await db.query(
            `SELECT ticket_no FROM queue_ticket
              WHERE appoint_id = ? AND queue_date = ? AND status <> '完成'`, [appointmentId, todayStr()]);
        if (exist) throw new AppError(`该预约今天已经取过号：${exist.ticket_no}`, 409);

        ownerId = row.owner_id; petId = row.pet_id; docId = row.doc_id; petName = row.pet_name;
    } else {
        petId = reqInt(req.body.pet_id, '宠物', { min: 1 });
        const [[pet]] = await db.query(
            'SELECT id, pet_name, owner_id FROM pet WHERE id = ?', [petId]);
        if (!pet) throw new AppError('宠物不存在', 404);
        ownerId = pet.owner_id;
        petName = pet.pet_name;
        docId = req.body.docId ? reqInt(req.body.docId, '医生', { min: 1 }) : null;
    }

    // 优先级：显式传入 > 预约关联的工单优先级 > 默认 P2
    let priority = ['P0', 'P1', 'P2', 'P3'].includes(req.body.priority) ? req.body.priority : null;
    if (!priority && appointmentId) {
        const [[w]] = await db.query(
            "SELECT priority FROM work_order WHERE appointment_id = ? AND status NOT IN ('已取消','爽约') ORDER BY id DESC LIMIT 1",
            [appointmentId]);
        if (w && w.priority) priority = w.priority;
    }

    const t = await createTicket({ ownerId, petId, docId, appointId: appointmentId, priority });
    const [[doc]] = docId ? await db.query('SELECT room FROM doctor WHERE id = ?', [docId]) : [[null]];

    res.status(201).json({
        ...t,
        petName,
        room: doc ? doc.room : null,
        msg: `${petName} 已取号 ${t.ticketNo}`
    });
}));

/* ---------------------------- 今日队列 ---------------------------- */
router.get('/today', wrap(async (req, res) => {
    const docId = req.query.docId ? reqInt(req.query.docId, '医生', { min: 1 }) : null;
    const status = req.query.status && STATUS_LIST.includes(req.query.status) ? req.query.status : null;

    let sql = `
        SELECT q.id, q.ticket_no, q.status, q.priority, q.room, q.created_at, q.called_at, q.finished_at,
               p.pet_name, p.pet_type, o.name AS owner_name, o.phone AS owner_phone,
               d.doc_name, d.id AS doc_id, q.appoint_id
          FROM queue_ticket q
          JOIN pet   p ON p.id = q.pet_id
          JOIN owner o ON o.id = q.owner_id
     LEFT JOIN doctor d ON d.id = q.doc_id
         WHERE q.queue_date = ?`;
    const params = [todayStr()];

    if (docId) { sql += ' AND q.doc_id = ?'; params.push(docId); }
    if (status) { sql += ' AND q.status = ?'; params.push(status); }
    sql += " ORDER BY FIELD(q.status,'叫号中','就诊中','等待','过号','完成'), FIELD(q.priority,'P0','P1','P2','P3'), q.ticket_no";

    const [rows] = await db.query(sql, params);
    const waiting = rows.filter(r => r.status === '等待').length;
    const minutes = await avgMinutes(docId);

    res.json({
        date: todayStr(),
        avgMinutes: minutes,
        waiting,
        eta: waiting * minutes,
        rows
    });
}));

/* ---------------------------- 工作台：按医生分组 ---------------------------- */
router.get('/board', wrap(async (req, res) => {
    const [rows] = await db.query(
        `SELECT q.id, q.ticket_no, q.status, q.priority, q.room,
                p.pet_name, o.name AS owner_name,
                d.id AS doc_id, d.doc_name
           FROM queue_ticket q
           JOIN pet p ON p.id = q.pet_id
           JOIN owner o ON o.id = q.owner_id
      LEFT JOIN doctor d ON d.id = q.doc_id
          WHERE q.queue_date = ?
       ORDER BY FIELD(q.priority,'P0','P1','P2','P3'), q.ticket_no`, [todayStr()]);

    const [docs] = await db.query('SELECT id, doc_name, room, specialty FROM doctor ORDER BY id');

    const board = docs.map(d => {
        const mine = rows.filter(r => r.doc_id === d.id);
        const calling = mine.find(r => r.status === '叫号中') || null;
        const waiting = mine.filter(r => r.status === '等待');
        return {
            docId: d.id,
            docName: d.doc_name,
            room: d.room,
            specialty: d.specialty,
            calling,
            waitingCount: waiting.length,
            waiting
        };
    });

    res.json({ date: todayStr(), board, unassigned: rows.filter(r => !r.doc_id) });
}));

/* ---------------------------- 状态流转 ---------------------------- */
async function loadTicket(id) {
    const [[row]] = await db.query(
        'SELECT id, status, doc_id FROM queue_ticket WHERE id = ?', [id]);
    if (!row) throw new AppError('号票不存在', 404);
    return row;
}

// 叫号：同一位医生原来「叫号中」的自动置为过号，保证工作台只有一个名字
router.post('/:id/call', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '号票ID', { min: 1 });
    const t = await loadTicket(id);
    if (t.status === '完成') throw new AppError('该号已完成');
    if (t.status === '就诊中') throw new AppError('该号正在就诊中');

    if (t.doc_id) {
        await db.query(
            `UPDATE queue_ticket SET status = '过号'
              WHERE queue_date = ? AND doc_id = ? AND status = '叫号中' AND id <> ?`,
            [todayStr(), t.doc_id, id]);
    }
    await db.query(
        "UPDATE queue_ticket SET status = '叫号中', called_at = NOW() WHERE id = ?", [id]);
    res.json({ msg: '已叫号' });
}));

router.post('/:id/start', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '号票ID', { min: 1 });
    const t = await loadTicket(id);
    if (t.status === '完成') throw new AppError('该号已完成');
    await db.query("UPDATE queue_ticket SET status = '就诊中' WHERE id = ?", [id]);
    res.json({ msg: '已开始就诊' });
}));

router.post('/:id/skip', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '号票ID', { min: 1 });
    const t = await loadTicket(id);
    if (t.status === '完成') throw new AppError('该号已完成');
    await db.query("UPDATE queue_ticket SET status = '过号' WHERE id = ?", [id]);
    res.json({ msg: '已置为过号' });
}));

// 调整候诊优先级：前台可把急症/高风险患者提到 P0 绿色通道，候诊队列自动置顶
router.post('/:id/priority', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '号票ID', { min: 1 });
    const p = String(req.body.priority || '').toUpperCase();
    if (!['P0', 'P1', 'P2', 'P3'].includes(p)) throw new AppError('优先级只能是 P0 / P1 / P2 / P3');
    const t = await loadTicket(id);
    if (t.status === '完成') throw new AppError('该号已完成');
    await db.query('UPDATE queue_ticket SET priority = ? WHERE id = ?', [p, id]);
    res.json({ msg: p === 'P0' ? '已置为急症绿色通道（P0）' : `已调整为 ${p}`, priority: p });
}));

// 完成：号票关闭；如果是预约签到来的，同步把预约改成已完成
router.post('/:id/done', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '号票ID', { min: 1 });
    const [[t]] = await db.query(
        'SELECT id, status, appoint_id FROM queue_ticket WHERE id = ?', [id]);
    if (!t) throw new AppError('号票不存在', 404);
    if (t.status === '完成') throw new AppError('该号已完成');

    await db.query(
        "UPDATE queue_ticket SET status = '完成', finished_at = NOW() WHERE id = ?", [id]);
    if (t.appoint_id) {
        await db.query("UPDATE appointment SET status = '已完成' WHERE id = ? AND status <> '已取消'",
            [t.appoint_id]);
    }
    res.json({ msg: '已完成' });
}));

module.exports = router;
