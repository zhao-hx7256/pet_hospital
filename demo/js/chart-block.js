/*
 * 把模型回答里的 ```chart / ```json / ```echarts 代码块解析成可渲染的柱状图。
 * 只做一件事：容错。模型每次给的结构都不一样，三种形状都得认。
 *   1) ECharts 标准：{ xAxis:{data:[]}, series:[{data:[]}] }
 *   2) 多包一层：    { data:{ axis:{data:[]}, series:[...] } }
 *   3) 扁平：        { categories:[], values:[] }
 * 认不出来就返回 null，调用方降级成代码块原文，不猜。
 */
(function (global) {
    'use strict';

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
        });
    }

    function pickCats(cfg) {
        if (!cfg || typeof cfg !== 'object') return null;
        var direct = cfg.categories || cfg.labels || cfg.x;
        if (Array.isArray(direct) && direct.length) return direct;

        var axis = cfg.xAxis || cfg.xaxis || (cfg.data && (cfg.data.axis || cfg.data.xAxis));
        if (Array.isArray(axis) && axis.length) {
            if (axis[0] && axis[0].data) return axis[0].data;
            if (typeof axis[0] === 'string' || typeof axis[0] === 'number') return axis;
        }
        if (axis && Array.isArray(axis.data)) return axis.data;

        var nested = cfg.data && cfg.data.axis;
        if (nested && Array.isArray(nested.data)) return nested.data;
        return null;
    }

    function pickSeries(cfg) {
        if (!cfg || typeof cfg !== 'object') return null;
        var vals = cfg.values || cfg.y || cfg.data && cfg.data.values;
        if (Array.isArray(vals) && vals.length) return vals;

        var s = cfg.series || (cfg.data && cfg.data.series);
        if (Array.isArray(s) && s.length) {
            var first = s[0];
            if (first && Array.isArray(first.data)) return first.data;
        }
        return null;
    }

    /* 返回 { title, cats, values } 或 null */
    function normalize(cfg) {
        if (typeof cfg === 'string') {
            try { cfg = JSON.parse(cfg); } catch (e) { return null; }
        }
        if (!cfg || typeof cfg !== 'object') return null;
        var cats = pickCats(cfg);
        var values = pickSeries(cfg);
        if (!Array.isArray(cats) || !Array.isArray(values)) return null;
        if (!cats.length || cats.length !== values.length) return null;
        var title = (cfg.title && (cfg.title.text || cfg.title)) || '';
        if (typeof title !== 'string') title = '';
        return { title: title, cats: cats, values: values };
    }

    function html(cfg) {
        var c = normalize(cfg);
        if (!c) return '';
        var nums = c.values.map(function (v) { return Number(v) || 0; });
        var max = Math.max.apply(null, nums.concat([1]));
        var bars = nums.map(function (v, i) {
            var pct = Math.max(v > 0 ? 4 : 0, Math.round(v / max * 100));
            return '<div class="cb-col" title="' + esc(c.cats[i] + '：' + v) + '">'
                + '<div class="cb-num">' + esc(v) + '</div>'
                + '<div class="cb-bar" style="height:' + pct + '%"></div>'
                + '<div class="cb-cat">' + esc(c.cats[i]) + '</div>'
                + '</div>';
        }).join('');
        return '<div class="cb"><div class="cb-title">' + esc(c.title || '') + '</div>'
            + '<div class="cb-wrap">' + bars + '</div></div>';
    }

    /* 被截断的 JSON：不是简单补一个 }，得按括号栈把该补的补上；
       截在字符串中间时先把引号收掉。补完还解析不了就返回 null。 */
    function autoClose(s) {
        var stack = [], inStr = false, escaped = false;
        for (var i = 0; i < s.length; i++) {
            var ch = s.charAt(i);
            if (inStr) {
                if (escaped) escaped = false;
                else if (ch === '\\') escaped = true;
                else if (ch === '"') inStr = false;
                continue;
            }
            if (ch === '"') inStr = true;
            else if (ch === '{' || ch === '[') stack.push(ch);
            else if (ch === '}' || ch === ']') stack.pop();
        }
        var tail = inStr ? '"' : '';
        for (var j = stack.length - 1; j >= 0; j--) tail += (stack[j] === '{' ? '}' : ']');
        return s + tail;
    }

    /* 从整段回答里剥离图表代码块，返回 { prose, charts } */
    function split(text) {
        var s = String(text == null ? '' : text);
        var charts = [];
        var out = s.replace(/```(chart|json|echarts)\s*\n([\s\S]*?)```/g, function (m, lang, body) {
            var cfg = null;
            try { cfg = JSON.parse(body.trim()); } catch (e) { cfg = null; }
            var h = cfg ? html(cfg) : '';
            if (h) { charts.push(h); return ''; }
            return m;   // 认不出来就保留原文，别假装成功
        });

        /* 模型被 max_tokens 截断时，末尾那道 ``` 不会出现。
           这里只处理「没有收尾围栏」的情况：把残块从正文里摘掉，
           从后往前逐个 } 位置试着补全，能解析就出图，否则整块丢弃，
           不要让半截 JSON 露给用户看。 */
        if ((out.match(/```/g) || []).length % 2 === 1) {
            out = out.replace(/```(chart|json|echarts)\s*\n([\s\S]*)$/, function (m, lang, body) {
                var fixed = autoClose(body.trim());
                try {
                    var h0 = html(fixed);
                    if (h0) { charts.push(h0); return ''; }
                } catch (e) { }

                var pos = body.length;
                for (var k = 0; k < 6 && pos > 0; k++) {
                    pos = body.lastIndexOf('}', pos - 1);
                    if (pos < 0) break;
                    try {
                        var h2 = html(body.slice(0, pos + 1));
                        if (h2) { charts.push(h2); return ''; }
                    } catch (e) { }
                }
                return '';
            });
        }

        /* 有的模型不写围栏，直接把 JSON 贴在末尾。这种也要认：
           从行首的最后一个 { 切开，能解析成图表就把前半段当正文。 */
        var m = out.match(/(^|\n)[ \t]*(\{[\s\S]*)$/);
        if (m) {
            var start = m.index + m[1].length;
            var bare = autoClose(out.slice(start).trim());
            try {
                var hb = html(bare);
                if (hb) {
                    out = out.slice(0, start);
                    charts.push(hb);
                }
            } catch (e) { }
        }

        return { prose: out.replace(/\n{3,}/g, '\n\n').trim(), charts: charts };
    }

    global.ChartBlock = { normalize: normalize, html: html, split: split };
})(window);
