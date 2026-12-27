import type { Metadata } from "next";
import { headers } from "next/headers";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { emails } from "@/db/schema";
import { getClientIp } from "@/lib/http";
import {
  buildPublicRulePayload,
  getFilteredPublicEmails,
  logShareAccess,
} from "@/lib/public-share";
import { checkRateLimit, getRefreshCooldown } from "@/lib/rate-limit";
import { findActiveRule } from "@/lib/share-access";
import { PublicShareClient } from "@/components/public-share-client";
import type { InitialPublicBody } from "@/components/public/mail";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "安全分享页面 — MailHub",
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default async function PublicSharePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const rule = await findActiveRule(token);

  if (!rule) {
    return (
      <PublicShareClient
        token={token}
        initialFailure={{ status: 404, message: "分享链接无效或已停用" }}
      />
    );
  }

  // Passcode-protected shares verify their path-scoped cookie via /api/public/[token].
  if (rule.passcodeHash) {
    return <PublicShareClient token={token} />;
  }

  const headerStore = await headers();
  const fakeRequest = new Request("http://localhost", { headers: headerStore });
  const ip = getClientIp(fakeRequest);
  const rl = checkRateLimit(`pub:view:${token}:${ip}`, 60, 60_000);
  if (!rl.allowed) {
    return (
      <PublicShareClient
        token={token}
        initialFailure={{
          status: 429,
          message: `请求过于频繁，请 ${rl.retryAfterSec} 秒后重试`,
        }}
      />
    );
  }

  const items = await getFilteredPublicEmails(rule, { summary: true });

  let initialBody: InitialPublicBody | undefined;
  if (rule.allowRawBody && rule.mode === "RECEIPT" && items.length > 0) {
    const firstId = items[0].id;
    const [body] = await getDb()
      .select({
        htmlBodySanitized: emails.htmlBodySanitized,
        textBody: emails.textBody,
      })
      .from(emails)
      .where(and(eq(emails.id, firstId), eq(emails.isDeleted, false)))
      .limit(1);
    if (body) {
      initialBody = {
        emailId: firstId,
        htmlBodySanitized: body.htmlBodySanitized,
        textBody: body.textBody,
      };
    }
  }

  void logShareAccess({
    ruleId: rule.id,
    action: "VIEW",
    clientIp: ip,
    userAgent: headerStore.get("user-agent") ?? "",
  });

  const cooldownRemainingSec = getRefreshCooldown().getRemainingCooldownSec(
    `rule:${rule.id}`,
    rule.refreshCooldownSec,
  );

  return (
    <PublicShareClient
      token={token}
      initialData={{
        serverTime: Date.now(),
        rule: buildPublicRulePayload(rule, cooldownRemainingSec),
        emails: items,
      }}
      initialBody={initialBody}
    />
  );
}
