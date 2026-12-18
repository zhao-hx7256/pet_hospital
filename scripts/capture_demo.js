/**
 * 抓取在线演示所需的数据快照。
 *
 * 为什么要有这一步：
 *   发布沙箱只给一个 HTTP 端口，没有 MySQL、也没有 Dify。所以线上演示不能连真库，
 *   但也不能用假数据糊一遍——演示里出现的每一行记录都应该是本地真实跑出来的结果。
 *   这个脚本把本地服务的真实响应抓成 JSON，供 demo/demo-api.js 回放。
 *
 * 用法：node app.js 起着，然后 node scripts/capture_demo.js
 */
const fs = require('fs');
const path = require('path');

const BASE = process.env.DEMO_SRC || 'http://localhost:3000';
const OUT = path.join(__dirname, '..', 'demo', 'fixtures.js');

async function call(p, { method = 'GET', body, token } = {}) {
    const headers = {};
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(BASE + p, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = { raw: text }; }
    if (!res.ok) throw new Error(`${method} ${p} -> HTTP ${res.status} ${text.slice(0, 120)}`);
    return data;
}

/** 只留渲染需要的字段，避免把密码哈希之类的东西带进前端 */
function slimRow(r) {
    const o = { ...r };
    for (const k of ['password', 'password_hash', 'pwd']) delete o[k];
    return o;
}

/** 自动化测试留下的"测试医生xxx"不该出现在演示里，按名字过滤掉 */
function isTestJunk(r) {
    return JSON.stringify(r).includes('测试医生') || JSON.stringify(r).includes('测试主人');
}

function slimList(v) {
    if (Array.isArray(v)) return v.filter(x => !isTestJunk(x)).map(slimRow);
    if (v && Array.isArray(v.rows)) {
        return { ...v, rows: v.rows.filter(x => !isTestJunk(x)).map(slimRow), total: v.rows.filter(x => !isTestJunk(x)).length };
    }
    return v;
}

async function main() {
    const out = { generatedAt: new Date().toISOString(), source: BASE };

    // ---- 员工端 ----
    const login = await call('/api/login', { method: 'POST', body: { username: 'admin', password: '123456' } });
    out.staff = { name: login.real_name || login.name || '管理员', role: login.role || '管理员' };
    const tk = login.token;

    const lists = ['/owners?pageSize=0', '/pets?pageSize=0', '/doctors?pageSize=0',
        '/appointments?pageSize=0', '/records?pageSize=0', '/medicines?pageSize=0',
        '/bills?pageSize=0'];
    out.lists = {};
    for (const p of lists) {
        const key = p.replace('/?pageSize=0', '').replace('?pageSize=0', '').slice(1);
        const d = await call('/api' + p, { token: tk });
        out.lists[key] = slimList(d);
        console.log(`  ${key}: ${d.total ?? d.rows?.length ?? 0} 条`);
    }

    out.stats = await call('/api/stats', { token: tk });

    // 叫号：今日队列 + 工作台
    for (const [k, p] of [['queueToday', '/api/queue/today'], ['queueBoard', '/api/queue/board']]) {
        try {
            out[k] = await call(p, { token: tk });
            console.log(`  ${k}: ok`);
        } catch (e) {
            out[k] = null;
            console.log(`  ${k}: 跳过（${e.message}）`);
        }
    }
    out.snapshot = await call('/api/ai/snapshot', { token: tk });

    // B 端院内工作台：驾驶舱、晨报、咨询会话（含每条详情）、预约工单、预检单、规则与知识
    out.workbench = {
        overview: await call('/api/workbench/overview?days=7', { token: tk }),
        morningReport: await call('/api/workbench/morning-report', { token: tk })
    };
    out.settings = await call('/api/settings', { token: tk });
    out.workordersMeta = await call('/api/workorders/meta', { token: tk });
    out.workorders = await call('/api/workorders', { token: tk });
    out.intake = {
        fields: await call('/api/intake/fields', { token: tk }),
        list: await call('/api/intake', { token: tk })
    };
    out.consult = await call('/api/consult', { token: tk });
    out.consultDetails = {};
    for (const row of out.consult.rows || []) {
        try {
            out.consultDetails[row.id] = await call('/api/consult/' + row.id, { token: tk });
        } catch (e) {
            console.log(`  consult #${row.id} 详情跳过：${e.message}`);
        }
    }
    console.log(`  workbench：${out.consult.rows.length} 条会话 / ${out.workorders.rows.length} 张工单 / ${out.intake.list.rows.length} 张预检单 / ${out.settings.faqs.length} 条 FAQ`);

    // ---- 主人端（张伟）----
    const phone = '13801234567';
    const sent = await call('/api/portal/send-code', { method: 'POST', body: { phone } });
    const pl = await call('/api/portal/login', { method: 'POST', body: { phone, code: sent.code } });
    out.owner = { name: pl.name, phone: pl.phone, id: pl.ownerId };
    const otk = pl.token;

    out.portal = {};
    for (const p of ['/profile', '/pets', '/appointments', '/records', '/bills', '/doctors']) {
        const d = await call('/api/portal' + p, { token: otk });
        const key = p.slice(1);
        out.portal[key] = Array.isArray(d) ? slimList(d) : slimList(d);
        console.log(`  portal${p}: ok`);
    }

    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    const body = '/* 由 scripts/capture_demo.js 生成，勿手改。数据来自本地真实运行。 */\n'
        + 'window.__DEMO__ = ' + JSON.stringify(out) + ';\n';
    fs.writeFileSync(OUT, body, 'utf8');
    console.log('\n已写入', OUT, (body.length / 1024).toFixed(0) + ' KB');
}

main().catch(e => { console.error('抓取失败：', e.message); process.exit(1); });
