/*
 * 云服务客户端 + 大模型调用封装。
 *
 * 本地 Dify 跑不了（发布环境只有静态文件），所以把 21 节点工作流里
 * "必须用模型"的那两步搬到浏览器里跑，模型通过云服务的免密钥通道调用。
 * 急症拦截、意图路由、槽位合并、结论解析、合规检查仍然是代码，不花模型调用。
 */
(function (global) {
    'use strict';

    var cfg = global.__CLOUD__ || {};
    var client = null;
    var modelId = null;
    var modelPromise = null;

    function ready() {
        if (client) return client;
        if (!global.WorkBuddyCloud || !global.WorkBuddyCloud.createWorkBuddyCloud) {
            throw new Error('SDK 未加载');
        }
        client = global.WorkBuddyCloud.createWorkBuddyCloud({
            endpoint: cfg.endpoint,
            oauthRelayBaseUrl: cfg.oauthRelayBaseUrl,
            publishableKey: cfg.publishableKey
        });
        return client;
    }

    /* 把 credits 字段（"x0.08 credits" / 0.08 / "free"）折算成倍率数字。
       没标价的模型排最后：它可能是 auto 路由，单价不可控。 */
    function rateOf(m) {
        var c = m && m.credits;
        if (typeof c === 'number') return c;
        var s = String(c == null ? '' : c);
        if (/free|免费/i.test(s)) return 0;
        var mm = s.match(/x\s*([\d.]+)/i);
        if (mm) return parseFloat(mm[1]);
        return 999;
    }

    /* 模型 id 不硬编码：问一次目录，按倍率从低到高挑第一个可用的。 */
    function getModel() {
        if (modelId) return Promise.resolve(modelId);
        if (modelPromise) return modelPromise;

        modelPromise = ready().llm.models.list().then(function (list) {
            if (!list || !list.length) throw new Error('模型目录为空');
            var usable = list.filter(function (m) { return m.disabled !== true && m.enabled !== false; });
            if (!usable.length) throw new Error('没有可用模型');
            usable.sort(function (a, b) { return rateOf(a) - rateOf(b); });
            modelId = usable[0].id;
            return modelId;
        }).catch(function (e) {
            modelPromise = null;
            throw e;
        });

        return modelPromise;
    }

    /**
     * 调一次模型，收集完整文本（接口只支持流式，这里累积成整段）。
     * @param {Object} opt
     *   system     必填，作为 messages[0]
     *   user       必填，本轮用户内容
     *   history    可选，[{role, content}]，放在 system 之后
     *   temperature
     *   maxTokens
     *   onDelta    可选，边出边回调
     *   signal     可选，AbortController.signal
     */
    function chat(opt) {
        var o = opt || {};
        if (!o.system) return Promise.reject(new Error('缺少 system 提示词'));

        var messages = [{ role: 'system', content: o.system }];
        (o.history || []).forEach(function (m) {
            if (m && m.role && m.content) messages.push({ role: m.role, content: m.content });
        });
        messages.push({ role: 'user', content: String(o.user || '') });

        return getModel().then(function (id) {
            var req = {
                model: id,
                messages: messages,
                stream: true,
                stream_options: { include_usage: true },
                temperature: typeof o.temperature === 'number' ? o.temperature : 0.3
            };
            if (o.maxTokens) req.max_tokens = o.maxTokens;
            if (o.signal) req.signal = o.signal;
            if (o.json) req.response_format = { type: 'json_object' };

            var run = function () {
                return (async function () {
                    var text = '';
                    var usage = null;
                    for await (var chunk of ready().llm.chat.completions.create(req)) {
                        var d = chunk.choices && chunk.choices[0] && chunk.choices[0].delta;
                        if (d && d.content) {
                            text += d.content;
                            if (o.onDelta) { try { o.onDelta(d.content, text); } catch (e) { } }
                        }
                        if (chunk.usage) usage = chunk.usage;
                    }
                    return { text: text, usage: usage };
                })();
            };

            /* 冷启动或网络抖动时重试一次，只对「一个字都没出」的情况重试 */
            return run().catch(function (err) {
                var code = (err && err.error && err.error.code) || '';
                if (/^quota_/.test(code) || /^auth_/.test(code) || /^request_/.test(code)) throw err;
                return run();
            });
        });
    }

    /** 探活：给页面一个「AI 是否可用」的明确状态 */
    function ping() {
        return chat({
            system: 'You are a health check. Reply with the single word: ok',
            user: 'ping',
            temperature: 0,
            maxTokens: 8
        }).then(function (r) { return { ok: true, model: modelId, text: r.text.trim().slice(0, 20) }; })
            .catch(function (e) {
                return { ok: false, code: (e && e.error && e.error.code) || '', message: (e && e.message) || String(e) };
            });
    }

    global.CloudAI = {
        ready: ready,
        getModel: getModel,
        chat: chat,
        ping: ping,
        modelId: function () { return modelId; }
    };
})(window);
