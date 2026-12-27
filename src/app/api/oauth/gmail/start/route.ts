import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { generateSecureToken } from "@/lib/crypto";
import { handleApiError, isRequestHttps, jsonError } from "@/lib/http";
import { getGmailAuthUrl, isGmailOAuthConfigured } from "@/lib/mail/gmail";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requireAdmin();
    if (!(await isGmailOAuthConfigured())) {
      return jsonError("尚未配置 Gmail OAuth 密钥，请前往后台“系统设置”填写", 400);
    }
    const state = generateSecureToken(16);
    const cookieStore = await cookies();
    cookieStore.set("oauth_state_gmail", state, {
      httpOnly: true,
      sameSite: "lax",
      secure: isRequestHttps(request),
      maxAge: 600,
      path: "/",
    });
    const loginHint = new URL(request.url).searchParams.get("loginHint")?.trim() || undefined;
    const url = await getGmailAuthUrl(state, request, loginHint);
    return NextResponse.redirect(url);
  } catch (err) {
    return handleApiError(err);
  }
}
