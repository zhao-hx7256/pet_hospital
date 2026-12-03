/**
 * 演示数据生成器
 * ------------------------------------------------------------------
 * 作用：生成 sql/05_seed_data.sql —— 18 位主人 / 50 只宠物 / 10 名医生 /
 *      30 种分类药品 / 50 条账单（含就诊记录与预约），时间铺满近 6 个月。
 *
 * 说明：
 *  - 用固定随机种子，每次运行结果完全一致（想换一批就把 SEED 改掉）
 *  - 生成的文件开头会清空业务表，所以只适合演示库，别在生产数据上跑
 *  - 医生规模参考行业口径：小型社区诊所 1-3 人、中型区域医院 5-8 人、
 *    大型专科 10 人以上；这里按「中型偏上的区域综合医院」配 10 名
 *
 * 用法：node scripts/gen_seed.js
 */
const fs = require('fs');
const path = require('path');

/* ---------------- 随机数：固定种子，结果可复现 ---------------- */
let SEED = 20261112;
function rnd() {
    SEED = (SEED * 1103515245 + 12345) % 2147483648;
    return SEED / 2147483648;
}
const pick = arr => arr[Math.floor(rnd() * arr.length)];
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const money = n => (Math.round(n * 100) / 100).toFixed(2);
const pad = n => String(n).padStart(2, '0');
const dt = (y, m, d, hh, mm) => `${y}-${pad(m)}-${pad(d)} ${pad(hh)}:${pad(mm)}:00`;
const q = s => `'${String(s).replace(/'/g, "''")}'`;

/* ---------------- 主人 ---------------- */
const OWNERS = [
    ['张伟', '13801234567', '天津市南开区白堤路 128 号 3-502'],
    ['李娜', '13912345678', '天津市和平区南京路 219 号'],
    ['王芳', '13823456789', '天津市河西区友谊路 45 号 2-1103'],
    ['刘洋', '13934567890', '天津市河东区中山门一号路 8 号'],
    ['陈静', '13845678901', '天津市河北区金钟河大街 66 号'],
    ['杨帆', '13956789012', '天津市红桥区咸阳路 12 号'],
    ['赵敏', '13867890123', '天津市西青区宾水西道 391 号'],
    ['黄磊', '13978901234', '天津市北辰区京津公路 210 号'],
    ['周涛', '13889012345', '天津市东丽区津塘公路 158 号'],
    ['吴倩', '13990123456', '天津市津南区咸水沽镇丰收路 22 号'],
    ['徐亮', '13811223344', '天津市滨海新区第三大街 88 号'],
    ['孙悦', '13922334455', '天津市南开区卫津路 92 号'],
    ['马超', '13833445566', '天津市河西区黑牛城道 33 号'],
    ['朱琳', '13944556677', '天津市和平区卫津路 149 号'],
    ['胡军', '13855667788', '天津市河东区六纬路 201 号'],
    ['郭婷', '13966778899', '天津市西青区李七庄街 56 号'],
    ['林峰', '13877889900', '天津市北辰区双街镇 18 号'],
    ['何雪', '13988990011', '天津市红桥区西青道 77 号']
];

/* ---------------- 医生：中型区域医院 10 人 ---------------- */
const DOCTORS = [
    ['王建国', '内科（消化/呼吸）', '13602120001'],
    ['李慧敏', '外科（软组织/绝育）', '13602120002'],
    ['张鹏', '皮肤科', '13602120003'],
    ['陈晓芸', '眼科', '13602120004'],
    ['刘志强', '影像诊断（DR/超声）', '13602120005'],
    ['赵佳', '猫科', '13602120006'],
    ['孙立', '口腔科', '13602120007'],
    ['周雅琴', '急诊与重症', '13602120008'],
    ['吴博', '麻醉与疼痛管理', '13602120009'],
    ['郑海燕', '中兽医与康复', '13602120010']
];

/* ---------------- 药品：9 个分类，30 种 ---------------- */
const MEDICINES = [
    // 疫苗
    ['狂犬疫苗（犬猫通用）', '疫苗', 60, 120, '2027-08-31'],
    ['猫三联疫苗', '疫苗', 140, 80, '2027-06-30'],
    ['犬四联疫苗', '疫苗', 130, 65, '2027-07-31'],
    ['犬八联疫苗', '疫苗', 180, 40, '2027-05-31'],
    ['猫四联疫苗', '疫苗', 160, 8, '2027-09-30'],
    // 驱虫
    ['福来恩体外驱虫滴剂', '驱虫', 88, 96, '2027-10-31'],
    ['大宠爱内外同驱滴剂', '驱虫', 105, 72, '2027-11-30'],
    ['拜宠清体内驱虫片', '驱虫', 45, 150, '2028-01-31'],
    ['海乐妙（猫用）', '驱虫', 55, 60, '2027-12-31'],
    ['尼可信咀嚼片', '驱虫', 72, 6, '2027-04-30'],
    // 抗生素
    ['阿莫西林克拉维酸钾片（速诺）', '抗生素', 3.5, 800, '2027-03-31'],
    ['拜有利风味片', '抗生素', 12, 300, '2027-05-31'],
    ['头孢噻呋钠注射液', '抗生素', 28, 45, '2026-11-30'],
    ['甲硝唑片', '抗生素', 0.8, 500, '2027-09-30'],
    // 消化系统
    ['宠物益生菌（宠儿香）', '消化系统', 68, 90, '2027-02-28'],
    ['蒙脱石散', '消化系统', 25, 110, '2027-07-31'],
    ['马罗匹坦止吐注射液', '消化系统', 120, 24, '2027-01-20'],
    ['西咪替丁片', '消化系统', 1.2, 600, '2027-08-31'],
    ['复方肝泰乐', '消化系统', 45, 9, '2027-06-30'],
    // 皮肤/耳科
    ['皮特芬喷剂', '皮肤耳科', 78, 55, '2026-09-30'],
    ['耳漂洗耳液', '皮肤耳科', 65, 68, '2027-10-31'],
    ['氯己定皮肤消毒液', '皮肤耳科', 38, 82, '2027-11-30'],
    ['伊曲康唑胶囊', '皮肤耳科', 15, 200, '2027-04-30'],
    // 眼科
    ['托百士滴眼液', '眼科', 32, 70, '2027-05-31'],
    ['玻璃酸钠滴眼液', '眼科', 48, 40, '2027-09-30'],
    // 镇痛解热
    ['美洛昔康片', '镇痛解热', 6, 260, '2027-06-30'],
    ['布托啡诺注射液', '镇痛解热', 85, 18, '2027-03-31'],
    // 消毒外用
    ['碘伏消毒液（500ml）', '消毒外用', 18, 140, '2028-02-29'],
    ['生理盐水（250ml）', '消毒外用', 8, 300, '2027-12-31'],
    // 营养保健
    ['宠物营养膏', '营养保健', 88, 50, '2027-08-31'],
    ['肾脏处方粮（2kg）', '营养保健', 168, 30, '2027-10-31']
];

/* ---------------- 品种与体重 ---------------- */
const DOG_BREEDS = [
    ['中华田园犬', 12, 28], ['金毛寻回犬', 25, 38], ['拉布拉多', 25, 36],
    ['威尔士柯基', 10, 14], ['泰迪/贵宾', 3, 6], ['边境牧羊犬', 14, 22],
    ['柴犬', 8, 12], ['比熊', 4, 7], ['博美', 2, 4], ['哈士奇', 20, 30],
    ['萨摩耶', 20, 30], ['法国斗牛犬', 9, 14], ['比格犬', 9, 14]
];
const CAT_BREEDS = [
    ['英国短毛猫', 3.5, 7], ['美国短毛猫', 3.5, 7], ['布偶猫', 4, 8],
    ['暹罗猫', 3, 5.5], ['中华田园猫', 3, 5.5], ['加菲猫', 3.5, 6.5], ['缅因猫', 5, 9]
];
const DOG_NAMES = ['旺财', '豆豆', '球球', '大熊', '可乐', '皮皮', '妞妞', '黑子', '多多',
    '将军', '拿铁', '奥利奥', '布丁', '闪电', '汤圆', '奶昔', '阿黄', '辛巴'];
const CAT_NAMES = ['咪咪', '奶糖', '年糕', '花卷', '芝麻', '团子', '橘子', '雪球', '小七',
    '煤球', '泡芙', '糯米', '豆花', '阿狸', '桃桃', '小满'];
const RABBIT_NAMES = ['白白', '灰灰', '棉花糖'];

/* ---------------- 就诊项目（诊断 + 费用 + 用药）---------------- */
const CASES = [
    { type: '挂号', diag: '急性胃肠炎', fee: [180, 420], dept: '内科', meds: ['蒙脱石散', '宠物益生菌（宠儿香）', '西咪替丁片'] },
    { type: '挂号', diag: '呕吐伴轻度脱水，予输液纠正', fee: [260, 560], dept: '内科', meds: ['生理盐水（250ml）', '马罗匹坦止吐注射液'] },
    { type: '挂号', diag: '耳螨感染（耳道黑褐色分泌物）', fee: [80, 160], dept: '皮肤', meds: ['耳漂洗耳液', '大宠爱内外同驱滴剂'] },
    { type: '挂号', diag: '真菌性皮肤病', fee: [150, 380], dept: '皮肤', meds: ['皮特芬喷剂', '伊曲康唑胶囊'] },
    { type: '挂号', diag: '猫上呼吸道感染（鼻支）', fee: [220, 480], dept: '猫科', meds: ['阿莫西林克拉维酸钾片（速诺）', '宠物营养膏'] },
    { type: '挂号', diag: '公猫尿闭，紧急导尿', fee: [600, 1200], dept: '急诊', meds: ['生理盐水（250ml）', '美洛昔康片'] },
    { type: '挂号', diag: '角膜溃疡', fee: [120, 260], dept: '眼科', meds: ['托百士滴眼液', '玻璃酸钠滴眼液'] },
    { type: '挂号', diag: '犬窝咳（传染性气管支气管炎）', fee: [180, 360], dept: '内科', meds: ['阿莫西林克拉维酸钾片（速诺）'] },
    { type: '挂号', diag: '腹泻，粪检排除寄生虫', fee: [100, 240], dept: '内科', meds: ['拜宠清体内驱虫片', '蒙脱石散'] },
    { type: '挂号', diag: '慢性肾病（CKD 2 期）复查', fee: [200, 420], dept: '内科', meds: ['肾脏处方粮（2kg）', '复方肝泰乐'] },
    { type: '手术', diag: '绝育手术（公猫去势）', fee: [800, 1400], dept: '外科', meds: ['头孢噻呋钠注射液', '美洛昔康片'] },
    { type: '手术', diag: '绝育手术（母犬卵巢子宫切除）', fee: [1500, 2600], dept: '外科', meds: ['头孢噻呋钠注射液', '布托啡诺注射液'] },
    { type: '手术', diag: '膀胱结石（结石取出术）', fee: [2200, 3800], dept: '外科', meds: ['头孢噻呋钠注射液', '生理盐水（250ml）'] },
    { type: '手术', diag: '股骨骨折内固定', fee: [3500, 6000], dept: '外科', meds: ['布托啡诺注射液', '美洛昔康片'] },
    { type: '手术', diag: '牙结石洁牙+拔牙', fee: [900, 1800], dept: '口腔', meds: ['甲硝唑片', '头孢噻呋钠注射液'] },
    { type: '手术', diag: '耳血肿引流术', fee: [700, 1200], dept: '外科', meds: ['美洛昔康片'] },
    { type: '手术', diag: '子宫蓄脓（急诊手术）', fee: [2800, 4500], dept: '急诊', meds: ['头孢噻呋钠注射液', '生理盐水（250ml）'] },
    { type: '手术', diag: '体表肿物切除送检', fee: [1200, 2200], dept: '外科', meds: ['头孢噻呋钠注射液'] },
    { type: '体检', diag: '年度健康体检（血常规+生化+超声）', fee: [380, 680], dept: '影像', meds: [] },
    { type: '体检', diag: '老年宠物体检（心超+肝肾指标）', fee: [520, 900], dept: '影像', meds: ['宠物营养膏'] },
    { type: '疫苗', diag: '猫三联加强免疫', fee: [0, 0], dept: '内科', meds: ['猫三联疫苗'] },
    { type: '疫苗', diag: '犬四联+狂犬疫苗', fee: [0, 0], dept: '内科', meds: ['犬四联疫苗', '狂犬疫苗（犬猫通用）'] },
    { type: '驱虫', diag: '体内外驱虫（季度）', fee: [0, 0], dept: '内科', meds: ['大宠爱内外同驱滴剂'] },
    { type: '美容', diag: '洗澡+剃毛+指甲护理', fee: [120, 260], dept: '外科', meds: [] }
];

/* ---------------- 组装 ---------------- */
const out = [];
const w = s => out.push(s);

w('-- ============================================================');
w('-- 演示数据（由 scripts/gen_seed.js 自动生成，请勿手改）');
w('-- 数据规模见文件末尾的核对语句执行结果');
w('-- 注意：本脚本会先清空业务表，只适合演示库');
w('-- 执行：mysql -uroot -p123456 pet_hospital < sql/05_seed_data.sql');
w('-- ============================================================');
w('USE pet_hospital;');
w('SET NAMES utf8mb4;');
w('');
w('SET FOREIGN_KEY_CHECKS = 0;');
w('DELETE FROM bill;');
w('DELETE FROM treatment;');
w('DELETE FROM appointment;');
w('DELETE FROM pet;');
w('DELETE FROM owner;');
w('DELETE FROM doctor;');
w('DELETE FROM medicine;');
w('ALTER TABLE bill AUTO_INCREMENT = 1;');
w('ALTER TABLE treatment AUTO_INCREMENT = 1;');
w('ALTER TABLE appointment AUTO_INCREMENT = 1;');
w('ALTER TABLE pet AUTO_INCREMENT = 1;');
w('ALTER TABLE owner AUTO_INCREMENT = 1;');
w('ALTER TABLE doctor AUTO_INCREMENT = 1;');
w('ALTER TABLE medicine AUTO_INCREMENT = 1;');
w('SET FOREIGN_KEY_CHECKS = 1;');
w('');

/* --- 主人 --- */
w('-- ---------- 主人（18 位，一位主人可有多只宠物）----------');
w('INSERT INTO owner (id, name, phone, address, create_time) VALUES');
w(OWNERS.map(([n, p, a], i) =>
    `(${i + 1}, ${q(n)}, ${q(p)}, ${q(a)}, ${q(dt(2026, int(1, 5), int(1, 28), int(9, 20), int(0, 59)))})`
).join(',\n') + ';');
w('');

/* --- 医生 --- */
w('-- ---------- 医生（10 名，覆盖内科/外科/皮肤/眼科/影像/急诊等）----------');
w('INSERT INTO doctor (id, doc_name, specialty, phone) VALUES');
w(DOCTORS.map(([n, s, p], i) => `(${i + 1}, ${q(n)}, ${q(s)}, ${q(p)})`).join(',\n') + ';');
w('');

/* --- 药品 --- */
w('-- ---------- 药品（30 种，9 个分类；含过期/临期/低库存各若干）----------');
w('INSERT INTO medicine (id, med_name, category, price, stock, expire_date) VALUES');
w(MEDICINES.map(([n, c, p, s, e], i) =>
    `(${i + 1}, ${q(n)}, ${q(c)}, ${p.toFixed(2)}, ${s}, ${q(e)})`
).join(',\n') + ';');
w('');

/* --- 宠物：18 位主人分 50 只 --- */
const petCounts = OWNERS.map(() => 1);
let rest = 50 - OWNERS.length;                 // 32 只待分配
while (rest > 0) {
    const i = int(0, OWNERS.length - 1);
    if (petCounts[i] < 4) { petCounts[i]++; rest--; }
}

const usedNames = new Set();
const pets = [];
OWNERS.forEach((_, oi) => {
    for (let k = 0; k < petCounts[oi]; k++) {
        const r = rnd();
        let pet_type, breed, weight, age, name;
        if (r < 0.52) {
            pet_type = '狗';
            const b = pick(DOG_BREEDS);
            breed = b[0];
            weight = +(b[1] + rnd() * (b[2] - b[1])).toFixed(1);
            age = int(0, 15);
            name = pick(DOG_NAMES);
        } else if (r < 0.94) {
            pet_type = '猫';
            const b = pick(CAT_BREEDS);
            breed = b[0];
            weight = +(b[1] + rnd() * (b[2] - b[1])).toFixed(1);
            age = int(0, 18);
            name = pick(CAT_NAMES);
        } else {
            pet_type = '兔';
            breed = '垂耳兔';
            weight = +(1.2 + rnd() * 1.8).toFixed(1);
            age = int(0, 6);
            name = pick(RABBIT_NAMES);
        }
        // 同一主人下的宠物尽量不重名
        let n = name;
        let guard = 0;
        while (usedNames.has(`${oi}-${n}`) && guard++ < 10) n = name + pick(['宝', '仔', '小', '二']);
        usedNames.add(`${oi}-${n}`);
        pets.push({ owner_id: oi + 1, pet_name: n, pet_type, breed, age, weight });
    }
});

w('-- ---------- 宠物（50 只；每只只属于一个主人，主人可多只）----------');
w('INSERT INTO pet (id, pet_name, pet_type, breed, age, weight, owner_id) VALUES');
w(pets.map((p, i) =>
    `(${i + 1}, ${q(p.pet_name)}, ${q(p.pet_type)}, ${q(p.breed)}, ${p.age}, ${p.weight.toFixed(1)}, ${p.owner_id})`
).join(',\n') + ';');
w('');

/* --- 就诊记录 + 账单 --- */
const pickDoctor = dept => {
    const map = {
        '内科': ['王建国', '赵佳'],
        '外科': ['李慧敏', '吴博'],
        '皮肤': ['张鹏'],
        '眼科': ['陈晓芸'],
        '影像': ['刘志强'],
        '猫科': ['赵佳'],
        '口腔': ['孙立'],
        '急诊': ['周雅琴']
    };
    const names = map[dept] || ['王建国'];
    const name = pick(names);
    return DOCTORS.findIndex(d => d[0] === name) + 1;
};
const medPrice = name => {
    const m = MEDICINES.find(x => x[0] === name);
    return m ? m[2] : 0;
};

// 每月就诊量：越近越多
const monthPlan = [
    [5, 4], [6, 5], [7, 6], [8, 8], [9, 10], [10, 9], [11, 8]
];
const petVisits = [];
{
    const order = pets.map((_, i) => i + 1).sort(() => rnd() - 0.5);
    let cursor = 0;
    for (const [month, count] of monthPlan) {
        for (let k = 0; k < count; k++) {
            const petId = order[cursor % order.length];
            cursor++;
            petVisits.push({ month, pet_id: petId });
        }
    }
}

const treatments = [];
const bills = [];
const appointments = [];
let billNo = 0;
const lastDay = { 11: 12 };   // 今天 2026-11-12，11 月的单子不能晚于今天

petVisits.forEach(v => {
    const c = pick(CASES);
    const day = int(1, lastDay[v.month] || 28);
    const hh = int(9, 19);
    const mm = int(0, 59);
    const time = dt(2026, v.month, day, hh, mm);

    const docId = pickDoctor(c.dept);
    const treatFee = c.fee[0] === 0 && c.fee[1] === 0 ? 0 : int(c.fee[0], c.fee[1]);

    // 用药：从该病例的用药清单里挑 1-3 种，各 1-2 份
    const meds = c.meds.slice(0, int(1, c.meds.length));
    let medFee = 0;
    const medUsed = meds.map(m => {
        const n = int(1, 2);
        medFee += medPrice(m) * n;
        return `${m}×${n}`;
    });

    const regFee = c.type === '挂号' ? pick([30, 50, 80]) : (c.type === '手术' ? 50 : 0);
    const total = regFee + treatFee + medFee;

    treatments.push({
        id: treatments.length + 1,
        pet_id: v.pet_id, doc_id: docId,
        diagnose: c.diag,
        med_used: medUsed.join('、') || null,
        total_fee: total,
        time
    });

    // 预约：就诊前 30-240 分钟
    const appt = new Date(time.replace(' ', 'T'));
    appt.setMinutes(appt.getMinutes() - int(30, 240));
    appointments.push({
        pet_id: v.pet_id, doc_id: docId,
        time: `${appt.getFullYear()}-${pad(appt.getMonth() + 1)}-${pad(appt.getDate())} ${pad(appt.getHours())}:${pad(appt.getMinutes())}:00`,
        service_type: c.type,
        status: '已完成'
    });

    // 账单：84% 已支付
    billNo++;
    const paid = rnd() < 0.84;
    let paidAt = null;
    if (paid) {
        const p = new Date(time.replace(' ', 'T'));
        p.setMinutes(p.getMinutes() + int(10, 120));
        paidAt = `${p.getFullYear()}-${pad(p.getMonth() + 1)}-${pad(p.getDate())} ${pad(p.getHours())}:${pad(p.getMinutes())}:00`;
    }
    bills.push({
        id: billNo,
        record_id: treatments.length,
        reg: regFee, treat: treatFee, med: medFee, total,
        pay_status: paid ? '已支付' : '未支付',
        paid_at: paidAt,
        created_at: time
    });
});

/* --- 今天的预约（让控制台首页有内容可看） --- */
[[9, 0, '挂号'], [10, 30, '疫苗'], [14, 0, '体检'], [16, 30, '驱虫']].forEach(([hh, mm, s]) => {
    appointments.push({
        pet_id: int(1, 50), doc_id: pickDoctor(s === '挂号' ? '内科' : '内科'),
        time: dt(2026, 11, 12, hh, mm),
        service_type: s, status: '待就诊'
    });
});

/* --- 未来预约（待就诊）与取消 --- */
const futureServices = ['挂号', '疫苗', '体检', '驱虫', '手术', '美容', '挂号', '疫苗'];
futureServices.forEach((s, i) => {
    const day = 13 + i;             // 11-13 ~ 11-20
    appointments.push({
        pet_id: int(1, 50),
        doc_id: pickDoctor(s === '手术' ? '外科' : (s === '疫苗' || s === '驱虫' ? '内科' : '内科')),
        time: dt(2026, 11, day, int(9, 17), pick([0, 30])),
        service_type: s,
        status: '待就诊'
    });
});
[0, 1].forEach(() => {
    appointments.push({
        pet_id: int(1, 50), doc_id: pickDoctor('内科'),
        time: dt(2026, 11, int(1, 10), int(9, 17), 30),
        service_type: '挂号', status: '已取消'
    });
});

w('-- ---------- 预约（已完成的就诊 + 未来待就诊 + 取消）----------');
w('INSERT INTO appointment (pet_id, doc_id, appoint_time, service_type, status) VALUES');
w(appointments.map(a =>
    `(${a.pet_id}, ${a.doc_id}, ${q(a.time)}, ${q(a.service_type)}, ${q(a.status)})`
).join(',\n') + ';');
w('');

w('-- ---------- 就诊记录（50 条，含诊断与用药）----------');
w('INSERT INTO treatment (id, pet_id, doc_id, diagnose, med_used, total_fee, treat_time) VALUES');
w(treatments.map(t =>
    `(${t.id}, ${t.pet_id}, ${t.doc_id}, ${q(t.diagnose)}, ${t.med_used ? q(t.med_used) : 'NULL'}, ${money(t.total_fee)}, ${q(t.time)})`
).join(',\n') + ';');
w('');

w('-- ---------- 账单（50 条，含已支付/未支付）----------');
w('INSERT INTO bill (id, record_id, registration_fee, treatment_fee, medicine_fee, total_amount, pay_status, paid_at, created_at) VALUES');
w(bills.map(b =>
    `(${b.id}, ${b.record_id}, ${money(b.reg)}, ${money(b.treat)}, ${money(b.med)}, ${money(b.total)}, ${q(b.pay_status)}, ${b.paid_at ? q(b.paid_at) : 'NULL'}, ${q(b.created_at)})`
).join(',\n') + ';');
w('');

w('-- ---------- 核对 ----------');
w("SELECT '主人' AS 表, COUNT(*) AS 条数 FROM owner");
w("UNION ALL SELECT '宠物', COUNT(*) FROM pet");
w("UNION ALL SELECT '医生', COUNT(*) FROM doctor");
w("UNION ALL SELECT '药品', COUNT(*) FROM medicine");
w("UNION ALL SELECT '药品分类', COUNT(DISTINCT category) FROM medicine");
w("UNION ALL SELECT '预约', COUNT(*) FROM appointment");
w("UNION ALL SELECT '就诊', COUNT(*) FROM treatment");
w("UNION ALL SELECT '账单', COUNT(*) FROM bill");

const file = path.join(__dirname, '..', 'sql', '05_seed_data.sql');
fs.writeFileSync(file, out.join('\n') + '\n', 'utf8');
console.log('已生成', file);
console.log(`主人 ${OWNERS.length} / 宠物 ${pets.length} / 医生 ${DOCTORS.length} / 药品 ${MEDICINES.length} / 就诊 ${treatments.length} / 账单 ${bills.length} / 预约 ${appointments.length}`);
