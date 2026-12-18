/**
 * 规则与知识设置接口（管理员 / 前台）。
 */
const express = require('express');
const router = express.Router();
const { wrap, reqInt } = require('../utils/http');
const settingsSvc = require('../services/settings');
const eng = require('../services/triage-engine');
const consult = require('../services/consult');
const workorder = require('../services/workorder');

router.get('/', wrap(async (req, res) => {
    res.json({
        settings: await settingsSvc.getSettings(),
        faqs: await settingsSvc.listFaqs(false),
        rules: eng.describeRules(),
        meta: {
            channels: consult.CHANNELS,
            consult_service_types: consult.SERVICE_TYPES,
            workorder_channels: workorder.CHANNELS,
            workorder_service_types: workorder.SERVICE_TYPES
        }
    });
}));

router.put('/', wrap(async (req, res) => {
    const settings = await settingsSvc.saveSettings(req.body || {});
    res.json({ settings, msg: '设置已保存' });
}));

router.post('/faq', wrap(async (req, res) => {
    res.status(201).json(await settingsSvc.saveFaq(req.body || {}));
}));

router.put('/faq/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, 'FAQ ID', { min: 1 });
    res.json(await settingsSvc.saveFaq(req.body || {}, id));
}));

router.delete('/faq/:id', wrap(async (req, res) => {
    const id = reqInt(req.params.id, 'FAQ ID', { min: 1 });
    res.json(await settingsSvc.deleteFaq(id));
}));

module.exports = router;
