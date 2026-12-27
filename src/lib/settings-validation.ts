export interface BaseUrlAnalysis {
  valid: boolean;
  normalized: string;
  origin: string | null;
  warnings: string[];
  error?: string;
}

const IPV4_REGEX = /^\d{1,3}(\.\d{1,3}){3}$/;

export function analyzeBaseUrl(rawUrl: string): BaseUrlAnalysis {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (!trimmed) {
    return { valid: true, normalized: "", origin: null, warnings: [] };
  }

  if (!/^https?:\/\/.+/i.test(trimmed)) {
    return {
      valid: false,
      normalized: trimmed,
      origin: null,
      warnings: [],
      error: "站点地址必须以 http:// 或 https:// 开头且格式合法",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      normalized: trimmed,
      origin: null,
      warnings: [],
      error: "站点地址必须以 http:// 或 https:// 开头且格式合法",
    };
  }

  if (
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash ||
    /[\\?#\s]/.test(trimmed) ||
    !parsed.host
  ) {
    return {
      valid: false,
      normalized: trimmed,
      origin: null,
      warnings: [],
      error: "仅填写站点域名和端口，不要包含路径、账号或参数",
    };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const isLocalhost = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  const isRawIp = IPV4_REGEX.test(hostname) || hostname.includes(":");
  const warnings: string[] = [];

  if (isRawIp && !isLocalhost) {
    warnings.push(
      "纯 IP 地址无法用于 Google OAuth2、Microsoft Entra ID 回调，也容易被 Cloudflare Worker 拦截，建议配置正式域名 + HTTPS。",
    );
  }

  if (parsed.protocol === "http:" && !isLocalhost) {
    warnings.push(
      "非本机 HTTP 地址会被 Microsoft Entra ID 与 Google OAuth2（生产模式）拒绝，请配置 HTTPS 反向代理。",
    );
  }

  return {
    valid: true,
    normalized: parsed.origin,
    origin: parsed.origin,
    warnings,
  };
}
