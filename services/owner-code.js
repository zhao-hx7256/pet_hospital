/**
 * 宠物主人登录用的手机验证码。
 *
 * 演示环境没有接短信服务商，验证码直接通过接口返回、由页面显示出来，
 * 目的是把「主人登录」这条链路跑通。真要上线时把 OWNER_CODE_DEMO 设为 0，
 * 再把 deliver() 换成真实短信网关即可，其余逻辑不用动。
 *
 * 存在内存里，服务重启即失效——演示够用，也不需要额外建表。
 */
const OWNER_CODE_DEMO = process.env.OWNER_CODE_DEMO !== '0';
const TTL_MS = 5 * 60 * 1000;      // 验证码 5 分钟有效
const RESEND_MS = 60 * 1000;       // 同一手机号 60 秒内不重复发
const MAX_TRIES = 5;               // 防暴力猜码

/** phone -> { code, expireAt, sentAt, tries } */
const store = new Map();

function normPhone(v) {
    return String(v || '').replace(/\D/g, '');
}

/** 大陆手机号；演示库里的号码都是 11 位，这里放宽到 6-20 位数字 */
function validPhone(p) {
    return /^\d{6,20}$/.test(p);
}

function genCode() {
    return String(Math.floor(100000 + Math.random() * 900000));
}

/**
 * 发码（演示模式下直接返回验证码）
 * @returns {{ok:boolean, error?:string, code?:string, demo?:boolean, retryAfter?:number}}
 */
function sendCode(phone) {
    const p = normPhone(phone);
    if (!validPhone(p)) return { ok: false, error: '手机号格式不正确' };

    const now = Date.now();
    const old = store.get(p);
    if (old && now - old.sentAt < RESEND_MS) {
        return {
            ok: false,
            error: `请 ${Math.ceil((RESEND_MS - (now - old.sentAt)) / 1000)} 秒后再获取验证码`,
            retryAfter: Math.ceil((RESEND_MS - (now - old.sentAt)) / 1000)
        };
    }

    const code = genCode();
    store.set(p, { code, expireAt: now + TTL_MS, sentAt: now, tries: 0 });

    if (OWNER_CODE_DEMO) {
        // 演示：不真的发短信，把码回给前端显示
        return { ok: true, code, demo: true };
    }
    // 生产：这里换成短信网关调用
    return { ok: true, demo: false };
}

/**
 * 校验验证码。成功即作废，失败累计次数，超过 5 次要求重新获取。
 */
function verifyCode(phone, code) {
    const p = normPhone(phone);
    const c = String(code || '').trim();
    if (!validPhone(p)) return { ok: false, error: '手机号格式不正确' };
    if (!/^\d{6}$/.test(c)) return { ok: false, error: '请输入 6 位验证码' };

    const rec = store.get(p);
    if (!rec) return { ok: false, error: '请先获取验证码' };
    if (Date.now() > rec.expireAt) {
        store.delete(p);
        return { ok: false, error: '验证码已过期，请重新获取' };
    }
    if (rec.tries >= MAX_TRIES) {
        store.delete(p);
        return { ok: false, error: '错误次数过多，请重新获取验证码' };
    }
    if (rec.code !== c) {
        rec.tries += 1;
        return { ok: false, error: '验证码不正确' };
    }

    store.delete(p);   // 一次性使用
    return { ok: true };
}

module.exports = { sendCode, verifyCode, normPhone, validPhone, OWNER_CODE_DEMO };
