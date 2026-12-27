# MailHub 外部服务完整配置手册（HTTPS + Gmail + Outlook + Cloudflare）

> 本文档是 MailHub 部署后的**保姆级实战配置指南**，覆盖从零配置 HTTPS 反向代理、Google Cloud Gmail OAuth2、Microsoft Entra ID（Outlook OAuth2）到 Cloudflare Email Routing + Worker 的完整流程，附带**中英文双语菜单路径**、**字段对照表**与**常见踩坑速查**。
>
> 文中所有域名、IP、ID 与密钥均为占位符（如 `mail.example.com`、`example.com`），请替换为你的真实信息。

---

## 开始前速查表

| 服务 | 用途 | 前置要求 | 预计耗时 | 最容易踩的坑 |
| --- | --- | --- | --- | --- |
| **HTTPS 反向代理** | 提供正式 `https://` 域名，满足 OAuth 回调与 Webhook 要求 | 一个已解析到服务器 IP 的域名 | 3 分钟 | SSE 路径忘关缓冲导致新邮件不自动刷新 |
| **Gmail OAuth2** | 直连个人或 Google Workspace Gmail 同步邮件 | Google 账号 | 5 分钟 | 没点「发布应用」导致 Token **7 天强制过期** |
| **Outlook OAuth2** | 直连个人 Outlook / Hotmail 或 M365 组织邮箱 | Microsoft 账号 | 5~10 分钟 | 误停留在访客租户报 401；误填「机密 ID」而非「值」 |
| **Cloudflare Email Routing** | 域名邮箱 / Catch-All 秒级推送入库 | 域名托管在 Cloudflare DNS | 5 分钟 | 已有正式邮局 MX 时误删旧记录；Worker 未部署导不出选项 |

> [!TIP]
> **只需配你用到的服务**！比如你只接 Gmail，就只需要完成 **第 2 节（HTTPS）→ 第 3 节（站点地址）→ 第 4 节（Gmail）**，Outlook 和 Cloudflare 可以随时按需再配。
>
> 所有凭据均在 MailHub 后台 **「系统设置」(`/admin/settings`)** 中填写，系统使用 **AES-256-GCM** 加密存入 PostgreSQL 并**即时生效，无需修改 `.env` 或重启容器**。

---

## 目录

1. [前置条件与架构总览](#1-前置条件与架构总览)
2. [配置 HTTPS 反向代理（Caddy / Nginx）](#site)
3. [初始化 MailHub 站点地址](#3-初始化-mailhub-站点地址)
4. [配置 Gmail OAuth2（Google Cloud Console）](#gmail)
5. [配置 Outlook OAuth2（Microsoft Entra ID）](#outlook)
6. [配置 Cloudflare Email Routing + Worker](#cloudflare)
7. [最终验证与安全清单](#verify)
8. [常见问题排查（FAQ）](#faq)

---

## 1. 前置条件与架构总览

开始之前请确认：

- 已有一个可公网解析的域名（下文统一示例为 `mail.example.com`），并已将 DNS `A` / `AAAA` 记录指向运行 MailHub 的服务器 IP。
- 服务器已按 [部署与运维手册 (`DEPLOYMENT.md`)](./DEPLOYMENT.md) 启动 `mailhub-web`、`mailhub-worker`、`mailhub-postgres`（默认 Web 仅监听宿主机 `127.0.0.1:3000`）。

> [!IMPORTANT]
> **为什么必须先配 HTTPS 域名，而不能用 `http://IP:3000`？**
> - **Google Cloud OAuth2** 拒绝纯 IP 作为 Web 授权回调地址。
> - **Microsoft Entra ID** 拒绝非 `localhost` 的 `http://` 回调地址。
> - **Cloudflare Email Worker** 无法可靠地直接向纯 IP 发起 `fetch()`。

整体链路：

```mermaid
flowchart LR
    U[浏览器 / OAuth 回调] -->|HTTPS 443| C[Caddy / Nginx 反向代理]
    CF[Cloudflare Email Worker] -->|POST /api/inbound/cloudflare| C
    C -->|HTTP 3000 + SSE 禁缓冲| W[mailhub-web]
    W --> DB[(PostgreSQL)]
    WK[mailhub-worker] --> DB
    WK <--> G[Gmail API]
    WK <--> M[Microsoft Graph API]
```

---

<a id="site"></a>

## 2. 配置 HTTPS 反向代理（Caddy / Nginx）

先在服务器上检查 `80` / `443` 端口是否被现有服务占用：

```bash
ss -tlnp | grep -E ':80 |:443 |:3000 '
docker ps --format '{{.Names}} | {{.Image}} | {{.Ports}}'
```

### 方式 A：80 / 443 空闲（使用自带 Docker Caddy）

1. 复制 `Caddyfile.example` 为 `Caddyfile`，将 `mail.example.com` 改为你的域名。
2. 取消 `docker-compose.yml` 中 `caddy` 服务块的注释。
3. 执行 `docker compose up -d`。

### 方式 B：服务器已有 Caddy（宿主机或独立容器）

备份原有 `Caddyfile`，确认宿主机 `127.0.0.1:3000` 可访问 `mailhub-web`，然后追加以下站点块：

```caddyfile
mail.example.com {
    # 若你的 Caddyfile 全局启用了 auto_https disable_certs，请取消下行注释并填入证书路径
    # tls /certs/example.com/fullchain.pem /certs/example.com/privkey.pem

    encode gzip zstd

    # 关键：SSE 实时推送必须禁用缓冲（flush_interval -1）
    handle /api/events* {
        reverse_proxy 127.0.0.1:3000 {
            flush_interval -1
            header_up X-Real-IP {client_ip}
        }
    }

    handle /api/public/*/stream* {
        reverse_proxy 127.0.0.1:3000 {
            flush_interval -1
            header_up X-Real-IP {client_ip}
        }
    }

    handle {
        reverse_proxy 127.0.0.1:3000 {
            header_up X-Real-IP {client_ip}
        }
    }
}
```

校验并重载（宿主机安装请去掉 `docker exec caddy` 前缀）：

```bash
cp /path/to/Caddyfile /path/to/Caddyfile.bak.$(date +%s)
docker exec caddy caddy validate --config /etc/caddy/Caddyfile
docker exec caddy caddy reload --config /etc/caddy/Caddyfile
```

### 方式 C：使用 Nginx

在 HTTPS `server` 块中配置，**务必**对两个 SSE 路径关闭缓冲：

```nginx
location ~ ^/api/(events|public/[^/]+/stream) {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 86400s;
    add_header X-Accel-Buffering no;
}

location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

### 验证 HTTPS 是否就绪

```bash
curl -fsS https://mail.example.com/api/health
# 预期输出包含：{"ok":true,"db":"ok"...}
```

---

## 3. 初始化 MailHub 站点地址

1. 始终使用 **HTTPS 正式域名** 打开 `https://mail.example.com/setup` 创建管理员账号（已创建则访问 `/login` 登录）。
2. 进入后台 **「系统设置」(`/admin/settings`)**，展开 **站点地址**，确认「公开访问地址」为 `https://mail.example.com`（**不要**带末尾斜杠、路径或参数），点击「保存修改」。
3. 展开 **站点地址 → 隐私政策与服务条款**，即可直接复制 MailHub 内置的 `/privacy` 与 `/terms` 页面地址（第 4 步配置 Google OAuth 会用到）。
4. 展开 **Gmail / Outlook / Cloudflare Webhook** 任意分组，即可一键复制对应的回调地址，页面如下：

![MailHub 系统设置页面（已打码）](./images/settings.png)

| 服务 | 自动生成的地址示例 |
| --- | --- |
| Gmail 回调地址 | `https://mail.example.com/api/oauth/gmail/callback` |
| Outlook 回调地址 | `https://mail.example.com/api/oauth/outlook/callback` |
| Cloudflare Webhook 地址 | `https://mail.example.com/api/inbound/cloudflare` |
| 隐私政策页面 | `https://mail.example.com/privacy` |
| 服务条款页面 | `https://mail.example.com/terms` |

---

<a id="gmail"></a>

## 4. 配置 Gmail OAuth2（Google Cloud Console）

> **不想折腾 OAuth？** 个人 Gmail 也可直接开启两步验证 → 生成 16 位「应用专用密码」→ 在 MailHub **「邮箱管理 → 添加邮箱 → IMAP」** 直接接入（`imap.gmail.com:993`，SSL）。

### 操作步骤

1. **创建项目**：打开 [Google Cloud Console](https://console.cloud.google.com/)，点击左上角项目选择器 → **新建项目 (`New Project`)**，命名为 `MailHub` 并切换至该项目。
2. **启用 Gmail API**：左侧菜单进入 **API 和服务 → 库 (`APIs & Services → Library`)**，搜索 **`Gmail API`** → 点击 **启用 (`Enable`)**。
3. **填写同意屏幕（Google Auth Platform）**：
   - 进入 **Google Auth Platform**（旧版界面叫 **OAuth 同意屏幕 / `OAuth consent screen`**）。
   - **概述 (`Overview`) → 开始 (`Get Started`)**：
     - 应用名称 (`App name`)：`MailHub`
     - 用户支持邮箱 (`User support email`)：选择你的 Google 邮箱
     - 目标对象 (`Audience`)：选择 **外部 (`External`)**
     - 联系信息 (`Contact Information`)：填写你的 Google 邮箱
   - **品牌塑造 (`Branding`)** — 填写这 3 个地址（直接从 MailHub **系统设置 → 站点地址** 复制即可）并点击保存：
     - 应用首页 (`Application home page`)：`https://mail.example.com`
     - 应用隐私权政策链接 (`Privacy policy link`)：`https://mail.example.com/privacy`
     - 应用服务条款链接 (`Terms of service link`)：`https://mail.example.com/terms`
4. **【关键一步】发布应用（避免 7 天过期）**：
   - 进入 **目标对象 (`Audience`)**，在 **发布状态 (`Publishing status`)** 下点击 **发布应用 (`Publish App`)** → 确认切换为 **正式版 (`In production`)**。
   - 为什么要做这一步？处于 *Testing（测试）* 状态时，Refresh Token 会**每 7 天强制过期**。切换为 *In production* 后，个人自用**无需**向 Google 提交审核（授权时点 **「高级 (`Advanced`) → 继续前往 (`Go to ...`)」** 即可，支持最多 100 个账号），Token 长期有效。
5. **创建 OAuth 客户端**：
   - 进入 **客户端 (`Clients`) → 创建客户端 (`Create Client`)**（旧版菜单为 **凭据 → 创建凭据 → OAuth 客户端 ID**）。
   - 应用类型 (`Application type`)：**Web 应用 (`Web application`)**
   - 名称 (`Name`)：`MailHub Web`
   - **已获授权的重定向 URI (`Authorized redirect URIs`)** → 点击 **+ 添加 URI**，粘贴：`https://mail.example.com/api/oauth/gmail/callback`
   - 点击 **创建 (`Create`)**，弹窗中立即复制生成的 **客户端 ID (`Client ID`)** 和 **客户端密钥 (`Client Secret`)**。
6. **填回 MailHub**：回到 MailHub **「系统设置 → Gmail」**，按下方对照表填写并点击 **保存修改**。

### 字段对照表（Google Cloud → MailHub）

| Google Cloud 复制项 | MailHub「系统设置 → Gmail」填写项 | 示例格式 |
| --- | --- | --- |
| 客户端 ID (`Client ID`) | **Client ID** | `123456789-xxxx.apps.googleusercontent.com` |
| 客户端密钥 (`Client Secret`) | **Client Secret** | `GOCSPX-xxxxxxxxxxxx` |

看到分组右上角变成绿色 **已配置** 标签后，点击 **接入 Gmail 邮箱** 完成授权即可。

---

<a id="outlook"></a>

## 5. 配置 Outlook OAuth2（Microsoft Entra ID）

> [!WARNING]
> **避坑提醒 1：微软已停用个人邮箱密码登录 IMAP**
> Outlook / Hotmail / Live 个人号请统一使用 OAuth2 或 XOAUTH2 Refresh Token 接入。
>
> **避坑提醒 2：进入 Entra 后点击「新注册」报 401 无权限？**
> 如果你的微软账号曾作为访客加入过其他组织/学校目录，进入 Entra 时可能默认停留在别人的目录。请点击右上角头像 → **切换目录 (`Switch directory`)**（或 **设置图标 → 目录 + 订阅**），切换回你自己的 **默认目录 (`Default Directory`, `*.onmicrosoft.com`)** 后再操作。

### 5.1 创建应用并获取凭据

1. 登录 [Microsoft Entra 管理中心](https://entra.microsoft.com/)，确认当前处于你有管理权限的目录。
2. 进入 **标识 → 应用程序 → 应用注册 → 新注册 (`Identity → Applications → App registrations → New registration`)**：
   - **名称 (`Name`)**：`MailHub`
   - **受支持的账户类型 (`Supported account types`)**：**必须**选第 3 项 —— **「任何组织目录中的账户和个人 Microsoft 账户」(`Accounts in any organizational directory and personal Microsoft accounts`)**。
   - **重定向 URI (`Redirect URI`)**：平台下拉选 **Web**，填入 `https://mail.example.com/api/oauth/outlook/callback`。
   - 点击 **注册 (`Register`)**。
3. 在应用 **概述 (`Overview`)** 页，把这 3 个 ID 先记到备忘录（**不要混淆**）：
   - **应用程序（客户端）ID (`Application (client) ID`)** → 填进 MailHub 的 Client ID。
   - **对象 ID (`Object ID`)** → **仅**在下方 5.2 创建长期密码时用到。
   - **目录（租户）ID (`Directory (tenant) ID`)** → **仅**在下方 5.2 登录 Graph Explorer 时用到。
4. **创建客户端密码**：进入左侧 **证书和密码 → 客户端密码 → 新建客户端密码 (`Certificates & secrets → Client secrets → New client secret`)**：
   - 描述 (`Description`)：`MailHub`
   - 截止期限 (`Expires`)：选 **24 个月 (`24 months`)**（网页端最大选项）
   - 点击 **添加 (`Add`)** 后，**立刻复制「值 (`Value`)」列！**
   - **切记：不是「机密 ID (`Secret ID`)」！** 离开页面后「值」会被永久隐藏。
5. **添加 API 权限**：进入左侧 **API 权限 → 添加权限 → Microsoft Graph → 委托的权限 (`API permissions → Add a permission → Microsoft Graph → Delegated permissions`)**，搜索并勾选以下 **3 项**，点击 **添加权限 (`Add permissions`)**：
   - `offline_access`
   - `User.Read`
   - `Mail.ReadWrite`
6. **填回 MailHub**：回到 MailHub **「系统设置 → Outlook」**，按下方对照表填写并点击 **保存修改**。

### 字段对照表（Microsoft Entra → MailHub）

| Microsoft Entra 复制项 | MailHub「系统设置 → Outlook」填写项 | 注意事项 |
| --- | --- | --- |
| 应用程序(客户端) ID (`Application (client) ID`) | **Client ID** | **不要**填成 Object ID |
| 客户端密码的 **值 (`Value`)** | **Client Secret** | **不要**填成 Secret ID（机密 ID） |
| 保持默认（无需修改） | **租户设置 → Tenant ID** | 默认为 `common`，同时支持个人号和组织号 |

看到分组右上角变成绿色 **已配置** 标签后，点击 **接入 Outlook 邮箱** 授权即可。

### 5.2 进阶（可选）：创建长期客户端密码并清理旧密码

Entra 管理界面限制密码最长 24 个月；若希望避免每两年手动轮换，可通过官方 [Microsoft Graph Explorer](https://developer.microsoft.com/en-us/graph/graph-explorer) 调用接口创建自定义过期时间的密码（若组织策略限制了最长有效期，则以策略上限为准）：

1. 若当前 Graph Explorer 右上角显示 **`Personal`**（个人身份），先退出登录 —— 个人令牌无权修改应用注册，会报错 `not authorized to create apps using consumer identity`。
2. 替换为你的目录租户 ID（或 `*.onmicrosoft.com` 域名），打开以下地址登录：
   ```text
   https://developer.microsoft.com/en-us/graph/graph-explorer?tenant=<TENANT_ID>
   ```
3. 登录后确认显示的是你的目录名（不再是 `Personal`）。
4. 切换到 **Modify permissions** 选项卡，找到 **`Application.ReadWrite.All`** 并点击 **Consent** 授权。
5. **创建长期密码**（URL 里必须填 **对象 ID / Object ID**，不是 Client ID）：
   - 方法：`POST`
   - URL：`https://graph.microsoft.com/v1.0/applications/<APP_OBJECT_ID>/addPassword`
   - Request body：
     ```json
     {
       "passwordCredential": {
         "displayName": "MailHub-Permanent",
         "endDateTime": "2299-12-31T23:59:59Z"
       }
     }
     ```
6. 返回 `200 OK` 后，复制响应体中的 **`secretText`**（仅展示一次），更新到 MailHub **「系统设置 → Outlook → Client Secret」** 并保存。
7. **（可选）删除旧的 24 个月密码**：
   - 先用 `GET https://graph.microsoft.com/v1.0/applications/<APP_OBJECT_ID>?$select=passwordCredentials` 查看列表，找到旧密码对应的 **`keyId`**（保留 `MailHub-Permanent`）。
   - 再用 `POST https://graph.microsoft.com/v1.0/applications/<APP_OBJECT_ID>/removePassword`，Body 填 `{"keyId": "<OLD_SECRET_KEY_ID>"}`。
   - 返回 `204 No Content` 即删除成功。

---

<a id="cloudflare"></a>

## 6. 配置 Cloudflare Email Routing + Worker

> [!CAUTION]
> **开启前先检查域名 MX 记录！**
> 如果你的根域名（如 `example.com`）**已经**绑定了正式邮局（如 Microsoft 365 的 `*.mail.protection.outlook.com` 或 Google Workspace 的 `smtp.google.com`），**千万不要直接删除旧 MX 记录**，否则正式邮局会收不到信！
> **推荐做法**：专门建一个子域名（例如 `mail-in.example.com`），只给该子域名开启 Email Routing。

### 6.1 在 MailHub 生成 Webhook 密钥

1. 打开 MailHub **「系统设置 → Cloudflare Webhook」**。
2. 点击 **生成密钥**，弹窗会**仅显示一次**完整的随机密钥，立刻复制保存（下一步要用）。
3. 同时复制页面上的 **Webhook 地址**（如 `https://mail.example.com/api/inbound/cloudflare`）。

### 6.2 创建 Cloudflare Worker 并配置变量与机密

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → 左侧 **Workers 和 Pages (`Workers & Pages`) → 创建 (`Create`) → 创建 Worker (`Create Worker`)**。
2. 名称填 `mailhub-email-inbound`，点击 **部署 (`Deploy`)** 完成初始化。
3. **先部署收信代码**（非常重要！否则第 6.3 步下拉列表看不到这个 Worker）：
   - **方式 A（网页粘贴，最简单）**：点击 **编辑代码 (`Edit code`)**，清空默认 `Hello World` 代码，完整粘贴下方代码，点击右上角 **部署 (`Deploy`)**：

     ```js
     export default {
       async email(message, env) {
         const webhookUrl = env.MAILHUB_WEBHOOK_URL;
         const secret = env.INBOUND_WEBHOOK_SECRET;

         if (!webhookUrl || !secret) {
           message.setReject("MailHub webhook not configured");
           return;
         }

         const rawBytes = await new Response(message.raw).arrayBuffer();

         const response = await fetch(webhookUrl, {
           method: "POST",
           headers: {
             "Content-Type": "message/rfc822",
             "X-Webhook-Secret": secret,
             "X-Envelope-From": message.from || "",
             "X-Envelope-To": message.to || "",
           },
           body: rawBytes,
         });

         if (!response.ok) {
           const errText = await response.text().catch(() => "");
           console.error(`MailHub webhook failed (${response.status}): ${errText}`);
           throw new Error(`MailHub webhook returned ${response.status}`);
         }
       },
     };
     ```

   - **方式 B（Wrangler CLI）**：
     ```bash
     cd cloudflare
     cp wrangler.toml.example wrangler.toml
     # 修改 wrangler.toml 中的 MAILHUB_WEBHOOK_URL
     npx wrangler deploy
     npx wrangler secret put INBOUND_WEBHOOK_SECRET
     ```

4. **配置变量与机密**：进入该 Worker 的 **设置 → 变量和机密 (`Settings → Variables and Secrets`)**，按对照表添加两项并保存：

| 类型 | 名称 | 填写值 |
| --- | --- | --- |
| **文本 (`Text`)** | `MAILHUB_WEBHOOK_URL` | `https://mail.example.com/api/inbound/cloudflare` |
| **机密 (`Secret`)** | `INBOUND_WEBHOOK_SECRET` | 第 6.1 步从 MailHub 生成并复制的密钥 |

### 6.3 绑定 Email Routing 路由规则

1. 在 Cloudflare 左侧进入目标域名（如 `example.com` 或子域名 `mail-in.example.com`）→ **电子邮件 → 电子邮件路由 → 路由规则 (`Email → Email Routing → Routing rules`)**。
2. 若提示未启用，按引导点击启用（Cloudflare 会自动添加 Email Routing 所需的 MX/TXT 记录）。
3. 选择一种收信模式：
   - **全收模式（Catch-All，最省心）**：编辑 **全收地址 (`Catch-all address`)** → 操作选 **发送到 Worker (`Send to a Worker`)** → 目标选 `mailhub-email-inbound` → 保存并开启开关。
   - **指定地址模式**：点击 **创建地址 (`Create address`)**，填入如 `receipts@example.com` → 操作选 **发送到 Worker (`Send to a Worker`)** → 选择 `mailhub-email-inbound` → 保存。

---

<a id="verify"></a>

## 7. 最终验证与安全清单

### 功能自检

1. 打开 `https://mail.example.com/admin/settings`（**不要**从 `http://IP:3000` 访问），核对各分组右上角状态：
   - **站点地址**：`已配置`（且没有「当前访问地址与已保存的站点地址不同」的黄色提醒）
   - **Gmail**：`已配置`
   - **Outlook**：`已配置`
   - **Cloudflare Webhook**：`已配置`
2. 点击 **Cloudflare Webhook → 测试连接**，应显示绿色 **连接正常 · xx ms**（仅校验连通与密钥，不会产生测试邮件）。
3. 前往 **「邮箱管理 → 添加邮箱」**，分别点击 **Gmail → 前往 Google** 与 **Outlook → 前往 Microsoft** 完成首次授权，确认收件箱能正常同步邮件。
4. 向你的 Cloudflare 路由邮箱发送一封测试邮件，确认几秒内自动出现在 MailHub 收件箱。

### 安全加固清单

- [ ] 定期备份宿主机映射目录：`./pgdata`（或 `pg_dump` 导出）、`./data`（原始 `.eml.gz` 与附件）和 `.env`。
- [ ] **务必妥善保管 `.env` 中的 `ENCRYPTION_KEY`**——丢失后无法解密数据库内已保存的任何 OAuth 令牌与密钥。
- [ ] 如怀疑管理员密码泄露，前往 **「系统设置 → 登录密码」** 立即修改（保存后会自动注销其他设备会话）。
- [ ] 服务器 SSH 建议禁用密码登录并改用 SSH 密钥。

---

<a id="faq"></a>

## 8. 常见问题排查（FAQ）

| 报错 / 现象 | 原因 | 解决方法 |
| --- | --- | --- |
| Google OAuth「发布应用」按钮置灰 | 品牌塑造页未填完 3 个 URL | 补全首页、`/privacy`、`/terms` 三个链接并保存后再发布 |
| Gmail 授权 7 天后失效 | 同意屏幕仍处于 `Testing` 测试状态 | 在 Google Auth Platform → 目标对象中点击 **发布应用 (`Publish App`)** |
| Microsoft Entra 点「新注册」报 401 | 当前停留在外部/访客租户 | 右上角切换回你自己的默认目录 (`*.onmicrosoft.com`) |
| Outlook 保存后授权提示 invalid_client | 误填了 `Secret ID`（机密 ID）或 `Object ID` | 核对 5.1 字段对照表：Client ID 填应用程序 ID，Secret 填密码 **值 (`Value`)** |
| Graph Explorer 调 `addPassword` 报 `consumer identity` | 当前以 `Personal` 个人身份登录 | 退出后用 `?tenant=<TENANT_ID>` 重新登录 |
| MailHub 提示 `OAuth state 校验失败` | 从 `http://IP:3000` 发起授权，回调却到了 `https://域名` | 始终从正式 `https://` 域名登录后台并发起授权 |
| Cloudflare 下拉框里找不到新建的 Worker | 仍是默认 `Hello World` 模板，未导出 `async email()` | 先完成第 6.2 步第 3 点部署收信代码，再刷新路由规则页面 |
| 新邮件到达但网页不自动刷新 | 反向代理启用了响应缓冲 | Caddy 加 `flush_interval -1`；Nginx 加 `proxy_buffering off` |
| Cloudflare Webhook 测试失败（401 / 403） | Worker 密钥与 MailHub 不一致 | 确认 MailHub **系统设置 → Cloudflare Webhook** 已保存，且 Worker 的 `INBOUND_WEBHOOK_SECRET` 与其完全一致 |
