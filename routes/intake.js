/**
 * 预检单（员工端：管理员 / 前台 / 医生）。
 */
const express = require('express');
const router = express.Router();
const { wrap, reqInt } = require('../utils/http');
const intake = require('../services/intake');
const consult = require('../services/consult');

router.get('/fields', wrap(async (req, res) => {
    res.json({ fields: intake.FIELDS, required: intake.REQUIRED, flag_options: intake.FLAG_OPTIONS });
}));

router.get('/', wrap(async (req, res) => {
    res.json(await intake.listForms(req.query));
}));

router.post('/', wrap(async (req, res) => {
    const form = await intake.createManual(req.body || {});
    res.status(201).json({ form, msg: '预检单已创建' });
}));

router.post('/from-thread/:threadId', wrap(async (req, res) => {
    const threadId = reqInt(req.params.threadId, '会话ID', { min: 1 });
    const thread = await consult.getThreadRaw(threadId);
    const form = await intake.createFromThread(thread, {});
    res.status(201).json({ form, msg: '预检单已生成' });
}));

router.get('/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '预检单ID', { min: 1 });
    res.json({ form: await intake.getById(id) });
}));

router.put('/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '预检单ID', { min: 1 });
    const data = req.body && req.body.data !== undefined ? req.body.data : (req.body || {});
    const form = await intake.updateForm(id, data);
    res.json({ form, msg: '预检单已保存' });
}));

module.exports = router;
