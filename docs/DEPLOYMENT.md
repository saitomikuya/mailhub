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
- **Outlook OAuth2（含切换目录、权限与密钥轮换）**：见 [SETUP_GUIDE.md#outlook](./SETUP_GUIDE.md#outlook)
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

<a id="upgrade"></a>

## 6. 升级与回退

v1.2 使用原有的 PostgreSQL、邮件目录和加密密钥。迁移增加同步队列、请求预算、心跳与检索索引。原有分享链接保留口令、时间窗口和权限。新建域名分享时请明确收件范围，尤其是「同时匹配 To / Cc」和「整个域名」。

### 切换前

1. 检查磁盘和未完成的远端标记。保存旧镜像的仓库摘要。先拉取目标镜像，再安排短维护窗口。
2. 在受限目录保存配置、邮件和数据库。下例沿用默认容器名，在部署目录用 Bash 执行。若反向代理或密钥另有配置，请一并备份。
3. 大库可先在低峰期对照 `drizzle/0003_inbox_indexes.sql` 创建索引。普通建索引语句会等待写锁。需要在线建索引时，先创建依赖的函数，再将各条索引语句单独改为 `CREATE INDEX CONCURRENTLY IF NOT EXISTS`，逐条在事务外执行并检查有效性。

```bash
set -euo pipefail
umask 077
backup="$(mktemp -d ../mailhub-backup-XXXXXXXX)"
docker inspect mailhub-web --format '{{.Image}}' > "$backup/old-id"
docker image inspect "$(cat "$backup/old-id")" --format '{{json .RepoDigests}}' > "$backup/old-digests"
docker pull saitomikuya/mailhub:1.2.2

docker compose stop -t 90 worker
docker compose stop -t 45 web
docker exec mailhub-postgres sh -ec 'pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "$backup/db.dump"
tar -czf "$backup/files.tar.gz" .env docker-compose.yml data
(cd "$backup" && sha256sum db.dump files.tar.gz > SHA256SUMS && sha256sum -c SHA256SUMS)
tar -tzf "$backup/files.tar.gz" >/dev/null
docker exec -i mailhub-postgres pg_restore --list < "$backup/db.dump" >/dev/null
```

建议事先在独立 PostgreSQL 16 测试库执行一次 `pg_restore --exit-on-error --no-owner --no-acl`，对照邮箱、邮件、附件和分享数量。上面的目录检查只能验证归档可读。切勿在生产库试恢复。

### 切换与核对

在原来的 `.env` 中设置 `MAILHUB_IMAGE=saitomikuya/mailhub:1.2.2`，或填入已核对的 `saitomikuya/mailhub@sha256:…`。Web 和 Worker 使用同一个镜像。以下操作保留已运行的 PostgreSQL。

```bash
docker compose up -d --no-deps --wait --wait-timeout 120 web
curl -fsS http://127.0.0.1:3000/api/health
docker compose up -d --no-deps worker
docker compose ps
```

重新加载后台，核对登录、分享权限、邮箱列表、待写回数量与 Worker 心跳。观察至少一个正常收信周期。若发生异常，先停止新 Worker，保存日志和切换后的新增数据。没有新格式中间进度、未完成同步或新范围规则时，可把 `MAILHUB_IMAGE` 改回已保存的仓库摘要，按相同顺序恢复 Web 和 Worker。无需删除新增表和索引。

v1.2.2 在心跳表中增加了并行上限和降速原因，v1.2.1 可以忽略这两列。早于 v1.2 的版本不能解释 v1.2 的投递地址限定和部分分页进度。回退前检查新建或改过的分享、冷却期限和未完成分页。发现不兼容时先暂停相关访问与同步，保留当前数据并在隔离环境验证。避免让旧版本扩大访客范围或重复登录，不要直接用旧备份覆盖新邮件。

## 7. 同步容量与故障排查

- 「刷新列表」只查询 MailHub。「全部同步」跳过未到期、暂停、授权失效和冷却中的邮箱。单独同步与访客查新共用真实邮箱的任务和保护间隔。多个转发地址共用一个总收集邮箱时，只为该邮箱建立拉取任务。Cloudflare 域名由来信触发。
- Web 写入任务后立即返回。Worker 在数据库中续租，进程中断的任务会在租约到期后重新领取。运行记录保存 7 天。取消只撤回本批未开始的申请，其他请求仍需要的任务会继续。服务商的等待时间优先于手动重试。
- 同步与标记写回在同一数据库下最多同时执行 4 项。IMAP 每个主机的持续新建速率为每秒 4 次，允许短时突发。常驻连接默认上限 16 条，每主机 4 条。按需配置 `IMAP_IDLE_MAX` 和 `IMAP_IDLE_PER_HOST`。设 `IMAP_IDLE_MAX=0` 可仅用定时同步。没有 IDLE 名额的邮箱仍会按计划轮询。
- 建立 IMAP 长连接时，同一邮箱已有同步任务、执行名额被占用或本地请求额度不足，均会先让同步继续。后台最多再尝试 5 次，每次重新检查账户状态和额度。服务商拒绝连接时按原有冷却策略处理。
- 设定间隔是目标值。可用同一主机要轮询的直连邮箱数除以每秒允许的登录次数，估算持续轮询的最低耗时。下载、重试和其他业务占用的资源也会延长等待。优先采用适当的收信间隔和共享总收集邮箱。不要通过重复点击或重启来绕过冷却。
- 「邮箱管理」展示排队时长、心跳、可用空间、连接池等待和本分钟请求。请求统计覆盖应用主动计量的 Gmail、Graph、OAuth 和 IMAP 登录。它不代表所有网络包或服务商最终账单。Worker 每 15 秒更新一次心跳，超过 55 秒未更新视为离线，前台可见的邮箱管理页每 30 秒刷新一次。
- 首次接入优先获取最近 50 封。后续增量按页保存进度，历史游标失效时尝试重建。IMAP 邮箱标识变化或历史边界不明时，打开「需处理」核对提示。确认提醒不会删除邮件或修改原邮箱。

### 同机运行多个业务

- 在 Worker 的 `.env` 中可设置 `WORKER_MAX_PARALLEL=1` 至 `4`，默认 4。多个 Worker 共用一个数据库时，按在线进程报告的最低上限发放同步、标记写回和 IMAP 长连接建立名额。已经建立的 IDLE 连接另计。
- 每 15 秒采样主机和容器的 [Linux 资源等待时间](https://docs.kernel.org/accounting/psi.html)、可用内存、数据盘空间、连接池排队和近期服务商限流记录。CPU 或磁盘等待、内存紧张时可降至 2 项或 1 项，在途请求正常结束。连续两次采样改善后逐档恢复。不支持相应 Linux 指标时仍按其他可用信号调节。
- Web 只在有搜索时采样，同一批请求共用结果。资源紧张时，重查询从最多 2 个并行降到 1 个。已经取消的搜索会离开队列。分享页按规则分发通知，同一轮请求可共用一次规则读取，口令和访问时限仍逐个校验。

服务商政策可能变化，请结合自身配额检查 [Gmail 方法配额](https://developers.google.com/workspace/gmail/api/guides/quotas)、[Gmail 增量同步](https://developers.google.com/workspace/gmail/api/guides/sync)、[Graph 邮件同步](https://learn.microsoft.com/en-us/graph/delta-query-messages)和 [Graph 限流](https://learn.microsoft.com/en-us/graph/throttling)。

<a id="benchmarks"></a>

## 8. 隔离环境复测

按 README 构建 Web 与 Worker，使用单独的本机 PostgreSQL 16 测试用户设置 `MAILHUB_TEST_DATABASE_URL`。不使用生产数据库、真实邮箱或外部 OAuth。基准测试均为可选项，每次重新创建临时库。在性能基准机设置 `MAILHUB_TEST_BUDGETS=1` 可同时校验首页、搜索、混合请求和前端响应目标。

```bash
export MAILHUB_TEST_BROWSER=1
export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium
npm run test:integration
for suite in all streams queue sync idle ux pressure; do
  MAILHUB_TEST_SCALE="$suite" MAILHUB_TEST_REPORT="reports/$suite.json" npm run test:integration
done
MAILHUB_TEST_NEIGHBOR=1 MAILHUB_TEST_SCALE=shared MAILHUB_TEST_REPORT=reports/shared.json npm run test:integration
MAILHUB_TOUCH=1 MAILHUB_TEST_SCALE=ux MAILHUB_TEST_REPORT=reports/touch.json npm run test:integration
```

测试集的规模只用于复现负载，实际容量取决于邮件大小、连接时延、服务商配额和机器资源。

| 场景 | 测试与判定 |
| --- | --- |
| 邮箱和收件地址多 | `all` 测四档数据与共用域名，预热后每个接口采样 20 次。`queue` 测受理与归并，`sync` 使用欢迎消息延迟 420 毫秒的本机 IMAP 模拟器跑完整轮。 |
| 同时打开分享的访客多 | `streams` 测不同链接与同一链接的多个订阅，检查消息范围、撤销和心跳。请确保文件描述符足够。 |
| 邮箱和访客同时增多 | `shared` 同时执行收件箱读取、地址建议、搜索、分享读取和通知，核对目标访客与无关访客收到的事件。 |
| 服务器还在运行其他业务 | 为 `shared` 设置 `MAILHUB_TEST_NEIGHBOR=1` 在临时目录模拟同机 CPU、内存和磁盘竞争。`pressure` 给两个真实 Worker 提供可重复的主机压力读数，核对并发、状态变更次数和恢复顺序。`idle` 检查长连接上限、暂停与冷却。 |

`ux` 覆盖 13 档宽度、慢请求、失败回退及分享上限。可用 `MAILHUB_SCREENSHOTS` 指定截图目录，或给 `MAILHUB_AXE_PATH` 指定本机 axe-core 脚本进行辅助检查。
