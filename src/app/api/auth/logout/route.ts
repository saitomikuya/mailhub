import { NextResponse } from "next/server";
import { clearSessionCookie } from "@/lib/auth";
import { handleApiError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    await clearSessionCookie(request);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleApiError(err);
  }
}
