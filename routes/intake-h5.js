/**
 * 预检 H5：主人通过一次性 token 链接填写预检信息，不需要登录员工端。
 * 只暴露预检所需的必要字段，手机号脱敏，不返回任何内部 ID。
 */
const express = require('express');
const router = express.Router();
const { wrap } = require('../utils/http');
const intake = require('../services/intake');
const settingsSvc = require('../services/settings');

router.get('/:token', wrap(async (req, res) => {
    const st = await settingsSvc.getSettings();
    const v = await intake.getByTokenPublic(req.params.token);
    res.json({ clinic_name: st.clinic_name || '安心宠物医院', ...v });
}));

router.put('/:token', wrap(async (req, res) => {
    const data = req.body && req.body.data !== undefined ? req.body.data : (req.body || {});
    const row = await intake.updateByToken(req.params.token, data);
    res.json({ msg: '已提交，到院后请向前台出示', ...intake.publicView(row) });
}));

module.exports = router;
