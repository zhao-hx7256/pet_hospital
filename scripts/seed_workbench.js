/**
 * 工作台演示数据：FAQ、运行设置、近 7 天咨询会话、预约工单、预检单。
 *
 * 用法：
 *   node scripts/seed_workbench.js            # 已有 FAQ/会话则跳过，可重复执行
 *   node scripts/seed_workbench.js --force    # 清空工作台自己的表后重灌（不动原有业务表）
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../config/db');
const settingsSvc = require('../services/settings');
const consult = require('../services/consult');
const workorder = require('../services/workorder');
const intake = require('../services/intake');

const force = process.argv.includes('--force');
const pad = n => String(n).padStart(2, '0');
function ymd(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function atDaysAgo(daysAgo, hh, mm, addDays = 0) {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo + addDays);
    d.setHours(hh, mm, 0, 0);
    return d;
}
function futureStr(addDays, hh, mm) {
    const d = new Date();
    d.setDate(d.getDate() + addDays);
    d.setHours(hh, mm, 0, 0);
    return `${ymd(d)} ${pad(hh)}:${pad(mm)}:00`;
}

const FAQS = [
    {
        category: '营业与到院', question: '你们几点开门？周末营业吗？',
        keywords: '几点开门,几点关门,几点下班,周末,周末开门,营业时间,开门吗,营业吗,上班吗,节假日',
        answer: '门诊时间为每日 09:00–21:00（含周末和节假日），21:00 以后只接急诊；急诊 24 小时有人值班。'
    },
    {
        category: '营业与到院', question: '停车方便吗？怎么收费？',
        keywords: '停车,车位,停车场,能停车,停车方便吗,停车收费',
        answer: '医院门口有 6 个免费车位；停满时可以停到对面商场地下车库，凭就诊小票前 2 小时免费。'
    },
    {
        category: '营业与到院', question: '医院地址在哪里？怎么走？',
        keywords: '地址,怎么走,什么位置,医院在哪,位置在哪,导航',
        answer: '地址：天津市南开区园区路 88 号（地铁 3 号线园区路站 B 口步行 300 米）。导航搜索「安心宠物医院」即可。'
    },
    {
        category: '营业与到院', question: '一共几层楼？各科室在哪一层？',
        keywords: '几层,楼层,几楼,B超,科室在哪,各科室,影像科',
        answer: '一楼：前台、急诊、药房、收费；二楼：内科、外科、皮肤科、眼科、口腔科、猫科；三楼：影像（DR / B 超）与手术室。'
    },
    {
        category: '营业与到院', question: '电话是多少？怎么联系你们？',
        keywords: '电话多少,联系电话,总机,电话号码,怎么联系,客服电话',
        answer: '总机：022-8888-0000；急诊 24 小时接听。也可以直接在这里留言，前台看到会第一时间回复。'
    },
    {
        category: '营业与到院', question: '可以用医保报销吗？',
        keywords: '医保,报销,保险,宠物保险,能报销吗',
        answer: '目前支持 3 家宠物保险公司的直赔结算，到店出示保单即可；不能直赔的部分可以先自费，我们提供正规发票和病历用于事后理赔。'
    },
    {
        category: '价格与费用', question: '疫苗多少钱？',
        keywords: '疫苗多少钱,疫苗价格,疫苗怎么收费,猫三联多少钱,犬四联多少钱,狂犬疫苗多少钱,疫苗费用,打疫苗价格',
        answer: '猫三联 120 元/针，犬四联 120 元/针，狂犬疫苗 80 元/针；具体按体重和联数在接诊时确认。'
    },
    {
        category: '预防保健', question: '疫苗第几针什么时候打？间隔多久？',
        keywords: '疫苗第,第三针,什么时候打,接种时间,疫苗间隔,打几针,首免',
        answer: '幼犬 / 幼猫首年需连续接种 3 针，每针间隔 21 天，之后每年加强 1 针；狂犬疫苗满 3 月龄后接种，每年 1 次。'
    },
    {
        category: '价格与费用', question: '驱虫多少钱？',
        keywords: '驱虫多少钱,驱虫价格,体内驱虫,体外驱虫,驱虫怎么收费,驱虫费用',
        answer: '体内驱虫 60–120 元/次，体外驱虫 80–150 元/次，按体重选择剂量；体内外同驱套餐 150 元起。'
    },
    {
        category: '价格与费用', question: '洗澡、美容多少钱？',
        keywords: '洗澡多少钱,洗澡价格,美容多少钱,美容价格,剪毛,洗护价格,洗澡怎么收费,洗澡费用',
        answer: '小型犬洗澡 60 元起，中型犬 90 元起，猫咪洗澡 100 元起；美容修剪 150 元起，具体按毛量和体型现场报价。'
    },
    {
        category: '价格与费用', question: '绝育手术大概多少钱？',
        keywords: '绝育多少钱,绝育价格,绝育手术,绝育怎么收费,绝育费用,绝育',
        answer: '绝育手术按体重与性别 480–980 元（含麻醉、手术和术后 3 天消炎药），术前需禁食 8 小时、禁水 4 小时。'
    },
    {
        category: '就诊流程', question: '挂号流程是什么？需要提前预约吗？',
        keywords: '怎么挂号,需要预约吗,挂号流程,怎么预约,预约流程,挂号要,怎么约,预约要',
        answer: '建议提前预约：可以在这里留言，或拨打 022-8888-0000。到院后先到一楼前台签到取号，按叫号到对应诊室就诊。'
    },
    {
        category: '就诊流程', question: '可以刷卡 / 扫码支付吗？',
        keywords: '刷卡,微信支付,支付宝,现金,怎么付款,支付方式,能刷,扫码',
        answer: '支持微信、支付宝、银行卡和现金；收费在一楼收费处或诊室扫码完成。'
    },
    {
        category: '术后护理', question: '手术前需要禁食多久？',
        keywords: '术前,禁食,禁水,麻醉前,手术前吃东西,手术前能,术前准备',
        answer: '术前需要禁食 8 小时、禁水 4 小时（幼宠遵医嘱）；请至少提前 30 分钟到院做准备。'
    },
    {
        category: '术后护理', question: '刚做完手术可以洗澡吗？',
        keywords: '术后,做完手术,手术完,伤口,可以洗澡吗,术后洗澡,术后护理',
        answer: '术后伤口完全愈合前（一般 10–14 天）不要洗澡，可以用宠物湿巾擦拭，保持伤口干燥；如出现渗血、红肿或明显疼痛请及时复诊。'
    }
];

async function seedSettings() {
    await settingsSvc.saveSettings({
        night_enabled: '1', night_start: '21:00', night_end: '09:00',
        auto_send_enabled: '1', clinic_name: '安心宠物医院', clinic_hours: '09:00-21:00'
    });
}

async function seedFaqs() {
    const [[c]] = await db.query('SELECT COUNT(*) AS c FROM faq_kb');
    if (Number(c.c) > 0) return;
    for (const f of FAQS) {
        await db.query(
            `INSERT INTO faq_kb (category, question, keywords, answer, auto_reply, enabled) VALUES (?,?,?,?,?,?)`,
            [f.category, f.question, f.keywords, f.answer, 1, 1]);
    }
    console.log(`[seed] FAQ ${FAQS.length} 条`);
}

async function seedThreads() {
    const [[c]] = await db.query('SELECT COUNT(*) AS c FROM consult_thread');
    if (Number(c.c) > 0) return;

    const scenarios = [
        // [daysAgo, hh, mm, channel, name, phone, pet, messages[]]
        [0, 9, 15, '电话', '张伟', '13801234567', '煤球', ['你们周末开门吗']],
        [0, 9, 40, '微信', '李娜', '13912345678', '桃桃', ['我家猫吐了一次毛球，精神挺好的', '今天早上吐的，现在精神正常']],
        [0, 10, 5, '到店', '王芳', '13823456789', '土豆', ['停车方便吗，怎么收费']],
        [0, 10, 30, '抖音', '刘洋', '13934567890', '花卷', ['我家狗被车撞了，后腿动不了']],
        [0, 11, 20, '微信', '陈静', '13845678901', '芝麻', ['我家猫蹲猫砂盆好久，一点尿都尿不出来']],
        [0, 12, 10, '美团', '杨帆', '13956789012', '奶糖', ['绝育手术大概多少钱']],
        [0, 14, 5, '电话', '赵敏', '13867890123', '布丁', ['我家狗走路一拐一拐的', '昨天开始的，精神正常，食欲正常']],
        [0, 15, 30, '微信', '黄磊', '13978901234', '咪咪', ['可以帮我看看这个报告吗']],
        [0, 16, 20, '美团', '周周', '19900001001', '', ['我家猫一直咳嗽，像卡了东西']],
        [0, 17, 10, '微信', '吴迪', '19900001002', '', ['猫耳朵特别臭，一直甩头', '精神和吃饭都正常']],
        [0, 17, 40, '抖音', '孙悦', '19900001003', '', ['我家橘猫左后腿不敢着地，昨天从柜子上跳下来之后开始的']],
        [1, 9, 30, '到店', '张伟', '13801234567', '阿狸', ['疫苗第三针什么时候打']],
        [1, 11, 0, '电话', '李娜', '13912345678', '拿铁', ['三岁英短，吐黄水三次了，今天早上开始的，一直趴着不吃东西']],
        [1, 14, 0, '美团', '杨帆', '13956789012', '橘子', ['狗狗拉稀', '拉稀三天，一天四五次带血，精神很差不吃东西']],
        [1, 16, 30, '电话', '赵敏', '13867890123', '布丁', ['我要投诉上次的收费，给我退款']],
        [1, 19, 0, '微信', '黄磊', '13978901234', '元气', ['狗狗洗澡多少钱']],
        [1, 22, 40, '美团', '夜猫', '19900001006', '', ['你们晚上还开门吗']],

        [0, 2, 10, '微信', '夜班客户', '19900001004', '', ['我家猫今天吐了一次，精神还行']],
        [2, 10, 10, '抖音', '周周', '19900001001', '', ['我家猫一直咳嗽，像卡了东西']],
        [2, 15, 20, '微信', '吴迪', '19900001002', '', ['猫耳朵特别臭，一直甩头']],
        [2, 18, 30, '转介绍', '刘洋', '13934567890', '年兽', ['五岁柴犬，一直挠耳朵，昨天开始的，精神正常，食欲正常']],

        [0, 1, 20, '微信', '急症夜猫', '19900001007', '', ['猫咪误食了半板老鼠药怎么办']],
        [0, 3, 5, '电话', '夜班客户', '19900001005', '', ['我家狗拉稀两天了，精神很差不吃东西']],
        [3, 9, 30, '到店', '张伟', '13801234567', '泡芙', ['猫最近喝水特别多，瘦了']],
        [3, 11, 0, '电话', '王芳', '13823456789', '小鹿', ['猫三联多少钱']],
        [3, 13, 30, '抖音', '匿名客户', '19900001008', '', ['狗狗洗完澡一直抓痒']],
        [3, 20, 15, '微信', '陈静', '13845678901', '巴扎黑', ['你们那边能刷卡吗']],

        [4, 10, 0, '微信', '夜班客户', '19900001009', '', ['我家猫咪今天吐了两次，一直趴着']],
        [4, 11, 40, '电话', '李娜', '13912345678', '银耳', ['我家猫拉稀', '昨天开始的，精神正常，食欲正常']],
        [4, 17, 0, '美团', '周周', '19900001001', '', ['你们周末开门吗']],
        [5, 13, 40, '抖音', '匿名客户', '19900001008', '', ['狗狗洗完澡一直抓痒', '今天刚洗完澡开始的，精神和吃饭都正常']],
        [5, 19, 10, '微信', '赵敏', '13867890123', '布丁', ['狗狗走路一瘸一拐', '三天前开始的，精神还行，食欲还行']],
        [6, 8, 30, '电话', '张伟', '13801234567', '煤球', ['你们几点开门']],
        [6, 16, 0, '微信', '匿名客户', '19900001010', '', ['医院地址在哪']]
    ];

    let n = 0;
    for (const sc of scenarios) {
        const [daysAgo, hh, mm, channel, name, phone, pet, msgs] = sc;
        const at = atDaysAgo(daysAgo, hh, mm);
        let detail;
        try {
            detail = await consult.createThread({
                channel, contact_name: name, phone, pet_name: pet, message: msgs[0]
            }, { at });
            for (let i = 1; i < msgs.length; i++) {
                detail = await consult.appendCustomerMessage(detail.thread.id, msgs[i], {
                    at: new Date(at.getTime() + i * 4 * 60000)
                });
            }
            n++;
        } catch (e) {
            console.error(`[seed] 会话失败（${name} ${msgs[0]}）：${e.message}`);
        }
    }
    console.log(`[seed] 咨询会话 ${n} 条`);
}

async function seedOrders() {
    const [[c]] = await db.query('SELECT COUNT(*) AS c FROM work_order');
    if (Number(c.c) > 0) return;

    // 工单：[daysAgo, hh, mm, 渠道, 外部单号, 主人, 手机, 宠物, 服务类型, 预约时间, 操作]
    const orders = [
        [0, 9, 0, '美团', 'MT20261217001', '张伟', '13801234567', '煤球', '疫苗', futureStr(1, 10, 0), 'confirm'],
        [0, 9, 20, '抖音', 'DY20261217002', '李娜', '13912345678', '桃桃', '挂号', futureStr(0, 15, 0), 'confirm'],
        [0, 9, 35, '电话', `TEL-${Date.now()}-1`, '王芳', '13823456789', '土豆', '挂号', futureStr(0, 17, 30), 'confirm'],
        [0, 9, 50, '微信', `WX-${Date.now()}-2`, '刘洋', '13934567890', '桃桃', '体检', futureStr(1, 14, 0), 'confirm'],
        [0, 10, 10, '美团', 'MT20261217003', '杨帆', '13956789012', '奶糖', '手术', futureStr(2, 10, 0), 'confirm'],

        [1, 10, 0, '到店', `STORE-${Date.now()}-3`, '陈静', '13845678901', '芝麻', '美容', futureStr(-1, 15, 0), 'done'],
        [1, 11, 30, '抖音', 'DY20261216004', '赵敏', '13867890123', '布丁', '疫苗', futureStr(-1, 16, 0), 'done'],
        [1, 14, 20, '美团', 'MT20261216005', '黄磊', '13978901234', '元气', '挂号', futureStr(-1, 11, 0), 'noshow'],
        [1, 16, 0, '微信', `WX-${Date.now()}-4`, '李娜', '13912345678', '阿黄', '体检', futureStr(-1, 14, 0), 'noshow'],

        [2, 9, 40, '美团', 'MT20261215006', '张伟', '13801234567', '阿狸', '驱虫', futureStr(-2, 10, 0), 'done'],
        [2, 10, 30, '抖音', 'DY20261215007', '王芳', '13823456789', '乌龙', '挂号', futureStr(-2, 14, 0), 'noshow'],
        [2, 11, 10, '转介绍', `REF-${Date.now()}-5`, '陈静', '13845678901', '巴扎黑', '挂号', futureStr(-2, 16, 30), 'done'],
        [2, 13, 0, '微信', `WX-${Date.now()}-6`, '刘洋', '13934567890', '花卷', '疫苗', futureStr(-2, 18, 0), 'confirm'],

        [3, 10, 20, '到店', `STORE-${Date.now()}-7`, '张伟', '13801234567', '泡芙', '美容', futureStr(-3, 15, 0), 'done'],
        [3, 15, 0, '电话', `TEL-${Date.now()}-8`, '杨帆', '13956789012', '豆花', '挂号', futureStr(-3, 17, 0), 'done'],
        [3, 16, 10, '美团', 'MT20261214008', '黄磊', '13978901234', '咪咪', '挂号', futureStr(-3, 10, 0), 'noshow'],

        // 冲突：同一只宠物同一时段（煤球 12-18 10:30 与上面的 10:00 工单相差 30 分钟以内）
        [0, 11, 40, '微信', `WX-${Date.now()}-9`, '张伟', '13801234567', '煤球', '挂号', futureStr(1, 10, 30), 'none'],
        // 冲突：非营业时间
        [0, 12, 5, '抖音', 'DY20261217010', '李娜', '13912345678', '小满', '挂号', futureStr(1, 23, 30), 'none'],
        // 未匹配到档案的新客户
        [0, 12, 30, '电话', `TEL-${Date.now()}-10`, '新客户小周', '19900002222', '旺财', '挂号', futureStr(1, 11, 0), 'none'],
        // 待确认且未填预约时间
        [1, 18, 0, '微信', `WX-${Date.now()}-11`, '新客户小吴', '19900002223', '团子', '疫苗', '', 'none']
    ];

    let created = 0;
    for (const o of orders) {
        const [daysAgo, hh, mm, channel, ref, name, phone, pet, svc, time, act] = o;
        const at = atDaysAgo(daysAgo, hh, mm);
        try {
            const r = await workorder.createOrder({
                channel, channel_ref: ref, contact_name: name, phone, pet_name: pet,
                service_type: svc, appoint_time: time
            }, { at });
            if (r.skipped) continue;
            const id = r.order.id;
            created++;
            if (act === 'confirm' || act === 'done' || act === 'noshow') {
                await workorder.confirmOrder(id);
            }
            if (act === 'done') {
                await workorder.changeStatus(id, '已到院', {});
                await workorder.changeStatus(id, '就诊中', {});
                await workorder.changeStatus(id, '已完成', {});
            }
            if (act === 'noshow') {
                await workorder.changeStatus(id, '爽约', { no_show_reason: ['忘记预约时间', '临时改期', '忘记预约时间'][created % 3] });
            }
            // 把工单创建时间拨回种子设定的时间，便于驾驶舱按周期统计
            await db.query('UPDATE work_order SET created_at = ?, updated_at = ? WHERE id = ?',
                [consult.fmtLocal(at), consult.fmtLocal(at), id]);
        } catch (e) {
            console.error(`[seed] 工单失败（${name} ${pet}）：${e.message}`);
        }
    }
    console.log(`[seed] 预约工单 ${created} 条`);
}

async function seedIntake() {
    const [rows] = await db.query('SELECT * FROM intake_form');
    if (!rows.length) return;
    let filled = 0, flagged = 0, seen = 0;
    for (const f of rows) {
        if (f.completeness > 0 || f.flagged) continue;
        seen++;
        const m = seen % 5;
        if (m === 0) continue;   // 留一部分空白预检单，展示「待补全 0%」的待办
        let data;
        if (m === 1) {
            // 只填了一部分：完整度约 57%，缺精神食欲、持续时间、红旗项
            data = { vaccinated: '已打齐', travel: '否', vomiting: '无', diarrhea: '正常' };
        } else if (m === 2) {
            data = {
                vaccinated: '已打齐', dewormed: '已驱虫', travel: '否',
                vomiting: '多次', diarrhea: '拉稀', appetite: '较差',
                duration: '3 天以上', redflags: ['无'], notes: '在家精神不太好，家属比较担心'
            };
        } else if (m === 3) {
            data = {
                vaccinated: '未打齐', dewormed: '未驱虫', travel: '是', vomiting: '1 次', diarrhea: '带血',
                appetite: '不吃不喝', duration: '1–3 天', redflags: ['无'], notes: '近期去过宠物寄养店'
            };
        } else {
            data = {
                vaccinated: '已打齐', dewormed: '已驱虫', travel: '否', vomiting: '无', diarrhea: '正常',
                appetite: '正常', duration: '无不适', redflags: ['抽搐']
            };
        }
        try {
            const form = await intake.updateForm(f.id, data);
            filled++;
            if (form.flagged) flagged++;
        } catch (e) { /* 忽略单条 */ }
    }
    console.log(`[seed] 预检单 ${rows.length} 张（补全 ${filled} 张，红旗 ${flagged} 张，其余保留为待补全）`);
}

/**
 * 未命中知识库的问题日志：驾驶舱「未命中问题 Top」与 FAQ 补充建议的数据来源。
 * 真实环境由 consult.handleIncoming 在首次消息未命中任何规则时自动写入，这里补演示样本。
 */
async function seedMissedLogs() {
    const samples = [
        ['你们卖猫粮和狗粮吗？', 3],
        ['可以上门接送宠物吗？', 2],
        ['猫咪可以寄养一周吗？多少钱一天', 2],
        ['晚上十点以后还能做手术吗？', 1],
        ['能做宠物托运前的体检吗？', 1]
    ];
    let n = 0;
    for (let i = 0; i < samples.length; i++) {
        const [q, times] = samples[i];
        for (let k = 0; k < times; k++) {
            const at = atDaysAgo((i + k) % 5, 10 + (i * 2 + k) % 9, (i * 7 + k * 13) % 60);
            await db.query(
                `INSERT INTO ai_run_log
                    (thread_id, kind, rule_hit, rule_name, engine, model_calls, tokens, cost, latency_ms,
                     auto_sent, query_text, created_at)
                 VALUES (NULL, 'no_faq', 0, '未命中 FAQ', 'rule+slot', 0, 0, 0, 0, 0, ?, ?)`,
                [q, consult.fmtLocal(at)]);
            n++;
        }
    }
    console.log(`[seed] 未命中问题日志 ${n} 条`);
}

async function main() {
    if (force) {
        await db.query('DELETE FROM ai_run_log');
        await db.query('DELETE FROM consult_message');
        await db.query('DELETE FROM consult_thread');
        await db.query('DELETE FROM intake_form');
        await db.query('DELETE FROM work_order');
        await db.query('DELETE FROM faq_kb');
        console.log('[seed] 已清空工作台演示表（未动业务表）');
    }
    await seedSettings();
    await seedFaqs();
    await seedThreads();
    await seedMissedLogs();
    await seedOrders();
    await seedIntake();
    console.log('[seed] 完成');
    process.exit(0);
}

main().catch(e => {
    console.error('[seed] 失败：', e);
    process.exit(1);
});
