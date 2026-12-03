/**
 * 叫号大屏数据（免登录）。
 *
 * 只暴露"号票 + 诊室 + 宠物名 + 人数"这类公开展示信息，
 * 绝不返回主人姓名、手机号、诊断等隐私内容。
 * 大屏 5 秒轮询一次即可，不做 WebSocket。
 */
const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { wrap } = require('../utils/http');

function todayStr() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 全局平均每位患者间隔：取各医生中位数的中位数，没数据用 15 */
async function globalAvgMinutes() {
    const [rows] = await db.query(
        `SELECT d.id,
                COUNT(t.id) AS n
           FROM doctor d
      LEFT JOIN treatment t ON t.doc_id = d.id AND DATE(t.treat_time) = CURDATE()
          GROUP BY d.id`);
    // 当天已有就诊记录的医生，按"当天接诊人数"和已经过去的小时数粗算
    const now = new Date();
    const openHour = 9, closeHour = 18;
    const elapsed = Math.max(1, Math.min(now.getHours() - openHour, closeHour - openHour));
    const active = rows.filter(r => Number(r.n) > 0);
    if (!active.length) return 15;
    const perHour = active.reduce((s, r) => s + Number(r.n), 0) / active.length / elapsed;
    if (!perHour) return 15;
    return Math.max(5, Math.min(45, Math.round(60 / perHour)));
}

router.get('/', wrap(async (req, res) => {
    const date = todayStr();

    const [calling] = await db.query(
        `SELECT q.ticket_no, q.room, d.doc_name, p.pet_name
           FROM queue_ticket q
      LEFT JOIN doctor d ON d.id = q.doc_id
           JOIN pet p ON p.id = q.pet_id
          WHERE q.queue_date = ? AND q.status = '叫号中'
       ORDER BY q.called_at DESC`, [date]);

    const [[cnt]] = await db.query(
        `SELECT COUNT(*) AS waiting FROM queue_ticket
          WHERE queue_date = ? AND status = '等待'`, [date]);

    // 预计等待按「最长的一队」算，不是把所有医生的队列加在一起。
    // 6 位医生各排 1 个人，实际等 15 分钟就够了，不该显示 90 分钟。
    const [[longest]] = await db.query(
        `SELECT COALESCE(MAX(n), 0) AS m FROM (
            SELECT COUNT(*) AS n FROM queue_ticket
             WHERE queue_date = ? AND status = '等待' AND doc_id IS NOT NULL
          GROUP BY doc_id
         ) t`, [date]);

    const [next] = await db.query(
        `SELECT ticket_no FROM queue_ticket
          WHERE queue_date = ? AND status = '等待'
       ORDER BY ticket_no LIMIT 3`, [date]);

    // 今日已接诊：只用于大屏右下角的一格数字，不含任何个人信息
    const [[doneCnt]] = await db.query(
        `SELECT COUNT(*) AS n FROM queue_ticket
          WHERE queue_date = ? AND status = '完成'`, [date]);

    const avg = await globalAvgMinutes();

    res.json({
        date,
        time: new Date().toTimeString().slice(0, 5),
        calling: calling.map(c => ({
            ticketNo: c.ticket_no,
            room: c.room || '',
            doctor: c.doc_name || '',
            petName: c.pet_name
        })),
        waitingTotal: Number(cnt.waiting),
        finishedToday: Number(doneCnt.n),
        eta: Number(longest.m || 0) * avg,
        next: next.map(n => n.ticket_no)
    });
}));

module.exports = router;
