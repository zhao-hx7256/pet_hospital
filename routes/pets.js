const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { wrap, reqStr, optStr, reqInt, AppError } = require('../utils/http');
const { pagingQuery, limitClause } = require('../utils/paging');

/**
 * 宠物档案的取值范围。
 * 年龄按「岁」存：犬猫最长寿记录约 30 岁，超过这个数一定是填错了。
 * 体重按 kg：0.1kg 是幼兔/仓鼠这类极小体型的下限，100kg 覆盖大型犬（藏獒 80-90kg）。
 */
const AGE_MAX = 30;
const WEIGHT_MIN = 0.1;
const WEIGHT_MAX = 100;

/** 年龄：选填，0-30 的整数 */
function parseAge(value) {
    if (value === '' || value === null || value === undefined) return null;
    const n = Number(value);
    if (!Number.isFinite(n)) throw new AppError('年龄必须是数字');
    if (!Number.isInteger(n)) throw new AppError('年龄请填整数（按岁计算）');
    if (n < 0 || n > AGE_MAX) {
        throw new AppError(`年龄需在 0-${AGE_MAX} 岁之间（犬猫最长寿约 30 岁）`);
    }
    return n;
}

/** 体重：选填，0.1-100 kg，最多两位小数 */
function parseWeight(value) {
    if (value === '' || value === null || value === undefined) return null;
    const n = Number(value);
    if (!Number.isFinite(n)) throw new AppError('体重必须是数字');
    if (n < WEIGHT_MIN || n > WEIGHT_MAX) {
        throw new AppError(`体重需在 ${WEIGHT_MIN}-${WEIGHT_MAX} kg 之间，请按实际称重填写`);
    }
    return Math.round(n * 100) / 100;
}

async function assertOwnerExists(ownerId) {
    const [[row]] = await db.query('SELECT id FROM owner WHERE id=?', [ownerId]);
    if (!row) throw new AppError('所选主人不存在，请先添加主人');
}

router.get('/', wrap(async (req, res) => {
    const kw = (req.query.q || '').toString().trim();
    let sql = `
        SELECT p.*, o.name AS owner_name, o.phone AS owner_phone
        FROM pet p
        LEFT JOIN owner o ON p.owner_id = o.id`;
    const params = [];
    if (kw) {
        sql += ' WHERE p.pet_name LIKE ? OR p.breed LIKE ? OR o.name LIKE ?';
        params.push(`%${kw}%`, `%${kw}%`, `%${kw}%`);
    }
    sql += ' ORDER BY p.id DESC';
    const pg = pagingQuery(req.query);
    const [[{ total }]] = await db.query(`SELECT COUNT(*) AS total FROM (${sql}) x`, params);
    const [rows] = await db.query(sql + limitClause(pg), params);
    res.json({ rows, total, page: pg.page, pageSize: pg.pageSize });
}));

router.post('/', wrap(async (req, res) => {
    const pet_name = reqStr(req.body.pet_name, '宠物名', 30);
    const pet_type = reqStr(req.body.pet_type, '种类', 30);
    const breed = optStr(req.body.breed, '品种', 30);
    const age = parseAge(req.body.age);
    const weight = parseWeight(req.body.weight);
    const owner_id = reqInt(req.body.owner_id, '主人');
    await assertOwnerExists(owner_id);

    const [result] = await db.query(
        'INSERT INTO pet (pet_name, pet_type, breed, age, weight, owner_id) VALUES (?, ?, ?, ?, ?, ?)',
        [pet_name, pet_type, breed, age, weight, owner_id]
    );
    res.status(201).json({ id: result.insertId, msg: '添加成功' });
}));

router.put('/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '宠物ID', { min: 1 });
    const pet_name = reqStr(req.body.pet_name, '宠物名', 30);
    const pet_type = reqStr(req.body.pet_type, '种类', 30);
    const breed = optStr(req.body.breed, '品种', 30);
    const age = parseAge(req.body.age);
    const weight = parseWeight(req.body.weight);
    const owner_id = reqInt(req.body.owner_id, '主人');
    await assertOwnerExists(owner_id);

    const [result] = await db.query(
        'UPDATE pet SET pet_name=?, pet_type=?, breed=?, age=?, weight=?, owner_id=? WHERE id=?',
        [pet_name, pet_type, breed, age, weight, owner_id, id]
    );
    if (result.affectedRows === 0) throw new AppError('该宠物不存在或已被删除', 404);
    res.json({ msg: '修改成功' });
}));

router.delete('/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '宠物ID', { min: 1 });

    const [[pet]] = await db.query('SELECT id, pet_name FROM pet WHERE id=?', [id]);
    if (!pet) throw new AppError('该宠物不存在或已被删除', 404);

    const [[{ refCount }]] = await db.query(
        `SELECT (SELECT COUNT(*) FROM appointment WHERE pet_id=?) +
                (SELECT COUNT(*) FROM treatment  WHERE pet_id=?) AS refCount`,
        [id, id]
    );

    if (refCount > 0 && req.query.cascade !== '1') {
        return res.status(409).json({
            error: `「${pet.pet_name}」已有 ${refCount} 条预约/就诊记录，删除宠物会一并清理这些记录`,
            needCascade: true,
            refCount
        });
    }

    if (req.query.cascade === '1') {
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            await conn.query(
                'DELETE b FROM bill b JOIN treatment t ON b.record_id=t.id WHERE t.pet_id=?', [id]);
            await conn.query('DELETE FROM treatment WHERE pet_id=?', [id]);
            await conn.query('DELETE FROM appointment WHERE pet_id=?', [id]);
            await conn.query('DELETE FROM pet WHERE id=?', [id]);
            await conn.commit();
        } catch (e) {
            await conn.rollback();
            throw e;
        } finally {
            conn.release();
        }
    } else {
        await db.query('DELETE FROM pet WHERE id=?', [id]);
    }
    res.json({ msg: '删除成功' });
}));

module.exports = router;
