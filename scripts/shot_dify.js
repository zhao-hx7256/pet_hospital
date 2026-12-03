/**
 * 登录 Dify 后台，截取导诊工作流画布。
 * 账号密码从环境变量 DIFY_EMAIL / DIFY_PASS 读取，不写死在代码里。
 * 用法：node scripts/shot_dify.js
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9355;
const DIFY = 'http://localhost';
const APP_ID = '74a575a5-9be7-4b6d-a359-da2dd920133f';
const OUT = path.join(__dirname, '..', 'assets', 'shots');
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
    const email = process.env.DIFY_EMAIL;
    const pass = process.env.DIFY_PASS;
    if (!email || !pass) throw new Error('缺少 DIFY_EMAIL / DIFY_PASS');

    const profile = path.join(os.tmpdir(), 'edge-dify-' + Date.now());
    const proc = spawn(EDGE, [
        '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
        '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile,
        '--window-size=1920,1200', 'about:blank'
    ], { stdio: 'ignore' });

    let info;
    for (let i = 0; i < 60; i++) {
        try { info = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); break; }
        catch (e) { await sleep(300); }
    }
    const ws = new WebSocket(info.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

    let id = 0; const pend = new Map();
    ws.onmessage = e => {
        const m = JSON.parse(e.data);
        if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); }
    };
    const send = (method, params = {}, sid) => new Promise(res => {
        const i = ++id; pend.set(i, res);
        ws.send(JSON.stringify({ id: i, method, params, ...(sid ? { sessionId: sid } : {}) }));
    });
    const ev = async (sid, expr) => {
        const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sid);
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 200));
        return r.result.value;
    };
    const snap = async (sid, file, full = false) => {
        const p = { format: 'png', captureBeyondViewport: full };
        if (full) {
            const m = await send('Page.getLayoutMetrics', {}, sid);
            p.clip = { x: 0, y: 0, width: 1920, height: Math.ceil((m.cssContentSize || m.contentSize).height), scale: 1 };
        }
        const { data } = await send('Page.captureScreenshot', p, sid);
        fs.writeFileSync(path.join(OUT, file), Buffer.from(data, 'base64'));
        console.log('  · ' + file);
    };

    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    await send('Emulation.setDeviceMetricsOverride', {
        width: 1920, height: 1200, deviceScaleFactor: 2, mobile: false
    }, sessionId);
    await send('Browser.setDownloadBehavior', {
        behavior: 'allow', downloadPath: path.join(OUT), eventsEnabled: true
    });

    try {
        console.log('▶ 登录 Dify');
        await send('Page.navigate', { url: DIFY + '/signin' }, sessionId);
        await sleep(4000);

        await ev(sessionId, `(() => {
            const set = (el, v) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, v);
                el.dispatchEvent(new Event('input', { bubbles: true }));
            };
            const inputs = [...document.querySelectorAll('input')];
            const mail = inputs.find(i => /email|account/i.test(i.name + i.type + i.placeholder));
            const pwd = inputs.find(i => i.type === 'password');
            if (!mail || !pwd) return 'no-input:' + inputs.length;
            set(mail, ${JSON.stringify(email)});
            set(pwd, ${JSON.stringify(pass)});
            return 'filled';
        })()`).then(r => console.log('    表单：' + r));

        await sleep(500);
        await ev(sessionId, `(() => {
            const btn = [...document.querySelectorAll('button')].find(b => /登录|Sign in|Login/i.test(b.textContent));
            if (btn) { btn.click(); return 'clicked'; }
            return 'no-button';
        })()`).then(r => console.log('    提交：' + r));

        await sleep(6000);
        const where = await ev(sessionId, 'location.pathname');
        console.log('    当前页面：' + where);

        console.log('▶ 工作流画布');
        await send('Page.navigate', { url: `${DIFY}/app/${APP_ID}/workflow` }, sessionId);
        await sleep(9000);

        // 画布自带「导出图片 → 整个工作流 → PNG」，比手动缩放截图清晰
        const before = new Set(fs.readdirSync(OUT));
        await ev(sessionId, `(() => {
            const btn = [...document.querySelectorAll('button')]
                .find(b => b.getAttribute('aria-label') === '导出图片');
            if (btn) btn.click();
            return !!btn;
        })()`);
        await sleep(700);
        await ev(sessionId, `(() => {
            const items = [...document.querySelectorAll('button,div,span')]
                .filter(e => (e.textContent || '').trim() === '导出为 PNG' && e.offsetParent);
            if (!items.length) return 'none';
            // 优先点「整个工作流」那一组的最后一项
            items[items.length - 1].click();
            return 'clicked:' + items.length;
        })()`).then(r => console.log('    导出 PNG：' + r));

        let exported = null;
        for (let i = 0; i < 30; i++) {
            await sleep(600);
            const now = fs.readdirSync(OUT).filter(f => !before.has(f) && /\.(png|jpg|jpeg)$/i.test(f));
            if (now.length) { exported = now[0]; break; }
        }
        if (exported) {
            fs.renameSync(path.join(OUT, exported), path.join(OUT, 'd1-workflow-export.png'));
            console.log('  · d1-workflow-export.png（画布导出）');
        } else {
            console.log('    未拿到导出文件');
        }

        // 重新载入，放大到约 100% 截一张能看清文字的局部
        await send('Page.navigate', { url: `${DIFY}/app/${APP_ID}/workflow` }, sessionId);
        await sleep(7000);
        await ev(sessionId, `(() => {
            const plus = [...document.querySelectorAll('button')]
                .find(b => b.getAttribute('aria-label') === '放大');
            if (plus) { plus.click(); plus.click(); }
            const tidy = [...document.querySelectorAll('button')]
                .find(b => b.getAttribute('aria-label') === '整理节点');
            if (tidy) tidy.click();
            return 1;
        })()`);
        await sleep(2500);
        await snap(sessionId, 'd1-workflow.png');

        // 节点详情：点一下分诊检索节点附近的画布，截右侧面板
        console.log('完成');
    } finally {
        proc.kill();
    }
})();
