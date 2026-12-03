const mysql = require('mysql2/promise');

// 数据库配置：优先读环境变量，方便换机器 / 部署时不改代码
//
// 本地 MySQL 与 TiDB Cloud 的差异都在这里吃掉：
//   1. TiDB Serverless 强制 TLS，用 DB_SSL=true 打开；
//   2. TiDB 会断开空闲约 340 秒的连接，所以连接池的 idleTimeout 设成 60 秒，
//      在服务端踢掉之前先自己回收，否则会拿到已关闭的连接（偶发 ECONNRESET）。
//      注意：mysql2 3.x 没有实现 maxLifetime，写了也不生效（只会在启动时告警），
//      空闲回收靠 idleTimeout + enableKeepAlive；
//   3. TiDB 的用户名带实例前缀（形如 3pTAoNNegb47Uc8.root），照填即可。
const useSSL = String(process.env.DB_SSL || '').toLowerCase() === 'true';

const pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '123456',
    database: process.env.DB_NAME || 'pet_hospital',
    port: Number(process.env.DB_PORT) || 3306,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    charset: 'utf8mb4',
    // 云上按需打开；本地 MySQL 不开 SSL
    ssl: useSSL ? { minVersion: 'TLSv1.2', rejectUnauthorized: true } : undefined,
    maxIdle: 4,
    idleTimeout: 60000,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
});

// 启动时做一次连通性自检，避免等到第一个请求才发现连不上库
pool.getConnection()
    .then(conn => {
        console.log(`[DB] 连接成功 -> ${process.env.DB_NAME || 'pet_hospital'}` +
            (useSSL ? '（TLS）' : ''));
        conn.release();
    })
    .catch(err => {
        console.error('[DB] 连接失败：', err.code || err.message);
        console.error('[DB] 请检查 MySQL 是否启动、config/db.js 中的账号密码是否正确');
    });

module.exports = pool;
