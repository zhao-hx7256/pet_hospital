# -*- coding: utf-8 -*-
"""把 mysqldump 出来的 SQL 洗成 TiDB Cloud Starter 能直接执行的版本。

TiDB 与 MySQL 8.0 的差异（只处理本项目实际踩到的）：
    1. 不支持 FOREIGN KEY 约束 —— CREATE TABLE 里的 CONSTRAINT ... FOREIGN KEY 行必须删掉，
       否则整张表建不起来；删行后还要修掉上一行结尾多余的逗号。
    2. utf8mb4_0900_ai_ci 在部分 TiDB 版本上不可用 —— 统一换成 utf8mb4_general_ci。
    3. 条件注释 /*!40101 ... */ 保留，TiDB 会忽略。

用法：
    python scripts/prep_tidb_sql.py
    输入 sql/cloud/tidb_import.sql -> 输出 sql/cloud/tidb_import.clean.sql
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "sql", "cloud", "tidb_import.sql")
DST = os.path.join(ROOT, "sql", "cloud", "tidb_import.clean.sql")

FK_LINE = re.compile(r"^\s*CONSTRAINT\s+`[^`]+`\s+FOREIGN\s+KEY", re.I)


def strip_foreign_keys(lines):
    """删掉外键约束行，并修掉前一行多余的逗号。返回 (新行列表, 删除数)。"""
    out, removed = [], 0
    for ln in lines:
        if FK_LINE.match(ln):
            removed += 1
            # 上一行如果以逗号结尾，去掉逗号；否则这个约束本来就是独立行，直接跳过
            if out and out[-1].rstrip().endswith(","):
                out[-1] = out[-1].rstrip().rstrip(",") + "\n"
            continue
        out.append(ln)
    return out, removed


def main():
    with open(SRC, encoding="utf-8") as f:
        text = f.read()

    lines, removed = strip_foreign_keys(text.splitlines(keepends=True))
    text = "".join(lines)

    n_coll = text.count("utf8mb4_0900_ai_ci")
    text = text.replace("utf8mb4_0900_ai_ci", "utf8mb4_general_ci")

    # TiDB 对 DEFINER 子句不友好，保险起见清掉
    n_def = len(re.findall(r"DEFINER=`[^`]*`@`[^`]*`\s*", text))
    text = re.sub(r"DEFINER=`[^`]*`@`[^`]*`\s*", "", text)

    # 表头加一句说明，方便导入时确认这是洗过的版本
    header = (
        "-- 由 scripts/prep_tidb_sql.py 生成：已移除外键约束、替换排序规则，"
        "可直接导入 TiDB Cloud Starter\n"
        "SET FOREIGN_KEY_CHECKS=0;\n"
    )
    with open(DST, "w", encoding="utf-8") as f:
        f.write(header + text)

    print(f"已生成 {DST}")
    print(f"  删除外键约束 {removed} 处")
    print(f"  替换排序规则 {n_coll} 处")
    print(f"  清理 DEFINER {n_def} 处")
    print(f"  文件 {os.path.getsize(DST)/1024:.0f} KB")

    # 自检：残留检查
    with open(DST, encoding="utf-8") as f:
        left = f.read()
    bad = []
    if re.search(r"FOREIGN KEY", left, re.I):
        bad.append("仍有 FOREIGN KEY")
    if "utf8mb4_0900" in left:
        bad.append("仍有 0900 排序规则")
    print("  自检:", "OK" if not bad else " / ".join(bad))


if __name__ == "__main__":
    main()
