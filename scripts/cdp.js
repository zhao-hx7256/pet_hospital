/**
 * 轻量 CDP 客户端：连到已经打开的受控 Edge（默认 9222），执行 JS / 截图 / 导航。
 *
 * 跟 scripts/shots.js 的区别：shots.js 自己 launch 一个无头浏览器跑固定脚本；
 * 这个工具连的是**有人正在用的那个窗口**，用来做需要登录态的交互操作。
 *
 * 用法：
 *   node scripts/cdp.js text                     # 打印页面可见文字（排查结构最常用）
 *   node scripts/cdp.js eval "document.title"    # 执行表达式并打印结果
 *   node scripts/cdp.js run ./tmp/step1.js       # 执行一个 js 文件（支持 await）
 *   node scripts/cdp.js shot out.png             # 整页截图
 *   node scripts/cdp.js goto https://xxx         # 导航
 *   node scripts/cdp.js url                      # 当前页面地址
 *
 * 环境变量 CDP_PORT 可改端口，默认 9222；CDP_MATCH 可按 url 片段选标签页。
 */
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.CDP_PORT) || 9222;
const MATCH = process.env.CDP_MATCH || '';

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
    send(method, params = {}) {
        const id = ++this.id;
        this.ws.send(JSON.stringify({ id, method, params }));
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            setTimeout(() => {
                if (this.pending.has(id)) {
                    this.pending.delete(id);
                    reject(new Error('CDP 超时: ' + method));
                }
            }, 60000);
        });
    }
    async eval(expression, awaitPromise = true) {
        const r = await this.send('Runtime.evaluate', {
            expression, awaitPromise, returnByValue: true, userGesture: true
        });
        if (r.exceptionDetails) {
            throw new Error('页面 JS 异常: ' +
                JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails).slice(0, 500));
        }
        return r.result && r.result.value;
    }
}

async function pickTarget() {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
    const list = await r.json();
    const pages = list.filter(t => t.type === 'page' && !t.url.startsWith('chrome-extension://'));
    if (!pages.length) throw new Error('没有可用的页面标签，先打开一个网页');
    if (MATCH) {
        const hit = pages.find(p => p.url.includes(MATCH));
        if (hit) return hit;
    }
    // 默认取最后一个非空白页，通常就是刚操作的那个
    return pages.reverse().find(p => p.url !== 'about:blank') || pages[0];
}

async function connect() {
    const t = await pickTarget();
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    return { cdp: new CDP(ws), target: t, ws };
}

async function main() {
    const [cmd, arg] = process.argv.slice(2);
    if (!cmd) {
        console.log('用法见文件头注释');
        process.exit(1);
    }
    const { cdp, target, ws } = await connect();

    try {
        if (cmd === 'url') {
            console.log(target.url);
        } else if (cmd === 'text') {
            const txt = await cdp.eval('document.body ? document.body.innerText : ""');
            console.log(String(txt || '').trim().slice(0, 6000));
        } else if (cmd === 'eval') {
            const v = await cdp.eval(arg);
            console.log(typeof v === 'object' ? JSON.stringify(v, null, 1) : v);
        } else if (cmd === 'run') {
            const code = fs.readFileSync(path.resolve(arg), 'utf8');
            const v = await cdp.eval(`(async () => { ${code} })()`);
            console.log(typeof v === 'object' ? JSON.stringify(v, null, 1) : v);
        } else if (cmd === 'shot') {
            const out = path.resolve(arg || 'shot.png');
            const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
            fs.writeFileSync(out, Buffer.from(data, 'base64'));
            console.log('已保存', out);
        } else if (cmd === 'goto') {
            await cdp.send('Page.navigate', { url: arg });
            await sleep(2500);
            console.log('已导航', arg);
        } else {
            throw new Error('未知命令: ' + cmd);
        }
    } finally {
        ws.close();
    }
}

main().catch(e => {
    console.error('失败:', e.message);
    process.exit(1);
});
