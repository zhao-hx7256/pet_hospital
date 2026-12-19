/* ============================================================
   宠物医院管理系统 - 前端公共模块
   解决原来的几个通病：
   1. 每个页面各写一份 fetch，出错时 res.json() 解析 HTML 直接崩
   2. 请求从不带 token，后端等于没有鉴权
   3. 数据直接拼进 innerHTML，存在 XSS
   4. 金额/日期格式各写各的，口径不一
   ============================================================ */
(function (global) {
    'use strict';

    // 统一接口地址：同源部署时自动跟随当前域名，避免写死 localhost
    const ORIGIN = location.protocol === 'file:' ? 'http://localhost:3000' : location.origin;
    const API_URL = ORIGIN + '/api';

    /* ------------------------- 登录态 ------------------------- */
    const token = () => localStorage.getItem('token');
    const currentUser = () => ({
        name: localStorage.getItem('name') || '用户',
        role: localStorage.getItem('role') || ''
    });

    function logout() {
        localStorage.clear();
        location.href = 'staff.html?v=20261219d';
    }

    /* ------------------------- 请求封装 ------------------------- */
    async function api(path, options) {
        const opt = options || {};
        const headers = {};
        if (token()) headers.Authorization = 'Bearer ' + token();
        if (opt.body !== undefined) headers['Content-Type'] = 'application/json';

        let res;
        try {
            res = await fetch(API_URL + path, {
                method: opt.method || 'GET',
                headers: headers,
                body: opt.body === undefined ? undefined : JSON.stringify(opt.body)
            });
        } catch (e) {
            throw new Error('无法连接服务器，请确认后端已启动（node app.js）');
        }

        if (res.status === 401) {
            localStorage.clear();
            location.href = 'staff.html?v=20261219d';
            throw new Error('登录已过期，请重新登录');
        }

        const text = await res.text();
        let data = null;
        if (text) {
            try { data = JSON.parse(text); } catch (e) {
                throw new Error('服务器返回了无法解析的内容（HTTP ' + res.status + '）');
            }
        }

        if (!res.ok) {
            const err = new Error((data && (data.error || data.msg)) || ('请求失败（HTTP ' + res.status + '）'));
            err.status = res.status;
            err.data = data;
            throw err;
        }
        return data;
    }

    /* ------------------------- 轻提示 ------------------------- */
    function toastBox() {
        let box = document.getElementById('toastBox');
        if (!box) {
            box = document.createElement('div');
            box.id = 'toastBox';
            document.body.appendChild(box);
        }
        return box;
    }

    function toast(msg, type) {
        const box = toastBox();
        const el = document.createElement('div');
        el.className = 'toast ' + (type || 'info');
        el.textContent = msg;
        box.appendChild(el);
        setTimeout(function () {
            el.style.transition = 'opacity .3s';
            el.style.opacity = '0';
            setTimeout(function () { el.remove(); }, 300);
        }, type === 'error' ? 4200 : 2600);
    }

    /* ------------------------- 格式化 ------------------------- */
    function escapeHtml(v) {
        if (v === null || v === undefined) return '';
        return String(v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function money(v) {
        const n = Number(v);
        if (!isFinite(n)) return '¥0.00';
        return '¥' + n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }

    function pad(n) { return n < 10 ? '0' + n : '' + n; }

    function fmtDate(v) {
        if (!v) return '-';
        const d = new Date(v);
        if (isNaN(d)) return '-';
        return d.getFullYear() + '/' + pad(d.getMonth() + 1) + '/' + pad(d.getDate());
    }

    function fmtDateTime(v) {
        if (!v) return '-';
        const d = new Date(v);
        if (isNaN(d)) return '-';
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
            ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    }

    /** 转成 <input type="datetime-local"> 需要的本地时间格式 */
    function toLocalInput(d) {
        const t = d ? new Date(d) : new Date();
        return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()) +
            'T' + pad(t.getHours()) + ':' + pad(t.getMinutes());
    }

    /* ------------------------- 侧边栏 ------------------------- */
    // roles：哪些员工角色能看到这一项。不写 = 所有员工可见。
    // 前端只是"不显示"，真正的拦截在后端 requireRole / requireStaff。
    const MENU = [
        {
            group: '概览', items: [
                { key: 'dashboard', icon: '📊', text: '经营驾驶舱', href: 'dashboard.html?v=20261219d' }
            ]
        },
        {
            group: '院内接待', items: [
                { key: 'consult', icon: '💬', text: '咨询工作台', href: 'consult.html?v=20261219d', roles: ['管理员', '前台', '医生'] },
                { key: 'workorders', icon: '🗂️', text: '预约工单', href: 'workorders.html?v=20261219d', roles: ['管理员', '前台'] },
                { key: 'intake', icon: '📝', text: '预检单', href: 'intake.html?v=20261219d', roles: ['管理员', '前台', '医生'] },
                { key: 'queue', icon: '📢', text: '叫号工作台', href: 'queue.html?v=20261219d', roles: ['管理员', '前台', '医生'] }
            ]
        },
        {
            group: '业务办理', items: [
                { key: 'appointments', icon: '📅', text: '预约管理', href: 'appointments.html?v=20261219d', roles: ['管理员', '前台', '医生'] },
                { key: 'records', icon: '📋', text: '就诊记录', href: 'records.html?v=20261219d', roles: ['管理员', '前台', '医生'] },
                { key: 'bills', icon: '💰', text: '收费管理', href: 'bills.html?v=20261219d', roles: ['管理员', '前台'] }
            ]
        },
        {
            group: '档案与药房', items: [
                { key: 'owners', icon: '👤', text: '主人管理', href: 'owners.html?v=20261219d', roles: ['管理员', '前台'] },
                { key: 'pets', icon: '🐾', text: '宠物管理', href: 'pets.html?v=20261219d', roles: ['管理员', '前台', '医生'] },
                { key: 'doctors', icon: '🩺', text: '医生管理', href: 'doctors.html?v=20261219d', roles: ['管理员'] },
                { key: 'medicines', icon: '💊', text: '药品库存', href: 'medicines.html?v=20261219d', roles: ['管理员', '药房管理员'] }
            ]
        },
        {
            group: '规则设置', items: [
                { key: 'settings', icon: '⚙️', text: '规则与知识', href: 'settings.html?v=20261219d', roles: ['管理员', '前台'] }
            ]
        }
    ];

    /** 当前角色能否看到某个菜单项 */
    function canSee(key, role) {
        for (let i = 0; i < MENU.length; i++) {
            for (let j = 0; j < MENU[i].items.length; j++) {
                const it = MENU[i].items[j];
                if (it.key === key) return !it.roles || it.roles.indexOf(role) >= 0;
            }
        }
        return true;
    }

    function renderSidebar(active) {
        const box = document.getElementById('sidebar');
        if (!box) return;
        const role = currentUser().role;

        const html = MENU.map(function (g) {
            const items = g.items.filter(function (it) { return canSee(it.key, role); });
            if (!items.length) return '';   // 整组都看不到就不显示组标题
            return '<div class="menu-group">' + g.group + '</div>' + items.map(function (it) {
                return '<div class="menu-item' + (it.key === active ? ' active' : '') +
                    '" data-href="' + it.href + '">' + it.icon + ' ' + it.text + '</div>';
            }).join('');
        }).join('');

        box.innerHTML = html;

        box.querySelectorAll('.menu-item').forEach(function (el) {
            el.addEventListener('click', function () { location.href = el.dataset.href; });
        });
    }

    /**
     * 弹窗通用关闭：✕ / [data-close] / 点遮罩空白处 / Esc
     * 用事件委托统一绑一次，页面里新增的弹窗不用再各自写绑定（之前 queue.html 就是漏写导致关不掉）
     */
    let modalBound = false;
    function bindModalDismiss() {
        if (modalBound) return;
        modalBound = true;

        document.addEventListener('click', function (e) {
            const hit = e.target.closest('[data-close]');
            if (hit) {
                const m = hit.closest('.modal');
                if (m) m.classList.remove('active');
                return;
            }
            // 只有点在遮罩本身才关，点内容区不关
            if (e.target.classList.contains('modal')) e.target.classList.remove('active');
        });

        document.addEventListener('keydown', function (e) {
            if (e.key !== 'Escape') return;
            const open = document.querySelector('.modal.active');
            if (open) open.classList.remove('active');
        });
    }

    /** 页面初始化：登录校验 + 用户信息 + 侧边栏 */
    function initPage(active) {
        if (!token()) {
            location.href = 'staff.html?v=20261219d';
            return false;
        }
        const user = currentUser();

        // 主人登录后不该进后台，统一送回自助端
        if (user.role === '主人') {
            location.href = 'portal.html?v=20261219d';
            return false;
        }

        // 当前角色无权访问这个页面时，直接送回控制台，而不是显示一个空壳
        if (active && !canSee(active, user.role)) {
            location.href = 'dashboard.html?v=20261219d';
            return false;
        }

        const nameEl = document.getElementById('userName');
        if (nameEl) nameEl.textContent = user.name;
        const roleEl = document.getElementById('userRole');
        if (roleEl) roleEl.textContent = user.role;
        renderSidebar(active);
        bindModalDismiss();

        const out = document.querySelector('.logout');
        if (out) out.addEventListener('click', logout);
        return true;
    }

    /* ------------------------- 常用交互 ------------------------- */
    /** 删除：后端返回 needCascade / needUnbind 时二次确认后重试 */
    async function removeWithConfirm(url, tip) {
        try {
            const r = await api(url, { method: 'DELETE' });
            toast((r && r.msg) || '删除成功', 'success');
            return true;
        } catch (err) {
            if (err.data && (err.data.needCascade || err.data.needUnbind)) {
                if (!confirm(err.data.error + '\n\n' + (tip || '确定要继续吗？'))) return false;
                const flag = err.data.needUnbind ? 'unbind=1' : 'cascade=1';
                const r2 = await api(url + (url.indexOf('?') >= 0 ? '&' : '?') + flag, { method: 'DELETE' });
                toast((r2 && r2.msg) || '删除成功', 'success');
                return true;
            }
            throw err;
        }
    }

    function openModal(id) { document.getElementById(id).classList.add('active'); }
    function closeModal(id) { document.getElementById(id).classList.remove('active'); }

    /** 让表格空数据时有提示，而不是一片空白 */
    function renderEmpty(tbody, cols, text) {
        tbody.innerHTML = '<tr><td colspan="' + cols + '" class="empty">' + (text || '暂无数据') + '</td></tr>';
    }

    /**
     * 渲染分页条。data 传接口返回的 { rows, total, page, pageSize }，
     * onChange(page) 在点上一页/下一页时回调。只有一页时自动隐藏。
     */
    function renderPager(el, data, onChange) {
        if (!el) return;
        const total = Number(data && data.total) || 0;
        const size = Number(data && data.pageSize) || 0;
        const page = Number(data && data.page) || 1;
        if (!size || total <= size) { el.innerHTML = ''; el.style.display = 'none'; return; }

        const pages = Math.max(1, Math.ceil(total / size));
        el.style.display = 'flex';
        el.innerHTML =
            '<span>共 <b>' + total + '</b> 条 · 第 ' + page + ' / ' + pages + ' 页</span>' +
            '<span class="pager-btns">' +
            '<button type="button" data-go="' + (page - 1) + '"' + (page <= 1 ? ' disabled' : '') + '>上一页</button>' +
            '<button type="button" data-go="' + (page + 1) + '"' + (page >= pages ? ' disabled' : '') + '>下一页</button>' +
            '</span>';

        el.querySelectorAll('[data-go]').forEach(function (b) {
            b.addEventListener('click', function () {
                const p = Number(b.dataset.go);
                if (p >= 1 && p <= pages && p !== page) onChange(p);
            });
        });
    }

    global.App = {
        API_URL: API_URL,
        api: api,
        token: token,
        currentUser: currentUser,
        logout: logout,
        toast: toast,
        escapeHtml: escapeHtml,
        money: money,
        fmtDate: fmtDate,
        fmtDateTime: fmtDateTime,
        toLocalInput: toLocalInput,
        initPage: initPage,
        renderSidebar: renderSidebar,
        removeWithConfirm: removeWithConfirm,
        openModal: openModal,
        closeModal: closeModal,
        renderEmpty: renderEmpty,
        renderPager: renderPager
    };
})(window);
