/**
 * 把主人的档案整理成一段模型能直接读的文字，喂给 Dify 导诊应用。
 *
 * 为什么放在后端做：
 *   1. 数据库只在服务端，前端和模型都不该直接查库；
 *   2. 「新客 / 老客」的判断、上次看病是哪只宠物、恢复得怎么样，都是确定性逻辑，
 *      用 SQL 查比让大模型猜靠谱得多；
 *   3. 模型只负责说话，数据准确性由这一层保证。
 *
 * 两个入口：
 *   buildOwnerProfile(phone)     —— 前台接待，按手机号查（客户可能没登录）
 *   buildOwnerProfileById(id)    —— 主人自己登录了，token 里直接有 ownerId，一个字都不用输
 */
const db = require('../config/db');

/** 138****4567，避免完整手机号出现在模型日志里 */
function maskPhone(p) {
    const s = String(p || '');
    if (s.length < 7) return s;
    return s.slice(0, 3) + '****' + s.slice(-4);
}

function daysAgo(d) {
    if (!d) return null;
    const t = new Date(d);
    if (isNaN(t)) return null;
    return Math.floor((Date.now() - t.getTime()) / 86400000);
}

function fmtTime(v) {
    if (!v) return '';
    const d = new Date(v);
    if (isNaN(d)) return String(v);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
        + `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 只要日期部分。注意 mysql2 返回的是 Date 对象，utils/http 的 dateOnly 只收字符串 */
function fmtDate(v) {
    const s = fmtTime(v);
    return s ? s.slice(0, 10) : '';
}

function petLine(p) {
    const bits = [p.pet_type, p.breed].filter(Boolean).join('/');
    const age = p.age != null ? `${p.age}岁` : '年龄不详';
    const wt = p.weight != null ? `${Number(p.weight)}kg` : '体重不详';
    return `${p.pet_name}（${bits}，${age}，${wt}）`;
}

/** 核心：拿到 owner 这一行，把名下宠物 / 就诊 / 预约 / 次数拼成档案文本 */
async function buildByOwner(owner) {
    const [pets] = await db.query(
        `SELECT id, pet_name, pet_type, breed, age, weight
           FROM pet WHERE owner_id = ? ORDER BY id`, [owner.id]);

    // 最近 3 次就诊：关联宠物名与医生名，用来"关心上次的恢复情况"
    const [treats] = await db.query(
        `SELECT t.treat_time, t.diagnose, t.med_used, t.total_fee,
                p.pet_name, d.doc_name
           FROM treatment t
           JOIN pet p ON p.id = t.pet_id
      LEFT JOIN doctor d ON d.id = t.doc_id
          WHERE p.owner_id = ?
       ORDER BY t.treat_time DESC
          LIMIT 3`, [owner.id]);

    const [apps] = await db.query(
        `SELECT a.appoint_time, a.service_type, a.status, p.pet_name, d.doc_name
           FROM appointment a
           JOIN pet p ON p.id = a.pet_id
      LEFT JOIN doctor d ON d.id = a.doc_id
          WHERE p.owner_id = ? AND a.status <> '已取消'
       ORDER BY a.appoint_time DESC
          LIMIT 3`, [owner.id]);

    const [cnt] = await db.query(
        `SELECT COUNT(*) AS c
           FROM treatment t JOIN pet p ON p.id = t.pet_id
          WHERE p.owner_id = ?`, [owner.id]);

    const lines = [];
    lines.push(`【主人档案】状态：${treats.length ? '老客户' : '已建档但没看过病（按新客户接待）'}`);
    lines.push(`主人：${owner.name}｜手机：${maskPhone(owner.phone)}｜建档：${fmtDate(owner.create_time) || '未知'}`);
    lines.push(`累计就诊：${cnt[0].c} 次｜名下宠物：${pets.length} 只`);
    if (pets.length) {
        lines.push(`宠物：${pets.map(petLine).join('；')}`);
    }
    if (treats.length) {
        lines.push('最近就诊记录（新→旧）：');
        treats.forEach(t => {
            const ago = daysAgo(t.treat_time);
            const when = `${fmtDate(t.treat_time)}${ago != null ? `（${ago} 天前）` : ''}`;
            const meds = t.med_used ? `，用药：${t.med_used}` : '';
            const fee = t.total_fee != null ? `，费用 ${Number(t.total_fee).toFixed(2)} 元` : '';
            lines.push(`- ${when}｜${t.pet_name}｜诊断「${t.diagnose || '未记录'}」`
                + `｜医生 ${t.doc_name || '未记录'}${meds}${fee}`);
        });
    }
    if (apps.length) {
        const future = apps.filter(a => new Date(a.appoint_time) >= new Date(Date.now() - 3600e3));
        if (future.length) {
            lines.push('已预约：' + future.map(a =>
                `${fmtTime(a.appoint_time)} ${a.pet_name} ${a.service_type || ''}（${a.status}）`).join('；'));
        }
    }

    if (pets.length > 1) lines.push('注意：这位主人有多只宠物，开场要问清这次是哪一只。');
    return lines.join('\n');
}

/**
 * 按手机号查档案（前台接待场景，客户可能没登录系统）
 * @param {string} phone 主人手机号，可空
 */
async function buildOwnerProfile(phone) {
    const p = String(phone || '').trim();
    if (!p) {
        return '【主人档案】本次对话没有提供手机号，无法查询档案。请按新客户对待，不要假装认识对方。';
    }

    const [owners] = await db.query(
        'SELECT id, name, phone, create_time FROM owner WHERE phone = ? LIMIT 1', [p]);

    if (!owners.length) {
        return `【主人档案】系统里查不到手机号 ${maskPhone(p)} 的档案，这是新客户。`
            + '\n请按新客户接待：不要假装认识、不要提"上次"，直接问想咨询什么问题。'
            + '\n（如果对方坚持说以前来过，请他确认手机号，或说"可能登记的是别的号码，我帮您查一下"。）';
    }

    return buildByOwner(owners[0]);
}

/**
 * 按 ownerId 查档案（主人自己登录了，token 里就有身份，不需要再输手机号）
 * @param {number} ownerId
 */
async function buildOwnerProfileById(ownerId) {
    const id = Number(ownerId);
    if (!id) {
        return '【主人档案】没能识别当前登录的主人是哪一位，请按新客户对待，不要假装认识对方。';
    }

    const [owners] = await db.query(
        'SELECT id, name, phone, create_time FROM owner WHERE id = ? LIMIT 1', [id]);

    if (!owners.length) {
        // 理论上不会发生：token 有效但 owner 被删了
        return '【主人档案】当前登录的档案已不存在，请按新客户接待，不要假装认识对方。';
    }

    return buildByOwner(owners[0]);
}

module.exports = { buildOwnerProfile, buildOwnerProfileById, maskPhone };
