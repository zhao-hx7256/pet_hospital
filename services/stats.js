/**
 * 统计口径的唯一实现。
 * 控制台、收费管理、AI 数据分析助手都从这里取数，
 * 避免「同一个数字在三个地方算出三个结果」。
 */
const db = require('../config/db');

const LOW_STOCK_THRESHOLD = 10;
const EXPIRING_DAYS = 30;

// 收入口径：优先用收款时间，没收款时间才退回开单时间
const incomeExpr = 'COALESCE(paid_at, created_at)';

async function getStats() {
    const [
        [todayApps], [yesterdayApps], [pendingApps], [completedApps],
        [pets], [owners], [doctors],
        [meds], [monthIncome], [lastMonthIncome], [todayIncome], [unpaid],
        [recent], [trend]
    ] = await Promise.all([
        db.query('SELECT COUNT(*) AS c FROM appointment WHERE DATE(appoint_time)=CURDATE()'),
        db.query('SELECT COUNT(*) AS c FROM appointment WHERE DATE(appoint_time)=CURDATE() - INTERVAL 1 DAY'),
        db.query("SELECT COUNT(*) AS c FROM appointment WHERE status='待就诊'"),
        db.query("SELECT COUNT(*) AS c FROM appointment WHERE status='已完成'"),
        db.query('SELECT COUNT(*) AS c FROM pet'),
        db.query('SELECT COUNT(*) AS c FROM owner'),
        db.query('SELECT COUNT(*) AS c FROM doctor'),
        db.query(`
            SELECT
              SUM(expire_date IS NOT NULL AND DATEDIFF(expire_date, CURDATE()) < 0) AS expired,
              SUM(expire_date IS NOT NULL AND DATEDIFF(expire_date, CURDATE()) BETWEEN 0 AND ?) AS expiring,
              SUM(stock < ?) AS low_stock
            FROM medicine`, [EXPIRING_DAYS, LOW_STOCK_THRESHOLD]),
        db.query(`SELECT COALESCE(SUM(total_amount),0) AS s FROM bill
                  WHERE pay_status='已支付'
                    AND DATE_FORMAT(${incomeExpr}, '%Y-%m') = DATE_FORMAT(CURDATE(), '%Y-%m')`),
        db.query(`SELECT COALESCE(SUM(total_amount),0) AS s FROM bill
                  WHERE pay_status='已支付'
                    AND DATE_FORMAT(${incomeExpr}, '%Y-%m') = DATE_FORMAT(CURDATE() - INTERVAL 1 MONTH, '%Y-%m')`),
        db.query(`SELECT COALESCE(SUM(total_amount),0) AS s FROM bill
                  WHERE pay_status='已支付' AND DATE(${incomeExpr}) = CURDATE()`),
        db.query(`SELECT COUNT(*) AS c, COALESCE(SUM(total_amount),0) AS s FROM bill WHERE pay_status='未支付'`),
        db.query(`
            SELECT a.id, a.appoint_time, a.service_type, a.status, a.pet_id, a.doc_id,
                   p.pet_name, o.name AS owner_name, d.doc_name AS doctor_name
            FROM appointment a
            LEFT JOIN pet    p ON a.pet_id = p.id
            LEFT JOIN owner  o ON p.owner_id = o.id
            LEFT JOIN doctor d ON a.doc_id = d.id
            ORDER BY a.appoint_time DESC, a.id DESC LIMIT 5`),
        db.query(`
            SELECT DATE_FORMAT(${incomeExpr}, '%Y-%m') AS ym, COALESCE(SUM(total_amount),0) AS amount
            FROM bill WHERE pay_status='已支付'
              AND ${incomeExpr} >= DATE_FORMAT(CURDATE() - INTERVAL 11 MONTH, '%Y-%m-01')
            GROUP BY ym ORDER BY ym`)
    ]);

    const m = meds[0] || {};
    const expired = Number(m.expired || 0);
    const expiring = Number(m.expiring || 0);
    const lowStock = Number(m.low_stock || 0);

    // 用本地时间算当月，避免 UTC 在每月 1 号 08:00 之前算成上个月
    const now = new Date();
    const localMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

    return {
        // 预约
        todayAppointments: Number(todayApps[0].c),
        yesterdayAppointments: Number(yesterdayApps[0].c),
        pendingAppointments: Number(pendingApps[0].c),
        completedAppointments: Number(completedApps[0].c),
        // 基础档案
        totalPets: Number(pets[0].c),
        totalOwners: Number(owners[0].c),
        totalDoctors: Number(doctors[0].c),
        // 库存
        stockAlerts: { expired, expiring, lowStock, total: expired + expiring + lowStock },
        // 金额（元，number 类型，前端不用再 parseFloat）
        monthIncome: Number(monthIncome[0].s),
        lastMonthIncome: Number(lastMonthIncome[0].s),
        todayIncome: Number(todayIncome[0].s),
        unpaidCount: Number(unpaid[0].c),
        unpaidAmount: Number(unpaid[0].s),
        // 明细
        recentAppointments: recent,
        incomeTrend: trend.map(r => ({ month: r.ym, amount: Number(r.amount) })),
        month: localMonth,
        updatedAt: new Date().toISOString()
    };
}

module.exports = { getStats, LOW_STOCK_THRESHOLD, EXPIRING_DAYS };
