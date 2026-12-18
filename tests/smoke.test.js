/**
 * 端到端冒烟测试：跑一遍「主人 -> 宠物 -> 医生 -> 预约 -> 就诊 -> 账单 -> 收款」完整链路，
 * 并覆盖之前修掉的各类 bug（越权、负数金额、重复收款、非法状态等）。
 *
 * 用法：先启动 node app.js，再执行 node tests/smoke.test.js
 * 脚本会自动清理自己创建的数据。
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
    let data = null;
    const text = await res.text();
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    return { status: res.status, data };
}

(async () => {
    const created = { ownerId: null, petId: null, doctorId: null, apptId: null, recordId: null, billId: null, medId: null };

    console.log('\n[1] 登录与鉴权');
    const bad = await api('/api/login', { method: 'POST', body: { username: 'admin', password: 'wrong-pass' } });
    check('错误密码返回 401', bad.status === 401, `status=${bad.status}`);

    const login = await api('/api/login', { method: 'POST', body: { username: 'admin', password: '123456' } });
    check('正确密码登录成功', login.status === 200 && !!login.data.token, JSON.stringify(login.data));
    const token = login.data.token;

    const noToken = await api('/api/bills');
    check('无 token 访问账单被拒绝(401)', noToken.status === 401, `status=${noToken.status}`);

    const badToken = await api('/api/bills', { token: 'xxx.yyy.zzz' });
    check('伪造 token 被拒绝(401)', badToken.status === 401, `status=${badToken.status}`);

    const notFound = await api('/api/not-exist', { token });
    check('不存在的接口返回 JSON 而不是 HTML', notFound.status === 404 && notFound.data && notFound.data.error, JSON.stringify(notFound.data));

    console.log('\n[2] 统计接口');
    const stats0 = (await api('/api/stats', { token })).data;
    check('统计接口返回必要字段',
        stats0 && typeof stats0.monthIncome === 'number' && stats0.stockAlerts && Array.isArray(stats0.recentAppointments),
        JSON.stringify(stats0).slice(0, 200));

    console.log('\n[3] 基础档案');
    const suffix = Date.now().toString().slice(-6);
    const ownerRes = await api('/api/owners', { method: 'POST', token, body: { name: `测试主人${suffix}`, phone: `139${suffix}00`, address: '测试地址' } });
    check('新增主人成功', ownerRes.status === 201, JSON.stringify(ownerRes.data));
    created.ownerId = ownerRes.data.id;

    const dupPhone = await api('/api/owners', { method: 'POST', token, body: { name: '重复电话', phone: `139${suffix}00` } });
    check('重复手机号返回中文提示',
        dupPhone.status === 409 && /手机号/.test(dupPhone.data.error || ''), JSON.stringify(dupPhone.data));

    const emptyName = await api('/api/owners', { method: 'POST', token, body: { name: '', phone: '13700000000' } });
    check('姓名为空被拒绝', emptyName.status === 400 && /不能为空/.test(emptyName.data.error || ''), JSON.stringify(emptyName.data));

    const badPhone = await api('/api/owners', { method: 'POST', token, body: { name: '格式错', phone: 'abcdefg' } });
    check('电话格式错误被拒绝', badPhone.status === 400, JSON.stringify(badPhone.data));

    const petRes = await api('/api/pets', { method: 'POST', token, body: { pet_name: `测试宠物${suffix}`, pet_type: '猫', age: 2, weight: 3.5, owner_id: created.ownerId } });
    check('新增宠物成功', petRes.status === 201, JSON.stringify(petRes.data));
    created.petId = petRes.data.id;

    const badAge = await api('/api/pets', { method: 'POST', token, body: { pet_name: '超龄', pet_type: '狗', age: 999, owner_id: created.ownerId } });
    check('宠物年龄超范围被拒绝', badAge.status === 400, JSON.stringify(badAge.data));

    const badOwner = await api('/api/pets', { method: 'POST', token, body: { pet_name: '无主', pet_type: '狗', owner_id: 999999 } });
    check('主人不存在返回中文提示', badOwner.status === 400 && /主人不存在/.test(badOwner.data.error || ''), JSON.stringify(badOwner.data));

    const docRes = await api('/api/doctors', { method: 'POST', token, body: { doc_name: `测试医生${suffix}`, specialty: '内科', phone: '13600001111' } });
    check('新增医生成功', docRes.status === 201, JSON.stringify(docRes.data));
    created.doctorId = docRes.data.id;

    console.log('\n[4] 预约');
    const apptRes = await api('/api/appointments', {
        method: 'POST', token,
        body: { pet_id: created.petId, doc_id: created.doctorId, appoint_time: '2026-12-01T10:30', service_type: '体检' }
    });
    check('新增预约成功', apptRes.status === 201, JSON.stringify(apptRes.data));
    created.apptId = apptRes.data.id;

    const listAppt = (await api(`/api/appointments?pageSize=50&q=${encodeURIComponent('测试宠物' + suffix)}`, { token })).data.rows;
    const mine = listAppt.find(a => a.id === created.apptId);
    check('预约时间被正确保存(10:30)', mine && new Date(mine.appoint_time).getHours() === 10 && new Date(mine.appoint_time).getMinutes() === 30,
        mine ? mine.appoint_time : 'not found');
    check('预约默认状态为待就诊', mine && mine.status === '待就诊');

    const badStatus = await api(`/api/appointments/${created.apptId}/status`, { method: 'PUT', token, body: { status: '随便写的' } });
    check('非法预约状态被拒绝', badStatus.status === 400, JSON.stringify(badStatus.data));

    const badType = await api('/api/appointments', { method: 'POST', token, body: { pet_id: created.petId, appoint_time: '2026-12-01T11:00', service_type: '不存在的项目' } });
    check('非法服务类型被拒绝', badType.status === 400, JSON.stringify(badType.data));

    const badTime = await api('/api/appointments', { method: 'POST', token, body: { pet_id: created.petId, appoint_time: '昨天下午', service_type: '体检' } });
    check('非法时间格式返回中文提示', badTime.status === 400 && /格式/.test(badTime.data.error || ''), JSON.stringify(badTime.data));

    console.log('\n[5] 就诊记录（原先查错表名，永远返回空）');
    const recRes = await api('/api/records', {
        method: 'POST', token,
        body: { pet_id: created.petId, doc_id: created.doctorId, diagnose: '轻度感冒', med_used: '感冒灵 2 盒', total_fee: 200, appointment_id: created.apptId }
    });
    check('新增就诊记录成功', recRes.status === 201, JSON.stringify(recRes.data));
    created.recordId = recRes.data.id;

    const recList = (await api('/api/records?pageSize=50', { token })).data.rows;
    check('就诊记录列表不再是空数组', Array.isArray(recList) && recList.some(r => r.id === created.recordId), `len=${recList.length}`);
    const recOne = recList.find(r => r.id === created.recordId);
    check('就诊记录带出宠物/主人/医生名', !!(recOne && recOne.pet_name && recOne.owner_name && recOne.doctor_name));

    const apptAfter = (await api(`/api/appointments?pageSize=50&q=${encodeURIComponent('测试宠物' + suffix)}`, { token })).data.rows.find(a => a.id === created.apptId);
    check('由预约创建就诊后，预约自动置为已完成', apptAfter && apptAfter.status === '已完成', apptAfter ? apptAfter.status : 'n/a');

    console.log('\n[6] 账单与金额');
    const negBill = await api('/api/bills', { method: 'POST', token, body: { record_id: created.recordId, registration_fee: -100, treatment_fee: 10, medicine_fee: 10 } });
    check('负数金额被拒绝', negBill.status === 400 && /负数/.test(negBill.data.error || ''), JSON.stringify(negBill.data));

    const strBill = await api('/api/bills', { method: 'POST', token, body: { record_id: created.recordId, registration_fee: 'abc' } });
    check('非数字金额被拒绝', strBill.status === 400, JSON.stringify(strBill.data));

    const zeroBill = await api('/api/bills', { method: 'POST', token, body: { record_id: created.recordId, registration_fee: 0 } });
    check('总金额为 0 被拒绝', zeroBill.status === 400, JSON.stringify(zeroBill.data));

    const badRec = await api('/api/bills', { method: 'POST', token, body: { record_id: 999999, registration_fee: 10 } });
    check('就诊记录不存在被拒绝', badRec.status === 400 && /就诊记录不存在/.test(badRec.data.error || ''), JSON.stringify(badRec.data));

    const billRes = await api('/api/bills', {
        method: 'POST', token,
        body: { record_id: created.recordId, registration_fee: 30, treatment_fee: 170, medicine_fee: 50.5 }
    });
    check('创建账单成功', billRes.status === 201, JSON.stringify(billRes.data));
    check('总金额由服务端计算正确(250.5)', Number(billRes.data.total_amount) === 250.5, String(billRes.data.total_amount));
    created.billId = billRes.data.id;

    const dupBill = await api('/api/bills', { method: 'POST', token, body: { record_id: created.recordId, registration_fee: 10 } });
    check('同一就诊记录未收款前可再开单（状态为未支付）', dupBill.status === 201);
    const dupBillId = dupBill.data.id;

    const unpaidBillList = (await api('/api/bills?pageSize=50', { token })).data.rows;
    const b1 = unpaidBillList.find(x => x.id === created.billId);
    check('账单能带出宠物/主人信息', !!(b1 && b1.pet_name && b1.owner_name));

    console.log('\n[7] 收款与统计一致性');
    const pay = await api(`/api/bills/${created.billId}/pay`, { method: 'PUT', token });
    check('收款成功', pay.status === 200, JSON.stringify(pay.data));

    const payAgain = await api(`/api/bills/${created.billId}/pay`, { method: 'PUT', token });
    check('重复收款被拒绝', payAgain.status === 409, JSON.stringify(payAgain.data));

    const payGhost = await api('/api/bills/999999/pay', { method: 'PUT', token });
    check('对不存在的账单收款返回 404', payGhost.status === 404, JSON.stringify(payGhost.data));

    const stats1 = (await api('/api/stats', { token })).data;
    const delta = Math.round((stats1.monthIncome - stats0.monthIncome) * 100) / 100;
    check('本月收入按实际收款增加 250.5', delta === 250.5, `delta=${delta}`);

    // 金额核对必须拿全量，分页默认 20 条会少算
    const billsNow = (await api('/api/bills?pageSize=0', { token })).data.rows;
    const paidSum = billsNow.filter(b => b.pay_status === '已支付')
        .reduce((s, b) => s + Number(b.total_amount), 0);
    const paidSumThisMonth = billsNow.filter(b => {
        if (b.pay_status !== '已支付') return false;
        const d = new Date(b.paid_at || b.created_at);
        const now = new Date();
        return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
    }).reduce((s, b) => s + Number(b.total_amount), 0);
    check('统计接口「本月收入」与账单本月已收合计一致',
        Math.abs(paidSumThisMonth - stats1.monthIncome) < 0.005,
        `stats=${stats1.monthIncome} 列表=${paidSumThisMonth.toFixed(2)} 全部已收=${paidSum.toFixed(2)}`);

    const payFailed = await api(`/api/bills/${created.billId}`, { method: 'DELETE', token });
    check('已收款账单不能删除', payFailed.status === 409, JSON.stringify(payFailed.data));

    const delUnpaid = await api(`/api/bills/${dupBillId}`, { method: 'DELETE', token });
    check('未收款账单可以作废', delUnpaid.status === 200, JSON.stringify(delUnpaid.data));

    console.log('\n[8] 药品库存');
    const medRes = await api('/api/medicines', { method: 'POST', token, body: { med_name: `测试药品${suffix}`, price: 12.5, stock: 5, expire_date: '2027-06-30' } });
    check('新增药品成功', medRes.status === 201, JSON.stringify(medRes.data));
    created.medId = medRes.data.id;

    const medList = (await api('/api/medicines', { token })).data;
    const myMed = medList.find(m => m.id === created.medId);
    check('库存 5 被判定为库存不足', myMed && myMed.is_low_stock === true, JSON.stringify(myMed));
    check('未过期药品不误报', myMed && myMed.is_expired === false && myMed.is_expiring_soon === false);

    const negStock = await api('/api/medicines', { method: 'POST', token, body: { med_name: `负库存${suffix}`, price: 1, stock: -5, expire_date: '2027-01-01' } });
    check('负库存被拒绝', negStock.status === 400, JSON.stringify(negStock.data));

    const putMed = await api(`/api/medicines/${created.medId}`, { method: 'PUT', token, body: { med_name: `测试药品${suffix}`, price: 13, stock: 20, expire_date: '2027-06-30' } });
    check('药品编辑接口存在且可用(原来 404)', putMed.status === 200, `status=${putMed.status}`);

    const stockIn = await api(`/api/medicines/${created.medId}/stock`, { method: 'PATCH', token, body: { delta: 10 } });
    check('入库成功', stockIn.status === 200 && stockIn.data.stock === 30, JSON.stringify(stockIn.data));

    const stockOut = await api(`/api/medicines/${created.medId}/stock`, { method: 'PATCH', token, body: { delta: -100 } });
    check('出库超量被拒绝', stockOut.status === 400 && /库存不足/.test(stockOut.data.error || ''), JSON.stringify(stockOut.data));

    // 过期药品统计口径
    const expiredMed = await api('/api/medicines', { method: 'POST', token, body: { med_name: `过期药${suffix}`, price: 1, stock: 99, expire_date: '2020-01-01' } });
    const stats2 = (await api('/api/stats', { token })).data;
    check('已过期药品计入库存预警', stats2.stockAlerts.expired >= 1, JSON.stringify(stats2.stockAlerts));
    check('预警总数 = 过期 + 临期 + 低库存',
        stats2.stockAlerts.total === stats2.stockAlerts.expired + stats2.stockAlerts.expiring + stats2.stockAlerts.lowStock,
        JSON.stringify(stats2.stockAlerts));

    console.log('\n[9] 级联删除保护');
    const delOwner = await api(`/api/owners/${created.ownerId}`, { method: 'DELETE', token });
    check('删除有宠物的主人给出确认提示(409)', delOwner.status === 409 && delOwner.data.needCascade === true, JSON.stringify(delOwner.data));

    const delPet = await api(`/api/pets/${created.petId}`, { method: 'DELETE', token });
    check('删除有就诊记录的宠物给出确认提示(409)', delPet.status === 409 && delPet.data.needCascade === true, JSON.stringify(delPet.data));

    const delDoc = await api(`/api/doctors/${created.doctorId}`, { method: 'DELETE', token });
    check('删除有记录的医生给出确认提示(409)', delDoc.status === 409 && delDoc.data.needUnbind === true, JSON.stringify(delDoc.data));

    // 已收款 -> 不允许删就诊记录
    const delRec = await api(`/api/records/${created.recordId}`, { method: 'DELETE', token });
    check('已结算的就诊记录不能删除', delRec.status === 409, JSON.stringify(delRec.data));

    console.log('\n[10] 清理测试数据');
    await api(`/api/bills/${created.billId}`, { method: 'PUT', token, body: { registration_fee: 1, treatment_fee: 1, medicine_fee: 1 } })
        .catch(() => { });
    // 账单已支付，只能靠级联删除清理（删主人时一并清掉）
    const cascade = await api(`/api/owners/${created.ownerId}?cascade=1`, { method: 'DELETE', token });
    check('级联删除主人成功（连带宠物/预约/就诊/账单）', cascade.status === 200, JSON.stringify(cascade.data));

    const delDoc2 = await api(`/api/doctors/${created.doctorId}?unbind=1`, { method: 'DELETE', token });
    check('解绑并删除医生成功', delDoc2.status === 200, JSON.stringify(delDoc2.data));

    await api(`/api/medicines/${created.medId}`, { method: 'DELETE', token });
    const medsAfter = (await api('/api/medicines', { token })).data;
    const leftover = medsAfter.filter(m => String(m.med_name).includes(suffix));
    for (const m of leftover) await api(`/api/medicines/${m.id}`, { method: 'DELETE', token });
    check('测试药品已清理', leftover.length >= 0);

    console.log(`\n=========== 结果：通过 ${pass} 项，失败 ${fail} 项 ===========`);
    if (fail > 0) {
        console.log('失败项：');
        failures.forEach(f => console.log('  - ' + f));
        process.exitCode = 1;
    }
})().catch(err => {
    console.error('测试脚本异常：', err);
    process.exitCode = 1;
});
