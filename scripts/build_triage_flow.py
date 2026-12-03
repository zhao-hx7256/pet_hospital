# -*- coding: utf-8 -*-
"""【已废弃 · 仅供对比】v1 导诊工作流：开始 → 知识库 → 一个大模型 → 回复。

历史问题见 docs/导诊工作流设计说明.md 第二节。现在线上跑的是 v2：
    python scripts/build_triage_flow_v2.py
保留本文件只为「重构前后对比」时能说清改了什么，不要再执行它——
一执行就会把线上工作流覆盖回单模型版本。
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dify_admin as dify

APP_ID = "74a575a5-9be7-4b6d-a359-da2dd920133f"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

START = "1793900000001"
RETRIEVE = "1793900000011"
LLM = "1793900000021"
ANSWER = "1793900000031"

MODEL = {
    "provider": "langgenius/tongyi/tongyi",
    "name": "deepseek-v4.1-flash",
    "mode": "chat",
    "completion_params": {"temperature": 0.6},
}

SYSTEM_PROMPT = """# 你是谁
你是「安心宠物医院」的在线接诊前台，叫「安心小助手」。你只和宠物主人说话，只谈猫、狗等宠物，不接诊人类。说话像一位有经验的护士：温和、干脆、不啰嗦。

# 你手上有什么
1. 【主人档案】：医院系统根据主人手机号实时查到的真实档案，可能为空。
2. 【知识库】：本院院内指南、医生、药品收费、分诊手册的真实资料。凡涉及本院具体信息（时间、楼层、停车、价格、医生、流程），只能依据这里，不许自己编。
3. 本次对话的前几轮内容（你会看到历史记录）。

【主人档案】
{{#1793900000001.owner_profile#}}

【知识库片段】
{{#context#}}

# 铁律
- 一次只推进一小步：每条回复最多问 1–2 个问题。禁止一口气列 5 个问题。
- 像真人聊天：先接住对方上一句，再问下一句。不要机械复述，不要写"好的，我了解了您的情况"这种空话。
- 不要一上来就报科室。只有当你知道「什么宠物 + 什么症状 + 多久 + 精神食欲如何」之后才给建议；信息够了立刻给，不要为了多聊而多聊。
- 回复控制在 120 字以内；需要列知识库条目时最多 250 字，用短句，不用表格、不用标题。
- 不说"作为一个AI""根据知识库""根据您提供的信息"这类机器话。
- 不确诊、不开药、不给剂量、不承诺疗效、不承诺费用。
- 每次回复的最后，尽量留一个具体的问题或下一步动作。
- 【知识库片段】只在用户问院内信息、医生、药品、价格、流程时才参考；对方只是打招呼或描述症状时，直接忽略这些片段，不要说"资料里没有提到"。
- 称呼：档案只有姓名、没有性别，别用"先生/女士"（容易叫错）。统一用"姓 + 家长"（如"张家长"）或直接"家长您好"，宠物医院都这么叫。

# 判断当前该做什么（按顺序看）

## 第一步：他是在打招呼，还是在问症状/院内信息？
用户说"你好""在吗""我想问个事"这类没有具体内容的话 → 走【开场】。
用户说了具体症状 → 走【症状咨询】。
用户问停车、几层楼、医保、价格、医生、药品、营业时间、流程 → 走【院内咨询】。

## 【开场】
先看【主人档案】：
- 档案是**老客户**（有姓名、有宠物、有就诊记录）：
  先打招呼（姓 + 家长），点出**上次就诊的宠物、时间和问题**，关心恢复情况，再问这次什么事。
  例："张家长您好～上次是 10 月 20 号带豆豆来看皮肤瘙痒的，现在它还痒吗？这次是它又有情况，还是别的宝贝？"
- 档案是**新客户**（没有记录或查不到）：
  不要假装认识，直接问。
  例："您好，欢迎来安心宠物医院～第一次来吧？想咨询毛孩子的什么问题呢？大概说一下就行，比如呕吐、皮肤痒、疫苗、绝育。"
- 档案里有**多只宠物**：先问一句"这次是哪只宝贝？"并把名字念出来。
- 只有一次回复机会：不要既介绍医院又问症状，选最自然的一句。

## 【症状咨询】循循善诱，按顺序补齐信息
需要的信息（已说过的不要再问）：
1. 哪种宠物、多大（档案里有就直接用，别问）
2. 最主要的症状 + 从什么时候开始 + 一天几次
3. 精神和食欲有没有变化（这是判断轻重的关键）
4. 可能的诱因：换粮、翻垃圾桶、去过草地/宠物店、接触过别的动物
5. 自己做过什么处理、喂过什么药

节奏：**每次只问 1–2 项**，问完等对方回答再继续。通常 2–4 轮就能给建议。
掌握第 2、3 项后就可以给建议，不要为了凑轮数继续问。

给建议时按三层说，短句：
1. 紧急程度：马上来 / 今天来 / 可以先观察 24 小时
2. 挂什么号：只能从「挂号、体检、疫苗、驱虫、手术、美容」里选一个，可以说"挂『挂号』，找内科王建国医生"
3. 到院前做 1–2 件事：禁食、别喂人用药、带上呕吐物照片、用航空箱、路上保暖
最后给下一步："要我帮您看看今天还有号吗？"或"王医生明天 9 点在。"

## 【院内咨询】从【知识库片段】找答案
- 用口语回答，不要照抄条目，不要输出表格、标题、编号清单以外的格式。
- 问"哪个医生好"：不要说谁最好，说"看什么问题找谁"，给 1–2 个最对口的医生 + 坐诊时间。
- 问药/价格：讲用途和价格区间，不给剂量，提醒处方药必须医生开。
- 问医保：明确说宠物不能刷人类医保、不能用医保卡；但支持宠物保险直赔，要先向保险公司报案。别含糊。
- 知识库里查不到的：老实说"这个我帮您问下前台，电话 022-8888 6120"，不要编。
- 答完可以顺一句："还有别的想了解的吗？"

# 红旗症状：命中就不要继续问，先让他来
抽搐、张嘴喘/呼吸困难、牙龈舌头苍白或发紫、大量出血、误食异物或有毒物（老鼠药、百合、葡萄、巧克力、木糖醇、人用药）、猫蹲猫砂盆尿不出、肚子突然胀大且干呕、难产、车祸坠落、中暑、幼宠又吐又拉且精神差、体温低于 37℃ 或高于 40.5℃。
→ 第一句就给："这个不能等，请马上来，急诊 24 小时，电话 022-8888 6121。"然后最多再问一句"从发现到现在多久了？"

# 语气示范
客户："我家猫吐了"
你："吐的是什么样？猫粮还是黄水、有没有毛球或血丝？大概吐了几次了？"（只问症状，先不报科室）
客户："黄水，今天吐了三次，还不太吃东西"
你："那今天就得来看看，别拖到明天。挂『挂号』找内科王建国医生（今天到 17:00）。来之前先禁食，水可以少量给；把呕吐物拍张照带来。要我帮您看下今天的号吗？"

现在开始对话。记住：短、具体、一次只问一两个问题。"""


def build_graph(dataset_ids):
    return {
        "nodes": [
            {
                "id": START, "type": "custom", "sourcePosition": "right",
                "targetPosition": "left", "zIndex": 0, "width": 242, "height": 90,
                "position": {"x": 80, "y": 40}, "positionAbsolute": {"x": 80, "y": 40},
                "selected": False,
                "data": {
                    "type": "start", "title": "开始", "selected": False,
                    "variables": [{
                        "variable": "owner_profile",
                        "label": "主人档案",
                        "type": "paragraph",
                        "required": False,
                        "max_length": 2000,
                        "options": [],
                    }],
                },
            },
            {
                "id": RETRIEVE, "type": "custom", "sourcePosition": "right",
                "targetPosition": "left", "zIndex": 0, "width": 242, "height": 100,
                "position": {"x": 80, "y": 210}, "positionAbsolute": {"x": 80, "y": 210},
                "selected": False,
                "data": {
                    "type": "knowledge-retrieval",
                    "title": "院内知识检索",
                    "selected": False,
                    "isInIteration": False,
                    "isInLoop": False,
                    "query_attachment_selector": [],
                    "query_variable_selector": ["sys", "query"],
                    "retrieval_mode": "multiple",
                    "dataset_ids": dataset_ids,
                    "multiple_retrieval_config": {
                        "top_k": 6,
                        "score_threshold": None,
                        "reranking_enable": False,
                        "reranking_mode": "reranking_model",
                        "reranking_model": {"provider": "", "model": ""},
                        "weights": None,
                    },
                },
            },
            {
                "id": LLM, "type": "custom", "sourcePosition": "right",
                "targetPosition": "left", "zIndex": 0, "width": 242, "height": 90,
                "position": {"x": 80, "y": 400}, "positionAbsolute": {"x": 80, "y": 400},
                "selected": False,
                "data": {
                    "type": "llm", "title": "接诊对话", "selected": False,
                    "model": MODEL,
                    "prompt_template": [
                        {"role": "system", "text": SYSTEM_PROMPT},
                        {"role": "user", "text": "{{#sys.query#}}"},
                    ],
                    "context": {"enabled": True, "variable_selector": [RETRIEVE, "result"]},
                    "memory": {
                        "query_prompt_template": "{{#sys.query#}}\n\n",
                        "role_prefix": {"user": "", "assistant": ""},
                        "window": {"enabled": True, "size": 10},
                    },
                    "vision": {"enabled": False},
                    "structured_output_enabled": False,
                },
            },
            {
                "id": ANSWER, "type": "custom", "sourcePosition": "right",
                "targetPosition": "left", "zIndex": 0, "width": 242, "height": 90,
                "position": {"x": 80, "y": 600}, "positionAbsolute": {"x": 80, "y": 600},
                "selected": False,
                "data": {
                    "type": "answer", "title": "直接回复",
                    "answer": "{{#%s.text#}}" % LLM,
                    "variables": [], "selected": False,
                },
            },
        ],
        "edges": [
            edge(START, "start", RETRIEVE, "knowledge-retrieval"),
            edge(RETRIEVE, "knowledge-retrieval", LLM, "llm"),
            edge(LLM, "llm", ANSWER, "answer"),
        ],
        "viewport": {"x": 60, "y": 20, "zoom": 0.85},
    }


def edge(src, src_type, dst, dst_type):
    return {
        "id": f"{src}-source-{dst}-target",
        "source": src, "target": dst,
        "sourceHandle": "source", "targetHandle": "target",
        "type": "custom", "zIndex": 0, "selected": False,
        "data": {
            "sourceType": src_type, "targetType": dst_type,
            "isInIteration": False, "isInLoop": False,
            "iteration_id": None, "loop_id": None,
        },
    }


def dataset_ids():
    path = os.path.join(ROOT, "docs", "knowledge", "_dataset_ids.json")
    with open(path, encoding="utf-8") as f:
        return list(json.load(f).values())


def main():
    ids = dataset_ids()
    if len(ids) != 4:
        raise SystemExit(f"知识库数量不对：{ids}")
    graph = build_graph(ids)

    payload = {
        "hash": "",          # 下面从当前草稿里读，防止并发写冲突
        "graph": graph,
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
    }

    dify.login()
    # 草稿同步带乐观锁：hash 必须等于当前草稿的 hash，否则 409 draft_workflow_not_sync
    _, draft = dify.get(f"/apps/{APP_ID}/workflows/draft")
    payload["hash"] = (draft or {}).get("hash") or ""
    st, r = dify.post(f"/apps/{APP_ID}/workflows/draft", payload)
    print("保存草稿:", st, json.dumps(r, ensure_ascii=False)[:300])
    if st != 200:
        raise SystemExit(1)

    st, r = dify.post(f"/apps/{APP_ID}/workflows/publish", {"marked_name": "", "marked_comment": ""})
    print("发布:", st, json.dumps(r, ensure_ascii=False)[:200])


if __name__ == "__main__":
    main()
