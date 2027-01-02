# MailHub

面向个人与小团队的**自托管多账号邮件聚合与安全分享中心**。在一台服务器上统一管理 Gmail、Outlook、IMAP 与 Cloudflare 转发邮件，内置验证码与收据智能提取、实时推送、沙盒隔离渲染和精细化公开分享能力——访客无需管理员账号，即可通过受口令与有效期保护的链接查看指定邮件或持续接收验证码。

[![CI & Multi-Arch Release](https://github.com/saitomikuya/mailhub/actions/workflows/ci-release.yml/badge.svg)](https://github.com/saitomikuya/mailhub/actions/workflows/ci-release.yml)
[![Docker Hub](https://img.shields.io/docker/v/saitomikuya/mailhub?label=Docker%20Hub&logo=docker)](https://hub.docker.com/r/saitomikuya/mailhub)
[![GHCR](https://img.shields.io/badge/GHCR-ghcr.io%2Fsaitomikuya%2Fmailhub-blue?logo=github)](https://github.com/saitomikuya/mailhub/pkgs/container/mailhub)
[![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=node.js)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

---

## v1.2 操作变化

- **阅读邮件** 正文默认显示图片。管理员可在阅读区「更多邮件操作」中选择「隐藏外部图片」。获准查看正文的访客也可在正文上方关闭外部图片。当前浏览器会记住选择，内嵌图片不受影响。加载外部图片时，图片提供方可能获知 IP 地址和打开时间。
- **域名邮箱** 收件地址列表优先显示最近投递的地址。输入至少两个字符可按前缀查找更早的地址，选择完整地址后筛选。
- **同步状态** 同机业务繁忙时后台会降低并发，负载缓解后逐步恢复。展开「邮箱管理」的同步状态可查看原因和上限。
- **刷新列表** 只读取本地数据。需要主动查新时，选中邮箱后同步，或在邮箱管理中预览「全部同步」。可离开页面、查看进度、取消未开始的请求或仅重试失败项。
- **将筛选结果标为已读** 作用于所有符合条件的分页，仅更改 MailHub。勾选单封或多封时，确认框会显示写回原邮箱的范围。筛选、对象或版本变化后需要重新确认。
- **共用域名分享** 默认限定实际投递地址。根据邮件建立的单封链接默认 24 小时，持续分享默认 7 天。邮件时间窗口另行设置。已有链接、口令和权限保留。
- 邮箱管理和公开分享每页显示 50 项。通过「需处理」和「建议复核」可直接查看同步异常及分享范围。收件箱支持固定、最近使用和按需展开分组。

升级前请阅读[备份、切换和回退流程](./docs/DEPLOYMENT.md#upgrade)，避免新旧 Worker 同时运行。

## 核心功能与特色

### 1. 多协议邮箱统一聚合
- **Gmail OAuth2** 支持增量收信、授权状态检查和失效后的补收。[配置手册](docs/SETUP_GUIDE.md#gmail)介绍测试状态下的令牌有效期和发布要求。
- **Outlook OAuth2**：基于 Microsoft Entra ID + Graph API，同时支持个人 Outlook/Hotmail 与组织账号。
- **IMAP / XOAUTH2 批量导入**：支持 Gmail 应用专用密码与 Outlook Refresh Token JSON / CSV 一键导入（每次最多 100 个，导入前可预检）。
- **Cloudflare Email Routing Webhook**：搭配轻量 Email Worker 秒级推送入库，支持 Catch-All 总收集与虚拟转发地址自动分拣。

### 2. 智能提取与高效收件箱
- **验证码与收据自动提取**：自动识别多语言邮件中的验证码与订单号 / 金额 / 日期等收据摘要，收件箱内一键复制验证码。
- **跨邮箱搜索与筛选**：支持按未读、星标、验证码、附件筛选，支持多选批处理、统一标为已读（事务保护）与键盘快捷键（按 `?` 查看）。
- **直连邮箱双向写回**：在 MailHub 对直连邮箱进行已读、星标、移入回收站操作时，会交由后台 Worker 写回原邮箱；失败支持查看详情与重试。

### 3. 精细化安全分享与 PDF 导出
- **单封分享 & 长期规则分享**：既可一键分享单封邮件，也可基于模板、发件人、主题等规则持续分享验证码或收据；支持访问口令、链接到期时间、正文/下载权限控制与实时预览。
- **沙盒安全渲染**：邮件 HTML 经严格清洗后在隔离 `iframe` 中自适应渲染，自动内联解析 CID 附件图片并拦截恶意脚本与危险样式。
- **高质量 PDF 导出**：镜像内置 Chromium 与中文字体（`fonts-noto-cjk`），支持后台与分享页一键导出与网页排版一致的清晰收据 PDF，并内置 SSRF 内网隔离保护。

### 4. 后台可视化加密配置与实时推送
- **零重启加密配置**：所有 OAuth 凭据与 Webhook 密钥直接在 `/admin/settings` 配置，使用 **AES-256-GCM** 加密存入 PostgreSQL 并即时生效；内置每项外部服务的[配置手册](docs/SETUP_GUIDE.md)直达引导。
- **内置合规页面**：自带 `/privacy` 隐私政策与 `/terms` 服务条款页，方便 Google Cloud OAuth 同意屏幕发布。
- **SSE 实时推送**：新邮件到达后秒级推送至后台收件箱和公开分享页；同时提供跨源 OAuth State 保护、Webhook Dry-Run 连通性测试与改密自动注销其他会话。

---

## 界面预览

> 以下截图来自 v1.2 的本地测试环境，邮箱、邮件和验证码均为虚构样例。

| 聚合收件箱 | 邮箱管理 |
| --- | --- |
| ![聚合收件箱](docs/images/inbox.png) | ![邮箱管理](docs/images/accounts.png) |

| 公开分享规则 | 系统设置与手册引导 |
| --- | --- |
| ![公开分享规则](docs/images/shares.png) | ![系统设置与手册引导](docs/images/settings.png) |

---

## 架构概览

```mermaid
flowchart LR
    U[浏览器 / OAuth 回调] -->|HTTPS 443| C[Caddy / Nginx]
    CF[Cloudflare Email Worker] -->|POST /api/inbound/cloudflare| C
    C -->|HTTP 3000 + SSE 禁缓冲| W[mailhub-web]
    W --> DB[(PostgreSQL)]
    WK[mailhub-worker] --> DB
    WK <--> G[Gmail API]
    WK <--> M[Microsoft Graph API]
    WK <--> I[IMAP / XOAUTH2]
```

镜像同时提供 **`linux/amd64`** 与 **`linux/arm64`** 双架构版本：
- Docker Hub：`saitomikuya/mailhub:latest`
- GHCR：`ghcr.io/saitomikuya/mailhub:latest`

---

## 快速部署（Docker Compose，推荐）

所有持久化数据默认映射到当前目录下的 `./pgdata`（PostgreSQL）与 `./data`（原始 `.eml.gz`、附件与 PDF 缓存），容器启动时会自动处理目录权限。

```bash
# 1. 创建部署目录并下载配置文件
mkdir -p /home/mailhub && cd /home/mailhub
curl -fsSLO https://raw.githubusercontent.com/saitomikuya/mailhub/main/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/saitomikuya/mailhub/main/.env.example
cp .env.example .env

# 2. 生成加密密钥（务必妥善保存）
openssl rand -hex 32   # 填入 ENCRYPTION_KEY
openssl rand -hex 24   # 可选：填入 INBOUND_WEBHOOK_SECRET（也可稍后在后台一键生成）

# 3. 编辑 .env（修改 POSTGRES_PASSWORD、DATABASE_URL、APP_BASE_URL、ENCRYPTION_KEY）
nano .env

# 4. 拉取镜像并启动
docker compose pull
docker compose up -d
```

启动后建议先配置 HTTPS 反向代理（参见 [外部服务完整配置手册](./docs/SETUP_GUIDE.md#site)），然后访问 `https://mail.example.com/setup` 创建管理员账号，再前往 `/admin/settings` 配置 Gmail / Outlook / Cloudflare 密钥。

### 快速升级

先备份数据库、邮件文件、配置及密钥。建议将 `MAILHUB_IMAGE` 固定为 `saitomikuya/mailhub:1.2.2` 或经核对的镜像摘要。按[升级步骤](./docs/DEPLOYMENT.md#upgrade)依次替换 Web 和 Worker，保留现有 PostgreSQL。

---

## 配套文档

- [外部服务完整配置手册 (`docs/SETUP_GUIDE.md`)](./docs/SETUP_GUIDE.md)：保姆级中英文对照教程，覆盖 Caddy/Nginx HTTPS 反代、Google Cloud OAuth2 发布正式版、Microsoft Entra ID（含密钥轮换）、Cloudflare Email Routing + Worker 及常见报错排查。
- [部署与运维手册 (`docs/DEPLOYMENT.md`)](./docs/DEPLOYMENT.md)：目录映射、批量导入 JSON/CSV 示例、转发分拣方案、备份与升级指南。
- [`Caddyfile.example`](./Caddyfile.example)：内置 Caddy 与宿主机 Caddy 两种反代模板（含 SSE 禁缓冲配置）。

---

## 开发与验证

需要 Node.js 22 和 PostgreSQL 16：

```sh
npm ci
npm run typecheck
npm test
npm run build
npm run worker:build
npm run test:integration
```

集成测试使用 `MAILHUB_TEST_DATABASE_URL`，仅接受本机 `127.0.0.1` 或 `[::1]` 上可建库的 PostgreSQL。脚本创建随机临时数据库、独立文件目录和模拟 IMAP 服务，结束后自动清理。设置 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 后验证 PDF 导出并核对生产构建的 API 路由。再启用 `MAILHUB_TEST_BROWSER=1` 可运行桌面、手机、双会话和访客回归。

可选的[规模测试](./docs/DEPLOYMENT.md#benchmarks)分别覆盖多邮箱和多地址、并发分享、混合读写、同机资源竞争。所有数据和 IMAP 连接都在隔离环境内生成。

---

## 安全建议

- 务必通过正式 **HTTPS 域名** 访问后台并发起 Gmail / Outlook OAuth 授权。
- 妥善保管 `.env` 中的 `ENCRYPTION_KEY`（丢失将无法解密数据库内已保存的凭据）。
- 定期备份 `./pgdata`（或 `pg_dump`）、`./data` 与 `.env`。
- 如怀疑密码泄露，请立即在 **「系统设置 → 登录密码」** 中修改密码，系统会自动注销其他设备会话。

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
