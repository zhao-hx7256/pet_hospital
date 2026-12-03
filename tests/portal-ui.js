/**
 * 主人端页面测试（jsdom）：真实渲染 portal.html，检查登录态、数据渲染、页签切换、弹窗关闭。
 * 运行：先启动 node app.js，再执行 npm run test:portal-ui
 */
const { JSDOM } = require('jsdom');
const BASE = 'http://localhost:3000';

let pass = 0, fail = 0;
function check(name, ok, extra) {
    if (ok) { pass++; console.log('  ✓ ' + name); }
    else { fail++; console.log('  ✗ ' + name + (extra ? ' -> ' + extra : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
    // 主人登录（演示环境验证码可直接取）
    const sc = await (await fetch(BASE + '/api/portal/send-code', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '13801234567' })
    })).json();
    const login = await (await fetch(BASE + '/api/portal/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '13801234567', code: sc.code, name: '' })
    })).json();
    check('拿到主人 token', !!login.token, JSON.stringify(login).slice(0, 120));

    const errors = [];
    const dom = await JSDOM.fromURL(BASE + '/portal.html', {
        runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
        beforeParse(window) {
            window.fetch = (input, init) => {
                const url = typeof input === 'string' ? input : input.url;
                // 页面用的是相对路径，Node 的 fetch 不认，补上 origin
                return global.fetch(url.startsWith('http') ? url : BASE + url, init);
            };
            window.localStorage.setItem('token', login.token);
            window.localStorage.setItem('role', '主人');
            window.localStorage.setItem('name', login.name);
            window.localStorage.setItem('kind', 'owner');
            window.confirm = () => true;
            window.addEventListener('error', e => errors.push('onerror: ' + (e.message || e.error)));
            const oe = window.console.error;
            window.console.error = function () { errors.push('console.error: ' + [...arguments].join(' ')); oe.apply(window.console, arguments); };
        }
    });

    await sleep(2000);
    const d = dom.window.document;

    check('页面无 JS 报错', errors.length === 0, errors.slice(0, 3).join(' | '));
    check('登录视图已隐藏', d.getElementById('loginView').style.display === 'none');
    check('主视图已显示', d.getElementById('appView').style.display !== 'none');

    const greet = d.getElementById('greet').textContent.trim();
    check('问候语有姓名（' + greet + '）', /张伟/.test(greet));
    const sub = d.getElementById('heroSub').textContent.trim();
    check('副标题有宠物与就诊数（' + sub + '）', /只毛孩子/.test(sub));

    check('数据条：宠物数', d.getElementById('sPets').textContent.trim() === '3', d.getElementById('sPets').textContent);
    check('数据条：待缴金额', /¥/.test(d.getElementById('sUnpaid').textContent), d.getElementById('sUnpaid').textContent);

    const pets = d.querySelectorAll('#petList .p-pet');
    check('宠物卡渲染 3 张', pets.length === 3, 'count=' + pets.length);
    const firstPet = pets[0] ? pets[0].textContent.replace(/\s+/g, ' ') : '';
    check('宠物卡含名字与头像图标', /阿狸/.test(firstPet) && !!pets[0].querySelector('.p-ava svg'), firstPet.slice(0, 60));
    check('宠物卡显示最近就诊', /最近就诊|暂无就诊/.test(firstPet), firstPet.slice(0, 80));

    check('下次就诊卡有内容', d.getElementById('nextCard').textContent.trim().length > 0);

    // 桌面两栏：内容在左栏，待办与门诊信息在右栏
    const rail = d.querySelector('.p-rail');
    check('存在右侧信息栏', !!rail);
    check('主内容在左栏', !!d.querySelector('.p-col #pane-pets'));
    check('待办已挪到右栏且有内容', !!d.querySelector('.p-rail #petTodo .p-todo-item'));
    check('待办不再塞在宠物面板里', !d.querySelector('#pane-pets #petTodo'));
    check('右栏含门诊时间/地址/电话',
        !!rail && /08:30/.test(rail.textContent) && /卫津路/.test(rail.textContent) && /022-8888 6120/.test(rail.textContent),
        rail ? rail.textContent.replace(/\s+/g, ' ').slice(0, 80) : 'no rail');

    // 页签切换
    const tabRecs = d.querySelector('.p-tab[data-tab="recs"]');
    tabRecs.click();
    check('点页签切到就诊记录',
        d.getElementById('pane-recs').style.display === '' && d.getElementById('pane-pets').style.display === 'none');
    check('就诊记录时间轴有内容', d.querySelectorAll('#recList .p-tl-item').length > 0,
        'items=' + d.querySelectorAll('#recList .p-tl-item').length);

    // 数据条点击跳页签
    d.querySelector('.p-stat[data-goto="bills"]').click();
    check('点数据条跳到账单', d.getElementById('pane-bills').style.display === '');
    check('账单列表非空', d.querySelectorAll('#billList .p-rec').length > 0,
        'rows=' + d.querySelectorAll('#billList .p-rec').length);

    // 添加宠物弹窗
    d.getElementById('addPetBtn').click();
    const modal = d.getElementById('petModal');
    check('添加宠物弹窗能打开', modal.classList.contains('on'));
    modal.querySelector('.p-x').click();
    check('弹窗 ✕ 能关闭', !modal.classList.contains('on'));

    d.getElementById('addPetBtn').click();
    modal.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    check('点遮罩能关闭', !modal.classList.contains('on'));

    d.getElementById('addPetBtn').click();
    d.querySelector('.p-modal-actions [data-close]').click();
    check('点取消能关闭', !modal.classList.contains('on'));

    // 空值校验
    d.getElementById('addPetBtn').click();
    d.getElementById('npSubmit').click();
    await sleep(120);
    check('空名字会拦下', /名字/.test(d.getElementById('petMsg').textContent), d.getElementById('petMsg').textContent);

    dom.window.close();
    console.log(`\n=== 通过 ${pass}，失败 ${fail} ===`);
    if (fail) process.exitCode = 1;
})().catch(e => { console.error('异常：', e); process.exitCode = 1; });
