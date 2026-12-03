/**
 * 导诊助手多轮对话验收脚本（打真实接口，会真的调 Dify + 大模型）。
 *
 * 覆盖四种典型场景：
 *   1. 老客户打招呼 —— 应该认出人、提上次就诊、关心恢复
 *   2. 新客户打招呼 —— 不应该装熟，直接问需求
 *   3. 症状咨询     —— 应该逐轮追问，信息够了才给科室
 *   4. 院内咨询     —— 停车/楼层/医保/医生，应该查知识库答对
 *
 * 用法：npm run test:triage           （默认 http://localhost:3000）
 *       BASE=http://localhost:3000 npm run test:triage
 * 依赖：后端已启动、Dify 可用。单轮可能 10–30 秒，整套约 3–5 分钟。
 */
const BASE = process.env.BASE || 'http://localhost:3000';

async function api(path, { method = 'GET', body, token } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(BASE + path, {
        method, headers, body: body ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
    return { status: res.status, data };
}

let pass = 0;
let fail = 0;

function check(name, ok, detail) {
    if (ok) { pass++; console.log(`  ✅ ${name}`); }
    else { fail++; console.log(`  ❌ ${name}${detail ? ' → ' + detail : ''}`); }
}

/** 跑一段多轮对话，返回每轮回答 */
async function talk(token, label, phone, turns) {
    console.log(`\n──────── ${label}（手机号 ${phone || '未提供'}）────────`);
    let convId = '';
    const answers = [];
    const bookings = [];   // 每轮是否该显示「按建议新建预约」
    for (const q of turns) {
        const t0 = Date.now();
        const r = await api('/api/ai/triage', {
            method: 'POST', token,
            body: { query: q, phone, conversationId: convId }
        });
        const cost = ((Date.now() - t0) / 1000).toFixed(1);
        if (r.status !== 200) {
            console.log(`  我：${q}\n  ⚠️ 请求失败 ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
            answers.push('');
            bookings.push(false);
            continue;
        }
        convId = r.data.conversationId || convId;
        console.log(`  我：${q}\n  助手（${cost}s）：${r.data.answer.replace(/\n/g, '\n            ')}`);
        answers.push(r.data.answer);
        bookings.push(r.data.needBooking === true);
    }
    return { answers, bookings };
}

(async function main() {
    console.log(`导诊多轮验收 @ ${BASE}\n`);

    const login = await api('/api/login', {
        method: 'POST', body: { username: 'admin', password: '123456' }
    });
    if (login.status !== 200 || !login.data.token) {
        console.error('登录失败，先确认后端已启动、admin/123456 可登录', login.status, login.data);
        process.exit(1);
    }
    const token = login.data.token;

    /* 1. 老客户：张伟 13801234567，名下有 3 只猫，最近看过皮肤/消化 */
    const { answers: a, bookings: aB } = await talk(token, '场景一：老客户打招呼', '13801234567', ['你好']);
    const aText = a[0] || '';
    check('老客户：认出了主人（提到姓或宠物名）',
        /张|阿狸|泡芙|煤球/.test(aText), aText.slice(0, 80));
    check('老客户：关心上次情况', /上次|上回|最近一次|恢复|好点|还痒|复诊/.test(aText), aText.slice(0, 80));
    check('老客户打招呼：不显示「新建预约」按钮', aB[0] === false, String(aB[0]));

    /* 2. 新客户：库里没有的手机号 */
    const { answers: b, bookings: bB } = await talk(token, '场景二：新客户打招呼', '13900000000', ['你好']);
    const bText = b[0] || '';
    check('新客户：没有装熟（不出现"上次"）', !/上次|上回/.test(bText), bText.slice(0, 80));
    check('新客户：主动问需求', /什么|哪里|怎么|咨询|情况/.test(bText), bText.slice(0, 80));
    check('新客户打招呼：不显示「新建预约」按钮', bB[0] === false, String(bB[0]));

    /* 3. 症状咨询：应该先追问，不直接报科室 */
    const { answers: c, bookings: cB } = await talk(token, '场景三：症状咨询（多轮）', '13912345678', [
        '我家猫吐了',
        '吐的是黄水，今天吐了三次，精神也不太好',
        '没换粮，也没出门，就是这两天不太吃东西'
    ]);
    check('症状第 1 轮：先追问不报科室',
        !/建议(挂|您挂)/.test(c[0] || ''), (c[0] || '').slice(0, 80));
    check('症状第 2 轮：问出伴随症状或严重程度',
        /精神|吃东西|食欲|几次|多久|发烧|喝水/.test((c[1] || '') + (c[0] || '')), (c[1] || '').slice(0, 80));
    check('症状第 3 轮：给出科室/紧急程度',
        /挂号|内科|今天|尽快|马上|急诊|王建国/.test(c[2] || ''), (c[2] || '').slice(0, 80));
    check('症状第 1 轮追问时：不显示「新建预约」按钮', cB[0] === false, String(cB[0]));
    check('症状给出结论后：显示「新建预约」按钮', cB[2] === true, String(cB[2]));

    /* 4. 院内咨询：知识库 */
    const { answers: d, bookings: dB } = await talk(token, '场景四：院内咨询（知识库）', '13801234567', [
        '你们这有停车位吗',
        '那你们一共几层楼啊，都在几层',
        '能不能用医保啊',
        '我家猫皮肤病，哪个医生看得好'
    ]);
    check('停车：答出车位数量或免费时长',
        /车位|停车|免费|B1|地下/.test(d[0] || ''), (d[0] || '').slice(0, 90));
    check('楼层：答出楼层分布',
        /1F|一楼|2F|二楼|3F|三楼|B1|层/.test(d[1] || ''), (d[1] || '').slice(0, 90));
    check('医保：明确说宠物不能刷医保',
        /不能|不属于|不在.*范围|宠物保险|商业保险/.test(d[2] || ''), (d[2] || '').slice(0, 90));
    check('医生：推荐皮肤科张鹏',
        /张鹏|皮肤科/.test(d[3] || ''), (d[3] || '').slice(0, 90));
    check('院内咨询（停车/楼层/医保/医生）：都不显示「新建预约」按钮',
        dB.every(x => x === false), JSON.stringify(dB));

    console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
    process.exit(fail ? 1 : 0);
})();
