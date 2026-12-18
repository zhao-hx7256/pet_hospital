/*
 * 交互式「裸工作流」运行器。
 * 直接调用 TriageEngine（规则层）+ CloudAI（模型），把原始返回摊开给人看。
 * 两个页面共用：入口卡片里用 compact，dify.html 里用完整版。
 */
(function (global) {
    'use strict';

    var CSS = ''
        + '.dr{font-size:13px;}'
        + '.dr-row{display:flex;gap:6px;}'
        + '.dr-in{flex:1;min-width:0;border:1px solid #DDE7E4;background:#fff;border-radius:7px;padding:7px 9px;font:inherit;font-size:12.5px;color:#123445;outline:none;}'
        + '.dr-in:focus{border-color:#0F766E;box-shadow:0 0 0 3px rgba(15,118,110,.10);}'
        + '.dr-in:disabled{background:#F5F8F7;color:#8FA3A0;}'
        + '.dr-go{border:0;background:#0F766E;color:#fff;border-radius:7px;padding:0 12px;font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;white-space:nowrap;}'
        + '.dr-go:hover{background:#0B5C56;}'
        + '.dr-go:disabled{background:#9CB8B3;cursor:default;}'
        + '.dr-presets{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;}'
        + '.dr-p{border:1px solid #E3EBE9;background:#F7FBFA;color:#3B5A57;border-radius:999px;padding:3px 9px;font:inherit;font-size:11.5px;cursor:pointer;}'
        + '.dr-p:hover{border-color:#B7D9D2;background:#EDF7F4;}'
        + '.dr-status{font-size:11.5px;color:#6B7F7C;margin-top:8px;min-height:16px;}'
        + '.dr-res{margin-top:10px;border-top:1px dashed #E3EBE9;padding-top:10px;}'
        + '.dr-meta{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:11.5px;color:#6B7F7C;margin-bottom:6px;}'
        + '.dr-b{font-size:11px;border-radius:999px;padding:1px 8px;border:1px solid;}'
        + '.dr-b.rule{color:#A4571A;background:#FDF1E6;border-color:#F3D6B8;}'
        + '.dr-b.live{color:#0B6B4F;background:#E9F7F1;border-color:#BCE3D5;}'
        + '.dr-b.replay{color:#5C6B75;background:#F1F4F6;border-color:#DCE3E8;}'
        + '.dr-b.err{color:#9B1C1C;background:#FDECEC;border-color:#F5C6C6;}'
        + '.dr-ans{white-space:pre-wrap;line-height:1.75;color:#22403C;max-height:190px;overflow:auto;}'
        + '.dr-raw{margin-top:8px;}'
        + '.dr-raw summary{font-size:11.5px;color:#0F766E;cursor:pointer;}'
        + '.dr-raw pre{margin-top:6px;background:#0B2B28;color:#D6F0EA;font-size:11px;line-height:1.7;padding:10px 12px;border-radius:7px;overflow:auto;max-height:240px;white-space:pre-wrap;word-break:break-word;}'
        + '.dr-tip{font-size:11px;color:#8A9C99;margin-top:6px;}'
        /* 图表：模型给的 chart 块用色块画出来，不引第三方库 */
        + '.cb{margin-top:10px;border:1px solid #E3EBE9;border-radius:8px;padding:10px 12px 10px;background:#FBFDFC;}'
        + '.cb-title{font-size:11.5px;color:#6B7F7C;margin-bottom:8px;}'
        + '.cb-wrap{display:flex;align-items:flex-end;gap:8px;height:126px;}'
        + '.cb-col{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;}'
        + '.cb-num{font-size:10.5px;color:#3B5A57;margin-bottom:3px;}'
        + '.cb-bar{width:100%;max-width:54px;background:linear-gradient(180deg,#17A08F,#0F766E);border-radius:4px 4px 0 0;}'
        + '.cb-cat{font-size:10.5px;color:#8A9C99;margin-top:6px;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;}'
        + '.dr-link{display:inline-block;margin-top:8px;font-size:11.5px;color:#0F766E;text-decoration:none;}'
        + '.dr-link:hover{text-decoration:underline;}'
        + '.dr-full .dr-ans{max-height:none;}';

    var injected = false;
    function injectCSS() {
        if (injected) return;
        injected = true;
        var s = document.createElement('style');
        s.textContent = CSS;
        document.head.appendChild(s);
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
        });
    }

    /* 每个页面 60 秒最多跑 3 次：额度是有限的，被刷空就演示不了 */
    var win = { start: 0, n: 0 };
    function allowed() {
        var now = Date.now();
        if (!win.start || now - win.start > 60000) { win.start = now; win.n = 0; }
        if (win.n >= 3) return false;
        win.n += 1;
        return true;
    }

    var PRESETS = {
        triage: [
            '我家猫蹲猫砂盆好久，一点尿都尿不出来',
            '三岁英短，吐黄水三次，今天早上开始的，一直趴着不吃',
            '绝育手术大概多少钱',
            '我要投诉上次的收费'
        ],
        analysis: [
            '最近三个月收入趋势怎么样？',
            '这个月收入和上月比怎么样？',
            '现在有多少待收款的账单？'
        ]
    };

    /* 原文里的 **强调** 转成粗体，其余保持原样；JSON 里仍是未处理的原文 */
    function fmt(text) {
        return esc(text).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    }

    function badgeOf(r) {
        var calls = (r.meta && typeof r.meta.calls === 'number') ? r.meta.calls : null;
        if (r.source === 'replay') return ['replay', '实录回放'];
        if (r.source === 'live') return ['live', '实时推理'];
        if (calls === 0) return ['rule', '规则拦截'];
        return ['replay', '实录回放'];
    }

    /* 回答里的 chart 代码块渲染成柱状图；不认识的块保留原文，不假装成功 */
    function bodyHtml(answer) {
        if (!global.ChartBlock) return fmt(answer);
        var s = global.ChartBlock.split(answer);
        return '<div class="dr-ans">' + fmt(s.prose) + '</div>' + s.charts.join('');
    }

    function mount(el, opt) {
        injectCSS();
        var o = opt || {};
        var kind = o.kind === 'analysis' ? 'analysis' : 'triage';
        var compact = !!o.compact;
        var cid = null;                       // 懒创建：一次会话内保留上下文
        var running = false;

        var wrap = document.createElement('form');
        wrap.className = 'dr' + (compact ? '' : ' dr-full');
        wrap.innerHTML = ''
            + '<div class="dr-row">'
            + '  <input class="dr-in" type="text" autocomplete="off" placeholder="'
            + esc(o.placeholder || (kind === 'triage' ? '说一句症状，或问个院内问题' : '问一句经营数据')) + '">'
            + '  <button class="dr-go" type="submit">跑一次</button>'
            + '</div>'
            + '<div class="dr-presets"></div>'
            + '<div class="dr-status"></div>'
            + '<div class="dr-out"></div>';

        el.appendChild(wrap);

        var input = wrap.querySelector('.dr-in');
        var go = wrap.querySelector('.dr-go');
        var presets = wrap.querySelector('.dr-presets');
        var status = wrap.querySelector('.dr-status');
        var out = wrap.querySelector('.dr-out');

        /* 卡片里先给一句话，否则只有输入框，看不出这是能跑的 */
        if (compact) status.textContent = '点一个示例，或自己写一句 —— 会真的跑一次，结果显示在下方。';

        (o.presets || PRESETS[kind]).forEach(function (q) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'dr-p';
            b.textContent = q.length > 16 ? q.slice(0, 15) + '…' : q;
            b.title = q;
            b.addEventListener('click', function () {
                input.value = q;
                input.focus();
                run();
            });
            presets.appendChild(b);
        });

        wrap.addEventListener('submit', function (e) {
            e.preventDefault();
            run();
        });

        function run() {
            if (running) return;
            var q = String(input.value || '').trim();
            if (!q) { status.textContent = '先写一句话，或者点上面的例子。'; return; }
            if (!allowed()) {
                status.innerHTML = '这个页面 60 秒内最多跑 3 次（模型额度有限）。稍等一下，或到主人端继续试。';
                return;
            }
            if (!global.TriageEngine) {
                status.textContent = '引擎没加载成功，刷新页面再试。';
                return;
            }

            running = true;
            go.disabled = true;
            input.disabled = true;
            out.innerHTML = '';
            status.textContent = '正在跑…';

            var t0 = (global.performance && performance.now) ? performance.now() : Date.now();
            var p = kind === 'triage'
                ? global.TriageEngine.triage({
                    query: q,
                    conversationId: cid,
                    onStatus: function (s) {
                        status.textContent = s === 'rule' ? '规则命中，不调用模型…' : (s === 'model' ? '模型推理中…' : '走兜底…');
                    }
                })
                : global.TriageEngine.analysis({ question: q, conversationId: cid });

            p.then(function (r) {
                cid = r.conversationId || cid;
                var ms = Math.round(((global.performance && performance.now) ? performance.now() : Date.now()) - t0);
                var b = badgeOf(r);
                var calls = (r.meta && typeof r.meta.calls === 'number') ? r.meta.calls : null;
                status.textContent = '';
                out.innerHTML = ''
                    + '<div class="dr-res">'
                    + '  <div class="dr-meta"><span class="dr-b ' + b[0] + '">' + b[1] + '</span>'
                    + '    <span>' + ms + ' ms</span>'
                    + (calls === null ? '' : '<span>' + calls + ' 次模型调用</span>')
                    + (r.needBooking ? '<span>建议挂号</span>' : '') + '</div>'
                    + '  ' + bodyHtml(r.answer)
                    + '  <details class="dr-raw"><summary>看接口原始返回（JSON）</summary><pre>'
                    + esc(JSON.stringify({
                        answer: r.answer, source: r.source, needBooking: !!r.needBooking,
                        meta: r.meta || null, ms: ms
                    }, null, 2))
                    + '</pre></details>'
                    + (compact ? '<a class="dr-link" href="dify.html?v=20261219c">看这个结果对应哪几个节点 →</a>' : '')
                    + '</div>';
            }).catch(function (e) {
                var msg = (e && e.message) || String(e);
                status.textContent = '';
                out.innerHTML = '<div class="dr-res"><div class="dr-meta"><span class="dr-b err">调用失败</span></div>'
                    + '<div class="dr-ans">' + fmt(msg) + '</div>'
                    + '<div class="dr-tip">这通常是网络或额度问题；演示环境不会假装成功。急症、投诉这类规则路径不消耗额度，随时可以再跑。</div></div>';
            }).then(function () {
                running = false;
                go.disabled = false;
                input.disabled = false;
            });
        }
    }

    global.DifyRunner = { mount: mount };
})(window);
