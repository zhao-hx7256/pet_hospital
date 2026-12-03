# -*- coding: utf-8 -*-
"""把本地 Dify 工作流改造成「Dify Cloud Sandbox 可直接导入」的 DSL。

为什么需要单独一个脚本：
    本地实例用的是通义千问（langgenius/tongyi/tongyi + qwen3.8-flash），
    Dify Cloud 免费额度只覆盖 OpenAI / Anthropic / Google / xAI 四家，
    直接导出本地 DSL 导进去，5 个模型节点会全部变成「模型不可用」。

做了三件事：
    1. 模型节点全部换成 Cloud 免费额度覆盖的模型；
    2. 知识检索节点去掉通义的 gte-rerank-v2（Cloud 上没有），改用加权融合；
    3. 包成 Dify DSL 结构（app / kind / version / workflow）。

数据集 id 不替换：本地 UUID 在 Cloud 上不存在，导入后在两个检索节点里
重新选一次库即可（比让人手填 UUID 靠谱）。

用法：
    python scripts/export_dsl_cloud.py                        # 默认 openai / gpt-5.2
    python scripts/export_dsl_cloud.py --provider google --model gemini-3-flash
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "docs", "_graph_v2.json")
OUT_DIR = os.path.join(ROOT, "docs", "dsl-cloud")

# 模型节点里出现的旧 provider，一律替换
LOCAL_PROVIDERS = {"langgenius/tongyi/tongyi", "tongyi", "langgenius/azure_openai/azure_openai"}


def load_graph():
    if not os.path.exists(SRC):
        sys.exit("缺少 docs/_graph_v2.json，先跑：python scripts/build_triage_flow_v2.py --dry-run")
    with open(SRC, encoding="utf-8") as f:
        return json.load(f)


def swap_models(graph, provider, model):
    """替换所有节点里的 model 配置，保留各自的 temperature。"""
    touched = 0
    for n in graph["nodes"]:
        data = n.get("data", {})
        m = data.get("model")
        if not isinstance(m, dict):
            continue
        old_temp = (m.get("completion_params") or {}).get("temperature", 0.6)
        data["model"] = {
            "provider": provider,
            "name": model,
            "mode": "chat",
            "completion_params": {"temperature": old_temp},
        }
        # 参数提取节点旧版本用 reasoning_mode=prompt，Cloud 走提示词模式也兼容，
        # 但字段名在部分版本是 reasoning_mode，保留原样即可，不动。
        touched += 1
    return touched


def swap_retrieval(graph):
    """去掉 rerank 模型，改成向量 + 关键词加权融合（不需要额外模型）。"""
    touched = 0
    for n in graph["nodes"]:
        data = n.get("data", {})
        cfg = data.get("multiple_retrieval_config")
        if not isinstance(cfg, dict):
            continue
        cfg["reranking_enable"] = False
        cfg["reranking_mode"] = "weighted_score"
        cfg.pop("reranking_model", None)
        cfg["weights"] = {
            "weight_type": "customized",
            "vector_setting": {
                "vector_weight": 0.7,
                "embedding_provider_name": "",
                "embedding_model_name": "",
            },
            "keyword_setting": {"keyword_weight": 0.3},
        }
        touched += 1
    return touched


def build_dsl(graph_payload, provider, model, app_name, opening):
    features = dict(graph_payload.get("features") or {})
    features["opening_statement"] = opening
    features["suggested_questions"] = [
        "我家猫从昨天开始吐，今天不吃东西了",
        "绝育手术大概多少钱",
        "周末几点关门？停车方便吗",
    ]
    features["suggested_questions_after_answer"] = {"enabled": True}
    features["retriever_resource"] = {"enabled": True}

    return {
        "app": {
            "description": "宠物医院在线导诊：急症硬拦截 → 意图路由 → 槽位追问 → 结构化分诊，"
                           "只做轻重判断与挂号引导，不做诊断、不给药。",
            "icon": "🐾",
            "icon_background": "#E0F2F1",
            "mode": "advanced-chat",
            "name": app_name,
            "use_icon_as_answer_icon": False,
        },
        "kind": "app",
        "version": "0.1.5",
        "workflow": {
            "conversation_variables": graph_payload.get("conversation_variables") or [],
            "environment_variables": [],
            "features": features,
            "graph": graph_payload["graph"],
        },
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--provider", default="openai",
                    help="Dify Cloud 的 provider id，如 openai / anthropic / langgenius/gemini/google / xai")
    ap.add_argument("--model", default="gpt-5.2")
    ap.add_argument("--name", default="宠物医院·智能导诊")
    args = ap.parse_args()

    payload = load_graph()
    graph = payload["graph"]

    n_model = swap_models(graph, args.provider, args.model)
    n_ret = swap_retrieval(graph)

    opening = (
        "您好，这里是安心宠物医院在线导诊。\n\n"
        "请直接说宠物哪里不舒服，比如「猫吐了两天，不吃东西」——"
        "我先帮您判断要不要马上来院、该挂哪个科。\n\n"
        "如果是抽搐、呼吸困难、误食中毒、尿闭这类情况，请先打急诊专线 022-8888 6121。"
    )

    dsl = build_dsl(payload, args.provider, args.model, args.name, opening)
    os.makedirs(OUT_DIR, exist_ok=True)
    out = os.path.join(OUT_DIR, "宠物医院-智能导诊-cloud.yml")
    # YAML 1.2 兼容 JSON，Dify 的 js-yaml 能直接解析；避免中文被转义成 \u
    with open(out, "w", encoding="utf-8") as f:
        json.dump(dsl, f, ensure_ascii=False, indent=1)

    size = os.path.getsize(out)
    print(f"已生成 {out}")
    print(f"  节点 {len(graph['nodes'])} / 边 {len(graph['edges'])}")
    print(f"  模型节点替换 {n_model} 处 -> {args.provider} / {args.model}")
    print(f"  检索节点去 rerank {n_ret} 处")
    print(f"  文件 {size/1024:.0f} KB")


if __name__ == "__main__":
    main()
