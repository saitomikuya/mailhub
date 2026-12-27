import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { insertMailbox } from "@/lib/mail/accounts";
import { publishEvent } from "@/db/pubsub";
import { requireAdmin } from "@/lib/auth";
import { encryptJson, timingSafeEqualStr } from "@/lib/crypto";
import { getAppBaseUrl } from "@/lib/http";
import { exchangeOutlookCode } from "@/lib/mail/outlook";
import { getRuntimeSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const settings = await getRuntimeSettings().catch(() => null);
  const baseUrl = (settings?.appBaseUrl || getAppBaseUrl(request)).replace(/\/+$/, "");
  const redirectWithMsg = (param: string, msg: string) =>
    NextResponse.redirect(`${baseUrl}/admin/accounts?${param}=${encodeURIComponent(msg)}`);

  try {
    await requireAdmin();
    const { searchParams } = new URL(request.url);
    const error = searchParams.get("error");
    if (error) {
      const desc = searchParams.get("error_description") || error;
      return redirectWithMsg("error", `Outlook 授权被取消: ${desc}`);
    }

    const code = searchParams.get("code");
    const state = searchParams.get("state");
    const cookieStore = await cookies();
    const expectedState = cookieStore.get("oauth_state_outlook")?.value ?? "";
    cookieStore.delete("oauth_state_outlook");

    if (!code || !state || !expectedState || !timingSafeEqualStr(state, expectedState)) {
      return redirectWithMsg("error", "OAuth state 校验失败，请重试");
    }

    const creds = await exchangeOutlookCode(code, request);
    const { id: accountId } = await insertMailbox(
      {
        email: creds.email,
        displayName: creds.email.split("@")[0],
        groupName: "Outlook",
        provider: "outlook_oauth",
        credentialsEnc: encryptJson(creds),
        syncIntervalSec: 120,
        status: "active",
      },
      true,
    );

    await publishEvent("sync_request", { accountId, force: true });
    return redirectWithMsg("success", `已成功接入 Outlook: ${creds.email}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Outlook 授权失败";
    return redirectWithMsg("error", msg);
  }
}
