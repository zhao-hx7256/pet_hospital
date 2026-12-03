/**
 * 通用工具：参数校验 + 数据库错误翻译
 * 目标：接口永远返回 JSON，且给用户看得懂的中文提示，不泄露 SQL 细节。
 */

class AppError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
        this.isApp = true;
    }
}

/** 包装 async 路由，异常统一交给 errorHandler */
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** 必填字符串 */
function reqStr(value, field, maxLen = 255) {
    if (value === undefined || value === null || String(value).trim() === '') {
        throw new AppError(`${field}不能为空`);
    }
    const s = String(value).trim();
    if (s.length > maxLen) throw new AppError(`${field}长度不能超过 ${maxLen} 个字符`);
    return s;
}

/** 可选字符串 */
function optStr(value, field, maxLen = 255) {
    if (value === undefined || value === null || String(value).trim() === '') return null;
    const s = String(value).trim();
    if (s.length > maxLen) throw new AppError(`${field}长度不能超过 ${maxLen} 个字符`);
    return s;
}

/** 整数，含范围校验 */
function reqInt(value, field, { min = -2147483648, max = 2147483647 } = {}) {
    const n = Number(value);
    if (value === '' || value === null || value === undefined || !Number.isFinite(n)) {
        throw new AppError(`${field}必须是数字`);
    }
    if (!Number.isInteger(n)) throw new AppError(`${field}必须是整数`);
    if (n < min) throw new AppError(`${field}不能小于 ${min}`);
    if (n > max) throw new AppError(`${field}不能大于 ${max}`);
    return n;
}

/** 金额：两位小数，不允许负数 */
function money(value, field, { max = 99999999.99 } = {}) {
    if (value === '' || value === null || value === undefined) return 0;
    const n = Number(value);
    if (!Number.isFinite(n)) throw new AppError(`${field}必须是有效金额`);
    if (n < 0) throw new AppError(`${field}不能为负数`);
    if (n > max) throw new AppError(`${field}超出允许范围`);
    return Math.round(n * 100) / 100;
}

/** 日期时间：接受 datetime-local 的 2026-11-20T10:00，统一转成 MySQL 的 YYYY-MM-DD HH:mm:ss */
function dateTime(value, field) {
    const s = reqStr(value, field, 32).replace('T', ' ');
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:\s(\d{2}):(\d{2})(?::(\d{2}))?)?$/);
    if (!m) throw new AppError(`${field}格式不正确，应为 2026-11-20 10:00 这样的格式`);
    const [, y, mo, d, hh = '00', mi = '00', ss = '00'] = m;
    const dt = new Date(`${y}-${mo}-${d}T${hh}:${mi}:${ss}`);
    if (Number.isNaN(dt.getTime())) throw new AppError(`${field}不是有效日期`);
    return `${y}-${mo}-${d} ${hh}:${mi}:${ss}`;
}

/** 日期（YYYY-MM-DD） */
function dateOnly(value, field) {
    const s = reqStr(value, field, 32).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new AppError(`${field}格式不正确，应为 2027-01-01`);
    if (Number.isNaN(new Date(`${s}T00:00:00`).getTime())) throw new AppError(`${field}不是有效日期`);
    return s;
}

/** 手机号/联系电话：允许 7-20 位数字、+、-、空格 */
function phone(value, field = '电话') {
    const s = reqStr(value, field, 20);
    if (!/^[0-9+\-\s]{7,20}$/.test(s)) throw new AppError(`${field}格式不正确`);
    return s;
}

/** 枚举 */
function enumVal(value, field, allowed) {
    const s = reqStr(value, field, 50);
    if (!allowed.includes(s)) throw new AppError(`${field}只能是：${allowed.join(' / ')}`);
    return s;
}

/** MySQL 错误 -> 中文提示 */
function translateDbError(err) {
    const code = err && err.code;
    const raw = (err && err.sqlMessage) || (err && err.message) || '';

    switch (code) {
        case 'ER_DUP_ENTRY': {
            if (raw.includes('phone')) return { status: 409, msg: '该手机号已登记过，请勿重复添加' };
            if (raw.includes('username')) return { status: 409, msg: '该用户名已存在' };
            return { status: 409, msg: '数据重复，请检查后重试' };
        }
        case 'ER_NO_REFERENCED_ROW':
        case 'ER_NO_REFERENCED_ROW_2':
            return { status: 400, msg: '关联的数据不存在（例如所属主人/宠物已被删除），请刷新后重新选择' };
        case 'ER_ROW_IS_REFERENCED':
        case 'ER_ROW_IS_REFERENCED_2':
            return { status: 409, msg: '该记录已被预约/就诊/账单等数据引用，无法直接删除。请先处理关联数据，或改为标记停用' };
        case 'ER_BAD_NULL_ERROR':
            return { status: 400, msg: '必填项未填写完整' };
        case 'ER_DATA_TOO_LONG':
            return { status: 400, msg: '输入内容过长，请精简后再提交' };
        case 'ER_TRUNCATED_WRONG_VALUE':
        case 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD':
        case 'WARN_DATA_TRUNCATED':
            return { status: 400, msg: '数据格式不正确，请检查日期、数字等字段' };
        case 'ER_CON_COUNT_ERROR':
            return { status: 503, msg: '数据库连接数已满，请稍后重试' };
        case 'ECONNREFUSED':
        case 'PROTOCOL_CONNECTION_LOST':
        case 'ER_ACCESS_DENIED_ERROR':
            return { status: 503, msg: '数据库连接失败，请确认 MySQL 服务已启动' };
        default:
            return { status: 500, msg: '服务器处理失败，请稍后重试' };
    }
}

/** Express 全局错误处理中间件 */
function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
    if (err instanceof AppError || err.isApp) {
        return res.status(err.status || 400).json({ error: err.message });
    }
    if (err && err.type === 'entity.parse.failed') {
        return res.status(400).json({ error: '请求数据格式错误（不是合法 JSON）' });
    }
    const { status, msg } = translateDbError(err);
    // 真实原因只打日志，不回传给前端
    console.error(`[${req.method} ${req.originalUrl}]`, err.code || '', err.sqlMessage || err.message);
    res.status(status).json({ error: msg });
}

module.exports = {
    AppError,
    wrap,
    reqStr,
    optStr,
    reqInt,
    money,
    dateTime,
    dateOnly,
    phone,
    enumVal,
    translateDbError,
    errorHandler
};
