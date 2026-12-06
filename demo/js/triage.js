/*
 * AI 导诊引擎（浏览器端复刻 Dify 工作流 v2）
 *
 * 与本地 Dify 的对应关系：
 *   ① 急症硬拦截        → 代码，正则，0 次模型
 *   ② 规则前置路由      → 代码，关键词，0 次模型
 *   ③ 意图分类（模型）  → 只在规则判不准时才调，多数请求跳过
 *   ④ 槽位抽取          → 1 次模型（JSON）
 *   ⑤ 槽位合并/缺项判定 → 代码
 *   ⑥ 追问              → 1 次模型
 *   ⑦ 知识检索          → 代码（关键词打分，替代 Dify 向量检索）
 *   ⑧ 分诊结论          → 1 次模型
 *   ⑨ 结论解析+合规拦截 → 代码
 *
 * 因此一轮对话通常是 2 次模型调用，与本地版"追问 1 次"的设计目标一致。
 */
(function (global) {
    'use strict';

    /* ================= 层 1：急症硬拦截（照搬 guard_code） ================= */
    var RULES = [
        ['呼吸困难', /张着?嘴?喘|呼吸(困难|急促|费力)|喘不(上|过)|憋气|喘得厉害|舌头(发紫|发白)|牙龈(发白|发紫|苍白)|窒息|卡(住|到)(喉咙|气管|嗓子)/],
        ['抽搐', /抽搐|抽风|痉挛|癫痫|一直抽|倒地|脖子(歪|僵)|头(歪|朝一边)|站不(起来|稳)|共济失调|转圈/],
        ['大出血或严重外伤', /大出血|流血不止|血流不止|止不住(的)?血|吐血|呕血|便血(严重|很多|不止)|被车(撞|压|碾)|车祸|坠楼|从.{0,3}(楼|楼顶)(掉|摔)|高处(摔|坠)|骨折|开放性伤口|钢筋|贯穿/],
        ['中毒或误食', /误食|吃(了|下|进|掉).{0,10}(老鼠药|蟑螂药|百合|葡萄|葡萄干|巧克力|木糖醇|洋葱|大蒜|人用药|退烧药|布洛芬|对乙酰氨基酚|洗洁精|洗衣液|消毒液|杀虫剂|农药|线|袜子|塑料袋)|中毒|舔了.{0,8}(药|消毒|清洁剂)/],
        ['猫尿闭', /尿不出|尿不出来|没有尿|一点尿都没有|尿一点(点)?就|蹲.{0,8}(猫砂|沙盆).{0,8}(没|不)尿|频繁(蹲|进)(猫砂|沙盆)|尿血/],
        ['腹胀干呕', /肚子(突然)?(变|胀|鼓)(大|起来)?|腹部(膨隆|胀大)|胃(鼓|胀)得|干呕/],
        ['难产', /难产|生不出|生了一半|生了.{0,6}(小时|半天)|羊水(破|没破)|卡在产道/],
        ['中暑或高热', /中暑|体温(3[89]|4[0-9])|烧到(3?9|4)|烫得厉害|浑身(发烫|滚烫)/],
        ['幼宠又吐又拉', /(幼猫|幼犬|小奶猫|小奶狗|奶狗|奶猫|两?三个月|一两个月|刚满月|不到.{0,3}个月|[1-3一二两三]\s*个?月).{0,18}(吐|拉|腹泻|便血|不吃|没精神)/]
    ];
    var NEG = ['没', '不', '别', '无', '未', '非'];
    var PAST_OK = ['现在挺正常', '现在正常', '现在没事', '已经好了', '已经没事', '后来好了', '以前', '上次', '之前有', '曾经'];
    var NOW_OK = ['又', '还在', '刚刚', '刚才', '现在又', '今天又', '仍然', '还是'];

    /* ================= 层 2：规则前置路由（照搬 route_of） ================= */
    var HANDOFF_KW = ['投诉', '退款', '索赔', '赔偿', '负责人', '你们经理', '店长', '律师', '起诉', '12315',
        '招聘', '应聘', '招人', '投简历', '简历', '加盟', '合作', '媒体', '采访'];
    var SYMPTOM_KW = ['吐', '呕', '拉稀', '拉肚', '腹泻', '软便', '便血', '便秘', '咳嗽', '打喷嚏',
        '流鼻涕', '发烧', '发热', '不吃', '不喝', '没精神', '不爱动', '趴着', '瘸', '跛',
        '抖', '痒', '挠', '掉毛', '脱毛', '红肿', '红疹', '结痂', '肿块', '硬块', '伤口',
        '尿', '眼屎', '流泪', '耳朵', '口臭', '流口水', '掉秤', '毛球', '应激', '误食', '卡住'];
    var PRICE_KW = ['多少钱', '价格', '收费', '费用', '贵不贵', '几块', '报价'];
    var INFO_KW = ['停车', '车位', '怎么走', '地址', '在哪', '地铁', '公交', '几层', '楼层', '营业',
        '几点', '开门', '关门', '下班', '上班', '周末', '节假日', '过年', '价格', '多少钱',
        '收费', '贵不贵', '费用', '医保', '社保', '报销', '保险', '刷卡', '支付', '支付宝',
        '现金', '发票', '坐诊', '排班', '哪个医生', '哪位医生', '探视', '住院', '寄养',
        '美容', '洗澡', '卫生间', '厕所', 'wifi', '无线网', '挂号流程', '怎么挂号', '改约',
        '有号', '号源', '挂号', '预约', '疫苗', '驱虫', '绝育', '体检', '怀孕', '芯片'];
    var GREET_KW = ['你好', '您好', '在吗', '在么', '有人吗', 'hello', 'hi', '客服', '问个事', '咨询一下'];

    function hasAny(q, arr) {
        for (var i = 0; i < arr.length; i++) if (q.indexOf(arr[i]) > -1) return true;
        return false;
    }

    /* 带 g 的正则副本：exec 需要靠 lastIndex 前进，
       否则「匹配到但被否定词跳过」会原地打转，把主线程锁死。 */
    var RULE_RE = RULES.map(function (r) { return new RegExp(r[1].source, 'g'); });

    function guard(query) {
        var flat = String(query || '').replace(/\s+/g, '');
        for (var i = 0; i < RULES.length; i++) {
            var label = RULES[i][0], re = RULE_RE[i];
            re.lastIndex = 0;
            var m;
            while ((m = re.exec(flat)) !== null) {
                if (m[0] === '') { re.lastIndex++; continue; }   // 空匹配时强制前进，防死循环
                // 否定词只看紧邻两个字符：拦住「没有抽搐」，不误伤「不吃饭还抽搐」
                var ctx = flat.slice(Math.max(0, m.index - 2), m.index);
                if (hasAny(ctx, NEG)) continue;
                // 描述的是已经恢复的旧事，不算急症；但出现「又/还在/刚才」仍按急症
                if (hasAny(flat, PAST_OK) && !hasAny(flat, NOW_OK)) continue;
                return { hit: label };
            }
        }
        return { hit: '' };
    }

    function routeOf(q) {
        if (hasAny(q, HANDOFF_KW)) return 'handoff';
        if (hasAny(q, PRICE_KW) && !hasAny(q, ['吐', '拉', '血', '不吃饭'])) return 'info';
        if (hasAny(q, SYMPTOM_KW)) return 'symptom';
        if (hasAny(q, INFO_KW)) return 'info';
        if (q.length <= 12 && hasAny(q.toLowerCase(), GREET_KW)) return 'symptom';
        return '';
    }

    /* ================= 层 7：知识检索（关键词打分，替代向量检索） ================= */
    var KB = global.__KB__ || {};
    var CHUNKS = null;

    function buildChunks() {
        if (CHUNKS) return CHUNKS;
        CHUNKS = [];
        Object.keys(KB).forEach(function (doc) {
            var text = String(KB[doc] || '');
            // 按二级/三级标题切段，标题并入正文一起参与检索
            var parts = text.split(/\n(?=#{2,3} )/);
            var cur = '';
            parts.forEach(function (p) {
                if (/^#{2,3} /.test(p)) {
                    if (cur.trim()) CHUNKS.push({ doc: doc, text: cur.trim() });
                    cur = p;
                } else {
                    cur += '\n' + p;
                }
            });
            if (cur.trim()) CHUNKS.push({ doc: doc, text: cur.trim() });
        });
        return CHUNKS;
    }

    /* 症状/院内/价格三类各自偏好不同文档，用文档权重修正打分 */
    function docBias(doc, route) {
        if (route === 'symptom') return doc.indexOf('分诊') > -1 ? 1.6 : (doc.indexOf('医生') > -1 ? 1.2 : 1);
        if (route === 'info') {
            if (/价格|收费|钱|费|药/.test(currentQuery)) return doc.indexOf('药品') > -1 ? 1.6 : 1;
            return doc.indexOf('指南') > -1 ? 1.5 : (doc.indexOf('医生') > -1 ? 1.3 : 1);
        }
        return 1;
    }

    var currentQuery = '';

    function retrieve(query, route, topK) {
        var chunks = buildChunks();
        var q = String(query || '');
        // 双字切分，避免中文分词依赖
        var grams = [];
        var clean = q.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '');
        for (var i = 0; i < clean.length - 1; i++) grams.push(clean.substr(i, 2));
        if (!grams.length) grams = [clean];

        var scored = chunks.map(function (c) {
            var score = 0;
            grams.forEach(function (g) {
                if (!g) return;
                var n = c.text.split(g).length - 1;
                if (n > 0) score += 1 + Math.min(n, 4) * 0.35;
            });
            // 出现原句里的连续 4 字，额外加权
            for (var k = 0; k + 4 <= clean.length; k++) {
                if (c.text.indexOf(clean.substr(k, 4)) > -1) score += 1.5;
            }
            score *= docBias(c.doc, route);
            return { c: c, score: score };
        }).filter(function (x) { return x.score > 0; });

        scored.sort(function (a, b) { return b.score - a.score; });

        // 按文档去重，避免 3 段全来自同一份文件
        var picked = [], seen = {};
        for (var j = 0; j < scored.length && picked.length < (topK || 4); j++) {
            var key = scored[j].c.doc + '|' + scored[j].c.text.slice(0, 30);
            if (seen[key]) continue;
            seen[key] = 1;
            picked.push(scored[j].c);
        }
        // 一个都没命中时，兜底给分诊手册开头和院内指南开头
        if (!picked.length) {
            picked = chunks.filter(function (c) {
                return c.doc.indexOf('分诊') > -1 || c.doc.indexOf('指南') > -1;
            }).slice(0, 2);
        }
        return picked;
    }

    /* 检索结果拼成提示词上下文：单段限长。
       不限长时「药品与收费」这类长文档会把输入推到几千 token，
       实测一次院内问答能拖到 27 秒。 */
    function ctxText(list, maxPer) {
        var cap = maxPer || 700;
        return list.map(function (c) {
            var t = c.text.length > cap ? c.text.slice(0, cap) + '…' : c.text;
            return '〔' + c.doc + '〕\n' + t;
        }).join('\n\n');
    }

    /* ================= 提示词（与本地 Dify 版保持同一套口径） ================= */
    var EXTRACT_SYSTEM = [
        '你是「安心宠物医院」导诊系统的槽位提取器。把用户最新这一句话里提到的问诊信息抽出来，只做抽取，不回答、不推测、不补充。',
        '',
        '规则：',
        '1. 只处理最后一条用户消息；前面的对话只用来判断「它/这个/那样」指的是什么。',
        '2. 用户没说的，一律留空字符串。不要写「未知」「不清楚」，不要根据常识补齐。',
        '3. 保留原话里的关键修饰：颜色、次数、时间、量。例如「吐黄水三次」要保留「黄水」和「三次」。',
        '4. 用户只是打招呼、问停车、问价格时，所有字段留空。',
        '',
        '只输出 JSON，形如：',
        '{"pet":"","pet_name":"","symptom":"","duration":"","appetite":"","trigger":"","treated":""}',
        '不要输出任何解释、不要用 markdown 代码块、不要输出思考过程。'
    ].join('\n');

    var ASK_SYSTEM = [
        '你是「安心宠物医院」在线接诊前台的「安心小助手」。这一轮你只有一个任务：把还缺的信息问出来。不要给诊断，不要给科室，不要说轻重。',
        '',
        '怎么写：',
        '1. 先接住对方上一句；如果第一轮且有档案，先点出上次就诊的宠物、时间和问题，问一句恢复情况。',
        '2. 再从「还缺的信息」里取最多两项，用一句话问完。一次问三个以上就很烦人。',
        '3. 缺的症状要问得具体：吐的问「吐的是什么样、几次」，拉稀的问「什么颜色、有没有血」，跛行的问「哪条腿、敢不敢着地」。',
        '4. 60 字以内，口语，像护士说话。不要 markdown、不要列表、不要「好的，我了解了」这类空话。',
        '5. 结尾必须是一个具体问题。',
        '6. 直接说话，不要输出思考过程、不要自我检查、不要在正文外写批注。'
    ].join('\n');

    var TRIAGE_SYSTEM = [
        '你是「安心宠物医院」的接诊医生助理，负责把症状整理成分诊建议。你说话的对象是宠物主人。',
        '',
        '【分诊手册 / 药品收费 / 医生排班（只能依据这里）】',
        '{{CONTEXT}}',
        '',
        '按下面的格式输出，不要加任何解释、不要加标题、不要在格式之外写别的：',
        '',
        'URGENCY: 马上来 / 今天来 / 可以观察24小时（三选一，原样照抄其中一个）',
        'SERVICE: 挂号 / 体检 / 疫苗 / 驱虫 / 手术 / 美容（六选一，原样照抄其中一个）',
        'RISK: 高 / 中 / 低（三选一）',
        '---',
        '（空一行后写正文）',
        '',
        '正文规则：',
        '1. 第一句说清轻重和时限，例如「这个今天就得来看看，别拖到明天」。',
        '2. 第二句说挂什么号、找谁：必须出现「挂『挂号』」这种格式（把 SERVICE 的值写在『』里），能对上人就补一句医生姓名和坐诊时间（只能从资料里取）。',
        '3. 第三句给 1–2 件到院前能做的事：禁食、别喂人用药、带呕吐物照片、用航空箱、路上保暖。只写资料或常识里安全的事。',
        '4. 正文 100 字以内，短句，口语。不用 markdown、不用列表、不用「根据您提供的信息」这类机器话。',
        '5. 不确诊病名、不给药名剂量、不承诺疗效和费用。资料里没有的，不说。',
        '',
        '示例（只学格式和语气）：',
        'URGENCY: 今天来',
        'SERVICE: 挂号',
        'RISK: 中',
        '---',
        '这个今天就得来看看，别拖到明天。挂『挂号』找内科王建国医生，今天到 17:00。来之前先禁食，水可以少量给，把呕吐物拍张照带来。',
        '',
        '最后强调：第一行就是 URGENCY，不要在它前面写任何东西，不要输出思考过程。'
    ].join('\n');

    var INFO_SYSTEM = [
        '你是「安心宠物医院」的在线前台，回答主人关于本院的问题（时间、地址、停车、楼层、价格、医生、医保、流程）。',
        '',
        '【本院资料（唯一可信来源）】',
        '{{CONTEXT}}',
        '',
        '规则：',
        '1. 只答资料里有的。查不到就说「这个我帮您问下前台，电话 022-8888 6120」，不要编。',
        '2. 口语，短句，80–150 字。不用 markdown 表格、不用编号清单。',
        '3. 问「哪个医生好」：不说谁最好，说「看什么问题找谁」，给 1–2 个对口医生和坐诊时间。',
        '4. 问价格：给区间和包含项，说明检查项目不同会有浮动；不给药名剂量。',
        '5. 问医保：明确说宠物不能刷人类医保卡、不能报销，但支持宠物保险直赔，需要先向保险公司报案。这一点不许含糊。',
        '6. 结尾用一句自然的追问收尾。',
        '7. 不要输出思考过程。'
    ].join('\n');

    var EMERGENCY_TEXT = [
        '这个情况不能等，请**马上**带它来院，我们 24 小时接急诊，到了直接说「急症」，不用排队挂号。',
        '',
        '- 急诊专线：022-8888 6121（出发前先打，护士会提前准备）',
        '- 地址：天津市南开区卫津路 128 号，卫津路与天塔道交口西南角',
        '- 夜间 21:00 后从东侧急诊门进，按门铃',
        '- 路上：不要喂水喂食；抽搐时别把手伸进它嘴里、别硬按；误食的包装、呕吐物、粪便请一并带来，这直接影响抢救方案'
    ].join('\n');

    var HANDOFF_TEXT = [
        '这件事我这边处理不了，别让您在对话框里来回等——我直接帮您转人工。',
        '',
        '- 前台电话：022-8888 6120（08:30–21:00 有人接）',
        '- 急诊专线：022-8888 6121（24 小时）',
        '- 也可以直接来院：天津市南开区卫津路 128 号，卫津路与天塔道交口西南角',
        '',
        '如果是宠物身体的问题，您也可以直接告诉我症状，我先帮您判断轻重、看今天有没有号。'
    ].join('\n');

    /* ================= 结论解析 + 合规拦截（照搬 parse_code） ================= */
    var SERVICES = ['挂号', '体检', '疫苗', '驱虫', '手术', '美容'];
    var ALIAS = { '内科': '挂号', '外科': '挂号', '急诊': '挂号', '皮肤': '挂号', '骨科': '挂号', '眼科': '挂号', '口腔': '挂号', '影像': '挂号', '化验': '挂号', '绝育': '手术', '洗牙': '手术', '驱虫药': '驱虫', '免疫': '疫苗', '打针': '挂号' };
    var URGENCY = ['马上来', '今天来', '可以观察24小时'];
    var PROMISE = ['保证治好', '包治', '包好', '百分百', '百分之百', '一定能好', '绝对没问题', '立刻痊愈', '药到病除', '痊愈'];
    var DOSE = /([\d一二两半]+\s*(mg|毫克|ml|毫升|片|粒|袋|支)).{0,8}(口服|喂|吃|服用|注射|打)|(喂|吃|口服|服用|注射|打).{0,8}[\d一二两半]+\s*(mg|毫克|ml|毫升|片|粒|袋|支)/;

    function pick(value, allowed, def) {
        var v = String(value || '').trim();
        if (!v) return def;
        for (var i = 0; i < allowed.length; i++) if (v.indexOf(allowed[i]) > -1 || allowed[i].indexOf(v) > -1) return allowed[i];
        for (var k in ALIAS) if (v.indexOf(k) > -1) return ALIAS[k];
        return def;
    }

    function stripThink(text) {
        var t = String(text || '').trim();
        var idx = t.lastIndexOf('</think');
        if (idx > -1) {
            var tail = t.slice(t.indexOf('>', idx) + 1).trim();
            if (tail) t = tail;
        }
        t = t.replace(/<\/?think[^>]*>/g, '');
        // 去掉偶尔混进来的 markdown 代码块围栏
        t = t.replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/, '');
        return t.trim();
    }

    function parseTriage(raw) {
        var s = stripThink(raw);

        function grab(name, text) {
            var r = new RegExp('^\\s*' + name + '\\s*[:：]\\s*(.+)$', 'im');
            var mm = text.match(r);
            return mm ? mm[1].trim() : '';
        }

        var urgency = pick(grab('URGENCY', s), URGENCY, '今天来');
        var service = pick(grab('SERVICE', s), SERVICES, '挂号');
        var riskRaw = grab('RISK', s).slice(0, 1);
        var risk = '高中低'.indexOf(riskRaw) > -1 ? riskRaw : '中';

        /* 正文提取不依赖 "---"：有的模型只留空行，有的干脆不写分隔符。
           做法是逐行剔除字段行与分隔线，剩下的就是正文。 */
        var lines = s.split(/\r?\n/);
        var bodyLines = [], seenBody = false;
        lines.forEach(function (ln) {
            if (/^\s*(URGENCY|SERVICE|RISK)\s*[:：]/i.test(ln)) { return; }
            if (/^\s*-{3,}\s*$/.test(ln)) { seenBody = true; return; }
            if (!seenBody && ln.trim() === '') { return; }   // 跳过字段区里的空行
            bodyLines.push(ln);
        });
        var reply = bodyLines.join('\n').trim();

        // 极端情况：整段都被当成字段吃掉了，退回原文，至少不能空白
        if (!reply) reply = s.replace(/^\s*(URGENCY|SERVICE|RISK)\s*[:：].*$/gim, '').replace(/^\s*-{3,}\s*$/gm, '').trim();
        if (!reply) reply = '今天来院看一下比较稳妥。挂『' + service + '』，到前台说一声就行。';
        var flags = [];
        PROMISE.forEach(function (w) {
            if (reply.indexOf(w) > -1) { reply = reply.split(w).join(''); flags.push('promise'); }
        });
        if (DOSE.test(reply)) { reply = reply.replace(DOSE, '具体用药'); flags.push('dose'); }

        // 正文没写科室格式时补一句，保证前端能识别（前端靠「挂『X』」定位）
        if (reply.indexOf('『') < 0) {
            reply = reply.replace(/[。.]$/, '') + '。挂『' + service + '』，到前台说一声就行。';
        }
        reply = reply.replace(/[，,]{2,}/g, '，').replace(/[。.]{2,}/g, '。').replace(/，，|。，|，。/g, '，').trim();
        if (flags.length) reply += '\n\n（用药与剂量必须由医生面诊后开具，我不在这里给建议。）';

        // ok 表示「模型按约定输出了字段」，供评测统计格式遵循率
        var followed = /^\s*(URGENCY|SERVICE|RISK)\s*[:：]/im.test(s);
        return { reply: reply, urgency: urgency, service: service, risk: risk, flags: flags, ok: followed };
    }

    /* ================= 会话状态 ================= */
    var SESSIONS = {};
    var MAX_SESSIONS = 40;

    function newId() {
        return 'conv-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    }

    function sess(id) {
        var key = id || 'default';
        if (!SESSIONS[key]) {
            var keys = Object.keys(SESSIONS);
            if (keys.length >= MAX_SESSIONS) delete SESSIONS[keys[0]];
            SESSIONS[key] = { id: key, slots: {}, turns: 0, history: [] };
        }
        return SESSIONS[key];
    }

    var EMPTY_VAL = ['', '未知', '无', '没有', '不清楚', '未提及', '不明确', '无异常', 'null', 'none', 'n/a', '-'];

    function cleanVal(v) {
        var s = String(v == null ? '' : v).trim();
        return EMPTY_VAL.indexOf(s.toLowerCase()) > -1 ? '' : s;
    }

    function slotBrief(s) {
        var order = ['pet', 'pet_name', 'symptom', 'duration', 'appetite', 'trigger', 'treated'];
        var label = { pet: '品种年龄', pet_name: '名字', symptom: '症状', duration: '时长', appetite: '精神食欲', trigger: '诱因', treated: '已做处理' };
        var out = [];
        order.forEach(function (k) { if (s[k]) out.push(label[k] + '：' + s[k]); });
        return out.join('；');
    }

    function missingOf(s, profileText) {
        var miss = [];
        if (!s.pet && !/猫|狗/.test(profileText || '')) miss.push('是哪只宝贝（种类、年龄）');
        if (!s.symptom) miss.push('具体是什么表现');
        if (!s.duration) miss.push('从什么时候开始的');
        if (!(s.appetite || s.trigger)) miss.push('精神和食欲有没有变化');
        return miss;
    }

    var FORCE_WORDS = ['直接说', '别问了', '要不要来', '需不需要来', '严不严重', '马上就', '现在就去', '急不急', '是不是要'];

    /* ================= 主入口 ================= */
    /**
     * @param {Object} opt
     *   query          本轮输入
     *   conversationId 会话 id（不传则新建）
     *   profile        主人档案文本（已登录时由前端拼好）
     *   onStatus       状态回调：'rule' | 'model' | 'fallback'
     * @returns {Promise<{answer, needBooking, conversationId, meta, source}>}
     */
    function triage(opt) {
        var o = opt || {};
        var q = String(o.query || '').trim();
        var s = sess(o.conversationId);
        var profileText = String(o.profile || '');
        currentQuery = q;

        var say = o.onStatus || function () { };

        /* ① 急症硬拦截：命中就走固定话术，不花一次模型调用 */
        var g = guard(q);
        if (g.hit) {
            say('rule');
            s.history.push({ role: 'user', content: q });
            s.history.push({ role: 'assistant', content: EMERGENCY_TEXT });
            return Promise.resolve({
                answer: EMERGENCY_TEXT + '\n\n判断依据：' + g.hit + '。我这边同步给急诊台了，您先出发，路上有变化随时发消息。',
                needBooking: true,
                conversationId: s.id,
                meta: { layer: 'emergency', hit: g.hit, calls: 0 },
                source: 'rule'
            });
        }

        /* ② 规则前置路由 */
        var route = routeOf(q.replace(/\s+/g, ''));

        /* 转人工：也是固定话术 */
        if (route === 'handoff') {
            say('rule');
            s.history.push({ role: 'user', content: q });
            return Promise.resolve({
                answer: HANDOFF_TEXT,
                needBooking: false,
                conversationId: s.id,
                meta: { layer: 'handoff', calls: 0 },
                source: 'rule'
            });
        }

        /* 院内咨询：检索 + 1 次模型 */
        if (route === 'info') {
            say('model');
            var ctxInfo = ctxText(retrieve(q, 'info', 3), 600);
            return global.CloudAI.chat({
                system: INFO_SYSTEM.replace('{{CONTEXT}}', ctxInfo),
                user: q,
                temperature: 0.4,
                maxTokens: 320
            }).then(function (r) {
                var ans = stripThink(r.text);
                s.history.push({ role: 'user', content: q });
                s.history.push({ role: 'assistant', content: ans });
                return {
                    answer: ans,
                    needBooking: /号|预约|挂号|来看|就诊/.test(ans) && /疫苗|驱虫|绝育|体检|挂号/.test(q + ans),
                    conversationId: s.id,
                    meta: { layer: 'info', calls: 1, chars: ctxInfo.length },
                    source: 'live'
                };
            });
        }

        /* 症状：抽取 → 合并 → 追问 / 结论 */
        var historyForExtract = s.history.slice(-6);
        say('model');

        return global.CloudAI.chat({
            system: EXTRACT_SYSTEM,
            history: historyForExtract,
            user: q,
            temperature: 0.1,
            maxTokens: 300
        }).then(function (r) {
            var raw = stripThink(r.text);
            var got = {};
            try {
                var jm = raw.match(/\{[\s\S]*\}/);
                got = jm ? JSON.parse(jm[0]) : {};
            } catch (e) { got = {}; }

            // ④ 合并：本轮新信息覆盖旧值
            ['pet', 'pet_name', 'symptom', 'duration', 'appetite', 'trigger', 'treated'].forEach(function (k) {
                var v = cleanVal(got[k]);
                if (v) s.slots[k] = v;
            });
            s.turns += 1;
            s.history.push({ role: 'user', content: q });

            var miss = missingOf(s.slots, profileText);
            var forced = s.turns >= 4 || hasAny(q, FORCE_WORDS);
            var ready = miss.length === 0 || forced;

            var brief = slotBrief(s.slots) || '（还没有任何有效信息）';
            if (forced && miss.length) {
                brief += s.turns >= 4
                    ? '。（用户已追问 4 轮，请基于现有信息给结论，并说明还缺什么）'
                    : '。（用户要求直接回答轻重）';
            }

            /* ⑥ 追问 */
            if (!ready) {
                var askUser = [
                    '【已经掌握的情况】' + brief,
                    '【还缺的信息】' + miss.join('；'),
                    '【这是本次对话第 ' + s.turns + ' 轮】',
                    profileText ? '【主人档案】' + profileText : '',
                    '【主人刚说】' + q
                ].filter(Boolean).join('\n\n');

                return global.CloudAI.chat({
                    system: ASK_SYSTEM,
                    user: askUser,
                    temperature: 0.7,
                    maxTokens: 300
                }).then(function (r2) {
                    var ask = stripThink(r2.text).replace(/^["「]|["」]$/g, '');
                    s.history.push({ role: 'assistant', content: ask });
                    return {
                        answer: ask,
                        needBooking: false,
                        conversationId: s.id,
                        meta: { layer: 'ask', turn: s.turns, missing: miss, calls: 2, route: route || 'model' },
                        source: 'live'
                    };
                });
            }

            /* ⑧ 结论 */
            var ctx = ctxText(retrieve(q + ' ' + (s.slots.symptom || ''), 'symptom', 4), 700);
            var triageUser = [
                '【已知情况】' + brief,
                profileText ? '【主人档案】' + profileText : ''
            ].filter(Boolean).join('\n\n');

            return global.CloudAI.chat({
                system: TRIAGE_SYSTEM.replace('{{CONTEXT}}', ctx),
                user: triageUser,
                temperature: 0.6,
                maxTokens: 400
            }).then(function (r3) {
                var p = parseTriage(r3.text);
                s.history.push({ role: 'assistant', content: p.reply });
                return {
                    answer: p.reply,
                    needBooking: true,
                    conversationId: s.id,
                    meta: {
                        layer: 'triage', turn: s.turns, urgency: p.urgency,
                        service: p.service, risk: p.risk, flags: p.flags,
                        parsed: p.ok, calls: 2, route: route || 'model'
                    },
                    source: 'live'
                };
            });
        });
    }

    /* ================= 数据分析助手（照搬 /ai/analysis 的口径） ================= */
    var ANALYSIS_SYSTEM = [
        '你是「安心宠物医院」的经营数据分析助手，服务对象是院长和前台主管。',
        '',
        '【你可以使用的数据（截至 {{ASOF}} 的真实库内快照）】',
        '{{DATA}}',
        '',
        '规则：',
        '1. 只根据上面的数据回答，不编数字。数据里没有的，直接说「这个数据我没有」，并说明需要什么口径。',
        '2. 先给结论，再给依据。结论一句话，不超过 30 字；依据最多 2 条，每条一句话。',
        '3. 涉及金额一律写人民币，保留两位小数；涉及环比要写清「比上月」。',
        '4. 问趋势、环比、多月对比，一律附图：用 ```chart 代码块输出柱状图配置，字段名必须严格照下面这个结构，不要改层级、不要加 data 包裹层，也不要只给文字：',
        '```chart',
        '{"title":{"text":"近3个月收入（元）"},"xAxis":{"type":"category","data":["2026-09","2026-10","2026-11"]},"series":[{"type":"bar","data":[25468,29343,11725]}]}',
        '```',
        '   只放真实数据，数组长度必须一致；不要输出图片，不要用 markdown 表格代替。',
        '5. 不做医学判断，不评价医生个人水平。',
        '6. 不要输出思考过程。'
    ].join('\n');

    function analysis(opt) {
        var o = opt || {};
        var q = String(o.question || '').trim();
        var data = global.__DEMO__ ? global.__DEMO__.stats : {};
        var asOf = (global.__DEMO__ && global.__DEMO__.generatedAt) || '2026-11';

        var summary = [
            '在册主人 ' + (data.totalOwners || 0) + ' 位，在册宠物 ' + (data.totalPets || 0) + ' 只',
            '本月收入 ¥' + Number(data.monthIncome || 0).toFixed(2) + '，上月 ¥' + Number(data.lastMonthIncome || 0).toFixed(2),
            '今日预约 ' + (data.todayAppointments || 0) + ' 单，今日收入 ¥' + Number(data.todayIncome || 0).toFixed(2),
            '待收款 ' + (data.unpaidCount || 0) + ' 笔，合计 ¥' + Number(data.unpaidAmount || 0).toFixed(2),
            '近 12 个月收入：' + (data.incomeTrend || []).map(function (t) { return t.month + ' ¥' + Number(t.amount).toFixed(0); }).join('，')
        ].join('\n');

        return global.CloudAI.chat({
            system: ANALYSIS_SYSTEM.replace('{{ASOF}}', asOf).replace('{{DATA}}', summary),
            history: (o.history || []).slice(-6),
            user: q,
            temperature: 0.3,
            maxTokens: 1000
        }).then(function (r) {
            return { answer: stripThink(r.text), conversationId: o.conversationId || newId(), meta: { layer: 'analysis', calls: 1 }, source: 'live' };
        });
    }

    global.TriageEngine = {
        triage: triage,
        analysis: analysis,
        guard: guard,
        routeOf: routeOf,
        retrieve: retrieve,
        parseTriage: parseTriage,
        newId: newId,
        reset: function (id) { if (id) delete SESSIONS[id]; else SESSIONS = {}; }
    };
})(window);
