import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "MailHub · 邮件中心",
  description: "集中收取邮件，按需分享验证码与收据。",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body className="min-h-screen bg-white text-ink antialiased selection:bg-blue-100 selection:text-blue-900">
        {children}
      </body>
    </html>
  );
}
