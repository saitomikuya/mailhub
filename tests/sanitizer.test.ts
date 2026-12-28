import { describe, expect, it } from "vitest";
import { makeSnippet, sanitizeEmailHtml } from "@/lib/sanitizer";

describe("HTML sanitizer", () => {
  it("strips script tags, event handlers, and javascript URLs", () => {
    const dirty = `
      <div>
        <script>alert('xss')</script>
        <p onclick="alert(1)">Hello</p>
        <a href="javascript:alert(2)">Bad Link</a>
        <a href="https://apple.com/receipt">Good Link</a>
        <iframe src="https://evil.com"></iframe>
      </div>
    `;
    const clean = sanitizeEmailHtml(dirty);
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("alert(");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("javascript:");
    expect(clean).not.toContain("<iframe");
    expect(clean).toContain('href="https://apple.com/receipt"');
    expect(clean).toContain('rel="noopener noreferrer nofollow"');
  });

  it("blocks remote images when requested and resolves CID inline images", () => {
    const html = `<img src="https://tracker.example.com/pixel.gif"><img src="cid:logo1">`;
    const clean = sanitizeEmailHtml(html, {
      blockRemoteImages: true,
      cidMap: { logo1: "data:image/png;base64,AAAA" },
    });
    expect(clean).not.toContain(' src="https://tracker.example.com');
    expect(clean).toContain('data-blocked-src="https://tracker.example.com/pixel.gif"');
    expect(clean).toContain('src="data:image/png;base64,AAAA"');
  });

  it("preserves safe <style> rules, class/id attributes, and <body> classes while stripping unsafe CSS", () => {
    const html = `
      <html>
        <head>
          <style>
            @import url("https://evil.example/a.css");
            @font-face { font-family: Bad; src: url("https://evil.example/font.woff2"); }
            .custom-hnrueo { max-width: 660px; margin: 0 auto; background-image: url("https://evil.example/bg.png"); }
            .custom-1bmuuw6 { color: #333333; position: fixed; width: expression(alert(1)); }
            .breakout { color: red; </style><script>alert(1)</script><style> }
          </style>
        </head>
        <body class="custom-1bmuuw6"><div id="email_container" class="ltr custom-hnrueo"><p class="p" onclick="alert(1)">Facture</p></div></body>
      </html>
    `;
    const clean = sanitizeEmailHtml(html);
    expect(clean).toContain("<style>");
    expect(clean).toContain(".custom-hnrueo");
    expect(clean).toContain("max-width: 660px");
    expect(clean).toContain('<div class="custom-1bmuuw6">');
    expect(clean).toContain('id="email_container"');
    expect(clean).toContain('class="ltr custom-hnrueo"');
    expect(clean).not.toContain("@import");
    expect(clean).not.toContain("@font-face");
    expect(clean).not.toContain("url(");
    expect(clean).not.toContain("expression(");
    expect(clean).not.toContain("position: fixed");
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("onclick");

    // Double sanitization must be idempotent
    const second = sanitizeEmailHtml(clean);
    expect(second).toBe(clean);
  });

  it("cleans HTML comments and raw URLs from snippets", () => {
    expect(makeSnippet("<!--[if !mso]><!--> Hello https://x.com/a?b=1 world", "")).toBe("Hello world");
    expect(makeSnippet("Prefix <https://example.com/long?x=1> <![endif]--> suffix <!--", "")).toBe(
      "Prefix suffix",
    );
  });

  it("strips image/cid placeholders, divider runs, zero-width chars, and repeated subject prefixes", () => {
    expect(
      makeSnippet("[image: Google] 您已授权访问您的某些账号数据", "", "安全提醒"),
    ).toBe("您已授权访问您的某些账号数据");
    expect(
      makeSnippet("[cid:logoimg] -------------------------------- 2026年12月27日 订单号：ABC123", "", "Apple 收据"),
    ).toBe("2026年12月27日 订单号：ABC123");
    expect(
      makeSnippet("重要提示：如何更新 Netflix 同户设备 该链接将于 15 分钟后失效", "", "重要提示：如何更新 Netflix 同户设备"),
    ).toBe("该链接将于 15 分钟后失效");
    expect(makeSnippet("收据\u200b\u200c\ufeff ==== 感谢您的购买 22.99 EUR", "", "Apple 收据")).toBe(
      "收据 感谢您的购买 22.99 EUR",
    );
  });
});
