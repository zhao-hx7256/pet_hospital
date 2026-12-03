/**
 * 造今日叫号演示数据。
 *
 * 做三件事：
 *   1. 给今天补几条预约（宠物轮流分配给不同医生，服务类型在 6 个值里轮）；
 *   2. 每条预约都签到取号；
 *   3. 每位医生叫第一位，这样工作台和大屏上都能看到「正在就诊」。
 *
 * 幂等：今天已经取过号的预约会跳过；「叫号中」的号票会先放回等待再重新叫，
 * 所以重复执行的结果始终是「每位医生 1 位在诊」，可以反复跑。
 * 用法：node scripts/demo_queue.js
 */
require('dotenv').config();
const db = require('../config/db');

function pad(n) { return String(n).padStart(2, '0'); }

function todayAt(hour, minute) {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
        + `${pad(hour)}:${pad(minute)}:00`;
}

const SERVICES = ['挂号', '疫苗', '体检', '手术', '驱虫', '美容'];

(async () => {
    const [docs] = await db.query('SELECT id, doc_name FROM doctor ORDER BY id');
    const [pets] = await db.query('SELECT id, pet_name, owner_id FROM pet ORDER BY id LIMIT 12');

    if (!docs.length || !pets.length) {
        console.log('缺少医生或宠物数据，先跑 seed 再执行本脚本');
        process.exit(1);
    }

    let created = 0, ticketed = 0;

    // 今天已经取过号的预约 id，避免重复取号
    const [existing] = await db.query(
        "SELECT appoint_id FROM queue_ticket WHERE queue_date = CURDATE() AND appoint_id IS NOT NULL");
    const taken = new Set(existing.map(r => r.appoint_id));

    // 每位医生安排 2 位患者，时间从 09:00 起每 20 分钟一个
    let idx = 0;
    for (let di = 0; di < Math.min(docs.length, 6); di++) {
        const doc = docs[di];
        for (let slot = 0; slot < 2; slot++) {
            const pet = pets[idx % pets.length];
            idx++;
            const when = todayAt(9 + di, slot * 20);

            // 同一只宠物同一时间不重复建
            const [[dup]] = await db.query(
                `SELECT id FROM appointment WHERE pet_id=? AND appoint_time=? AND status='待就诊'`,
                [pet.id, when]);
            let appointId = dup && dup.id;

            if (!appointId) {
                const [ins] = await db.query(
                    `INSERT INTO appointment (pet_id, doc_id, appoint_time, service_type, status)
                     VALUES (?,?,?,?,'待就诊')`,
                    [pet.id, doc.id, when, SERVICES[(di + slot) % SERVICES.length]]);
                appointId = ins.insertId;
                created++;
            }

            if (taken.has(appointId)) continue;

            const [[mx]] = await db.query(
                `SELECT COALESCE(MAX(CAST(SUBSTRING(ticket_no,2) AS UNSIGNED)),0) AS m
                   FROM queue_ticket WHERE queue_date = CURDATE()`);
            const ticketNo = 'A' + String(Number(mx.m) + 1).padStart(3, '0');

            const [[docRoom]] = await db.query('SELECT room FROM doctor WHERE id=?', [doc.id]);
            await db.query(
                `INSERT INTO queue_ticket
                    (ticket_no, queue_date, owner_id, pet_id, doc_id, appoint_id, status, room)
                 VALUES (?, CURDATE(), ?, ?, ?, ?, '等待', ?)`,
                [ticketNo, pet.owner_id, pet.id, doc.id, appointId, docRoom ? docRoom.room : null]);
            taken.add(appointId);
            ticketed++;
        }
    }

    // 重复执行时先把「叫号中」放回等待，避免越跑越多（大屏会挤成十几行）
    const [back] = await db.query(
        "UPDATE queue_ticket SET status='等待', called_at=NULL WHERE queue_date=CURDATE() AND status='叫号中'");
    if (back.affectedRows) console.log(`重置 ${back.affectedRows} 个叫号中号票`);

    // 每位医生叫第一位
    const [waiting] = await db.query(
        `SELECT id, doc_id FROM queue_ticket
          WHERE queue_date = CURDATE() AND status='等待'
       ORDER BY ticket_no`);
    const calledDoc = new Set();
    let called = 0;
    for (const w of waiting) {
        if (!w.doc_id || calledDoc.has(w.doc_id)) continue;
        calledDoc.add(w.doc_id);
        await db.query(
            "UPDATE queue_ticket SET status='叫号中', called_at=NOW() WHERE id=?", [w.id]);
        called++;
    }

    const [[stat]] = await db.query(
        `SELECT COUNT(*) AS total,
                SUM(status='等待') AS waiting,
                SUM(status='叫号中') AS calling
           FROM queue_ticket WHERE queue_date = CURDATE()`);

    console.log(`新增预约 ${created} 条，取号 ${ticketed} 个，叫号 ${called} 位`);
    console.log(`今日号票：共 ${stat.total} 个，等待 ${stat.waiting} 个，叫号中 ${stat.calling} 个`);
    console.log('打开 http://localhost:3000/queue.html 看工作台，display.html 看大屏');
    process.exit(0);
})().catch(e => {
    console.error('生成失败:', e.message);
    process.exit(1);
});
