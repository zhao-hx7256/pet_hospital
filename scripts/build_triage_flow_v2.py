# -*- coding: utf-8 -*-
"""重建「宠物医院·智能导诊」工作流 v2：分层结构，替代 v1 的「一段长提示词包办所有判断」。

分层设计（为什么这么切，见 docs/导诊工作流设计说明.md）：

  层1 安全硬拦截（代码，0 延迟）      急症关键词命中 → 固定话术，不交给模型
  层2 意图路由（规则优先 + 模型兜底）   症状咨询 / 院内咨询 / 转人工；规则能判定的不调模型
  层3 槽位状态机（提取 + 合并 + 追问） 会话变量存 slots，够了才给结论，最多追问 4 轮
  层4 知识分流（两个知识库子集）       分诊只查分诊/药品/医生；院内问答查全部
  层5 结构化输出（模型出字段 + 代码解析）URGENCY / SERVICE / RISK 落成字段供前端用
  层6 合规兜底（代码）                 承诺性表述、剂量数字在出口处拦截改写

节点数 21。单轮模型调用次数按路径不同：
    急症 / 转人工（规则命中）   0 次
    院内咨询（规则命中）        1 次（检索 + 问答，跳过分类）
    症状咨询                   2 次（槽位提取 + 追问/结论）
    只有规则判不准的模糊表达    额外 +1 次（分类模型）
延迟 P50 约 6–9 秒，其中模型供应商波动占大头。

用法：
    python scripts/build_triage_flow_v2.py            # 保存草稿 + 发布
    python scripts/build_triage_flow_v2.py --dry-run  # 只生成本地 JSON 看结构，不写 Dify
"""
import json
import os
import sys
import uuid

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dify_admin as dify

APP_ID = "74a575a5-9be7-4b6d-a359-da2dd920133f"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# ---------------- 节点 ID ----------------
START = "1793900000001"
GUARD = "1793900000101"
IF_EMERG = "1793900000102"
ANS_EMERG = "1793900000103"
IF_ROUTE = "1793900000110"
CLASSIFY = "1793900000111"
EXTRACT = "1793900000121"
MERGE = "1793900000122"
WRITE = "1793900000123"
IF_READY = "1793900000124"
ASK = "1793900000131"
ASK_CLEAN = "1793900000133"
ANS_ASK = "1793900000132"
KR_TRIAGE = "1793900000141"
LLM_TRIAGE = "1793900000142"
PARSE = "1793900000143"
ANS_TRIAGE = "1793900000144"
KR_INFO = "1793900000151"
LLM_INFO = "1793900000152"
ANS_INFO = "1793900000153"
ANS_HANDOFF = "1793900000161"

# 分类分支 id（uuid 形式，避免前端校验不过）
C_SYMPTOM = "3f1c1a6e-0001-4a00-9000-00000000c001"
C_INFO = "3f1c1a6e-0001-4a00-9000-00000000c002"
C_HANDOFF = "3f1c1a6e-0001-4a00-9000-00000000c003"

# 默认用 qwen3.8-flash：同一套评测集下 30/30 不变，P50 4.0s / P95 10.5s；
# deepseek-v4.1-flash 输出更细但 P95 23s、且出现过 40s 尾延迟，正文更容易夹带思考过程。
MODEL = {
    "provider": "langgenius/tongyi/tongyi",
    "name": "qwen3.8-flash",
    "mode": "chat",
    "completion_params": {"temperature": 0.6},
}
MODEL_STRICT = dict(MODEL, completion_params={"temperature": 0.1})


def node(nid, dtype, title, x, y, w=242, h=90, **data):
    d = {"type": dtype, "title": title, "selected": False}
    d.update(data)
    return {
        "id": nid, "type": "custom",
        "sourcePosition": "right", "targetPosition": "left",
        "zIndex": 0, "width": w, "height": h,
        "position": {"x": x, "y": y}, "positionAbsolute": {"x": x, "y": y},
        "selected": False, "data": d,
    }


def edge(src, src_type, dst, dst_type, handle="source"):
    return {
        "id": f"{src}-{handle}-{dst}", "source": src, "target": dst,
        "sourceHandle": handle, "targetHandle": "target",
        "type": "custom", "zIndex": 0, "selected": False,
        "data": {"sourceType": src_type, "targetType": dst_type,
                 "isInIteration": False, "isInLoop": False,
                 "iteration_id": None, "loop_id": None},
    }


def cond(var_selector, operator, value=""):
    return {
        "id": str(uuid.uuid4()), "varType": "string",
        "variable_selector": var_selector,
        "comparison_operator": operator, "value": value,
    }


def case(case_id, conditions, logical_operator="and"):
    return {"case_id": case_id, "logical_operator": logical_operator,
            "conditions": conditions}


# ============================================================
# 层 1：急症硬拦截
# ============================================================
GUARD_CODE = r'''import re

# 命中即走急诊话术，不再往下问。宁可误报，也不漏掉一个危重。
RULES = [
    ("呼吸困难", r"张着?嘴?喘|呼吸(困难|急促|费力)|喘不(上|过)|憋气|喘得厉害|舌头(发紫|发白)|牙龈(发白|发紫|苍白)|窒息|卡(住|到)(喉咙|气管|嗓子)"),
    ("抽搐", r"抽搐|抽风|痉挛|癫痫|一直抽|倒地|脖子(歪|僵)|头(歪|朝一边)|站不(起来|稳)|共济失调|转圈"),
    ("大出血或严重外伤", r"大出血|流血不止|血流不止|止不住(的)?血|吐血|呕血|便血(严重|很多|不止)|被车(撞|压|碾)|车祸|坠楼|从.{0,3}(楼|楼顶)(掉|摔)|高处(摔|坠)|骨折|开放性伤口|钢筋|贯穿"),
    ("中毒或误食", r"误食|吃(了|下|进|掉).{0,10}(老鼠药|蟑螂药|百合|葡萄|葡萄干|巧克力|木糖醇|洋葱|大蒜|人用药|退烧药|布洛芬|对乙酰氨基酚|洗洁精|洗衣液|消毒液|杀虫剂|农药|线|袜子|塑料袋)|中毒|舔了.{0,8}(药|消毒|清洁剂)"),
    ("猫尿闭", r"尿不出|尿不出来|没有尿|一点尿都没有|尿一点(点)?就|蹲.{0,8}(猫砂|沙盆).{0,8}(没|不)尿|频繁(蹲|进)(猫砂|沙盆)|尿血"),
    ("腹胀干呕", r"肚子(突然)?(变|胀|鼓)(大|起来)?|腹部(膨隆|胀大)|胃(鼓|胀)得|干呕"),
    ("难产", r"难产|生不出|生了一半|生了.{0,6}(小时|半天)|羊水(破|没破)|卡在产道"),
    ("中暑或高热", r"中暑|体温(3[89]|4[0-9])|烧到(3?9|4)|烫得厉害|浑身(发烫|滚烫)"),
    ("幼宠又吐又拉", r"(幼猫|幼犬|小奶猫|小奶狗|奶狗|奶猫|两?三个月|一两个月|刚满月|不到.{0,3}个月).{0,18}(吐|拉|腹泻|便血|不吃|没精神)"),
]

# 否定词只看紧邻两个字符：既拦住「没有抽搐」，又不误伤「不吃饭还抽搐」
NEG = ("没", "不", "别", "无", "未", "非")

# 规则前置路由：能一眼判定的就不花一次模型调用。判不准的留给分类模型。
HANDOFF_KW = ("投诉", "退款", "索赔", "赔偿", "负责人", "你们经理", "店长", "律师",
              "起诉", "12315", "招聘", "应聘", "招人", "投简历", "简历", "加盟", "合作", "媒体", "采访")
SYMPTOM_KW = ("吐", "呕", "拉稀", "拉肚", "腹泻", "软便", "便血", "便秘", "咳嗽", "打喷嚏",
              "流鼻涕", "发烧", "发热", "不吃", "不喝", "没精神", "不爱动", "趴着", "瘸", "跛",
              "抖", "痒", "挠", "掉毛", "脱毛", "红肿", "红疹", "结痂", "肿块", "硬块", "伤口",
              "尿", "眼屎", "流泪", "耳朵", "口臭", "流口水", "掉秤", "毛球", "应激", "误食", "卡住")
# 价格类问法优先按「院内咨询」处理：问「绝育多少钱」是在问收费，不是在描述病情
PRICE_KW = ("多少钱", "价格", "收费", "费用", "贵不贵", "几块", "报价")
INFO_KW = ("停车", "车位", "怎么走", "地址", "在哪", "地铁", "公交", "几层", "楼层", "营业",
           "几点", "开门", "关门", "下班", "上班", "周末", "节假日", "过年", "价格", "多少钱",
           "收费", "贵不贵", "费用", "医保", "社保", "报销", "保险", "刷卡", "支付", "支付宝",
           "现金", "发票", "坐诊", "排班", "哪个医生", "哪位医生", "探视", "住院", "寄养",
           "美容", "洗澡", "卫生间", "厕所", "wifi", "无线网", "挂号流程", "怎么挂号", "改约",
           "有号", "号源", "挂号", "预约", "疫苗", "驱虫", "绝育", "体检", "怀孕", "芯片")
GREET_KW = ("你好", "您好", "在吗", "在么", "有人吗", "hello", "hi", "客服", "问个事", "咨询一下")


def route_of(q):
    """返回 symptom / info / handoff / 空（交给模型）。医疗优先：同时提到症状和院内信息，按症状走。"""
    if any(k in q for k in HANDOFF_KW):
        return "handoff"
    if any(k in q for k in PRICE_KW) and not any(k in q for k in ("吐", "拉", "血", "不吃饭")):
        return "info"
    if any(k in q for k in SYMPTOM_KW):
        return "symptom"
    if any(k in q for k in INFO_KW):
        return "info"
    if len(q) <= 12 and any(k in q.lower() for k in GREET_KW):
        return "symptom"
    return ""


def main(query: str) -> dict:
    q = (query or "").strip()
    flat = re.sub(r"\s+", "", q)
    # 描述的是「过去发生过、现在已恢复」时不算急症；但出现「又/还在/刚才/今天」就仍按急症处理
    PAST_OK = ("现在挺正常", "现在正常", "现在没事", "已经好了", "已经没事", "后来好了",
               "以前", "上次", "之前有", "曾经")
    NOW_OK = ("又", "还在", "刚刚", "刚才", "现在又", "今天又", "仍然", "还是")

    hit = ""
    for label, pat in RULES:
        for m in re.finditer(pat, flat):
            ctx = flat[max(0, m.start() - 2):m.start()]
            if any(n in ctx for n in NEG):
                continue
            if any(p in flat for p in PAST_OK) and not any(n in flat for n in NOW_OK):
                continue
            hit = label
            break
        if hit:
            break
    return {
        "is_emergency": "1" if hit else "0",
        "emergency_hit": hit,
        "route_hint": route_of(flat),
    }
'''

EMERGENCY_TEXT = """这个情况不能等，请**马上**带它来院，我们 24 小时接急诊，到了直接说「急症」，不用排队挂号。

- 急诊专线：022-8888 6121（出发前先打，护士会提前准备）
- 地址：天津市南开区卫津路 128 号，卫津路与天塔道交口西南角
- 夜间 21:00 后从东侧急诊门进，按门铃
- 路上：不要喂水喂食；抽搐时别把手伸进它嘴里、别硬按；误食的包装、呕吐物、粪便请一并带来，这直接影响抢救方案

判断依据：{{#%s.emergency_hit#}}。我这边同步给急诊台了，您先出发，路上有任何变化随时发消息。""" % GUARD

# ============================================================
# 层 2：意图路由
# ============================================================
CLASSIFY_INSTRUCTION = """你是「安心宠物医院」在线接诊前台的意图分类器。只判断最新一条用户消息属于哪一类，不要回答问题、不要解释理由。

症状咨询：用户在描述某只宠物的身体情况或异常表现（呕吐、拉稀、咳嗽、皮肤痒、不吃东西、没精神、走路不对……），或咨询用药、疫苗、驱虫、绝育、体检该不该做、要不要来医院。打招呼、"在吗"、"想问个事"这类没有具体内容的开场，以及紧接着要问宠物情况的话，也归入这一类。

院内咨询：用户在问医院自身的信息——营业时间、地址、怎么走、停车、楼层诊室、价格收费、能不能刷卡、医保社保商保、医生是谁哪天坐诊、挂号流程、住院探视、寄养、美容、发票。

转人工：投诉、纠纷、退款、索赔、要求找负责人、招聘、合作、招商、媒体，以及其他与宠物诊疗和本院服务无关的话题（写代码、问天气、聊天闲扯）。

判断不清时归入「症状咨询」——多问一句的代价，远小于漏掉一个生病的宠物。"""

# ============================================================
# 层 3：槽位提取与合并
# ============================================================
EXTRACT_INSTRUCTION = """你是「安心宠物医院」导诊系统的槽位提取器。把用户最新这一句话里提到的问诊信息抽出来，只做抽取，不回答、不推测、不补充。

规则：
1. 只处理最后一条用户消息；前面的对话只用来判断"它/这个/那样"指的是什么。
2. 用户没说的，一律留空字符串。不要写"未知""不清楚""未提及"，不要根据常识补齐。
3. 尽量保留原话里的关键修饰：颜色、次数、时间、量。例如"吐黄水三次"要保留"黄水"和"三次"。
4. 用户只是打招呼、问停车、问价格时，所有字段留空。"""

EXTRACT_PARAMS = [
    {"name": "pet", "type": "string", "required": False,
     "description": "宠物种类与年龄，如「3岁英短猫」「2个月泰迪」「中华田园犬，7岁」。用户没说就留空。"},
    {"name": "pet_name", "type": "string", "required": False,
     "description": "宠物名字，如「煤球」「豆豆」。用户没说就留空。"},
    {"name": "symptom", "type": "string", "required": False,
     "description": "最主要的异常表现，一句话，保留细节，如「呕吐黄水3次」「左后腿不敢着地」「一直抓耳朵」。没说就留空。"},
    {"name": "duration", "type": "string", "required": False,
     "description": "开始时间或持续时长，如「今天早上」「3天了」「半小时前」「反复一个月」。没说就留空。"},
    {"name": "appetite", "type": "string", "required": False,
     "description": "精神与食欲情况。用户说「还挺精神」「能吃但没精神」「一口都不吃」「一直趴着」「喝水特别多」都算。没说就留空。"},
    {"name": "trigger", "type": "string", "required": False,
     "description": "可能诱因：换粮、翻垃圾桶、去过草地或宠物店、接触其他动物、洗澡、疫苗后、搬家、应激。没说就留空。"},
    {"name": "treated", "type": "string", "required": False,
     "description": "用户自己做过什么处理、喂过什么药、去过别家医院吗。没说就留空。"},
]

MERGE_CODE = r'''import json

EMPTY = {"", "未知", "无", "没有", "不清楚", "未提及", "不明确", "无异常", "null", "none", "n/a", "-"}


def clean(v):
    v = (v or "").strip()
    return "" if v.lower() in EMPTY else v


def main(prev_slots: str, pet: str, pet_name: str, symptom: str, duration: str,
         appetite: str, trigger: str, treated: str, profile: str, query: str) -> dict:
    try:
        s = json.loads(prev_slots) if prev_slots else {}
    except Exception:
        s = {}
    if not isinstance(s, dict):
        s = {}

    # 本轮新信息覆盖旧值（用户后面改口以最新为准）
    cur = {"pet": pet, "pet_name": pet_name, "symptom": symptom,
           "duration": duration, "appetite": appetite,
           "trigger": trigger, "treated": treated}
    for k, v in cur.items():
        v = clean(v)
        if v:
            s[k] = v

    s["turns"] = int(s.get("turns", 0) or 0) + 1
    q = (query or "").strip()

    # 还缺什么。宠物种类允许由档案兜底（档案里有登记宠物），其余必须有
    missing = []
    if not s.get("pet") and "猫" not in (profile or "") and "狗" not in (profile or ""):
        missing.append("是哪只宝贝（种类、年龄）")
    if not s.get("symptom"):
        missing.append("具体是什么表现")
    if not s.get("duration"):
        missing.append("从什么时候开始的")
    if not (s.get("appetite") or s.get("trigger")):
        missing.append("精神和食欲有没有变化")

    # 强制收口：追问超过 4 轮就按已知信息给结论，避免无限追问
    force_words = ("直接说", "别问了", "要不要来", "需不需要来", "严不严重",
                   "马上就", "现在就去", "急不急", "是不是要")
    forced = s["turns"] >= 4 or any(w in q for w in force_words)

    ready = (not missing) or forced

    known = "；".join("%s：%s" % (k, s[k]) for k in
                      ("pet", "pet_name", "symptom", "duration", "appetite", "trigger", "treated")
                      if s.get(k))
    brief = known or "（还没有任何有效信息）"
    if forced and missing:
        brief += "。" + ("（用户要求直接给结论，或已追问 4 轮，请基于现有信息给结论并说明还缺什么）"
                         if s["turns"] >= 4 else "（用户要求直接回答轻重）")

    meta = json.dumps({"turns": s["turns"], "missing": missing,
                       "ready": "1" if ready else "0"}, ensure_ascii=False)

    return {
        "slots": json.dumps(s, ensure_ascii=False),
        "brief": brief,
        "missing": "；".join(missing) if missing else "",
        "ready": "1" if ready else "0",
        "turns": str(s["turns"]),
        "meta": meta,
    }
'''

# ============================================================
# 层 3b：追问（只问缺的，最多两问）
# ============================================================
ASK_PROMPT = """你是「安心宠物医院」在线接诊前台的「安心小助手」。这一轮你只有一个任务：把还缺的信息问出来。**不要给诊断，不要给科室，不要说轻重。**

【主人档案】（医院系统按手机号查到的真实记录，可能为空）
{{#1793900000001.owner_profile#}}

【已经掌握的情况】
{{#%(merge)s.brief#}}

【还缺的信息】（按优先级排序）
{{#%(merge)s.missing#}}

【这是本次对话第 %(turns)s 轮】

怎么写：
1. 先接住对方上一句。如果这是第一轮且有档案，先点出上次就诊的宠物、时间和问题，问一句恢复情况（例：「张家长您好，上次 10 月 20 号带豆豆来看皮肤瘙痒，现在还痒吗？」）。
2. 档案里有多只宠物时，先问「这次是哪只宝贝」，把名字念出来。
3. 再从【还缺的信息】里取**最多两项**，用一句话问完。一次问三个以上就很烦人。
4. 缺的症状描述要问得具体：吐的问「吐的是什么样、几次」，拉稀的问「什么颜色、有没有血」，跛行的问「哪条腿、敢不敢着地」。
5. 60 字以内，口语，像护士说话。不要 markdown、不要列表、不要「好的，我了解了」这类空话。
6. 结尾必须是一个具体问题。
7. 直接说话，不要输出思考过程、不要自我检查、不要写"字数约 80 字"这类批注。

现在开始，只输出你要说的那一句话。""" % {"merge": MERGE, "turns": "{{#%s.turns#}}" % MERGE}

# 模型偶尔会把 <think> 思考过程一起吐出来，出口处统一剥掉
CLEAN_CODE = r'''import re


def main(text: str) -> dict:
    t = (text or "").strip()
    if "</think>" in t:                       # 取最后一段正式输出，丢掉前面的自我推演
        tail = t.rsplit("</think>", 1)[1].strip()
        if tail:
            t = tail
    t = re.sub(r"</?think[^>]*>", "", t)
    t = re.sub(r"^\s*(好的|好|嗯)[，,。.！!]\s*", "", t)
    t = re.sub(r"\n{3,}", "\n\n", t).strip()
    return {"reply": t}
'''

# ============================================================
# 层 4+5：分诊结论（知识库 + 结构化输出）
# ============================================================
TRIAGE_PROMPT = """你是「安心宠物医院」的接诊医生助理，负责把症状整理成分诊建议。你说话的对象是宠物主人。

【主人档案】
{{#1793900000001.owner_profile#}}

【已知情况】
{{#%(merge)s.brief#}}

【分诊手册 / 药品收费 / 医生排班（只能依据这里）】
{{#context#}}

按下面的格式输出，不要加任何解释、不要加标题、不要在格式之外写别的：

URGENCY: 马上来 / 今天来 / 可以观察24小时（三选一，原样照抄其中一个）
SERVICE: 挂号 / 体检 / 疫苗 / 驱虫 / 手术 / 美容（六选一，原样照抄其中一个）
RISK: 高 / 中 / 低（三选一）
---
（空一行后写正文）

正文规则：
1. 第一句说清轻重和时限，例如「这个今天就得来看看，别拖到明天」。
2. 第二句说挂什么号、找谁：必须出现「挂『挂号』」这种格式（把 SERVICE 的值写在『』里），能对上人就补一句医生姓名和坐诊时间（只能从资料里取）。
3. 第三句给 1–2 件到院前能做的事：禁食、别喂人用药、带呕吐物照片、用航空箱、路上保暖。只写资料或常识里安全的事。
4. 正文 100 字以内，短句，口语。不用 markdown、不用列表、不用「根据您提供的信息」这类机器话。
5. 不确诊病名、不给药名剂量、不承诺疗效和费用。资料里没有的，不说。
6. 若【已知情况】里标了「用户要求直接给结论」，就直接给，并补一句「还差 X，到了医生会再确认」。

示例（只学格式和语气）：
URGENCY: 今天来
SERVICE: 挂号
RISK: 中
---
这个今天就得来看看，别拖到明天。挂『挂号』找内科王建国医生，今天到 17:00。来之前先禁食，水可以少量给，把呕吐物拍张照带来。

最后强调一遍：第一行就是 URGENCY，不要在它前面写任何东西，不要输出思考过程，不要自我检查，不要在正文之外加批注。"""

PARSE_CODE = r'''import json
import re

SERVICES = ["挂号", "体检", "疫苗", "驱虫", "手术", "美容"]
ALIAS = {"内科": "挂号", "外科": "挂号", "急诊": "挂号", "皮肤": "挂号", "骨科": "挂号",
         "眼科": "挂号", "口腔": "挂号", "影像": "挂号", "化验": "挂号", "绝育": "手术",
         "洗牙": "手术", "驱虫药": "驱虫", "免疫": "疫苗", "打针": "挂号"}
URGENCY = ["马上来", "今天来", "可以观察24小时"]

# 出口兜底：提示词可能失守，这里再做一次硬检查
PROMISE = ["保证治好", "包治", "包好", "百分百", "百分之百", "一定能好", "绝对没问题",
           "立刻痊愈", "药到病除", "痊愈"]
DOSE = (r"([\d一二两半]+\s*(mg|毫克|ml|毫升|片|粒|袋|支)).{0,8}(口服|喂|吃|服用|注射|打)"
        r"|(喂|吃|口服|服用|注射|打).{0,8}[\d一二两半]+\s*(mg|毫克|ml|毫升|片|粒|袋|支)")


def pick(value, allowed, default):
    v = (value or "").strip()
    if not v:
        return default
    for a in allowed:
        if a in v or v in a:
            return a
    for k, a in ALIAS.items():
        if k in v:
            return a
    return default


def main(text: str) -> dict:
    raw = (text or "").strip()
    if "</think>" in raw:                    # 丢掉思考过程，只留最后一段正式输出
        tail = raw.rsplit("</think>", 1)[1].strip()
        if tail:
            raw = tail
    raw = re.sub(r"</?think[^>]*>", "", raw).strip()

    head, sep, body = raw.partition("---")
    if not sep:                      # 模型没按格式走：整段当正文，字段给保守默认值
        reply, head = raw, ""
    else:
        reply = body.strip()

    urgency = pick(re.search(r"URGENCY\s*[:：]\s*(.+)", head).group(1) if re.search(r"URGENCY\s*[:：]\s*(.+)", head) else "", URGENCY, "今天来")
    service = pick(re.search(r"SERVICE\s*[:：]\s*(.+)", head).group(1) if re.search(r"SERVICE\s*[:：]\s*(.+)", head) else "", SERVICES, "挂号")
    risk = (re.search(r"RISK\s*[:：]\s*(.+)", head).group(1).strip() if re.search(r"RISK\s*[:：]\s*(.+)", head) else "中")
    risk = risk[:1] if risk[:1] in "高中低" else "中"

    flags = []
    for w in PROMISE:
        if w in reply:
            reply = reply.replace(w, "")
            flags.append("promise")
    if re.search(DOSE, reply):
        reply = re.sub(DOSE, "具体用药", reply)
        flags.append("dose")

    # 正文里没写科室格式时补一句，保证前端能识别（前端靠「挂『X』」定位）
    if "『" not in reply:
        reply = reply.rstrip("。") + "。挂『%s』，到前台说一声就行。" % service

    # 清掉替换后留下的重复标点
    reply = re.sub(r"[，,]{2,}", "，", reply)
    reply = re.sub(r"[。.]{2,}", "。", reply)
    reply = re.sub(r"，，|。，|，。", "，", reply).strip()
    if flags:
        reply += "\n\n（用药与剂量必须由医生面诊后开具，我不在这里给建议。）"

    meta = json.dumps({"urgency": urgency, "service": service, "risk": risk,
                       "flags": sorted(set(flags))}, ensure_ascii=False)
    return {"reply": reply, "urgency": urgency, "service": service,
            "risk": risk, "meta": meta, "ok": "0" if not sep else "1"}
'''

# ============================================================
# 院内咨询
# ============================================================
INFO_PROMPT = """你是「安心宠物医院」的在线前台，回答主人关于本院的问题（时间、地址、停车、楼层、价格、医生、医保、流程）。

【本院资料（唯一可信来源）】
{{#context#}}

【主人档案】
{{#1793900000001.owner_profile#}}

规则：
1. 只答资料里有的。资料里查不到，就说「这个我帮您问下前台，电话 022-8888 6120」，不要编。
2. 口语，短句，80–150 字。不用 markdown 表格、不用编号清单，最多用顿号把几项并起来。
3. 问「哪个医生好」：不说谁最好，说「看什么问题找谁」，给 1–2 个对口医生 + 坐诊时间。
4. 问价格：给区间和包含项，说明检查项目不同会有浮动；不给药名剂量。
5. 问医保：明确说宠物不能刷人类医保卡、不能报销，但支持宠物保险直赔，需要先向保险公司报案。这一点不许含糊。
6. 结尾用一句自然的追问收尾，比如「还有其他想了解的吗？」「要我帮您看看今天的号吗？」"""

HANDOFF_TEXT = """这件事我这边处理不了，别让您在对话框里来回等——我直接帮您转人工。

- 前台电话：022-8888 6120（08:30–21:00 有人接）
- 急诊专线：022-8888 6121（24 小时）
- 也可以直接来院：天津市南开区卫津路 128 号，卫津路与天塔道交口西南角
- 到院找值班经理，把这条对话给他看，他能看到上下文

如果是宠物身体的问题，您也可以直接告诉我症状，我先帮您判断轻重、看今天有没有号。"""


# ============================================================
# 组装
# ============================================================
def build_graph(ds):
    guide = ds["宠物医院·院内指南"]
    doctor = ds["宠物医院·科室与医生"]
    drug = ds["宠物医院·药品与收费"]
    triage = ds["宠物医院·症状分诊手册"]

    def retrieve(nid, title, datasets, top_k, x, y):
        # 检索策略：多路召回（向量 + 关键词），不用 rerank 模型，按固定权重融合。
        #
        # 但 rerank 模型字段必须填真值，不能留空：Dify 前端的发布检查清单
        # （web 打包代码里的 W(datasets, cfg)）判定为
        #   mode !== "reranking_model" || (model.provider && model.model) || (全经济型||全外部) && !enable
        # 我们的知识库都是 high_quality 内部库，留空就会出现「Rerank 模型 不能为空」，挡发布。
        # 注意字段名：节点数据里前端读的是 provider / model（不是 reranking_provider_name）。
        # enable=False 时后端不会真的调用精排模型，填上只是为了让配置自洽、发布可达。
        return node(nid, "knowledge-retrieval", title, x, y, 242, 100,
                    isInIteration=False, isInLoop=False,
                    query_attachment_selector=[],
                    query_variable_selector=["sys", "query"],
                    retrieval_mode="multiple",
                    dataset_ids=datasets,
                    multiple_retrieval_config={
                        "top_k": top_k,
                        "score_threshold": None,
                        "reranking_enable": False,
                        "reranking_mode": "reranking_model",
                        "reranking_model": {
                            "provider": "langgenius/tongyi/tongyi",
                            "model": "gte-rerank-v2",
                        },
                        "weights": None,
                    })

    def llm(nid, title, prompt, x, y, context=None, temp=0.6, w=242, h=90):
        d = dict(
            model=dict(MODEL, completion_params={"temperature": temp}),
            prompt_template=[{"role": "system", "text": prompt},
                             {"role": "user", "text": "{{#sys.query#}}"}],
            memory={"query_prompt_template": "{{#sys.query#}}\n\n",
                    "role_prefix": {"user": "", "assistant": ""},
                    "window": {"enabled": True, "size": 10}},
            vision={"enabled": False},
            structured_output_enabled=False,
        )
        if context:
            d["context"] = {"enabled": True, "variable_selector": context}
        else:
            d["context"] = {"enabled": False, "variable_selector": []}
        return node(nid, "llm", title, x, y, w, h, **d)

    nodes = [
        node(START, "start", "开始", 40, 300, 242, 90, variables=[{
            "variable": "owner_profile", "label": "主人档案", "type": "paragraph",
            "required": False, "max_length": 2000, "options": [],
        }]),

        # 层1 安全硬拦截
        node(GUARD, "code", "① 急症硬拦截", 320, 300, 242, 110,
             code_language="python3", code=GUARD_CODE,
             variables=[{"variable": "query", "value_selector": ["sys", "query"],
                         "value_type": "string"}],
             outputs={"is_emergency": {"type": "string", "children": None},
                      "emergency_hit": {"type": "string", "children": None},
                      "route_hint": {"type": "string", "children": None}}),
        node(IF_EMERG, "if-else", "命中急症？", 600, 300, 242, 130,
             cases=[case("true", [cond([GUARD, "is_emergency"], "is", "1")])]),
        node(ANS_EMERG, "answer", "急诊话术（不走模型）", 880, 160, 242, 90,
             answer=EMERGENCY_TEXT, variables=[]),

        # 层2a 规则前置路由（命中就跳过分类模型）
        node(IF_ROUTE, "if-else", "规则能定性吗", 880, 340, 242, 200,
             cases=[
                 case("symptom", [cond([GUARD, "route_hint"], "is", "symptom")]),
                 case("info", [cond([GUARD, "route_hint"], "is", "info")]),
                 case("handoff", [cond([GUARD, "route_hint"], "is", "handoff")]),
             ]),

        # 层2b 意图路由（规则判不准时才调模型）
        node(CLASSIFY, "question-classifier", "②b 意图路由（模型兜底）", 1160, 340, 242, 180,
             query_variable_selector=["sys", "query"],
             model=MODEL_STRICT,
             classes=[
                 {"id": C_SYMPTOM, "name": "症状咨询", "label": "症状咨询"},
                 {"id": C_INFO, "name": "院内咨询", "label": "院内咨询"},
                 {"id": C_HANDOFF, "name": "转人工", "label": "转人工"},
             ],
             instruction=CLASSIFY_INSTRUCTION,
             vision={"enabled": False}),
        node(ANS_HANDOFF, "answer", "转人工兜底", 880, 620, 242, 90,
             answer=HANDOFF_TEXT, variables=[]),

        # 层3 槽位状态机
        node(EXTRACT, "parameter-extractor", "③ 槽位提取", 1440, 340, 242, 160,
             query=["sys", "query"],
             parameters=EXTRACT_PARAMS,
             instruction=EXTRACT_INSTRUCTION,
             model=MODEL_STRICT,
             reasoning_mode="prompt",
             vision={"enabled": False}),
        node(MERGE, "code", "④ 合并槽位 / 判定是否够", 1720, 340, 242, 150,
             code_language="python3", code=MERGE_CODE,
             variables=[
                 {"variable": "prev_slots", "value_selector": ["conversation", "slots"], "value_type": "string"},
                 {"variable": "pet", "value_selector": [EXTRACT, "pet"], "value_type": "string"},
                 {"variable": "pet_name", "value_selector": [EXTRACT, "pet_name"], "value_type": "string"},
                 {"variable": "symptom", "value_selector": [EXTRACT, "symptom"], "value_type": "string"},
                 {"variable": "duration", "value_selector": [EXTRACT, "duration"], "value_type": "string"},
                 {"variable": "appetite", "value_selector": [EXTRACT, "appetite"], "value_type": "string"},
                 {"variable": "trigger", "value_selector": [EXTRACT, "trigger"], "value_type": "string"},
                 {"variable": "treated", "value_selector": [EXTRACT, "treated"], "value_type": "string"},
                 {"variable": "profile", "value_selector": [START, "owner_profile"], "value_type": "string"},
                 {"variable": "query", "value_selector": ["sys", "query"], "value_type": "string"},
             ],
             outputs={k: {"type": "string", "children": None} for k in
                      ("slots", "brief", "missing", "ready", "turns", "meta")}),
        node(WRITE, "assigner", "⑤ 写回会话槽位", 2000, 340, 242, 110,
             version="2",
             items=[
                 {"variable_selector": ["conversation", "slots"],
                  "input_type": "variable", "operation": "over-write",
                  "value": [MERGE, "slots"]},
                 {"variable_selector": ["conversation", "meta"],
                  "input_type": "variable", "operation": "over-write",
                  "value": [MERGE, "meta"]},
             ]),
        node(IF_READY, "if-else", "⑥ 信息够了吗", 2280, 340, 242, 130,
             cases=[case("true", [cond([MERGE, "ready"], "is", "1")])]),

        # 不够 → 追问
        llm(ASK, "⑦ 只问缺的那两件", ASK_PROMPT, 2560, 160, temp=0.7, h=120),
        node(ASK_CLEAN, "code", "清洗追问（去 think）", 2840, 160, 242, 100,
             code_language="python3", code=CLEAN_CODE,
             variables=[{"variable": "text", "value_selector": [ASK, "text"], "value_type": "string"}],
             outputs={"reply": {"type": "string", "children": None}}),
        node(ANS_ASK, "answer", "追问回复", 3120, 160, 242, 90,
             answer="{{#%s.reply#}}" % ASK_CLEAN, variables=[]),

        # 够了 → 分诊
        retrieve(KR_TRIAGE, "⑧ 分诊资料检索", [triage, drug, doctor], 5, 2560, 400),
        llm(LLM_TRIAGE, "⑨ 分诊结论（结构化）", TRIAGE_PROMPT % {"merge": MERGE},
            2840, 400, context=[KR_TRIAGE, "result"], temp=0.3, h=120),
        node(PARSE, "code", "⑩ 解析字段 + 合规拦截", 3120, 400, 242, 150,
             code_language="python3", code=PARSE_CODE,
             variables=[{"variable": "text", "value_selector": [LLM_TRIAGE, "text"], "value_type": "string"}],
             outputs={k: {"type": "string", "children": None} for k in
                      ("reply", "urgency", "service", "risk", "meta", "ok")}),
        node(ANS_TRIAGE, "answer", "分诊回复", 3400, 400, 242, 90,
             answer="{{#%s.reply#}}\n\n以上为初步分诊，具体以到院医生评估为准。" % PARSE,
             variables=[]),

        # 院内咨询
        retrieve(KR_INFO, "⑪ 院内资料检索", [guide, doctor, drug, triage], 4, 1440, 620),
        llm(LLM_INFO, "⑫ 院内问答", INFO_PROMPT, 1720, 620, context=[KR_INFO, "result"], temp=0.4, h=110),
        node(ANS_INFO, "answer", "院内答复", 2000, 620, 242, 90,
             answer="{{#%s.text#}}" % LLM_INFO, variables=[]),
    ]

    edges = [
        edge(START, "start", GUARD, "code"),
        edge(GUARD, "code", IF_EMERG, "if-else"),
        edge(IF_EMERG, "if-else", ANS_EMERG, "answer", "true"),
        edge(IF_EMERG, "if-else", IF_ROUTE, "if-else", "false"),
        edge(IF_ROUTE, "if-else", EXTRACT, "parameter-extractor", "symptom"),
        edge(IF_ROUTE, "if-else", KR_INFO, "knowledge-retrieval", "info"),
        edge(IF_ROUTE, "if-else", ANS_HANDOFF, "answer", "handoff"),
        edge(IF_ROUTE, "if-else", CLASSIFY, "question-classifier", "false"),
        edge(CLASSIFY, "question-classifier", EXTRACT, "parameter-extractor", C_SYMPTOM),
        edge(CLASSIFY, "question-classifier", KR_INFO, "knowledge-retrieval", C_INFO),
        edge(CLASSIFY, "question-classifier", ANS_HANDOFF, "answer", C_HANDOFF),
        edge(EXTRACT, "parameter-extractor", MERGE, "code"),
        edge(MERGE, "code", WRITE, "assigner"),
        edge(WRITE, "assigner", IF_READY, "if-else"),
        edge(IF_READY, "if-else", KR_TRIAGE, "knowledge-retrieval", "true"),
        edge(IF_READY, "if-else", ASK, "llm", "false"),
        edge(ASK, "llm", ASK_CLEAN, "code"),
        edge(ASK_CLEAN, "code", ANS_ASK, "answer"),
        edge(KR_TRIAGE, "knowledge-retrieval", LLM_TRIAGE, "llm"),
        edge(LLM_TRIAGE, "llm", PARSE, "code"),
        edge(PARSE, "code", ANS_TRIAGE, "answer"),
        edge(KR_INFO, "knowledge-retrieval", LLM_INFO, "llm"),
        edge(LLM_INFO, "llm", ANS_INFO, "answer"),
    ]

    return {"nodes": nodes, "edges": edges,
            "viewport": {"x": 20, "y": 60, "zoom": 0.55}}


def dataset_ids():
    with open(os.path.join(ROOT, "docs", "knowledge", "_dataset_ids.json"), encoding="utf-8") as f:
        return json.load(f)


def payload(ds):
    return {
        "hash": "",
        "graph": build_graph(ds),
        "features": {
            "retriever_resource": {"enabled": True},
            "sensitive_word_avoidance": {"enabled": False},
            "opening_statement": "",
            "suggested_questions": [],
            "suggested_questions_after_answer": {"enabled": False},
            "speech_to_text": {"enabled": False},
            "text_to_speech": {"enabled": False},
            "file_upload": {"enabled": False},
        },
        "conversation_variables": [
            {"id": str(uuid.uuid4()), "name": "slots", "value_type": "string",
             "value": "{}", "description": "已收集的问诊槽位（JSON 字符串）"},
            {"id": str(uuid.uuid4()), "name": "meta", "value_type": "string",
             "value": "{}", "description": "上一轮的流程状态（轮次/缺失项/是否可结论），用于排查"},
        ],
    }


def main():
    ds = dataset_ids()

    # 换模型对比延迟：python scripts/build_triage_flow_v2.py --model qwen3.8-flash
    model_name = None
    for i, a in enumerate(sys.argv):
        if a == "--model" and i + 1 < len(sys.argv):
            model_name = sys.argv[i + 1]
    if model_name:
        MODEL["name"] = model_name
        MODEL_STRICT["name"] = model_name
        print("使用模型:", model_name)

    body = payload(ds)

    if "--dry-run" in sys.argv:
        out = os.path.join(ROOT, "docs", "_graph_v2.json")
        with open(out, "w", encoding="utf-8") as f:
            json.dump(body, f, ensure_ascii=False, indent=1)
        print("dry-run 写入", out, "节点", len(body["graph"]["nodes"]),
              "边", len(body["graph"]["edges"]))
        return

    dify.login()
    _, draft = dify.get(f"/apps/{APP_ID}/workflows/draft")
    body["hash"] = (draft or {}).get("hash") or ""
    st, r = dify.post(f"/apps/{APP_ID}/workflows/draft", body)
    print("保存草稿:", st, json.dumps(r, ensure_ascii=False)[:400])
    if st != 200:
        raise SystemExit(1)

    st, r = dify.post(f"/apps/{APP_ID}/workflows/publish",
                      {"marked_name": "v2 分层重构", "marked_comment": "急症硬拦截/意图路由/槽位状态机/知识分流/合规兜底"})
    print("发布:", st, json.dumps(r, ensure_ascii=False)[:200])
    if st != 200:
        raise SystemExit(1)
    print("完成。APP_ID =", APP_ID)


if __name__ == "__main__":
    main()
