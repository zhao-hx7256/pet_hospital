/**
 * 院内 FAQ 规则匹配。
 *
 * 命中逻辑：把 FAQ 的关键词逐个在用户原话里做子串匹配，命中越多分越高。
 * 纯症状描述（吐、拉稀、抽搐、尿不出……）先被"症状护栏"拦下，
 * 不允许被 FAQ 自动回复，避免把医疗问题当成院内咨询打发走。
 */
const settings = require('./settings');

// 出现这些词说明用户在描述病情，不是纯院内咨询
const SYMPTOM_GUARD = /吐|呕|拉稀|腹泻|便血|血便|抽搐|尿不出|尿闭|喘|不吃|不喝|精神差|发烧|外伤|流血|误食|红肿|掉毛|瘙痒|咳嗽|打喷嚏|站不起来|瘫|瘸|拐/;

/**
 * @returns {{faq: object, score: number}|null}
 */
async function match(text) {
    const t = String(text || '').trim();
    if (!t) return null;
    if (SYMPTOM_GUARD.test(t)) return null;

    const faqs = await settings.listFaqs(true);
    let best = null;
    for (const f of faqs) {
        const kws = String(f.keywords || '').split(',').map(s => s.trim()).filter(Boolean);
        let score = 0;
        for (const k of kws) {
            if (k && t.includes(k)) score += 1;
        }
        if (!score) continue;
        if (!best || score > best.score) best = { faq: f, score };
    }
    return best;
}

module.exports = { match, SYMPTOM_GUARD };
