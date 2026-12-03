/* ============================================================
   AI 助手抽屉组件
   用法：
     const chat = App.aiChat({
         kind: 'triage',              // triage | analysis
         title: '智能导诊助手',
         subtitle: '描述症状，帮你判断挂什么科',
         intro: '……',
         suggestions: ['……'],
         placeholder: '……',
         onApply: function (answer) {}   // 可选：回答下方出现一个「采纳」按钮
     });
     chat.open();
   ============================================================ */
(function (global) {
    'use strict';

    /** 段落/列表/粗体/行内代码：先转义再处理，避免 XSS */
    function textToHtml(text) {
        const esc = global.App.escapeHtml(text);
        const inline = s => s
            .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
            .replace(/`([^`]+)`/g, '<code>$1</code>');

        const out = [];
        let list = null;
        String(esc).split(/\r?\n/).forEach(function (line) {
            const t = line.trim();
            if (/^([-*•]|\d+\.)\s+/.test(t)) {
                if (!list) list = [];
                list.push('<li>' + inline(t.replace(/^([-*•]|\d+\.)\s+/, '')) + '</li>');
                return;
            }
            if (list) { out.push('<ul>' + list.join('') + '</ul>'); list = null; }
            if (t === '') out.push('<div class="ai-gap"></div>');
            else out.push('<p>' + inline(t) + '</p>');
        });
        if (list) out.push('<ul>' + list.join('') + '</ul>');
        return out.join('');
    }

    /**
     * Dify 的数据分析应用会吐一段 echarts 配置。
     * 这里只用它里面的 xAxis.data + series[0].data 画一个原生柱状图，
     * 不引第三方图表库；解析不了就原样显示成代码块。
     */
    function chartHtml(cfg) {
        if (!cfg || typeof cfg !== 'object') return '';

        /* 模型不一定会严格照 echarts 的字段名输出，实测见过三种写法：
           1) {xAxis:{data:[...]}, series:[{data:[...]}]}          —— echarts 标准
           2) {type:'bar', data:{axis:{data:[...]}, series:[...]}} —— 多套了一层 data
           3) {categories:[...], values:[...]}                     —— 自造扁平结构
           三种都收，否则模型换个写法图就变成一坨代码块。 */
        const box = (cfg.data && typeof cfg.data === 'object' && !Array.isArray(cfg.data)) ? cfg.data : cfg;
        const axis = box.xAxis || box.axis || cfg.xAxis || cfg.axis;

        let cats = Array.isArray(axis) ? (axis[0] && axis[0].data) : (axis && axis.data);
        if (!Array.isArray(cats)) cats = box.categories || cfg.categories || box.x || cfg.x;

        const series = box.series || cfg.series;
        let vals = (Array.isArray(series) && series[0]) ? series[0].data : null;
        if (!Array.isArray(vals)) vals = (series && Array.isArray(series.data)) ? series.data : null;
        if (!Array.isArray(vals)) vals = box.values || cfg.values || box.y || cfg.y;

        if (!Array.isArray(cats) || !Array.isArray(vals) || !cats.length || !vals.length) return '';

        const title = (cfg.title && cfg.title.text) || (box.title && box.title.text) || '';

        const nums = vals.map(v => Number(v) || 0);
        const max = Math.max.apply(null, nums.concat([1]));

        const bars = cats.map(function (c, i) {
            const h = Math.max(3, Math.round(nums[i] / max * 100));
            return '<div class="ai-bar-item">' +
                '<div class="ai-bar-val">' + global.App.escapeHtml(String(nums[i])) + '</div>' +
                '<div class="ai-bar" style="height:' + h + '%"></div>' +
                '<div class="ai-bar-label">' + global.App.escapeHtml(String(c)) + '</div>' +
                '</div>';
        }).join('');

        return '<div class="ai-chart">' +
            (title ? '<div class="ai-chart-title">' + global.App.escapeHtml(title) + '</div>' : '') +
            '<div class="ai-bar-wrap">' + bars + '</div></div>';
    }

    function blockToHtml(lang, code) {
        const body = String(code).trim();
        /* chart / echarts / json 三种标记都要认：提示词要求模型写 ```chart，
           历史上 Dify 版吐的是 ```echarts，模型有时也直接 ```json。
           只认其中一种，图就会退化成一段代码块（这是之前真实踩到的坑）。 */
        if (lang === 'chart' || lang === 'echarts' || lang === 'json') {
            try {
                const html = chartHtml(JSON.parse(body));
                if (html) return html;
            } catch (e) { /* 解析失败就按代码块显示 */ }
        }
        return '<pre class="ai-pre"><code>' + global.App.escapeHtml(body) + '</code></pre>';
    }

    /** 支持 ```代码块```（含 echarts 图表） */
    function renderMarkdown(text) {
        const raw = String(text || '');
        const parts = [];
        const re = /```([a-zA-Z]*)\r?\n([\s\S]*?)```/g;
        let last = 0;
        let m;
        while ((m = re.exec(raw)) !== null) {
            if (m.index > last) parts.push(textToHtml(raw.slice(last, m.index)));
            parts.push(blockToHtml((m[1] || '').toLowerCase(), m[2]));
            last = m.index + m[0].length;
        }
        if (last < raw.length) parts.push(textToHtml(raw.slice(last)));
        return parts.join('') || '<p></p>';
    }

    function aiChat(options) {
        const opts = options || {};
        const kind = opts.kind === 'analysis' ? 'analysis' : 'triage';
        const endpoint = kind === 'analysis' ? '/ai/analysis' : '/ai/triage';
        const storeKey = 'aiConv:' + kind;
        // 导诊场景可以把主人手机号带上，后端据此查档案，"老客户"才有上次就诊可聊
        const needIdentify = kind === 'triage' && opts.identify !== false;
        const phoneKey = 'aiPhone:triage';

        let convId = '';
        let busy = false;
        let lastType = '';   // 本段对话里最近一次识别出的科室（如"疫苗"）

        const root = document.createElement('div');
        root.className = 'ai-root';
        root.innerHTML = `
            <div class="ai-mask" data-act="close"></div>
            <aside class="ai-drawer" role="dialog" aria-modal="true">
                <header class="ai-head">
                    <div class="ai-head-text">
                        <div class="ai-title">${global.App.escapeHtml(opts.title || 'AI 助手')}</div>
                        <div class="ai-sub">${global.App.escapeHtml(opts.subtitle || '')}</div>
                    </div>
                    <div class="ai-head-actions">
                        <button class="ai-link" data-act="reset">新对话</button>
                        <button class="ai-close" data-act="close" aria-label="关闭">&times;</button>
                    </div>
                </header>
                ${needIdentify ? `
                <div class="ai-identify">
                    <input class="ai-id-input" inputmode="numeric" maxlength="20"
                        placeholder="主人手机号（选填，输入后可认出老客户）">
                    <button class="ai-id-btn" type="button" data-act="identify">识别</button>
                </div>` : ''}
                <div class="ai-body"></div>
                <div class="ai-suggests"></div>
                <div class="ai-foot">
                    <textarea class="ai-input" rows="2"
                        placeholder="${global.App.escapeHtml(opts.placeholder || '输入你的问题…')}"></textarea>
                    <button class="ai-send" data-act="send">发送</button>
                </div>
                <div class="ai-tip">${global.App.escapeHtml(opts.tip || '由 Dify 提供 · 结果仅供参考')}</div>
            </aside>`;
        document.body.appendChild(root);

        const body = root.querySelector('.ai-body');
        const input = root.querySelector('.ai-input');
        const sendBtn = root.querySelector('.ai-send');
        const suggestBox = root.querySelector('.ai-suggests');
        const idInput = root.querySelector('.ai-id-input');

        function currentPhone() {
            return idInput ? String(idInput.value || '').replace(/\D/g, '').slice(0, 20) : '';
        }

        /* ---------------- 气泡 ---------------- */
        function scrollBottom() { body.scrollTop = body.scrollHeight; }

        function addBubble(cls, html) {
            const el = document.createElement('div');
            el.className = 'ai-msg ' + cls;
            el.innerHTML = html;
            body.appendChild(el);
            scrollBottom();
            return el;
        }

        function addUser(text) {
            addBubble('ai-user', global.App.escapeHtml(text));
        }

        function addBot(answer) {
            return addBubble('ai-bot', renderMarkdown(answer));
        }

        function addError(msg) {
            return addBubble('ai-error', global.App.escapeHtml(msg));
        }

        function addTyping() {
            addBubble('ai-bot ai-typing',
                '<span class="ai-dot"></span><span class="ai-dot"></span><span class="ai-dot"></span>');
            return body.lastElementChild;
        }

        /* ---------------- 欢迎语 & 快捷问题 ---------------- */
        function renderIntro() {
            body.innerHTML = '';
            suggestBox.innerHTML = '';
            lastType = '';   // 新对话，之前的科室作废
            if (opts.intro) addBot(opts.intro);
            (opts.suggestions || []).forEach(function (s) {
                const b = document.createElement('button');
                b.className = 'ai-chip';
                b.type = 'button';
                b.textContent = s;
                b.addEventListener('click', function () { send(s); });
                suggestBox.appendChild(b);
            });
        }

        /* ---------------- 发送 ---------------- */
        async function send(text) {
            const q = String(text || '').trim();
            if (!q || busy) return;

            busy = true;
            sendBtn.disabled = true;
            input.value = '';
            suggestBox.innerHTML = '';
            addUser(q);
            const typing = addTyping();

            try {
                const payload = kind === 'analysis'
                    ? { question: q, conversationId: convId }
                    : { query: q, conversationId: convId, phone: currentPhone() };
                const r = await global.App.api(endpoint, { method: 'POST', body: payload });

                typing.remove();
                convId = r.conversationId || convId;
                if (convId) sessionStorage.setItem(storeKey, convId);

                // 记住这段对话里最近一次提到的科室：后面几轮只说"帮您约"、不再重复科室名时，
                // 按钮点下去仍然知道该填哪个服务类型
                if (typeof opts.detectType === 'function') {
                    const t = opts.detectType(r.answer);
                    if (t) lastType = t;
                }

                const bubble = addBot(r.answer);

                /* 标清这条回答是「现场推理」还是「实录回放」，不让人误会 */
                if (r.source) {
                    const tag = document.createElement('div');
                    const live = r.source === 'live';
                    const rule = r.source === 'rule';
                    tag.className = 'ai-src' + (live ? ' live' : '') + (rule ? ' rule' : '');
                    tag.textContent = live ? '实时推理' : (rule ? '规则拦截' : '实录回放');
                    tag.title = live ? '本轮由大模型现场生成'
                        : (rule ? '命中急症或转人工规则，不调用模型，0 延迟'
                                : '模型额度不可用时回放已存档的真实对话');
                    bubble.insertBefore(tag, bubble.firstChild);
                }

                // 只有后端判断"这条建议需要挂号/预约"时才显示按钮；
                // 打招呼、停车、楼层、医保这类纯咨询不给按钮
                if (typeof opts.onApply === 'function' && r.needBooking === true) {
                    const bar = document.createElement('div');
                    bar.className = 'ai-apply';
                    const btn = document.createElement('button');
                    btn.className = 'btn-sm btn-primary';
                    btn.type = 'button';
                    btn.textContent = (opts.applyLabel || '采纳这条建议')
                        + (lastType ? '（' + lastType + '）' : '');
                    btn.addEventListener('click', function () {
                        opts.onApply(r.answer, bubble, lastType);
                    });
                    bar.appendChild(btn);
                    bubble.appendChild(bar);
                    scrollBottom();
                }
            } catch (err) {
                typing.remove();
                addError(err.message || '请求失败');
                addBubble('ai-hint', '可以换个说法再试一次；如果一直失败，说明助手暂时不可用，请手动操作。');
            } finally {
                busy = false;
                sendBtn.disabled = false;
                input.focus();
            }
        }

        /* ---------------- 事件 ---------------- */
        root.addEventListener('click', function (e) {
            const act = e.target.closest('[data-act]');
            if (!act) return;
            const a = act.dataset.act;
            if (a === 'close') close();
            else if (a === 'send') send(input.value);
            else if (a === 'identify') {
                // 识别 = 用这个手机号重新开一段对话，并让助手先打招呼
                if (idInput) sessionStorage.setItem(phoneKey, currentPhone());
                convId = '';
                sessionStorage.removeItem(storeKey);
                renderIntro();
                send('你好');
            }
            else if (a === 'reset') {
                convId = '';
                sessionStorage.removeItem(storeKey);
                renderIntro();
                input.focus();
            }
        });

        if (idInput) {
            idInput.addEventListener('blur', function () {
                sessionStorage.setItem(phoneKey, currentPhone());
            });
            idInput.addEventListener('keydown', function (e) {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    const btn = root.querySelector('[data-act="identify"]');
                    if (btn) btn.click();
                }
            });
        }

        input.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send(input.value);
            }
        });

        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && root.classList.contains('active')) close();
        });

        /* ---------------- 开关 ---------------- */
        function open() {
            root.classList.add('active');
            document.body.classList.add('ai-open');
            if (idInput && !idInput.value) {
                idInput.value = sessionStorage.getItem(phoneKey) || '';
            }
            if (!body.children.length) renderIntro();
            setTimeout(function () { input.focus(); }, 120);
        }

        function close() {
            root.classList.remove('active');
            document.body.classList.remove('ai-open');
        }

        return { open: open, close: close, send: send };
    }

    global.App = global.App || {};
    global.App.aiChat = aiChat;
})(window);
