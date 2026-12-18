/**
 * B 端院内工作台验收测试。
 *
 * 覆盖：
 *   1. 员工/主人权限边界（工作台接口、AI 快照收紧）
 *   2. 急症红旗规则（0 次模型调用、P0、历史抽搐不误判）、投诉转人工
 *   3. FAQ 自动回复 vs 仅生成建议稿（人工确认后发送）
 *   4. 槽位追问 → 分诊结论；追问 4 轮仍不完整转人工
 *   5. 人工改判回填改判率；会话关闭；会话转预约工单（重复转换 409）
 *   6. 预约工单中心：幂等、冲突检测（同宠物/非营业时间）、确认生成预约、状态机、爽约原因、渠道导入
 *   7. 预检单：字段校验、红旗与完整度、H5 一次性链接（公开读写、手机号脱敏、越权字段不返回）
 *   8. 夜间托管只收集不结论 + 晨报
 *   9. 驾驶舱统计与叫号优先级
 *  10. 设置与 FAQ 管理
 *
 * 运行：npm run test:workbench（需要后端和 MySQL 在跑）
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../config/db');
const consultSvc = require('../services/consult');

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const suffix = Date.now().toString().slice(-7);
const testPhone = '139' + String(Date.now()).slice(-8);   // 未建档的手机号，避免误匹配真实主人
let pass = 0, fail = 0;
const fails = [];

function check(name, ok, detail) {
    if (ok) { pass++; console.log('  ✅ ' + name); }
    else { fail++; fails.push(name + '  →  ' + (detail || '')); console.log('  ❌ ' + name + '  →  ' + (detail || '')); }
}

async function req(method, path, { body, token } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const r = await fetch(BASE + path, {
        method, headers,
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    let data = null;
    const text = await r.text();
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = { raw: text.slice(0, 200) }; }
    return { status: r.status, data };
}

const track = {
    threads: [], orders: [], appointments: [], intakes: [], faqs: [],
    queue: []
};

async function login(username) {
    const r = await req('POST', '/api/login', { body: { username, password: '123456' } });
    return r.data && r.data.token;
}

function createThread(token, body) {
    return req('POST', '/api/consult', { token, body });
}

(async () => {
    let admin, front, doctor, ownerToken, origNight = null;

    try {
        console.log('\n=== 1. 登录与权限边界 ===');
        admin = await login('admin');
        // 用例按真实时钟造会话：先把夜间托管关掉，避免测试恰好跑在 21:00–09:00 时白天路径全被判成夜间；夜间用例前再打开、末尾恢复
        const origSt = await req('GET', '/api/settings', { token: admin });
        origNight = (origSt.data && origSt.data.settings) || null;
        await req('PUT', '/api/settings', { token: admin, body: { night_enabled: '0' } });
        front = await login('front1');
        doctor = await login('doctor1');
        const pharm = await login('pharm1');
        check('四类员工账号可登录', !!(admin && front && doctor && pharm));

        const sc = await req('POST', '/api/portal/send-code', { body: { phone: '13801234567' } });
        const ol = await req('POST', '/api/portal/login', { body: { phone: '13801234567', code: sc.data && sc.data.code } });
        ownerToken = ol.data && ol.data.token;
        check('主人登录成功（用于越权校验）', !!ownerToken, JSON.stringify(ol.data).slice(0, 100));

        check('未登录访问 /api/consult 返回 401', (await req('GET', '/api/consult')).status === 401);
        check('未登录访问 /api/workbench/overview 返回 401', (await req('GET', '/api/workbench/overview')).status === 401);
        check('主人访问咨询工作台被拒 403', (await req('GET', '/api/consult', { token: ownerToken })).status === 403);
        check('主人访问驾驶舱统计被拒 403', (await req('GET', '/api/workbench/overview', { token: ownerToken })).status === 403);
        check('主人访问 /api/ai/snapshot 被拒 403', (await req('GET', '/api/ai/snapshot', { token: ownerToken })).status === 403);
        check('主人访问 /api/ai/health 被拒 403', (await req('GET', '/api/ai/health', { token: ownerToken })).status === 403);
        check('主人访问预约工单被拒 403', (await req('GET', '/api/workorders', { token: ownerToken })).status === 403);
        check('医生不能访问预约工单 403', (await req('GET', '/api/workorders', { token: doctor })).status === 403);
        check('医生不能访问规则设置 403', (await req('GET', '/api/settings', { token: doctor })).status === 403);
        check('医生能看驾驶舱统计 200', (await req('GET', '/api/workbench/overview', { token: doctor })).status === 200);
        check('医生能看咨询工作台 200', (await req('GET', '/api/consult', { token: doctor })).status === 200);
        check('医生能看预检单 200', (await req('GET', '/api/intake', { token: doctor })).status === 200);
        check('药房不能访问咨询工作台 403', (await req('GET', '/api/consult', { token: pharm })).status === 403);

        const st = await req('GET', '/api/settings', { token: front });
        check('前台可读设置与规则说明',
            st.status === 200 && Array.isArray(st.data.faqs) && (st.data.rules.emergency || []).length >= 6,
            JSON.stringify(st.data).slice(0, 120));

        console.log('\n=== 2. 急症红旗与转人工（规则保底，0 次模型调用）===');
        const em = await createThread(admin, {
            channel: '微信', contact_name: '测试急症' + suffix, phone: '', pet_name: '尿闭测试猫',
            message: '我家猫一直蹲猫砂盆尿不出来，叫得很惨'
        });
        track.threads.push(em.data && em.data.thread && em.data.thread.id);
        const et = em.data && em.data.thread;
        check('急症会话创建成功', em.status === 201 && et && et.status === 'escalated', JSON.stringify(em.data).slice(0, 160));
        check('急症优先级为 P0 且标记 is_emergency',
            et && et.priority === 'P0' && Number(et.is_emergency) === 1, JSON.stringify(et));
        check('急症分诊阶段 emergency、科室急诊',
            et && et.triage_stage === 'emergency' && et.dept === '急诊', JSON.stringify({ s: et && et.triage_stage, d: et && et.dept }));
        const emMsg = (em.data.messages || []).find(m => m.action === 'emergency');
        check('返回固定急诊话术（含“不能等”）', !!(emMsg && /不能等/.test(emMsg.content)), JSON.stringify(emMsg && emMsg.content).slice(0, 80));
        check('急症规则 0 次模型调用',
            em.data.stats && em.data.stats.modelCalls === 0 && em.data.stats.runs >= 1, JSON.stringify(em.data.stats));

        const hist = await createThread(admin, {
            channel: '微信', contact_name: '测试历史' + suffix, phone: '',
            message: '我家狗狗以前抽搐过，现在完全正常，想问问体检多少钱'
        });
        track.threads.push(hist.data && hist.data.thread && hist.data.thread.id);
        const ht = hist.data && hist.data.thread;
        check('“以前抽搐、现在正常”不误判急症',
            ht && Number(ht.is_emergency) === 0 && ht.priority !== 'P0' && ht.triage_stage !== 'emergency',
            JSON.stringify({ p: ht && ht.priority, st: ht && ht.triage_stage }));

        const hf = await createThread(admin, {
            channel: '电话', contact_name: '测试投诉' + suffix, phone: '',
            message: '我要投诉你们，找你们院长'
        });
        track.threads.push(hf.data && hf.data.thread && hf.data.thread.id);
        const hft = hf.data && hf.data.thread;
        check('投诉转人工：escalated / P1 / handoff',
            hft && hft.status === 'escalated' && hft.priority === 'P1' && hft.triage_stage === 'handoff',
            JSON.stringify({ s: hft && hft.status, p: hft && hft.priority, st: hft && hft.triage_stage }));
        check('转人工话术明确告知已转人工',
            (hf.data.messages || []).some(m => m.action === 'handoff' && /转人工/.test(m.content)));

        console.log('\n=== 3. FAQ 自动发送与建议稿（人工在环）===');
        const faqAuto = await createThread(admin, {
            channel: '微信', contact_name: '测试FAQ' + suffix, phone: '',
            message: '你们几点开门？周末营业吗'
        });
        track.threads.push(faqAuto.data && faqAuto.data.thread && faqAuto.data.thread.id);
        const fat = faqAuto.data && faqAuto.data.thread;
        check('FAQ 自动发送：done / auto_handled / P3',
            fat && fat.status === 'done' && Number(fat.auto_handled) === 1 && fat.priority === 'P3',
            JSON.stringify({ s: fat && fat.status, a: fat && fat.auto_handled, p: fat && fat.priority }));
        check('FAQ 自动回复内容来自知识库（含 09:00）',
            (faqAuto.data.messages || []).some(m => m.action === 'auto_faq' && /09:00/.test(m.content)));
        check('FAQ 命中 0 次模型调用', faqAuto.data.stats && faqAuto.data.stats.modelCalls === 0, JSON.stringify(faqAuto.data.stats));

        const draftFaq = await req('POST', '/api/settings/faq', {
            token: admin,
            body: {
                category: '测试分类', question: '测试优惠券怎么使用？' + suffix,
                keywords: '测试优惠码' + suffix, answer: '测试回答：到前台出示优惠券即可。',
                auto_reply: false, enabled: true
            }
        });
        const draftFaqId = draftFaq.data && draftFaq.data.id;
        if (draftFaqId) track.faqs.push(draftFaqId);
        check('新增“仅建议稿”FAQ 成功', draftFaq.status === 201 && !!draftFaqId, JSON.stringify(draftFaq.data).slice(0, 100));

        const draftThread = await createThread(admin, {
            channel: '微信', contact_name: '测试草稿' + suffix, phone: '',
            message: '请问测试优惠码' + suffix + '怎么用'
        });
        track.threads.push(draftThread.data && draftThread.data.thread && draftThread.data.thread.id);
        const dt = draftThread.data && draftThread.data.thread;
        check('仅建议稿 FAQ：pending / faq / 有 draft_reply',
            dt && dt.status === 'pending' && dt.triage_stage === 'faq' && /测试回答/.test(dt.draft_reply || ''),
            JSON.stringify({ s: dt && dt.status, st: dt && dt.triage_stage, d: dt && dt.draft_reply }));
        check('建议稿消息 meta.sent=false，未自动外发',
            (draftThread.data.messages || []).some(m => m.action === 'draft' && m.meta && m.meta.sent === false));

        const sendDraft = await req('POST', `/api/consult/${dt.id}/reply`, { token: front, body: { send_draft: true } });
        const sdt = sendDraft.data && sendDraft.data.thread;
        check('员工确认发送建议稿后会话完成，draft 清空',
            sendDraft.status === 200 && sdt && sdt.status === 'done' && !sdt.draft_reply,
            JSON.stringify({ s: sdt && sdt.status, d: sdt && sdt.draft_reply }));
        check('已发送记录为 staff_sent 消息',
            (sendDraft.data.messages || []).some(m => m.action === 'staff_sent' && /测试回答/.test(m.content)));

        console.log('\n=== 4. 槽位追问 → 分诊结论；4 轮用尽转人工 ===');
        const slot = await createThread(admin, {
            channel: '电话', contact_name: '测试追问' + suffix, phone: '',
            message: '我家狗狗吐了'
        });
        track.threads.push(slot.data && slot.data.thread && slot.data.thread.id);
        const st1 = slot.data && slot.data.thread;
        check('首轮缺槽位：pending / collecting，先追问',
            st1 && st1.status === 'pending' && st1.triage_stage === 'collecting',
            JSON.stringify({ s: st1 && st1.status, st: st1 && st1.triage_stage }));
        check('追问消息只问缺少的槽位（持续时间/食欲），不给结论',
            (slot.data.messages || []).some(m => m.action === 'ask' && /持续多久/.test(m.content) && !/建议挂/.test(m.content)));
        check('追问阶段没有草稿结论', !st1.draft_reply);

        const slot2 = await req('POST', `/api/consult/${st1.id}/messages`, {
            token: front, body: { content: '昨天开始的，精神还行' }
        });
        const st2 = slot2.data && slot2.data.thread;
        check('补全槽位后生成分诊结论草稿：concluded / 内科',
            slot2.status === 200 && st2 && st2.triage_stage === 'concluded' && st2.dept === '内科',
            JSON.stringify({ st: st2 && st2.triage_stage, d: st2 && st2.dept }));
        check('结论为建议稿（含“建议挂『内科』”，meta.sent=false）',
            /建议挂『内科』/.test(st2.draft_reply || '') &&
            (slot2.data.messages || []).some(m => m.action === 'draft' && m.meta && m.meta.sent === false),
            JSON.stringify(st2 && st2.draft_reply).slice(0, 100));
        check('槽位与结论全程 0 次模型调用',
            slot2.data.stats && slot2.data.stats.modelCalls === 0, JSON.stringify(slot2.data.stats));

        const loop = await createThread(admin, {
            channel: '微信', contact_name: '测试轮次' + suffix, phone: '',
            message: '它不舒服'
        });
        track.threads.push(loop.data && loop.data.thread && loop.data.thread.id);
        let loopId = loop.data.thread.id;
        for (const t of ['还是老样子', '没什么变化', '说不上来', '怎么办']) {
            await req('POST', `/api/consult/${loopId}/messages`, { token: front, body: { content: t } });
        }
        const loopDone = await req('GET', `/api/consult/${loopId}`, { token: front });
        const lt = loopDone.data && loopDone.data.thread;
        const askCount = (loopDone.data.messages || []).filter(m => m.action === 'ask').length;
        check('4 轮追问后仍不完整 → 转人工（不再硬答）',
            lt && lt.status === 'escalated' && lt.triage_stage === 'handoff' &&
            (loopDone.data.messages || []).some(m => m.action === 'handoff' && /转人工/.test(m.content)),
            JSON.stringify({ s: lt && lt.status, st: lt && lt.triage_stage, askCount }));
        check('追问轮次不超过 4 轮', askCount === 4, 'ask=' + askCount);

        console.log('\n=== 5. 人工改判 / 关闭 / 转预约工单 ===');
        const ov = await req('POST', `/api/consult/${st2.id}/override`, {
            token: front, body: { priority: 'P1', dept: '外科', service_type: '手术', note: '医生看过建议优先' }
        });
        const ot = ov.data && ov.data.thread;
        check('人工改判成功并记录 staff_edit',
            ov.status === 200 && ot && ot.priority === 'P1' && ot.dept === '外科' &&
            (ov.data.messages || []).some(m => m.action === 'staff_edit'),
            JSON.stringify({ p: ot && ot.priority, d: ot && ot.dept }));
        check('改判回填到 ai_run_log（stats.overridden=true）',
            ov.data.stats && ov.data.stats.overridden === true, JSON.stringify(ov.data.stats));
        const ovBad = await req('POST', `/api/consult/${st2.id}/override`, { token: front, body: { priority: 'P9' } });
        check('非法优先级改判被拒 400', ovBad.status === 400 && /P0/.test(ovBad.data.error || ''), JSON.stringify(ovBad.data));

        const docs = await req('GET', '/api/doctors', { token: admin });
        const doctorId = docs.data && docs.data.rows && docs.data.rows[0] && docs.data.rows[0].id;
        const conv = await req('POST', `/api/consult/${st2.id}/convert`, {
            token: front,
            body: { service_type: '挂号', dept: '内科', appoint_time: '2027-02-01 10:00', doctor_id: doctorId, note: '测试转工单' }
        });
        const order = conv.data && conv.data.order;
        if (order) track.orders.push(order.id);
        if (conv.data && conv.data.intake) track.intakes.push(conv.data.intake.id);
        check('会话转预约工单成功，工单号形如 WOyyyymmdd-NNN',
            conv.status === 201 && order && /^WO\d{8}-\d{3}$/.test(order.order_no || ''),
            JSON.stringify(conv.data).slice(0, 140));
        check('转工单同步生成预检单并回填会话',
            conv.data && conv.data.intake && conv.data.intake.token &&
            conv.data.detail.thread.triage_stage === 'converted' && conv.data.detail.thread.status === 'done',
            JSON.stringify({ intake: conv.data && conv.data.intake && conv.data.intake.id }));
        const convAgain = await req('POST', `/api/consult/${st2.id}/convert`, { token: front, body: {} });
        check('同一会话重复转工单被拒 409', convAgain.status === 409, JSON.stringify(convAgain.data));

        const closeHf = await req('POST', `/api/consult/${hft.id}/close`, { token: front, body: {} });
        const closedDetail = await req('GET', `/api/consult/${hft.id}`, { token: front });
        check('关闭会话成功', closeHf.status === 200 && closedDetail.data.thread.status === 'closed', JSON.stringify(closeHf.data));
        const convClosed = await req('POST', `/api/consult/${hft.id}/convert`, { token: front, body: {} });
        check('已关闭会话不能再转工单 409', convClosed.status === 409, JSON.stringify(convClosed.data));

        console.log('\n=== 6. 预约工单中心 ===');
        const woList = await req('GET', '/api/workorders', { token: admin });
        check('工单列表返回 rows 与 counts',
            woList.status === 200 && Array.isArray(woList.data.rows) && woList.data.counts &&
            typeof woList.data.counts.pending_confirm === 'number' && typeof woList.data.counts.no_show_rate === 'number',
            JSON.stringify(woList.data && woList.data.counts));
        const meta = await req('GET', '/api/workorders/meta', { token: front });
        check('工单元数据含 6 渠道 / 7 状态',
            meta.status === 200 && meta.data.channels.length === 6 && meta.data.statuses.length === 7);

        const firstBody = {
            channel: '美团', channel_ref: 'MT' + suffix, contact_name: '测试工单' + suffix,
            phone: '13801234567', pet_name: '阿狸', service_type: '挂号', appoint_time: '2027-01-15 10:00'
        };
        const wo1 = await req('POST', '/api/workorders', { token: front, body: firstBody });
        const w1 = wo1.data && wo1.data.order;
        if (w1) track.orders.push(w1.id);
        check('新建工单成功并匹配到档案与宠物',
            wo1.status === 201 && w1 && w1.owner_id && w1.pet_id && w1.status === '待确认',
            JSON.stringify({ o: w1 && w1.owner_id, p: w1 && w1.pet_id, c: w1 && w1.conflict_flag }));
        check('新建工单自动生成预检单',
            !!(wo1.data && wo1.data.order && wo1.data.order.intake_form_id));
        const woDup = await req('POST', '/api/workorders', { token: front, body: firstBody });
        check('同一渠道+外部单号重复提交：幂等跳过',
            woDup.status === 200 && woDup.data.skipped === true && woDup.data.existingId === (w1 && w1.id),
            JSON.stringify(woDup.data));

        const woConflict = await req('POST', '/api/workorders', {
            token: front,
            body: {
                channel: '美团', channel_ref: 'MT2' + suffix, contact_name: '测试冲突' + suffix,
                phone: '13801234567', pet_name: '阿狸', service_type: '挂号', appoint_time: '2027-01-15 10:15'
            }
        });
        const w2 = woConflict.data && woConflict.data.order;
        if (w2) track.orders.push(w2.id);
        check('同宠物 30 分钟内重复 → 冲突标记',
            woConflict.status === 201 && Number(w2.conflict_flag) === 1 && /同一宠物/.test(w2.conflict_note || ''),
            JSON.stringify(w2 && w2.conflict_note));

        const woNight = await req('POST', '/api/workorders', {
            token: front,
            body: {
                channel: '电话', channel_ref: 'TEL' + suffix, contact_name: '测试夜间' + suffix,
                phone: '13801234567', pet_name: '阿狸', service_type: '挂号', appoint_time: '2027-01-15 23:30'
            }
        });
        const w3 = woNight.data && woNight.data.order;
        if (w3) track.orders.push(w3.id);
        check('非营业时间（23:30）→ 冲突标记',
            woNight.status === 201 && Number(w3.conflict_flag) === 1 && /营业时间/.test(w3.conflict_note || ''),
            JSON.stringify(w3 && w3.conflict_note));

        const woUnknown = await req('POST', '/api/workorders', {
            token: front,
            body: {
                channel: '电话', channel_ref: 'TEL2' + suffix, contact_name: '陌生客户' + suffix,
                phone: '13900009999', pet_name: '旺财', service_type: '挂号', appoint_time: '2027-01-15 12:00'
            }
        });
        const w4 = woUnknown.data && woUnknown.data.order;
        if (w4) track.orders.push(w4.id);
        check('陌生手机号未匹配档案：pet_id 为空', woUnknown.status === 201 && !w4.pet_id);
        const w4Confirm = await req('POST', `/api/workorders/${w4.id}/confirm`, { token: front });
        check('未匹配宠物档案的工单不能确认 400',
            w4Confirm.status === 400 && /档案|宠物/.test(w4Confirm.data.error || ''), JSON.stringify(w4Confirm.data));

        const confirm1 = await req('POST', `/api/workorders/${w1.id}/confirm`, { token: front });
        const apptId = confirm1.data && confirm1.data.appointment_id;
        if (apptId) track.appointments.push(apptId);
        check('确认工单生成待就诊预约', confirm1.status === 200 && !!apptId, JSON.stringify(confirm1.data));
        const apptList = await req('GET', '/api/appointments?pageSize=0', { token: admin });
        const apptRow = (apptList.data.rows || []).find(a => a.id === apptId);
        check('生成的预约状态为待就诊、服务类型正确',
            !!(apptRow && apptRow.status === '待就诊' && apptRow.service_type === '挂号'),
            JSON.stringify(apptRow));
        const orderAfterConfirm = await req('GET', `/api/workorders/${w1.id}`, { token: admin });
        check('工单确认后状态为已确认并带预检单 token',
            orderAfterConfirm.data.order.status === '已确认' && !!orderAfterConfirm.data.intake &&
            !!(await req('GET', `/api/workorders/${w1.id}`, { token: admin })).data.order.intake_token);

        const badTrans = await req('PATCH', `/api/workorders/${w1.id}/status`, { token: front, body: { status: '就诊中' } });
        check('状态机拦住跨级流转（已确认 → 就诊中）409', badTrans.status === 409, JSON.stringify(badTrans.data));
        const toArrived = await req('PATCH', `/api/workorders/${w1.id}/status`, { token: front, body: { status: '已到院' } });
        const toConsult = await req('PATCH', `/api/workorders/${w1.id}/status`, { token: front, body: { status: '就诊中' } });
        const toDone = await req('PATCH', `/api/workorders/${w1.id}/status`, { token: front, body: { status: '已完成' } });
        const orderDone = await req('GET', `/api/workorders/${w1.id}`, { token: admin });
        const apptDone = (await req('GET', '/api/appointments?pageSize=0', { token: admin })).data.rows.find(a => a.id === apptId);
        check('工单流转 已到院 → 就诊中 → 已完成',
            toArrived.status === 200 && toConsult.status === 200 && toDone.status === 200 &&
            orderDone.data.order.status === '已完成', JSON.stringify({ a: toArrived.status, c: toConsult.status, d: toDone.status }));
        check('工单完成同步预约置为已完成', apptDone && apptDone.status === '已完成', JSON.stringify(apptDone && apptDone.status));

        const woNs = await req('POST', '/api/workorders', {
            token: front,
            body: {
                channel: '微信', channel_ref: 'WXNS' + suffix, contact_name: '测试爽约' + suffix,
                phone: '13801234567', pet_name: '阿狸', service_type: '疫苗', appoint_time: '2027-01-16 10:00'
            }
        });
        const wNs = woNs.data && woNs.data.order;
        if (wNs) track.orders.push(wNs.id);
        const nsConfirm = await req('POST', `/api/workorders/${wNs.id}/confirm`, { token: front });
        const nsAppt = nsConfirm.data && nsConfirm.data.appointment_id;
        if (nsAppt) track.appointments.push(nsAppt);
        const nsPatch = await req('PATCH', `/api/workorders/${wNs.id}/status`, {
            token: front, body: { status: '爽约', no_show_reason: '主人临时有事' }
        });
        const nsGet = await req('GET', `/api/workorders/${wNs.id}`, { token: admin });
        check('爽约记录原因，关联预约同步已取消',
            nsPatch.status === 200 && nsGet.data.order.status === '爽约' &&
            nsGet.data.order.no_show_reason === '主人临时有事',
            JSON.stringify({ s: nsGet.data.order.status, r: nsGet.data.order.no_show_reason }));
        const nsApptRow = (await req('GET', '/api/appointments?pageSize=0', { token: admin })).data.rows.find(a => a.id === nsAppt);
        check('爽约后预约状态为已取消', nsApptRow && nsApptRow.status === '已取消', JSON.stringify(nsApptRow && nsApptRow.status));

        const imp = await req('POST', '/api/workorders/import', {
            token: front,
            body: {
                text: [
                    '渠道,外部单号,主人,手机号,宠物,服务类型,预约时间,备注',
                    `抖音,DY${suffix},测试导入,13801234567,阿狸,挂号,2027-01-17 10:00,第一行`,
                    `抖音,DY${suffix},测试导入,13801234567,阿狸,挂号,2027-01-17 10:00,重复行`,
                    '只有一列'
                ].join('\n')
            }
        });
        const impOkRow = (imp.data && imp.data.rows || []).find(r => r.ok);
        if (impOkRow) track.orders.push(impOkRow.id);
        check('批量导入：跳表头、幂等去重、坏行给中文原因',
            imp.status === 200 && imp.data.total === 3 && imp.data.created === 1 && imp.data.skipped === 1 &&
            imp.data.errors.length === 1 && /列数不足/.test(imp.data.errors[0].msg),
            JSON.stringify(imp.data).slice(0, 200));
        const impDup = await req('POST', '/api/workorders/import', {
            token: front,
            body: { text: `抖音,DY${suffix},测试导入,13801234567,阿狸,挂号,2027-01-17 10:00,再次` }
        });
        check('再次导入同一外部单号全部跳过',
            impDup.status === 200 && impDup.data.created === 0 && impDup.data.skipped === 1,
            JSON.stringify(impDup.data));

        console.log('\n=== 7. 预检单与 H5 一次性链接 ===');
        const fields = await req('GET', '/api/intake/fields', { token: doctor });
        check('预检字段与必填项可读', fields.status === 200 && fields.data.fields.length === 9 && fields.data.required.length === 7,
            JSON.stringify({ f: fields.data.fields && fields.data.fields.length, r: fields.data.required && fields.data.required.length }));

        const dayThread = await createThread(admin, {
            channel: '微信', contact_name: '测试预检' + suffix, phone: '13801234567',
            message: '我家猫咪吐了两天，精神还行'
        });
        track.threads.push(dayThread.data && dayThread.data.thread && dayThread.data.thread.id);
        const dayTid = dayThread.data.thread.id;
        const fromThread = await req('POST', `/api/intake/from-thread/${dayTid}`, { token: front, body: {} });
        const form0 = fromThread.data && fromThread.data.form;
        if (form0) track.intakes.push(form0.id);
        check('从咨询会话生成预检单（缺项状态为待补全）',
            fromThread.status === 201 && form0 && form0.token && form0.token.length === 24 &&
            form0.status === '待补全' && form0.missing_fields.length > 0,
            JSON.stringify({ c: form0 && form0.completeness, m: form0 && form0.missing_fields }));

        const putForm = await req('PUT', `/api/intake/${form0.id}`, {
            token: front,
            body: {
                data: {
                    vaccinated: '已打齐', travel: '否', vomiting: '无', diarrhea: '正常',
                    appetite: '正常', duration: '无不适', redflags: ['无', '抽搐']
                }
            }
        });
        const form1 = putForm.data && putForm.data.form;
        check('补全预检单后完整度 100%、状态已完整',
            putForm.status === 200 && form1 && form1.completeness === 100 && form1.status === '已完整' &&
            form1.missing_fields.length === 0, JSON.stringify({ c: form1 && form1.completeness, s: form1 && form1.status }));
        check('红旗多选互斥“无”且标记红旗警告',
            form1 && Array.isArray(form1.data.redflags) && form1.data.redflags.length === 1 &&
            form1.data.redflags[0] === '抽搐' && Number(form1.flagged) === 1 && /抽搐/.test(form1.flag_note || ''),
            JSON.stringify({ rf: form1 && form1.data.redflags, fl: form1 && form1.flag_note }));
        const putBad = await req('PUT', `/api/intake/${form0.id}`, { token: front, body: { data: { vaccinated: '乱填的' } } });
        check('预检单非法选项被拒绝 400', putBad.status === 400 && /选项/.test(putBad.data.error || ''), JSON.stringify(putBad.data));

        const h5 = await req('GET', `/api/intake-h5/${form0.token}`);
        check('H5 预检链接无需登录可读', h5.status === 200 && h5.data.token === form0.token && !!h5.data.clinic_name,
            JSON.stringify(h5.data).slice(0, 100));
        check('H5 只返回必要字段：手机号脱敏、无内部 ID',
            /\*{4}/.test(h5.data.phone_masked || '') &&
            h5.data.owner_id === undefined && h5.data.pet_id === undefined && h5.data.phone === undefined,
            JSON.stringify({ pm: h5.data.phone_masked, keys: Object.keys(h5.data) }));
        const h5Bad = await req('GET', '/api/intake-h5/not-a-real-token-000');
        check('无效 H5 token 返回 404 中文提示', h5Bad.status === 404 && /无效/.test(h5Bad.data.error || ''), JSON.stringify(h5Bad.data));

        const h5Put = await req('PUT', `/api/intake-h5/${form0.token}`, {
            body: {
                data: {
                    vaccinated: '未打齐', travel: '是', vomiting: '多次', diarrhea: '带血',
                    appetite: '不吃不喝', duration: '3 天以上', redflags: ['无']
                }
            }
        });
        check('主人在 H5 提交后：完整度 100、红旗包含便血与不吃不喝',
            h5Put.status === 200 && h5Put.data.completeness === 100 && h5Put.data.flagged === true &&
            /便血\/带血/.test(h5Put.data.flag_note || '') && /不吃不喝/.test(h5Put.data.flag_note || ''),
            JSON.stringify({ c: h5Put.data.completeness, f: h5Put.data.flag_note }));
        const h5Again = await req('GET', `/api/intake-h5/${form0.token}`);
        check('H5 再次打开能回显已提交内容',
            h5Again.data.data.vaccinated === '未打齐' && h5Again.data.data.vaccinated !== '乱填的');

        const formList = await req('GET', '/api/intake?status=已完整', { token: doctor });
        check('预检单列表按状态筛选且带汇总',
            formList.status === 200 && formList.data.rows.every(r => r.status === '已完整') &&
            typeof formList.data.counts.avg_completeness === 'number', JSON.stringify(formList.data && formList.data.counts));

        console.log('\n=== 8. 夜间托管只收集不结论 + 晨报 ===');
        await req('PUT', '/api/settings', { token: admin, body: { night_enabled: '1', night_start: '21:00', night_end: '09:00' } });
        const nightAt1 = new Date(2026, 11, 25, 23, 30, 0);
        const nightDetail = await consultSvc.createThread({
            channel: '微信', contact_name: '夜间测试' + suffix, phone: '',
            message: '我家猫咪吐了两天，精神还行'
        }, { at: nightAt1 });
        track.threads.push(nightDetail.thread.id);
        const nt = nightDetail.thread;
        check('夜间症状咨询：is_night=1 / pending / night_collected',
            Number(nt.is_night) === 1 && nt.status === 'pending' && nt.triage_stage === 'night_collected',
            JSON.stringify({ n: nt.is_night, s: nt.status, st: nt.triage_stage }));
        check('夜间只收集信息，不给分诊结论（无 draft_reply）',
            !nt.draft_reply &&
            nightDetail.messages.some(m => m.action === 'night_collect' && /只做信息登记/.test(m.content)),
            JSON.stringify(nt.draft_reply));
        const nightEmAt = new Date(2026, 11, 25, 22, 0, 0);
        const nightEm = await consultSvc.createThread({
            channel: '电话', contact_name: '夜间急症' + suffix, phone: '',
            message: '我家猫尿不出来，一直蹲猫砂盆'
        }, { at: nightEmAt });
        track.threads.push(nightEm.thread.id);
        check('夜间急症仍立即升级 P0（急诊 24 小时）',
            Number(nightEm.thread.is_night) === 1 && nightEm.thread.status === 'escalated' &&
            nightEm.thread.priority === 'P0' && nightEm.thread.triage_stage === 'emergency',
            JSON.stringify({ s: nightEm.thread.status, p: nightEm.thread.priority }));

        const mr = await req('GET', '/api/workbench/morning-report?date=2026-12-26', { token: front });
        const mrIds = (mr.data && mr.data.items || []).map(i => i.id);
        check('晨报返回夜间窗口与汇总',
            mr.status === 200 && mr.data.date === '2026-12-26' && mr.data.window.start === '2026-12-25 21:00:00' &&
            typeof mr.data.counts.total === 'number', JSON.stringify(mr.data && mr.data.window));
        check('晨报包含夜间收集会话与急症会话',
            mrIds.includes(nt.id) && mrIds.includes(nightEm.thread.id) &&
            mr.data.counts.emergency >= 1 &&
            mr.data.followups.some(i => i.id === nt.id),
            JSON.stringify({ ids: mrIds, c: mr.data.counts }));

        await req('PUT', '/api/settings', { token: admin, body: { night_enabled: '0' } });
        console.log('\n=== 9. 驾驶舱统计与叫号优先级 ===');
        const ovw = await req('GET', '/api/workbench/overview?days=7', { token: admin });
        const o = ovw.data || {};
        check('驾驶舱概览结构完整',
            ovw.status === 200 && o.consult && o.workorders && o.intake && o.ai && o.trends &&
            o.trends.daily.length === 7 && o.trends.hourly.length === 24 &&
            typeof o.consult.auto_rate === 'number' && typeof o.consult.override_rate === 'number' &&
            typeof o.workorders.no_show_rate === 'number' && typeof o.intake.complete_rate === 'number',
            JSON.stringify({ d: o.trends && o.trends.daily && o.trends.daily.length, h: o.trends && o.trends.hourly && o.trends.hourly.length }));
        check('统计反映今天产生的急症升级',
            o.consult && o.consult.emergency >= 1 && o.consult.p0_open >= 1,
            JSON.stringify({ e: o.consult && o.consult.emergency, p: o.consult && o.consult.p0_open }));
        check('统计含人工改判与未命中问题',
            o.consult && o.consult.overridden >= 1 && Array.isArray(o.trends.missed) && o.trends.missed.length >= 1,
            JSON.stringify({ ov: o.consult && o.consult.overridden, m: o.trends && o.trends.missed && o.trends.missed.length }));

        const chk = await req('POST', '/api/queue/checkin', { token: front, body: { pet_id: 1, priority: 'P1' } });
        const qtId = chk.data && chk.data.id;
        if (qtId) track.queue.push(qtId);
        check('签到取号支持传入优先级（返回 priority=P1）',
            chk.status === 201 && chk.data.priority === 'P1' && /^A\d{3}$/.test(chk.data.ticketNo || ''),
            JSON.stringify(chk.data).slice(0, 140));
        const setP = await req('POST', `/api/queue/${qtId}/priority`, { token: front, body: { priority: 'P0' } });
        const [[qt2]] = await db.query('SELECT priority FROM queue_ticket WHERE id = ?', [qtId]);
        check('叫号优先级可调为 P0 并落库', setP.status === 200 && qt2.priority === 'P0', JSON.stringify(setP.data));
        const todayQ = await req('GET', '/api/queue/today', { token: front });
        const row = (todayQ.data.rows || []).find(r => r.id === qtId);
        const waitingRows = (todayQ.data.rows || []).filter(r => r.status === '等待');
        const lastP0 = waitingRows.map(r => r.priority).lastIndexOf('P0');
        const firstOther = waitingRows.findIndex(r => r.priority !== 'P0');
        const p0First = lastP0 === -1 || firstOther === -1 || lastP0 < firstOther;
        check('今日队列返回 priority 字段且等待队列里 P0 置顶',
            !!(row && row.priority === 'P0') && p0First,
            JSON.stringify({ row: row && { p: row.priority, s: row.status }, p0First }));
        const setBad = await req('POST', `/api/queue/${qtId}/priority`, { token: front, body: { priority: 'P9' } });
        check('非法优先级被拒 400', setBad.status === 400, JSON.stringify(setBad.data));
        const dispQ = await req('GET', '/api/queue/display');
        check('叫号大屏免登录可读，且待诊急症计数含刚设的 P0',
            dispQ.status === 200 && Number(dispQ.data.urgentWaiting) >= 1 && Array.isArray(dispQ.data.next),
            JSON.stringify({ status: dispQ.status, u: dispQ.data && dispQ.data.urgentWaiting, next: dispQ.data && dispQ.data.next }).slice(0, 140));
        check('叫号大屏不泄露手机号', !JSON.stringify(dispQ.data || {}).match(/1[3-9]\d{9}/), JSON.stringify(dispQ.data || {}).slice(0, 120));

        console.log('\n=== 10. 设置与 FAQ 管理 ===');
        const badSet = await req('PUT', '/api/settings', { token: admin, body: { night_start: '25:00' } });
        check('非法夜间时间被拒 400', badSet.status === 400 && /HH:mm/.test(badSet.data.error || ''), JSON.stringify(badSet.data));
        const badSet2 = await req('PUT', '/api/settings', { token: admin, body: { night_enabled: '2' } });
        check('非法开关值被拒 400', badSet2.status === 400, JSON.stringify(badSet2.data));
        const okSet = await req('PUT', '/api/settings', { token: admin, body: { clinic_name: '安心宠物医院' } });
        check('保存设置成功并返回最新配置', okSet.status === 200 && okSet.data.settings.clinic_name === '安心宠物医院', JSON.stringify(okSet.data).slice(0, 100));

        const newFaq = await req('POST', '/api/settings/faq', {
            token: front,
            body: { category: '测试分类', question: '测试可编辑问题' + suffix, keywords: '测试可编辑' + suffix, answer: '原始回答', enabled: true }
        });
        const newFaqId = newFaq.data && newFaq.data.id;
        if (newFaqId) track.faqs.push(newFaqId);
        check('新增 FAQ 成功', newFaq.status === 201 && !!newFaqId, JSON.stringify(newFaq.data).slice(0, 100));
        const editFaq = await req('PUT', `/api/settings/faq/${newFaqId}`, {
            token: front, body: { category: '测试分类', question: '测试可编辑问题' + suffix, keywords: '测试可编辑' + suffix, answer: '修改后的回答' }
        });
        const setNow = await req('GET', '/api/settings', { token: front });
        const hitFaq = (setNow.data.faqs || []).find(f => f.id === newFaqId);
        check('编辑 FAQ 生效', editFaq.status === 200 && hitFaq && hitFaq.answer === '修改后的回答', JSON.stringify(hitFaq));
        const delFaq = await req('DELETE', `/api/settings/faq/${newFaqId}`, { token: front });
        check('删除 FAQ 成功', delFaq.status === 200, JSON.stringify(delFaq.data));
        track.faqs = track.faqs.filter(id => id !== newFaqId);
        const delAgain = await req('DELETE', `/api/settings/faq/${newFaqId}`, { token: front });
        check('删除不存在的 FAQ 返回 404', delAgain.status === 404, JSON.stringify(delAgain.data));

    } catch (err) {
        console.error('\n测试脚本异常：', err);
        fail++;
        fails.push('脚本异常：' + (err && err.message));
    } finally {
        // 清理本测试产生的数据（先子表后主表）
        try {
            const ids = track.threads.filter(Boolean);
            if (ids.length) {
                const ph = ids.map(() => '?').join(',');
                await db.query(`DELETE FROM ai_run_log WHERE thread_id IN (${ph})`, ids);
                await db.query(`DELETE FROM consult_message WHERE thread_id IN (${ph})`, ids);
            }
            const formIds = track.intakes.filter(Boolean);
            const orderIds = track.orders.filter(Boolean);
            if (orderIds.length) {
                const ph = orderIds.map(() => '?').join(',');
                const [forms] = await db.query(`SELECT id FROM intake_form WHERE work_order_id IN (${ph})`, orderIds);
                forms.forEach(f => formIds.push(f.id));
                await db.query(`UPDATE work_order SET intake_form_id = NULL WHERE id IN (${ph})`, orderIds);
                await db.query(`DELETE FROM work_order WHERE id IN (${ph})`, orderIds);
            }
            if (formIds.length) {
                const uniq = Array.from(new Set(formIds));
                const ph = uniq.map(() => '?').join(',');
                await db.query(`DELETE FROM intake_form WHERE id IN (${ph})`, uniq);
            }
            if (ids.length) {
                const ph = ids.map(() => '?').join(',');
                await db.query(`DELETE FROM intake_form WHERE thread_id IN (${ph})`, ids);
                await db.query(`DELETE FROM consult_thread WHERE id IN (${ph})`, ids);
            }
            if (track.appointments.length) {
                const ph = track.appointments.map(() => '?').join(',');
                await db.query(`DELETE FROM appointment WHERE id IN (${ph})`, track.appointments);
            }
            if (track.faqs.length) {
                const ph = track.faqs.map(() => '?').join(',');
                await db.query(`DELETE FROM faq_kb WHERE id IN (${ph})`, track.faqs);
            }
            if (track.queue.length) {
                const ph = track.queue.map(() => '?').join(',');
                await db.query(`DELETE FROM queue_ticket WHERE id IN (${ph})`, track.queue);
            }
        } catch (e) {
            console.error('清理测试数据失败：', e.message);
        }
        try {
            if (admin && origNight) {
                await req('PUT', '/api/settings', { token: admin, body: { night_enabled: origNight.night_enabled || '1', night_start: origNight.night_start || '21:00', night_end: origNight.night_end || '09:00' } });
            }
        } catch (e) { /* ignore */ }

        console.log(`\n=========== 结果：通过 ${pass} 项，失败 ${fail} 项 ===========`);
        if (fail > 0) {
            console.log('失败项：');
            fails.forEach(f => console.log('  - ' + f));
            process.exitCode = 1;
        }
        try { await db.end(); } catch (e) { /* ignore */ }
    }
})();
