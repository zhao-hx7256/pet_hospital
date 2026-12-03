# -*- coding: utf-8 -*-
"""把 docs/knowledge/*.md 建成 Dify 知识库（Service API 版本）。

为什么不用控制台 API：
    Dify 1.18 的控制台文档上传接口改成了 data_source 形式，旧路径 404；
    知识库 Service API（/v1/datasets）稳定且有官方文档，适合脚本化。

索引方式的自动降级：
    优先用 high_quality（向量检索，语义更准）。本机 Dify 跑在容器里、容器访问不到
    通义的向量接口时，索引会报 "Connection refused"，脚本会自动改用 economy
    （jieba 关键词倒排索引）。关键词索引对"停车/医保/楼层"这类短问句足够用。

用法：
    python scripts/build_knowledge_base.py            # 创建 + 上传 + 等索引
    python scripts/build_knowledge_base.py --clean    # 先删同名旧库再重建
    python scripts/build_knowledge_base.py --economy  # 直接走关键词索引，不等向量超时
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KB_DIR = os.path.join(ROOT, "docs", "knowledge")
V1 = "http://localhost/v1"

PLAN = {
    "01-院内指南.md": ("宠物医院·院内指南",
                   "营业时间、地址停车、楼层分布、挂号流程、支付与医保、住院探视、寄养美容"),
    "02-科室与医生.md": ("宠物医院·科室与医生",
                    "10 个专业科室、10 位医生的擅长与坐诊时间、怎么选医生"),
    "03-药品与收费.md": ("宠物医院·药品与收费",
                    "9 类 31 种常备药与价格、检查与手术收费、收费规则"),
    "04-症状分诊手册.md": ("宠物医院·症状分诊手册",
                     "红旗急症、症状到科室对照、追问清单与表达规范"),
}

EMBED_PROVIDER = "langgenius/tongyi/tongyi"
EMBED_MODEL = "text-embedding-v3"


def env(key):
    path = os.path.join(ROOT, ".env")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line.startswith(key + "="):
                    return line.split("=", 1)[1].strip()
    return os.environ.get(key, "")


KEY = env("DIFY_DATASET_KEY")


def call(method, path, body=None, timeout=180):
    if not KEY:
        raise SystemExit("缺少 DIFY_DATASET_KEY，请先在 .env 里配置知识库 API Key")
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(V1 + path, data=data, method=method)
    req.add_header("Authorization", "Bearer " + KEY)
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read().decode()
            return r.status, (json.loads(raw) if raw.strip() else None)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:400]


def list_datasets():
    out, page = {}, 1
    while True:
        st, d = call("GET", f"/datasets?page={page}&limit=50")
        if st != 200 or not isinstance(d, dict):
            break
        for ds in d.get("data", []):
            out[ds["name"]] = ds
        if not d.get("has_more"):
            break
        page += 1
    return out


def create_dataset(name, desc, technique="high_quality"):
    body = {
        "name": name,
        "description": desc,
        "indexing_technique": technique,
        "permission": "only_me",
        "provider": "vendor",
    }
    if technique == "high_quality":
        body["embedding_model"] = EMBED_MODEL
        body["embedding_model_provider"] = EMBED_PROVIDER
    st, d = call("POST", "/datasets", body)
    if st != 200 or not isinstance(d, dict):
        return None, d
    return d["id"], d


def upload(ds_id, name, text, technique):
    return call("POST", f"/datasets/{ds_id}/document/create-by-text", {
        "name": name,
        "text": text,
        "indexing_technique": technique,
        "process_rule": {"mode": "automatic"},
    })


def wait(ds_id, doc_id, batch, timeout=180):
    """轮询文档列表里的索引状态。

    不用 /indexing-status 接口：本版本它依赖 batch 参数，传空会一直返回空结果，
    直接把已完成误判成超时，反而把已经建好的库删掉。
    """
    end = time.time() + timeout
    last = None
    while time.time() < end:
        st, d = call("GET", f"/datasets/{ds_id}/documents?page=1&limit=10")
        if st == 200 and isinstance(d, dict):
            for it in d.get("data", []):
                if it.get("id") == doc_id:
                    last = it
                    if it.get("indexing_status") in ("completed", "error"):
                        return it["indexing_status"], it.get("error")
        time.sleep(2)
    return "timeout", (last or {}).get("error") or "索引未在预期时间内完成"


def build_one(fname, kb_name, desc, technique):
    with open(os.path.join(KB_DIR, fname), encoding="utf-8") as f:
        text = f.read()

    ds_id, d = create_dataset(kb_name, desc, technique)
    if not ds_id:
        print(f"  [建库失败] {d}")
        return None, text

    st, up = upload(ds_id, fname, text, technique)
    if st != 200:
        print(f"  [上传失败] {st} {up}")
        call("DELETE", f"/datasets/{ds_id}")
        return None, text

    doc = up.get("document") or {}
    status, err = wait(ds_id, doc.get("id"), up.get("batch", ""))
    if status != "completed":
        call("DELETE", f"/datasets/{ds_id}")
        return ("degrade", str(err)), text
    print(f"  [索引] completed（{technique}，{doc.get('word_count')} 段）")
    return ds_id, text


def main():
    force_economy = "--economy" in sys.argv

    if "--clean" in sys.argv:
        have = list_datasets()
        for _, (name, _d) in PLAN.items():
            if name in have:
                print("[删除]", name, call("DELETE", f"/datasets/{have[name]['id']}")[0])
        for name in list(have):
            if name.startswith("TEST-"):
                print("[删除]", name, call("DELETE", f"/datasets/{have[name]['id']}")[0])

    have = list_datasets()
    result = {}

    for fname, (kb_name, desc) in PLAN.items():
        if kb_name in have and not ("--clean" in sys.argv):
            ds = have[kb_name]
            st, docs = call("GET", f"/datasets/{ds['id']}/documents?page=1&limit=5")
            ok = any(x.get("indexing_status") == "completed" for x in (docs or {}).get("data", []))
            if ok:
                print(f"[已存在] {kb_name} -> {ds['id']}（{ds['indexing_technique']}）")
                result[kb_name] = ds["id"]
                continue

        print(f"[新建] {kb_name}")
        technique = "economy" if force_economy else "high_quality"
        ds_id, text = build_one(fname, kb_name, desc, technique)

        if isinstance(ds_id, tuple):          # 需要降级成关键词索引
            print(f"  [降级] 向量索引失败（{ds_id[1][:80]}），改用关键词索引")
            ds_id, text = build_one(fname, kb_name, desc, "economy")

        if ds_id:
            result[kb_name] = ds_id
            print(f"  ok -> {ds_id}")

    out = os.path.join(KB_DIR, "_dataset_ids.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    print("\n===== 汇总 =====")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
