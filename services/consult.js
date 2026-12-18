/**
 * 咨询工作台服务层。
 *
 * 一条咨询的处理顺序（全部确定性，不依赖外部模型）：
 *   1. 急症红旗规则       → 固定急诊话术，P0，转升级
 *   2. 投诉/招聘等转人工   → 固定话术，P1，转升级
 *   3. 院内 FAQ 关键词     → 允许自动发则直接回复；否则生成建议稿等员工确认
 *   4. 症状咨询槽位追问    → 最多 4 轮；信息够了给分诊结论（生成建议稿，人工确认后发送）
 *   5. 夜间托管            → 只收信息、给急诊指引，不给科室结论，进次日晨报
 *
 * 所有处理都会写 ai_run_log，供驾驶舱统计自动处理率、改判率、未命中问题。
 */
const db = require('../config/db');
const { AppError } = require('../utils/http');
const settingsSvc = require('./settings');
const faqSvc = require('./faq');
const eng = require('./triage-engine');

const CHANNELS = ['电话', '微信', '美团', '抖音', '到店', '转介绍'];
const STATUS_LIST = ['pending', 'escalated', 'done', 'closed'];
const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
const SERVICE_TYPES = ['挂号', '疫苗', '手术', '体检', '驱虫', '美容'];

const pad = n => String(n).padStart(2, '0');
function fmtLocal(d) {
    const x = d instanceof Date ? d : new Date(d || Date.now());
    return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())} ` +
        `${pad(x.getHours())}:${pad(x.getMinutes())}:${pad(x.getSeconds())}`;
}
function parseJson(v) {
    if (!v) return null;
    if (typeof v === 'object') return v;
    try { return JSON.parse(v); } catch (e) { return null; }
}
function normPhone(v) {
    return String(v || '').replace(/[^\d]/g, '').slice(0, 20);
}
function short(v, n) {
    const s = String(v || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n) + '…' : s;
}

/* ----------------------------- 基础操作 ----------------------------- */

async function addMessage(threadId, role, content, action, meta, at) {
    const when = fmtLocal(at || new Date());
    const [r] = await db.query(
        `INSERT INTO consult_message (thread_id, role, content, action, meta, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [threadId, role, String(content), action || null, meta ? JSON.stringify(meta) : null, when]);
    await db.query(
        'UPDATE consult_thread SET last_message_at = ?, updated_at = ? WHERE id = ?',
        [when, when, threadId]);
    return r.insertId;
}

async function logRun(o) {
    await db.query(
        `INSERT INTO ai_run_log
            (thread_id, kind, rule_hit, rule_name, engine, model_calls, tokens, cost, latency_ms,
             auto_sent, query_text, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        [o.threadId || null, o.kind, o.ruleHit ? 1 : 0, o.ruleName || null,
            o.engine || 'rule+slot', o.modelCalls || 0, o.tokens || 0, o.cost || 0,
            Math.max(0, Math.round(o.latencyMs || 0)), o.autoSent ? 1 : 0,
            o.queryText ? short(o.queryText, 180) : null, fmtLocal(o.at || new Date())]);
}

async function updateThread(id, fields, at) {
    const sets = [];
    const params = [];
    for (const [k, v] of Object.entries(fields || {})) {
        if (v === undefined) continue;
        if (k === 'slots') {
            sets.push('slots = ?');
            params.push(v == null ? null : JSON.stringify(v));
        } else {
            sets.push(`${k} = ?`);
            params.push(v);
        }
    }
    sets.push('updated_at = ?'); params.push(fmtLocal(at || new Date()));
    params.push(id);
    await db.query(`UPDATE consult_thread SET ${sets.join(', ')} WHERE id = ?`, params);
}

async function getThreadRaw(id) {
    const [[row]] = await db.query('SELECT * FROM consult_thread WHERE id = ?', [id]);
    if (!row) throw new AppError('会话不存在或已被删除', 404);
    row.slots = parseJson(row.slots) || {};
    return row;
}

async function resolveOwnerPet(phone, petName) {
    const p = normPhone(phone);
    if (!p) return { owner: null, pet: null };
    const [[owner]] = await db.query(
        'SELECT id, name, phone FROM owner WHERE phone = ? LIMIT 1', [p]);
    if (!owner) return { owner: null, pet: null };
    let pet = null;
    const pn = String(petName || '').trim();
    if (pn) {
        const [[hit]] = await db.query(
            `SELECT id, pet_name FROM pet WHERE owner_id = ? AND (pet_name = ? OR pet_name LIKE ?) LIMIT 1`,
            [owner.id, pn, `%${pn}%`]);
        pet = hit || null;
    }
    if (!pet) {
        const [pets] = await db.query('SELECT id, pet_name FROM pet WHERE owner_id = ?', [owner.id]);
        if (pets.length === 1 && !pn) pet = pets[0];
    }
    return { owner, pet };
}

/* ----------------------------- 创建会话 ----------------------------- */

async function createThread(body, opts) {
    const o = opts || {};
    const channel = body.channel ? String(body.channel).trim() : '微信';
    if (!CHANNELS.includes(channel)) throw new AppError('不支持的咨询渠道');
    const message = String(body.message || '').trim();
    if (!message) throw new AppError('请填写客户咨询内容');
    if (message.length > 1000) throw new AppError('咨询内容不能超过 1000 字');

    const at = o.at ? new Date(o.at) : new Date();
    const st = o.settings || await settingsSvc.getSettings();
    const night = settingsSvc.isNightAt(at, st);
    const contactName = String(body.contact_name || '').trim().slice(0, 30) || '未留名客户';
    const phone = normPhone(body.phone);
    const petName = String(body.pet_name || '').trim().slice(0, 30);
    const { owner, pet } = await resolveOwnerPet(phone, petName);

    const when = fmtLocal(at);
    const [r] = await db.query(
        `INSERT INTO consult_thread
            (channel, contact_name, phone, owner_id, pet_id, pet_name, status, priority,
             triage_stage, summary, slots, is_night, created_at, updated_at, last_message_at)
         VALUES (?,?,?,?,?,?, 'pending', 'P2', 'new', ?, ?, ?, ?, ?, ?)`,
        [channel, contactName, phone || null, owner ? owner.id : null, pet ? pet.id : null,
            pet ? pet.pet_name : (petName || null), short(message, 120),
            JSON.stringify({ _texts: [short(message, 300)] }), night ? 1 : 0, when, when, when]);

    const id = r.insertId;
    await addMessage(id, 'customer', message, 'customer', null, at);
    const thread = await getThreadRaw(id);
    await handleIncoming(thread, message, { at, settings: st });
    return await getThreadDetail(id);
}

/* ----------------------------- 核心处理 ----------------------------- */

async function handleIncoming(thread, text, ctx) {
    const at = ctx.at || new Date();
    const st = ctx.settings || await settingsSvc.getSettings();
    const started = Date.now();
    const night = settingsSvc.isNightAt(at, st) || !!thread.is_night;
    const allSlots = thread.slots || {};
    const priorTexts = Array.isArray(allSlots._texts) ? allSlots._texts.slice() : [];
    const isFirstCustomerMessage = priorTexts.length === 1;
    priorTexts.push(short(text, 300));
    const fullText = priorTexts.join(' ') + ' ' + (thread.summary || '');

    /* 1. 急症红旗：0 次模型调用，P0，固定急诊话术 */
    const em = eng.detectEmergency(text);
    if (em.hit) {
        const reply = '这个情况不能等，请马上带它来院急诊（24 小时接诊，不用排队挂号）。\n' +
            '到院后直接到一楼急诊室，向前台说明是急症；途中不要喂食喂水，也不要自行喂药。\n' +
            '（已同步提醒院内值班人员，请尽量在 30 分钟内到院。）';
        await addMessage(thread.id, 'assistant', reply, 'emergency', { rule: em.name, night }, at);
        await updateThread(thread.id, {
            status: 'escalated', priority: 'P0', is_emergency: 1, dept: '急诊',
            service_type: '挂号', triage_stage: 'emergency', summary: short(text, 150),
            slots: { ...allSlots, _texts: priorTexts, _emergency: em.name },
            draft_reply: null, needs_followup: 1, is_night: night ? 1 : 0
        }, at);
        await logRun({
            threadId: thread.id, kind: 'emergency', ruleHit: true, ruleName: `急症规则·${em.name}`,
            modelCalls: 0, latencyMs: Date.now() - started, autoSent: true,
            queryText: text, at
        });
        return;
    }

    /* 2. 投诉 / 招聘 / 合作：转人工 */
    const ho = eng.detectHandoff(text);
    if (ho.hit) {
        const reply = '我直接帮您转人工处理，请稍等，前台同事会尽快回复您。';
        await addMessage(thread.id, 'assistant', reply, 'handoff', { keyword: ho.keyword }, at);
        await updateThread(thread.id, {
            status: 'escalated', priority: 'P1', triage_stage: 'handoff',
            summary: short(text, 150), needs_followup: 1, is_night: night ? 1 : 0
        }, at);
        await logRun({
            threadId: thread.id, kind: 'handoff', ruleHit: true, ruleName: `转人工·${ho.keyword}`,
            modelCalls: 0, latencyMs: Date.now() - started, autoSent: true,
            queryText: text, at
        });
        return;
    }

    /* 3. 院内 FAQ：可自动则直接回复，否则生成建议稿 */
    const faqMatch = await faqSvc.match(text);
    if (faqMatch) {
        const f = faqMatch.faq;
        await db.query('UPDATE faq_kb SET hit_count = hit_count + 1 WHERE id = ?', [f.id]);
        if (Number(f.auto_reply) === 1 && st.auto_send_enabled === '1') {
            await addMessage(thread.id, 'assistant', f.answer, 'auto_faq', { faq_id: f.id }, at);
            await updateThread(thread.id, {
                status: 'done', priority: 'P3', auto_handled: 1, triage_stage: 'faq',
                summary: short(text, 150), draft_reply: null, needs_followup: 0,
                is_night: night ? 1 : 0
            }, at);
            await logRun({
                threadId: thread.id, kind: 'faq', ruleHit: true, ruleName: f.question,
                modelCalls: 0, latencyMs: Date.now() - started, autoSent: true,
                queryText: text, at
            });
        } else {
            const draft = f.answer;
            await addMessage(thread.id, 'assistant', draft, 'draft',
                { kind: 'faq', faq_id: f.id, sent: false }, at);
            await updateThread(thread.id, {
                status: 'pending', priority: 'P3', triage_stage: 'faq', draft_reply: draft,
                summary: short(text, 150), needs_followup: 1, is_night: night ? 1 : 0
            }, at);
            await logRun({
                threadId: thread.id, kind: 'faq', ruleHit: true, ruleName: f.question,
                modelCalls: 0, latencyMs: Date.now() - started, autoSent: false,
                queryText: text, at
            });
        }
        return;
    }

    /* 4. 症状咨询：槽位追问 → 分诊结论（作为建议稿）/ 夜间只收集 */
    const slots = eng.extractSlots(text, allSlots);
    slots._texts = priorTexts;
    const mergedAll = eng.mergedText(slots, priorTexts.join(' '));
    const missing = eng.missingSlots(slots, fullText);
    const [[askRow]] = await db.query(
        "SELECT COUNT(*) AS c FROM consult_message WHERE thread_id = ? AND action = 'ask'", [thread.id]);
    const askRounds = Number(askRow.c) || 0;

    const svc = eng.suggestService(fullText);
    const dept = eng.suggestDept(fullText, svc);
    const priority = eng.classifyPriority({ emergency: false, text: fullText, serviceType: svc, dept });
    const baseUpdate = {
        slots, priority, dept, service_type: svc,
        summary: thread.summary ? short(thread.summary, 150) : short(text, 150),
        is_night: night ? 1 : 0
    };

    // 首次没有任何规则命中：记一条"未命中知识库"的日志，供驾驶舱看高频问题
    if (askRounds === 0 && isFirstCustomerMessage) {
        await logRun({
            threadId: thread.id, kind: 'no_faq', ruleHit: false, ruleName: '未命中 FAQ',
            modelCalls: 0, latencyMs: Date.now() - started, autoSent: false,
            queryText: text, at
        });
    }

    if (missing.length && askRounds < 4) {
        const qs = missing.slice(0, 2).map(k => eng.SLOT_QUESTIONS[k]).filter(Boolean);
        const q = qs.join(' ');
        await addMessage(thread.id, 'assistant', q, 'ask', { missing }, at);
        await updateThread(thread.id, {
            ...baseUpdate, status: 'pending', triage_stage: 'collecting',
            draft_reply: null, needs_followup: night ? 1 : 0
        }, at);
        await logRun({
            threadId: thread.id, kind: 'ask', ruleHit: true, ruleName: '槽位追问',
            engine: 'slot-engine', modelCalls: 0, latencyMs: Date.now() - started,
            autoSent: true, at
        });
        return;
    }

    // 追问 4 轮仍不完整，或仍有缺项时，不再硬答，转人工确认
    if (missing.length) {
        const reply = '为了不耽误病情，我直接帮您转人工确认，前台同事会尽快回复您。';
        await addMessage(thread.id, 'assistant', reply, 'handoff', { reason: 'slot_incomplete' }, at);
        await updateThread(thread.id, {
            ...baseUpdate, status: 'escalated', priority: priority === 'P3' ? 'P2' : priority,
            triage_stage: 'handoff', draft_reply: null, needs_followup: 1
        }, at);
        await logRun({
            threadId: thread.id, kind: 'handoff', ruleHit: true, ruleName: '追问轮次上限转人工',
            modelCalls: 0, latencyMs: Date.now() - started, autoSent: true, at
        });
        return;
    }

    /* 夜间托管：只收集信息，不给分诊结论 */
    if (night) {
        const ack = '已收到您描述的情况，夜间已为您记录（夜间只做信息登记，不做分诊判断）。\n' +
            '明早前台会第一时间联系您并安排就诊；如果情况加重，比如抽搐、呼吸困难、尿不出、大量出血，请立即来院急诊（24 小时接诊）。';
        await addMessage(thread.id, 'assistant', ack, 'night_collect', { slots }, at);
        await updateThread(thread.id, {
            ...baseUpdate, status: 'pending', triage_stage: 'night_collected',
            draft_reply: null, needs_followup: 1
        }, at);
        await logRun({
            threadId: thread.id, kind: 'night_collect', ruleHit: true, ruleName: '夜间托管·只收集不结论',
            modelCalls: 0, latencyMs: Date.now() - started, autoSent: true, at
        });
        return;
    }

    /* 白天：生成分诊结论，默认只生成建议稿，等前台确认发送（人工在环） */
    let doctor = null;
    if (eng.DEPT_SPECIALTY[dept]) {
        const [[d]] = await db.query(
            'SELECT id, doc_name FROM doctor WHERE specialty LIKE ? ORDER BY id LIMIT 1',
            [`%${eng.DEPT_SPECIALTY[dept]}%`]);
        doctor = d || null;
    }
    slots._doctor_id = doctor ? doctor.id : null;
    slots._doctor_name = doctor ? doctor.doc_name : null;

    const petDesc = [slots.pet, slots.age].filter(Boolean).join(' ') || '宠物';
    const duration = slots.duration || '未说明';
    const appetite = slots.appetite || (slots.severe ? '精神食欲较差' : '未说明');
    const reply =
        `根据您描述的情况，建议挂『${dept}』，建议预约服务：${svc}${doctor ? `（推荐医生：${doctor.doc_name}）` : ''}。\n` +
        `已记录：${petDesc}，主要表现是${slots.symptom || '不适'}，持续 ${duration}，精神食欲：${appetite}。\n` +
        '到院后请先到一楼前台签到取号，如有检查报告或正在用的药请一并带上。\n' +
        '（本建议仅供参考，不能替代医生面诊；若出现抽搐、呼吸困难、尿不出、大量出血等情况，请立即来院急诊。）';

    await addMessage(thread.id, 'assistant', reply, 'draft', { sent: false, dept, service_type: svc }, at);
    await updateThread(thread.id, {
        ...baseUpdate, dept, service_type: svc, priority, status: 'pending',
        triage_stage: 'concluded', draft_reply: reply, needs_followup: 1
    }, at);
    await logRun({
        threadId: thread.id, kind: 'conclude', ruleHit: true, ruleName: `分诊结论·${dept}`,
        modelCalls: 0, latencyMs: Date.now() - started, autoSent: false, at
    });
}

/** 客户继续发消息（当前会话已有上下文） */
async function appendCustomerMessage(id, content, opts) {
    const text = String(content || '').trim();
    if (!text) throw new AppError('消息内容不能为空');
    if (text.length > 1000) throw new AppError('消息内容不能超过 1000 字');
    const thread = await getThreadRaw(id);
    if (thread.status === 'closed') throw new AppError('该会话已关闭，请新建会话');
    const at = opts && opts.at ? new Date(opts.at) : new Date();
    const st = opts && opts.settings ? opts.settings : await settingsSvc.getSettings();

    await addMessage(id, 'customer', text, 'customer', null, at);
    // 员工已处理过的会话，客户再发消息则重新进入待处理
    if (thread.status === 'done') {
        await updateThread(id, { status: 'pending', auto_handled: 0 }, at);
    }
    thread.status = 'pending';
    thread.slots = parseJson(thread.slots) || {};
    await handleIncoming(thread, text, { at, settings: st });
    return getThreadDetail(id);
}

/* ----------------------------- 员工操作 ----------------------------- */

async function staffReply(id, body) {
    const thread = await getThreadRaw(id);
    let content = String(body.content || '').trim();
    if (!content && body.send_draft && thread.draft_reply) content = thread.draft_reply;
    if (!content) throw new AppError('回复内容不能为空');
    if (content.length > 2000) throw new AppError('回复内容不能超过 2000 字');

    const at = new Date();
    await addMessage(id, 'staff', content, 'staff_sent', null, at);
    await updateThread(id, {
        status: 'done', draft_reply: null, needs_followup: 0,
        assigned_to: body.staff_name || null
    }, at);
    return getThreadDetail(id);
}

async function closeThread(id) {
    const thread = await getThreadRaw(id);
    await updateThread(id, { status: 'closed', needs_followup: 0 }, new Date());
    await addMessage(id, 'system', '前台已关闭该会话', 'system', null, new Date());
    return thread;
}

async function overrideThread(id, body) {
    const thread = await getThreadRaw(id);
    const patch = {};
    if (body.priority !== undefined) {
        const p = String(body.priority).toUpperCase();
        if (!PRIORITIES.includes(p)) throw new AppError('优先级只能是 P0 / P1 / P2 / P3');
        patch.priority = p;
    }
    if (body.service_type !== undefined && body.service_type !== '') {
        const s = String(body.service_type);
        if (!SERVICE_TYPES.includes(s)) throw new AppError('服务类型不在可选范围内');
        patch.service_type = s;
    }
    if (body.dept !== undefined && String(body.dept).trim() !== '') {
        patch.dept = String(body.dept).trim().slice(0, 30);
    }
    if (!Object.keys(patch).length) throw new AppError('没有需要修改的内容');
    const note = short(body.note || '', 180);
    await updateThread(id, patch, new Date());
    await addMessage(id, 'system',
        `前台改判：优先级 ${thread.priority} → ${patch.priority || thread.priority}，` +
        `科室 ${thread.dept || '-'} → ${patch.dept || thread.dept || '-'}` +
        (note ? `（${note}）` : ''), 'staff_edit', { ...patch, note }, new Date());

    // 回填最近一条分诊结论日志，用于计算改判率
    const [[last]] = await db.query(
        "SELECT id FROM ai_run_log WHERE thread_id = ? AND kind = 'conclude' ORDER BY id DESC LIMIT 1", [id]);
    if (last) {
        await db.query('UPDATE ai_run_log SET overridden = 1, override_note = ? WHERE id = ?', [note || null, last.id]);
    } else {
        await logRun({
            threadId: id, kind: 'override', ruleHit: true, ruleName: '人工改判', overridden: true,
            modelCalls: 0, latencyMs: 0, autoSent: false, at: new Date()
        });
        await db.query("UPDATE ai_run_log SET overridden = 1, override_note = ? WHERE thread_id = ? AND kind = 'override' ORDER BY id DESC LIMIT 1",
            [note || null, id]);
    }
    return getThreadDetail(id);
}

/* ----------------------------- 查询 ----------------------------- */

async function listThreads(query) {
    const q = query || {};
    const where = ['1=1'];
    const params = [];
    if (q.status && STATUS_LIST.includes(q.status)) { where.push('t.status = ?'); params.push(q.status); }
    if (q.channel) { where.push('t.channel = ?'); params.push(q.channel); }
    if (q.priority) { where.push('t.priority = ?'); params.push(q.priority); }
    if (q.night === '1') { where.push('t.needs_followup = 1 AND t.is_night = 1'); }
    if (q.auto === '1') { where.push('t.auto_handled = 1'); }
    if (q.q) {
        where.push('(t.contact_name LIKE ? OR t.phone LIKE ? OR t.pet_name LIKE ? OR t.summary LIKE ?)');
        const kw = `%${q.q}%`;
        params.push(kw, kw, kw, kw);
    }
    let sql = `
        SELECT t.*, (SELECT COUNT(*) FROM consult_message m WHERE m.thread_id = t.id) AS message_count,
               i.id AS intake_id, i.completeness AS intake_completeness
          FROM consult_thread t
     LEFT JOIN intake_form i ON i.thread_id = t.id
         WHERE ${where.join(' AND ')}
      ORDER BY FIELD(t.status,'escalated','pending','done','closed'),
               FIELD(t.priority,'P0','P1','P2','P3'), t.last_message_at DESC, t.id DESC
         LIMIT 300`;
    const [rows] = await db.query(sql, params);

    const [[c]] = await db.query(`
        SELECT COUNT(*) AS total,
               SUM(status = 'pending') AS pending,
               SUM(status = 'escalated') AS escalated,
               SUM(status = 'done') AS done,
               SUM(status = 'closed') AS closed,
               SUM(status = 'done' AND auto_handled = 1) AS auto_done,
               SUM(needs_followup = 1 AND is_night = 1 AND status IN ('pending','escalated')) AS night_pending,
               SUM(priority = 'P0' AND status <> 'closed') AS p0_active
          FROM consult_thread`);
    return {
        rows, counts: {
            total: Number(c.total) || 0, pending: Number(c.pending) || 0,
            escalated: Number(c.escalated) || 0, done: Number(c.done) || 0,
            closed: Number(c.closed) || 0, auto_done: Number(c.auto_done) || 0,
            night_pending: Number(c.night_pending) || 0, p0_active: Number(c.p0_active) || 0
        }
    };
}

async function getThreadDetail(id) {
    const thread = await getThreadRaw(id);
    const [messages] = await db.query(
        'SELECT id, thread_id, role, content, action, meta, created_at FROM consult_message WHERE thread_id = ? ORDER BY id ASC', [id]);
    messages.forEach(m => { m.meta = parseJson(m.meta); });

    let owner = null, pets = [], treatments = [], appointments = [];
    if (thread.owner_id) {
        [[owner]] = await db.query('SELECT id, name, phone, address, create_time FROM owner WHERE id = ?', [thread.owner_id]);
        if (owner) {
            [pets] = await db.query(
                'SELECT id, pet_name, pet_type, breed, age, weight FROM pet WHERE owner_id = ? ORDER BY id', [thread.owner_id]);
            [treatments] = await db.query(
                `SELECT t.treat_time, t.diagnose, t.med_used, t.total_fee, p.pet_name, d.doc_name
                   FROM treatment t JOIN pet p ON p.id = t.pet_id
              LEFT JOIN doctor d ON d.id = t.doc_id
                  WHERE p.owner_id = ? ORDER BY t.treat_time DESC LIMIT 3`, [thread.owner_id]);
            [appointments] = await db.query(
                `SELECT a.id, a.appoint_time, a.service_type, a.status, p.pet_name, d.doc_name
                   FROM appointment a JOIN pet p ON p.id = a.pet_id
              LEFT JOIN doctor d ON d.id = a.doc_id
                  WHERE p.owner_id = ? AND a.status <> '已取消'
               ORDER BY a.appoint_time DESC LIMIT 3`, [thread.owner_id]);
        }
    }
    let intakeForm = null;
    const [[byThread]] = await db.query('SELECT * FROM intake_form WHERE thread_id = ? ORDER BY id DESC LIMIT 1', [id]);
    if (byThread) { byThread.data = parseJson(byThread.data) || {}; intakeForm = byThread; }

    const [[logRow]] = await db.query(
        'SELECT COUNT(*) AS runs, COALESCE(SUM(model_calls),0) AS calls FROM ai_run_log WHERE thread_id = ?', [id]);
    const [[ovRow]] = await db.query(
        "SELECT COUNT(*) AS c FROM ai_run_log WHERE thread_id = ? AND overridden = 1", [id]);

    return {
        thread, messages,
        profile: owner ? {
            owner, pets, treatments, appointments,
            totalVisits: treatments.length ? undefined : 0,
            isOld: treatments.length > 0
        } : null,
        intake: intakeForm,
        stats: { runs: Number(logRow.runs) || 0, modelCalls: Number(logRow.calls) || 0, overridden: Number(ovRow.c) > 0 }
    };
}

module.exports = {
    CHANNELS, STATUS_LIST, PRIORITIES, SERVICE_TYPES,
    fmtLocal, parseJson, normPhone, short,
    createThread, appendCustomerMessage, staffReply, closeThread, overrideThread,
    listThreads, getThreadDetail, getThreadRaw, addMessage, updateThread, logRun
};
