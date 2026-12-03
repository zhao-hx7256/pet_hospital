const BASE = 'http://localhost:3000';

(async () => {
    const login = await fetch(BASE + '/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: '123456' })
    });
    const { token } = await login.json();
    const H = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };

    async function call(path, body) {
        const t0 = Date.now();
        const r = await fetch(BASE + path, { method: 'POST', headers: H, body: JSON.stringify(body) });
        const j = await r.json();
        return { ms: Date.now() - t0, j };
    }

    console.log('==== 数据分析 ====');
    const a = await call('/api/ai/analysis', { question: '本月收入对比上月有什么变化？' });
    const ans = a.j.answer || ('错误：' + a.j.error);
    console.log('耗时', (a.ms / 1000).toFixed(1) + 's');
    console.log('开头:', JSON.stringify(ans.slice(0, 50)));
    console.log('残留状态词:', /sql语句生成|格式转换中|SQL计算完毕|代码执行生成/.test(ans));
    console.log('含图表块:', ans.includes('```echarts'));
    console.log('字数:', ans.length);

    console.log('\n==== 导诊 ====');
    const t = await call('/api/ai/triage', { query: '我家猫一直挠耳朵，耳朵里有黑褐色脏东西，该挂什么科？' });
    const ta = t.j.answer || ('错误：' + t.j.error);
    console.log('耗时', (t.ms / 1000).toFixed(1) + 's');
    console.log('回答:', ta.slice(0, 300));
})();
