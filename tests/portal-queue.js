/**
 * 主人端 + 叫号排队的接口验收。
 *
 * 覆盖：
 *   1. 员工登录 → 叫号工作台/今日队列可读
 *   2. 建一条今天的预约 → 签到取号 → 叫号 → 开始就诊 → 完成（预约同步置为已完成）
 *   3. 重复签到被拒
 *   4. 叫号工作台只对员工开放，返回里不含完整手机号
 *   5. 主人手机号 + 验证码登录（演示模式验证码由接口返回）
 *   6. 主人只能看到自己的数据；调员工接口被 403 拦下
 *   7. 主人用导诊时，身份来自 token（identified=true），不用传手机号
 *
 * 运行：npm run test:portal（需要后端和 MySQL 在跑）
 */
const BASE = process.env.BASE_URL || 'http://localhost:3000';

let pass = 0, fail = 0;
const fails = [];

function check(name, ok, detail) {
    if (ok) { pass++; console.log('  ✅ ' + name); }
    else { fail++; fails.push(name + '  →  ' + (detail || '')); console.log('  ❌ ' + name + '  →  ' + (detail || '')); }
}

async function req(method, path, { body, token } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const r = await fetch(BASE + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    let data = null;
    const text = await r.text();
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = { raw: text.slice(0, 200) }; }
    return { status: r.status, data };
}

function todayLocal(offsetMinutes) {
    const d = new Date(Date.now() + (offsetMinutes || 0) * 60000);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:00`;
}

(async () => {
    console.log('\n=== 1. 员工登录与叫号读取 ===');
    const login = await req('POST', '/api/login', { body: { username: 'admin', password: '123456' } });
    check('员工登录成功', login.status === 200 && !!login.data.token, JSON.stringify(login.data).slice(0, 80));
    const staff = login.data.token;

    const board0 = await req('GET', '/api/queue/board', { token: staff });
    check('工作台可读', board0.status === 200 && Array.isArray(board0.data.board), board0.status);
    check('工作台按医生分组', (board0.data.board || []).length > 0, '医生数=' + (board0.data.board || []).length);

    console.log('\n=== 2. 建预约 → 取号 → 叫号 → 就诊 → 完成 ===');
    const mk = await req('POST', '/api/appointments', {
        token: staff,
        body: { pet_id: 1, doc_id: 1, appoint_time: todayLocal(10), service_type: '挂号' }
    });
    check('今日预约创建成功', mk.status === 201 && !!mk.data.id, JSON.stringify(mk.data).slice(0, 100));
    const appointId = mk.data.id;

    const ck = await req('POST', '/api/queue/checkin', { token: staff, body: { appointmentId: appointId } });
    check('签到取号成功', ck.status === 201 && /^A\d{3}$/.test(ck.data.ticketNo || ''), JSON.stringify(ck.data).slice(0, 110));
    const ticketNo = ck.data.ticketNo;
    const ticketId = ck.data.id;

    const ck2 = await req('POST', '/api/queue/checkin', { token: staff, body: { appointmentId: appointId } });
    check('同一预约不能重复取号', ck2.status === 409, 'HTTP ' + ck2.status);

    const today = await req('GET', '/api/queue/today', { token: staff });
    const mine = (today.data.rows || []).find(r => r.id === ticketId);
    check('今日队列里能查到该号', !!mine, '未找到 ' + ticketId);
    check('号票初始状态为等待', mine && mine.status === '等待', mine && mine.status);
    check('队列带平均就诊时长估算', Number(today.data.avgMinutes) > 0, String(today.data.avgMinutes));

    const call = await req('POST', `/api/queue/${ticketId}/call`, { token: staff, body: {} });
    check('叫号成功', call.status === 200, JSON.stringify(call.data).slice(0, 80));

    const board = await req('GET', '/api/queue/board', { token: staff });
    const boardRow = (board.data.board || []).map(g => g.calling).filter(Boolean)
        .find(r => r.ticket_no === ticketNo);
    check('工作台显示该号为叫号中', boardRow && boardRow.status === '叫号中', JSON.stringify(board.data).slice(0, 120));
    check('工作台返回不含完整手机号', !JSON.stringify(board.data).match(/1[3-9]\d{9}/), JSON.stringify(board.data).slice(0, 120));
    const boardNoAuth = await req('GET', '/api/queue/board');
    check('工作台未登录不可访问', boardNoAuth.status === 401 || boardNoAuth.status === 403, 'HTTP ' + boardNoAuth.status);

    // 叫号大屏：免登录只读公开信息（号票 / 诊室 / 宠物名 / 优先级），不含主人手机号
    const disp = await req('GET', '/api/queue/display');
    check('大屏免登录可访问', disp.status === 200, 'HTTP ' + disp.status);
    const dispRow = (disp.data.calling || []).find(c => c.ticketNo === ticketNo);
    check('大屏显示正在叫的号', !!dispRow, JSON.stringify(disp.data.calling));
    check('大屏带优先级且默认 P2', dispRow && dispRow.priority === 'P2', dispRow && dispRow.priority);
    check('大屏返回急症候诊计数',
        typeof disp.data.urgentWaiting === 'number' && typeof disp.data.waitingTotal === 'number',
        JSON.stringify({ u: disp.data.urgentWaiting, w: disp.data.waitingTotal }));
    const dispText = JSON.stringify(disp.data);
    check('大屏不泄露手机号', !dispText.match(/1[3-9]\d{9}/), dispText.slice(0, 120));
    check('大屏只含公开字段', !!dispRow && !('owner_name' in dispRow) && !('owner_phone' in dispRow) && !('phone' in dispRow),
        JSON.stringify(dispRow));

    const start = await req('POST', `/api/queue/${ticketId}/start`, { token: staff, body: {} });
    check('开始就诊成功', start.status === 200, JSON.stringify(start.data).slice(0, 60));

    const done = await req('POST', `/api/queue/${ticketId}/done`, { token: staff, body: {} });
    check('完成就诊成功', done.status === 200, JSON.stringify(done.data).slice(0, 60));

    const appAfter = await req('GET', '/api/appointments?status=' + encodeURIComponent('已完成'), { token: staff });
    const doneOne = (appAfter.data.rows || []).filter(a => a.id === appointId)[0];
    check('完成叫号后预约同步为已完成', !!doneOne, '预约 ' + appointId + ' 未变成已完成');

    console.log('\n=== 3. 主人登录（手机号 + 验证码） ===');
    const phone = '13801234567';
    const sc = await req('POST', '/api/portal/send-code', { body: { phone } });
    check('发送验证码成功', sc.status === 200 && !!sc.data.code, JSON.stringify(sc.data).slice(0, 100));
    check('老客户被识别（exists=true）', sc.data.exists === true, String(sc.data.exists));

    const bad = await req('POST', '/api/portal/login', { body: { phone, code: '000000' } });
    check('错误验证码被拒', bad.status === 400, 'HTTP ' + bad.status);

    const pl = await req('POST', '/api/portal/login', { body: { phone, code: sc.data.code } });
    check('主人登录成功', pl.status === 200 && !!pl.data.token, JSON.stringify(pl.data).slice(0, 100));
    check('主人身份为「主人」', pl.data.role === '主人', String(pl.data.role));
    const ownerToken = pl.data.token;

    // 每次用不同的陌生号，否则连续跑测试会撞上「60 秒内只能发一次」的限流
    const ghostPhone = '137' + String(Date.now()).slice(-8);
    const np = await req('POST', '/api/portal/send-code', { body: { phone: ghostPhone } });
    check('陌生手机号被判为新客户', np.status === 200 && np.data.exists === false,
        'HTTP ' + np.status + ' exists=' + np.data.exists);

    console.log('\n=== 4. 主人只看自己的数据 ===');
    const myPets = await req('GET', '/api/portal/pets', { token: ownerToken });
    check('能读到自己的宠物', myPets.status === 200 && Array.isArray(myPets.data) && myPets.data.length > 0,
        'HTTP ' + myPets.status);

    const myApps = await req('GET', '/api/portal/appointments', { token: ownerToken });
    check('能读到自己的预约', myApps.status === 200 && Array.isArray(myApps.data), 'HTTP ' + myApps.status);

    const myBills = await req('GET', '/api/portal/bills', { token: ownerToken });
    check('能读到自己的账单', myBills.status === 200 && Array.isArray((myBills.data || {}).rows),
        'HTTP ' + myBills.status);
    check('账单带已付/未付汇总',
        typeof (myBills.data || {}).paid === 'number' && typeof (myBills.data || {}).unpaid === 'number',
        JSON.stringify(myBills.data && { paid: myBills.data.paid, unpaid: myBills.data.unpaid }));

    const leak = await req('GET', '/api/owners', { token: ownerToken });
    check('主人 token 调不到员工接口（403）', leak.status === 403, 'HTTP ' + leak.status);
    const leak2 = await req('GET', '/api/medicines', { token: ownerToken });
    check('主人看不到药品库存', leak2.status === 403, 'HTTP ' + leak2.status);
    const leak3 = await req('GET', '/api/queue/board', { token: ownerToken });
    check('主人看不到叫号工作台', leak3.status === 403, 'HTTP ' + leak3.status);

    const ownerCallStaff = await req('GET', '/api/stats', { token: ownerToken });
    check('主人看不到经营统计', ownerCallStaff.status === 403, 'HTTP ' + ownerCallStaff.status);

    console.log('\n=== 5. 主人导诊：身份来自 token ===');
    const tr = await req('POST', '/api/ai/triage', { token: ownerToken, body: { query: '你好' } });
    check('主人导诊可用', tr.status === 200 && !!tr.data.answer, JSON.stringify(tr.data).slice(0, 120));
    check('后端确认已识别身份', tr.data.identified === true, String(tr.data.identified));
    check('开场能提到自己的宠物',
        /煤球|阿狸|泡芙|上次|复诊|恢复/.test(tr.data.answer || ''),
        (tr.data.answer || '').slice(0, 80));


    console.log('\n=== 6. 员工角色权限（后端真的拦） ===');
    async function asStaff(username) {
        const r = await req('POST', '/api/login', { body: { username, password: '123456' } });
        return r.data.token;
    }
    const docTok = await asStaff('doctor1');
    const frTok = await asStaff('front1');
    const phTok = await asStaff('pharm1');

    check('医生能看处方要用的宠物档案', (await req('GET', '/api/pets', { token: docTok })).status === 200, 'HTTP 非 200');
    check('医生看不到药品库存', (await req('GET', '/api/medicines', { token: docTok })).status === 403, 'HTTP 非 403');
    check('医生看不到收费', (await req('GET', '/api/bills', { token: docTok })).status === 403, 'HTTP 非 403');
    check('医生不能改医生资料', (await req('POST', '/api/doctors', { token: docTok, body: { doc_name: 'x' } })).status === 403, 'HTTP 非 403');
    check('医生能看今日队列', (await req('GET', '/api/queue/board', { token: docTok })).status === 200, 'HTTP 非 200');

    check('前台能开收费单', (await req('GET', '/api/bills', { token: frTok })).status === 200, 'HTTP 非 200');
    check('前台看不到药品库存', (await req('GET', '/api/medicines', { token: frTok })).status === 403, 'HTTP 非 403');
    check('前台不能改医生资料', (await req('PUT', '/api/doctors/1', { token: frTok, body: { doc_name: 'x' } })).status === 403, 'HTTP 非 403');

    check('药房能管药品', (await req('GET', '/api/medicines', { token: phTok })).status === 200, 'HTTP 非 200');
    check('药房看不了收费', (await req('GET', '/api/bills', { token: phTok })).status === 403, 'HTTP 非 403');
    check('药房看不到主人信息', (await req('GET', '/api/owners', { token: phTok })).status === 403, 'HTTP 非 403');

    check('管理员能管医生', (await req('GET', '/api/doctors', { token: staff })).status === 200, 'HTTP 非 200');

    console.log('\n============================');
    console.log(`通过 ${pass} 项，失败 ${fail} 项`);
    if (fail) { console.log('\n失败明细：'); fails.forEach(f => console.log('  - ' + f)); }
    process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试脚本异常:', e); process.exit(1); });
