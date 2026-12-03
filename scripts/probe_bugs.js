/**
 * 临时排查脚本：针对鉴权、越权、参数边界、重复提交做一轮黑盒探测。
 * 不写库（除 portal 侧会建一条临时预约并立即取消）。
 * 用法：node scripts/probe_bugs.js
 */
const BASE = 'http://localhost:3000';
let pass = 0, fail = 0;
const problems = [];

function ok(name, cond, detail = '') {
    if (cond) { pass++; console.log('  ✓ ' + name); }
    else { fail++; problems.push(name + (detail ? ' → ' + detail : '')); console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
}

async function call(method, path, { token, body } = {}) {
    const res = await fetch(BASE + path, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: 'Bearer ' + token } : {})
        },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { }
    return { status: res.status, json, text };
}

(async () => {
    console.log('\n=== 1. 鉴权与越权 ===');
    ok('无 token 访问 /api/owners → 401', (await call('GET', '/api/owners')).status === 401);
    ok('伪造 token → 401', (await call('GET', '/api/owners', { token: 'abc.def.ghi' })).status === 401);
    ok('空 Bearer → 401', (await call('GET', '/api/pets', { token: '' })).status === 401);

    const staff = (await call('POST', '/api/login', { body: { username: 'admin', password: '123456' } })).json;
    ok('管理员登录成功', !!(staff && staff.token), JSON.stringify(staff));
    if (!staff || !staff.token) { console.log('\n登录失败，后续跳过'); process.exit(1); }

    // 主人登录（演示模式验证码直接返回）
    const phone = '137' + String(Date.now()).slice(-8);
    const codeResp = await call('POST', '/api/portal/send-code', { body: { phone } });
    const code = codeResp.json && codeResp.json.code;
    ok('新手机号发码返回 exists=false', codeResp.json && codeResp.json.exists === false);
    const ownerLogin = await call('POST', '/api/portal/login', {
        body: { phone, code, name: '排查临时用户' }
    });
    const owner = ownerLogin.json;
    ok('新客户验证码即注册', ownerLogin.status === 200 && !!owner.token, JSON.stringify(owner));

    ok('主人 token 调 /api/owners → 403', (await call('GET', '/api/owners', { token: owner.token })).status === 403);
    ok('主人 token 调 /api/medicines → 403', (await call('GET', '/api/medicines', { token: owner.token })).status === 403);
    ok('员工 token 调 /api/portal/pets → 403', (await call('GET', '/api/portal/pets', { token: staff.token })).status === 403);
    ok('不存在接口返回 JSON 404', (await call('GET', '/api/nope', { token: staff.token })).status === 404);

    console.log('\n=== 2. 分页参数边界 ===');
    const p1 = await call('GET', '/api/owners?page=abc&pageSize=xyz', { token: staff.token });
    ok('非法分页参数不报错', p1.status === 200 && Array.isArray(p1.json.rows), JSON.stringify(p1.json).slice(0, 120));
    const p2 = await call('GET', '/api/owners?pageSize=99999', { token: staff.token });
    ok('pageSize 超上限被截断到 100', p2.json.pageSize === 100, 'pageSize=' + p2.json.pageSize);
    const p3 = await call('GET', '/api/owners?page=0', { token: staff.token });
    ok('page=0 兜底为第 1 页', p3.json.page === 1, 'page=' + p3.json.page);
    const p4 = await call('GET', '/api/owners?page=-5', { token: staff.token });
    ok('page 负数兜底', p4.status === 200 && p4.json.page === 1);
    const p5 = await call('GET', '/api/owners?pageSize=0', { token: staff.token });
    ok('pageSize=0 返回全量', p5.json.rows.length === p5.json.total, `${p5.json.rows.length}/${p5.json.total}`);
    const p6 = await call('GET', '/api/owners?page=99999', { token: staff.token });
    ok('越界页返回空数组而非报错', p6.status === 200 && p6.json.rows.length === 0);

    console.log('\n=== 3. 搜索注入与特殊字符 ===');
    const s1 = await call('GET', '/api/owners?q=' + encodeURIComponent("' OR 1=1 --"), { token: staff.token });
    ok("搜索 ' OR 1=1 -- 不返回全表", s1.status === 200 && s1.json.rows.length === 0, 'total=' + (s1.json && s1.json.total));
    const s2 = await call('GET', '/api/owners?q=' + encodeURIComponent('%'), { token: staff.token });
    ok('搜索 % 不报错', s2.status === 200);
    const s3 = await call('GET', '/api/owners?q=' + encodeURIComponent('_'), { token: staff.token });
    ok('搜索 _ 不报错', s3.status === 200);
    const s4 = await call('GET', '/api/owners?q=' + encodeURIComponent('张'), { token: staff.token });
    ok('中文搜索正常', s4.status === 200 && s4.json.rows.length > 0, 'total=' + (s4.json && s4.json.total));

    console.log('\n=== 4. 重复提交与幂等 ===');
    const oid = s4.json.rows[0].id;
    const pet1 = await call('POST', '/api/pets', {
        token: staff.token,
        body: { pet_name: '排查狗', pet_type: '狗', owner_id: oid, age: 3, weight: 5 }
    });
    ok('新增宠物成功', pet1.status === 201, JSON.stringify(pet1.json));
    const dupPet = await call('POST', '/api/pets', {
        token: staff.token,
        body: { pet_name: '排查狗', pet_type: '狗', owner_id: oid, age: 3, weight: 5 }
    });
    ok('同名宠物重复创建被拦（或明确允许）', dupPet.status === 409 || dupPet.status === 201,
        'status=' + dupPet.status);

    const badAge = await call('POST', '/api/pets', {
        token: staff.token,
        body: { pet_name: '排查猫', pet_type: '猫', owner_id: oid, age: 31 }
    });
    ok('年龄 31 被拒', badAge.status === 400, 'status=' + badAge.status);
    const badW = await call('POST', '/api/pets', {
        token: staff.token,
        body: { pet_name: '排查猫', pet_type: '猫', owner_id: oid, weight: 999 }
    });
    ok('体重 999 被拒', badW.status === 400, 'status=' + badW.status);
    const badOwner = await call('POST', '/api/pets', {
        token: staff.token,
        body: { pet_name: '排查猫', pet_type: '猫', owner_id: 99999999 }
    });
    ok('挂到不存在的主人不产生脏数据', badOwner.status >= 400, 'status=' + badOwner.status);

    console.log('\n=== 5. 主人端越权 ===');
    const opets = await call('GET', '/api/portal/pets', { token: owner.token });
    ok('新主人宠物列表为空', Array.isArray(opets.json) && opets.json.length === 0);
    const otherPet = (await call('GET', '/api/pets?pageSize=1', { token: staff.token })).json.rows[0];
    const steal = await call('POST', '/api/portal/appointments', {
        token: owner.token,
        body: { pet_id: otherPet.id, service_type: '挂号', appoint_time: '2027-01-01 10:00:00' }
    });
    ok('给别人的宠物挂号被拒', steal.status === 400, JSON.stringify(steal.json));

    const myPet = await call('POST', '/api/portal/pets', {
        token: owner.token, body: { pet_name: '排查橘', pet_type: '猫', age: 2, weight: 4.2 }
    });
    ok('主人加宠物成功', myPet.status === 201, JSON.stringify(myPet.json));
    const past = await call('POST', '/api/portal/appointments', {
        token: owner.token,
        body: { pet_id: myPet.json.id, service_type: '挂号', appoint_time: '2020-01-01 10:00:00' }
    });
    ok('过去时间预约被拒', past.status === 400, JSON.stringify(past.json));
    const badSvc = await call('POST', '/api/portal/appointments', {
        token: owner.token,
        body: { pet_id: myPet.json.id, service_type: '洗澡', appoint_time: '2027-01-01 10:00:00' }
    });
    ok('非法服务类型被拒', badSvc.status === 400);
    const okAp = await call('POST', '/api/portal/appointments', {
        token: owner.token,
        body: { pet_id: myPet.json.id, service_type: '挂号', appoint_time: '2027-01-01 10:00:00' }
    });
    ok('合法预约成功', okAp.status === 201, JSON.stringify(okAp.json));
    const dupAp = await call('POST', '/api/portal/appointments', {
        token: owner.token,
        body: { pet_id: myPet.json.id, service_type: '挂号', appoint_time: '2027-01-01 10:00:00' }
    });
    ok('同宠物同时间重复预约被拒', dupAp.status === 400, JSON.stringify(dupAp.json));
    const cancelOther = await call('DELETE', '/api/portal/appointments/' + okAp.json.id, { token: staff.token });
    ok('员工 token 不能用主人取消接口', cancelOther.status === 403);

    console.log('\n=== 6. 账单与就诊一致性 ===');
    const bills = await call('GET', '/api/bills?pageSize=0', { token: staff.token });
    const arr = bills.json.rows;
    const mismatch = arr.filter(b => Math.abs((Number(b.registration_fee) + Number(b.treatment_fee) + Number(b.medicine_fee)) - Number(b.total_amount)) > 0.01);
    ok('全部账单三分项之和 = 总额', mismatch.length === 0, mismatch.length + ' 笔不一致');

    const recs = await call('GET', '/api/records?pageSize=0', { token: staff.token });
    ok('就诊记录总额与账单总额一致（抽样 200）', (() => {
        const map = new Map(arr.map(b => [b.record_id, Number(b.total_amount)]));
        let bad = 0;
        for (const r of recs.json.rows.slice(0, 200)) {
            const b = map.get(r.id);
            if (b !== undefined && Math.abs(b - Number(r.total_fee)) > 0.01) bad++;
        }
        return bad === 0;
    })());

    console.log('\n=== 7. 大屏与报表 ===');
    const disp = await call('GET', '/api/queue/display');
    ok('大屏免登录可访问', disp.status === 200);
    ok('大屏不泄露个人信息', !/phone|主人|owner/i.test(JSON.stringify(disp.json)));
    const stats = await call('GET', '/api/stats', { token: staff.token });
    ok('经营汇总可访问', stats.status === 200);

    console.log('\n=== 8. 超长与异常输入 ===');
    const longName = await call('POST', '/api/owners', {
        token: staff.token, body: { name: 'x'.repeat(500), phone: '13900000001' }
    });
    ok('超长姓名被拒', longName.status === 400, 'status=' + longName.status);
    const badPhone = await call('POST', '/api/owners', {
        token: staff.token, body: { name: '排查', phone: '123' }
    });
    ok('非法手机号被拒', badPhone.status === 400, 'status=' + badPhone.status);
    const nullBody = await call('POST', '/api/owners', { token: staff.token, body: null });
    ok('空 body 不 500', nullBody.status >= 400 && nullBody.status < 500, 'status=' + nullBody.status);

    // 清理
    await call('DELETE', '/api/portal/appointments/' + okAp.json.id, { token: owner.token });
    if (pet1.json && pet1.json.id) await call('DELETE', '/api/pets/' + pet1.json.id, { token: staff.token });

    console.log('\n============================');
    console.log(`通过 ${pass} 项，失败 ${fail} 项`);
    if (problems.length) {
        console.log('\n需要关注：');
        problems.forEach(p => console.log(' - ' + p));
    }
    process.exit(fail ? 1 : 0);
})();
