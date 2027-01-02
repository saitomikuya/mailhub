import { NextResponse } from "next/server";
import { AuthError } from "./auth";

export function getClientIp(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip");
  if (cfIp) return cfIp.trim();
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  const realIp = request.headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  return "unknown";
}

export function getAppBaseUrl(request?: Request): string {
  const envBase = process.env.APP_BASE_URL?.trim();
  if (envBase) return envBase.replace(/\/+$/, "");
  if (request) {
    const url = new URL(request.url);
    return `${url.protocol}//${url.host}`;
  }
  return "http://localhost:3000";
}

export function isRequestHttps(request?: Request): boolean {
  if (request) {
    const forwardedProto = request.headers
      .get("x-forwarded-proto")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();
    if (forwardedProto) {
      return forwardedProto === "https";
    }
    try {
      return new URL(request.url).protocol === "https:";
    } catch {
      return false;
    }
  }
  return process.env.APP_BASE_URL?.startsWith("https://") ?? false;
}

export function jsonError(message: string, status = 400): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

export class RequestError extends Error {
  constructor(
    message: string,
    public readonly status = 400,
  ) {
    super(message);
  }
}

export function handleApiError(err: unknown): NextResponse {
  if (err instanceof RequestError) return jsonError(err.message, err.status);
  if (err instanceof AuthError) {
    return jsonError("登录已过期，请重新登录", 401);
  }
  const code = (err as { code?: string })?.code;
  const dbCode = (err as { cause?: { code?: string } })?.cause?.code ?? code;
  if (dbCode === "40001" || dbCode === "40P01") return jsonError("数据已变化，请刷新后重试", 409);
  if (dbCode === "57014") return jsonError("查询超时，请缩小搜索范围", 503);
  if (code === "ENOENT") return jsonError("文件已不存在", 404);
  // Database errors can contain parameter values, paths or provider headers.
  console.error("[api] request failed", err instanceof Error ? err.name : "error", code ?? "");
  return jsonError("服务暂时不可用，请稍后重试", 500);
}

export function isValidUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function inboxView(request: Request) {
  const view = request.headers.get("x-mailhub-view");
  return view && isValidUuid(view) ? view : undefined;
}

export const PUBLIC_NOINDEX_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
} as const;
