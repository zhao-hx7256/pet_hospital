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
        display: null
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

        /* ---- 叫号 ---- */
        if (p === '/queue/display') { if (!db.display) recomputeDisplay(); return json(db.display); }
        if (p === '/queue/today') return json(db.queueToday);
        if (p === '/queue/board') return json(D.queueBoard);
        if (p === '/queue/checkin') {
            var no = 'A' + String((db.queueToday.rows || []).length + 1).padStart(3, '0');
            var row = {
                id: nextId(db.queueToday.rows), ticket_no: no, status: '等待',
                room: '待分配', created_at: new Date().toISOString(),
                pet_name: (body && body.pet_name) || '演示宠物',
                owner_name: (body && body.owner_name) || '演示主人',
                doctor_name: (body && body.doctor_name) || '—'
            };
            db.queueToday.rows.push(row);
            db.queueToday.waiting = db.queueToday.rows.filter(function (r) { return r.status === '等待'; }).length;
            recomputeDisplay();
            return json(row);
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
            + '<a href="index.html">返回入口 →</a><a href="dify.html">两个 Dify 工作流 →</a></div>';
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
