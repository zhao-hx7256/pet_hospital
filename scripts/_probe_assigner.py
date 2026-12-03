# -*- coding: utf-8 -*-
"""临时探针：验证 Dify 1.18 的会话变量 + assigner 节点能否保存并运行。

跑通后删除临时应用。正式工作流在 build_triage_flow_v2.py 里构建。
"""
import json
import os
import sys
import uuid

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dify_admin as dify

MODEL = {
    "provider": "langgenius/tongyi/tongyi",
    "name": "deepseek-v4.1-flash",
    "mode": "chat",
    "completion_params": {"temperature": 0.6},
}

S, C, F, A, AN1, AN2 = "1900000000001", "1900000000010", "1900000000020", "1900000000030", "1900000000040", "1900000000050"


def node(nid, dtype, title, x, y, **data):
    d = {"type": dtype, "title": title, "selected": False}
    d.update(data)
    return {
        "id": nid, "type": "custom",
        "sourcePosition": "right", "targetPosition": "left",
        "zIndex": 0, "width": 242, "height": 90,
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


CODE = '''def main(q: str, prev_slots: str) -> dict:
    """把上一轮槽位和本轮输入拼一下，验证会话变量能读到。"""
    q = (q or "").strip()
    try:
        slots = json.loads(prev_slots) if prev_slots else {}
    except Exception:
        slots = {}
    slots["last_query"] = q
    slots["turns"] = int(slots.get("turns", 0)) + 1
    return {"flag": "1" if q else "0", "slots": json.dumps(slots, ensure_ascii=False)}
'''


def build():
    return {
        "nodes": [
            node(S, "start", "开始", 80, 40, variables=[{
                "variable": "owner_profile", "label": "主人档案", "type": "paragraph",
                "required": False, "max_length": 2000, "options": [],
            }]),
            node(C, "code", "合并槽位", 80, 200,
                 code_language="python3",
                 code="import json\n" + CODE,
                 variables=[
                     {"variable": "q", "value_selector": ["sys", "query"], "value_type": "string"},
                     {"variable": "prev_slots", "value_selector": ["conversation", "slots"], "value_type": "string"},
                 ],
                 outputs={"flag": {"type": "string", "children": None},
                          "slots": {"type": "string", "children": None}}),
            node(F, "if-else", "有内容吗", 80, 360, cases=[{
                "case_id": "true", "logical_operator": "and",
                "conditions": [{"id": str(uuid.uuid4()), "varType": "string",
                                "variable_selector": [C, "flag"],
                                "comparison_operator": "is", "value": "1"}],
            }]),
            node(A, "assigner", "写回槽位", 400, 360, version="2", items=[{
                "variable_selector": ["conversation", "slots"],
                "input_type": "variable",
                "operation": "over-write",
                "value": [C, "slots"],
            }]),
            node(AN1, "answer", "回复A", 700, 360, answer="{{#%s.slots#}}" % C, variables=[]),
            node(AN2, "answer", "回复B", 80, 520, answer="空输入", variables=[]),
        ],
        "edges": [
            edge(S, "start", C, "code"),
            edge(C, "code", F, "if-else"),
            edge(F, "if-else", A, "assigner", "true"),
            edge(A, "assigner", AN1, "answer"),
            edge(F, "if-else", AN2, "answer", "false"),
        ],
        "viewport": {"x": 60, "y": 20, "zoom": 0.8},
    }


def main():
    dify.login()
    st, app = dify.post("/apps", {
        "name": "__wf_probe", "mode": "advanced-chat", "icon": "🤖",
        "icon_background": "#FFEAD5", "description": "临时探针，验证后删除",
    })
    print("创建应用:", st, json.dumps(app, ensure_ascii=False)[:200])
    if st not in (200, 201):
        raise SystemExit(1)
    app_id = app["id"]
    print("APP_ID:", app_id)

    payload = {
        "hash": "",
        "graph": build(),
        "features": {
            "retriever_resource": {"enabled": True},
            "sensitive_word_avoidance": {"enabled": False},
            "opening_statement": "", "suggested_questions": [],
            "suggested_questions_after_answer": {"enabled": False},
            "speech_to_text": {"enabled": False}, "text_to_speech": {"enabled": False},
            "file_upload": {"enabled": False},
        },
        "conversation_variables": [{
            "id": str(uuid.uuid4()),
            "name": "slots",
            "value_type": "string",
            "value": "{}",
            "description": "已收集的问诊槽位（JSON 字符串）",
        }],
    }
    st, r = dify.post(f"/apps/{app_id}/workflows/draft", payload)
    print("保存草稿:", st, json.dumps(r, ensure_ascii=False)[:600])
    if st != 200:
        print(">>> 草稿保存失败，应用保留待排查:", app_id)
        return

    st, r = dify.post(f"/apps/{app_id}/workflows/publish", {"marked_name": "", "marked_comment": ""})
    print("发布:", st, json.dumps(r, ensure_ascii=False)[:200])

    st, r = dify.post(f"/apps/{app_id}/api-keys", {})
    print("建 API Key:", st, (r or {}).get("token", "")[:20])
    key = (r or {}).get("token")
    if key:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "_probe_app.json"), "w", encoding="utf-8") as f:
            json.dump({"app_id": app_id, "key": key}, f, ensure_ascii=False)


if __name__ == "__main__":
    main()
