/**
 * 院内经营驾驶舱 + 夜间接待晨报的统计。
 * 全部从工作台自己的表（consult_thread / ai_run_log / work_order / intake_form）实时聚合，
 * 不使用假数据；口径都在这一个文件里，避免页面各算各的。
 */
const db = require('../config/db');
const settingsSvc = require('./settings');

const pad = n => String(n).padStart(2, '0');
function fmtLocal(d) {
    const x = d instanceof Date ? d : new Date(d || Date.now());
    return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())} ` +
        `${pad(x.getHours())}:${pad(x.getMinutes())}:${pad(x.getSeconds())}`;
}
function ymd(v) {
    if (!v) return '';
    if (typeof v === 'string') return v.slice(0, 10);
    return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
}
function num(v) { return Number(v) || 0; }
function pct(a, b) { return b > 0 ? Math.round(a / b * 1000) / 10 : 0; }

async function getOverview(query) {
    const days = Math.min(30, Math.max(1, parseInt(query && query.days, 10) || 7));
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    start.setDate(start.getDate() - (days - 1));
    const since = fmtLocal(start);

    const [
        [tAgg], [[tNow]], [logAgg], [[concl]], [dailyRows], [hourRows],
        [chanRows], [prioRows], [missRows], [faqAgg], [topFaq],
        [woAgg], [woChanRows], [noShowRows], [intakeAgg]
    ] = await Promise.all([
        db.query(`SELECT COUNT(*) total, COALESCE(SUM(auto_handled),0) auto, COALESCE(SUM(is_emergency),0) emergency,
                         COALESCE(SUM(status='pending'),0) pending, COALESCE(SUM(status='escalated'),0) escalated,
                         COALESCE(SUM(is_night),0) night, COALESCE(SUM(needs_followup),0) followup
                    FROM consult_thread WHERE created_at >= ?`, [since]),
        db.query(`SELECT COALESCE(SUM(status='pending'),0) pending_now, COALESCE(SUM(status='escalated'),0) escalated_now,
                         COALESCE(SUM(status='pending' AND is_night=1 AND needs_followup=1),0) night_pending,
                         COALESCE(SUM(priority='P0' AND status NOT IN ('closed')),0) p0_open,
                         COALESCE(SUM(status='done' AND auto_handled=1),0) auto_done
                    FROM consult_thread`),
        db.query(`SELECT COUNT(*) runs, COALESCE(SUM(rule_hit),0) rule_hits, COALESCE(SUM(model_calls),0) model_calls,
                         COALESCE(SUM(tokens),0) tokens, COALESCE(SUM(cost),0) cost,
                         COALESCE(SUM(auto_sent),0) auto_sent, COALESCE(ROUND(AVG(latency_ms)),0) avg_latency
                    FROM ai_run_log WHERE created_at >= ?`, [since]),
        db.query(`SELECT COUNT(*) c, COALESCE(SUM(overridden),0) ov FROM ai_run_log
                   WHERE kind='conclude' AND created_at >= ?`, [since]),
        db.query(`SELECT DATE(created_at) d, COUNT(*) total, COALESCE(SUM(auto_handled),0) auto,
                         COALESCE(SUM(is_emergency),0) emergency
                    FROM consult_thread WHERE created_at >= ? GROUP BY DATE(created_at) ORDER BY d`, [since]),
        db.query(`SELECT HOUR(created_at) h, COUNT(*) c FROM consult_thread
                   WHERE created_at >= ? GROUP BY HOUR(created_at)`, [since]),
        db.query(`SELECT channel, COUNT(*) c, COALESCE(SUM(auto_handled),0) auto, COALESCE(SUM(is_emergency),0) em
                    FROM consult_thread WHERE created_at >= ? GROUP BY channel ORDER BY c DESC`, [since]),
        db.query(`SELECT priority, COUNT(*) c FROM consult_thread
                   WHERE created_at >= ? GROUP BY priority ORDER BY priority`, [since]),
        db.query(`SELECT query_text q, COUNT(*) c FROM ai_run_log
                   WHERE kind='no_faq' AND created_at >= ? AND query_text IS NOT NULL AND query_text <> ''
                   GROUP BY query_text ORDER BY c DESC, q LIMIT 10`, [since]),
        db.query(`SELECT COALESCE(SUM(hit_count),0) hits, COUNT(*) entries, COALESCE(SUM(enabled=1),0) enabled FROM faq_kb`),
        db.query(`SELECT id, question, category, hit_count FROM faq_kb WHERE hit_count > 0 ORDER BY hit_count DESC LIMIT 5`),
        db.query(`SELECT COUNT(*) total, COALESCE(SUM(conflict_flag=1),0) conflicts,
                         COALESCE(SUM(status='待确认'),0) pending_confirm, COALESCE(SUM(status='已确认'),0) confirmed,
                         COALESCE(SUM(status='已到院'),0) arrived, COALESCE(SUM(status='就诊中'),0) in_consult,
                         COALESCE(SUM(status='已完成'),0) completed, COALESCE(SUM(status='爽约'),0) no_show
                    FROM work_order WHERE created_at >= ?`, [since]),
        db.query(`SELECT channel, COUNT(*) c FROM work_order WHERE created_at >= ? GROUP BY channel ORDER BY c DESC`, [since]),
        db.query(`SELECT COALESCE(no_show_reason,'未说明') reason, COUNT(*) c FROM work_order
                   WHERE status='爽约' GROUP BY no_show_reason ORDER BY c DESC`),
        db.query(`SELECT COUNT(*) total, COALESCE(ROUND(AVG(completeness)),0) avg_completeness,
                         COALESCE(SUM(status='已完整'),0) complete, COALESCE(SUM(flagged=1),0) flagged
                    FROM intake_form WHERE created_at >= ?`, [since])
    ]);

    // 补齐近 N 天的日期（没有咨询的日子也显示 0）
    const dayMap = new Map();
    dailyRows.forEach(r => dayMap.set(ymd(r.d), r));
    const daily = [];
    for (let i = 0; i < days; i++) {
        const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
        const key = ymd(d);
        const r = dayMap.get(key);
        daily.push({
            date: key, label: `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
            total: r ? num(r.total) : 0, auto: r ? num(r.auto) : 0, emergency: r ? num(r.emergency) : 0
        });
    }
    const hourMap = new Map(hourRows.map(r => [Number(r.h), num(r.c)]));
    const hourly = [];
    for (let h = 0; h < 24; h++) hourly.push({ hour: h, count: hourMap.get(h) || 0 });

    const w = woAgg[0] || {};
    const completed = num(w.completed), noShow = num(w.no_show);
    const closed = completed + noShow;

    const total = num(tAgg[0].total);
    const auto = num(tAgg[0].auto);
    const intakeTotal = num(intakeAgg[0].total);
    const intakeComplete = num(intakeAgg[0].complete);
    const concluded = num(concl.c), overridden = num(concl.ov);

    return {
        days, since,
        consult: {
            total, auto_handled: auto, auto_rate: pct(auto, total),
            emergency: num(tAgg[0].emergency), pending: num(tAgg[0].pending), escalated: num(tAgg[0].escalated),
            night: num(tAgg[0].night), followup: num(tAgg[0].followup),
            pending_now: num(tNow.pending_now), escalated_now: num(tNow.escalated_now),
            night_pending: num(tNow.night_pending), p0_open: num(tNow.p0_open), auto_done: num(tNow.auto_done),
            concluded, overridden, override_rate: pct(overridden, concluded)
        },
        workorders: {
            total: num(w.total), conflicts: num(w.conflicts), pending_confirm: num(w.pending_confirm),
            confirmed: num(w.confirmed), arrived: num(w.arrived), in_consult: num(w.in_consult),
            completed, no_show: noShow, no_show_rate: pct(noShow, closed),
            by_channel: woChanRows.map(r => ({ channel: r.channel, count: num(r.c) })),
            no_show_reasons: noShowRows.map(r => ({ reason: r.reason, count: num(r.c) }))
        },
        intake: {
            total: intakeTotal, complete: intakeComplete, complete_rate: pct(intakeComplete, intakeTotal),
            avg_completeness: num(intakeAgg[0].avg_completeness), flagged: num(intakeAgg[0].flagged)
        },
        ai: {
            runs: num(logAgg[0].runs), rule_hits: num(logAgg[0].rule_hits),
            model_calls: num(logAgg[0].model_calls), tokens: num(logAgg[0].tokens),
            cost: Number(logAgg[0].cost) || 0, auto_sent: num(logAgg[0].auto_sent),
            avg_latency_ms: num(logAgg[0].avg_latency),
            faq_hits: num(faqAgg[0].hits), faq_entries: num(faqAgg[0].entries), faq_enabled: num(faqAgg[0].enabled),
            top_faq: topFaq.map(r => ({ id: r.id, question: r.question, category: r.category, hit_count: num(r.hit_count) }))
        },
        trends: {
            daily, hourly,
            channels: chanRows.map(r => ({ channel: r.channel, count: num(r.c), auto: num(r.auto), emergency: num(r.em) })),
            priorities: prioRows.map(r => ({ priority: r.priority, count: num(r.c) })),
            missed: missRows.map(r => ({ query: r.q, count: num(r.c) }))
        },
        generatedAt: new Date().toISOString()
    };
}

/** 夜间接待晨报：统计夜间托管窗口内收到的咨询，供前台早上一次性跟进 */
async function getMorningReport(dateStr) {
    const st = await settingsSvc.getSettings();
    let date = String(dateStr || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        const n = new Date();
        date = `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`;
    }
    const [y, m, d] = date.split('-').map(Number);
    const startHm = st.night_start || '21:00';
    const endHm = st.night_end || '09:00';
    const toMin = s => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
    const dur = ((toMin(endHm) - toMin(startHm)) + 1440) % 1440 || 720;
    const end = new Date(y, m - 1, d, Number(endHm.slice(0, 2)), Number(endHm.slice(3, 5)), 0);
    const start = new Date(end.getTime() - dur * 60000);

    const [rows] = await db.query(
        `SELECT id, channel, contact_name, phone, owner_id, pet_id, pet_name, status, priority, dept,
                service_type, is_emergency, auto_handled, triage_stage, summary, needs_followup,
                draft_reply, created_at, last_message_at
           FROM consult_thread
          WHERE is_night = 1 AND created_at >= ? AND created_at <= ?
       ORDER BY FIELD(priority,'P0','P1','P2','P3'), FIELD(status,'escalated','pending','done','closed'), id DESC`,
        [fmtLocal(start), fmtLocal(end)]);

    const items = rows.map(r => ({
        id: r.id, channel: r.channel, contact_name: r.contact_name, phone: r.phone,
        pet_name: r.pet_name, status: r.status, priority: r.priority, dept: r.dept,
        service_type: r.service_type, is_emergency: !!r.is_emergency,
        auto_handled: !!r.auto_handled, triage_stage: r.triage_stage, summary: r.summary,
        needs_followup: !!r.needs_followup, draft_reply: r.draft_reply, created_at: r.created_at
    }));
    const emergencies = items.filter(i => i.is_emergency);
    const followups = items.filter(i => i.needs_followup && i.status !== 'closed');
    const autoDone = items.filter(i => i.auto_handled);

    return {
        date,
        window: { start: fmtLocal(start), end: fmtLocal(end), night_start: startHm, night_end: endHm },
        counts: {
            total: items.length, auto_done: autoDone.length,
            emergency: emergencies.length, escalated: items.filter(i => i.status === 'escalated').length,
            followup: followups.length, done: items.filter(i => i.status === 'done').length
        },
        items, emergencies, followups,
        generatedAt: new Date().toISOString()
    };
}

module.exports = { getOverview, getMorningReport };
