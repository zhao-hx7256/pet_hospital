/**
 * 工作台统计接口（经营驾驶舱 / 晨报），所有员工可读（不含任何主人个人信息）。
 */
const express = require('express');
const router = express.Router();
const { wrap } = require('../utils/http');
const wbStats = require('../services/workbench-stats');

router.get('/overview', wrap(async (req, res) => {
    res.json(await wbStats.getOverview(req.query));
}));

router.get('/morning-report', wrap(async (req, res) => {
    res.json(await wbStats.getMorningReport(req.query.date));
}));

module.exports = router;
