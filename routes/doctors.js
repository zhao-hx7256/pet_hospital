const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { wrap, reqStr, optStr, reqInt, phone, AppError } = require('../utils/http');

router.get('/', wrap(async (req, res) => {
    const [rows] = await db.query(`
        SELECT d.*,
               (SELECT COUNT(*) FROM appointment a WHERE a.doc_id = d.id AND a.status = '待就诊') AS pending_count,
               (SELECT COUNT(*) FROM treatment t WHERE t.doc_id = d.id) AS treated_count
        FROM doctor d
        ORDER BY d.id DESC
    `);
    res.json(rows);
}));

router.post('/', wrap(async (req, res) => {
    const doc_name = reqStr(req.body.doc_name, '医生姓名', 30);
    const specialty = optStr(req.body.specialty, '擅长领域', 50);
    const tel = req.body.phone ? phone(req.body.phone, '医生电话') : null;

    const [result] = await db.query(
        'INSERT INTO doctor (doc_name, specialty, phone) VALUES (?, ?, ?)',
        [doc_name, specialty, tel]
    );
    res.status(201).json({ id: result.insertId, msg: '添加成功' });
}));

router.put('/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '医生ID', { min: 1 });
    const doc_name = reqStr(req.body.doc_name, '医生姓名', 30);
    const specialty = optStr(req.body.specialty, '擅长领域', 50);
    const tel = req.body.phone ? phone(req.body.phone, '医生电话') : null;

    const [result] = await db.query(
        'UPDATE doctor SET doc_name=?, specialty=?, phone=? WHERE id=?',
        [doc_name, specialty, tel, id]
    );
    if (result.affectedRows === 0) throw new AppError('该医生不存在或已被删除', 404);
    res.json({ msg: '修改成功' });
}));

router.delete('/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '医生ID', { min: 1 });

    const [[doc]] = await db.query('SELECT id, doc_name FROM doctor WHERE id=?', [id]);
    if (!doc) throw new AppError('该医生不存在或已被删除', 404);

    const [[{ refCount }]] = await db.query(
        `SELECT (SELECT COUNT(*) FROM appointment WHERE doc_id=?) +
                (SELECT COUNT(*) FROM treatment  WHERE doc_id=?) AS refCount`,
        [id, id]
    );

    if (refCount > 0 && req.query.unbind !== '1') {
        return res.status(409).json({
            error: `「${doc.doc_name}」还有 ${refCount} 条预约/就诊记录，不能直接删除`,
            needUnbind: true,
            refCount
        });
    }

    if (req.query.unbind === '1') {
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            // 保留历史记录，只解除医生关联
            await conn.query('UPDATE appointment SET doc_id=NULL WHERE doc_id=?', [id]);
            await conn.query('UPDATE treatment   SET doc_id=NULL WHERE doc_id=?', [id]);
            await conn.query('DELETE FROM doctor WHERE id=?', [id]);
            await conn.commit();
        } catch (e) {
            await conn.rollback();
            throw e;
        } finally {
            conn.release();
        }
    } else {
        await db.query('DELETE FROM doctor WHERE id=?', [id]);
    }
    res.json({ msg: '删除成功' });
}));

module.exports = router;
