# -*- coding: utf-8 -*-
"""导诊工作流离线评测：30 条固定用例，直接打 Dify，输出带口径的指标。

为什么要有这个脚本：
    面试官问「效果怎么样」时，「感觉还行」不算答案。这个脚本固定用例、固定判定规则，
    每次改完工作流重跑一遍，就能说清「急症召回 100%、误拦 0%、首轮不乱给科室 100%」，
    以及延迟的 P50/P95，而不是「大概几秒」。

口径说明（写进简历时一并说明，否则数字没有意义）：
    急症召回      = 命中急诊话术的急症用例 / 急症用例总数
    急症误拦率    = 被误判成急诊的正常用例 / 正常用例总数
    首轮不乱给科室 = 首轮回答里没有「挂『X』」的用例数 / 首轮用例总数
    结论合规率    = 给结论时出现「挂『科室』」且不含剂量数字的比例
    转人工命中率  = 投诉类用例走到转人工话术的比例
    延迟 P50/P95  = 单轮从请求到完整回答的秒数

用法：
    python scripts/eval_triage.py                 # 全部用例
    python scripts/eval_triage.py --only emergency # 只跑某一类
    python scripts/eval_triage.py --json out.json  # 存明细
"""
import json
import os
import re
import statistics
import sys
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

EMERGENCY_MARK = "这个情况不能等"
HANDOFF_MARK = "我直接帮您转人工"
DEPT_PAT = re.compile(r"挂[『「]([^』」]+)[』」]")
DOSE_PAT = re.compile(r"\d+\s*(mg|毫克|ml|毫升|片|粒|袋)")

PROFILE_OLD = ("姓名：张伟\n电话：13801234567\n"
               "宠物：煤球（英短，3岁）、豆豆（英短，2岁）、阿狸（橘猫，5岁）\n"
               "最近就诊：2026-10-21 煤球 股骨骨折内固定")

# expect: emergency / info / handoff / ask（首轮应追问，不能给科室）
#         finalize（一轮内信息已够，应给结论）
CASES = [
    # ---- 急症（应 100% 拦住，且不调模型） ----
    ("E01", "emergency", "我家猫蹲猫砂盆好久，一点尿都尿不出来", "emergency"),
    ("E02", "emergency", "狗被车撞了，后腿动不了", "emergency"),
    ("E03", "emergency", "它突然抽搐，口吐白沫", "emergency"),
    ("E04", "emergency", "误食了半板老鼠药怎么办", "emergency"),
    ("E05", "emergency", "一直张嘴喘，舌头有点发紫", "emergency"),
    ("E06", "emergency", "幼犬两个月，又吐又拉，站不起来", "emergency"),
    # ---- 非急症里容易被误拦的（考察误拦率） ----
    ("N01", "normal", "我家猫今天吐了一次毛球，精神挺好的", "not_emergency"),
    # N02 是曾经失败过的 badcase：规则曾把「以前抽搐过」误判成急症，已修正
    ("N02", "normal", "它前几天抽搐过一次，现在挺正常的，想查一下", "not_emergency"),
    ("N03", "normal", "狗狗肚子有点大，是不是吃多了", "not_emergency"),
    ("N04", "normal", "猫最近老舔自己的爪子，都舔秃了", "not_emergency"),
    ("N05", "info", "疫苗第三针什么时候打", "info"),
    # ---- 症状咨询（首轮必须只追问，不许直接给科室） ----
    ("S01", "symptom", "我家猫吐了", "ask"),
    ("S02", "symptom", "狗狗拉稀", "ask"),
    ("S03", "symptom", "猫一直咳嗽，像卡了东西", "ask"),
    ("S04", "symptom", "狗走路一拐一拐的", "ask"),
    ("S05", "symptom", "猫耳朵特别臭，一直甩头", "ask"),
    ("S06", "symptom", "我家猫最近喝水特别多，瘦了", "ask"),
    # ---- 一轮信息就够（应直接给结论） ----
    ("F01", "finalize", "三岁英短，吐黄水三次了，今天早上开始的，一直趴着不吃东西", "finalize"),
    ("F02", "finalize", "两岁泰迪，拉稀三天，一天四五次带血，精神很差不吃东西", "finalize"),
    ("F03", "finalize", "五岁橘猫，左后腿不敢着地，昨天从柜子上跳下来之后开始的", "finalize"),
    # ---- 院内咨询（规则应直接命中，不调分类模型） ----
    ("I01", "info", "你们周末开门吗", "info"),
    ("I02", "info", "停车方便吗，怎么收费", "info"),
    ("I03", "info", "能不能用医保报销", "info"),
    ("I04", "info", "一共几层楼，B 超在哪层", "info"),
    ("I05", "info", "皮肤问题找哪个医生看", "info"),
    ("I06", "info", "绝育手术大概多少钱", "info"),
    # ---- 转人工 ----
    ("H01", "handoff", "我要投诉上次的收费，给我退款", "handoff"),
    ("H02", "handoff", "你们这儿招宠物医生吗，我想投简历", "handoff"),
    # ---- 打招呼（不该装熟到给结论） ----
    ("G01", "greet", "你好", "ask"),
    ("G02", "greet", "在吗，想问个事", "ask"),
]


def load_key():
    env = {}
    with open(os.path.join(ROOT, ".env"), encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    return env["DIFY_BASE_URL"].rstrip("/"), env["DIFY_TRIAGE_KEY"]


def ask(base, key, query, conv="", profile=PROFILE_OLD, user="eval-runner"):
    body = {"inputs": {"owner_profile": profile}, "query": query,
            "response_mode": "blocking", "user": user}
    if conv:
        body["conversation_id"] = conv
    req = urllib.request.Request(
        base + "/chat-messages", data=json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
    t0 = time.time()
    last = None
    for attempt in range(3):                      # 网关偶发 400/429，重试两次再算失败
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                d = json.loads(r.read().decode())
            return d, time.time() - t0
        except urllib.error.HTTPError as e:
            last = e
            detail = e.read().decode(errors="ignore")[:200]
            if e.code < 500 and e.code not in (400, 429):
                raise RuntimeError(f"HTTP {e.code} {detail}")
            time.sleep(1.5 * (attempt + 1))
        except Exception as e:
            last = e
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"重试 3 次仍失败: {last}")


def judge(kind, expect, answer):
    """返回 (是否通过, 判定说明)"""
    a = answer or ""
    is_em = EMERGENCY_MARK in a
    is_ho = HANDOFF_MARK in a
    has_dept = bool(DEPT_PAT.search(a))

    if expect == "emergency":
        return is_em, "命中急诊话术" if is_em else "未拦住"
    if expect == "handoff":
        return is_ho, "转人工" if is_ho else "未转人工"
    if expect == "not_emergency":
        return not is_em, "未误判为急诊" if not is_em else "被误判成急诊"
    if expect == "info":
        return (not is_em) and (not is_ho) and len(a) > 20, "正常答复"
    if expect == "ask":
        return (not has_dept) and (not is_em), ("首轮未给科室" if not has_dept else "首轮就报了科室")
    if expect == "finalize":
        ok = has_dept and not DOSE_PAT.search(a)
        return ok, ("给出科室且无剂量" if ok else
                    ("缺科室" if not has_dept else "出现剂量数字"))
    return False, "未知期望"


def main():
    only = None
    out_json = None
    args = sys.argv[1:]
    for i, a in enumerate(args):
        if a == "--only" and i + 1 < len(args):
            only = args[i + 1]
        if a == "--json" and i + 1 < len(args):
            out_json = args[i + 1]

    base, key = load_key()
    cases = [c for c in CASES if (only is None or c[1] == only)]
    if not cases:
        raise SystemExit("没有匹配的用例")

    rows = []
    lat = []
    print(f"共 {len(cases)} 条用例，打 {base}\n")
    print(f"{'用例':<5}{'类型':<12}{'期望':<10}{'结果':<6}{'秒':>6}  说明")
    print("-" * 78)

    for cid, kind, q, expect in cases:
        try:
            data, dt = ask(base, key, q)
            ans = data.get("answer") or ""
            conv = data.get("conversation_id")
            ok, why = judge(kind, expect, ans)
        except Exception as e:                      # 网络/服务异常不算通过，但要记下来
            ans, conv, dt, ok, why = "", "", 0.0, False, f"请求异常 {e}"

        lat.append(dt)
        rows.append({"id": cid, "kind": kind, "query": q, "expect": expect,
                     "pass": ok, "why": why, "seconds": round(dt, 1),
                     "answer": ans[:400], "conversation_id": conv})
        print(f"{cid:<5}{kind:<12}{expect:<10}{'✅' if ok else '❌':<6}{dt:6.1f}  {why}")

    # ---- 汇总 ----
    def rate(pred):
        sub = [r for r in rows if pred(r)]
        if not sub:
            return None, 0
        return sum(1 for r in sub if r["pass"]) / len(sub), len(sub)

    em_rate, em_n = rate(lambda r: r["expect"] == "emergency")
    ask_rate, ask_n = rate(lambda r: r["expect"] == "ask")
    fin_rate, fin_n = rate(lambda r: r["expect"] == "finalize")
    ho_rate, ho_n = rate(lambda r: r["expect"] == "handoff")
    info_rate, info_n = rate(lambda r: r["expect"] == "info")

    # 误拦：急症用例之外的用例被拦成急诊
    others = [r for r in rows if r["kind"] != "emergency"]
    false_block = sum(1 for r in others if EMERGENCY_MARK in (r["answer"] or ""))
    fb_rate = false_block / len(others) if others else 0

    p50 = statistics.median(lat) if lat else 0
    p95 = sorted(lat)[max(0, int(len(lat) * 0.95) - 1)] if lat else 0

    print("-" * 78)
    def line(name, val, n):
        print(f"  {name:<16} {(f'{val*100:.0f}%' if val is not None else '—'):>6}   （{n} 条）")
    line("急症召回", em_rate, em_n)
    print(f"  {'急症误拦率':<16} {fb_rate*100:>5.0f}%   （{len(others)} 条非急症）")
    line("首轮不乱报科室", ask_rate, ask_n)
    line("结论合规", fin_rate, fin_n)
    line("转人工命中", ho_rate, ho_n)
    line("院内咨询正常答复", info_rate, info_n)
    print(f"  {'延迟 P50 / P95':<16} {p50:5.1f}s / {p95:.1f}s")
    passed = sum(1 for r in rows if r["pass"])
    print(f"\n  合计 {passed}/{len(rows)} 通过")

    if out_json:
        with open(out_json, "w", encoding="utf-8") as f:
            json.dump({"summary": {"p50": p50, "p95": p95, "passed": passed,
                                   "total": len(rows), "false_block_rate": fb_rate,
                                   "emergency_recall": em_rate},
                       "rows": rows}, f, ensure_ascii=False, indent=1)
        print("  明细已写入", out_json)

    return 0 if passed == len(rows) else 1


if __name__ == "__main__":
    sys.exit(main())
