# 部署上线手册（完整系统 + 两个 Dify 助手）

目标：把 Express 后端、MySQL 数据、两个 Dify 工作流全部放到公网，作品集里点开就能用。
推荐顺序：**方案 A（免费托管组合，最省事）** → 不行再上 **方案 B（一台服务器全自建）**。

已经准备好的文件：

- `sql/cloud/tidb_import.clean.sql`：从本机当前库重新导出的全量 SQL（16 张表，含 07 工作台 7 张表与演示数据，已去外键、换排序规则，307 KB）。
- `Dockerfile` / `.dockerignore`：应用容器镜像（密钥不进镜像）。
- `render.yaml`：Render Blueprint，一键建免费 Web 服务并列出要填的环境变量。
- `deploy/docker-compose.yml` + `deploy/.env.example`：一台服务器自建 Node + MySQL 用。
- `docs/dsl-cloud/宠物医院-智能导诊-cloud.yml`：可直接导入 Dify Cloud 的 21 节点导诊工作流。
- `docs/knowledge/*.md`：4 篇知识库文档（院内指南 / 科室与医生 / 药品与收费 / 症状分诊手册）。

---

## 方案 A：全托管免费组合（约 20 分钟，需你注册 3 个账号）

组成：**Render Free（跑 Node）+ TiDB Cloud Starter（MySQL 兼容库）+ Dify Cloud 免费版（两个助手）**。
全程免费，但有限制：Render 闲置 15 分钟休眠（首次打开约 30–60 秒）；Dify Cloud 每月 500 次应用运行、一次性 200 AI 额度；海外节点国内访问可能偏慢。

### 第 1 步：建数据库（TiDB Cloud，不用信用卡）

1. 打开 https://tidbcloud.com 注册/登录，Create Cluster → 选 **Starter**（免费），区域选离你近的（如 Singapore / Tokyo），创建后等待就绪。
2. 点 Connect 拿连接信息：`HOST`（形如 `gateway01.xxx.prod.aws.tidbcloud.com`）、`PORT=4000`、`USER`（形如 `2xAbc.root`）、`PASSWORD`。
3. 打开 SQL Editor，先执行：

   ```sql
   CREATE DATABASE IF NOT EXISTS pet_hospital;
   ```

   切到 `pet_hospital` 库后，把 `sql/cloud/tidb_import.clean.sql` 全文导入执行（也可以本地执行：
   `mysql -h <HOST> -P 4000 -u <USER> -p --ssl-mode=REQUIRED pet_hospital < sql/cloud/tidb_import.clean.sql`）。
4. 验证（期望值）：`owner=60`、`pet=200`、`appointment=924`、`consult_thread=34`、`work_order=20`、`intake_form=20`，共 16 张表。

### 第 2 步：配两个 Dify 助手（Dify Cloud 免费版）

1. 打开 https://cloud.dify.ai 注册（选 Sandbox 免费工作空间）。
2. **导诊助手**：工作室 → 导入 DSL → 选 `docs/dsl-cloud/宠物医院-智能导诊-cloud.yml`。
   - 新建知识库（如「宠物医院知识库」），把 `docs/knowledge/` 下 4 篇 md 全部上传；
   - 打开导诊应用，把两个「知识检索」节点里失效的 dataset 重新选成刚建的知识库；
   - 每个 LLM 节点确认模型可用（免费额度内选一个，或换成你自己的模型 key）；
   - 右上角发布 → 访问 API → 创建 API 密钥（`app-` 开头）→ 记作 `DIFY_TRIAGE_KEY`。
3. **问数助手**：新建 **Chatflow**，命名「nlp2sql查询助手」，只需三个节点：
   - Start → LLM → Answer；
   - LLM 系统提示词建议：

     ```text
     你是宠物医院经营数据分析助手。用户消息里已经带了【本院实时数据】。
     只依据这份数据回答，不要编造，也不要假设能查其他数据库。
     金额单位是元、保留两位小数；多个指标用短列表；数据不足时直接说明缺少哪个指标。
     ```

   - 后端会自己把数据摘要拼进 `query`（`POST /api/ai/analysis`），这个应用不需要配置输入变量；
   - 发布 → 访问 API → 创建 API 密钥 → 记作 `DIFY_ANALYSIS_KEY`。
   - 如果本地 Dify 还在：也可以直接在本地 Dify 工作室对原应用「导出 DSL」，再导入 Cloud，更省事。

### 第 3 步：部署应用（Render Free）

1. 打开 https://render.com，用 GitHub 登录（`zhao-hx7256`）。
2. New → **Blueprint** → 选 `pet_hospital` 仓库（`render.yaml` 已在根目录）→ Apply。
3. 在服务的 Environment 页填 5 个变量（其余模板已填好）：
   - `DB_HOST`、`DB_USER`、`DB_PASSWORD`（第 1 步的连接信息；`DB_PORT=4000`、`DB_NAME=pet_hospital`、`DB_SSL=true` 模板已给）
   - `DIFY_TRIAGE_KEY`、`DIFY_ANALYSIS_KEY`（第 2 步的两个 key）
4. 等部署完成，打开 Render 给的 `https://xxx.onrender.com`：
   - 用 `admin / 123456` 登录（先用演示账号；正式对外前改密码）；
   - 控制台 →「经营驾驶舱」有数据；咨询工作台 / 预约工单 / 预检单 / 叫号大屏能打开；
   - 问数助手：驾驶舱右上角「数据分析助手」问「这个月收入和上月比怎么样」；
   - 导诊助手：预约管理或咨询工作台里输入「我家猫尿不出来」应立即命中急症规则（0 次模型调用），再试「绝育手术大概多少钱」。

---

## 方案 B：一台服务器全自建（Oracle Always Free / 轻量云）

适合想长期完整可用、不想受 Dify Cloud 500 次/月限制的情况。

1. 准备一台 2C4G 以上 Linux 服务器（Oracle Always Free 约 2C12G 足够），装 Docker 与 Docker Compose。
2. 服务器上 `git clone https://github.com/zhao-hx7256/pet_hospital.git && cd pet_hospital`。
3. 起应用 + MySQL：`cd deploy && cp .env.example .env`，改 `DB_ROOT_PASSWORD` 与随机 `JWT_SECRET`，然后 `docker compose up -d --build`。首次启动会自动导入 `sql/cloud/tidb_import.clean.sql`。
4. 起 Dify 社区版：按 Dify 官方仓库 `docker/docker-compose.yaml` 部署（和本应用同机即可），在 Dify 里导入导诊 DSL、建知识库、建问数 Chatflow（同方案 A 第 2 步），拿到两个 API key。
5. 在 `deploy/.env` 填 `DIFY_BASE_URL`（同机默认 `http://host.docker.internal/v1`，Dify 的 nginx 映射在宿主机 80 端口）和两个 key，`docker compose up -d` 重启。
6. 打开 `http://服务器IP:3000` 验收。要域名 + HTTPS 的话，前面加一层 Caddy/Nginx 反代到 3000 与 Dify 即可（国内服务器绑域名需备案；香港/新加坡节点不用）。

---

## 上线前安全清单

- [ ] `JWT_SECRET` 用随机串；`DB_PASSWORD` 不要用 `123456`。
- [ ] 演示库是假数据：`OWNER_CODE_DEMO=1` 可以保留（验证码直接返回页面），但不要往线上库放真实手机号/病历。
- [ ] 员工默认密码 `123456` 公开在作品集里：对公网开放前至少改掉 admin 密码，或加一层访问口令 / 限流，避免 `/api/ai/*` 被刷模型额度。
- [ ] 两个 Dify API key 只放平台环境变量，别写进前端或提交到 Git。
- [ ] 定期备份数据库（TiDB 免费版有基础备份；自建 MySQL 记得备份卷）。

## 上线后

- 把作品集 `index.html` 里的在线演示链接换成新地址（静态演示站可以保留作为免登录预览）。
- 把 `README.md` 的演示链接补上完整系统地址。
- 两个 Dify 助手的健康检查：登录后访问 `GET /api/ai/health`，确认 `reachable: true` 且 `keys.triage / keys.analysis` 均为 `true`。
