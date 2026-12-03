/**
 * 列表分页工具
 * ------------------------------------------------------------------
 * 统一响应格式：{ rows, total, page, pageSize }
 *
 * 约定：
 *   - page 从 1 开始，非法值按 1 处理
 *   - pageSize 默认 20，上限 100；传 0 表示「不分页，返回全部」
 *     （下拉框、看板这类内部调用需要全量时用 0，避免被默认值截断）
 *   - LIMIT/OFFSET 直接拼进 SQL 前已保证是整数，不存在注入风险；
 *     不用占位符是因为 MySQL 对 LIMIT ? 的预处理支持在不同版本上行为不一致
 */
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

function pagingQuery(q) {
    const page = Math.max(1, parseInt(q.page, 10) || 1);
    let pageSize = parseInt(q.pageSize, 10);
    if (!Number.isFinite(pageSize) || pageSize < 0) pageSize = DEFAULT_PAGE_SIZE;
    if (pageSize > MAX_PAGE_SIZE) pageSize = MAX_PAGE_SIZE;
    return { page, pageSize, offset: (page - 1) * pageSize };
}

/** 拼 LIMIT 子句；pageSize 为 0 时不加限制 */
function limitClause(pg) {
    return pg.pageSize > 0 ? ` LIMIT ${pg.pageSize} OFFSET ${pg.offset}` : '';
}

module.exports = { pagingQuery, limitClause, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE };
