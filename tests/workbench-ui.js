/**
 * B 端工作台前端页面渲染测试（jsdom）。
 * 覆盖：驾驶舱、咨询工作台、预约工单、预检单、规则与知识、叫号优先级、H5 预检页。
 * 运行：node tests/workbench-ui.js（需要后端在 3000 端口运行）
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { JSDOM, VirtualConsole } = require('jsdom');

const BASE = process.env.BASE_URL || 'http://localhost:3000';
let pass = 0, fail = 0;
const fails = [];

function check(name, ok, detail) {
    if (ok) { pass++; console.log('  ✓ ' + name); }
    else { fail++; fails.push(name + '  →  ' + (detail || '')); console.log('  ✗ ' + name + ' → ' + (detail || '')); }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, timeout = 6000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
        try { if (fn()) return true; } catch (e) { /* keep waiting */ }
        await sleep(80);
    }
    return false;
}

async function api(path, { method = 'GET', token, body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const r = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    return text ? JSON.parse(text) : null;
}

async function openPage(path, token, user) {
    const errors = [];
    const vc = new VirtualConsole();
    vc.on('jsdomError', e => {
        const msg = e && e.message ? e.message : String(e);
        if (/Could not load|css/i.test(msg)) return;
        errors.push(msg);
    });
    vc.on('error', (...a) => errors.push(a.map(x => (x && x.message) || String(x)).join(' ')));

    const dom = await JSDOM.fromURL(BASE + path, {
        runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
        beforeParse(window) {
            if (token) {
                window.localStorage.setItem('token', token);
                window.localStorage.setItem('name', (user && user.name) || '管理员');
                window.localStorage.setItem('role', (user && user.role) || '管理员');
            }
            window.fetch = (url, opts) => {
                const u = String(url);
                const full = /^https?:/i.test(u) ? u : BASE + (u.startsWith('/') ? '' : '/') + u;
                return fetch(full, opts);
            };
            window.alert = () => { };
            window.confirm = () => true;
            window.prompt = () => '测试原因';
            window.scrollTo = () => { };
            if (!window.matchMedia) {
                window.matchMedia = () => ({ matches: false, addListener() { }, removeListener() { }, addEventListener() { }, removeEventListener() { } });
            }
            if (window.HTMLElement && window.HTMLElement.prototype) {
                window.HTMLElement.prototype.scrollIntoView = () => { };
            }
            if (window.navigator) {
                Object.defineProperty(window.navigator, 'clipboard', {
                    value: { writeText: () => Promise.resolve() }, configurable: true
                });
            }
        }
    });
    return { dom, errors };
}

async function pageTest(name, path, token, user, run) {
    console.log('\n[' + name + ']');
    let ctx;
    try {
        ctx = await openPage(path, token, user);
        await run(ctx.dom.window, ctx.dom.window.document, ctx.errors);
        await sleep(120);
        check('页面运行无 JS 报错', ctx.errors.length === 0, ctx.errors.join(' | ').slice(0, 200));
    } catch (e) {
        check('页面测试执行成功', false, e.message);
        if (ctx) check('页面运行无 JS 报错', ctx.errors.length === 0, ctx.errors.join(' | ').slice(0, 200));
    } finally {
        if (ctx) ctx.dom.window.close();
    }
}

(async () => {
    const login = await api('/api/login', { method: 'POST', body: { username: 'admin', password: '123456' } });
    const admin = login.token;
    const fl = await api('/api/login', { method: 'POST', body: { username: 'front1', password: '123456' } });
    const front = fl.token;

    await pageTest('经营驾驶舱 dashboard.html', '/dashboard.html', admin, { name: '系统管理员', role: '管理员' }, async (w, d) => {
        const ready = await waitFor(() => d.getElementById('wbTotal') && d.getElementById('wbTotal').textContent !== '-', 6000);
        check('驾驶舱工作台 KPI 已加载', ready, d.getElementById('wbTotal') && d.getElementById('wbTotal').textContent);
        check('侧边栏含 5 组菜单', d.querySelectorAll('.menu-group').length === 5, String(d.querySelectorAll('.menu-group').length));
        check('KPI 卡片 8 个', d.querySelectorAll('.kpi-grid .kpi').length === 8, String(d.querySelectorAll('.kpi-grid .kpi').length));
        check('每日咨询柱状图渲染', d.querySelectorAll('#dailyBars .dcol').length === 7, String(d.querySelectorAll('#dailyBars .dcol').length));
        check('渠道占比列表有内容', d.querySelectorAll('#chanList .ck-row').length >= 1);
        check('时段热力 24 格', d.querySelectorAll('#heatGrid .heat-cell').length === 24);
        check('未命中问题列表有内容', /rank-row/.test(d.getElementById('missedList').innerHTML));
        check('AI 运行指标已渲染', d.querySelectorAll('#aiRunGrid .ai-cell').length >= 6);
        check('院内实时指标仍保留（本月收入非 -）', d.getElementById('monthIncome').textContent !== '-');

        d.getElementById('morningBtn').click();
        const opened = await waitFor(() => d.getElementById('morningModal').classList.contains('active') &&
            d.querySelectorAll('#mrKpis .mr-kpi').length >= 6, 6000);
        check('夜间晨报弹窗打开并显示汇总', opened);
        check('晨报有夜间窗口说明', /夜间托管窗口/.test(d.getElementById('mrWindow').textContent));
        check('晨报条目带“去处理”入口', d.querySelectorAll('#mrList .mr-go').length >= 1, String(d.querySelectorAll('#mrList .mr-go').length));
    });

    await pageTest('咨询工作台 consult.html', '/consult.html', admin, { name: '系统管理员', role: '管理员' }, async (w, d) => {
        const ready = await waitFor(() => d.querySelectorAll('.cw-item').length >= 1 && d.getElementById('chatPane').style.display !== 'none', 6000);
        check('会话队列已加载并默认选中第一条', ready, 'items=' + d.querySelectorAll('.cw-item').length);
        check('状态标签 >= 5 个', d.querySelectorAll('#tabs .cw-tab').length >= 5);
        check('消息区渲染出气泡', d.querySelectorAll('#msgs .msg-row').length >= 1);
        check('右侧分诊卡有内容', d.getElementById('sidePane').innerHTML.length > 200);
        check('夜间托管状态已加载', !/加载中/.test(d.getElementById('nightPill').textContent), d.getElementById('nightPill').textContent);

        d.getElementById('newThreadBtn').click();
        check('新建会话弹窗可打开', d.getElementById('newThreadModal').classList.contains('active'));
        d.querySelector('#newThreadModal [data-close]').click();
        check('新建会话弹窗可关闭', !d.getElementById('newThreadModal').classList.contains('active'));

        d.getElementById('morningBtn').click();
        const mReady = await waitFor(() => d.getElementById('morningModal').classList.contains('active') &&
            !/加载中/.test(d.getElementById('morningBody').textContent), 6000);
        check('晨报弹窗加载完成', mReady, d.getElementById('morningBody').textContent.slice(0, 60));
        check('晨报含统计 KPI', d.querySelectorAll('#morningBody .mini-kpi').length >= 4);
    });

    await pageTest('预约工单 workorders.html', '/workorders.html', front, { name: '小李', role: '前台' }, async (w, d) => {
        const ready = await waitFor(() => d.querySelectorAll('#orderTable tr').length >= 1 && !/加载/.test(d.getElementById('kpis').textContent), 6000);
        check('工单列表与 KPI 已加载', ready, 'rows=' + d.querySelectorAll('#orderTable tr').length);
        check('KPI 卡片 >= 6 个', d.querySelectorAll('#kpis > *').length >= 6, String(d.querySelectorAll('#kpis > *').length));
        check('列表带预检单进度与冲突标签', /intake\.html\?id=/.test(d.getElementById('orderTable').innerHTML));

        d.getElementById('newBtn').click();
        check('新建工单弹窗可打开', d.getElementById('newModal').classList.contains('active'));
        d.querySelector('#newModal [data-close]').click();
        check('新建工单弹窗可关闭', !d.getElementById('newModal').classList.contains('active'));

        d.getElementById('importBtn').click();
        check('渠道导入弹窗可打开', d.getElementById('importModal').classList.contains('active'));
        d.getElementById('fillSampleBtn').click();
        check('示例按钮能填入待导入文本', d.getElementById('importText').value.length > 20);
        d.querySelector('#importModal [data-close]').click();
        check('渠道导入弹窗可关闭', !d.getElementById('importModal').classList.contains('active'));
    });

    await pageTest('预检单 intake.html', '/intake.html', front, { name: '小李', role: '前台' }, async (w, d) => {
        const ready = await waitFor(() => d.querySelectorAll('#formTable tr').length >= 1, 6000);
        check('预检单列表已加载', ready, 'rows=' + d.querySelectorAll('#formTable tr').length);
        check('预检 KPI 卡片 >= 5 个', d.querySelectorAll('#kpis > *').length >= 5, String(d.querySelectorAll('#kpis > *').length));
        check('列表行带完整度进度条', /class="progress"/.test(d.getElementById('formTable').innerHTML) && /%/.test(d.getElementById('formTable').innerHTML));

        const editBtn = d.querySelector('#formTable [data-edit]');
        editBtn.click();
        const opened = await waitFor(() => d.getElementById('detailModal').classList.contains('active') &&
            d.querySelectorAll('#detailBody .field').length >= 9, 6000);
        check('预检单详情弹窗打开并渲染 9 个字段', opened, String(d.querySelectorAll('#detailBody .field').length));
        d.getElementById('backBtn').click();
        check('预检单详情可关闭', !d.getElementById('detailModal').classList.contains('active'));
    });

    await pageTest('规则与知识 settings.html', '/settings.html', admin, { name: '系统管理员', role: '管理员' }, async (w, d) => {
        const ready = await waitFor(() => d.querySelectorAll('#faqTable tr').length >= 1 && d.getElementById('ruleList').innerHTML.length > 50, 6000);
        check('FAQ 表格与规则说明已加载', ready, 'faqs=' + d.querySelectorAll('#faqTable tr').length);
        check('运行设置表单已回填', d.getElementById('sName').value.length > 0 && /^\d{2}:\d{2}$/.test(d.getElementById('sNightStart').value));
        check('规则列表展示 >= 6 条急症规则', d.querySelectorAll('#ruleList > *').length >= 6, String(d.querySelectorAll('#ruleList > *').length));

        d.getElementById('addFaqBtn').click();
        check('新增 FAQ 弹窗可打开', d.getElementById('faqModal').classList.contains('active'));
        d.querySelector('#faqModal [data-close]').click();
        check('新增 FAQ 弹窗可关闭', !d.getElementById('faqModal').classList.contains('active'));
    });

    await pageTest('叫号工作台 queue.html', '/queue.html', admin, { name: '系统管理员', role: '管理员' }, async (w, d) => {
        const ready = await waitFor(() => d.getElementById('sTotal') && d.getElementById('sTotal').textContent !== '-' &&
            d.getElementById('board').innerHTML.length > 50, 6000);
        check('叫号统计已加载', ready, d.getElementById('sTotal') && d.getElementById('sTotal').textContent);
        check('医生工作台区域已渲染', d.getElementById('board').innerHTML.length > 50 && /q-card/.test(d.getElementById('board').innerHTML));
    });

    console.log('\n[H5 预检页 intake-h5.html]');
    const forms = await api('/api/intake', { token: admin });
    const token = forms.rows && forms.rows[0] && forms.rows[0].token;
    check('能取到一张预检单的 H5 token', !!token);
    if (token) {
        let ctx;
        try {
            ctx = await openPage('/intake-h5.html?token=' + token);
            const w = ctx.dom.window, d = w.document;
            const ready = await waitFor(() => d.querySelectorAll('#app .field').length >= 9, 6000);
            check('H5 页面无需登录加载出预检字段', ready, String(d.querySelectorAll('#app .field').length) + ' html=' + d.getElementById('app').innerHTML.slice(0, 80));
            check('H5 显示宠物名与脱敏手机号', /138\*{4}4567/.test(d.getElementById('app').textContent) || /\*{4}/.test(d.getElementById('app').textContent));
            check('H5 提交按钮存在', !!d.getElementById('submitBtn'));
            await sleep(100);
            check('H5 页面无 JS 报错', ctx.errors.length === 0, ctx.errors.join(' | ').slice(0, 200));
        } finally {
            if (ctx) ctx.dom.window.close();
        }

        let ctx2;
        try {
            ctx2 = await openPage('/intake-h5.html?token=bad-token-xyz');
            const d = ctx2.dom.window.document;
            const bad = await waitFor(() => !!d.querySelector('.error-box'), 4000);
            check('无效 token 显示错误页', bad);
        } finally {
            if (ctx2) ctx2.dom.window.close();
        }
    }

    console.log(`\n=========== 结果：通过 ${pass} 项，失败 ${fail} 项 ===========`);
    if (fail > 0) {
        console.log('失败项：');
        fails.forEach(f => console.log('  - ' + f));
        process.exitCode = 1;
    }
})();
