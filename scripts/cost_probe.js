/**
 * 导诊成本探针
 *
 * 直接调用 Dify 的 chat-messages 接口，实测 token 与耗时，结果用于成本模型
 * （docs/PRD 第 12 章）。只读，不写数据库。
 *
 * 用法：
 *   npm run cost            # 跑内置的 4 类场景
 *   npm run cost -- 追问    # 只跑多轮
 *
 * 为什么不用后端接口：后端会注入主人档案，成本随登录用户变化；
 * 这里用固定 query 直连 Dify，测的是"工作流本身的成本下限"。
 */
require('dotenv').config();

const BASE = (process.env.DIFY_BASE_URL || 'http://localhost/v1').replace(/\/+$/, '');
const KEY = process.env.DIFY_TRIAGE_KEY;

if (!KEY) {
    console.error('缺少 DIFY_TRIAGE_KEY，请检查 .env');
    process.exit(1);
}

/** 单次场景：覆盖"不调模型 / 短回答 / 长回答"三种成本形态 */
const SINGLE = [
    { tag: '急症拦截（规则命中）', q: '我家狗被车撞了，现在后腿动不了，还在流血' },
    { tag: '院内咨询', q: '绝育手术多少钱，需要提前准备什么' },
    { tag: '普通问诊', q: '我家猫吐了两天，不太吃东西，13岁了，需要去医院吗' }
];

/** 多轮：测最坏情况（追问到上限）的累计成本 */
const MULTI = [
    '我家猫吐了两天，不太吃东西',
    '13岁，英短，精神还可以，就是吃完就吐',
    '吐的是没消化的猫粮，没有血',
    '那需要现在去医院吗'
];

const money = n => `¥${Number(n).toFixed(4)}`;

async function chat(query, conversationId = '') {
    const t0 = Date.now();
    const r = await fetch(`${BASE}/chat-messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            inputs: {}, query, response_mode: 'blocking',
            user: 'cost-probe', conversation_id: conversationId
        })
    });
    const j = await r.json();
    if (j.code) throw new Error(j.message || JSON.stringify(j));
    return { j, ms: Date.now() - t0, usage: (j.metadata && j.metadata.usage) || {} };
}

(async () => {
    const onlyMulti = process.argv.includes('追问');
    let total = 0, tokens = 0;

    if (!onlyMulti) {
        console.log('\n单次场景');
        console.log('场景'.padEnd(20), '耗时'.padStart(7), '输入'.padStart(7), '输出'.padStart(6), '合计'.padStart(7), '成本'.padStart(11));
        for (const c of SINGLE) {
            const { ms, usage } = await chat(c.q);
            const t = Number(usage.total_tokens || 0);
            total += Number(usage.total_price || 0);
            tokens += t;
            console.log(
                c.tag.padEnd(20),
                `${(ms / 1000).toFixed(2)}s`.padStart(7),
                String(usage.prompt_tokens || 0).padStart(7),
                String(usage.completion_tokens || 0).padStart(6),
                String(t).padStart(7),
                money(usage.total_price || 0).padStart(11)
            );
        }
    }

    console.log('\n多轮追问（同一 conversation）');
    let cid = '';
    let multiTokens = 0, multiCost = 0, t0 = Date.now();
    for (let i = 0; i < MULTI.length; i++) {
        const { j, usage } = await chat(MULTI[i], cid);
        cid = j.conversation_id || cid;
        multiTokens += Number(usage.total_tokens || 0);
        multiCost += Number(usage.total_price || 0);
        console.log(`  第 ${i + 1} 轮  ${String(usage.total_tokens || 0).padStart(6)} token  ${money(usage.total_price || 0)}`);
    }
    const multiMs = Date.now() - t0;

    const allTokens = tokens + multiTokens;
    const allCost = total + multiCost;

    console.log('\n小结');
    console.log(`  4 轮整场：${multiTokens} token，${money(multiCost)}，${(multiMs / 1000).toFixed(1)}s`);
    if (allTokens > 0) {
        console.log(`  反推混合单价：¥${(allCost / allTokens * 1e6).toFixed(2)} / 百万 token`);
    }
    console.log(`  按日均 10 / 50 / 200 次会话估算月成本：` +
        `¥${(0.008 * 10 * 30).toFixed(0)} / ¥${(0.008 * 50 * 30).toFixed(0)} / ¥${(0.008 * 200 * 30).toFixed(0)}`);
    console.log('');
})().catch(e => {
    console.error('测量失败：', e.message);
    process.exit(1);
});
