"""Dify 控制台 API 客户端（仅本地开发用）。

Dify 控制台接口需要两样东西：
1. 登录后拿到的 access_token / refresh_token Cookie；
2. csrf_token Cookie 对应的 X-CSRF-Token 请求头，否则一律 401。
urllib 的 cookiejar 会自动管理 Cookie，这里只额外补 CSRF 头。

用法：
    python scripts/dify_admin.py apps        # 列出应用
    python scripts/dify_admin.py datasets    # 列出知识库
"""
import base64
import http.cookiejar
import json
import urllib.error
import urllib.request

BASE = "http://localhost/console/api"
EMAIL = "dengbujianshi@qq.com"
PASSWORD = "12345678A"

_jar = http.cookiejar.CookieJar()
_opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(_jar))
_logged_in = False


def _csrf():
    for c in _jar:
        if c.name == "csrf_token":
            return c.value
    return ""


def call(method, path, body=None, timeout=180):
    """调用控制台接口，返回 (status, json_or_text)。"""
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    token = _csrf()
    if token:
        req.add_header("X-CSRF-Token", token)
    try:
        with _opener.open(req, timeout=timeout) as r:
            raw = r.read().decode()
            return r.status, (json.loads(raw) if raw.strip() else None)
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, raw


def login():
    global _logged_in
    if _logged_in:
        return True
    pwd = base64.b64encode(PASSWORD.encode()).decode()   # Dify 的密码字段是 base64
    st, data = call("POST", "/login", {
        "email": EMAIL, "password": pwd,
        "language": "zh-Hans", "remember_me": True,
    })
    _logged_in = st == 200
    return _logged_in


def get(path):
    login()
    return call("GET", path)


def post(path, body):
    login()
    return call("POST", path, body)


def patch(path, body):
    login()
    return call("PATCH", path, body)


if __name__ == "__main__":
    import sys

    login()
    what = sys.argv[1] if len(sys.argv) > 1 else "apps"
    if what == "apps":
        st, d = get("/apps?page=1&limit=50")
        for a in (d or {}).get("data", []):
            print(a["id"], a["mode"], a["name"])
    elif what == "datasets":
        st, d = get("/datasets?page=1&limit=50")
        for a in (d or {}).get("data", []):
            print(a["id"], a.get("name"), a.get("document_count"))
    else:
        print(get("/" + what))
