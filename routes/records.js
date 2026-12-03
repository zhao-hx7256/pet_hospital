const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { wrap, reqInt, reqStr, optStr, money, dateTime, AppError } = require('../utils/http');
const { pagingQuery, limitClause } = require('../utils/paging');

/**
 * 就诊记录（treatment 表）
 * 原实现查的是不存在的 medical_record 表，且 catch 里直接 return []，
 * 导致接口永远返回空数组、错误被完全吞掉。
 */

const BASE_SQL = `
    SELECT t.*, p.pet_name, p.pet_type, o.name AS owner_name, o.phone AS owner_phone,
           d.doc_name AS doctor_name,
           (SELECT COUNT(*) FROM bill b WHERE b.record_id = t.id) AS bill_count
    FROM treatment t
    LEFT JOIN pet    p ON t.pet_id = p.id
    LEFT JOIN owner  o ON p.owner_id = o.id
    LEFT JOIN doctor d ON t.doc_id = d.id`;

router.get('/', wrap(async (req, res) => {
    const kw = (req.query.q || '').toString().trim();
    let sql = BASE_SQL + ' WHERE 1=1';
    const params = [];
    if (kw) {
        sql += ' AND (p.pet_name LIKE ? OR o.name LIKE ? OR t.diagnose LIKE ?)';
        params.push(`%${kw}%`, `%${kw}%`, `%${kw}%`);
    }
    sql += ' ORDER BY t.treat_time DESC, t.id DESC';
    const pg = pagingQuery(req.query);
    const [[{ total }]] = await db.query(`SELECT COUNT(*) AS total FROM (${sql}) x`, params);
    const [rows] = await db.query(sql + limitClause(pg), params);
    res.json({ rows, total, page: pg.page, pageSize: pg.pageSize });
}));

router.get('/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '就诊ID', { min: 1 });
    const [[row]] = await db.query(BASE_SQL + ' WHERE t.id = ?', [id]);
    if (!row) throw new AppError('该就诊记录不存在', 404);
    res.json(row);
}));

router.post('/', wrap(async (req, res) => {
    const pet_id = reqInt(req.body.pet_id, '宠物', { min: 1 });
    const doc_id = req.body.doc_id === '' || req.body.doc_id === null || req.body.doc_id === undefined
        ? null : reqInt(req.body.doc_id, '医生', { min: 1 });
    const diagnose = reqStr(req.body.diagnose, '诊断结果', 2000);
    const med_used = optStr(req.body.med_used, '用药清单', 200);
    const total_fee = money(req.body.total_fee, '诊疗费用');
    const treat_time = req.body.treat_time ? dateTime(req.body.treat_time, '就诊时间') : null;
    const appointment_id = req.body.appointment_id === '' || req.body.appointment_id === null ||
        req.body.appointment_id === undefined
        ? null : reqInt(req.body.appointment_id, '预约ID', { min: 1 });

    const [[pet]] = await db.query('SELECT id FROM pet WHERE id=?', [pet_id]);
    if (!pet) throw new AppError('所选宠物不存在，请先添加宠物');
    if (doc_id !== null) {
        const [[doc]] = await db.query('SELECT id FROM doctor WHERE id=?', [doc_id]);
        if (!doc) throw new AppError('所选医生不存在，请刷新后重新选择');
    }

    const [result] = await db.query(
        `INSERT INTO treatment (pet_id, doc_id, diagnose, med_used, total_fee, treat_time)
         VALUES (?, ?, ?, ?, ?, COALESCE(?, NOW()))`,
        [pet_id, doc_id, diagnose, med_used, total_fee, treat_time]
    );

    // 由预约转就诊时，顺手把预约置为已完成
    if (appointment_id) {
        await db.query(
            "UPDATE appointment SET status='已完成' WHERE id=? AND pet_id=? AND status='待就诊'",
            [appointment_id, pet_id]
        );
    }

    res.status(201).json({ id: result.insertId, msg: '就诊记录已保存' });
}));

router.put('/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '就诊ID', { min: 1 });
    const diagnose = reqStr(req.body.diagnose, '诊断结果', 2000);
    const med_used = optStr(req.body.med_used, '用药清单', 200);
    const total_fee = money(req.body.total_fee, '诊疗费用');
    const doc_id = req.body.doc_id === '' || req.body.doc_id === null || req.body.doc_id === undefined
        ? null : reqInt(req.body.doc_id, '医生', { min: 1 });

    const [result] = await db.query(
        'UPDATE treatment SET diagnose=?, med_used=?, total_fee=?, doc_id=? WHERE id=?',
        [diagnose, med_used, total_fee, doc_id, id]
    );
    if (result.affectedRows === 0) throw new AppError('该就诊记录不存在', 404);
    res.json({ msg: '修改成功' });
}));

router.delete('/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '就诊ID', { min: 1 });

    const [[bill]] = await db.query(
        'SELECT COUNT(*) AS c FROM bill WHERE record_id=? AND pay_status=?', [id, '已支付']);
    if (bill.c > 0) throw new AppError('该就诊记录已结算并收款，不能删除', 409);

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        await conn.query('DELETE FROM bill WHERE record_id=?', [id]);
        const [result] = await conn.query('DELETE FROM treatment WHERE id=?', [id]);
        if (result.affectedRows === 0) throw new AppError('该就诊记录不存在', 404);
        await conn.commit();
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
    res.json({ msg: '删除成功' });
}));

module.exports = router;
