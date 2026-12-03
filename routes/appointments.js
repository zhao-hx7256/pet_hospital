const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { wrap, reqInt, dateTime, enumVal, AppError } = require('../utils/http');
const { pagingQuery, limitClause } = require('../utils/paging');

// 业务字典：与前端下拉框保持一致
const SERVICE_TYPES = ['挂号', '疫苗', '手术', '体检', '驱虫', '美容'];
const STATUS_LIST = ['待就诊', '已完成', '已取消'];

router.get('/', wrap(async (req, res) => {
    const { status, date, q } = req.query;
    let sql = `
        SELECT a.*, p.pet_name, p.pet_type, o.name AS owner_name, o.phone AS owner_phone,
               d.doc_name AS doctor_name
        FROM appointment a
        LEFT JOIN pet    p ON a.pet_id = p.id
        LEFT JOIN owner  o ON p.owner_id = o.id
        LEFT JOIN doctor d ON a.doc_id = d.id
        WHERE 1=1`;
    const params = [];

    if (status) { sql += ' AND a.status = ?'; params.push(status); }
    if (date) { sql += ' AND DATE(a.appoint_time) = ?'; params.push(date); }
    if (q) {
        sql += ' AND (p.pet_name LIKE ? OR o.name LIKE ? OR o.phone LIKE ? OR a.service_type LIKE ?)';
        params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }
    sql += ' ORDER BY a.appoint_time DESC, a.id DESC';
    const pg = pagingQuery(req.query);
    const [[{ total }]] = await db.query(`SELECT COUNT(*) AS total FROM (${sql}) x`, params);
    const [rows] = await db.query(sql + limitClause(pg), params);
    res.json({ rows, total, page: pg.page, pageSize: pg.pageSize });
}));

router.post('/', wrap(async (req, res) => {
    const pet_id = reqInt(req.body.pet_id, '宠物');
    const doc_id = req.body.doc_id === '' || req.body.doc_id === null || req.body.doc_id === undefined
        ? null : reqInt(req.body.doc_id, '医生', { min: 1 });
    const appoint_time = dateTime(req.body.appoint_time, '预约时间');
    const service_type = enumVal(req.body.service_type, '服务类型', SERVICE_TYPES);

    const [[pet]] = await db.query('SELECT id FROM pet WHERE id=?', [pet_id]);
    if (!pet) throw new AppError('所选宠物不存在，请先添加宠物');

    if (doc_id !== null) {
        const [[doc]] = await db.query('SELECT id FROM doctor WHERE id=?', [doc_id]);
        if (!doc) throw new AppError('所选医生不存在，请刷新后重新选择');
    }

    const [result] = await db.query(
        'INSERT INTO appointment (pet_id, doc_id, appoint_time, service_type, status) VALUES (?, ?, ?, ?, ?)',
        [pet_id, doc_id, appoint_time, service_type, '待就诊']
    );
    res.status(201).json({ id: result.insertId, msg: '预约成功' });
}));

router.put('/:id/status', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '预约ID', { min: 1 });
    const status = enumVal(req.body.status, '预约状态', STATUS_LIST);

    const [[row]] = await db.query('SELECT status FROM appointment WHERE id=?', [id]);
    if (!row) throw new AppError('该预约不存在或已被删除', 404);
    if (row.status === status) throw new AppError(`该预约已经是「${status}」状态`);
    if (row.status === '已完成') throw new AppError('已完成的预约不能再修改状态');

    await db.query('UPDATE appointment SET status=? WHERE id=?', [status, id]);
    res.json({ msg: `已更新为「${status}」` });
}));

// 删除仅限「待就诊」的预约，避免误删历史
router.delete('/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '预约ID', { min: 1 });
    const [[row]] = await db.query('SELECT status FROM appointment WHERE id=?', [id]);
    if (!row) throw new AppError('该预约不存在或已被删除', 404);
    if (row.status === '已完成') throw new AppError('已完成的预约不能删除');

    await db.query('DELETE FROM appointment WHERE id=?', [id]);
    res.json({ msg: '删除成功' });
}));

module.exports = router;
