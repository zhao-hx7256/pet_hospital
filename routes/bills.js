const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { wrap, reqInt, money, AppError } = require('../utils/http');
const { pagingQuery, limitClause } = require('../utils/paging');

const BASE_SQL = `
    SELECT b.*, t.diagnose, t.treat_time,
           p.id AS pet_id, p.pet_name, o.name AS owner_name, o.phone AS owner_phone,
           d.doc_name AS doctor_name
    FROM bill b
    LEFT JOIN treatment t ON b.record_id = t.id
    LEFT JOIN pet       p ON t.pet_id = p.id
    LEFT JOIN owner     o ON p.owner_id = o.id
    LEFT JOIN doctor    d ON t.doc_id = d.id`;

router.get('/', wrap(async (req, res) => {
    const { pay_status, month } = req.query;
    let sql = BASE_SQL + ' WHERE 1=1';
    const params = [];
    if (pay_status) { sql += ' AND b.pay_status = ?'; params.push(pay_status); }
    if (month && /^\d{4}-\d{2}$/.test(month)) {
        sql += " AND DATE_FORMAT(b.created_at, '%Y-%m') = ?";
        params.push(month);
    }
    sql += ' ORDER BY b.created_at DESC, b.id DESC';
    const pg = pagingQuery(req.query);
    const [[{ total }]] = await db.query(`SELECT COUNT(*) AS total FROM (${sql}) x`, params);
    const [rows] = await db.query(sql + limitClause(pg), params);
    res.json({ rows, total, page: pg.page, pageSize: pg.pageSize });
}));

router.post('/', wrap(async (req, res) => {
    const record_id = req.body.record_id === '' || req.body.record_id === null || req.body.record_id === undefined
        ? null : reqInt(req.body.record_id, '就诊记录ID', { min: 1 });

    const registration_fee = money(req.body.registration_fee, '挂号费');
    const treatment_fee = money(req.body.treatment_fee, '诊疗费');
    const medicine_fee = money(req.body.medicine_fee, '药品费');
    const total = Math.round((registration_fee + treatment_fee + medicine_fee) * 100) / 100;

    if (total <= 0) throw new AppError('账单总金额必须大于 0');

    if (record_id !== null) {
        const [[rec]] = await db.query('SELECT id FROM treatment WHERE id=?', [record_id]);
        if (!rec) throw new AppError('所选就诊记录不存在，请刷新后重新选择');

        const [[paid]] = await db.query(
            "SELECT COUNT(*) AS c FROM bill WHERE record_id=? AND pay_status='已支付'", [record_id]);
        if (paid.c > 0) throw new AppError('该就诊记录已完成结算，不能重复开单', 409);
    }

    const [result] = await db.query(
        `INSERT INTO bill (record_id, registration_fee, treatment_fee, medicine_fee, total_amount, pay_status)
         VALUES (?, ?, ?, ?, ?, '未支付')`,
        [record_id, registration_fee, treatment_fee, medicine_fee, total]
    );
    res.status(201).json({ id: result.insertId, total_amount: total, msg: '账单创建成功' });
}));

// 修改未支付账单
router.put('/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '账单ID', { min: 1 });

    const [[bill]] = await db.query('SELECT pay_status FROM bill WHERE id=?', [id]);
    if (!bill) throw new AppError('该账单不存在或已被删除', 404);
    if (bill.pay_status === '已支付') throw new AppError('已收款的账单不能修改', 409);

    const registration_fee = money(req.body.registration_fee, '挂号费');
    const treatment_fee = money(req.body.treatment_fee, '诊疗费');
    const medicine_fee = money(req.body.medicine_fee, '药品费');
    const total = Math.round((registration_fee + treatment_fee + medicine_fee) * 100) / 100;
    if (total <= 0) throw new AppError('账单总金额必须大于 0');

    await db.query(
        'UPDATE bill SET registration_fee=?, treatment_fee=?, medicine_fee=?, total_amount=? WHERE id=?',
        [registration_fee, treatment_fee, medicine_fee, total, id]
    );
    res.json({ msg: '修改成功', total_amount: total });
}));

// 收款：幂等保护 + 记录真实收款时间
router.put('/:id/pay', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '账单ID', { min: 1 });

    const [[bill]] = await db.query(
        'SELECT id, pay_status, total_amount FROM bill WHERE id=?', [id]);
    if (!bill) throw new AppError('该账单不存在或已被删除', 404);
    if (bill.pay_status === '已支付') throw new AppError('该账单已经收过款了，请勿重复操作', 409);

    const [result] = await db.query(
        "UPDATE bill SET pay_status='已支付', paid_at=NOW() WHERE id=? AND pay_status<>'已支付'", [id]);
    if (result.affectedRows === 0) throw new AppError('该账单已经收过款了，请勿重复操作', 409);

    res.json({ msg: `收款成功，金额 ¥${Number(bill.total_amount).toFixed(2)}` });
}));

// 仅未支付账单可作废
router.delete('/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '账单ID', { min: 1 });
    const [[bill]] = await db.query('SELECT pay_status FROM bill WHERE id=?', [id]);
    if (!bill) throw new AppError('该账单不存在或已被删除', 404);
    if (bill.pay_status === '已支付') throw new AppError('已收款的账单不能删除', 409);

    await db.query('DELETE FROM bill WHERE id=?', [id]);
    res.json({ msg: '账单已作废' });
}));

module.exports = router;
