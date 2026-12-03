const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { wrap, reqStr, optStr, phone, AppError } = require('../utils/http');
const { pagingQuery, limitClause } = require('../utils/paging');

// 列表
router.get('/', wrap(async (req, res) => {
    const kw = (req.query.q || '').toString().trim();
    const pg = pagingQuery(req.query);
    let sql = 'SELECT * FROM owner';
    const params = [];
    if (kw) {
        sql += ' WHERE name LIKE ? OR phone LIKE ?';
        params.push(`%${kw}%`, `%${kw}%`);
    }
    sql += ' ORDER BY id DESC';
    const [[{ total }]] = await db.query(`SELECT COUNT(*) AS total FROM (${sql}) x`, params);
    const [rows] = await db.query(sql + limitClause(pg), params);
    res.json({ rows, total, page: pg.page, pageSize: pg.pageSize });
}));

// 新增
router.post('/', wrap(async (req, res) => {
    const name = reqStr(req.body.name, '姓名', 30);
    const tel = phone(req.body.phone, '电话');
    const address = optStr(req.body.address, '地址', 100);

    const [result] = await db.query(
        'INSERT INTO owner (name, phone, address) VALUES (?, ?, ?)',
        [name, tel, address]
    );
    res.status(201).json({ id: result.insertId, msg: '添加成功' });
}));

// 修改
router.put('/:id', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError('主人ID不合法');

    const name = reqStr(req.body.name, '姓名', 30);
    const tel = phone(req.body.phone, '电话');
    const address = optStr(req.body.address, '地址', 100);

    const [result] = await db.query(
        'UPDATE owner SET name=?, phone=?, address=? WHERE id=?',
        [name, tel, address, id]
    );
    if (result.affectedRows === 0) throw new AppError('该主人不存在或已被删除', 404);
    res.json({ msg: '修改成功' });
}));

// 删除：默认拒绝有宠物的主人，带 ?cascade=1 时级联清理
router.delete('/:id', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError('主人ID不合法');

    const [[owner]] = await db.query('SELECT id, name FROM owner WHERE id=?', [id]);
    if (!owner) throw new AppError('该主人不存在或已被删除', 404);

    const [[{ petCount }]] = await db.query('SELECT COUNT(*) AS petCount FROM pet WHERE owner_id=?', [id]);

    if (petCount > 0 && req.query.cascade !== '1') {
        return res.status(409).json({
            error: `「${owner.name}」名下还有 ${petCount} 只宠物，删除主人会一并删除宠物及其预约、就诊、账单记录`,
            needCascade: true,
            petCount
        });
    }

    if (req.query.cascade === '1') {
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            // 1) 该主人所有宠物的就诊记录 -> 对应账单
            await conn.query(
                `DELETE b FROM bill b JOIN treatment t ON b.record_id = t.id
                 JOIN pet p ON t.pet_id = p.id WHERE p.owner_id = ?`, [id]);
            // 2) 就诊记录
            await conn.query(
                `DELETE t FROM treatment t JOIN pet p ON t.pet_id = p.id WHERE p.owner_id = ?`, [id]);
            // 3) 预约
            await conn.query(
                `DELETE a FROM appointment a JOIN pet p ON a.pet_id = p.id WHERE p.owner_id = ?`, [id]);
            // 4) 宠物
            await conn.query('DELETE FROM pet WHERE owner_id = ?', [id]);
            // 5) 主人
            await conn.query('DELETE FROM owner WHERE id = ?', [id]);
            await conn.commit();
        } catch (e) {
            await conn.rollback();
            throw e;
        } finally {
            conn.release();
        }
    } else {
        await db.query('DELETE FROM owner WHERE id = ?', [id]);
    }

    res.json({ msg: '删除成功', cascade: req.query.cascade === '1' });
}));

module.exports = router;
