/**
 * 页面级渲染测试（jsdom）：真实加载每个页面，执行页面脚本、真实调用后端接口，
 * 检查：无 JS 报错、列表能渲染出数据、控制台与收费页金额一致。
 *
 * 运行：先启动 node app.js，再执行
 *   NODE_PATH=<jsdom目录>/node_modules node tests/ui.test.js
 */
let JSDOM;
try {
    JSDOM = require('jsdom').JSDOM;
} catch (e) {
    console.error('缺少 jsdom，请先安装：npm i -D jsdom');
    process.exit(1);
}

const BASE = 'http://localhost:3000';
let pass = 0, fail = 0;
const problems = [];

function check(name, ok, extra) {
    if (ok) { pass++; console.log(`  ✓ ${name}`); }
    else { fail++; problems.push(name + (extra ? ' -> ' + extra : '')); console.log(`  ✗ ${name} ${extra || ''}`); }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function loadPage(file, token) {
    const errors = [];
    const dom = await JSDOM.fromURL(BASE + '/' + file, {
        runScripts: 'dangerously',
        resources: 'usable',
        pretendToBeVisual: true,
        beforeParse(window) {
            window.fetch = (input, init) => {
                const url = typeof input === 'string' ? input : input.url;
                return global.fetch(url, init);
            };
            if (token) {
                window.localStorage.setItem('token', token);
                window.localStorage.setItem('role', '管理员');
                window.localStorage.setItem('name', '系统管理员');
            }
            window.alert = msg => errors.push('alert: ' + msg);
            window.confirm = () => true;
            window.prompt = () => '10';
            window.addEventListener('error', e => errors.push('onerror: ' + (e.message || e.error)));
            const origError = window.console.error;
            window.console.error = function () {
                errors.push('console.error: ' + Array.from(arguments).join(' '));
                origError.apply(window.console, arguments);
            };
        }
    });
    return { dom, errors };
}

(async () => {
    // 先拿 token
    const loginRes = await fetch(BASE + '/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: '123456' })
    });
    const token = (await loginRes.json()).token;
    check('获取登录 token', !!token);

    const pages = [
        { file: 'dashboard.html', tbody: '#recentAppointments' },
        { file: 'owners.html', tbody: '#ownerTable' },
        { file: 'pets.html', tbody: '#petTable' },
        { file: 'doctors.html', tbody: '#doctorTable' },
        { file: 'appointments.html', tbody: '#appointmentTable' },
        { file: 'records.html', tbody: '#recordTable' },
        { file: 'medicines.html', tbody: '#medicineTable' },
        { file: 'bills.html', tbody: '#billTable' }
    ];

    const rendered = {};

    for (const p of pages) {
        console.log(`\n[${p.file}]`);
        const { dom, errors } = await loadPage(p.file, token);
        await sleep(1500); // 等接口返回 + 渲染

        const doc = dom.window.document;
        check('页面无 JS 报错', errors.length === 0, errors.slice(0, 2).join(' | '));

        // 侧边栏由公共模块渲染
        const menus = doc.querySelectorAll('.menu-item').length;
        check('侧边栏菜单已渲染', menus >= 7, 'menu=' + menus);

        const tbody = doc.querySelector(p.tbody);
        check('表格容器存在', !!tbody);
        if (tbody) {
            const html = tbody.innerHTML.trim();
            check('列表有内容或显示空状态', html.length > 0, 'empty');
            rendered[p.file] = html;
        }

        // 用户信息
        const uname = doc.getElementById('userName');
        check('顶部显示登录用户名', uname && uname.textContent.trim().length > 0, uname ? uname.textContent : 'null');

        dom.window.close();
    }

    // 签到取号弹窗：✕ / 取消 / 点遮罩 / Esc 都得能关
    // （queue.html 曾漏绑 data-close，弹窗打开后关不掉）
    console.log('\n[叫号工作台 · 签到取号弹窗关闭]');
    const { dom: qdom, errors: qerr } = await loadPage('queue.html', token);
    await sleep(1200);
    const qdoc = qdom.window.document;
    const modal = qdoc.getElementById('checkinModal');
    check('页面无 JS 报错', qerr.length === 0, qerr.slice(0, 2).join(' | '));
    check('弹窗初始是关闭的', !!modal && !modal.classList.contains('active'));

    const openModal = () => {
        qdoc.getElementById('checkinBtn').click();
        return modal.classList.contains('active');
    };

    check('点「签到取号」能打开', openModal());
    modal.querySelector('.close-btn').click();
    check('点 ✕ 能关闭', !modal.classList.contains('active'));

    check('再次打开正常', openModal());
    modal.querySelector('.q-actions [data-close]').click();
    check('点「取消」能关闭', !modal.classList.contains('active'));

    check('再次打开正常', openModal());
    modal.dispatchEvent(new qdom.window.MouseEvent('click', { bubbles: true }));
    check('点遮罩空白处能关闭', !modal.classList.contains('active'));

    check('再次打开正常', openModal());
    qdoc.dispatchEvent(new qdom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    check('按 Esc 能关闭', !modal.classList.contains('active'));

    qdom.window.close();

    // 金额一致性：两个页面都取自 /api/stats
    console.log('\n[控制台 vs 收费管理 金额一致性]');
    const { dom: d1 } = await loadPage('dashboard.html', token);
    await sleep(1500);
    const { dom: d2 } = await loadPage('bills.html', token);
    await sleep(1500);
    const v1 = d1.window.document.getElementById('monthIncome').textContent.trim();
    const v2 = d2.window.document.getElementById('monthIncome').textContent.trim();
    check(`两页「本月收入」一致（${v1} / ${v2}）`, v1 === v2, v1 + ' vs ' + v2);

    const stats = await (await fetch(BASE + '/api/stats', {
        headers: { Authorization: 'Bearer ' + token }
    })).json();
    const expect = '¥' + Number(stats.monthIncome).toFixed(2);
    // 页面用千分位显示（¥3,157.00），比对前先把逗号去掉
    const plain = v1.replace(/,/g, '');
    check(`金额与接口一致（期望 ${expect}）`, plain === expect, v1);

    d1.window.close();
    d2.window.close();

    console.log(`\n=========== 结果：通过 ${pass} 项，失败 ${fail} 项 ===========`);
    if (fail) { problems.forEach(p => console.log('  - ' + p)); process.exitCode = 1; }
})().catch(err => {
    console.error('测试异常：', err);
    process.exitCode = 1;
});
