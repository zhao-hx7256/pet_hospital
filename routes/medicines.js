const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { wrap, reqStr, reqInt, money, dateOnly, enumVal, AppError } = require('../utils/http');

const LOW_STOCK_THRESHOLD = 10;   // 低库存阈值
const EXPIRING_DAYS = 30;         // 临期阈值（天）

/** 药品分类：与前端下拉、种子数据保持一致 */
const CATEGORIES = ['疫苗', '驱虫', '抗生素', '消化系统', '皮肤耳科', '眼科', '镇痛解热', '消毒外用', '营养保健', '其他'];

/** 统一加工药品状态，前后端只认这一份口径 */
function decorate(row) {
    const daysLeft = row.days_left === null ? null : Number(row.days_left);
    return {
        ...row,
        days_left: daysLeft,
        is_expired: daysLeft !== null && daysLeft < 0,
        is_expiring_soon: daysLeft !== null && daysLeft >= 0 && daysLeft <= EXPIRING_DAYS,
        is_low_stock: Number(row.stock) < LOW_STOCK_THRESHOLD,
        need_alert: (daysLeft !== null && daysLeft <= EXPIRING_DAYS) || Number(row.stock) < LOW_STOCK_THRESHOLD
    };
}

router.get('/', wrap(async (req, res) => {
    const kw = (req.query.q || '').toString().trim();
    const cat = (req.query.category || '').toString().trim();
    let sql = `SELECT m.*, DATEDIFF(m.expire_date, CURDATE()) AS days_left FROM medicine m`;
    const where = [];
    const params = [];
    if (kw) { where.push('(m.med_name LIKE ? OR m.category LIKE ?)'); params.push(`%${kw}%`, `%${kw}%`); }
    if (cat) { where.push('m.category = ?'); params.push(cat); }
    if (where.length) sql += ' WHERE ' + where.join(' AND ');
    sql += ' ORDER BY m.category, m.expire_date IS NULL, m.expire_date ASC, m.id DESC';

    const [rows] = await db.query(sql, params);
    res.json(rows.map(decorate));
}));

router.post('/', wrap(async (req, res) => {
    const med_name = reqStr(req.body.med_name, '药品名', 50);
    const category = enumVal(req.body.category || '其他', '药品分类', CATEGORIES);
    const price = money(req.body.price, '单价');
    const stock = reqInt(req.body.stock, '库存', { min: 0, max: 999999 });
    const expire_date = dateOnly(req.body.expire_date, '有效期');

    // 同名药品直接提示，避免出现重复库存
    const [[dup]] = await db.query('SELECT id FROM medicine WHERE med_name=?', [med_name]);
    if (dup) throw new AppError(`药品「${med_name}」已存在，请直接修改库存`, 409);

    const [result] = await db.query(
        'INSERT INTO medicine (med_name, category, price, stock, expire_date) VALUES (?, ?, ?, ?, ?)',
        [med_name, category, price, stock, expire_date]
    );
    res.status(201).json({ id: result.insertId, msg: '添加成功' });
}));

router.put('/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '药品ID', { min: 1 });
    const med_name = reqStr(req.body.med_name, '药品名', 50);
    const category = enumVal(req.body.category || '其他', '药品分类', CATEGORIES);
    const price = money(req.body.price, '单价');
    const stock = reqInt(req.body.stock, '库存', { min: 0, max: 999999 });
    const expire_date = dateOnly(req.body.expire_date, '有效期');

    const [[dup]] = await db.query('SELECT id FROM medicine WHERE med_name=? AND id<>?', [med_name, id]);
    if (dup) throw new AppError(`已存在同名药品「${med_name}」`, 409);

    const [result] = await db.query(
        'UPDATE medicine SET med_name=?, category=?, price=?, stock=?, expire_date=? WHERE id=?',
        [med_name, category, price, stock, expire_date, id]
    );
    if (result.affectedRows === 0) throw new AppError('该药品不存在或已被删除', 404);
    res.json({ msg: '修改成功' });
}));

// 入库 / 出库：delta 为正表入库，为负表出库
router.patch('/:id/stock', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '药品ID', { min: 1 });
    const delta = reqInt(req.body.delta, '变动数量', { min: -999999, max: 999999 });
    if (delta === 0) throw new AppError('变动数量不能为 0');

    const [[med]] = await db.query('SELECT med_name, stock FROM medicine WHERE id=?', [id]);
    if (!med) throw new AppError('该药品不存在或已被删除', 404);

    const next = Number(med.stock) + delta;
    if (next < 0) throw new AppError(`库存不足，当前仅剩 ${med.stock}`);

    await db.query('UPDATE medicine SET stock=? WHERE id=?', [next, id]);
    res.json({ msg: `${delta > 0 ? '入库' : '出库'}成功，当前库存 ${next}`, stock: next });
}));

router.delete('/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '药品ID', { min: 1 });
    const [result] = await db.query('DELETE FROM medicine WHERE id=?', [id]);
    if (result.affectedRows === 0) throw new AppError('该药品不存在或已被删除', 404);
    res.json({ msg: '删除成功' });
}));

module.exports = router;
module.exports.LOW_STOCK_THRESHOLD = LOW_STOCK_THRESHOLD;
module.exports.EXPIRING_DAYS = EXPIRING_DAYS;
module.exports.CATEGORIES = CATEGORIES;
