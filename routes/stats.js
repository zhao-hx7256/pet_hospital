const express = require('express');
const router = express.Router();
const { wrap } = require('../utils/http');
const { getStats } = require('../services/stats');

// 统计口径全部在 services/stats.js，这里只负责返回
router.get('/', wrap(async (req, res) => {
    res.json(await getStats());
}));

module.exports = router;
