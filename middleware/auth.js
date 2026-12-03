const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'pet-hospital-dev-secret-change-me';

/**
 * 校验请求头里的 Bearer Token。
 *
 * 系统里有两类身份，靠 token 里的 kind 区分：
 *   kind = 'staff'  员工（user 表），带 userId / role（管理员、医生、前台、药房）
 *   kind = 'owner'  宠物主人（owner 表），带 ownerId
 * 老 token 没有 kind 字段，默认按员工处理，避免升级后现有登录态全部失效。
 */
function requireAuth(req, res, next) {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : (req.query.token || '');

    if (!token) {
        return res.status(401).json({ error: '未登录或登录已过期，请重新登录' });
    }

    try {
        req.user = jwt.verify(token, JWT_SECRET);
        if (!req.user.kind) req.user.kind = 'staff';
        next();
    } catch (err) {
        const msg = err.name === 'TokenExpiredError' ? '登录已过期，请重新登录' : '登录凭证无效，请重新登录';
        return res.status(401).json({ error: msg });
    }
}

/** 仅员工（后台各管理模块）可访问 */
function requireStaff(req, res, next) {
    if (!req.user) return res.status(401).json({ error: '未登录' });
    if (req.user.kind !== 'staff') {
        return res.status(403).json({ error: '该功能仅限医院工作人员使用' });
    }
    next();
}

/** 仅宠物主人（自助端）可访问 */
function requireOwner(req, res, next) {
    if (!req.user) return res.status(401).json({ error: '未登录' });
    if (req.user.kind !== 'owner' || !req.user.ownerId) {
        return res.status(403).json({ error: '请先以宠物主人身份登录' });
    }
    next();
}

/**
 * 角色白名单。用法：requireRole('管理员', '前台')
 * 只对员工生效——主人身份不走这套角色体系。
 */
function requireRole(...roles) {
    return (req, res, next) => {
        if (!req.user) return res.status(401).json({ error: '未登录' });
        if (req.user.kind !== 'staff') {
            return res.status(403).json({ error: '该操作需要医院工作人员权限' });
        }
        if (!roles.includes(req.user.role)) {
            return res.status(403).json({ error: `该操作需要「${roles.join('/')}」权限` });
        }
        next();
    };
}

module.exports = { requireAuth, requireStaff, requireOwner, requireRole, JWT_SECRET };
