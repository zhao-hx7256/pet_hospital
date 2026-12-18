/**
 * 截图工具：用 Edge 的 DevTools 协议驱动真实浏览器，支持登录态、点击、输入、等待异步回复。
 * 用法：node scripts/shots.js [场景名...]
 * 不传场景名则跑全部。产物写到 assets/shots/。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9333;
const BASE = 'http://localhost:3000';
const OUT = path.join(__dirname, '..', 'assets', 'shots');

const sleep = ms => new Promise(r => setTimeout(r, ms));

class CDP {
    constructor(ws) {
        this.ws = ws;
        this.id = 0;
        this.pending = new Map();
        ws.addEventListener('message', ev => {
            const m = JSON.parse(ev.data);
            if (m.id && this.pending.has(m.id)) {
                const { resolve, reject } = this.pending.get(m.id);
                this.pending.delete(m.id);
                m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
            }
        });
    }
    send(method, params = {}, sessionId) {
        const id = ++this.id;
        const msg = { id, method, params };
        if (sessionId) msg.sessionId = sessionId;
        this.ws.send(JSON.stringify(msg));
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            setTimeout(() => {
                if (this.pending.has(id)) {
                    this.pending.delete(id);
                    reject(new Error('CDP 超时: ' + method));
                }
            }, 120000);
        });
    }
    async eval(sessionId, expression, awaitPromise = true) {
        const r = await this.send('Runtime.evaluate', {
            expression, awaitPromise, returnByValue: true
        }, sessionId);
        if (r.exceptionDetails) throw new Error('页面 JS 异常: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
        return r.result && r.result.value;
    }
}

async function launch() {
    const profile = path.join(os.tmpdir(), 'edge-shot-' + Date.now());
    const proc = spawn(EDGE, [
        '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
        '--disable-extensions', '--mute-audio',
        '--remote-debugging-port=' + PORT,
        '--user-data-dir=' + profile,
        '--window-size=1440,900',
        'about:blank'
    ], { stdio: 'ignore' });

    let info;
    for (let i = 0; i < 60; i++) {
        try {
            const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
            info = await r.json();
            break;
        } catch (e) { await sleep(300); }
    }
    if (!info) throw new Error('浏览器启动失败');
    const ws = new WebSocket(info.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    return { proc, cdp: new CDP(ws), profile };
}

async function newPage(cdp, width = 1440, height = 900) {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
        width, height, deviceScaleFactor: 2, mobile: false
    }, sessionId);
    return { targetId, sessionId };
}

async function goto(cdp, s, url, wait = 1200) {
    await cdp.send('Page.navigate', { url }, s);
    for (let i = 0; i < 60; i++) {
        const ready = await cdp.eval(s, 'document.readyState').catch(() => null);
        if (ready === 'complete') break;
        await sleep(200);
    }
    await sleep(wait);
}

async function shot(cdp, s, file, { full = false, width = 1440, height = 900 } = {}) {
    let params = { format: 'png', captureBeyondViewport: full };
    if (full) {
        const m = await cdp.send('Page.getLayoutMetrics', {}, s);
        const size = m.cssContentSize || m.contentSize;
        params.clip = { x: 0, y: 0, width: width, height: Math.ceil(size.height), scale: 1 };
    }
    const { data } = await cdp.send('Page.captureScreenshot', params, s);
    fs.writeFileSync(path.join(OUT, file), Buffer.from(data, 'base64'));
    console.log('  · ' + file);
}

/* ------------------------------ 准备登录态 ------------------------------ */
async function tokens() {
    const r = await fetch(BASE + '/api/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: '123456' })
    });
    const staff = await r.json();

    // 主人端用固定演示账号张伟，避免每次截图都新建用户
    const phone = '13801234567';
    const sc = await (await fetch(BASE + '/api/portal/send-code', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone })
    })).json();
    const lg = await (await fetch(BASE + '/api/portal/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, code: sc.code })
    })).json();
    return { staff: staff.token, owner: lg.token, ownerName: lg.name };
}

async function seedStorage(cdp, s, t, target, kind) {
    await goto(cdp, s, BASE + '/_shot.html', 400);
    await cdp.eval(s, `(() => {
        localStorage.setItem('token', ${JSON.stringify(kind === 'owner' ? t.owner : t.staff)});
        localStorage.setItem('role', ${JSON.stringify(kind === 'owner' ? '主人' : '管理员')});
        localStorage.setItem('name', ${JSON.stringify(kind === 'owner' ? '张伟' : '演示账号')});
        localStorage.setItem('kind', ${JSON.stringify(kind)});
        return 1;
    })()`);
    await goto(cdp, s, BASE + '/' + target, 1800);
}

/* ------------------------------ 场景 ------------------------------ */
const scenes = {
    /* 主人端 */
    async 'p1-login'(cdp) {
        const { sessionId } = await newPage(cdp);
        await goto(cdp, sessionId, BASE + '/portal.html', 1500);
        await shot(cdp, sessionId, 'p1-login.png');
    },
    async 'p2-home'(cdp, t) {
        const { sessionId } = await newPage(cdp);
        await seedStorage(cdp, sessionId, t, 'portal.html', 'owner');
        await shot(cdp, sessionId, 'p2-home.png');
    },
    async 'p3-full'(cdp, t) {
        const { sessionId } = await newPage(cdp, 1440, 1000);
        await seedStorage(cdp, sessionId, t, 'portal.html', 'owner');
        await shot(cdp, sessionId, 'p3-home-full.png', { full: true, height: 1000 });
    },
    async 'p4-record'(cdp, t) {
        const { sessionId } = await newPage(cdp);
        await seedStorage(cdp, sessionId, t, 'portal.html', 'owner');
        await cdp.eval(sessionId, `document.querySelector('[data-tab="recs"]').click(); 1`);
        await sleep(1200);
        await shot(cdp, sessionId, 'p4-records.png');
    },
    async 'p5-ai'(cdp, t) {
        const { sessionId } = await newPage(cdp, 1440, 1000);
        await seedStorage(cdp, sessionId, t, 'portal.html', 'owner');
        await cdp.eval(sessionId, `document.getElementById('triageBtn').click(); 1`);
        await sleep(900);
        await cdp.eval(sessionId, `(() => {
            const i = document.querySelector('.ai-input');
            i.value = '我家猫吐了两天，今天不吃东西，精神也不太好';
            i.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('.ai-send').click();
            return 1;
        })()`);
        // 等回复落地：气泡数 >= 2 且没有 typing
        for (let i = 0; i < 40; i++) {
            const st = await cdp.eval(sessionId, `(() => ({
                n: document.querySelectorAll('.ai-msg').length,
                typing: !!document.querySelector('.ai-typing')
            }))()`);
            if (st.n >= 2 && !st.typing) break;
            await sleep(1000);
        }
        await sleep(600);
        await shot(cdp, sessionId, 'p5-ai-triage.png');
    },
    async 'p6-mobile'(cdp, t) {
        const { sessionId } = await newPage(cdp, 390, 844);
        await seedStorage(cdp, sessionId, t, 'portal.html', 'owner');
        await shot(cdp, sessionId, 'p6-mobile.png', { width: 390, height: 844 });
    },

    /* 员工端 */
    async 's1-dashboard'(cdp, t) {
        const { sessionId } = await newPage(cdp, 1440, 940);
        await seedStorage(cdp, sessionId, t, 'dashboard.html', 'staff');
        await shot(cdp, sessionId, 's1-dashboard.png', { height: 940 });
    },
    async 's2-queue'(cdp, t) {
        const { sessionId } = await newPage(cdp, 1440, 1000);
        await seedStorage(cdp, sessionId, t, 'queue.html', 'staff');
        await shot(cdp, sessionId, 's2-queue.png', { height: 1000 });
    },
    async 's3-records'(cdp, t) {
        const { sessionId } = await newPage(cdp, 1440, 1000);
        await seedStorage(cdp, sessionId, t, 'records.html', 'staff');
        await shot(cdp, sessionId, 's3-records.png', { height: 1000 });
    },
    async 's4-bills'(cdp, t) {
        const { sessionId } = await newPage(cdp, 1440, 1000);
        await seedStorage(cdp, sessionId, t, 'bills.html', 'staff');
        await shot(cdp, sessionId, 's4-bills.png', { height: 1000 });
    },
    async 's5-medicines'(cdp, t) {
        const { sessionId } = await newPage(cdp, 1440, 1000);
        await seedStorage(cdp, sessionId, t, 'medicines.html', 'staff');
        await shot(cdp, sessionId, 's5-medicines.png', { height: 1000 });
    },
    async 's6-appointments'(cdp, t) {
        const { sessionId } = await newPage(cdp, 1440, 1000);
        await seedStorage(cdp, sessionId, t, 'appointments.html', 'staff');
        await shot(cdp, sessionId, 's6-appointments.png', { height: 1000 });
    },
    async 's8-login'(cdp) {
        const { sessionId } = await newPage(cdp);
        await goto(cdp, sessionId, BASE + '/index.html', 1200);
        await shot(cdp, sessionId, 's8-login.png');
    },
    /* B 端工作台与叫号大屏 */
    async 's9-display'(cdp) {
        const { sessionId } = await newPage(cdp, 1600, 900);
        await goto(cdp, sessionId, BASE + '/display.html', 1800);
        await shot(cdp, sessionId, 's9-display.png', { width: 1600, height: 900 });
    },
    async 's10-consult'(cdp, t) {
        const { sessionId } = await newPage(cdp, 1440, 900);
        await seedStorage(cdp, sessionId, t, 'consult.html', 'staff');
        await sleep(600);
        await shot(cdp, sessionId, 's10-consult.png');
    },
    async 's11-workorders'(cdp, t) {
        const { sessionId } = await newPage(cdp, 1440, 900);
        await seedStorage(cdp, sessionId, t, 'workorders.html', 'staff');
        await shot(cdp, sessionId, 's11-workorders.png');
    },
    async 's12-intake'(cdp, t) {
        const { sessionId } = await newPage(cdp, 1440, 900);
        await seedStorage(cdp, sessionId, t, 'intake.html', 'staff');
        await shot(cdp, sessionId, 's12-intake.png');
    }
};

(async () => {
    fs.mkdirSync(OUT, { recursive: true });
    const want = process.argv.slice(2);
    const list = want.length ? want : Object.keys(scenes);
    const { proc, cdp } = await launch();
    try {
        const t = await tokens();
        for (const name of list) {
            if (!scenes[name]) { console.log('未知场景：' + name); continue; }
            console.log('▶ ' + name);
            await scenes[name](cdp, t);
        }
    } finally {
        proc.kill();
    }
    console.log('\n完成，输出目录：' + OUT);
})();
