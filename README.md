# ClawLog

ClawLog 是一个给 AI Agent 任务“去黑盒化”的可视化看板：
- 后端：FastAPI + SQLite（状态存储、SSE 事件流、soft-stop 控制）
- 前端：React + TypeScript（网页/手机端自适应）
- 配套脚本/Skill：把 Agent 的步骤更新、心跳、停止信号标准化

适用场景：
- OpenClaw / Codex / 自建 Agent 执行长任务时，实时查看进度
- 任务可中断（soft stop），并让 Agent 在安全边界停下
- 把“步骤计划 + 执行摘要”沉淀到外部状态，不占对话上下文

## 功能概览

- 任务管理
  - 创建任务（多步骤）
  - 最近任务列表、筛选、搜索
  - 更名、删除
- 执行可视化
  - 步骤状态：`pending | running | done | failed | interrupted`
  - 任务状态自动派生
  - 最近摘要、进度条、最后心跳时间
- 实时同步
  - SSE 推送：`/api/tasks/{task_id}/events/stream`
  - 前端自动轮询兜底（SSE 异常时仍自动刷新）
- 软中断控制
  - 面板一键 soft stop
  - Agent 通过控制接口轮询并在安全点 `ack`

## 仓库结构

```text
ClawLog/
├─ apps/
│  ├─ api/                 # FastAPI 服务
│  │  └─ app/
│  └─ web/                 # React + Vite 前端
├─ skills/
│  └─ clawlog-status-sync/ # Agent skill 与脚本（推荐）
├─ tools/                  # 独立脚本（与 skill 脚本能力类似）
├─ var/                    # 默认 SQLite 数据目录
└─ docs/                   # 设计文档
```

## 本地开发（快速开始）

### 1) 启动 API

要求：Python 3.9+

```bash
cd apps/api
python3 -m venv .venv
source .venv/bin/activate
pip install -U pip
pip install -e .
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

健康检查：

```bash
curl http://127.0.0.1:8000/api/healthz
```

### 2) 启动 Web

要求：Node.js 18+（建议 20+）

```bash
cd apps/web
npm install
npm run dev
```

打开：
- 前端：[http://127.0.0.1:5173](http://127.0.0.1:5173)
- API 文档（Swagger）：[http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs)

### 3) Makefile（可选）

在仓库根目录：

```bash
make dev-api
make dev-web
```

## 使用方式

### A. 纯前端操作

1. 在左侧“创建任务”输入标题和步骤（每行一个）
2. 选中任务后，右侧查看进度、下一步、执行记录
3. 点击“软停止”发送 soft-stop 请求

### B. Agent / Skill 接入（推荐）

> 推荐使用 `skills/clawlog-status-sync`，让 Agent 每完成一个逻辑块就上报一次。

#### 创建任务

```bash
python3 skills/clawlog-status-sync/scripts/create_task.py \
  --base-url http://127.0.0.1:8000 \
  --title "部署 Nginx 服务" \
  --step "检查本地环境" \
  --step "编写配置文件" \
  --step "启动并测试"
```

返回 JSON 中会包含 `task_id` 和每个 `step_id`。

#### 更新步骤/心跳

```bash
python3 skills/clawlog-status-sync/scripts/update_status.py \
  --base-url http://127.0.0.1:8000 \
  --task-id <TASK_ID> \
  --step-id <STEP_ID> \
  --step-status running \
  --step-summary "开始执行"
```

```bash
python3 skills/clawlog-status-sync/scripts/update_status.py \
  --base-url http://127.0.0.1:8000 \
  --task-id <TASK_ID> \
  --heartbeat \
  --heartbeat-summary "正在处理配置模板"
```

#### soft-stop 检查与确认

```bash
python3 skills/clawlog-status-sync/scripts/update_status.py \
  --base-url http://127.0.0.1:8000 \
  --task-id <TASK_ID> \
  --check-interrupt
```

- 若返回码 `20`，表示收到停止请求。

```bash
python3 skills/clawlog-status-sync/scripts/update_status.py \
  --base-url http://127.0.0.1:8000 \
  --task-id <TASK_ID> \
  --ack-interrupt \
  --ack-summary "已在安全边界停止"
```

## 关键 API

- `POST /api/tasks` 创建任务
- `GET /api/tasks` 最近任务
- `GET /api/tasks/{task_id}` 任务详情
- `PATCH /api/tasks/{task_id}` 修改标题
- `DELETE /api/tasks/{task_id}` 删除任务
- `POST /api/tasks/{task_id}/heartbeat` 心跳
- `POST /api/tasks/{task_id}/steps/{step_id}` 更新步骤
- `POST /api/tasks/{task_id}/interrupt` 请求软停止
- `GET /api/tasks/{task_id}/control` 读取中断控制状态
- `POST /api/tasks/{task_id}/interrupt/ack` 确认中断
- `GET /api/tasks/{task_id}/events/stream` SSE 事件流

完整字段可查看：`skills/clawlog-status-sync/references/api-contract.md`

## 环境变量

API（`apps/api/app/config.py`）：

- `CLAWLOG_DATA_DIR`：数据目录（默认 `repo/var`）
- `CLAWLOG_DB_PATH`：SQLite 文件路径（默认 `CLAWLOG_DATA_DIR/clawlog.db`）
- `CLAWLOG_ALLOWED_ORIGINS`：CORS 白名单，逗号分隔（默认 `*`）
- `CLAWLOG_SSE_POLL_SECONDS`：SSE 轮询间隔秒数（默认 `1.0`，最小 `0.25`）

Web：

- `VITE_API_BASE_URL`：前端请求 API 基地址（默认 `http://localhost:8000`）

例如：

```bash
# API
export CLAWLOG_ALLOWED_ORIGINS="https://clawlog.example.com"
export CLAWLOG_DB_PATH="/srv/clawlog/data/clawlog.db"

# Web
export VITE_API_BASE_URL="https://clawlog.example.com"
```

## 部署指南（生产）

下面是最常见的“单机 + Nginx”部署。

### 1) 构建前端

```bash
cd apps/web
npm ci
npm run build
```

构建产物：`apps/web/dist`

### 2) 启动 API（建议 systemd 托管）

```bash
cd apps/api
python3 -m venv .venv
source .venv/bin/activate
pip install -U pip
pip install -e .

export CLAWLOG_ALLOWED_ORIGINS="https://clawlog.example.com"
export CLAWLOG_DB_PATH="/srv/clawlog/data/clawlog.db"

uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 2
```

### 3) Nginx 反向代理与静态站点

```nginx
server {
    listen 80;
    server_name clawlog.example.com;

    root /path/to/ClawLog/apps/web/dist;
    index index.html;

    # 前端 SPA
    location / {
        try_files $uri /index.html;
    }

    # API + SSE
    location /api/ {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # SSE 需要关闭缓冲
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
    }
}
```

### 4) HTTPS（建议）

- 使用 Let’s Encrypt（certbot）或 Cloudflare Tunnel
- 开启 HTTPS 后，将 `VITE_API_BASE_URL` 指向 HTTPS 域名

## 行为说明（当前版本）

- 任务状态派生规则：
  - 任一步骤 `failed` => 任务 `failed`
  - 全部步骤 `done` => 任务 `done`
  - 其余通常为 `running/pending/interrupted`
- `interrupt` 为“软停止请求”，Agent 应在安全边界自行确认 `ack`

## 常见问题

### 前端看起来“没实时更新”

请先检查：
- 任务详情中是否显示 `同步连接：已连接`
- 任务详情中是否显示 `自动刷新：正常`
- `VITE_API_BASE_URL` 是否指向当前 API
- 浏览器是否加载到最新前端（建议硬刷新）

### 数据文件在哪里

默认在：`var/clawlog.db`。
可通过 `CLAWLOG_DB_PATH` 改路径。

## 许可证

[MIT](./LICENSE)
