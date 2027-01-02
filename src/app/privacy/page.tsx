import type { Metadata } from "next";
import Link from "next/link";
import { ShieldCheck, ArrowLeft } from "lucide-react";

export const metadata: Metadata = {
  title: "隐私政策 — MailHub",
  description: "MailHub 自托管邮件聚合实例的隐私政策与数据说明",
};

export default function PrivacyPage() {
  return (
    <div className="min-h-screen bg-slate-50 py-12 px-4">
      <div className="max-w-3xl mx-auto bg-white border border-slate-200 rounded-2xl p-8 shadow-sm space-y-6">
        <div className="flex items-center justify-between gap-4 border-b border-slate-200 pb-4">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-6 h-6 text-blue-600" />
            <h1 className="text-2xl font-semibold text-slate-900">隐私政策</h1>
          </div>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-900"
          >
            <ArrowLeft className="w-4 h-4" />
            返回首页
          </Link>
        </div>

        <div className="space-y-4 text-sm text-slate-700 leading-relaxed">
          <p>
            本站点是一个自托管的私有 <strong>MailHub</strong>{" "}
            邮件聚合实例，仅用于实例管理员本人的授权邮箱查看、归档与按需分享。
          </p>

          <section className="space-y-1.5">
            <h2 className="text-base font-semibold text-slate-900">1. 数据收集与存储</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li>
                通过 Gmail API（OAuth2）、Microsoft Graph API（OAuth2）、IMAP 或 Cloudflare Email
                Routing 接入的邮件与附件，仅存储在当前实例管理员自有服务器与 PostgreSQL 数据库中。
              </li>
              <li>
                所有 OAuth2 Refresh Token、Access Token、IMAP 密码、OAuth Client Secret 与 Webhook
                密钥均使用 <strong>AES-256-GCM</strong> 加密后保存。
              </li>
            </ul>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-base font-semibold text-slate-900">
              2. Google / Microsoft 用户数据使用范围
            </h2>
            <ul className="list-disc pl-5 space-y-1">
              <li>
                本应用读取、同步邮件，并按管理员操作写回已读、星标或移入回收站。Google 的
                gmail.modify 授权范围包含发信能力，本应用不使用发信功能。
              </li>
              <li>本应用不会出售或出租用户数据，也不会将其用于广告投放或模型训练。</li>
              <li>仅在管理员显式创建公开分享链接时，按规则展示匹配的邮件内容。</li>
              <li>
                打开邮件正文时，浏览器默认加载外部图片。图片提供方可能获知访问时间和 IP 地址。
                可选择「隐藏外部图片」，设置保存在当前浏览器。
              </li>
            </ul>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-base font-semibold text-slate-900">3. 授权撤销与数据删除</h2>
            <p>
              你可以随时在 MailHub 后台「邮箱管理」中删除对应账户及其已同步邮件，也可以在{" "}
              <a
                href="https://myaccount.google.com/permissions"
                target="_blank"
                rel="noreferrer"
                className="text-blue-600 hover:underline"
              >
                Google 账号安全设置
              </a>{" "}
              或{" "}
              <a
                href="https://account.live.com/consent/Manage"
                target="_blank"
                rel="noreferrer"
                className="text-blue-600 hover:underline"
              >
                Microsoft 账号应用权限页
              </a>{" "}
              中随时撤销本应用的授权。
            </p>
          </section>
        </div>

        <div className="pt-4 border-t border-slate-100 text-xs text-slate-400 flex items-center justify-between">
          <span>MailHub Self-Hosted Instance</span>
          <Link href="/terms" className="text-blue-600 hover:underline">
            查看服务条款 →
          </Link>
        </div>
      </div>
    </div>
  );
}
