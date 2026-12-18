/**
 * 院内导诊的确定性与半确定性规则层。
 *
 * 设计原则（对应 B 端「规则保底、模型辅助」）：
 *   1. 急症红旗、投诉转人工、FAQ 命中、槽位抽取全部是确定性规则，
 *      0 次模型调用，延迟在毫秒级，结果可复盘；
 *   2. 追问只问缺少的槽位（宠物种类、持续时间、精神食欲），最多 4 轮；
 *   3. 急症先排除"以前发生过、现在已恢复"的历史描述，避免误拦。
 *
 * 该文件不访问数据库，可在设置页把规则说明直接展示给管理员。
 */

/* ----------------------------- 急症红旗 ----------------------------- */
const EMERGENCY_RULES = [
    {
        key: 'urinary',
        name: '尿闭 / 排尿困难',
        desc: '蹲猫砂盆很久尿不出、只滴尿，公猫尿闭属于致死急症',
        re: /尿不出|尿不出来|一点尿.{0,4}(没有|都尿不)|蹲.{0,8}(猫砂盆|厕所).{0,8}(好久|半天|很久|一直)|频繁蹲.{0,6}尿|只滴尿|闭尿/
    },
    {
        key: 'trauma',
        name: '车祸 / 严重外伤',
        desc: '被车撞、高处坠落、大出血等',
        re: /被车撞|车祸|车撞了|从.{0,6}(楼|窗户|阳台|高处).{0,4}(掉|摔|跳)下来|大出血|流很多血|血流不止/
    },
    {
        key: 'seizure',
        name: '抽搐 / 神经系统急症',
        desc: '突然抽搐、口吐白沫；会排除"以前抽搐过、现在已恢复"',
        re: /抽搐|抽风|口吐白沫|全身抽/,
        historyAware: true
    },
    {
        key: 'poison',
        name: '误食 / 中毒',
        desc: '误食老鼠药、巧克力、洋葱、葡萄、百合等',
        re: /误食|吃了.{0,8}(老鼠药|巧克力|洋葱|葡萄|百合|木糖醇|蟑螂药|农药|鼠药)|老鼠药|蟑螂药/
    },
    {
        key: 'breath',
        name: '呼吸困难 / 缺氧',
        desc: '张口喘、喘不上气、舌头或牙龈发紫发白',
        re: /张嘴喘|张嘴呼吸|喘不上气|喘不过气|呼吸困难|舌头.{0,4}(发紫|变紫|紫了)|牙龈.{0,4}(发紫|苍白)/
    },
    {
        key: 'puppy',
        name: '幼宠上吐下泻 / 站不起来',
        desc: '幼犬幼猫又吐又拉、脱水瘫软，警惕细小/猫瘟',
        re: /(幼犬|幼猫|奶狗|奶猫|小奶|两个月|2个月|三个月|3个月).{0,12}(又吐又拉|上吐下泻)|又吐又拉.{0,12}(站不起来|没力气|瘫)|上吐下泻.{0,12}(站不起来|没力气|瘫)/
    }
];

// 历史描述 + 已恢复：避免把"以前抽搐过现在正常"误判成急症
const HISTORY_RE = /(之前|以前|前几天|上次|曾经|以前|上周|上个月|前阵子|小时候|去年)/;
const RECOVERED_RE = /(现在|目前|如今|已经).{0,8}(正常|挺好|还好|没事|好了|恢复|能吃能喝|活蹦乱跳)|现在挺好/;

function detectEmergency(text) {
    const t = String(text || '');
    for (const r of EMERGENCY_RULES) {
        if (!r.re.test(t)) continue;
        if (r.historyAware && HISTORY_RE.test(t) && RECOVERED_RE.test(t)) continue;
        return { hit: true, key: r.key, name: r.name };
    }
    return { hit: false };
}

/* ----------------------------- 转人工 ----------------------------- */
const HANDOFF_RE = /投诉|退款|退费|举报|曝光|维权|起诉|12315|消费者协会|找你们(领导|院长|负责人|经理)|招聘|招.{0,2}(医生|前台|护士)|投简历|应聘|面试|加盟|代理|合作|商务|广告/;

function detectHandoff(text) {
    const m = HANDOFF_RE.exec(String(text || ''));
    return m ? { hit: true, keyword: m[0] } : { hit: false };
}

/* ----------------------------- 槽位抽取 ----------------------------- */
const SLOT_QUESTIONS = {
    pet: '请问是猫咪还是狗狗？大概多大了？',
    duration: '症状大概持续多久了？是今天刚开始，还是已经好几天了？',
    appetite: '它现在的精神和食欲怎么样？还能正常吃喝吗？'
};

const PET_RE = /(猫咪|猫|狗狗|狗|犬|兔|仓鼠|英短|美短|橘猫|狸花|缅因|布偶|暹罗|加菲|银渐层|蓝猫|金毛|泰迪|柯基|比熊|边牧|拉布拉多|博美|哈士奇|德牧|萨摩耶?|雪纳瑞|吉娃娃|田园犬|串串)/;
const AGE_RE = /(\d+(?:\.\d+)?|[一二两三四五六七八九十半]+)\s*(岁|个月|月大|月龄)|幼犬|幼猫|奶狗|奶猫/;
const DURATION_RE = /(\d+|[一二两三四五六七八九十半几]+)\s*(天|日|个小时|小时|周|星期|个月)|今天|昨天|昨晚|前天|刚才|刚刚|早上|今晚|夜里|一直|最近|这几天|两天|三天/;
const APPETITE_RE = /精神(?:还|挺|很|特别|有点|比较)?(?:好|不错|可以|正常|差|不好|很差|一般|还行)|精神.{0,4}(?:正常|还行|挺好|不错|好)|食欲(?:还|挺|很|有点)?(?:好|不错|正常|差|不好|一般|还行)|食欲.{0,4}(?:正常|还行|挺好|不错)|能吃|不吃|不喝|不吃不喝|不吃东西|吃饭|吃喝|进食/;
const SYMPTOM_RE = /吐|呕吐|呕|拉稀|腹泻|拉肚子|软便|便血|血便|咳嗽|咳|打喷嚏|流鼻涕|喘|抽搐|尿不出|尿频|尿血|尿|瘸|拐|不敢着地|骨折|外伤|伤口|掉毛|痒|挠|抓|红疹|疹|耳朵|臭|甩头|眼睛|流泪|眼屎|牙|口臭|流口水|瘦|喝水多|肚子大|肿块|舔|毛球|发烧|发热|不吃|不喝|站不起来|没精神|没力气|卡了/;

// 信息已经足够明确（带血、不敢着地、不吃东西等），不必再等食欲槽位
const SEVERE_RE = /带血|血便|便血|不吃|不喝|精神(?:很|特别)?差|精神不好|站不起来|瘫|不敢着地|骨折|一直趴着|一天.{0,4}次|四五次|三次|好几次|频繁|幼犬|幼猫|奶狗|抽搐|外伤|伤口|尿闭|瘸|跛/;

function extractSlots(text, prev) {
    const t = String(text || '');
    const base = { pet: '', age: '', duration: '', appetite: '', symptom: '', severe: false, ...(prev || {}) };
    if (!base.pet) {
        const m = PET_RE.exec(t);
        if (m) base.pet = m[0];
    }
    if (!base.age) {
        const m = AGE_RE.exec(t);
        if (m) base.age = m[0];
    }
    if (!base.duration) {
        const m = DURATION_RE.exec(t);
        if (m) base.duration = m[0];
    }
    if (!base.appetite) {
        const m = APPETITE_RE.exec(t);
        if (m) base.appetite = m[0];
    }
    if (!base.symptom) {
        const m = SYMPTOM_RE.exec(t);
        if (m) base.symptom = m[0];
    }
    if (SEVERE_RE.test(t)) base.severe = true;
    return base;
}

function mergedText(slots, latest) {
    const s = slots || {};
    return [s.pet, s.age, s.duration, s.appetite, s.symptom, latest || ''].join(' ');
}

/** 还缺哪些槽位；信息足够明确时食欲槽位可免 */
function missingSlots(slots, latestText) {
    const s = slots || {};
    const miss = [];
    if (!s.pet) miss.push('pet');
    if (!s.symptom) miss.push('symptom');
    if (!s.duration) miss.push('duration');
    const severe = s.severe || SEVERE_RE.test(String(latestText || ''));
    if (!s.appetite && !severe) miss.push('appetite');
    // symptom 缺失时由员工/规则判断，不单独追问"哪里不舒服"
    return miss.filter(k => k !== 'symptom');
}

/* ----------------------------- 科室与优先级 ----------------------------- */
const DEPT_RULES = [
    { dept: '眼科',     re: /眼睛|眼屎|流泪|红眼|睁不开|角膜|眼睑|眼/ },
    { dept: '口腔科',   re: /牙|口臭|流涎|流口水|牙龈|口腔|牙结石/ },
    { dept: '皮肤科',   re: /皮肤|红疹|疹|掉毛|瘙痒|痒|挠|抓痒|猫癣|螨虫|耳朵|耳道|甩头|舔.{0,3}爪|舔秃/ },
    { dept: '外科',     re: /骨折|外伤|伤口|跛|一瘸一拐|不敢着地|腿|瘸|拐|绝育|肿块|疝|从.{0,6}(掉|摔|跳)下来/ },
    { dept: '猫科',     re: /猫瘟|猫鼻支|传腹|应激/ },
    { dept: '内科',     re: /吐|呕|拉稀|腹泻|软便|便血|血便|咳嗽|咳|打喷嚏|流鼻涕|呼吸|喘|不吃|食欲|精神|发烧|发热|喝水多|瘦|尿|肾|黄疸|肚子大|消化|毛球|卡了/ }
];

function suggestService(text) {
    const t = String(text || '');
    if (/疫苗|免疫|三联|狂犬/.test(t)) return '疫苗';
    if (/驱虫/.test(t)) return '驱虫';
    if (/洗澡|美容|剪毛|剃毛|洗护/.test(t)) return '美容';
    if (/绝育|手术|割/.test(t)) return '手术';
    if (/体检|检查/.test(t)) return '体检';
    return '挂号';
}

const SERVICE_DEPT = {
    '疫苗': '预防保健',
    '驱虫': '预防保健',
    '美容': '美容洗护',
    '手术': '外科',
    '体检': '体检中心'
};

function suggestDept(text, serviceType) {
    const t = String(text || '');
    const svc = serviceType || suggestService(t);
    // 明确的科室信号优先，纯价格/流程类问题落到对应服务
    for (const r of DEPT_RULES) {
        if (r.re.test(t)) return r.dept;
    }
    return SERVICE_DEPT[svc] || '内科';
}

const DEPT_SPECIALTY = {
    '内科': '内科',
    '外科': '外科',
    '皮肤科': '皮肤',
    '眼科': '眼科',
    '口腔科': '口腔',
    '猫科': '猫科',
    '急诊': '急诊',
    '预防保健': '内科',
    '美容洗护': '',
    '体检中心': '影像'
};

const PRIORITY_LABEL = { P0: '急症·立即到院', P1: '优先处理', P2: '普通', P3: '低优先' };

function classifyPriority({ emergency, text, serviceType, dept }) {
    if (emergency) return 'P0';
    const t = String(text || '');
    const svc = serviceType || suggestService(t);
    if (svc === '美容' || svc === '疫苗' || svc === '驱虫' || svc === '体检') return 'P3';
    if (/吐血|便血|血便|尿血|不吃不喝|精神(?:很|特别)?差|精神不好|站不起来|瘫|幼犬|幼猫|奶狗|发烧|高烧|一直趴着|一天.{0,4}次|四五次|不止|频繁/.test(t)) return 'P1';
    if (dept === '急诊') return 'P1';
    return 'P2';
}

function priorityLabel(p) {
    return PRIORITY_LABEL[p] || p || '普通';
}

/* ----------------------------- 规则说明（设置页展示） ----------------------------- */
function describeRules() {
    return {
        emergency: EMERGENCY_RULES.map(r => ({ key: r.key, name: r.name, desc: r.desc })),
        handoff: {
            name: '投诉 / 招聘 / 商务合作转人工',
            desc: '命中投诉、退款、举报、招聘、加盟合作等关键词时，不自动作答，直接转人工并升级为优先处理'
        },
        slots: [
            { key: 'pet', label: '宠物种类 / 年龄', question: SLOT_QUESTIONS.pet },
            { key: 'duration', label: '症状持续时间', question: SLOT_QUESTIONS.duration },
            { key: 'appetite', label: '精神与食欲', question: SLOT_QUESTIONS.appetite }
        ],
        maxAskRounds: 4,
        priority: PRIORITY_LABEL
    };
}

module.exports = {
    EMERGENCY_RULES, HANDOFF_RE, SLOT_QUESTIONS, DEPT_RULES, DEPT_SPECIALTY, PRIORITY_LABEL,
    detectEmergency, detectHandoff, extractSlots, missingSlots, mergedText,
    suggestService, suggestDept, classifyPriority, priorityLabel, describeRules
};
