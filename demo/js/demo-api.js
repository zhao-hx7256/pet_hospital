/* ============================================================
   在线演示 · 接口回放层
   ------------------------------------------------------------
   为什么有这个文件：
     发布环境只给一个 HTTP 端口，没有 MySQL、也没有 Dify。为了让面试官点开链接
     就能操作真实界面，这里在浏览器里拦下 /api/* 请求，用本地真实运行抓下来的
     快照（fixtures.js）应答。

   边界（页面上有明确标注，不假装是真的后端）：
     - 读：返回真实快照，支持搜索、筛选、分页；
     - 写：只改浏览器内存，刷新即还原，不落任何库；
     - AI：回复是真实模型输出的实录回放，不是实时推理。

   注意：本文件不含任何密钥。.env 不随演示包上传。
   ============================================================ */
(function () {
    'use strict';

    var D = window.__DEMO__;
    if (!D) { console.warn('[demo] 没有找到 fixtures.js，接口层未启用'); return; }

    var rowsOf = function (v) { return Array.isArray(v) ? v : (v && v.rows) || []; };
    var clone = function (o) { return JSON.parse(JSON.stringify(o)); };

    var db = {
        owners: clone(rowsOf(D.lists.owners)),
        pets: clone(rowsOf(D.lists.pets)),
        doctors: clone(rowsOf(D.lists.doctors)),
        appointments: clone(rowsOf(D.lists.appointments)),
        records: clone(rowsOf(D.lists.records)),
        medicines: clone(rowsOf(D.lists.medicines)),
        bills: clone(rowsOf(D.lists.bills)),
        portal: clone(D.portal),
        queueToday: clone(D.queueToday),
        display: null,
        settings: clone(D.settings || { settings: {}, faqs: [], rules: {}, meta: {} }),
        consult: clone(D.consult || { rows: [], counts: {} }),
        consultDetails: clone(D.consultDetails || {}),
        orders: clone(D.workorders || { rows: [], counts: {} }),
        ordersMeta: clone(D.workordersMeta || { channels: [], service_types: [], statuses: [], next: {} }),
        intake: clone(D.intake || { fields: { fields: [], required: [] }, list: { rows: [], counts: {} } }),
        overview: clone((D.workbench && D.workbench.overview) || null),
        morningReport: clone((D.workbench && D.workbench.morningReport) || { counts: {}, items: [], window: {} })
    };

    var nextId = function (arr) {
        return arr.reduce(function (m, r) { return Math.max(m, Number(r.id) || 0); }, 0) + 1;
    };
    var json = function (data, status) {
        return new Response(JSON.stringify(data), {
            status: status || 200,
            headers: { 'Content-Type': 'application/json; charset=utf-8' }
        });
    };
    var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var okBody = function (extra) { return Object.assign({ ok: true }, extra || {}); };

    /* ---------------- 列表：搜索 + 筛选 + 分页 ---------------- */
    function listOf(name, q) {
        var arr = db[name].slice();
        var kw = (q.get('q') || q.get('keyword') || '').trim().toLowerCase();
        if (kw) {
            arr = arr.filter(function (r) {
                return JSON.stringify(r).toLowerCase().indexOf(kw) >= 0;
            });
        }
        ['status', 'service_type', 'category', 'pet_type', 'pay_status', 'specialty'].forEach(function (k) {
            var v = q.get(k);
            if (v) arr = arr.filter(function (r) { return String(r[k] || '') === v; });
        });

        var page = Math.max(1, Number(q.get('page') || 1));
        var raw = q.get('pageSize');
        var size = raw === null ? 20 : Number(raw);
        if (!size) return { rows: arr, total: arr.length, page: 1, pageSize: arr.length };
        var start = (page - 1) * size;
        return { rows: arr.slice(start, start + size), total: arr.length, page: page, pageSize: size };
    }

    function byId(name, id) {
        return db[name].filter(function (r) { return String(r.id) === String(id); })[0] || null;
    }

    /* ---------------- B 端院内工作台：内存态计算 ---------------- */
    var FIELD_LIST = (db.intake.fields && db.intake.fields.fields) || [];
    var REQUIRED_FIELDS = (db.intake.fields && db.intake.fields.required) || [];
    var EMG_RE = /尿不出|尿不出来|尿闭|抽搐|抽风|口吐白沫|车祸|被车撞|高处摔|坠楼|误食|老鼠药|巧克力|中毒|大出血|流血不止|张嘴喘|呼吸困难|舌(头)?发紫|站不起来|难产|生不出/;
    var HANDOFF_RE = /投诉|退款|退费|举报|曝光|维权|起诉|12315|找领导/;

    function nowLocal() {
        return new Date().toISOString().replace('Z', '').slice(0, 19);
    }
    function maskPhone(p) {
        var s = String(p || '');
        return s.length >= 7 ? s.slice(0, 3) + '****' + s.slice(-4) : s;
    }
    function recalcConsultCounts() {
        var rows = db.consult.rows;
        var c = { total: rows.length, pending: 0, escalated: 0, done: 0, closed: 0, auto_done: 0, night_pending: 0, p0_active: 0 };
        rows.forEach(function (t) {
            if (c[t.status] !== undefined) c[t.status]++;
            if (t.status === 'done' && t.auto_handled) c.auto_done++;
            if (t.is_night && t.status === 'pending') c.night_pending++;
            if (t.priority === 'P0' && (t.status === 'pending' || t.status === 'escalated')) c.p0_active++;
        });
        db.consult.counts = c;
    }
    function recalcOrderCounts() {
        var rows = db.orders.rows;
        var c = { total: rows.length, pending_confirm: 0, conflict: 0, confirmed: 0, arrived: 0, in_consult: 0, completed: 0, no_show: 0, cancelled: 0, no_show_rate: 0 };
        rows.forEach(function (w) {
            if (w.status === '待确认') c.pending_confirm++;
            if (w.status === '已确认') c.confirmed++;
            if (w.status === '已到院') c.arrived++;
            if (w.status === '就诊中') c.in_consult++;
            if (w.status === '已完成') c.completed++;
            if (w.status === '爽约') c.no_show++;
            if (w.status === '已取消') c.cancelled++;
            if (w.status === '待确认' && w.conflict_flag) c.conflict++;
        });
        var closed = c.completed + c.no_show;
        c.no_show_rate = closed ? Math.round(c.no_show * 100 / closed) : 0;
        db.orders.counts = c;
    }
    function recalcIntake() {
        var rows = db.intake.list.rows;
        var c = { total: rows.length, pending: 0, complete: 0, flagged: 0, avg_completeness: 0 };
        var sum = 0;
        rows.forEach(function (f) {
            if (f.status === '已完整') c.complete++; else c.pending++;
            if (f.flagged) c.flagged++;
            sum += Number(f.completeness) || 0;
        });
        c.avg_completeness = rows.length ? Math.round(sum / rows.length) : 0;
        db.intake.list.counts = c;
    }
    function flagNoteOf(data) {
        var rf = Array.isArray(data.redflags) ? data.redflags.filter(function (x) { return x && x !== '无'; }) : [];
        if (rf.length) return rf.join('、');
        if (data.diarrhea === '带血') return '便血';
        if (data.appetite === '不吃不喝') return '不吃不喝';
        if (data.vomiting === '多次' && data.appetite === '较差') return '频繁呕吐且食欲差';
        return '';
    }
    function evalIntake(data) {
        data = data || {};
        var missing = REQUIRED_FIELDS.filter(function (k) {
            var v = data[k];
            if (Array.isArray(v)) return v.length === 0;
            return v === undefined || v === null || v === '';
        });
        var filled = REQUIRED_FIELDS.length - missing.length;
        var completeness = REQUIRED_FIELDS.length ? Math.round(filled * 100 / REQUIRED_FIELDS.length) : 100;
        var note = flagNoteOf(data);
        return { missing_fields: missing, completeness: completeness, flagged: note ? 1 : 0, flag_note: note || null, status: missing.length ? '待补全' : '已完整' };
    }
    function findIntake(id) {
        return db.intake.list.rows.filter(function (f) { return String(f.id) === String(id); })[0] || null;
    }
    function findIntakeByToken(token) {
        return db.intake.list.rows.filter(function (f) { return f.token === token; })[0] || null;
    }
    function updateIntakeRow(f, raw) {
        var d = Object.assign({}, f.data || {});
        Object.keys(raw || {}).forEach(function (k) {
            var v = raw[k];
            if (v === '' || v === null || v === undefined || (Array.isArray(v) && !v.length)) delete d[k];
            else d[k] = v;
        });
        f.data = d;
        var ev = evalIntake(d);
        f.completeness = ev.completeness;
        f.missing_fields = ev.missing_fields;
        f.flagged = ev.flagged;
        f.flag_note = ev.flag_note;
        f.status = ev.status;
        f.updated_at = nowLocal();
        return f;
    }
    function createIntakeFor(thread, extra) {
        var id = nextId(db.intake.list.rows);
        var now = nowLocal();
        var f = Object.assign({
            id: id,
            token: 'demo' + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 8),
            appointment_id: null, thread_id: thread ? thread.id : null, work_order_id: null,
            owner_id: thread ? thread.owner_id : null, pet_id: thread ? thread.pet_id : null,
            patient_name: (thread && (thread.pet_name || thread.contact_name || '未命名宠物')) || '演示宠物',
            contact_name: thread ? thread.contact_name : '演示主人',
            phone: thread ? thread.phone : '',
            appoint_time: (thread && thread.appoint_time) || null,
            data: {}, completeness: 0, missing_fields: REQUIRED_FIELDS.slice(), flagged: 0, flag_note: null,
            status: '待补全', created_at: now, updated_at: now
        }, extra || {});
        updateIntakeRow(f, f.data || {});
        db.intake.list.rows.unshift(f);
        recalcIntake();
        return f;
    }
    function publicIntake(f) {
        return {
            clinic_name: (db.settings.settings && db.settings.settings.clinic_name) || '安心宠物医院',
            token: f.token, patient_name: f.patient_name, contact_name: f.contact_name,
            phone_masked: maskPhone(f.phone), appoint_time: f.appoint_time,
            data: clone(f.data || {}), completeness: f.completeness,
            missing_fields: f.missing_fields || [], flagged: f.flagged, flag_note: f.flag_note,
            status: f.status, fields: FIELD_LIST, required: REQUIRED_FIELDS
        };
    }

    function detailOf(id) {
        return db.consultDetails[id] || db.consultDetails[String(id)] || null;
    }
    function syncThreadRow(detail) {
        var t = detail.thread;
        var rows = db.consult.rows;
        var idx = -1;
        for (var i = 0; i < rows.length; i++) {
            if (String(rows[i].id) === String(t.id)) { idx = i; break; }
        }
        if (idx >= 0) {
            for (var k in t) { if (Object.prototype.hasOwnProperty.call(t, k)) rows[idx][k] = t[k]; }
            rows[idx].has_intake = !!detail.intake;
        } else {
            rows.unshift(Object.assign({}, t));
        }
        recalcConsultCounts();
    }
    function addMsg(detail, role, content, action) {
        var id = nextId(detail.messages);
        var now = nowLocal();
        detail.messages.push({ id: id, thread_id: detail.thread.id, role: role, content: content, action: action || role, meta: null, created_at: now });
        detail.thread.last_message_at = now;
        detail.thread.updated_at = now;
    }
    function guessDept(text) {
        var t = String(text || '');
        if (/皮肤|痒|掉毛|挠|耳/.test(t)) return '皮肤科';
        if (/眼|流泪|结膜/.test(t)) return '眼科';
        if (/牙|口臭|口腔/.test(t)) return '口腔科';
        if (/骨折|瘸|跛|外伤|伤口/.test(t)) return '外科';
        if (/猫/.test(t)) return '猫科';
        return '内科';
    }
    function applyEmergency(detail, hitText) {
        var th = detail.thread;
        var em = '这个情况不能等，请马上带它来院，我们 24 小时接急诊，到了直接说「急症」，不用排队挂号。'
            + '判断依据：' + (hitText || hitText) + '。路上不要喂水喂食，误食的包装、呕吐物请一并带来。';
        addMsg(detail, 'assistant', em, 'emergency');
        th.status = 'escalated'; th.priority = 'P0'; th.is_emergency = 1; th.auto_handled = 0;
        th.dept = '急诊'; th.service_type = '挂号'; th.triage_stage = 'emergency';
        th.needs_followup = 1; th.draft_reply = null;
    }
    function applyHandoff(detail) {
        var th = detail.thread;
        addMsg(detail, 'assistant', '收到，这类情况我直接帮您转人工处理，请稍等，前台会尽快跟进。', 'handoff');
        th.status = 'escalated'; th.priority = 'P1'; th.auto_handled = 0;
        th.triage_stage = 'handoff'; th.needs_followup = 1;
    }
    function applyDraft(detail, text) {
        var th = detail.thread;
        th.dept = th.dept || guessDept(text);
        th.service_type = th.service_type || '挂号';
        th.draft_reply = '根据您描述的情况，建议挂『' + th.dept + '』，建议预约服务：' + th.service_type + '。已记录：「' + text + '」。'
            + '（本建议仅供参考，不能替代医生面诊；若出现抽搐、呼吸困难、尿不出、大量出血等情况，请立即来院急诊。）';
        addMsg(detail, 'assistant', th.draft_reply, 'draft');
        th.status = 'pending'; th.triage_stage = 'concluded'; th.needs_followup = 1; th.auto_handled = 0;
    }
    function addOrder(b) {
        var id = nextId(db.orders.rows);
        var d = new Date();
        var ymd = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
        var seq = db.orders.rows.filter(function (w) { return String(w.order_no || '').indexOf('WO' + ymd) === 0; }).length + 1;
        var now = nowLocal();
        var doc = null;
        if (b.doctor_id) doc = db.doctors.filter(function (x) { return String(x.id) === String(b.doctor_id); })[0] || null;
        var pt = b.appoint_time ? String(b.appoint_time).replace('T', ' ') : null;
        if (pt && pt.length === 16) pt += ':00';
        var w = {
            id: id, order_no: 'WO' + ymd + '-' + String(seq).padStart(3, '0'), appointment_id: null,
            channel: b.channel || '到店', channel_ref: b.channel_ref || null, owner_id: null, pet_id: null,
            contact_name: b.contact_name, phone: b.phone, pet_name: b.pet_name,
            service_type: b.service_type || '挂号', dept: b.dept || null, doctor_id: b.doctor_id || null,
            appoint_time: pt, priority: 'P2', status: '待确认', conflict_flag: 0, conflict_note: null,
            intake_form_id: null, no_show_reason: null, note: b.note || null,
            created_at: now, updated_at: now, doc_name: doc ? doc.doc_name : null,
            intake_token: null, intake_completeness: null, intake_status: null, intake_flagged: 0
        };
        if (pt) {
            var t0 = new Date(pt.replace(' ', 'T')).getTime();
            var hit = db.orders.rows.filter(function (x) {
                if (!x.appoint_time || x.status === '已取消' || !/待确认|已确认|已到院|就诊中/.test(x.status)) return false;
                if (x.phone !== w.phone && x.pet_name !== w.pet_name) return false;
                var t1 = new Date(String(x.appoint_time).replace(' ', 'T')).getTime();
                return Math.abs(t1 - t0) <= 30 * 60000;
            })[0];
            if (hit) {
                w.conflict_flag = 1;
                w.conflict_note = '同一宠物 30 分钟内已有工单 ' + hit.order_no + '（' + hit.status + '）';
            }
        }
        var itf = createIntakeFor(null, {
            work_order_id: w.id, patient_name: w.pet_name, contact_name: w.contact_name,
            phone: w.phone, appoint_time: w.appoint_time
        });
        w.intake_form_id = itf.id;
        w.intake_token = itf.token;
        w.intake_completeness = itf.completeness;
        w.intake_status = itf.status;
        w.intake_flagged = itf.flagged;
        db.orders.rows.unshift(w);
        recalcOrderCounts();
        return w;
    }

    /* ---------------- 演示账号 ---------------- */
    var ROLES = {
        admin: { name: '管理员', role: '管理员' },
        doctor: { name: '王建国', role: '医生' },
        reception: { name: '前台小刘', role: '前台' },
        pharmacy: { name: '药房小张', role: '药房' },
        doctor1: { name: '王建国', role: '医生' },
        front1: { name: '前台小刘', role: '前台' },
        pharm1: { name: '药房小张', role: '药房' }
    };

    function staffLogin(body) {
        var u = String((body && body.username) || '').trim().toLowerCase();
        var p = String((body && body.password) || '');
        if (!u || !p) return json({ error: '请输入用户名和密码' }, 400);
        if (p !== '123456') return json({ error: '用户名或密码错误（演示环境密码统一为 123456）' }, 401);
        var hit = ROLES[u] || { name: u, role: '管理员' };
        return json({ token: 'demo-token-' + u, kind: 'staff', name: hit.name, role: hit.role });
    }

    /* ---------------- AI 回放：真实模型输出的实录 ---------------- */
    var AI = {
        emergency: {
            mark: '这个情况不能等',
            text: '这个情况不能等，请**马上**带它来院，我们 24 小时接急诊，到了直接说「急症」，不用排队挂号。\n\n'
                + '- 急诊专线：022-8888 6121（出发前先打，护士会提前准备）\n'
                + '- 地址：天津市南开区卫津路 128 号，卫津路与天塔道交口西南角\n'
                + '- 夜间 21:00 后从东侧急诊门进，按门铃\n'
                + '- 路上：不要喂水喂食；抽搐时别把手伸进它嘴里、别硬按；误食的包装、呕吐物、粪便请一并带来，这直接影响抢救方案\n\n'
                + '判断依据：{hit}。我这边同步给急诊台了，您先出发，路上有任何变化随时发消息。'
        },
        askVomit: '家长您好，煤球上次骨折恢复得还好吗？这次是哪只宝贝吐了？吐的是什么样子、几次呀？',
        askDiarrhea: '张家长您好，煤球上次骨折恢复得还好吗？这次是哪只宝贝拉稀呀？',
        askLimp: '家长您好，煤球上次骨折恢复得还好吗？这次是哪只宝贝瘸了？哪条腿、敢不敢着地呀？',
        askGeneric: '家长您好，想先确认两件事：这次是哪只宝贝、多大了？具体是什么表现，从什么时候开始的？',
        conclusion: '这个今天就得来看看，别拖到明天。挂『挂号』找内科王建国医生，今天到 17:00。'
            + '来之前先禁食，水可以少量给，把呕吐物拍张照带来。',
        price: '张伟您好，绝育费用主要看宠物种类和性别。公猫380元起，母猫880元起，这两项都含麻醉和耗材，'
            + '但不含术前检查。公犬在680到1280元，母犬1280到2200元，具体按体重定。'
            + '因为每只宝贝体质不同，术前检查项目会有差异，所以总价会有浮动。请问您是想给煤球、豆豆还是阿狸咨询呢？',
        parking: '停车挺方便的，地面有18个车位，地下B1层还有42个。就诊凭挂号单或缴费单，在前台扫码登记车牌后'
            + '免费停2小时，超出部分5元/小时，一天封顶40元。周末中午地面较紧张，建议直接下B1。您大概几点到院？',
        insurance: '张伟您好，宠物医疗不在人类医保范围内，不能刷医保卡或用个人账户支付。不过本院支持平安、众安等'
            + '宠物保险直赔，您只需付自付部分。记得就诊前先向保险公司报案，带好保单和身份证来前台核对。'
            + '要我帮您查查今天还有没有号吗？',
        greet: '您好，我是安心宠物医院的在线助手。是想咨询哪只宝贝的情况，还是问时间、地址、价格这些？'
    };

    var EMERGENCY = [
        { re: /尿不出|尿不出来|没有尿|蹲(猫砂|沙盆)/, hit: '猫尿闭' },
        { re: /抽搐|抽风|吐白沫|痉挛|癫痫/, hit: '抽搐' },
        { re: /误食|老鼠药|巧克力|百合|葡萄|中毒|舔了.*(药|消毒)/, hit: '中毒或误食' },
        { re: /喘不上|呼吸困难|张嘴喘|舌头.*(紫|白)|窒息/, hit: '呼吸困难' },
        { re: /被车(撞|压)|车祸|坠楼|从.*(楼|高处)(掉|摔)|大出血|止不住.*血/, hit: '大出血或严重外伤' },
        { re: /难产|生不出|卡在产道/, hit: '难产' },
        { re: /中暑|烫得厉害|体温(3[89]|4\d)/, hit: '中暑或高热' }
    ];

    var turns = {};   // conversationId -> 轮次

    function triage(query, convId) {
        var q = String(query || '');
        var cid = convId || ('demo-' + Date.now());
        turns[cid] = (turns[cid] || 0) + 1;

        for (var i = 0; i < EMERGENCY.length; i++) {
            if (EMERGENCY[i].re.test(q)) {
                return {
                    answer: AI.emergency.text.replace('{hit}', EMERGENCY[i].hit),
                    needBooking: false
                };
            }
        }
        if (/多少钱|价格|收费|费用|绝育/.test(q)) return { answer: AI.price, needBooking: true };
        if (/停车|车位|怎么走|地址|在哪/.test(q)) return { answer: AI.parking, needBooking: false };
        if (/医保|报销|保险/.test(q)) return { answer: AI.insurance, needBooking: true };
        if (/拉稀|腹泻|软便/.test(q)) {
            return turns[cid] > 1 && q.length > 12
                ? { answer: AI.conclusion, needBooking: true }
                : { answer: AI.askDiarrhea, needBooking: false };
        }
        if (/瘸|跛|拐|腿/.test(q)) {
            return turns[cid] > 1 && q.length > 12
                ? { answer: AI.conclusion, needBooking: true }
                : { answer: AI.askLimp, needBooking: false };
        }
        if (/吐|呕/.test(q)) {
            return turns[cid] > 1 && q.length > 12
                ? { answer: AI.conclusion, needBooking: true }
                : { answer: AI.askVomit, needBooking: false };
        }
        if (/^(你好|您好|在吗|在么|hi|hello)/i.test(q.trim())) return { answer: AI.greet, needBooking: false };

        return turns[cid] > 1 && q.length > 12
            ? { answer: AI.conclusion, needBooking: true }
            : { answer: AI.askGeneric, needBooking: false };
    }

    /* ---------------- 真模型桥接：优先实时推理，失败降级回放 ---------------- */
    /* LIVE_BRIDGE */
    var AI_STATE = { probed: false, ok: false, model: '', code: '', calls: 0, lastSource: '' };

    function profileText() {
        var p = (db.portal && db.portal.profile) || {};
        var pets = (db.portal && db.portal.pets) || [];
        var petStr = pets.map(function (x) {
            return x.pet_name + '（' + (x.pet_type || '') + (x.breed ? '·' + x.breed : '')
                + (x.age ? '，' + x.age : '') + '）';
        }).join('、');
        var recs = (db.portal && db.portal.records) || [];
        var last = recs[0]
            ? '最近一次就诊：' + String(recs[0].treat_time).slice(0, 10) + ' ' + recs[0].pet_name + ' ' + (recs[0].diagnose || '')
            : '';
        return [
            p.name ? p.name + '（' + pets.length + ' 只宠物）' : '',
            petStr ? '宠物：' + petStr : '',
            last
        ].filter(Boolean).join('\n');
    }

    function withTimeout(promise, ms, label) {
        return new Promise(function (resolve, reject) {
            var done = false;
            var t = setTimeout(function () {
                if (!done) { done = true; reject(new Error((label || 'AI') + ' 超时')); }
            }, ms);
            promise.then(function (v) {
                if (!done) { done = true; clearTimeout(t); resolve(v); }
            }, function (e) {
                if (!done) { done = true; clearTimeout(t); reject(e); }
            });
        });
    }

    /* 探活只做一次，别让每次打开页面都多花一次调用 */
    function probe() {
        if (AI_STATE.probed) return Promise.resolve(AI_STATE);
        AI_STATE.probed = true;
        return withTimeout(window.CloudAI.ping(), 20000, '探活')
            .then(function (r) {
                AI_STATE.ok = !!r.ok;
                AI_STATE.model = r.model || '';
                AI_STATE.code = r.code || '';
                return AI_STATE;
            })
            .catch(function (e) {
                AI_STATE.ok = false;
                AI_STATE.code = 'timeout';
                return AI_STATE;
            });
    }

    function tryLive(kind, body) {
        if (!window.CloudAI || !window.TriageEngine) return Promise.resolve(null);
        return probe().then(function (st) {
            if (!st.ok) return null;
            if (kind === 'triage') {
                AI_STATE.calls += 2;
                return withTimeout(window.TriageEngine.triage({
                    query: (body && body.query) || '',
                    conversationId: (body && body.conversationId) || null,
                    profile: profileText()
                }), 45000, '导诊').then(function (r) {
                    return {
                        answer: r.answer, conversationId: r.conversationId,
                        messageId: 'live', usage: null,
                        needBooking: r.needBooking, identified: true,
                        source: r.source || 'live', meta: r.meta
                    };
                });
            }
            AI_STATE.calls += 1;
            return withTimeout(window.TriageEngine.analysis({
                question: (body && body.question) || '',
                conversationId: (body && body.conversationId) || null
            }), 45000, '分析').then(function (r) {
                return {
                    answer: r.answer, conversationId: r.conversationId,
                    messageId: 'live', usage: null, needBooking: false,
                    source: r.source || 'live', meta: r.meta
                };
            });
        }).catch(function (e) {
            AI_STATE.lastError = (e && e.message) || String(e);
            return null;
        });
    }

    function aiReply(data, q) {
        var r = triage(q, data && data.query);
        return {
            answer: r.answer,
            conversationId: (data && data.conversationId) || ('demo-' + Math.random().toString(36).slice(2, 10)),
            messageId: 'demo-msg',
            usage: { prompt_tokens: 1180, completion_tokens: 96, total_tokens: 1276 },
            needBooking: r.needBooking,
            identified: true
        };
    }

    /* ---------------- 叫号状态在内存里流转（大屏跟着实时变化） ---------------- */
    var PRIO_RANK = { P0: 0, P1: 1, P2: 2, P3: 3 };
    function prioRank(p) { return PRIO_RANK[p] === undefined ? 2 : PRIO_RANK[p]; }
    function recomputeDisplay() {
        var rows = (db.queueToday && db.queueToday.rows) || [];
        // 队列行里没有医生姓名时，回落到快照里已有的映射，避免大屏少一行字
        var docMap = {};
        ((D.display && D.display.calling) || []).forEach(function (c) { docMap[c.ticketNo] = c.doctor; });
        var mapRow = function (r) {
            return {
                ticketNo: r.ticket_no, room: r.room,
                doctor: r.doc_name || r.doctor_name || docMap[r.ticket_no] || '',
                petName: r.pet_name || '',
                priority: r.priority || 'P2'
            };
        };
        var calling = rows.filter(function (r) { return r.status === '叫号中'; })
            .map(mapRow)
            .sort(function (a, b) { return prioRank(a.priority) - prioRank(b.priority); });
        var waiting = rows.filter(function (r) { return r.status === '等待'; }).slice()
            .sort(function (a, b) {
                var d = prioRank(a.priority || 'P2') - prioRank(b.priority || 'P2');
                return d || String(a.ticket_no).localeCompare(String(b.ticket_no));
            });
        var finished = rows.filter(function (r) { return r.status === '完成'; });
        // 预计等待按「最长的一队」算，和真实后端口径一致
        var perDoc = {};
        waiting.forEach(function (r) {
            var k = r.doc_id || r.doc_name || r.room || '?';
            perDoc[k] = (perDoc[k] || 0) + 1;
        });
        var longest = Object.keys(perDoc).reduce(function (m, k) { return Math.max(m, perDoc[k]); }, 0);
        var avg = (db.queueToday && db.queueToday.avgMinutes) || 15;
        db.display = {
            date: (db.queueToday && db.queueToday.date) || '',
            time: new Date().toTimeString().slice(0, 5),
            calling: calling,
            waitingTotal: waiting.length,
            urgentWaiting: waiting.filter(function (r) { return (r.priority || 'P2') === 'P0'; }).length,
            finishedToday: finished.length,
            eta: longest * avg,
            next: waiting.slice(0, 4).map(function (r) { return r.ticket_no; })
        };
    }

    /* ---------------- 路由 ---------------- */
    async function route(url, init) {
        var p = url.pathname.replace(/^\/api/, '');
        var q = url.searchParams;
        var method = ((init && init.method) || 'GET').toUpperCase();
        var body = null;
        if (init && init.body) {
            try { body = JSON.parse(init.body); } catch (e) { body = {}; }
        }

        /* ---- 身份 ---- */
        if (p === '/login') return staffLogin(body);
        if (p === '/me') {
            var tk = /demo-token-(\w+)/.exec((init && init.headers && (init.headers.Authorization || init.headers.authorization)) || '');
            var hit = ROLES[(tk && tk[1]) || 'admin'] || ROLES.admin;
            return json({ kind: 'staff', name: hit.name, role: hit.role, username: (tk && tk[1]) || 'admin' });
        }

        /* ---- 主人端 ---- */
        if (p === '/portal/send-code') {
            var phone = String((body && body.phone) || '');
            return json({ ok: true, exists: /^\d{6,20}$/.test(phone), name: D.owner.name, code: '123456', demo: true });
        }
        if (p === '/portal/login') {
            if (String((body && body.code) || '') !== '123456') return json({ error: '验证码不正确（演示码 123456）' }, 400);
            return json({
                token: 'demo-owner', kind: 'owner', role: '主人',
                ownerId: D.owner.id, name: D.owner.name, phone: D.owner.phone
            });
        }
        if (p.indexOf('/portal') === 0) {
            var sub = p.slice('/portal'.length);
            if (sub === '/profile') return json(db.portal.profile);
            if (sub === '/bills') {
                var b = db.portal.bills;
                return json(b);
            }
            if (sub === '/appointments' && method === 'POST') {
                var created = Object.assign({ id: nextId(db.portal.appointments), status: '待就诊' }, body);
                db.portal.appointments.unshift(created);
                return json(created);
            }
            if (/^\/appointments\/\d+$/.test(sub) && method === 'DELETE') {
                var aid = sub.split('/').pop();
                db.portal.appointments.forEach(function (a) {
                    if (String(a.id) === String(aid)) a.status = '已取消';
                });
                return json(okBody());
            }
            if (sub === '/pets' && method === 'POST') {
                var np = Object.assign({ id: nextId(db.portal.pets) }, body);
                db.portal.pets.push(np);
                return json(np);
            }
            if (sub === '/pets' || sub === '/appointments' || sub === '/records' || sub === '/doctors') {
                return json(db.portal[sub.slice(1)]);
            }
            return json({ error: '演示环境未实现：' + sub }, 404);
        }

        /* ---- AI ---- */
        if (p === '/ai/health') return json({ reachable: true, version: 'demo', keys: { triage: true, analysis: true } });
        if (p === '/ai/snapshot') return json({ text: D.snapshot && D.snapshot.text || '' });
        if (p === '/ai/status') {
            var st = await probe();
            return json({ ok: st.ok, model: st.model, code: st.code, calls: st.calls, lastError: st.lastError || null });
        }
        if (p === '/ai/triage') {
            var liveT = await tryLive('triage', body);
            if (liveT) { AI_STATE.lastSource = 'live'; return json(liveT); }
            await wait(600);
            var rp = aiReply(body, body && body.query);
            rp.source = 'replay';
            AI_STATE.lastSource = 'replay';
            return json(rp);
        }
        if (p === '/ai/analysis') {
            var liveA = await tryLive('analysis', body);
            if (liveA) { AI_STATE.lastSource = 'live'; return json(liveA); }
            await wait(700);
            return json({
                source: 'replay',
                answer: '本月收入 ' + (D.stats.monthIncome || 0).toFixed(2) + ' 元，上月 '
                    + (D.stats.lastMonthIncome || 0).toFixed(2) + ' 元；未收款 '
                    + D.stats.unpaidCount + ' 笔、合计 ' + (D.stats.unpaidAmount || 0).toFixed(2) + ' 元。'
                    + '（演示环境按快照数据回答，未连接实时库）',
                conversationId: 'demo-analysis', messageId: 'demo', usage: null, needBooking: false
            });
        }

        /* ---- 规则与知识设置 ---- */
        if (p === '/settings' && method === 'GET') return json(db.settings);
        if (p === '/settings' && method === 'PUT') {
            var ss = db.settings.settings || (db.settings.settings = {});
            Object.keys(body || {}).forEach(function (k) { ss[k] = String(body[k]); });
            return json({ ok: true, settings: ss, msg: '设置已保存' });
        }
        if (p === '/settings/faq' && method === 'POST') {
            var nf = Object.assign({
                id: nextId(db.settings.faqs), hit_count: 0, enabled: 1, auto_reply: 0,
                created_at: nowLocal(), updated_at: nowLocal()
            }, body || {});
            nf.auto_reply = body && body.auto_reply ? 1 : 0;
            nf.enabled = body && body.enabled ? 1 : 0;
            db.settings.faqs.push(nf);
            return json({ ok: true, faq: nf, msg: 'FAQ 已新增' });
        }
        var faqAct = p.match(/^\/settings\/faq\/(\d+)$/);
        if (faqAct) {
            var fq = db.settings.faqs.filter(function (x) { return String(x.id) === faqAct[1]; })[0];
            if (!fq) return json({ error: 'FAQ 不存在' }, 404);
            if (method === 'PUT') {
                Object.assign(fq, body || {}, {
                    auto_reply: body && body.auto_reply ? 1 : 0,
                    enabled: body && body.enabled ? 1 : 0,
                    updated_at: nowLocal()
                });
                return json({ ok: true, faq: fq, msg: 'FAQ 已保存' });
            }
            if (method === 'DELETE') {
                db.settings.faqs = db.settings.faqs.filter(function (x) { return String(x.id) !== faqAct[1]; });
                return json({ ok: true, msg: '已删除' });
            }
        }

        /* ---- 驾驶舱 / 夜间晨报 ---- */
        if (p === '/workbench/overview') {
            if (!db.overview) return json({ error: '演示快照未包含驾驶舱数据' }, 404);
            return json(Object.assign({}, db.overview, { generatedAt: new Date().toISOString() }));
        }
        if (p === '/workbench/morning-report' || p === '/consult/morning-report') {
            var mr = Object.assign({}, db.morningReport, { date: q.get('date') || db.morningReport.date, generatedAt: new Date().toISOString() });
            return json(mr);
        }

        /* ---- 咨询工作台 ---- */
        if (p === '/consult' && method === 'GET') {
            var crows = db.consult.rows.slice();
            var cst = q.get('status'), cch = q.get('channel'), cpr = q.get('priority'), cau = q.get('auto'), cnight = q.get('night');
            var ckw = (q.get('q') || '').trim().toLowerCase();
            if (cst) crows = crows.filter(function (r) { return r.status === cst; });
            if (cch) crows = crows.filter(function (r) { return r.channel === cch; });
            if (cpr) crows = crows.filter(function (r) { return r.priority === cpr; });
            if (cau === '1') crows = crows.filter(function (r) { return r.status === 'done' && r.auto_handled; });
            if (cnight === '1') crows = crows.filter(function (r) { return !!r.is_night; });
            if (ckw) crows = crows.filter(function (r) { return JSON.stringify(r).toLowerCase().indexOf(ckw) >= 0; });
            return json({ rows: crows, counts: db.consult.counts });
        }
        if (p === '/consult' && method === 'POST') {
            var newText = String((body && body.message) || '').trim();
            if (!newText) return json({ error: '请填写客户咨询内容' }, 400);
            var tid = nextId(db.consult.rows);
            var thr = {
                id: tid, channel: (body && body.channel) || '微信',
                contact_name: (body && body.contact_name) || '未留名', phone: (body && body.phone) || '',
                owner_id: null, pet_id: null, pet_name: (body && body.pet_name) || '',
                status: 'pending', priority: 'P2', dept: null, service_type: null,
                is_emergency: 0, auto_handled: 0, triage_stage: 'concluded', summary: newText,
                slots: { _texts: [newText] }, draft_reply: null, assigned_to: null,
                is_night: 0, needs_followup: 1, created_at: nowLocal(), updated_at: nowLocal(), last_message_at: nowLocal()
            };
            var det = { thread: thr, messages: [], profile: null, intake: null, stats: { runs: 1, modelCalls: 0, overridden: 0 } };
            addMsg(det, 'customer', newText, 'customer');
            if (EMG_RE.test(newText)) {
                var emHit = (newText.match(EMG_RE) || ['急症红旗'])[0];
                applyEmergency(det, emHit);
            } else if (HANDOFF_RE.test(newText)) {
                applyHandoff(det);
            } else {
                applyDraft(det, newText);
            }
            db.consultDetails[tid] = det;
            db.consult.rows.unshift(thr);
            recalcConsultCounts();
            return json(Object.assign({ thread: thr }, det), 201);
        }
        var cdet = p.match(/^\/consult\/(\d+)$/);
        if (cdet && method === 'GET') {
            var oneDet = detailOf(cdet[1]);
            return oneDet ? json(oneDet) : json({ error: '会话不存在' }, 404);
        }
        var cact = p.match(/^\/consult\/(\d+)\/(messages|reply|override|close|convert)$/);
        if (cact) {
            var d2 = detailOf(cact[1]);
            if (!d2) return json({ error: '会话不存在' }, 404);
            var actName = cact[2], th2 = d2.thread;
            if (actName === 'messages') {
                var mtx = String((body && body.content) || '').trim();
                if (!mtx) return json({ error: '请输入客户消息' }, 400);
                addMsg(d2, 'customer', mtx, 'customer');
                th2.summary = mtx;
                th2.slots = th2.slots || {};
                th2.slots._texts = (th2.slots._texts || []).concat([mtx]);
                if (EMG_RE.test(mtx)) applyEmergency(d2, (mtx.match(EMG_RE) || ['急症红旗'])[0]);
                else if (HANDOFF_RE.test(mtx)) applyHandoff(d2);
                else applyDraft(d2, mtx);
                syncThreadRow(d2);
                return json(d2);
            }
            if (actName === 'reply') {
                var rcx = String((body && body.content) || th2.draft_reply || '').trim();
                if (!rcx) return json({ error: '回复内容不能为空' }, 400);
                addMsg(d2, 'staff', rcx, 'staff_sent');
                th2.status = 'done'; th2.auto_handled = 0; th2.draft_reply = null; th2.needs_followup = 0;
                syncThreadRow(d2);
                return json(d2);
            }
            if (actName === 'override') {
                var ob = body || {};
                if (!ob.priority && !ob.dept && !ob.service_type) return json({ error: '没有需要改判的内容' }, 400);
                if (ob.priority) th2.priority = ob.priority;
                if (ob.dept) th2.dept = ob.dept;
                if (ob.service_type) th2.service_type = ob.service_type;
                d2.stats.overridden = 1;
                addMsg(d2, 'staff', '人工改判：' + [ob.priority, ob.dept, ob.service_type].filter(Boolean).join(' / ') + (ob.note ? '（' + ob.note + '）' : ''), 'staff_edit');
                syncThreadRow(d2);
                return json(d2);
            }
            if (actName === 'close') {
                th2.status = 'closed'; th2.draft_reply = null;
                addMsg(d2, 'system', '前台已关闭会话', 'system');
                syncThreadRow(d2);
                return json({ ok: true, detail: d2 });
            }
            if (actName === 'convert') {
                if (th2.status === 'done' && th2.triage_stage === 'converted') return json({ error: '该会话已转为预约工单' }, 409);
                var oid = nextId(db.orders.rows);
                var dn = new Date();
                var ymd = dn.getFullYear() + String(dn.getMonth() + 1).padStart(2, '0') + String(dn.getDate()).padStart(2, '0');
                var seqN = db.orders.rows.filter(function (w) { return String(w.order_no || '').indexOf('WO' + ymd) === 0; }).length + 1;
                var orderNo = 'WO' + ymd + '-' + String(seqN).padStart(3, '0');
                var ptc = (body && body.appoint_time) ? String(body.appoint_time).replace('T', ' ') : null;
                if (ptc && ptc.length === 16) ptc += ':00';
                var docc = (body && body.doctor_id) ? db.doctors.filter(function (x) { return String(x.id) === String(body.doctor_id); })[0] : null;
                var itfc = createIntakeFor(th2, { appoint_time: ptc, work_order_id: oid });
                var ordc = {
                    id: oid, order_no: orderNo, appointment_id: null,
                    channel: th2.channel, channel_ref: 'C' + th2.id, owner_id: th2.owner_id, pet_id: th2.pet_id,
                    contact_name: th2.contact_name, phone: th2.phone, pet_name: th2.pet_name,
                    service_type: (body && body.service_type) || th2.service_type || '挂号', dept: th2.dept,
                    doctor_id: (body && body.doctor_id) || null, appoint_time: ptc, priority: th2.priority || 'P2',
                    status: '待确认', conflict_flag: 0, conflict_note: null, intake_form_id: itfc.id,
                    no_show_reason: null, note: (body && body.note) || null, created_at: nowLocal(), updated_at: nowLocal(),
                    doc_name: docc ? docc.doc_name : null, intake_token: itfc.token,
                    intake_completeness: itfc.completeness, intake_status: itfc.status, intake_flagged: itfc.flagged
                };
                db.orders.rows.unshift(ordc);
                recalcOrderCounts();
                th2.status = 'done'; th2.triage_stage = 'converted'; th2.draft_reply = null; th2.needs_followup = 0;
                th2.intake_id = itfc.id; th2.intake_completeness = itfc.completeness;
                d2.intake = itfc;
                addMsg(d2, 'system', '已转为预约工单 ' + orderNo, 'system');
                syncThreadRow(d2);
                return json({ order: ordc, intake: itfc, detail: d2, msg: '已生成工单 ' + orderNo });
            }
        }

        /* ---- 预约工单 ---- */
        if (p === '/workorders/meta') return json(db.ordersMeta);
        if (p === '/workorders' && method === 'GET') {
            var wrows = db.orders.rows.slice();
            var wst = q.get('status'), wch = q.get('channel'), wcf = q.get('conflict'), wkw = (q.get('q') || '').trim().toLowerCase();
            if (wst) wrows = wrows.filter(function (w) { return w.status === wst; });
            if (wch) wrows = wrows.filter(function (w) { return w.channel === wch; });
            if (wcf === '1') wrows = wrows.filter(function (w) { return !!w.conflict_flag; });
            if (wkw) wrows = wrows.filter(function (w) { return JSON.stringify(w).toLowerCase().indexOf(wkw) >= 0; });
            return json({ rows: wrows, counts: db.orders.counts });
        }
        if (p === '/workorders' && method === 'POST') {
            var wb = body || {};
            if (!wb.contact_name) return json({ error: '请填写联系人' }, 400);
            if (!/^1\d{10}$/.test(String(wb.phone || ''))) return json({ error: '请填写正确的 11 位手机号' }, 400);
            if (!wb.pet_name) return json({ error: '请填写宠物名' }, 400);
            if (wb.channel_ref) {
                var dupw = db.orders.rows.filter(function (w) { return w.channel === wb.channel && w.channel_ref === wb.channel_ref; })[0];
                if (dupw) return json({ skipped: true, reason: '同一渠道同一来源单号已存在（' + dupw.order_no + '）', existing_no: dupw.order_no });
            }
            var nw = addOrder(wb);
            return json({ skipped: false, order: nw, msg: '已创建工单 ' + nw.order_no }, 201);
        }
        if (p === '/workorders/import' && method === 'POST') {
            var lines = String((body && body.text) || '').replace(/\r/g, '').split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
            if (!lines.length) return json({ error: '请先粘贴要导入的订单行' }, 400);
            if (lines.length > 200) lines = lines.slice(0, 200);
            var headCols = lines[0].split(/[,\t，]/).map(function (x) { return x.trim(); });
            if (headCols.indexOf('渠道') >= 0 && (headCols.indexOf('手机') >= 0 || headCols.indexOf('手机号') >= 0 || headCols.indexOf('宠物') >= 0)) lines = lines.slice(1);
            var ires = { total: lines.length, created: 0, skipped: 0, errors: [], rows: [] };
            lines.forEach(function (line, idx) {
                var lineNo = idx + 1;
                var cols = line.split(/[,\t，]/).map(function (x) { return x.trim(); });
                var ich = cols[0], iref = cols[1], iname = cols[2], iphone = cols[3], ipet = cols[4], isvc = cols[5], itime = cols[6], inote = cols[7];
                if (!ich || !iname || !iphone || !ipet) {
                    ires.errors.push('第 ' + lineNo + ' 行缺少必要字段');
                    ires.rows.push({ line: lineNo, ok: false, reason: '缺少必要字段（渠道/主人/手机号/宠物）' });
                    return;
                }
                if (!/^1\d{10}$/.test(iphone)) {
                    ires.errors.push('第 ' + lineNo + ' 行手机号格式不正确');
                    ires.rows.push({ line: lineNo, ok: false, reason: '手机号格式不正确' });
                    return;
                }
                if (iref) {
                    var dupi = db.orders.rows.filter(function (w) { return w.channel === ich && w.channel_ref === iref; })[0];
                    if (dupi) {
                        ires.skipped++;
                        ires.rows.push({ line: lineNo, skipped: true, reason: '同一渠道同一来源单号已存在（' + dupi.order_no + '）' });
                        return;
                    }
                }
                var built = addOrder({ channel: ich, channel_ref: iref || null, contact_name: iname, phone: iphone, pet_name: ipet, service_type: isvc || '挂号', appoint_time: itime || null, note: inote || null });
                ires.created++;
                ires.rows.push({ line: lineNo, ok: true, order_no: built.order_no, conflict: !!built.conflict_flag, conflict_note: built.conflict_note || '' });
            });
            return json(ires);
        }
        var wact = p.match(/^\/workorders\/(\d+)\/(status|confirm)$/);
        if (wact) {
            var wo = db.orders.rows.filter(function (w) { return String(w.id) === wact[1]; })[0];
            if (!wo) return json({ error: '工单不存在' }, 404);
            var ns = wact[2] === 'confirm' ? '已确认' : (body && body.status);
            if ((db.ordersMeta.statuses || []).indexOf(ns) < 0) return json({ error: '不支持的工单状态' }, 400);
            if (ns === '爽约' && body && body.no_show_reason) wo.no_show_reason = body.no_show_reason;
            wo.status = ns;
            wo.updated_at = nowLocal();
            recalcOrderCounts();
            return json({ ok: true, msg: wact[2] === 'confirm' ? '工单已确认，已生成预约' : '状态已更新为 ' + ns, order: wo });
        }
        var wget = p.match(/^\/workorders\/(\d+)$/);
        if (wget && method === 'GET') {
            var wg1 = db.orders.rows.filter(function (w) { return String(w.id) === wget[1]; })[0];
            return wg1 ? json({ order: wg1 }) : json({ error: '工单不存在' }, 404);
        }

        /* ---- 预检单 ---- */
        if (p === '/intake/fields') return json(db.intake.fields);
        if (p === '/intake' && method === 'GET') {
            var irows = db.intake.list.rows.slice();
            var ist = q.get('status'), ikw = (q.get('q') || '').trim().toLowerCase();
            if (ist) irows = irows.filter(function (f) { return f.status === ist; });
            if (ikw) irows = irows.filter(function (f) { return JSON.stringify(f).toLowerCase().indexOf(ikw) >= 0; });
            return json({ rows: irows, counts: db.intake.list.counts });
        }
        var ifrom = p.match(/^\/intake\/from-thread\/(\d+)$/);
        if (ifrom && method === 'POST') {
            var fdet = detailOf(ifrom[1]);
            if (!fdet) return json({ error: '会话不存在' }, 404);
            if (fdet.intake) return json({ error: '该会话已生成预检单', intake: fdet.intake }, 409);
            var fnew = createIntakeFor(fdet.thread);
            fdet.intake = fnew;
            fdet.thread.intake_id = fnew.id;
            fdet.thread.intake_completeness = fnew.completeness;
            syncThreadRow(fdet);
            return json({ msg: '预检单已生成', intake: fnew });
        }
        var ig = p.match(/^\/intake\/(\d+)$/);
        if (ig) {
            var iform = findIntake(ig[1]);
            if (!iform) return json({ error: '预检单不存在' }, 404);
            if (method === 'GET') return json({ form: iform });
            if (method === 'PUT') {
                var rawPut = body && body.data !== undefined ? body.data : (body || {});
                updateIntakeRow(iform, rawPut);
                recalcIntake();
                return json({ form: iform, msg: '预检单已保存' });
            }
        }
        var ih5 = p.match(/^\/intake-h5\/([^/]+)$/);
        if (ih5) {
            var ifh = findIntakeByToken(decodeURIComponent(ih5[1]));
            if (!ifh) return json({ error: '预检链接无效或已失效' }, 404);
            if (method === 'GET') return json(publicIntake(ifh));
            if (method === 'PUT') {
                var raw5 = body && body.data !== undefined ? body.data : (body || {});
                updateIntakeRow(ifh, raw5);
                recalcIntake();
                return json(Object.assign({ msg: '已提交，到院后请向前台出示' }, publicIntake(ifh)));
            }
        }

        /* ---- 叫号 ---- */
        if (p === '/queue/display') { if (!db.display) recomputeDisplay(); return json(db.display); }
        if (p === '/queue/today') return json(db.queueToday);
        if (p === '/queue/board') return json(D.queueBoard);
        if (p === '/queue/checkin') {
            var no = 'A' + String((db.queueToday.rows || []).length + 1).padStart(3, '0');
            var row = {
                id: nextId(db.queueToday.rows), ticket_no: no, status: '等待',
                room: '待分配', priority: (body && body.priority) || 'P2',
                created_at: new Date().toISOString(),
                pet_name: (body && body.pet_name) || '演示宠物',
                owner_name: (body && body.owner_name) || '演示主人',
                doctor_name: (body && body.doctor_name) || '—',
                msg: '签到成功'
            };
            db.queueToday.rows.push(row);
            db.queueToday.waiting = db.queueToday.rows.filter(function (r) { return r.status === '等待'; }).length;
            recomputeDisplay();
            return json(row);
        }
        var pq = p.match(/^\/queue\/(\d+)\/priority$/);
        if (pq && method === 'POST') {
            var tgt = (db.queueToday.rows || []).filter(function (r) { return String(r.id) === pq[1]; })[0];
            if (!tgt) return json({ error: '号票不存在' }, 404);
            if (tgt.status === '完成') return json({ error: '已完成的号票不可修改优先级' }, 400);
            if (!/^P[0-3]$/.test((body && body.priority) || '')) return json({ error: '优先级只能是 P0–P3' }, 400);
            tgt.priority = body.priority;
            recomputeDisplay();
            return json({ ok: true, msg: '优先级已改为 ' + body.priority, priority: body.priority });
        }
        var act = p.match(/^\/queue\/(\d+)\/(call|skip|complete)$/);
        if (act) {
            var target = (db.queueToday.rows || []).filter(function (r) { return String(r.id) === act[1]; })[0];
            if (target) {
                target.status = act[2] === 'call' ? '叫号中' : (act[2] === 'skip' ? '过号' : '完成');
                if (act[2] === 'call') target.called_at = new Date().toISOString();
            }
            db.queueToday.waiting = db.queueToday.rows.filter(function (r) { return r.status === '等待'; }).length;
            recomputeDisplay();
            return json(okBody());
        }

        /* ---- 统计 ---- */
        if (p === '/stats') return json(Object.assign({}, D.stats, { updatedAt: new Date().toISOString() }));

        /* ---- 通用 CRUD ---- */
        var m = p.match(/^\/(owners|pets|doctors|appointments|records|medicines|bills)(?:\/(\d+))?$/);
        if (m) {
            var name = m[1], id = m[2];
            if (!id && method === 'GET') {
                // 医生与药品的原接口返回纯数组（不分页），这里保持同形状，否则页面渲染不出来
                if (name === 'doctors' || name === 'medicines') return json(listOf(name, q).rows);
                return json(listOf(name, q));
            }
            if (id && method === 'GET') {
                var one = byId(name, id);
                return one ? json(one) : json({ error: '记录不存在' }, 404);
            }
            if (method === 'POST') {
                var row2 = Object.assign({ id: nextId(db[name]) }, body);
                db[name].unshift(row2);
                return json(row2);
            }
            if (id && method === 'PUT') {
                var cur = byId(name, id);
                if (!cur) return json({ error: '记录不存在' }, 404);
                Object.assign(cur, body);
                return json(cur);
            }
            if (id && method === 'DELETE') {
                db[name] = db[name].filter(function (r) { return String(r.id) !== id; });
                return json(okBody());
            }
        }

        return json({ error: '演示环境未包含该接口：' + method + ' ' + p }, 404);
    }

    if (db.queueToday && db.queueToday.rows && db.queueToday.rows.length) recomputeDisplay();

    /* ---------------- 安装：拦下 /api/* ---------------- */
    var rawFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
        var reqUrl = typeof input === 'string' ? input : (input && input.url);
        if (!reqUrl) return rawFetch(input, init);
        var url;
        try { url = new URL(reqUrl, location.href); } catch (e) { return rawFetch(input, init); }
        if (url.pathname.indexOf('/api/') !== 0) return rawFetch(input, init);
        return route(url, init);
    };

    /* ---------------- 页面上的演示标识 ---------------- */
    function badge() {
        if (document.getElementById('demo-badge')) return;
        var el = document.createElement('div');
        el.id = 'demo-badge';
        el.innerHTML = '<button type="button" id="demo-badge-btn">在线演示 ⓘ</button>'
            + '<div id="demo-badge-body"><b>数据为真实运行快照</b>'
            + '<span>AI 回复为实录回放，写操作仅在本页生效。</span>'
            + '<a href="index.html?v=20261219d">返回入口 →</a><a href="dify.html?v=20261219d">两个 Dify 工作流 →</a></div>';
        // 收起态只占一个小胶囊，避免挡住页面右下角的「智能导诊」按钮
        el.setAttribute('style', [
            'position:fixed', 'left:16px', 'bottom:16px', 'z-index:99999',
            'font:12px/1.6 "Microsoft YaHei",sans-serif',
            'background:rgba(8,63,59,.94)', 'color:#E8F3F1',
            'border-radius:10px', 'box-shadow:0 6px 24px rgba(0,0,0,.22)',
            'padding:6px 10px', 'max-width:250px'
        ].join(';'));
        var btn = el.querySelector('#demo-badge-btn');
        btn.setAttribute('style', 'background:none;border:0;color:#9FE3D6;font:12px/1.4 inherit;cursor:pointer;padding:0');
        var body = el.querySelector('#demo-badge-body');
        body.setAttribute('style', 'display:none;flex-direction:column;gap:2px;margin-top:6px;border-top:1px solid rgba(159,227,214,.25);padding-top:6px');
        body.querySelector('span').setAttribute('style', 'color:#CBE9E3');
        Array.prototype.forEach.call(body.querySelectorAll('a'), function(a){ a.setAttribute('style', 'color:#7FD8C9;text-decoration:none;margin-top:2px'); });
        btn.addEventListener('click', function () {
            body.style.display = body.style.display === 'flex' ? 'none' : 'flex';
        });
        document.body.appendChild(el);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', badge);
    } else {
        badge();
    }
})();
