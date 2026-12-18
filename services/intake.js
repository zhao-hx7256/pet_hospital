/**
 * 结构化预检单。
 * 把前台每次都要重复问的固定问题（疫苗、外出寄养、呕吐、排便、精神食欲、
 * 持续时间、抽搐/喘/尿闭/误食/外伤）做成字段化表单：
 *   - 可从咨询会话里的槽位自动预填；
 *   - 主人可通过一次性链接在 H5 自己补全；
 *   - 到院时前台/医生直接看，缺项高亮，红旗症状单独提示。
 */
const crypto = require('crypto');
const db = require('../config/db');
const { AppError } = require('../utils/http');

const FIELDS = [
    { key: 'vaccinated', label: '疫苗是否打齐', type: 'select', options: ['已打齐', '未打齐', '不清楚'], required: true },
    { key: 'dewormed', label: '近 3 个月是否驱虫', type: 'select', options: ['已驱虫', '未驱虫', '不清楚'], required: false },
    { key: 'travel', label: '近期是否外出 / 寄养', type: 'select', options: ['否', '是'], required: true },
    { key: 'vomiting', label: '呕吐情况', type: 'select', options: ['无', '1 次', '多次'], required: true },
    { key: 'diarrhea', label: '排便情况', type: 'select', options: ['正常', '软便', '拉稀', '带血'], required: true },
    { key: 'appetite', label: '精神与食欲', type: 'select', options: ['正常', '一般', '较差', '不吃不喝'], required: true },
    { key: 'duration', label: '症状持续时间', type: 'select', options: ['无不适', '1 天内', '1–3 天', '3 天以上'], required: true },
    {
        key: 'redflags', label: '以下情况是否有（可多选）', type: 'multi',
        options: ['无', '抽搐', '张口呼吸/喘', '尿不出', '误食/中毒', '外伤/车祸'], required: true
    },
    { key: 'notes', label: '补充说明', type: 'text', options: [], required: false }
];

const FLAG_OPTIONS = ['抽搐', '张口呼吸/喘', '尿不出', '误食/中毒', '外伤/车祸'];
const FIELD_MAP = Object.fromEntries(FIELDS.map(f => [f.key, f]));
const REQUIRED = FIELDS.filter(f => f.required).map(f => f.key);

const pad = n => String(n).padStart(2, '0');
function fmtLocal(d) {
    const x = d instanceof Date ? d : new Date(d || Date.now());
    return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())} ` +
        `${pad(x.getHours())}:${pad(x.getMinutes())}:${pad(x.getSeconds())}`;
}
function parseJson(v) {
    if (!v) return {};
    if (typeof v === 'object') return v;
    try { return JSON.parse(v) || {}; } catch (e) { return {}; }
}
function maskPhone(p) {
    const s = String(p || '');
    return s.length >= 7 ? s.slice(0, 3) + '****' + s.slice(-4) : s;
}

/** 清洗提交的数据：只保留定义过的字段与合法选项 */
function cleanData(raw) {
    const out = {};
    const src = raw && typeof raw === 'object' ? raw : {};
    for (const f of FIELDS) {
        const v = src[f.key];
        if (f.type === 'multi') {
            const arr = Array.isArray(v) ? v : (v ? String(v).split(/[,，、]/) : []);
            let picked = arr.map(s => String(s).trim()).filter(s => f.options.includes(s));
            picked = Array.from(new Set(picked));
            if (picked.includes('无') && picked.length > 1) picked = picked.filter(s => s !== '无');
            if (picked.length) out[f.key] = picked;
        } else if (f.type === 'text') {
            if (v !== undefined && v !== null && String(v).trim() !== '') {
                const s = String(v).trim();
                if (s.length > 500) throw new AppError(`${f.label}不能超过 500 字`);
                out[f.key] = s;
            }
        } else {
            if (v !== undefined && v !== null && String(v).trim() !== '') {
                const s = String(v).trim();
                if (!f.options.includes(s)) throw new AppError(`${f.label}的选项不正确`);
                out[f.key] = s;
            }
        }
    }
    return out;
}

/** 计算完整度、缺项、红旗 */
function evaluate(data) {
    const d = data || {};
    const missing = REQUIRED.filter(k => {
        const v = d[k];
        if (Array.isArray(v)) return v.length === 0;
        return v === undefined || v === null || String(v).trim() === '';
    });
    const completeness = Math.round((REQUIRED.length - missing.length) / REQUIRED.length * 100);
    const flags = [];
    if (Array.isArray(d.redflags)) {
        for (const r of d.redflags) if (FLAG_OPTIONS.includes(r)) flags.push(r);
    }
    if (d.diarrhea === '带血') flags.push('便血/带血');
    if (d.appetite === '不吃不喝') flags.push('不吃不喝');
    const flagNote = Array.from(new Set(flags)).join('、');
    return {
        completeness,
        missing,
        flagged: flagNote ? 1 : 0,
        flag_note: flagNote || null,
        status: completeness === 100 ? '已完整' : '待补全'
    };
}

function fromText(text, slots) {
    const t = String(text || '');
    const s = slots || {};
    const d = {};

    if (/疫苗/.test(t)) {
        if (/没打齐|未打齐|没打|未打|没打完/.test(t)) d.vaccinated = '未打齐';
        else if (/打齐|齐全|都打了|已打/.test(t)) d.vaccinated = '已打齐';
        else d.vaccinated = '不清楚';
    }
    if (/驱虫/.test(t)) {
        d.dewormed = /没驱|未驱|没做/.test(t) ? '未驱虫' : '已驱虫';
    }
    if (/寄养|外出|出门|出差|旅行|旅游/.test(t)) d.travel = '是';

    if (/带血|血便|便血/.test(t)) d.diarrhea = '带血';
    else if (/拉稀|腹泻|拉肚子/.test(t)) d.diarrhea = '拉稀';
    else if (/软便/.test(t)) d.diarrhea = '软便';

    if (/吐黄水|吐了好几次|吐多次|一直吐|频繁吐|吐了.{0,3}次|又吐又拉|呕吐/.test(t)) d.vomiting = '多次';
    else if (/吐/.test(t)) d.vomiting = '1 次';

    if (/不吃不喝|不吃东西|不吃不喝/.test(t)) d.appetite = '不吃不喝';
    else if (/精神(?:很|特别)?差|精神不好|没精神|食欲差|食欲不振|食欲不好/.test(t)) d.appetite = '较差';
    else if (/精神(?:还|挺)?(?:好|正常)|食欲正常|能吃能喝/.test(t)) d.appetite = '正常';
    else if (s.appetite) {
        if (/不吃/.test(s.appetite)) d.appetite = '不吃不喝';
        else if (/差|不好/.test(s.appetite)) d.appetite = '较差';
        else if (/一般/.test(s.appetite)) d.appetite = '一般';
        else if (/好|正常/.test(s.appetite)) d.appetite = '正常';
    }

    if (/3\s*天以上|三天以上|好几天|一周|一个?星期|一直不见好/.test(t)) d.duration = '3 天以上';
    else if (/昨天|前天|两天|三天|1\s*[-–~到]\s*3\s*天|1到3天/.test(t)) d.duration = '1–3 天';
    else if (/今天|今天早上|刚刚|刚才|早上开始|昨晚|一小时|1\s*天/.test(t)) d.duration = '1 天内';
    else if (s.duration) {
        if (/周|好几/.test(s.duration)) d.duration = '3 天以上';
        else if (/天|日/.test(s.duration) && !/今天/.test(s.duration)) d.duration = '1–3 天';
        else d.duration = '1 天内';
    }

    const rf = [];
    if (/抽搐/.test(t)) rf.push('抽搐');
    if (/张嘴喘|张口呼吸|喘不上气|喘不过气|呼吸困难/.test(t)) rf.push('张口呼吸/喘');
    if (/尿不出|尿闭|一点尿都没有/.test(t)) rf.push('尿不出');
    if (/误食|老鼠药|中毒|吃了.{0,4}(巧克力|洋葱|葡萄|百合)/.test(t)) rf.push('误食/中毒');
    if (/被车撞|车祸|外伤|大出血|骨折/.test(t)) rf.push('外伤/车祸');
    if (rf.length) d.redflags = rf;
    if (s && s._emergency && !rf.length) {
        d.redflags = ['抽搐'];
    }
    if (/没有?呕吐|不吐/.test(t) && !d.vomiting) d.vomiting = '无';
    if (/没有?拉稀|大便正常|排便正常/.test(t) && !d.diarrhea) d.diarrhea = '正常';
    if (/没外出|没有外出|没有寄养|没寄养/.test(t)) d.travel = '否';
    return d;
}

function newToken() {
    return crypto.randomBytes(12).toString('hex');
}

/* ----------------------------- 创建与更新 ----------------------------- */

async function insertForm(meta, rawData) {
    const data = cleanData(rawData);
    const ev = evaluate(data);
    const token = meta.token || newToken();
    const [r] = await db.query(
        `INSERT INTO intake_form
            (token, appointment_id, thread_id, work_order_id, owner_id, pet_id, patient_name,
             contact_name, phone, appoint_time, data, completeness, missing_fields, flagged, flag_note, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [token, meta.appointment_id || null, meta.thread_id || null, meta.work_order_id || null,
            meta.owner_id || null, meta.pet_id || null, meta.patient_name || null,
            meta.contact_name || null, meta.phone || null, meta.appoint_time || null,
            JSON.stringify(data), ev.completeness, ev.missing.join(','), ev.flagged, ev.flag_note, ev.status,
            meta.at ? fmtLocal(meta.at) : fmtLocal(new Date()), meta.at ? fmtLocal(meta.at) : fmtLocal(new Date())]);
    return getById(r.insertId);
}

function hydrate(row) {
    if (!row) return null;
    row.data = parseJson(row.data);
    row.missing_fields = row.missing_fields ? String(row.missing_fields).split(',').filter(Boolean) : [];
    return row;
}

async function getById(id) {
    const [[row]] = await db.query('SELECT * FROM intake_form WHERE id = ?', [id]);
    if (!row) throw new AppError('预检单不存在', 404);
    return hydrate(row);
}

async function updateForm(id, rawData) {
    const old = await getById(id);
    const merged = { ...old.data };
    const patch = cleanData(rawData || {});
    for (const k of Object.keys(patch)) merged[k] = patch[k];
    // 若显式传空值则清空
    for (const k of Object.keys(rawData || {})) {
        const v = rawData[k];
        if (v === '' || v === null || (Array.isArray(v) && !v.length)) delete merged[k];
    }
    const ev = evaluate(merged);
    await db.query(
        `UPDATE intake_form SET data=?, completeness=?, missing_fields=?, flagged=?, flag_note=?, status=?, updated_at=? WHERE id=?`,
        [JSON.stringify(merged), ev.completeness, ev.missing.join(','), ev.flagged, ev.flag_note, ev.status,
            fmtLocal(new Date()), id]);
    return getById(id);
}

async function updateByToken(token, rawData) {
    const [[row]] = await db.query('SELECT id FROM intake_form WHERE token = ?', [String(token || '')]);
    if (!row) throw new AppError('预检链接无效或已失效', 404);
    return updateForm(row.id, rawData);
}

/** 从咨询会话生成预检单（同一会话已有则直接返回） */
async function createFromThread(thread, extra) {
    const ex = extra || {};
    const [[exist]] = await db.query('SELECT * FROM intake_form WHERE thread_id = ? ORDER BY id DESC LIMIT 1', [thread.id]);
    if (exist) {
        if (ex.work_order_id || ex.appointment_id || ex.appoint_time) {
            await db.query(
                `UPDATE intake_form SET work_order_id = COALESCE(?, work_order_id), appointment_id = COALESCE(?, appointment_id),
                        appoint_time = COALESCE(?, appoint_time), updated_at = ? WHERE id = ?`,
                [ex.work_order_id || null, ex.appointment_id || null, ex.appoint_time || null, fmtLocal(new Date()), exist.id]);
        }
        return getById(exist.id);
    }
    const slots = thread.slots || {};
    const text = [thread.summary || '', ...(slots._texts || [])].join(' ');
    const data = { ...fromText(text, slots), ...(ex.data || {}) };
    return insertForm({
        thread_id: thread.id, work_order_id: ex.work_order_id || null,
        appointment_id: ex.appointment_id || null, owner_id: thread.owner_id || null,
        pet_id: thread.pet_id || null, patient_name: thread.pet_name || null,
        contact_name: thread.contact_name || null, phone: thread.phone || null,
        appoint_time: ex.appoint_time || null, at: ex.at
    }, data);
}

async function createManual(body) {
    let owner = null, pet = null;
    if (body.phone) {
        const [[o]] = await db.query('SELECT id, name, phone FROM owner WHERE phone = ? LIMIT 1', [String(body.phone).trim()]);
        owner = o || null;
        if (owner && body.pet_name) {
            const [[p]] = await db.query('SELECT id, pet_name FROM pet WHERE owner_id = ? AND pet_name = ? LIMIT 1',
                [owner.id, String(body.pet_name).trim()]);
            pet = p || null;
        }
    }
    return insertForm({
        owner_id: body.owner_id || (owner ? owner.id : null),
        pet_id: body.pet_id || (pet ? pet.id : null),
        patient_name: body.patient_name || body.pet_name || (pet ? pet.pet_name : null),
        contact_name: body.contact_name || (owner ? owner.name : null),
        phone: body.phone || (owner ? owner.phone : null),
        appoint_time: body.appoint_time || null,
        thread_id: body.thread_id || null, work_order_id: body.work_order_id || null,
        appointment_id: body.appointment_id || null
    }, body.data || {});
}

/* ----------------------------- 查询 ----------------------------- */

async function listForms(query) {
    const q = query || {};
    const where = ['1=1'];
    const params = [];
    if (q.status && ['待补全', '已完整'].includes(q.status)) { where.push('f.status = ?'); params.push(q.status); }
    if (q.flagged === '1') where.push('f.flagged = 1');
    if (q.q) {
        where.push('(f.patient_name LIKE ? OR f.contact_name LIKE ? OR f.phone LIKE ?)');
        const kw = `%${q.q}%`; params.push(kw, kw, kw);
    }
    const [rows] = await db.query(
        `SELECT f.* FROM intake_form f WHERE ${where.join(' AND ')} ORDER BY f.flagged DESC, f.id DESC LIMIT 300`, params);
    rows.forEach(r => {
        r.data = parseJson(r.data);
        r.missing_fields = r.missing_fields ? String(r.missing_fields).split(',').filter(Boolean) : [];
    });
    const [[c]] = await db.query(`
        SELECT COUNT(*) AS total, SUM(status='待补全') AS pending, SUM(status='已完整') AS complete,
               SUM(flagged=1) AS flagged, ROUND(AVG(completeness)) AS avg_completeness
          FROM intake_form`);
    return {
        rows,
        counts: {
            total: Number(c.total) || 0, pending: Number(c.pending) || 0, complete: Number(c.complete) || 0,
            flagged: Number(c.flagged) || 0, avg_completeness: Number(c.avg_completeness) || 0
        }
    };
}

/** H5 公开视图：只暴露必要信息，手机号脱敏，不返回内部 ID */
function publicView(row) {
    return {
        token: row.token,
        patient_name: row.patient_name || '未命名宠物',
        contact_name: row.contact_name || '',
        phone_masked: maskPhone(row.phone),
        appoint_time: row.appoint_time,
        data: row.data || {},
        completeness: row.completeness,
        missing_fields: row.missing_fields || [],
        flagged: !!row.flagged,
        flag_note: row.flag_note || '',
        status: row.status,
        fields: FIELDS,
        required: REQUIRED
    };
}

async function getByTokenPublic(token) {
    const [[row]] = await db.query('SELECT * FROM intake_form WHERE token = ?', [String(token || '')]);
    if (!row) throw new AppError('预检链接无效，请联系医院前台重新获取', 404);
    return publicView(hydrate(row));
}

module.exports = {
    FIELDS, REQUIRED, FLAG_OPTIONS, maskPhone, cleanData, evaluate, fromText,
    insertForm, getById, updateForm, updateByToken, createFromThread, createManual,
    listForms, getByTokenPublic, publicView
};
