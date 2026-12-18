/**
 * Dify 小助手接入层。
 *
 * 设计要点：
 * 1. Dify 的 API Key 只存在服务端 .env，前端永远拿不到；
 * 2. 前端只认 /api/ai/*，将来换模型、换平台都不用改页面；
 * 3. 超时、错误翻译、数据注入都在这一层做，Dify 挂了页面不会崩；
 * 4. 数据分析助手由后端先把数据查好再喂给模型，不让模型自己写 SQL。
 */
const express = require('express');
const router = express.Router();
const { wrap, reqStr, AppError } = require('../utils/http');
const { getStats } = require('../services/stats');
const { buildOwnerProfile, buildOwnerProfileById } = require('../services/owner-profile');
const { requireStaff } = require('../middleware/auth');

const BASE = (process.env.DIFY_BASE_URL || 'http://localhost/v1').replace(/\/+$/, '');
const TIMEOUT = Number(process.env.DIFY_TIMEOUT_MS) || 180000;

const APPS = {
    triage: {
        label: '导诊助手',
        key: process.env.DIFY_TRIAGE_KEY || '',
        envName: 'DIFY_TRIAGE_KEY'
    },
    analysis: {
        label: '数据分析助手',
        key: process.env.DIFY_ANALYSIS_KEY || '',
        envName: 'DIFY_ANALYSIS_KEY'
    }
};

/**
 * 大模型侧的网络抖动：Dify 抛 ChunkedEncodingError / Response ended prematurely 时，
 * 原样重试一次基本都能成功。只对这类错误重试，参数错误重试没有意义。
 */
const TRANSIENT_HINTS = [
    'Response ended prematurely',
    'ChunkedEncodingError',
    'Connection aborted',
    'Remote end closed',
    'Connection reset',
    'timed out',
    'Timeout'
];

function isTransient(msg) {
    const s = String(msg || '');
    return TRANSIENT_HINTS.some(h => s.includes(h));
}

/** 把 Dify 的错误压缩成一句人话，绝不把 Python 堆栈丢给用户 */
function friendlyError(raw) {
    const s = String(raw || '');
    if (/Response ended prematurely|ChunkedEncodingError/i.test(s)) {
        return '模型服务连接中断（Dify 调用大模型时断开），重试通常可以成功';
    }
    if (/quota|insufficient_quota|余额不足|exceeded/i.test(s)) {
        return '模型额度不足，请到 Dify 检查模型供应商配置';
    }
    if (/rate limit|429/i.test(s)) return '请求太频繁，请稍等几秒再试';
    if (/is required/i.test(s)) return `应用缺少必填输入变量（${s.slice(0, 80)}）`;

    let m = s.replace(/\s+/g, ' ').trim();
    if (m.length > 220) m = m.slice(0, 220) + '…';
    return m || '未知错误';
}

/** Dify 的错误结构不统一，尽量挖出一句原文 */
function pickError(data, status) {
    if (!data) return `HTTP ${status}`;
    if (typeof data.message === 'string' && data.message) return data.message;
    if (typeof data.error === 'string' && data.error) return data.error;
    if (Array.isArray(data.detail) && data.detail.length) {
        const d = data.detail[0];
        if (d && typeof d === 'object') {
            const where = Array.isArray(d.loc) ? d.loc.slice(1).join('.') : '';
            return (where ? `${where}：` : '') + (d.msg || '参数不正确');
        }
        return String(d);
    }
    if (typeof data.detail === 'string') return data.detail;
    return `HTTP ${status}`;
}

/** Dify 对 inputs 的类型很严格，这里只放行简单值 */
function sanitizeInputs(inputs) {
    if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) return {};
    const out = {};
    let n = 0;
    for (const [k, v] of Object.entries(inputs)) {
        if (n >= 20) break;
        if (typeof v === 'string') { out[k] = v.slice(0, 2000); n++; }
        else if (typeof v === 'number' || typeof v === 'boolean') { out[k] = v; n++; }
    }
    return out;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * Dify 工作流会把中间节点的状态文字（如「sql语句生成中###」）拼进最终答案，
 * 还会输出一条纯分隔线。这里做一次清洗，让前端只看到正文。
 * 根源在 Dify 的工作流编排，等那边改好后可以把这段删掉。
 */
function cleanAnswer(text) {
    let s = String(text || '').trim();

    // 工作流会把中间节点状态（sql 生成、格式转换、代码执行）拼在正文前，
    // 每次拼法还不一样（有时用 ### 连接，有时换行），所以按已知短语反复剥离。
    const NOISE = /^(?:\s|#{1,6}|-{3,}|sql\s*语句生成中|格式转换中|SQL\s*计算完毕[^\n]{0,24}|代码执行生成|模型正在汇总[^\n]{0,12})+/i;
    for (let i = 0; i < 8; i++) {
        const next = s.replace(NOISE, '');
        if (next === s) break;
        s = next;
    }

    // 推理模型会把思考过程包在 <think>…</think> 里一起返回，正文在标签之后
    s = s.replace(/<think[\s\S]*?<\/think>/gi, '');
    s = s.replace(/^\s*<\/?think>\s*/i, '');
    s = s.replace(/^\/no_think\s*/i, '');

    // 模型用隐藏标记告诉前端"这段该预约了"，标记不能露给用户
    s = s.replace(/\[\[\s*book\s*\]\]/gi, '');

    s = s.replace(/-{5,}/g, '');          // 正文末尾那条分隔线
    s = s.replace(/\n{3,}/g, '\n\n');
    return s.trim();
}

/* ------------------ 「按建议新建预约」按钮什么时候出现 ------------------ */

// 明确的科室建议：出现这些，说明这段话已经给了就诊结论
const BOOK_STRONG = /挂[『「“"』]?(?:挂号|体检|疫苗|驱虫|手术|美容)|建议挂|需要挂|该挂|得挂|挂个/;
// 让人来院 / 主动问号源，同样意味着下一步就是预约
const BOOK_NEXT = /来院|到院|来一趟|过来一趟|带(?:它|他|她)?.{0,4}过来|过来(?:吧|一趟|看|查|复诊|做)|今天就得来|今天就来看|今天就过来|马上就?来|尽快来|今天就来|帮您.{0,8}(?:号|档期|约)|(?:还有|有没有).{0,3}号|看看.{0,4}(?:号|档期)/;
// 纯院内咨询：停车、楼层、医保、营业时间、地址、电话
const CONSULT_ONLY = /停车|车位|几层|楼层|医保|营业时间|几点开门|几点关门|几点下班|地址|怎么走|电话/;

/**
 * 判断这条回复要不要显示「按建议新建预约」。
 * 只看正文里有没有"就诊结论"（推荐了科室 / 让人来院 / 主动问号源），
 * 不依赖模型自报——模型看到档案里有个疫苗预约就会误报，试过不稳定。
 * 打招呼、问症状、停车、楼层、医保、营业时间、单纯问价格，一律不给按钮。
 */
function wantsBooking(answer) {
    const t = String(answer || '');
    const strong = BOOK_STRONG.test(t);
    // 问的是院内信息、又没给科室结论 → 这是咨询，不是就诊建议
    if (CONSULT_ONLY.test(t) && !strong) return false;
    return strong || BOOK_NEXT.test(t);
}

/** 发一次请求，失败时抛带 transient 标记的 AppError */
async function callOnce(app, payload) {
    let res;
    try {
        res = await fetch(`${BASE}/chat-messages`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${app.key}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(TIMEOUT)
        });
    } catch (e) {
        if (e.name === 'TimeoutError' || e.name === 'AbortError') {
            const err = new AppError(
                `${app.label}响应超时（超过 ${Math.round(TIMEOUT / 1000)} 秒），请重试或手动处理`, 504);
            err.transient = true;
            throw err;
        }
        const err = new AppError(
            `连不上 Dify（${BASE}），请确认 Dify 已启动、DIFY_BASE_URL 正确`, 503);
        err.transient = true;
        throw err;
    }

    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }

    if (!res.ok) {
        const raw = pickError(data, res.status);
        console.error(`[Dify ${app.label}] HTTP ${res.status} ${String(raw).slice(0, 500)}`);
        const err = new AppError(`${app.label}返回错误：${friendlyError(raw)}`, 502);
        err.transient = isTransient(raw) || res.status >= 500;
        throw err;
    }
    if (!data) {
        throw new AppError(`${app.label}返回了无法解析的内容，请检查 Dify 应用是否正常`, 502);
    }

    const answer = cleanAnswer(data.answer);
    if (!answer) {
        const err = new AppError(
            `${app.label}没有返回内容（工作流可能中途失败），请到 Dify 的「日志」里查看本次运行`, 502);
        err.transient = true;
        throw err;
    }

    return {
        answer,
        conversationId: data.conversation_id || '',
        messageId: data.message_id || '',
        usage: (data.metadata && data.metadata.usage) || null,
        // 只有导诊会用到；前端据此决定要不要显示「按建议新建预约」
        needBooking: app === APPS.triage ? wantsBooking(answer) : false
    };
}

/**
 * 调用 Dify 对话型应用（Chatflow / Chatbot 都走这个接口）
 * @param {'triage'|'analysis'} kind
 */
async function chat(kind, { query, conversationId, inputs }) {
    const app = APPS[kind];
    if (!app.key) {
        throw new AppError(`${app.label}还没有配置密钥：请在 .env 里填写 ${app.envName}`, 503);
    }

    const base = {
        inputs: sanitizeInputs(inputs),
        query,
        response_mode: 'blocking',
        user: 'pet-hospital-console'
    };

    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            // 重试时不带 conversation_id：上一次可能已经写入半截对话
            return await callOnce(app, {
                ...base,
                conversation_id: attempt === 0 ? (conversationId || '') : ''
            });
        } catch (e) {
            lastErr = e;
            if (!e.transient || attempt === 1) throw e;
            console.warn(`[Dify ${app.label}] 第 ${attempt + 1} 次失败，1 秒后重试：${e.message}`);
            await sleep(1000);
        }
    }
    throw lastErr;
}

/** 把统计结果整理成模型能读懂的纯文本，避免它去猜字段含义 */
function formatSnapshot(s) {
    const trend = s.incomeTrend.length
        ? s.incomeTrend.map(t => `${t.month} ${t.amount.toFixed(2)} 元`).join('；')
        : '无记录';
    return [
        `【本院实时数据 · ${s.month}】`,
        `预约：今日 ${s.todayAppointments} 单，待就诊 ${s.pendingAppointments} 单，累计完成 ${s.completedAppointments} 单`,
        `档案：在册宠物 ${s.totalPets} 只，主人 ${s.totalOwners} 位，医生 ${s.totalDoctors} 位`,
        `收入：本月 ${s.monthIncome.toFixed(2)} 元，上月 ${s.lastMonthIncome.toFixed(2)} 元，今日 ${s.todayIncome.toFixed(2)} 元`,
        `待收：未收款账单 ${s.unpaidCount} 笔，合计 ${s.unpaidAmount.toFixed(2)} 元`,
        `库存：已过期 ${s.stockAlerts.expired} 种，30 天内到期 ${s.stockAlerts.expiring} 种，库存不足(<10) ${s.stockAlerts.lowStock} 种`,
        `近 12 个月收入：${trend}`
    ].join('\n');
}

/* ------------------------- 健康检查 ------------------------- */
// 用来回答「到底哪一环没通」：Dify 地址通不通、两个 key 配没配。仅员工可见，避免向主人端暴露服务配置
router.get('/health', requireStaff, wrap(async (req, res) => {
    let reachable = false;
    let version = null;
    let error = null;
    try {
        const r = await fetch(`${BASE}/`, { signal: AbortSignal.timeout(4000) });
        const t = await r.text();
        reachable = r.ok;
        try { version = JSON.parse(t).server_version || null; } catch (e) { /* 忽略 */ }
    } catch (e) {
        error = e.message;
    }
    res.json({
        base: BASE,
        reachable,
        version,
        error,
        timeoutMs: TIMEOUT,
        keys: { triage: Boolean(APPS.triage.key), analysis: Boolean(APPS.analysis.key) }
    });
}));

/* ------------------------- 导诊小助手 ------------------------- */
/**
 * 多轮导诊。两种身份走两条路：
 *   1. 主人自己登录（token 里 kind='owner'）→ 直接用 ownerId 查档案，不用输手机号；
 *   2. 前台接待（员工登录）→ 前端传手机号，按手机号查；不传就按新客户。
 * 档案由后端 SQL 算好，模型只负责措辞，不认识的人它不敢装熟。
 */
router.post('/triage', wrap(async (req, res) => {
    const query = reqStr(req.body.query, '症状描述', 1000);

    let ownerProfile;
    if (req.user && req.user.kind === 'owner' && req.user.ownerId) {
        // 主人本人：身份来自 token，前端传什么手机号都不采信
        ownerProfile = await buildOwnerProfileById(req.user.ownerId);
    } else {
        let phone = '';
        if (req.body.phone != null && String(req.body.phone).trim() !== '') {
            phone = reqStr(req.body.phone, '手机号', 20);
            if (!/^\d{6,20}$/.test(phone)) {
                throw new AppError('手机号格式不正确，请输入 6–20 位数字', 400);
            }
        }
        ownerProfile = await buildOwnerProfile(phone);
    }

    const r = await chat('triage', {
        query,
        conversationId: req.body.conversationId,
        inputs: { ...(req.body.inputs || {}), owner_profile: ownerProfile }
    });
    res.json({ ...r, identified: req.user && req.user.kind === 'owner' });
}));

/* ------------------------- 数据分析小助手 ------------------------- */
// 经营数据只有员工能看，主人 token 会被 requireStaff 挡在门外
router.post('/analysis', requireStaff, wrap(async (req, res) => {
    const question = reqStr(req.body.question, '问题', 500);
    const raw = req.body.raw === true;   // raw=true 时不注入本院数据，用于排查问题

    let query = question;
    if (!raw) {
        const snap = await getStats();
        query = [
            formatSnapshot(snap),
            '',
            '【回答要求】只依据上面这份来自本系统数据库的数据回答，不要查询、也不要推测其他数据库的内容；',
            '如果数据不足以回答，直接说明缺少哪些指标。金额单位是元，保留两位小数。',
            '',
            `【问题】${question}`
        ].join('\n');
    }

    const r = await chat('analysis', {
        query,
        conversationId: req.body.conversationId,
        inputs: req.body.inputs
    });
    res.json(r);
}));

/** 前端「快捷问题」用得上：直接给出当前数据摘要。含经营数据，仅员工可读 */
router.get('/snapshot', requireStaff, wrap(async (req, res) => {
    res.json({ text: formatSnapshot(await getStats()) });
}));

module.exports = router;
