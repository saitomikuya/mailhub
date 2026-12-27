import { NextResponse } from "next/server";
import { getAdminSession, hasAdminUser } from "@/lib/auth";
import { handleApiError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const initialized = await hasAdminUser();
    const session = initialized ? await getAdminSession() : null;
    return NextResponse.json({
      initialized,
      authenticated: Boolean(session),
      user: session?.user ?? null,
    });
  } catch (err) {
    return handleApiError(err);
  }
}
