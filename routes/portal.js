/**
 * 宠物主人自助端接口。
 *
 * 与后台 /api/owners 等接口的区别：
 *   1. 身份来自 token 里的 ownerId，不接受前端传 owner_id（否则可以查别人）；
 *   2. 每条 SQL 都用 `JOIN pet p ON ... WHERE p.owner_id = ?` 收窄数据范围；
 *   3. 只能改自己的数据：加自己的宠物、约自己的宠物、取消自己的预约。
 */
const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { wrap, reqInt, reqStr, optStr, dateTime, enumVal, AppError } = require('../utils/http');

const SERVICE_TYPES = ['挂号', '疫苗', '手术', '体检', '驱虫', '美容'];

/** 当前登录主人 id（requireOwner 已保证存在） */
const me = req => req.user.ownerId;

/* ---------------------------- 我的档案 ---------------------------- */
router.get('/profile', wrap(async (req, res) => {
    const [[owner]] = await db.query(
        'SELECT id, name, phone, address, create_time FROM owner WHERE id = ?', [me(req)]);
    if (!owner) throw new AppError('档案不存在', 404);

    const [[stat]] = await db.query(
        `SELECT (SELECT COUNT(*) FROM pet WHERE owner_id = ?) AS pet_count,
                (SELECT COUNT(*) FROM treatment t JOIN pet p ON p.id = t.pet_id
                  WHERE p.owner_id = ?) AS visit_count,
                (SELECT COUNT(*) FROM appointment a JOIN pet p ON p.id = a.pet_id
                  WHERE p.owner_id = ? AND a.status = '待就诊'
                    AND a.appoint_time >= NOW()) AS upcoming_count`,
        [owner.id, owner.id, owner.id]);

    res.json({ ...owner, ...stat });
}));

/* ---------------------------- 我的宠物 ---------------------------- */
router.get('/pets', wrap(async (req, res) => {
    const [rows] = await db.query(
        `SELECT id, pet_name, pet_type, breed, age, weight
           FROM pet WHERE owner_id = ? ORDER BY id`, [me(req)]);
    res.json(rows);
}));

router.post('/pets', wrap(async (req, res) => {
    const pet_name = reqStr(req.body.pet_name, '宠物名', 30);
    const pet_type = reqStr(req.body.pet_type, '宠物类型', 30);
    const breed = optStr(req.body.breed, '品种', 30);
    const age = req.body.age === '' || req.body.age === null || req.body.age === undefined
        ? null : reqInt(req.body.age, '年龄', { min: 0, max: 30 });

    let weight = null;
    if (req.body.weight !== '' && req.body.weight !== null && req.body.weight !== undefined) {
        const w = Number(req.body.weight);
        if (!Number.isFinite(w)) throw new AppError('体重必须是数字');
        if (w < 0.1 || w > 100) throw new AppError('体重需在 0.1 ~ 100 kg 之间');
        weight = Math.round(w * 100) / 100;
    }

    const [r] = await db.query(
        'INSERT INTO pet (pet_name, pet_type, breed, age, weight, owner_id) VALUES (?,?,?,?,?,?)',
        [pet_name, pet_type, breed, age, weight, me(req)]);
    res.status(201).json({ id: r.insertId, msg: '已添加' });
}));

/* ---------------------------- 可预约的医生 ---------------------------- */
// 只返回必要的展示字段，不返回手机号
router.get('/doctors', wrap(async (req, res) => {
    const [rows] = await db.query(
        'SELECT id, doc_name, specialty FROM doctor ORDER BY id');
    res.json(rows);
}));

/* ---------------------------- 我的预约 ---------------------------- */
router.get('/appointments', wrap(async (req, res) => {
    const [rows] = await db.query(
        `SELECT a.id, a.appoint_time, a.service_type, a.status,
                p.pet_name, p.pet_type, d.doc_name AS doctor_name
           FROM appointment a
           JOIN pet p ON p.id = a.pet_id
      LEFT JOIN doctor d ON d.id = a.doc_id
          WHERE p.owner_id = ?
       ORDER BY a.appoint_time DESC, a.id DESC`, [me(req)]);
    res.json(rows);
}));

router.post('/appointments', wrap(async (req, res) => {
    const pet_id = reqInt(req.body.pet_id, '宠物', { min: 1 });
    const doc_id = req.body.doc_id === '' || req.body.doc_id === null || req.body.doc_id === undefined
        ? null : reqInt(req.body.doc_id, '医生', { min: 1 });
    const service_type = enumVal(req.body.service_type, '服务类型', SERVICE_TYPES);
    const appoint_time = dateTime(req.body.appoint_time, '预约时间');

    // 时间不能是过去（留 10 分钟余量，避免提交时刚好过点）
    const when = new Date(appoint_time.replace(' ', 'T'));
    if (when.getTime() < Date.now() - 10 * 60 * 1000) {
        throw new AppError('预约时间不能早于当前时间');
    }

    // 关键校验：这只宠物必须是自己的，否则可以给别人家的宠物挂号
    const [[pet]] = await db.query(
        'SELECT id, pet_name FROM pet WHERE id = ? AND owner_id = ?', [pet_id, me(req)]);
    if (!pet) throw new AppError('所选宠物不在您的名下，请刷新后重新选择');

    if (doc_id !== null) {
        const [[doc]] = await db.query('SELECT id FROM doctor WHERE id = ?', [doc_id]);
        if (!doc) throw new AppError('所选医生不存在，请刷新后重新选择');
    }

    // 同一只宠物同一时间不允许重复预约
    const [[dup]] = await db.query(
        `SELECT id FROM appointment
          WHERE pet_id = ? AND appoint_time = ? AND status = '待就诊'`, [pet_id, appoint_time]);
    if (dup) throw new AppError('这只宠物在这个时间已经约过了');

    const [r] = await db.query(
        `INSERT INTO appointment (pet_id, doc_id, appoint_time, service_type, status)
         VALUES (?,?,?,?, '待就诊')`,
        [pet_id, doc_id, appoint_time, service_type]);

    res.status(201).json({
        id: r.insertId,
        msg: `已为「${pet.pet_name}」预约 ${appoint_time.slice(0, 16)} 的${service_type}`
    });
}));

// 取消：只能取消自己的、且还是「待就诊」的
router.delete('/appointments/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '预约ID', { min: 1 });

    const [[row]] = await db.query(
        `SELECT a.id, a.status, a.appoint_time
           FROM appointment a JOIN pet p ON p.id = a.pet_id
          WHERE a.id = ? AND p.owner_id = ?`, [id, me(req)]);
    if (!row) throw new AppError('预约不存在，或不属于您', 404);
    if (row.status === '已完成') throw new AppError('已完成的预约不能取消');
    if (row.status === '已取消') throw new AppError('该预约已经取消过了');

    await db.query("UPDATE appointment SET status = '已取消' WHERE id = ?", [id]);
    res.json({ msg: '已取消预约' });
}));

/* ---------------------------- 我的就诊记录 ---------------------------- */
router.get('/records', wrap(async (req, res) => {
    const [rows] = await db.query(
        `SELECT t.id, t.treat_time, t.diagnose, t.med_used, t.total_fee,
                p.pet_name, d.doc_name AS doctor_name,
                b.id AS bill_id, b.pay_status, b.total_amount
           FROM treatment t
           JOIN pet p ON p.id = t.pet_id
      LEFT JOIN doctor d ON d.id = t.doc_id
      LEFT JOIN bill b ON b.record_id = t.id
          WHERE p.owner_id = ?
       ORDER BY t.treat_time DESC, t.id DESC`, [me(req)]);
    res.json(rows);
}));

/* ---------------------------- 我的账单 ---------------------------- */
router.get('/bills', wrap(async (req, res) => {
    const [rows] = await db.query(
        `SELECT b.id, b.registration_fee, b.treatment_fee, b.medicine_fee,
                b.total_amount, b.pay_status, b.paid_at, b.created_at,
                p.pet_name, t.diagnose, t.treat_time
           FROM bill b
           JOIN treatment t ON t.id = b.record_id
           JOIN pet p ON p.id = t.pet_id
          WHERE p.owner_id = ?
       ORDER BY b.created_at DESC, b.id DESC`, [me(req)]);

    const [[sum]] = await db.query(
        `SELECT
            COALESCE(SUM(CASE WHEN b.pay_status = '已支付' THEN b.total_amount END), 0) AS paid,
            COALESCE(SUM(CASE WHEN b.pay_status <> '已支付' THEN b.total_amount END), 0) AS unpaid
         FROM bill b
         JOIN treatment t ON t.id = b.record_id
         JOIN pet p ON p.id = t.pet_id
        WHERE p.owner_id = ?`, [me(req)]);

    res.json({ rows, paid: Number(sum.paid), unpaid: Number(sum.unpaid) });
}));

module.exports = router;
