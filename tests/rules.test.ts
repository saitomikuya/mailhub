import { describe, expect, it } from "vitest";
import { evaluateEmailAgainstRule, SHARE_RULE_PRESETS, validateRegexPattern } from "@/lib/rules";

const ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";

describe("share rule evaluation", () => {
  const netflixPreset = SHARE_RULE_PRESETS.find((p) => p.id === "netflix-otp")!;
  const rule = {
    accountIds: [ACCOUNT_ID],
    whitelistConfig: netflixPreset.whitelistConfig,
    blacklistConfig: netflixPreset.blacklistConfig,
    timeWindowMinutes: netflixPreset.timeWindowMinutes,
  };

  it("allows matching Netflix temporary access code inside time window", () => {
    const now = new Date("2026-12-27T10:00:00Z");
    const res = evaluateEmailAgainstRule(
      {
        id: "e1",
        accountId: ACCOUNT_ID,
        fromAddress: "info@account.netflix.com",
        subject: "Your Netflix temporary access code",
        textBody: "Your code is 4829",
        receivedAt: new Date("2026-12-27T09:50:00Z"),
      },
      rule,
      now,
    );
    expect(res.allowed).toBe(true);
    expect(res.blockedByBlacklist).toBe(false);
  });

  it("blocks Netflix password reset even when sender matches whitelist", () => {
    const now = new Date("2026-12-27T10:00:00Z");
    const res = evaluateEmailAgainstRule(
      {
        id: "e2",
        accountId: ACCOUNT_ID,
        fromAddress: "info@account.netflix.com",
        subject: "Netflix temporary access code - reset password request",
        textBody: "Click here to reset your password",
        receivedAt: new Date("2026-12-27T09:55:00Z"),
      },
      rule,
      now,
    );
    expect(res.allowed).toBe(false);
    expect(res.blockedByBlacklist).toBe(true);
  });

  it("blocks Chinese sensitive keyword emails", () => {
    const now = new Date("2026-12-27T10:00:00Z");
    const res = evaluateEmailAgainstRule(
      {
        id: "e3",
        accountId: ACCOUNT_ID,
        fromAddress: "info@account.netflix.com",
        subject: "您的 Netflix 验证码",
        textBody: "有人请求重置密码，请确认",
        receivedAt: new Date("2026-12-27T09:55:00Z"),
      },
      rule,
      now,
    );
    expect(res.allowed).toBe(false);
    expect(res.blockedByBlacklist).toBe(true);
    expect(res.blockedTerm).toBe("重置密码");
  });

  it("blocks French Apple password reset emails", () => {
    const applePreset = SHARE_RULE_PRESETS.find((p) => p.id === "apple-receipt")!;
    const appleRule = {
      accountIds: [ACCOUNT_ID],
      whitelistConfig: applePreset.whitelistConfig,
      blacklistConfig: applePreset.blacklistConfig,
      timeWindowMinutes: null,
    };
    const res = evaluateEmailAgainstRule(
      {
        id: "e-fr-reset",
        accountId: ACCOUNT_ID,
        fromAddress: "no_reply@email.apple.com",
        subject: "Votre reçu Apple - Le mot de passe a été réinitialisé",
        textBody: "Votre compte Apple mot de passe réinitialisé.",
        receivedAt: new Date("2026-12-27T09:55:00Z"),
      },
      appleRule,
    );
    expect(res.allowed).toBe(false);
    expect(res.blockedByBlacklist).toBe(true);
  });

  it("allows genuine French Apple receipts mentioning purchase password preferences", () => {
    const applePreset = SHARE_RULE_PRESETS.find((p) => p.id === "apple-receipt")!;
    const appleRule = {
      accountIds: [ACCOUNT_ID],
      whitelistConfig: applePreset.whitelistConfig,
      blacklistConfig: applePreset.blacklistConfig,
      timeWindowMinutes: null,
    };
    const res = evaluateEmailAgainstRule(
      {
        id: "e-fr-receipt-ok",
        accountId: ACCOUNT_ID,
        fromAddress: "no_reply@email.apple.com",
        subject: "Votre reçu Apple",
        textBody:
          "TOTAL 17,99 €. Découvrez comment gérer les préférences applicables au mot de passe pour les achats dans iTunes, Apple Books et l’App Store.",
        receivedAt: new Date("2026-10-08T21:46:22Z"),
      },
      appleRule,
    );
    expect(res.allowed).toBe(true);
    expect(res.blockedByBlacklist).toBe(false);
  });

  it("rejects emails outside the configured time window", () => {
    const now = new Date("2026-12-27T10:00:00Z");
    const res = evaluateEmailAgainstRule(
      {
        id: "e4",
        accountId: ACCOUNT_ID,
        fromAddress: "info@account.netflix.com",
        subject: "Your Netflix temporary access code",
        textBody: "Your code is 1234",
        receivedAt: new Date("2026-12-27T08:00:00Z"),
      },
      rule,
      now,
    );
    expect(res.allowed).toBe(false);
    expect(res.expired).toBe(true);
  });

  it("rejects emails from unrelated accounts", () => {
    const res = evaluateEmailAgainstRule(
      {
        id: "e5",
        accountId: "22222222-2222-4222-8222-222222222222",
        fromAddress: "info@account.netflix.com",
        subject: "Your Netflix temporary access code",
        textBody: "Your code is 1234",
        receivedAt: new Date(),
      },
      rule,
    );
    expect(res.allowed).toBe(false);
    expect(res.accountMatched).toBe(false);
  });
});

describe("validateRegexPattern", () => {
  it("accepts safe regular expressions and empty strings", () => {
    expect(validateRegexPattern("").valid).toBe(true);
    expect(validateRegexPattern("(code|receipt)").valid).toBe(true);
    expect(validateRegexPattern("code[:\\s]+(\\d{4,6})").valid).toBe(true);
  });

  it("rejects invalid syntax", () => {
    const res = validateRegexPattern("[unclosed");
    expect(res.valid).toBe(false);
    expect(res.error).toContain("语法无效");
  });

  it("rejects nested quantifiers (ReDoS risk)", () => {
    expect(validateRegexPattern("(a+)+").valid).toBe(false);
    expect(validateRegexPattern("(?:foo*)+").valid).toBe(false);
    expect(validateRegexPattern("(.*)(.*)").valid).toBe(false);
  });

  it("rejects overly long regex patterns", () => {
    const res = validateRegexPattern("a".repeat(201));
    expect(res.valid).toBe(false);
    expect(res.error).toContain("200");
  });
});
