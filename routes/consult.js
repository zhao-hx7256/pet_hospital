/**
 * 咨询工作台接口（员工端：管理员 / 前台 / 医生）。
 * 覆盖：会话列表、会话详情、新建会话、客户继续发消息、员工发送回复、
 *      改判分诊、关闭会话、会话转预约工单、夜间晨报。
 */
const express = require('express');
const router = express.Router();
const { wrap, reqInt, AppError } = require('../utils/http');
const consult = require('../services/consult');
const workorder = require('../services/workorder');
const intake = require('../services/intake');
const wbStats = require('../services/workbench-stats');

router.get('/', wrap(async (req, res) => {
    res.json(await consult.listThreads(req.query));
}));

router.post('/', wrap(async (req, res) => {
    const detail = await consult.createThread(req.body || {});
    res.status(201).json(detail);
}));

// 必须在 /:id 之前，避免被参数路由吞掉
router.get('/morning-report', wrap(async (req, res) => {
    res.json(await wbStats.getMorningReport(req.query.date));
}));

router.get('/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '会话ID', { min: 1 });
    res.json(await consult.getThreadDetail(id));
}));

router.post('/:id/messages', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '会话ID', { min: 1 });
    res.json(await consult.appendCustomerMessage(id, req.body.content));
}));

router.post('/:id/reply', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '会话ID', { min: 1 });
    const detail = await consult.staffReply(id, {
        content: req.body.content,
        send_draft: !!req.body.send_draft,
        staff_name: req.user && (req.user.username || '员工')
    });
    res.json(detail);
}));

router.post('/:id/override', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '会话ID', { min: 1 });
    res.json(await consult.overrideThread(id, req.body || {}));
}));

router.post('/:id/close', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '会话ID', { min: 1 });
    await consult.closeThread(id);
    res.json({ msg: '会话已关闭' });
}));

router.post('/:id/convert', wrap(async (req, res) => {
    const id = reqInt(req.params.id, '会话ID', { min: 1 });
    const thread = await consult.getThreadRaw(id);
    if (thread.status === 'closed') {
        return res.status(409).json({ error: '已关闭的会话不能再转工单' });
    }
    const body = req.body || {};
    const slots = thread.slots || {};
    const allText = [thread.summary || '', ...(Array.isArray(slots._texts) ? slots._texts : [])].join(' ');
    const intakeData = {
        ...intake.fromText(allText, slots),
        ...(body.intake_data && typeof body.intake_data === 'object' ? body.intake_data : {})
    };
    const r = await workorder.createOrder({
        channel: thread.channel,
        channel_ref: `C${thread.id}`,
        contact_name: thread.contact_name,
        phone: thread.phone,
        pet_name: thread.pet_name,
        service_type: body.service_type || thread.service_type || '挂号',
        dept: body.dept || thread.dept || '',
        doctor_id: body.doctor_id || slots._doctor_id || null,
        appoint_time: body.appoint_time || '',
        priority: thread.priority,
        note: body.note || `来自咨询会话 #${thread.id}`
    }, { thread_id: thread.id, intakeData });

    if (r.skipped) {
        throw new AppError(`该会话已经生成过工单（${r.existing_no}），请勿重复转换`, 409);
    }
    const order = r.order;
    await consult.updateThread(id, {
        status: 'done', triage_stage: 'converted', needs_followup: 0, draft_reply: null
    }, new Date());
    await consult.addMessage(id, 'system',
        `已转为预约工单 ${order.order_no}${order.conflict_flag ? '（有冲突待确认：' + order.conflict_note + '）' : ''}`,
        'system', null, new Date());
    const form = order.intake_form_id ? await intake.getById(order.intake_form_id) : null;
    const detail = await consult.getThreadDetail(id);
    res.status(201).json({ order, intake: form, detail, msg: `已生成预约工单 ${order.order_no}` });
}));

module.exports = router;
