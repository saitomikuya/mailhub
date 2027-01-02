import { describe, it, expect } from "vitest";
import { detectMailBrand } from "@/components/brand";
import { inferProvider, parseImportText } from "@/lib/import";
import { analyzeBaseUrl } from "@/lib/settings-validation";
import { shareRuleBodySchema, shareRulePatchSchema } from "@/lib/share-schema";
import { getPayload, initialDraft, localDate, scopeFor, type Rule } from "@/components/shares/model";
import { evaluateEmailAgainstRule, SHARE_RULE_PRESETS } from "@/lib/rules";
import { parseRawMime } from "@/lib/mail/mime";

const accountId = "22222222-6666-4444-9999-555555555555";
const id = "22222222-7777-4444-9999-555555555555";
const box = { id: accountId, email: "box@example.invalid", displayName: "Example", groupName: "Test" };
const source = {
  id,
  accountId,
  accountEmail: box.email,
  fromAddress: "team@example.invalid",
  fromName: "Team",
  subject: "Receipt",
  extractedData: { codes: [], actionLinks: [] },
};
const email = { ...source, receivedAt: new Date(), textBody: "Thank you" };

describe("import formats", () => {
  it("accepts quoted delimiters, escaped quotes, headers and comments", () => {
    expect(
      parseImportText('# setup\nemail,password,host,groupName\r\nbox@foo.com,"abc,12""3",,"Team, A"'),
    ).toEqual([{ email: "box@foo.com", password: 'abc,12"3', groupName: "Team, A" }]);
  });
  it("accepts a JSON object or list", () => {
    expect(parseImportText('{"email":"a"}')).toEqual([{ email: "a" }]);
    expect(parseImportText('[{"email":"a"}]')).toEqual([{ email: "a" }]);
  });
  it("reports invalid lines without echoing secrets", () => {
    expect(() => parseImportText('a,b\nb,"private')).toThrow("第 2 行");
    expect(() => parseImportText("bad")).toThrow("格式错误");
    expect(() => parseImportText("[bad")).toThrow("JSON 格式错误");
  });
  it("only assigns server defaults for known exact domains", () => {
    expect(inferProvider("a@Gmail.Com")).toBe("gmail");
    expect(inferProvider("a@foxmail.com")).toBe("qq");
    expect(inferProvider("a@vip.qq.com")).toBe("qq");
    expect(inferProvider("a@outlook.com")).toBe("outlook");
    expect(inferProvider("a@126.com")).toBe("netease126");
    expect(inferProvider("a@icloud.com")).toBe("icloud");
    expect(inferProvider("a@yahoo.com")).toBe("yahoo");
    expect(inferProvider("a@sina.com")).toBe("sina");
    expect(inferProvider("a@aliyun.com")).toBe("aliyun");
    expect(inferProvider("a@139.com")).toBe("mail139");
    expect(inferProvider("a@189.cn")).toBe("mail189");
    expect(inferProvider("a@fastmail.com")).toBe("fastmail");
    expect(inferProvider("a@zoho.com")).toBe("zoho");
    expect(inferProvider("a@yandex.com")).toBe("yandex");
    expect(inferProvider("a@notgmail.com")).toBeUndefined();
  });
  it("detects mainstream mailbox brands from provider and email domain", () => {
    expect(detectMailBrand("gmail_oauth", "user@custom.com")).toBe("gmail");
    expect(detectMailBrand("outlook_oauth", "user@custom.com")).toBe("outlook");
    expect(detectMailBrand("forward_virtual", "user@qq.com")).toBe("forward");
    expect(detectMailBrand("cloudflare_domain", "*@moestar.org")).toBe("cloudflare");
    expect(detectMailBrand("imap", "12345@qq.com")).toBe("qq");
    expect(detectMailBrand("imap", "name@foxmail.com")).toBe("foxmail");
    expect(detectMailBrand("imap", "name@163.com")).toBe("netease163");
    expect(detectMailBrand("imap", "name@126.com")).toBe("netease126");
    expect(detectMailBrand("imap", "name@icloud.com")).toBe("icloud");
    expect(detectMailBrand("imap", "name@yahoo.com")).toBe("yahoo");
    expect(detectMailBrand("imap", "name@proton.me")).toBe("proton");
    expect(detectMailBrand("imap", "name@gmail.com")).toBe("gmail");
    expect(detectMailBrand("imap", "name@outlook.com")).toBe("outlook");
    expect(detectMailBrand("imap", "name@custom-domain.example")).toBe("imap");
  });
});
describe("settings", () => {
  it.each([
    "https://name:secret@example.com",
    "https://example.com/api",
    "https://example.com/?x=1",
    "http://example.com/#x",
    "ftp://example.com",
  ])("rejects an unsuitable site origin %s", (url) => {
    expect(analyzeBaseUrl(url).valid).toBe(false);
  });
  it("normalizes site roots", () => {
    expect(analyzeBaseUrl("  https://Example.com:443/  ").normalized).toBe("https://example.com");
  });
});

describe("share editor and policy", () => {
  it("does not silently select every mailbox", () => {
    expect(initialDraft({}, [box]).accountIds).toEqual([accountId]);
    expect(initialDraft({}, [box, { ...box, id }]).accountIds).toEqual([]);
  });
  it("sharing from the reader is scoped to one message with a link expiry", () => {
    const draft = initialDraft({ source }, [box]);
    const rule = getPayload(draft, id);
    expect(rule.expiresAt).toBeTruthy();
    expect(rule.sourceEmailId).toBe(id);
    expect(rule.timeWindowMinutes).toBeNull();
    expect(shareRuleBodySchema.safeParse(rule).success).toBe(true);
    expect(evaluateEmailAgainstRule(email, rule).allowed).toBe(true);
    expect(evaluateEmailAgainstRule({ ...email, id: "later" }, rule).allowed).toBe(false);
  });
  it("round-trips disabledDefaultKeywords through draft, payload, and schema", () => {
    const rule: Rule = {
      updatedAt: "2026-01-01T00:00:00.000Z",
      ...SHARE_RULE_PRESETS[1],
      id,
      name: "Apple",
      token: "apple-demo",
      isActive: true,
      hasPasscode: false,
      blacklistConfig: {
        useDefaultSensitivePreset: true,
        disabledDefaultKeywords: ["reset your password"],
        keywords: ["custom-block"],
      },
      expiresAt: null,
      accountIds: [accountId],
      sourceEmailId: null,
      customExtractRegex: null,
      accessCount: 0,
      lastAccessAt: null,
    };
    const draft = initialDraft({ rule }, [box]);
    expect(draft.disabledDefaults).toEqual(["reset your password"]);
    const payload = getPayload(draft, undefined, rule);
    expect(payload.blacklistConfig.disabledDefaultKeywords).toEqual(["reset your password"]);
    expect(shareRuleBodySchema.safeParse(payload).success).toBe(true);
  });
  it("round-trips recipientEmails in share draft and schema", () => {
    const cfBox = {
      id: accountId,
      email: "*@moestar.org",
      displayName: "moestar.org",
      groupName: "Cloudflare 域名",
      provider: "cloudflare_domain" as const,
    };
    const draft = initialDraft({}, [cfBox]);
    draft.name = "CF Netflix";
    draft.recipientEmails = "Netflix@moestar.org，apple@moestar.org";
    const payload = getPayload(draft);
    expect(payload.whitelistConfig.recipientEmails).toEqual(["netflix@moestar.org", "apple@moestar.org"]);
    expect(shareRuleBodySchema.safeParse(payload).success).toBe(true);
  });
  it("converts comma-separated senders into exact addresses and domain matches", () => {
    const draft = initialDraft({}, [box]);
    draft.senders = "@corp.invalid，team@example.invalid, corp.invalid";
    draft.subjectKeywords = "Invoice,Receipt";
    const rule = scopeFor(draft);
    expect(evaluateEmailAgainstRule(email, rule).allowed).toBe(true);
    expect(evaluateEmailAgainstRule({ ...email, fromAddress: "x@corp.invalid" }, rule).allowed).toBe(
      true,
    );
    expect(evaluateEmailAgainstRule({ ...email, fromAddress: "x@example.invalid" }, rule).allowed).toBe(
      false,
    );
  });
  it("keeps the original password, exact expiry and exclusion regex on edit", () => {
    const template = SHARE_RULE_PRESETS[0];
    const rule: Rule = {
      updatedAt: "2026-01-01T00:00:00.000Z",
      ...template,
      id,
      name: "Test",
      token: "example",
      isActive: true,
      hasPasscode: true,
      blacklistConfig: { useDefaultSensitivePreset: true, regex: "private" },
      expiresAt: "2030-02-03T01:02:35.456Z",
      accountIds: [accountId],
      sourceEmailId: null,
      customExtractRegex: null,
      accessCount: 0,
      lastAccessAt: null,
    };
    const draft = initialDraft({ rule }, [box]);
    expect(draft.expiresAt).toBe(localDate(rule.expiresAt!));
    const payload = getPayload(draft, undefined, rule);
    expect(JSON.stringify(payload)).not.toContain("passcode");
    expect(payload.expiresAt).toBe(rule.expiresAt);
    expect(payload.blacklistConfig.regex).toBe("private");
    expect(getPayload({ ...draft, locked: false }, undefined, rule).passcode).toBeNull();
  });
  it("does not grant document downloads when mail content is hidden", () => {
    const draft = initialDraft({ source }, [box]);
    const payload = getPayload(
      { ...draft, allowRawBody: false, allowDownloadEml: true, allowDownloadPdf: true },
      id,
    );
    expect(payload.allowDownloadEml).toBe(false);
    expect(payload.allowDownloadPdf).toBe(false);
  });
  it("rejects invalid access codes and malformed regular expressions", () => {
    expect(shareRulePatchSchema.safeParse({ passcode: "123" }).success).toBe(false);
    expect(shareRulePatchSchema.safeParse({ blacklistConfig: { regex: "[" } }).success).toBe(false);
    expect(shareRulePatchSchema.safeParse({ customExtractRegex: "(a+)+" }).success).toBe(false);
  });
  it("fails closed with a malformed existing blocklist", () => {
    const rule = {
      ...scopeFor(initialDraft({ source }, [box]), id),
      blacklistConfig: { useDefaultSensitivePreset: true, regex: "[" },
    };
    expect(evaluateEmailAgainstRule(email, rule).allowed).toBe(false);
  });
  it("round-trips every bundled preset through the editor and server schema", () => {
    for (const preset of SHARE_RULE_PRESETS) {
      const payload = getPayload(initialDraft({ preset }, [box]));
      expect(shareRuleBodySchema.safeParse(payload).success).toBe(true);
      expect(payload.timeWindowMinutes).toBe(preset.timeWindowMinutes);
      expect(payload.maxItems).toBe(preset.maxItems);
      expect(payload.allowActionLinks).toBe(preset.allowActionLinks);
    }
  });
  it("configures Netflix preset to hide raw body and allow only a single get-code button", () => {
    const netflix = SHARE_RULE_PRESETS.find((p) => p.id === "netflix-otp")!;
    expect(netflix.allowRawBody).toBe(false);
    expect(netflix.allowActionLinks).toBe(true);
    expect(netflix.actionLinkConfig.maxLinks).toBe(1);
    expect(netflix.actionLinkConfig.blockSensitiveLinks).toBe(true);
    const payload = getPayload(initialDraft({ preset: netflix }, [box]));
    expect(payload.allowRawBody).toBe(false);
    expect(payload.allowActionLinks).toBe(true);
    expect(payload.allowDownloadEml).toBe(false);
    expect(payload.allowDownloadPdf).toBe(false);
    expect(shareRuleBodySchema.safeParse(payload).success).toBe(true);
  });
  it("rejects invalid action link regex patterns", () => {
    expect(shareRulePatchSchema.safeParse({ actionLinkConfig: { allowRegex: "[" } }).success).toBe(
      false,
    );
    expect(
      shareRuleBodySchema.safeParse({
        ...getPayload(initialDraft({ source }, [box]), id),
        actionLinkConfig: { allowRegex: "(a+)+" },
      }).success,
    ).toBe(false);
  });
});
it("strips database-incompatible NUL characters from the displayed body", async () => {
  const raw = Buffer.from(
    "From: a@example.invalid\r\nTo: x@example.invalid\r\nSubject: Text\r\nContent-Type: text/plain\r\n\r\na\0b",
  );
  const mime = await parseRawMime(raw);
  expect(mime.text).toBe("ab");
  expect(raw.includes(0)).toBe(true);
});
