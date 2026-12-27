import { describe, expect, it } from "vitest";
import { isRequestHttps } from "@/lib/http";
import { maskSecret } from "@/lib/settings";
import { analyzeBaseUrl } from "@/lib/settings-validation";

describe("settings helpers", () => {
  it("masks secrets safely without leaking full value", () => {
    expect(maskSecret("")).toBe("");
    expect(maskSecret("   ")).toBe("");
    expect(maskSecret("short")).toBe("•••••");
    expect(maskSecret("12345678")).toBe("••••••••");
    expect(maskSecret("GOCSPX-abcdef1234567890")).toBe("GOCS••••7890");
  });

  it("analyzes base URLs for OAuth and Cloudflare compatibility", () => {
    expect(analyzeBaseUrl("")).toEqual({
      valid: true,
      normalized: "",
      origin: null,
      warnings: [],
    });

    const httpsDomain = analyzeBaseUrl("https://mail.example.com/");
    expect(httpsDomain.valid).toBe(true);
    expect(httpsDomain.normalized).toBe("https://mail.example.com");
    expect(httpsDomain.origin).toBe("https://mail.example.com");
    expect(httpsDomain.warnings).toEqual([]);

    const localhost = analyzeBaseUrl("http://localhost:3000/");
    expect(localhost.valid).toBe(true);
    expect(localhost.normalized).toBe("http://localhost:3000");
    expect(localhost.warnings).toEqual([]);

    const rawIpHttp = analyzeBaseUrl("http://203.0.113.10:3000");
    expect(rawIpHttp.valid).toBe(true);
    expect(rawIpHttp.origin).toBe("http://203.0.113.10:3000");
    expect(rawIpHttp.warnings.length).toBe(2);

    const domainHttp = analyzeBaseUrl("http://mail.example.com");
    expect(domainHttp.valid).toBe(true);
    expect(domainHttp.warnings.length).toBe(1);

    const invalid = analyzeBaseUrl("ftp://mail.example.com");
    expect(invalid.valid).toBe(false);
    expect(invalid.error).toBeTruthy();

    const malformed = analyzeBaseUrl("https://");
    expect(malformed.valid).toBe(false);
  });

  it("detects HTTPS accurately from forwarded headers and URL protocol", () => {
    expect(
      isRequestHttps(
        new Request("http://127.0.0.1:3000/api/auth/login", {
          headers: { "x-forwarded-proto": "https" },
        }),
      ),
    ).toBe(true);

    expect(
      isRequestHttps(
        new Request("http://127.0.0.1:3000/api/auth/login", {
          headers: { "x-forwarded-proto": "http, https" },
        }),
      ),
    ).toBe(false);

    expect(
      isRequestHttps(new Request("https://mail.example.com/api/auth/login")),
    ).toBe(true);

    expect(
      isRequestHttps(new Request("http://203.0.113.10:3000/api/auth/login")),
    ).toBe(false);
  });
});
