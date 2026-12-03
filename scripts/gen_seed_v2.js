#!/usr/bin/env node
/**
 * 演示数据生成器 v2（直接写库，可重复执行）
 * ------------------------------------------------------------------
 * 与 v1（scripts/gen_seed.js，生成 SQL 文件）的区别：
 *   1. 规模：60 位主人 / 200 只宠物 / 约 770 条就诊 / 跨 12 个月
 *   2. 结构真实：有复诊链（慢病随访、疗程、术后拆线、疫苗加强针），
 *      不是「每只宠物恰好就诊一次」——那是批量假数据最明显的特征
 *   3. 分布真实：按月排门诊量（3-5 月疫苗季、7-8 月皮肤病高峰、2 月春节低谷），
 *      病例按季节和宠物年龄筛选（幼宠偏寄生虫/疫苗，老年宠物偏 CKD/牙科/肿瘤）
 *   4. 账务自洽：每条就诊对应一条已完成预约 + 一条账单，
 *      bill 三个分项之和 = total_amount = treatment.total_fee
 *
 * 保留的演示锚点（被 tests/triage-chat.js、tests/portal-queue.js 断言依赖）：
 *   - 主人 1：张伟 13801234567，名下 3 只猫：阿狸（布偶，13 岁）、泡芙（缅因，2 岁）、煤球（缅因，11 岁）
 *   - 煤球 2026-10-21 股骨骨折内固定，术后 10-28 与 11-04 两次复查
 *   改这些会导致导诊「说出上次就诊」的测试失败。
 *
 * 用法：
 *   node scripts/gen_seed_v2.js            # 重建演示数据（会先清空业务表）
 *   node scripts/gen_seed_v2.js --dry-run  # 只打印计划，不写库
 */
const mysql = require('mysql2/promise');

/* ---------------- 随机：固定种子，结果可复现 ---------------- */
let SEED = 20261125;
function rnd() {
    SEED = (SEED * 1103515245 + 12345) % 2147483648;
    return SEED / 2147483648;
}
const pick = a => a[Math.floor(rnd() * a.length)];
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const p2 = n => String(n).padStart(2, '0');
const fmt = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:00`;
const money = n => Math.round(n * 100) / 100;
const chance = p => rnd() < p;

/* 时间窗口：2025-12-01 ~ 2026-11-25（今天） */
const WIN_START = new Date('2025-12-01T08:30:00');
const WIN_END = new Date('2026-11-25T17:30:00');   // 今天已发生的门诊为止
const TODAY = new Date('2026-11-25T18:45:00');

/* ---------------- 主人：前 18 位沿用原数据，后 42 位新生成 ---------------- */
const OWNERS_BASE = [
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
const SURNAME = ['李', '王', '张', '刘', '陈', '杨', '赵', '黄', '周', '吴', '徐', '孙', '马',
    '朱', '胡', '郭', '高', '罗', '郑', '梁', '谢', '宋', '唐', '许', '韩', '冯', '邓', '曹', '彭', '曾'];
const GIVEN = ['涛', '敏', '静', '磊', '洋', '勇', '艳', '杰', '娟', '峰', '军', '霞', '丽', '强',
    '娜', '雪', '婷', '浩', '宁', '欣', '悦', '嘉', '宇', '晨', '阳', '萌', '菲', '然', '舒', '航'];
const DISTRICTS = ['南开区', '和平区', '河西区', '河东区', '河北区', '红桥区', '西青区',
    '北辰区', '东丽区', '津南区', '滨海新区'];
const ROADS = ['卫津路', '白堤路', '南京路', '友谊路', '金钟河大街', '咸阳路', '宾水西道',
    '京津公路', '津塘公路', '黑牛城道', '六纬路', '西青道', '红旗路', '复康路',
    '长江道', '大沽南路', '鞍山西道', '双街镇', '李七庄街', '第三大街'];

function newPhone(used) {
    const pref = ['138', '139', '135', '136', '137', '150', '158', '186', '188'];
    for (;;) {
        const s = pick(pref) + String(int(10000000, 99999999));
        if (!used.has(s)) { used.add(s); return s; }
    }
}

function buildOwners(total) {
    const list = OWNERS_BASE.map(([n, p, a]) => ({ name: n, phone: p, address: a }));
    const usedPhone = new Set(list.map(o => o.phone));
    const usedName = new Set(list.map(o => o.name));
    while (list.length < total) {
        const name = pick(SURNAME) + pick(GIVEN);
        if (usedName.has(name)) continue;
        usedName.add(name);
        list.push({
            name,
            phone: newPhone(usedPhone),
            address: `天津市${pick(DISTRICTS)}${pick(ROADS)} ${int(1, 320)} 号` +
                (chance(0.45) ? ` ${int(1, 24)}-${int(101, 2204)}` : '')
        });
    }
    return list;
}

/* ---------------- 宠物品种与名字 ---------------- */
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
const DOG_NAMES = ['旺财', '豆豆', '球球', '大熊', '可乐', '皮皮', '妞妞', '黑子', '多多', '将军',
    '拿铁', '奥利奥', '布丁', '闪电', '汤圆', '奶昔', '阿黄', '辛巴', '麦芽', '薯条',
    '元气', '小鹿', '巴扎黑', '雪碧', '土豆', '包子', '胡巴', '年兽'];
const CAT_NAMES = ['咪咪', '奶糖', '年糕', '花卷', '芝麻', '团子', '橘子', '雪球', '小七', '煤球',
    '泡芙', '糯米', '豆花', '阿狸', '桃桃', '小满', '布丁', '乌龙', '柚子', '饼干',
    '奶泡', '山楂', '银耳', '杏仁', '小酥', '桂花'];
const RABBIT_NAMES = ['白白', '灰灰', '棉花糖', '小兔', '雪团', '麻薯'];

/* ---------------- 病例模板 ----------------
 * t   服务类型（写进 appointment.service_type）
 * dx  诊断（写进 treatment.diagnose）
 * fee [最低, 最高] 诊疗费（不含挂号与药费）
 * dept 科室（决定派给哪位医生）
 * meds 用药池（必须出现在 medicine 表里）
 * mo  可发生的月份；不写表示全年
 * ag  适用年龄区间；不写表示全年龄
 * chronic 慢病，复诊间隔长、会被反复随访
 */
const ALL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const SPRING = [3, 4, 5];
const SUMMER = [6, 7, 8];
const AUTUMN = [9, 10, 11];
const WINTER = [12, 1, 2];

const CASES = [
    /* --- 内科 · 消化 --- */
    { t: '挂号', dx: '急性胃肠炎', fee: [180, 420], dept: '内科', meds: ['蒙脱石散', '宠物益生菌（宠儿香）', '西咪替丁片'] },
    { t: '挂号', dx: '呕吐伴轻度脱水，予输液纠正', fee: [260, 560], dept: '内科', meds: ['生理盐水（250ml）', '马罗匹坦止吐注射液'] },
    { t: '挂号', dx: '胰腺炎（急性）', fee: [600, 1200], dept: '内科', meds: ['马罗匹坦止吐注射液', '生理盐水（250ml）'] },
    { t: '挂号', dx: '异物性肠梗阻（保守观察）', fee: [400, 900], dept: '内科', meds: ['生理盐水（250ml）', '宠物益生菌（宠儿香）'] },
    { t: '挂号', dx: '慢性肾病（CKD 2 期）', notes: ['复查指标较前改善', '肌酐稳定，维持处方粮', '继续观察，两周后复查', '尿素氮略升，调整饮食'], fee: [200, 420], dept: '内科', meds: ['肾脏处方粮（2kg）', '复方肝泰乐'], ag: [7, 30], chronic: true },
    { t: '挂号', dx: '糖尿病（胰岛素调整期）', notes: ['血糖控制平稳，维持剂量', '血糖波动，调整胰岛素剂量', '空腹血糖偏高，追加监测'], fee: [280, 560], dept: '内科', meds: ['宠物营养膏'], ag: [6, 30], chronic: true },
    { t: '挂号', dx: '慢性肠病（IBD）', notes: ['腹泻次数减少，继续用药', '症状缓解，继续用药', '体重回升，维持方案'], fee: [220, 480], dept: '内科', meds: ['宠物益生菌（宠儿香）', '甲硝唑片'], chronic: true },

    /* --- 内科 · 呼吸 --- */
    { t: '挂号', dx: '猫上呼吸道感染（鼻支）', fee: [220, 480], dept: '猫科', meds: ['阿莫西林克拉维酸钾片（速诺）', '宠物营养膏'], mo: [11, 12, 1, 2, 3] },
    { t: '挂号', dx: '犬窝咳（传染性气管支气管炎）', fee: [180, 360], dept: '内科', meds: ['阿莫西林克拉维酸钾片（速诺）'], mo: [10, 11, 12, 1, 2, 3] },
    { t: '挂号', dx: '支气管肺炎', fee: [380, 780], dept: '内科', meds: ['头孢噻呋钠注射液', '生理盐水（250ml）'] },
    { t: '挂号', dx: '猫哮喘（吸入治疗）', notes: ['发作频率下降，维持吸入治疗', '夜间咳嗽减少，继续用药', '急性发作，调整用药'], fee: [200, 460], dept: '猫科', meds: ['宠物营养膏'], chronic: true },

    /* --- 皮肤 · 耳科 --- */
    { t: '挂号', dx: '真菌性皮肤病', fee: [150, 380], dept: '皮肤', meds: ['皮特芬喷剂', '伊曲康唑胶囊'], mo: [5, 6, 7, 8, 9] },
    { t: '挂号', dx: '耳螨感染（耳道黑褐色分泌物）', fee: [80, 160], dept: '皮肤', meds: ['耳漂洗耳液', '大宠爱内外同驱滴剂'], mo: [4, 5, 6, 7, 8, 9, 10] },
    { t: '挂号', dx: '跳蚤过敏性皮炎', fee: [120, 300], dept: '皮肤', meds: ['福来恩体外驱虫滴剂', '氯己定皮肤消毒液'], mo: [6, 7, 8, 9] },
    { t: '挂号', dx: '猫癣（犬小孢子菌）', fee: [160, 340], dept: '皮肤', meds: ['伊曲康唑胶囊', '氯己定皮肤消毒液'], mo: [5, 6, 7, 8, 9, 10] },
    { t: '挂号', dx: '脓皮症', fee: [180, 400], dept: '皮肤', meds: ['阿莫西林克拉维酸钾片（速诺）', '氯己定皮肤消毒液'], mo: [6, 7, 8, 9] },
    { t: '挂号', dx: '异位性皮炎（长期管理）', notes: ['瘙痒评分下降，继续用药', '皮损范围缩小', '换季复发，加强外用药'], fee: [200, 420], dept: '皮肤', meds: ['氯己定皮肤消毒液'], chronic: true },

    /* --- 眼科 · 口腔 --- */
    { t: '挂号', dx: '角膜溃疡', fee: [120, 260], dept: '眼科', meds: ['托百士滴眼液', '玻璃酸钠滴眼液'] },
    { t: '挂号', dx: '结膜炎', fee: [100, 220], dept: '眼科', meds: ['托百士滴眼液'] },
    { t: '挂号', dx: '白内障（老年性）', notes: ['视力未见进一步下降，继续观察', '晶状体混浊无进展', '建议定期复查，暂不干预'], fee: [260, 520], dept: '眼科', meds: ['玻璃酸钠滴眼液'], ag: [8, 30], chronic: true },
    { t: '手术', dx: '牙结石洁牙+拔牙', fee: [900, 1800], dept: '口腔', meds: ['甲硝唑片', '头孢噻呋钠注射液'], ag: [4, 30] },
    { t: '挂号', dx: '牙龈炎（超声洁治）', fee: [300, 600], dept: '口腔', meds: ['甲硝唑片'], ag: [3, 30] },

    /* --- 外科 --- */
    { t: '手术', dx: '绝育手术（公猫去势）', fee: [800, 1400], dept: '外科', meds: ['头孢噻呋钠注射液', '美洛昔康片'], mo: [3, 4, 5, 9, 10, 11] },
    { t: '手术', dx: '绝育手术（母犬卵巢子宫切除）', fee: [1500, 2600], dept: '外科', meds: ['头孢噻呋钠注射液', '布托啡诺注射液'], mo: [3, 4, 5, 9, 10, 11] },
    { t: '手术', dx: '股骨骨折内固定', fee: [3500, 6000], dept: '外科', meds: ['布托啡诺注射液', '美洛昔康片'] },
    { t: '手术', dx: '膀胱结石（结石取出术）', fee: [2200, 3800], dept: '外科', meds: ['头孢噻呋钠注射液', '生理盐水（250ml）'] },
    { t: '手术', dx: '体表肿物切除送检', fee: [1200, 2200], dept: '外科', meds: ['头孢噻呋钠注射液'], ag: [6, 30] },
    { t: '手术', dx: '耳血肿引流术', fee: [700, 1200], dept: '外科', meds: ['美洛昔康片'] },
    { t: '手术', dx: '子宫蓄脓（急诊手术）', fee: [2800, 4500], dept: '急诊', meds: ['头孢噻呋钠注射液', '生理盐水（250ml）'] },

    /* --- 急诊 --- */
    { t: '挂号', dx: '公猫尿闭，紧急导尿', fee: [600, 1200], dept: '急诊', meds: ['生理盐水（250ml）', '美洛昔康片'] },
    { t: '挂号', dx: '误食异物（内镜取出）', fee: [800, 1600], dept: '急诊', meds: ['生理盐水（250ml）'] },
    { t: '挂号', dx: '中暑（物理降温+补液）', fee: [400, 900], dept: '急诊', meds: ['生理盐水（250ml）'], mo: SUMMER },
    { t: '挂号', dx: '车祸外伤（清创缝合）', fee: [600, 1800], dept: '急诊', meds: ['碘伏消毒液（500ml）', '头孢噻呋钠注射液'] },

    /* --- 疫苗 · 驱虫 --- */
    { t: '疫苗', dx: '猫三联加强免疫', fee: [0, 0], dept: '内科', meds: ['猫三联疫苗'], mo: [3, 4, 5, 9, 10, 11] },
    { t: '疫苗', dx: '犬四联+狂犬疫苗', fee: [0, 0], dept: '内科', meds: ['犬四联疫苗', '狂犬疫苗（犬猫通用）'], mo: [3, 4, 5, 9, 10, 11] },
    { t: '疫苗', dx: '幼犬首针（六联）', fee: [0, 0], dept: '内科', meds: ['犬八联疫苗'], ag: [0, 1] },
    { t: '疫苗', dx: '幼猫首针', fee: [0, 0], dept: '猫科', meds: ['猫四联疫苗'], ag: [0, 1] },
    { t: '疫苗', dx: '狂犬病疫苗年度接种', fee: [0, 0], dept: '内科', meds: ['狂犬疫苗（犬猫通用）'], mo: [3, 4, 5, 9, 10, 11] },
    { t: '驱虫', dx: '体内外驱虫（季度）', fee: [0, 0], dept: '内科', meds: ['大宠爱内外同驱滴剂'] },
    { t: '驱虫', dx: '幼宠驱虫（蛔虫）', fee: [0, 0], dept: '内科', meds: ['拜宠清体内驱虫片'], ag: [0, 1] },

    /* --- 体检 · 美容 --- */
    { t: '体检', dx: '年度健康体检（血常规+生化+超声）', fee: [380, 680], dept: '影像', meds: [] },
    { t: '体检', dx: '老年宠物体检（心超+肝肾指标）', fee: [520, 900], dept: '影像', meds: ['宠物营养膏'], ag: [8, 30] },
    { t: '体检', dx: '术前体检（麻醉评估）', fee: [280, 520], dept: '影像', meds: [] },
    { t: '美容', dx: '洗澡+剃毛+指甲护理', fee: [120, 260], dept: '外科', meds: [] },
    { t: '美容', dx: '药浴（皮肤病辅助治疗）', fee: [160, 320], dept: '皮肤', meds: ['氯己定皮肤消毒液'], mo: [5, 6, 7, 8, 9] },

    /* --- 康复 --- */
    { t: '挂号', dx: '椎间盘疾病（针灸理疗）', notes: ['后肢力量恢复，继续理疗', '步态改善，维持针灸周期', '复发跛行，追加理疗'], fee: [200, 480], dept: '康复', meds: ['美洛昔康片'], chronic: true },
    { t: '挂号', dx: '术后康复理疗', fee: [180, 360], dept: '康复', meds: [] }
];

/* 复诊时追加的病程描述 */
const FOLLOW_NOTE = [
    '症状缓解，继续用药', '复查指标较前改善', '未见明显好转，调整方案',
    '创口愈合良好，拆线', '继续观察，两周后复查', '恢复正常饮食，停药观察',
    '影像复查位置对位良好', '血糖控制平稳，维持剂量'
];

/* 科室 → 医生 id 映射（与 doctor 表一致） */
const DEPT_DOCTOR = {
    '内科': [1, 6],
    '外科': [2, 9],
    '皮肤': [3],
    '眼科': [4],
    '影像': [5],
    '猫科': [6],
    '口腔': [7],
    '急诊': [8],
    '康复': [10]
};

/* ==================== 生成 ==================== */

const PET_TOTAL = 200;
const OWNER_TOTAL = 60;

/* 张伟家的三只猫：姓名/品种/年龄与原数据一致，导诊演示依赖 */
const ANCHOR_PETS = [
    { pet_name: '阿狸', pet_type: '猫', breed: '布偶猫', age: 13, weight: 7.1 },
    { pet_name: '泡芙', pet_type: '猫', breed: '缅因猫', age: 2, weight: 7.8 },
    { pet_name: '煤球', pet_type: '猫', breed: '缅因猫', age: 11, weight: 6.7 }
];

function buildPets(owners) {
    const pets = ANCHOR_PETS.map((p, i) => ({ id: i + 1, ...p, owner_id: 1 }));

    // 其余 59 位主人分 197 只：每人先 1 只，再把余量随机分配，上限 6 只
    const counts = new Array(owners.length).fill(1);
    counts[0] = ANCHOR_PETS.length;
    let rest = PET_TOTAL - counts.reduce((a, b) => a + b, 0);
    while (rest > 0) {
        const i = int(1, owners.length - 1);
        if (counts[i] < 6) { counts[i]++; rest--; }
    }

    for (let oi = 0; oi < owners.length; oi++) {
        const own = pets.filter(p => p.owner_id === oi + 1);
        for (let k = own.length; k < counts[oi]; k++) {
            const r = rnd();
            let pet_type, breed, wMin, wMax, age, name;
            if (r < 0.50) {
                pet_type = '狗';
                const b = pick(DOG_BREEDS); breed = b[0]; wMin = b[1]; wMax = b[2];
                name = pick(DOG_NAMES);
            } else if (r < 0.93) {
                pet_type = '猫';
                const b = pick(CAT_BREEDS); breed = b[0]; wMin = b[1]; wMax = b[2];
                name = pick(CAT_NAMES);
            } else {
                pet_type = '兔'; breed = '垂耳兔'; wMin = 1.2; wMax = 3.0;
                name = pick(RABBIT_NAMES);
            }
            // 年龄分布：幼年 15%、青壮 55%、中老年 30%
            const ar = rnd();
            age = ar < 0.15 ? int(0, 1) : ar < 0.70 ? int(2, 7) : int(8, 16);
            let weight = +(wMin + rnd() * (wMax - wMin)).toFixed(1);
            if (age <= 1) weight = +(weight * 0.45).toFixed(1);

            // 同一主人下不重名
            const used = new Set(pets.filter(p => p.owner_id === oi + 1).map(p => p.pet_name));
            let n = name, guard = 0;
            while (used.has(n) && guard++ < 12) n = name + pick(['宝', '仔', '小', '二', '丁']);
            pets.push({ id: pets.length + 1, pet_name: n, pet_type, breed, age, weight, owner_id: oi + 1 });
        }
    }
    return pets;
}

/* 在 [from, to] 内随机取一个门诊时刻（9:00-19:30，整刻钟） */
function randClinicTime(from, to) {
    const days = Math.max(0, Math.floor((to.getTime() - from.getTime()) / 86400000));
    const d = new Date(from.getTime() + int(0, days) * 86400000);
    d.setHours(int(9, 19), pick([0, 15, 30, 45]), 0, 0);
    if (d > WIN_END) d.setTime(WIN_END.getTime() - int(30, 180) * 60000);
    return d;
}

/* 病种权重：真实门诊是长尾分布——疫苗/驱虫/胃肠炎/皮肤病占大头，
 * 骨折、子宫蓄脓、白内障这类一年只有个位数。权重越大越常见。 */
const CASE_WEIGHT = {
    // 高频（预防保健与常见病）
    '体内外驱虫（季度）': 13, '猫三联加强免疫': 11, '犬四联+狂犬疫苗': 11,
    '狂犬病疫苗年度接种': 8, '急性胃肠炎': 14, '年度健康体检（血常规+生化+超声）': 8,
    '耳螨感染（耳道黑褐色分泌物）': 9, '呕吐伴轻度脱水，予输液纠正': 6,
    '真菌性皮肤病': 6, '幼犬首针（六联）': 3, '幼猫首针': 3, '幼宠驱虫（蛔虫）': 3,
    '老年宠物体检（心超+肝肾指标）': 6, '结膜炎': 5, '猫上呼吸道感染（鼻支）': 5,
    '犬窝咳（传染性气管支气管炎）': 4, '跳蚤过敏性皮炎': 4, '洗澡+剃毛+指甲护理': 5,
    '牙龈炎（超声洁治）': 4, '术前体检（麻醉评估）': 3, '猫癣（犬小孢子菌）': 3,
    // 中频
    '绝育手术（公猫去势）': 3, '绝育手术（母犬卵巢子宫切除）': 2, '角膜溃疡': 3,
    '脓皮症': 2, '支气管肺炎': 2, '药浴（皮肤病辅助治疗）': 2, '术后康复理疗': 2,
    // 低频（急诊与手术，一年个位数）
    '公猫尿闭，紧急导尿': 2, '中暑（物理降温+补液）': 1, '胰腺炎（急性）': 1,
    '异物性肠梗阻（保守观察）': 1, '误食异物（内镜取出）': 1, '车祸外伤（清创缝合）': 1,
    '牙结石洁牙+拔牙': 2, '股骨骨折内固定': 1, '膀胱结石（结石取出术）': 1,
    '体表肿物切除送检': 1, '耳血肿引流术': 1, '子宫蓄脓（急诊手术）': 1,
    // 慢性病权重压低：一次首诊会带来 8-12 次复诊，权重高会淹没其他病种
    '慢性肾病（CKD 2 期）': 1.5, '糖尿病（胰岛素调整期）': 1.2, '慢性肠病（IBD）': 1,
    '猫哮喘（吸入治疗）': 1, '异位性皮炎（长期管理）': 1, '椎间盘疾病（针灸理疗）': 1,
    '白内障（老年性）': 1
};
const CASE_WEIGHT_DEFAULT = 2;

/* 按年龄和月份挑一个病例（加权） */
function pickCase(month, age, chronicOnly) {
    let pool = CASES.filter(c => (c.mo || ALL).includes(month) && age >= (c.ag ? c.ag[0] : 0) && age <= (c.ag ? c.ag[1] : 30));
    if (chronicOnly) pool = pool.filter(c => c.chronic);
    if (!pool.length) pool = CASES.filter(c => (c.mo || ALL).includes(month));
    if (!pool.length) pool = CASES;

    const w = c => CASE_WEIGHT[c.dx] || CASE_WEIGHT_DEFAULT;
    let x = rnd() * pool.reduce((a, c) => a + w(c), 0);
    for (const c of pool) { x -= w(c); if (x <= 0) return c; }
    return pool[pool.length - 1];
}

function randTimeInMonth(ym) {
    const [y, m] = ym.split('-').map(Number);
    const dayMax = new Date(y, m, 0).getDate();
    const d = new Date(y, m - 1, int(1, dayMax));
    d.setHours(int(9, 19), pick([0, 15, 30, 45]), 0, 0);
    if (d > WIN_END) d.setTime(WIN_END.getTime() - int(30, 240) * 60000);
    return d;
}

/* ---------------- 按月排班 ----------------
 * 用「月度配额 + 复诊队列」而不是「先随机次数再排时间」：
 *   - 每月门诊量精确可控，曲线符合季节规律（3-5 月疫苗季、7-8 月皮肤病、2 月春节低谷）
 *   - 复诊由队列驱动，慢病患者每月回院、术后一个月拆线、疫苗一个月后第二针
 */
const MONTHS = ['2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05',
    '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];
const MONTH_QUOTA = [52, 46, 38, 78, 88, 82, 66, 78, 74, 62, 54, 36];   // 合计 754

function pickKind(pet) {
    const r = rnd();
    if (r < 0.26) return 'single';               // 只来过一次（体检、单次急诊）
    if (r < 0.52) return 'short';                // 2-3 次（疗程、疫苗）
    if (r < 0.78) return 'mid';                  // 4-6 次（反复发作）
    return pet.age >= 6 ? 'chronic' : 'mid';     // 慢病管理，仅中老年
}
const totalVisits = k => k === 'chronic' ? int(7, 12) : k === 'mid' ? int(4, 6)
    : k === 'short' ? int(2, 3) : 1;
const gapMonths = k => k === 'chronic' ? int(1, 2) : k === 'mid' ? int(2, 4) : int(1, 2);

/**
 * 返回按时间排序的就诊计划：[{ pet, when, kind, seq, chain }]
 * chain 在链内共享上一次就诊结果，供 makeVisit 判断「复查 / 拆线 / 第二针」
 *
 * 同一只宠物一年内可以有多个不相关病程（皮肤病好了又来做体检），
 * 所以首诊不限于一次，但同一宠物两次首诊至少间隔 4 个月，
 * 否则会出现「一只猫一个月看三次不同科室」的假数据。
 */
function buildPlan(pets, anchorIds) {
    const out = [];
    const follow = [];        // 待复诊队列：{ pet, due, kind, chain }
    const petList = pets.filter(p => !anchorIds.has(p.id));
    const lastNew = new Map();   // pet.id -> 上次首诊的月索引

    const pickFresh = (mi) => {
        for (let k = 0; k < 40; k++) {
            const p = pick(petList);
            const last = lastNew.get(p.id);
            if (last === undefined || mi - last >= 4) return p;
        }
        return null;
    };

    for (let mi = 0; mi < MONTHS.length; mi++) {
        let need = MONTH_QUOTA[mi];

        // 1) 本月到期复诊
        for (const f of follow) {
            if (f.due !== mi) continue;
            out.push({ pet: f.pet, when: randTimeInMonth(MONTHS[mi]), kind: f.kind, seq: f.chain.seq, chain: f.chain });
            f.chain.seq++;
            f.due = f.chain.seq < f.chain.total ? mi + gapMonths(f.kind) : -1;
            if (f.due >= MONTHS.length) f.due = -1;
            need--;
            if (need <= 0) break;
        }
        for (let i = follow.length - 1; i >= 0; i--) if (follow[i].due === -1) follow.splice(i, 1);

        // 2) 余下配额给新患者首诊
        while (need > 0) {
            const pet = pickFresh(mi);
            if (!pet) break;
            const kind = pickKind(pet);
            const chain = { kind, seq: 1, total: totalVisits(kind), lastV: null };
            out.push({ pet, when: randTimeInMonth(MONTHS[mi]), kind, seq: 0, chain });
            lastNew.set(pet.id, mi);
            if (chain.total > 1) {
                const due = mi + gapMonths(kind);
                if (due < MONTHS.length) follow.push({ pet, due, kind, chain });
            }
            need--;
        }
        if (need > 0) skippedQuota += need;
    }
    return out.sort((a, b) => a.when - b.when);
}
let skippedQuota = 0;

/* 把一次就诊折算成 treatment 记录 */
function makeVisit(pet, time, seq, prev, medPrice, kind) {
    let c, follow = false, baseDx, chronicCase = null;

    if (seq === 0) {
        // 慢性病链的首诊必须是慢性病例，否则后面没有可随访的病种
        c = pickCase(time.getMonth() + 1, pet.age, kind === 'chronic');
        baseDx = c.dx;
        chronicCase = c.chronic ? c : null;
    } else if (prev.chronic && prev.chronicCase) {
        // 慢病随访：沿用原病种，费用打折
        c = { ...prev.chronicCase, dx: `${prev.baseDx}（${pick(prev.chronicCase.notes || FOLLOW_NOTE)}）` };
        baseDx = prev.baseDx;
        chronicCase = prev.chronicCase;
        follow = true;
    } else if (prev.base && prev.base.t === '手术' && seq <= 2) {
        c = { ...prev.base, t: '挂号', dx: `${prev.baseDx}术后复查`, fee: [120, 380], meds: [] };
        baseDx = prev.baseDx;
        follow = true;
    } else if (prev.t === '疫苗' && seq === 1) {
        c = { ...prev.base, dx: `${prev.baseDx}（第二针）` };
        baseDx = prev.baseDx;
        follow = true;
    } else {
        // 换了一个不相关的新病种：baseDx 必须跟着换，否则会生成「鼻支术后复查」这种组合
        c = pickCase(time.getMonth() + 1, pet.age, null);
        baseDx = c.dx;
        chronicCase = c.chronic ? c : null;
    }

    const regFee = c.t === '挂号' ? pick([30, 50, 80]) : (c.t === '手术' ? 50 : 0);
    let treatFee = c.fee[1] === 0 ? 0 : int(c.fee[0], c.fee[1]);
    if (follow) treatFee = Math.round(treatFee * 0.55);

    let medFee = 0;
    const medUsed = [];
    const nMed = c.meds.length === 0 ? 0 : int(1, c.meds.length);
    c.meds.slice(0, nMed).forEach(m => {
        const qty = int(1, 2);
        medFee += (medPrice.get(m) || 0) * qty;
        medUsed.push(`${m}×${qty}`);
    });

    const total = money(regFee + treatFee + medFee);

    // 医生：复诊 85% 沿用上次；内科两位按宠物类型分流（猫偏猫科、犬偏内科）
    let docId;
    if (follow && prev.docId && chance(0.85)) docId = prev.docId;
    else if (c.dept === '内科') docId = pet.pet_type === '猫' ? (chance(0.55) ? 6 : 1) : (chance(0.8) ? 1 : 6);
    else docId = pick(DEPT_DOCTOR[c.dept] || [1]);

    return {
        pet_id: pet.id, doc_id: docId,
        base: c, baseDx,
        chronic: !!c.chronic, chronicCase,
        t: c.t, dx: c.dx,
        med_used: medUsed.length ? medUsed.join('、') : null,
        reg: regFee, treat: treatFee, med: medFee, total,
        time: fmt(time),
        dateObj: time
    };
}

/* 张伟家固定就诊序列：保证导诊能说出「上次 10-21 煤球股骨骨折」 */
function anchorVisits() {
    // 费用一律由「挂号 + 诊疗 + 药费」算出，不手写总额，避免对不上账
    const V = (petId, docId, time, t, dx, reg, treat, medFee, med) => ({
        pet_id: petId, doc_id: docId, diagnose: dx,
        med_used: med, total_fee: money(reg + treat + medFee),
        treat_time: time, service_type: t,
        reg, treat_fee: treat, med_fee: money(medFee)
    });
    return [
        // 阿狸（13 岁布偶，CKD 慢病管理）
        V(1, 1, '2026-01-15 10:30:00', '体检', '年度健康体检（血常规+生化+超声）', 0, 520, 0, null),
        V(1, 1, '2026-03-10 11:15:00', '挂号', '慢性肾病（CKD 2 期）', 50, 320, 168, '肾脏处方粮（2kg）×1'),
        V(1, 1, '2026-04-08 10:45:00', '挂号', '慢性肾病（CKD 2 期）复查（复查指标较前改善）', 30, 176, 45, '复方肝泰乐×1'),
        V(1, 1, '2026-05-06 09:45:00', '挂号', '慢性肾病（CKD 2 期）复查（继续观察，两周后复查）', 30, 176, 0, null),
        V(1, 1, '2026-06-17 14:20:00', '挂号', '慢性肾病（CKD 2 期）复查（指标稳定，维持处方粮）', 30, 176, 168, '肾脏处方粮（2kg）×1'),
        V(1, 1, '2026-08-05 10:10:00', '挂号', '慢性肾病（CKD 2 期）复查（复查指标较前改善）', 30, 176, 45, '复方肝泰乐×1'),
        V(1, 1, '2026-09-11 14:24:00', '挂号', '急性胃肠炎', 50, 286, 161, '蒙脱石散×1、宠物益生菌（宠儿香）×2'),
        V(1, 1, '2026-10-14 10:25:00', '挂号', '慢性肾病（CKD 2 期）复查（血糖控制平稳，维持剂量）', 30, 176, 168, '肾脏处方粮（2kg）×1'),

        // 泡芙（2 岁缅因，疫苗 + 耳螨）
        V(2, 6, '2026-03-22 15:00:00', '疫苗', '猫三联加强免疫', 0, 0, 140, '猫三联疫苗×1'),
        V(2, 6, '2026-04-19 15:30:00', '疫苗', '猫三联加强免疫（第二针）', 0, 0, 140, '猫三联疫苗×1'),
        V(2, 3, '2026-09-09 11:15:00', '挂号', '耳螨感染（耳道黑褐色分泌物）', 50, 120, 170, '耳漂洗耳液×1、大宠爱内外同驱滴剂×1'),

        // 煤球（11 岁缅因）：固定骨折事件，导诊引用依赖这一条
        V(3, 5, '2026-02-11 09:40:00', '体检', '老年宠物体检（心超+肝肾指标）', 0, 720, 88, '宠物营养膏×1'),
        V(3, 7, '2026-06-03 10:20:00', '手术', '牙结石洁牙+拔牙', 50, 1320, 29.6, '甲硝唑片×2、头孢噻呋钠注射液×1'),
        V(3, 2, '2026-10-21 19:27:00', '手术', '股骨骨折内固定', 50, 4860, 97, '布托啡诺注射液×1、美洛昔康片×2'),
        V(3, 2, '2026-10-28 10:15:00', '挂号', '股骨骨折术后复查（创口愈合良好，拆线）', 30, 198, 12, '美洛昔康片×2'),
        V(3, 2, '2026-11-04 10:40:00', '挂号', '股骨骨折术后复查（影像复查位置对位良好）', 30, 165, 0, null)
    ];
}

/* ==================== 写库 ==================== */
async function main() {
    const dry = process.argv.includes('--dry-run');
    const conn = await mysql.createConnection({
        host: process.env.DB_HOST || 'localhost',
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '123456',
        database: process.env.DB_NAME || 'pet_hospital',
        port: Number(process.env.DB_PORT) || 3306,
        charset: 'utf8mb4'
    });

    const [medRows] = await conn.query('SELECT med_name, price FROM medicine');
    const MED_PRICE = new Map(medRows.map(m => [m.med_name, Number(m.price)]));
    if (!MED_PRICE.size) throw new Error('medicine 表为空，请先导入基础数据');

    /* 主人 */
    const owners = buildOwners(OWNER_TOTAL);

    /* 宠物 */
    const pets = buildPets(owners);

    /* 就诊：锚点 + 随机 */
    const anchor = anchorVisits();
    const anchorPetIds = new Set([1, 2, 3]);
    const visits = anchor.map(a => ({
        pet_id: a.pet_id, doc_id: a.doc_id, dx: a.diagnose,
        med_used: a.med_used, reg: a.reg, treat: a.treat_fee, med: a.med_fee,
        total: a.total_fee, time: a.treat_time, dateObj: new Date(a.treat_time.replace(' ', 'T')),
        service_type: a.service_type
    }));

    const plan = buildPlan(pets, anchorPetIds);
    for (const item of plan) {
        const prev = item.chain.lastV || {};
        const v = makeVisit(item.pet, item.when, item.seq, prev, MED_PRICE, item.kind);
        item.chain.lastV = v;
        v.service_type = v.t;
        v.kind = item.kind;
        visits.push(v);
    }
    if (skippedQuota > 0) {
        console.warn(`[提示] 有 ${skippedQuota} 条月度配额因可用宠物不足未排上，请调低 MONTH_QUOTA`);
    }

    /* 预约 + 账单 */
    const appts = [];
    const bills = [];
    visits.forEach(v => {
        // 预约时间提前 30-240 分钟；若落到门诊时段之前，改成提前 30 分钟
        let at = new Date(v.dateObj.getTime() - int(30, 240) * 60000);
        if (at.getHours() < 8 || (at.getHours() === 8 && at.getMinutes() < 30)) {
            at = new Date(v.dateObj.getTime() - 30 * 60000);
        }
        appts.push({ pet_id: v.pet_id, doc_id: v.doc_id, time: fmt(at), service: v.service_type, status: '已完成' });

        // 欠费按账龄分布：刚看完的当天可能没结，1-45 天是真正的欠费，历史全部结清。
        // 张伟家留一笔待缴，主人端「待缴账单」才不是空的（演示用）。
        const ageDays = (TODAY - v.dateObj) / 86400000;
        let paid;
        if (v.pet_id === 1 && v.time.startsWith('2026-10-14')) paid = false;
        else if (ageDays <= 7) paid = chance(0.70);
        else if (ageDays <= 45) paid = chance(0.90);
        else paid = true;
        let paidAt = null;
        if (paid) {
            const p = new Date(v.dateObj.getTime() + int(5, 90) * 60000);
            paidAt = fmt(p);
        }
        bills.push({
            reg: v.reg, treat: v.treat, med: v.med, total: v.total,
            status: paid ? '已支付' : '未支付', paid_at: paidAt,
            created_at: v.time
        });
    });

    /* 未来预约：11-26 起 14 天，每天 2-4 单 */
    const futureServices = ['挂号', '疫苗', '体检', '驱虫', '手术', '美容', '挂号', '疫苗', '挂号', '体检'];
    for (let d = 1; d <= 14; d++) {
        const day = new Date(TODAY.getTime() + d * 86400000);
        const cnt = int(2, 4);
        for (let k = 0; k < cnt; k++) {
            const pet = pick(pets);
            const svc = pick(futureServices);
            const docPool = svc === '手术' ? DEPT_DOCTOR['外科']
                : svc === '疫苗' || svc === '驱虫' ? DEPT_DOCTOR['内科']
                    : svc === '美容' ? DEPT_DOCTOR['外科'] : DEPT_DOCTOR['内科'];
            day.setHours(int(9, 17), pick([0, 30]), 0, 0);
            appts.push({
                pet_id: pet.id, doc_id: pick(docPool), time: fmt(day),
                service: svc, status: '待就诊'
            });
        }
    }

    /* 已取消预约：历史里少量 */
    for (let i = 0; i < 9; i++) {
        const pet = pick(pets);
        const t = randClinicTime(new Date('2026-07-01T00:00:00'), new Date('2026-11-20T00:00:00'));
        appts.push({ pet_id: pet.id, doc_id: pick(DEPT_DOCTOR['内科']), time: fmt(t), service: '挂号', status: '已取消' });
    }

    appts.sort((a, b) => a.time.localeCompare(b.time));

    /* ---- 统计摘要 ---- */
    const byMonth = {};
    visits.forEach(v => {
        const key = v.time.slice(0, 7);
        byMonth[key] = (byMonth[key] || 0) + 1;
    });
    const petVisitCount = {};
    visits.forEach(v => { petVisitCount[v.pet_id] = (petVisitCount[v.pet_id] || 0) + 1; });
    const dist = {};
    Object.values(petVisitCount).forEach(n => { dist[n] = (dist[n] || 0) + 1; });

    console.log('===== 生成计划 =====');
    console.log(`主人 ${owners.length} / 宠物 ${pets.length} / 就诊 ${visits.length} / 预约 ${appts.length} / 账单 ${bills.length}`);
    console.log('月度就诊量：', Object.entries(byMonth).sort().map(([m, n]) => `${m}:${n}`).join('  '));
    console.log('每只宠物就诊次数分布（次数:宠物数）：', Object.entries(dist).sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`).join('  '));
    console.log(`有就诊记录的宠物 ${Object.keys(petVisitCount).length} 只 / 复诊率 ${(100 * (visits.length - Object.keys(petVisitCount).length) / visits.length).toFixed(1)}%`);

    if (dry) {
        await conn.end();
        console.log('\n--dry-run：未写库');
        return;
    }

    /* ---- 写库 ---- */
    await conn.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const t of ['bill', 'treatment', 'appointment', 'queue_ticket', 'pet', 'owner']) {
        await conn.query(`DELETE FROM ${t}`);
        await conn.query(`ALTER TABLE ${t} AUTO_INCREMENT = 1`);
    }
    await conn.query('SET FOREIGN_KEY_CHECKS = 1');

    await conn.beginTransaction();
    try {
        // 主人
        await conn.query(
            'INSERT INTO owner (name, phone, address, create_time) VALUES ?',
            [owners.map((o, i) => {
                const d = new Date(WIN_START.getTime() - int(20, 400) * 86400000);
                d.setHours(int(9, 21), int(0, 59), 0, 0);
                return [o.name, o.phone, o.address, fmt(d)];
            })]
        );

        // 宠物
        await conn.query(
            'INSERT INTO pet (pet_name, pet_type, breed, age, weight, owner_id) VALUES ?',
            [pets.map(p => [p.pet_name, p.pet_type, p.breed, p.age, p.weight, p.owner_id])]
        );

        // 就诊
        const treatRows = visits
            .slice()
            .sort((a, b) => a.time.localeCompare(b.time))
            .map(v => [v.pet_id, v.doc_id, v.dx, v.med_used, money(v.total), v.time]);
        const [tRes] = await conn.query(
            'INSERT INTO treatment (pet_id, doc_id, diagnose, med_used, total_fee, treat_time) VALUES ?',
            [treatRows]
        );

        // 账单：record_id 按插入顺序对应，自增连续
        const baseId = tRes.insertId;
        const billRows = bills
            .map((b, i) => ({ ...b, seq: i }))
            .sort((a, b) => a.created_at.localeCompare(b.created_at))
            .map((b, i) => [baseId + i, money(b.reg), money(b.treat), money(b.med),
                money(b.total), b.status, b.paid_at, b.created_at]);
        await conn.query(
            'INSERT INTO bill (record_id, registration_fee, treatment_fee, medicine_fee, total_amount, pay_status, paid_at, created_at) VALUES ?',
            [billRows]
        );

        // 预约
        await conn.query(
            'INSERT INTO appointment (pet_id, doc_id, appoint_time, service_type, status) VALUES ?',
            [appts.map(a => [a.pet_id, a.doc_id, a.time, a.service, a.status])]
        );

        await conn.commit();
    } catch (e) {
        await conn.rollback();
        throw e;
    }

    /* ---- 写后校验 ---- */
    const [chk] = await conn.query(`
        SELECT
          (SELECT COUNT(*) FROM owner) owners,
          (SELECT COUNT(*) FROM pet) pets,
          (SELECT COUNT(*) FROM treatment) treats,
          (SELECT COUNT(*) FROM bill) bills,
          (SELECT COUNT(*) FROM appointment) appts,
          (SELECT ROUND(SUM(total_amount),2) FROM bill) amount,
          (SELECT ROUND(SUM(CASE WHEN pay_status<>'已支付' THEN total_amount ELSE 0 END),2) FROM bill) unpaid,
          (SELECT COUNT(*) FROM bill b JOIN treatment t ON t.id=b.record_id
             WHERE ABS(b.total_amount - t.total_fee) > 0.01) mismatch
    `);
    const c = chk[0];
    console.log('\n===== 写库结果 =====');
    console.log(`主人 ${c.owners} / 宠物 ${c.pets} / 就诊 ${c.treats} / 账单 ${c.bills} / 预约 ${c.appts}`);
    console.log(`账单总额 ¥${c.amount}，未付 ¥${c.unpaid}`);
    console.log(`账务不一致条数：${c.mismatch}（应为 0）`);

    await conn.end();
}

if (require.main === module) {
    main().catch(e => {
        console.error('生成失败：', e.message);
        process.exit(1);
    });
}
