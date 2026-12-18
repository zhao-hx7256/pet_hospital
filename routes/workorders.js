/**
 * 预约工单中心接口（管理员 / 前台）。
 */
const express = require('express');
const router = express.Router();
const { wrap, reqInt, AppError } = require('../utils/http');
const workorder = require('../services/workorder');
const intake = require('../services/intake');

router.get('/', wrap(async (req, res) => {
    res.json(await workorder.listOrders(req.query));
}));

router.get('/meta', wrap(async (req, res) => {
    res.json({
        channels: workorder.CHANNELS,
        service_types: workorder.SERVICE_TYPES,
        statuses: workorder.STATUS_LIST,
        next: workorder.NEXT
    });
}));

router.post('/import', wrap(async (req, res) => {
    const result = await workorder.importText(req.body && req.body.text);
    res.json(result);
}));

router.post('/', wrap(async (req, res) => {
    const r = await workorder.createOrder(req.body || {}, {});
    if (r.skipped) return res.status(200).json({ skipped: true, reason: r.reason, existingId: r.existingId, existing_no: r.existing_no });
    res.status(201).json({ order: r.order, msg: `已创建工单 ${r.order.order_no}` });
}));

router.get('/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '工单ID', { min: 1 });
    const order = await workorder.getOrder(id);
    const form = order.intake_form_id ? await intake.getById(order.intake_form_id) : null;
    res.json({ order, intake: form });
}));

router.post('/:id/confirm', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '工单ID', { min: 1 });
    res.json(await workorder.confirmOrder(id));
}));

router.patch('/:id/status', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '工单ID', { min: 1 });
    const body = req.body || {};
    if (!body.status) throw new AppError('请选择要变更的状态');
    res.json(await workorder.changeStatus(id, body.status, body));
}));

module.exports = router;
