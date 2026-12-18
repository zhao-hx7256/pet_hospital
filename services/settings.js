/**
 * 运行设置 + FAQ 知识条目。
 * 设置放在 app_setting 表里，页面改完立即生效，不需要重启服务。
 */
const db = require('../config/db');
const { AppError } = require('../utils/http');

const DEFAULTS = {
    night_enabled: '1',
    night_start: '21:00',
    night_end: '09:00',
    auto_send_enabled: '1',
    clinic_name: '安心宠物医院',
    clinic_hours: '09:00-21:00'
};

const EDITABLE = ['night_enabled', 'night_start', 'night_end', 'auto_send_enabled', 'clinic_name', 'clinic_hours'];

function validHm(s) {
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));
}

async function getSettings() {
    let rows = [];
    try {
        [rows] = await db.query('SELECT k, v FROM app_setting');
    } catch (e) {
        rows = [];
    }
    const out = { ...DEFAULTS };
    rows.forEach(r => {
        if (Object.prototype.hasOwnProperty.call(out, r.k)) out[r.k] = r.v;
    });
    return out;
}

async function saveSettings(body) {
    const patch = {};
    for (const k of EDITABLE) {
        if (body[k] === undefined) continue;
        let v = String(body[k]).trim();
        if (k === 'night_enabled' || k === 'auto_send_enabled') {
            if (v !== '0' && v !== '1') throw new AppError('开关只能是 0 或 1');
        } else if (k === 'night_start' || k === 'night_end') {
            if (!validHm(v)) throw new AppError('时间格式应为 HH:mm，例如 21:00');
        } else if (k === 'clinic_hours') {
            if (!/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/.test(v)) {
                throw new AppError('营业时间格式应为 HH:mm-HH:mm，例如 09:00-21:00');
            }
        } else if (v.length > 60) {
            throw new AppError('内容过长');
        }
        patch[k] = v;
    }
    for (const [k, v] of Object.entries(patch)) {
        await db.query(
            'INSERT INTO app_setting (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)', [k, v]);
    }
    return getSettings();
}

/** 当前时间是否落在夜间托管时段 */
function isNightAt(date, settings) {
    const s = settings || DEFAULTS;
    if (s.night_enabled !== '1') return false;
    const d = date || new Date();
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const start = s.night_start || DEFAULTS.night_start;
    const end = s.night_end || DEFAULTS.night_end;
    if (start === end) return false;
    if (start < end) return hm >= start && hm < end;
    return hm >= start || hm < end;   // 跨天，例如 21:00–09:00
}

async function listFaqs(onlyEnabled) {
    const sql = 'SELECT * FROM faq_kb' + (onlyEnabled ? ' WHERE enabled = 1' : '') +
        ' ORDER BY category, id';
    const [rows] = await db.query(sql);
    return rows;
}

function normalizeKeywords(v) {
    return String(v || '')
        .split(/[,，、\n]/)
        .map(s => s.trim())
        .filter(Boolean)
        .filter((s, i, arr) => arr.indexOf(s) === i)
        .join(',');
}

async function saveFaq(body, id) {
    const category = (body.category || '院内咨询').trim().slice(0, 30);
    const question = String(body.question || '').trim();
    const keywords = normalizeKeywords(body.keywords);
    const answer = String(body.answer || '').trim();
    if (!question) throw new AppError('问题不能为空');
    if (question.length > 200) throw new AppError('问题不能超过 200 字');
    if (!keywords) throw new AppError('关键词不能为空，多个用逗号分隔');
    if (!answer) throw new AppError('回答不能为空');
    if (answer.length > 2000) throw new AppError('回答不能超过 2000 字');
    const auto = body.auto_reply === false || body.auto_reply === 0 || body.auto_reply === '0' ? 0 : 1;
    const enabled = body.enabled === false || body.enabled === 0 || body.enabled === '0' ? 0 : 1;

    if (id) {
        const [[old]] = await db.query('SELECT id FROM faq_kb WHERE id = ?', [id]);
        if (!old) throw new AppError('该 FAQ 不存在', 404);
        await db.query(
            `UPDATE faq_kb SET category=?, question=?, keywords=?, answer=?, auto_reply=?, enabled=? WHERE id=?`,
            [category, question, keywords, answer, auto, enabled, id]);
        return { id: Number(id), msg: '已保存' };
    }
    const [r] = await db.query(
        `INSERT INTO faq_kb (category, question, keywords, answer, auto_reply, enabled) VALUES (?,?,?,?,?,?)`,
        [category, question, keywords, answer, auto, enabled]);
    return { id: r.insertId, msg: '已新增' };
}

async function deleteFaq(id) {
    const [r] = await db.query('DELETE FROM faq_kb WHERE id = ?', [id]);
    if (!r.affectedRows) throw new AppError('该 FAQ 不存在', 404);
    return { msg: '已删除' };
}

module.exports = {
    DEFAULTS, getSettings, saveSettings, isNightAt,
    listFaqs, saveFaq, deleteFaq, validHm
};
