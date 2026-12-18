/**
 * 预约工单中心。
 * 把电话、微信、美团、抖音、到店等渠道的预约统一成一张工单：
 *   - 渠道 + 外部单号幂等：重复导入自动跳过，不会抄两遍；
 *   - 自动检测冲突：同宠物同时段重复、非营业时间、医生时段约满；
 *   - 状态机：待确认 → 已确认 → 已到院 → 就诊中 → 已完成，另有 爽约 / 已取消；
 *   - 确认时自动落到 appointment 表，并生成结构化预检单（H5 一次性链接）。
 */
const db = require('../config/db');
const { AppError } = require('../utils/http');
const intake = require('./intake');

const CHANNELS = ['电话', '微信', '美团', '抖音', '到店', '转介绍'];
const SERVICE_TYPES = ['挂号', '疫苗', '手术', '体检', '驱虫', '美容'];
const STATUS_LIST = ['待确认', '已确认', '已到院', '就诊中', '已完成', '爽约', '已取消'];
const NEXT = {
    '待确认': ['已确认', '已取消', '爽约'],
    '已确认': ['已到院', '已取消', '爽约'],
    '已到院': ['就诊中', '已完成', '已取消'],
    '就诊中': ['已完成'],
    '已完成': [],
    '爽约': [],
    '已取消': []
};

const pad = n => String(n).padStart(2, '0');
function fmtLocal(d) {
    const x = d instanceof Date ? d : new Date(d || Date.now());
    return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())} ` +
        `${pad(x.getHours())}:${pad(x.getMinutes())}:${pad(x.getSeconds())}`;
}
function normPhone(v) {
    const s = String(v || '').replace(/[^\d]/g, '');
    return s.length >= 7 ? s.slice(0, 20) : '';
}

/** 解析 2026-12-18 10:00 / 2026/12/18 10:00 / 2026-12-18T10:00；只有日期时按 10:00 */
function normTime(v) {
    if (v === undefined || v === null || String(v).trim() === '') return null;
    const s = String(v).trim().replace(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/, '$1-$2-$3 $4:$5');
    let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::\d{2})?)?$/);
    if (!m) return null;
    const [, y, mo, d, hh = '10', mi = '00'] = m;
    const iso = `${y}-${pad(mo)}-${pad(d)} ${pad(hh)}:${mi}:00`;
    const dt = new Date(iso.replace(' ', 'T'));
    if (isNaN(dt.getTime())) return null;
    // 拒绝 2026-02-31 这类被 Date 自动进位的日期
    if (dt.getMonth() + 1 !== Number(mo) || dt.getDate() !== Number(d)) return null;
    return iso;
}

function normService(v) {
    const s = String(v || '').trim();
    if (SERVICE_TYPES.includes(s)) return { service_type: s, dept: '' };
    if (/疫苗|免疫/.test(s)) return { service_type: '疫苗', dept: '' };
    if (/驱虫/.test(s)) return { service_type: '驱虫', dept: '' };
    if (/美容|洗澡|洗护|剪毛/.test(s)) return { service_type: '美容', dept: '' };
    if (/手术|绝育/.test(s)) return { service_type: '手术', dept: /绝育/.test(s) ? s : '' };
    if (/体检/.test(s)) return { service_type: '体检', dept: '' };
    if (/内科|外科|皮肤|眼科|口腔|猫科|急诊|影像/.test(s)) return { service_type: '挂号', dept: s };
    return { service_type: '挂号', dept: s ? s.slice(0, 30) : '' };
}

async function resolveOwnerPet(phone, petName, contactName) {
    const p = normPhone(phone);
    if (!p) return { owner: null, pet: null };
    const [[owner]] = await db.query('SELECT id, name, phone FROM owner WHERE phone = ? LIMIT 1', [p]);
    if (!owner) return { owner: null, pet: null };
    let pet = null;
    const pn = String(petName || '').trim();
    if (pn) {
        const [[hit]] = await db.query(
            'SELECT id, pet_name FROM pet WHERE owner_id = ? AND (pet_name = ? OR pet_name LIKE ?) LIMIT 1',
            [owner.id, pn, `%${pn}%`]);
        pet = hit || null;
    } else {
        const [pets] = await db.query('SELECT id, pet_name FROM pet WHERE owner_id = ?', [owner.id]);
        if (pets.length === 1) pet = pets[0];
    }
    return { owner, pet };
}

/** 冲突检测：同宠物同时段 / 非营业时间 / 医生同一小时超 4 单 */
async function detectConflicts(d, excludeId) {
    const notes = [];
    if (!d.appoint_time) return notes;
    const hour = Number(String(d.appoint_time).slice(11, 13));
    if (hour < 9 || hour >= 21) notes.push('预约时间不在营业时间（09:00–21:00）');

    const conds = [];
    const params = [excludeId || 0, d.appoint_time, d.appoint_time];
    if (d.pet_id) {
        conds.push('pet_id = ?');
        params.push(d.pet_id);
    }
    if (d.phone && d.pet_name) {
        conds.push('(phone = ? AND pet_name = ?)');
        params.push(normPhone(d.phone), d.pet_name);
    }
    if (conds.length) {
        const [[dup]] = await db.query(
            `SELECT id, order_no, appoint_time, status FROM work_order
              WHERE id <> ? AND status NOT IN ('已取消')
                AND appoint_time BETWEEN DATE_SUB(?, INTERVAL 30 MINUTE) AND DATE_ADD(?, INTERVAL 30 MINUTE)
                AND (${conds.join(' OR ')})
              ORDER BY id LIMIT 1`, params);
        if (dup) notes.push(`同一宠物同一时段已有工单 ${dup.order_no}（${dup.status}）`);
    }

    if (d.doctor_id) {
        const [[cap]] = await db.query(
            `SELECT COUNT(*) AS c FROM work_order
              WHERE id <> ? AND doctor_id = ? AND status NOT IN ('已取消','爽约')
                AND DATE_FORMAT(appoint_time, '%Y-%m-%d %H') = ?`,
            [excludeId || 0, d.doctor_id, String(d.appoint_time).slice(0, 13)]);
        if (Number(cap.c) >= 4) notes.push('该医生该时段已约满（同小时 ≥ 4 单）');
    }
    return notes;
}

async function nextOrderNo(at) {
    const d = at ? new Date(at) : new Date();
    const ymd = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
    const [[r]] = await db.query(
        "SELECT COUNT(*) AS c FROM work_order WHERE order_no LIKE ?", [`WO${ymd}-%`]);
    return { prefix: `WO${ymd}-`, seq: Number(r.c) + 1 };
}

async function createOrder(body, opts) {
    const o = opts || {};
    const channel = String(body.channel || '到店').trim();
    if (!CHANNELS.includes(channel)) throw new AppError(`不支持的渠道：${channel}（可选：${CHANNELS.join('/')}）`);
    const svc = normService(body.service_type);
    const phone = normPhone(body.phone);
    if (body.phone && !phone) throw new AppError('手机号格式不正确');
    const petName = String(body.pet_name || '').trim().slice(0, 30);
    const rawTime = String(body.appoint_time || '').trim();
    const appoint_time = normTime(rawTime);
    if (rawTime && !appoint_time) throw new AppError(`预约时间格式不正确：${rawTime}（应为 2026-12-18 10:00）`);
    const channelRef = String(body.channel_ref || '').trim().slice(0, 64);
    const doctorId = body.doctor_id ? Number(body.doctor_id) || null : null;
    if (doctorId) {
        const [[doc]] = await db.query('SELECT id FROM doctor WHERE id = ?', [doctorId]);
        if (!doc) throw new AppError('所选医生不存在');
    }

    if (channelRef) {
        const [[exist]] = await db.query(
            'SELECT id, order_no FROM work_order WHERE channel = ? AND channel_ref = ? LIMIT 1',
            [channel, channelRef]);
        if (exist) {
            return { skipped: true, reason: `重复工单：${channel} ${channelRef} 已存在（${exist.order_no}）`,
                existingId: exist.id, existing_no: exist.order_no };
        }
    }

    const { owner, pet } = await resolveOwnerPet(phone, petName, body.contact_name);
    const contactName = String(body.contact_name || '').trim().slice(0, 30) || (owner ? owner.name : '未留名');
    const finalPetName = pet ? pet.pet_name : (petName || null);
    const data = {
        channel, channel_ref: channelRef || null,
        owner_id: owner ? owner.id : null, pet_id: pet ? pet.id : null,
        contact_name: contactName, phone: phone || null, pet_name: finalPetName,
        service_type: svc.service_type, dept: svc.dept || null, doctor_id: doctorId,
        appoint_time, priority: body.priority && ['P0', 'P1', 'P2', 'P3'].includes(body.priority) ? body.priority : 'P2'
    };
    const notes = await detectConflicts(data, 0);
    data.conflict_flag = notes.length ? 1 : 0;
    data.conflict_note = notes.join('；') || null;
    data.status = '待确认';
    data.note = String(body.note || '').trim().slice(0, 500) || null;
    data.created_at = fmtLocal(o.at || new Date());
    data.updated_at = data.created_at;

    let id = null;
    for (let attempt = 0; attempt < 5 && !id; attempt++) {
        const g = await nextOrderNo(o.at);
        const orderNo = g.prefix + String(g.seq + attempt).padStart(3, '0');
        try {
            const [r] = await db.query(
                `INSERT INTO work_order
                    (order_no, channel, channel_ref, owner_id, pet_id, contact_name, phone, pet_name,
                     service_type, dept, doctor_id, appoint_time, priority, status, conflict_flag, conflict_note,
                     no_show_reason, note, created_at, updated_at)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
                [orderNo, data.channel, data.channel_ref, data.owner_id, data.pet_id, data.contact_name,
                    data.phone, data.pet_name, data.service_type, data.dept, data.doctor_id, data.appoint_time,
                    data.priority, data.status, data.conflict_flag, data.conflict_note,
                    body.no_show_reason || null, data.note, data.created_at, data.updated_at]);
            id = r.insertId;
        } catch (e) {
            if (e.code === 'ER_DUP_ENTRY' && attempt < 4) continue;
            throw e;
        }
    }
    if (!id) throw new AppError('生成工单号失败，请重试', 503);

    // 每张工单自动带一张预检单（可后续在 H5 或员工端补全）
    const intakeData = o.intakeData || (body.intake_data && typeof body.intake_data === 'object' ? body.intake_data : {});
    try {
        const form = await intake.insertForm({
            work_order_id: id, owner_id: data.owner_id, pet_id: data.pet_id,
            patient_name: data.pet_name, contact_name: data.contact_name, phone: data.phone,
            appoint_time: data.appoint_time, thread_id: o.thread_id || null, at: o.at
        }, intakeData);
        await db.query('UPDATE work_order SET intake_form_id = ? WHERE id = ?', [form.id, id]);
    } catch (e) {
        console.error('[workorder] 生成预检单失败：', e.message);
    }

    const [[row]] = await db.query('SELECT * FROM work_order WHERE id = ?', [id]);
    return { skipped: false, order: row };
}

async function getOrder(id) {
    const [[row]] = await db.query(
        `SELECT w.*, d.doc_name, i.token AS intake_token, i.completeness AS intake_completeness,
                i.status AS intake_status
           FROM work_order w
      LEFT JOIN doctor d ON d.id = w.doctor_id
      LEFT JOIN intake_form i ON i.id = w.intake_form_id
          WHERE w.id = ?`, [id]);
    if (!row) throw new AppError('工单不存在', 404);
    return row;
}

async function confirmOrder(id) {
    const [[row]] = await db.query('SELECT * FROM work_order WHERE id = ?', [id]);
    if (!row) throw new AppError('工单不存在', 404);
    if (row.appointment_id) return { appointment_id: row.appointment_id, msg: '工单已确认并关联预约' };
    if (row.status !== '待确认') throw new AppError(`当前状态「${row.status}」不能确认`, 409);
    if (!row.pet_id) throw new AppError('该工单还没匹配到宠物档案，请核对手机号与宠物名后再确认（可先到宠物管理中建档）', 400);
    if (!row.appoint_time) throw new AppError('请先补全预约时间再确认', 400);

    const [r] = await db.query(
        `INSERT INTO appointment (pet_id, doc_id, appoint_time, service_type, status) VALUES (?,?,?,?, '待就诊')`,
        [row.pet_id, row.doctor_id, row.appoint_time, row.service_type]);
    const apptId = r.insertId;
    await db.query(
        "UPDATE work_order SET appointment_id = ?, status = '已确认', updated_at = ? WHERE id = ?",
        [apptId, fmtLocal(new Date()), id]);
    if (row.intake_form_id) {
        await db.query('UPDATE intake_form SET appointment_id = ? WHERE id = ?', [apptId, row.intake_form_id]);
    }
    return { appointment_id: apptId, msg: '已确认并生成预约（待就诊），预检单已关联' };
}

async function changeStatus(id, target, body) {
    const b = body || {};
    const status = String(target || '').trim();
    if (!STATUS_LIST.includes(status)) throw new AppError(`不支持的工单状态：${status}`);
    const row = await getOrder(id);
    if (row.status === status) throw new AppError(`工单已经是「${status}」状态`);
    if (status === '已确认') return confirmOrder(id);
    if (!NEXT[row.status].includes(status)) {
        throw new AppError(`工单不能从「${row.status}」变更为「${status}」`, 409);
    }
    const sets = ['status = ?', 'updated_at = ?'];
    const params = [status, fmtLocal(new Date())];
    if (status === '爽约') {
        sets.push('no_show_reason = ?');
        params.push(String(b.no_show_reason || '未说明').slice(0, 100));
    }
    if (status === '已取消' && b.note) {
        sets.push('note = ?');
        params.push(String(b.note).slice(0, 500));
    }
    params.push(id);
    await db.query(`UPDATE work_order SET ${sets.join(', ')} WHERE id = ?`, params);

    if (row.appointment_id) {
        if (status === '已完成') {
            await db.query("UPDATE appointment SET status = '已完成' WHERE id = ? AND status <> '已取消'", [row.appointment_id]);
        } else if (status === '已取消' || status === '爽约') {
            await db.query("UPDATE appointment SET status = '已取消' WHERE id = ? AND status = '待就诊'", [row.appointment_id]);
        }
    }
    return { msg: `工单已更新为「${status}」` };
}

async function listOrders(query) {
    const q = query || {};
    const where = ['1=1'];
    const params = [];
    if (q.status) {
        if (!STATUS_LIST.includes(q.status)) throw new AppError('状态筛选不正确');
        where.push('w.status = ?'); params.push(q.status);
    }
    if (q.channel) {
        if (!CHANNELS.includes(q.channel)) throw new AppError('渠道筛选不正确');
        where.push('w.channel = ?'); params.push(q.channel);
    }
    if (q.conflict === '1') where.push('w.conflict_flag = 1');
    if (q.q) {
        where.push('(w.order_no LIKE ? OR w.contact_name LIKE ? OR w.phone LIKE ? OR w.pet_name LIKE ? OR w.channel_ref LIKE ?)');
        const kw = `%${q.q}%`; params.push(kw, kw, kw, kw, kw);
    }
    const [rows] = await db.query(
        `SELECT w.*, d.doc_name, i.token AS intake_token, i.completeness AS intake_completeness,
                i.status AS intake_status, i.flagged AS intake_flagged
           FROM work_order w
      LEFT JOIN doctor d ON d.id = w.doctor_id
      LEFT JOIN intake_form i ON i.id = w.intake_form_id
          WHERE ${where.join(' AND ')}
       ORDER BY w.conflict_flag DESC, FIELD(w.status,'待确认','已确认','已到院','就诊中','已完成','爽约','已取消'),
                COALESCE(w.appoint_time, '9999-12-31') ASC, w.id DESC
          LIMIT 300`, params);

    const [cnt] = await db.query(`
        SELECT COUNT(*) AS total,
               SUM(status = '待确认') AS pending_confirm,
               SUM(conflict_flag = 1) AS conflict,
               SUM(status = '已确认') AS confirmed,
               SUM(status = '已到院') AS arrived,
               SUM(status = '就诊中') AS in_consult,
               SUM(status = '已完成') AS completed,
               SUM(status = '爽约') AS no_show,
               SUM(status = '已取消') AS cancelled
          FROM work_order`);
    const c = cnt[0] || {};
    const totalAll = Number(c.total) || 0;
    const noShow = Number(c.no_show) || 0;
    const completed = Number(c.completed) || 0;
    const closed = completed + noShow;
    return {
        rows,
        counts: {
            total: totalAll,
            pending_confirm: Number(c.pending_confirm) || 0,
            conflict: Number(c.conflict) || 0,
            confirmed: Number(c.confirmed) || 0,
            arrived: Number(c.arrived) || 0,
            in_consult: Number(c.in_consult) || 0,
            completed,
            no_show: noShow,
            cancelled: Number(c.cancelled) || 0,
            no_show_rate: closed ? Math.round(noShow / closed * 1000) / 10 : 0
        }
    };
}

/** 解析粘贴的渠道订单（CSV / Tab 分隔），逐行建工单 */
async function importText(text) {
    const rawLines = String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)
        .filter(s => !s.startsWith('#'));
    if (!rawLines.length) throw new AppError('请粘贴要导入的工单行，每行一条');
    if (rawLines.length > 200) throw new AppError('一次最多导入 200 行');

    let lines = rawLines.slice();
    if (/渠道/.test(lines[0]) && /(手机|宠物|服务)/.test(lines[0])) lines = lines.slice(1);

    const result = { total: lines.length, created: 0, skipped: 0, errors: [], rows: [] };
    for (let i = 0; i < lines.length; i++) {
        const lineNo = i + 1;
        const cols = lines[i].split(/[,\t，]/).map(s => s.trim());
        if (cols.length < 4) {
            result.errors.push({ line: lineNo, msg: '列数不足，应为：渠道,外部单号,主人,手机号,宠物,服务类型,预约时间,备注' });
            result.rows.push({ line: lineNo, ok: false, reason: '列数不足' });
            continue;
        }
        const [channel, ref, contact, phone, pet, service, time, ...rest] = cols;
        try {
            const r = await createOrder({
                channel, channel_ref: ref, contact_name: contact, phone, pet_name: pet,
                service_type: service || '挂号', appoint_time: time || '', note: rest.join(' ')
            });
            if (r.skipped) {
                result.skipped++;
                result.rows.push({ line: lineNo, ok: false, skipped: true, reason: r.reason });
            } else {
                result.created++;
                result.rows.push({
                    line: lineNo, ok: true, id: r.order.id, order_no: r.order.order_no,
                    conflict: !!r.order.conflict_flag, conflict_note: r.order.conflict_note
                });
            }
        } catch (e) {
            const msg = e && e.message ? e.message : String(e);
            result.errors.push({ line: lineNo, msg });
            result.rows.push({ line: lineNo, ok: false, reason: msg });
        }
    }
    return result;
}

module.exports = {
    CHANNELS, SERVICE_TYPES, STATUS_LIST, NEXT,
    fmtLocal, normPhone, normTime, normService,
    createOrder, getOrder, confirmOrder, changeStatus, listOrders, importText, detectConflicts
};
