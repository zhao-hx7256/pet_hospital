/**
 * 列表分页回归测试
 * ------------------------------------------------------------------
 * 覆盖：默认分页、翻页不重复、pageSize=0 全量、非法参数兜底、
 *       上限截断、搜索与分页组合、越界页、五个接口行为一致。
 *
 * 用法：先启动 node app.js，再执行 npm run test:paging
 * 只读，不会写入数据。
 */
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3000';

let pass = 0, fail = 0;
const failures = [];

function check(name, cond, extra = '') {
    if (cond) { pass++; console.log(`  ✓ ${name}`); }
    else { fail++; failures.push(name + (extra ? ` -> ${extra}` : '')); console.log(`  ✗ ${name} ${extra}`); }
}

async function api(path, { method = 'GET', body, token } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(BASE + path, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    return { status: res.status, data };
}

const ENDPOINTS = ['/api/owners', '/api/pets', '/api/appointments', '/api/records', '/api/bills'];

(async () => {
    console.log('=== 登录 ===');
    const login = await api('/api/login', { method: 'POST', body: { username: 'admin', password: '123456' } });
    check('管理员登录成功', login.status === 200 && !!login.data.token, JSON.stringify(login.data).slice(0, 80));
    const token = login.data.token;

    console.log('\n=== 1. 五个列表接口都返回统一结构 ===');
    for (const ep of ENDPOINTS) {
        const r = await api(ep, { token });
        const d = r.data || {};
        check(`${ep} 返回 { rows, total, page, pageSize }`,
            r.status === 200 && Array.isArray(d.rows) && typeof d.total === 'number'
            && d.page === 1 && d.pageSize === 20,
            `status=${r.status} keys=${Object.keys(d).join(',')}`);
    }

    console.log('\n=== 2. 默认每页 20 条、total 是全量 ===');
    const p1 = await api('/api/records?page=1&pageSize=20', { token });
    const all = await api('/api/records?pageSize=0', { token });
    check('第一页返回 20 条', p1.data.rows.length === 20, `len=${p1.data.rows.length}`);
    check('pageSize=0 返回全量', all.data.rows.length === all.data.total && all.data.pageSize === 0,
        `rows=${all.data.rows.length} total=${all.data.total}`);
    check('全量条数大于一页（有分页的必要）', all.data.total > 20, `total=${all.data.total}`);

    console.log('\n=== 3. 翻页不重复、不丢数据 ===');
    const p2 = await api('/api/records?page=2&pageSize=20', { token });
    const id1 = new Set(p1.data.rows.map(r => r.id));
    const overlap = p2.data.rows.filter(r => id1.has(r.id));
    check('第二页与第一页无重复', overlap.length === 0, `重复 ${overlap.length} 条`);
    check('第二页页码正确', p2.data.page === 2, `page=${p2.data.page}`);
    const seen = new Set([...p1.data.rows, ...p2.data.rows].map(r => r.id));
    check('两页合计 40 条不重复', seen.size === 40, `去重后 ${seen.size}`);

    console.log('\n=== 4. 非法参数兜底 ===');
    for (const [q, expectPage, expectSize, label] of [
        ['page=0&pageSize=20', 1, 20, 'page=0 归一到 1'],
        ['page=-5&pageSize=20', 1, 20, 'page 为负数归一到 1'],
        ['page=abc&pageSize=20', 1, 20, 'page 非数字归一到 1'],
        ['page=1&pageSize=abc', 1, 20, 'pageSize 非数字用默认 20'],
        ['page=1&pageSize=-3', 1, 20, 'pageSize 负数用默认 20'],
        ['page=1&pageSize=9999', 1, 100, 'pageSize 超上限截断到 100']
    ]) {
        const r = await api('/api/records?' + q, { token });
        check(`${label}`, r.data.page === expectPage && r.data.pageSize === expectSize,
            `page=${r.data.page} pageSize=${r.data.pageSize}`);
    }

    console.log('\n=== 5. 越界页 ===');
    const over = await api('/api/records?page=9999&pageSize=20', { token });
    check('越界页返回空 rows 而不是报错', over.status === 200 && over.data.rows.length === 0,
        `status=${over.status} len=${over.data && over.data.rows.length}`);
    check('越界页 total 仍是全量', over.data.total === all.data.total, `total=${over.data.total}`);

    console.log('\n=== 6. 搜索与分页组合 ===');
    const searched = await api('/api/owners?q=' + encodeURIComponent('张') + '&page=1&pageSize=5', { token });
    check('搜索后 total 缩小', searched.data.total > 0 && searched.data.total < 65,
        `total=${searched.data.total}`);
    check('搜索结果确实都含关键字',
        searched.data.rows.every(o => (o.name || '').includes('张')),
        searched.data.rows.map(o => o.name).join(','));

    console.log('\n=== 7. 筛选条件与分页共存 ===');
    const unpaid = await api('/api/bills?pay_status=' + encodeURIComponent('未支付') + '&page=1&pageSize=5', { token });
    check('未支付筛选生效', unpaid.status === 200 && unpaid.data.rows.every(b => b.pay_status === '未支付'),
        `status=${unpaid.status}`);
    check('筛选后 total 是全量未付笔数', unpaid.data.total >= unpaid.data.rows.length, `total=${unpaid.data.total}`);

    console.log('\n============================');
    console.log(`通过 ${pass} 项，失败 ${fail} 项`);
    if (fail) {
        console.log('\n失败明细：');
        failures.forEach(f => console.log('  - ' + f));
        process.exit(1);
    }
})();
