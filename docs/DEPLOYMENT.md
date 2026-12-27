# MailHub 部署与运维手册

本手册面向 2C2G 及以上配置的 Linux VPS，使用 **Docker Hub 预构建镜像 + Docker Compose** 一键部署 MailHub，并将所有持久化数据直接映射到宿主机项目目录（`./pgdata` 与 `./data`），方便迁移与备份。

> **外部服务保姆级配置手册**：HTTPS 反向代理、Google Cloud Gmail OAuth2、Microsoft Entra ID（Outlook OAuth2）及 Cloudflare Email Routing + Worker 的详细步骤与踩坑说明，请直接阅读 [SETUP_GUIDE.md](./SETUP_GUIDE.md)。

---

## 1. 快速部署（Docker Compose，推荐）

```bash
# 1. 创建部署目录并下载配置文件
mkdir -p /home/mailhub && cd /home/mailhub
curl -fsSLO https://raw.githubusercontent.com/saitomikuya/mailhub/main/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/saitomikuya/mailhub/main/.env.example
cp .env.example .env

# 2. 生成加密密钥与可选的 Webhook 密钥
openssl rand -hex 32   # 填入 .env 的 ENCRYPTION_KEY
openssl rand -hex 24   # 可选：填入 INBOUND_WEBHOOK_SECRET（也可稍后在后台一键生成）

# 3. 编辑 .env（至少修改 POSTGRES_PASSWORD、DATABASE_URL、APP_BASE_URL、ENCRYPTION_KEY）
nano .env

# 4. 拉取镜像并启动
docker compose pull
docker compose up -d
```

> **目录映射说明**：
> - `./pgdata:/var/lib/postgresql/data` — PostgreSQL 数据库文件（账户、规则、邮件索引、审计日志）
> - `./data:/data` — 压缩 `.eml.gz` 原始邮件、附件与 PDF 缓存（容器入口脚本会自动处理 `./data` 目录属主并降权为 `mailhub` 用户运行）

启动后建议先配置 HTTPS 反向代理（见 [SETUP_GUIDE.md](./SETUP_GUIDE.md#site)），再访问 `https://your-domain.com/setup` 创建管理员账号。

> **反向代理提醒**：使用 Nginx（而非内置 Caddy）时，请对 `/api/events` 和 `/api/public/*/stream` 关闭缓冲：
> ```nginx
> proxy_buffering off;
> proxy_cache off;
> proxy_read_timeout 86400s;
> add_header X-Accel-Buffering no;
> ```

---

## 2. Gmail 与 Outlook OAuth2 配置

所有 OAuth 密钥与 Cloudflare Webhook 密钥均可在后台 **「系统设置」(`/admin/settings`)** 中直接可视化填写（AES-256-GCM 加密入库并即时生效，无需修改 `.env` 或重启容器）：

- **Gmail OAuth2（含避免 7 天过期发布正式版）**：见 [SETUP_GUIDE.md#gmail](./SETUP_GUIDE.md#gmail)
- **Outlook OAuth2（含切换目录、权限与长期密码）**：见 [SETUP_GUIDE.md#outlook](./SETUP_GUIDE.md#outlook)
- **Cloudflare Email Routing + Worker**：见 [SETUP_GUIDE.md#cloudflare](./SETUP_GUIDE.md#cloudflare)

### 备选方案：Gmail 应用专用密码（IMAP）
无需创建 Google Cloud 项目：在 Gmail 开启两步验证后生成一个 16 位“应用专用密码”，在 MailHub 后台选择 **IMAP** 模式（`imap.gmail.com:993`, SSL）直接接入。

---

## 3. 批量导入格式（IMAP / XOAUTH2）

在 **邮箱管理 → 添加邮箱 → 批量导入** 粘贴 JSON 对象、数组或 CSV，每次最多 100 个。先点击「检查数据」，确认通过项后再导入。常用邮箱会自动识别 IMAP 服务器。CSV 中含逗号的字段用双引号包裹，字段内的双引号写成两个双引号。

### JSON 格式（推荐，支持 Outlook Refresh Token）
```json
[
  {
    "email": "acc1@outlook.com",
    "groupName": "分组A",
    "host": "outlook.office365.com",
    "authMode": "xoauth2",
    "oauthProvider": "outlook",
    "clientId": "your-client-id",
    "refreshToken": "M.C50..."
  },
  {
    "email": "acc2@gmail.com",
    "groupName": "收据号",
    "host": "imap.gmail.com",
    "authMode": "password",
    "password": "16位应用专用密码"
  }
]
```

### CSV 格式（每行一条）
```csv
user1@gmail.com,16位应用专用密码,imap.gmail.com,Gmail组
```

---

## 4. 邮箱自动转发方案

### 方式 A：总收集邮箱（Catch-All）自动分拣
1. 在 MailHub 接入一个总收集邮箱，在 **编辑邮箱** 中选择 **用作总收集邮箱**。
2. 在其他邮箱设置“自动转发”至该总收集邮箱。
3. 在 **添加邮箱 → 转发地址** 中登记各来源邮箱并绑定所属总收集邮箱。系统会依据 `X-Original-To` / `X-Forwarded-For` / `Delivered-To` / `To` 邮件头自动归档。

### 方式 B：Cloudflare Email Routing + Worker（秒级到达）
详见 [SETUP_GUIDE.md#cloudflare](./SETUP_GUIDE.md#cloudflare)，支持网页直接粘贴代码或 Wrangler CLI 部署仓库中的 `cloudflare/email-worker.js`。

---

## 5. 数据备份建议

全部持久化数据均在宿主机部署目录（如 `/home/mailhub`）下：
- `./pgdata`：PostgreSQL 数据库（推荐同时定期运行 `docker exec mailhub-postgres pg_dump -U mailhub mailhub | gzip > backup.sql.gz`）
- `./data`：压缩 `.eml.gz` 原始邮件、附件与 PDF 缓存
- `.env`：含 `ENCRYPTION_KEY`，**丢失后无法解密数据库中的已存凭据**

建议限制备份目录权限并离线保管 `ENCRYPTION_KEY`。

---

## 6. 升级与回退

```bash
cd /home/mailhub

# 1. 备份数据库（推荐）
docker exec mailhub-postgres pg_dump -U mailhub mailhub | gzip > backup-$(date +%Y%m%d-%H%M).sql.gz

# 2. 拉取最新镜像并平滑更新
docker compose pull
docker compose up -d

# 3. 检查健康状态
curl -fsS http://127.0.0.1:3000/api/health
docker compose logs --tail=50 web worker
```

> **提示**：如需固定版本，可在 `.env` 中设置 `MAILHUB_IMAGE=saitomikuya/mailhub:1.0.0`（或使用 `ghcr.io/saitomikuya/mailhub:1.0.0`）。Web 和 Worker 启动时会自动通过事务锁串行执行幂等数据库迁移。
