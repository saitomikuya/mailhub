import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, jsonError } from "@/lib/http";
import { emailFilters } from "@/lib/email-filters";
import { getEmailListPage } from "@/lib/inbox-data";

export const dynamic = "force-dynamic";

function boundedPage(input: string | null, fallback: number, max: number) {
  const n = Number(input);
  return Number.isSafeInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}

export async function GET(request: Request) {
  try {
    await requireAdmin();
    const params = new URL(request.url).searchParams;
    const filters = emailFilters.safeParse({
      accountId: params.get("accountId") || undefined,
      group: params.get("group") || undefined,
      q: params.get("q") || undefined,
      recipient: params.get("recipient") || undefined,
      unreadOnly: params.get("unreadOnly") === "true",
      starredOnly: params.get("starredOnly") === "true",
      hasOtp: params.get("hasOtp") === "true",
      hasAttachments: params.get("hasAttachments") === "true",
    });
    if (!filters.success) return jsonError(filters.error.issues[0].message);
    const page = boundedPage(params.get("page"), 1, 1_000_000);
    const pageSize = boundedPage(params.get("pageSize"), 30, 100);
    return NextResponse.json(
      await getEmailListPage(filters.data, page, pageSize, {
        cursor: params.get("cursor") || undefined,
        deferCount: params.get("count") === "defer",
        signal: request.signal,
      }),
    );
  } catch (err) {
    return handleApiError(err);
  }
}
