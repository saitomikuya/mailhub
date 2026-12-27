import type { Metadata } from "next";
import Link from "next/link";
import { FileText, ArrowLeft } from "lucide-react";

export const metadata: Metadata = {
  title: "服务条款 — MailHub",
  description: "MailHub 自托管邮件聚合实例的服务条款",
};

export default function TermsPage() {
  return (
    <div className="min-h-screen bg-slate-50 py-12 px-4">
      <div className="max-w-3xl mx-auto bg-white border border-slate-200 rounded-2xl p-8 shadow-sm space-y-6">
        <div className="flex items-center justify-between gap-4 border-b border-slate-200 pb-4">
          <div className="flex items-center gap-2.5">
            <FileText className="w-6 h-6 text-blue-600" />
            <h1 className="text-2xl font-semibold text-slate-900">服务条款</h1>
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
          <section className="space-y-1.5">
            <h2 className="text-base font-semibold text-slate-900">1. 服务性质</h2>
            <p>
              本站点为个人或团队自托管的私有 <strong>MailHub</strong> 实例，不对公众开放注册，仅面向经管理员授权的用户提供邮件聚合与安全分享能力。
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-base font-semibold text-slate-900">2. 合规与使用规范</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li>使用者仅可接入本人拥有合法权限管理的邮箱账户。</li>
              <li>不得将本实例用于未经授权访问他人通信、垃圾邮件传播或违反所在地区法律法规的活动。</li>
              <li>创建公开分享链接时，请自行配置合理的匹配规则、访问口令与过期时间。</li>
            </ul>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-base font-semibold text-slate-900">3. 免责声明</h2>
            <p>
              本自托管服务按“现状（AS IS）”运行。实例管理员应妥善保管服务器密钥、
              <code className="px-1.5 py-0.5 rounded bg-slate-100 text-xs font-mono text-slate-800">
                ENCRYPTION_KEY
              </code>
              {" "}与管理员密码，并定期备份数据库与附件卷；因第三方邮件服务商策略调整、网络中断或配置不当导致的服务不可用或数据丢失，本应用不承担额外保证责任。
            </p>
          </section>
        </div>

        <div className="pt-4 border-t border-slate-100 text-xs text-slate-400 flex items-center justify-between">
          <span>MailHub Self-Hosted Instance</span>
          <Link href="/privacy" className="text-blue-600 hover:underline">
            查看隐私政策 →
          </Link>
        </div>
      </div>
    </div>
  );
}
