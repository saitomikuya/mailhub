import { describe, expect, it } from "vitest";
import {
  DEFAULT_SENSITIVE_BLACKLIST,
  evaluateEmailAgainstRule,
  prepareRuleMatcher,
  SHARE_RULE_PRESETS,
  validateRegexPattern,
} from "@/lib/rules";

const ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";

describe("share rule evaluation", () => {
  const netflixPreset = SHARE_RULE_PRESETS.find((p) => p.id === "netflix-otp")!;
  const rule = {
    accountIds: [ACCOUNT_ID],
    whitelistConfig: netflixPreset.whitelistConfig,
    blacklistConfig: netflixPreset.blacklistConfig,
    timeWindowMinutes: netflixPreset.timeWindowMinutes,
  };

  it("retains every preset term, its priority and literal custom keywords across a batch", () => {
    const now = new Date();
    const mail = {
      id: "mail",
      accountId: ACCOUNT_ID,
      fromAddress: "qa@example.invalid",
      subject: "Test",
      receivedAt: now,
      textBody: "",
    };
    const match = prepareRuleMatcher({ ...rule, whitelistConfig: {},
      blacklistConfig: { useDefaultSensitivePreset: true } }, now);
    for (const term of DEFAULT_SENSITIVE_BLACKLIST) {
      const result = match({ ...mail, textBody: "Hello " + term.toUpperCase() });
      expect(result.allowed).toBe(false);
      expect(result.blockedTerm).toBe(DEFAULT_SENSITIVE_BLACKLIST.find((t) => term.includes(t)));
    }
    expect(match({ ...mail, subject: "安全提醒", textBody: "Reset Password" }).blockedTerm)
      .toBe("reset password");
    const relaxed = prepareRuleMatcher({ ...rule, whitelistConfig: {},
      blacklistConfig: { useDefaultSensitivePreset: true, disabledDefaultKeywords: ["Reset Password"], keywords: ["X.*Y"] },
    }, now);
    expect(relaxed({ ...mail, subject: "reset password", textBody: "x1y" }).allowed).toBe(true);
    expect(relaxed({ ...mail, subject: "reset password X.*Y" }).blockedTerm).toBe("x.*y");
    expect(relaxed({ ...mail, subject: "reset password", textBody: "重置密码" }).blockedTerm).toBe("重置密码");
    expect(match(mail).allowed).toBe(true);
  });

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

  it("allows harmless footers mentioning two-factor authentication or email preferences", () => {
    const res = evaluateEmailAgainstRule(
      {
        id: "e-footer-ok",
        accountId: ACCOUNT_ID,
        fromAddress: "info@account.netflix.com",
        subject: "Your Netflix temporary access code",
        textBody:
          "Your code is 8492. You can manage two-factor authentication and change email preferences in settings.",
        receivedAt: new Date("2026-12-27T09:55:00Z"),
      },
      rule,
      new Date("2026-12-27T10:00:00Z"),
    );
    expect(res.allowed).toBe(true);
    expect(res.blockedByBlacklist).toBe(false);
  });

  it("respects per-share disabledDefaultKeywords while keeping other default rules active", () => {
    const customRule = {
      accountIds: [ACCOUNT_ID],
      whitelistConfig: { senderDomains: ["openai.com"] },
      blacklistConfig: {
        useDefaultSensitivePreset: true,
        disabledDefaultKeywords: ["reset your password"],
      },
      timeWindowMinutes: null,
    };
    expect(
      evaluateEmailAgainstRule(
        {
          id: "e-otp-allowed",
          accountId: ACCOUNT_ID,
          fromAddress: "noreply@tm.openai.com",
          subject: "Your ChatGPT code is 336920",
          textBody: "If this wasn't you, please reset your password immediately.",
          receivedAt: new Date("2026-12-27T09:55:00Z"),
        },
        customRule,
      ).allowed,
    ).toBe(true);
    expect(
      evaluateEmailAgainstRule(
        {
          id: "e-recovery-still-blocked",
          accountId: ACCOUNT_ID,
          fromAddress: "noreply@tm.openai.com",
          subject: "Account recovery notice",
          textBody: "Someone initiated account recovery.",
          receivedAt: new Date("2026-12-27T09:55:00Z"),
        },
        customRule,
      ).blockedByBlacklist,
    ).toBe(true);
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

  it("filters by whitelist recipientEmails using envelopeTo or toAddresses fallback", () => {
    const cfRule = {
      accountIds: [ACCOUNT_ID],
      whitelistConfig: { recipientEmails: ["Netflix@Moestar.org"] },
      blacklistConfig: { useDefaultSensitivePreset: true },
      timeWindowMinutes: null,
    };
    const baseEmail = {
      id: "e-cf-1",
      accountId: ACCOUNT_ID,
      fromAddress: "info@account.netflix.com",
      subject: "Your code",
      textBody: "1234",
      receivedAt: new Date("2026-12-27T09:55:00Z"),
    };
    const ccOnly = {
      ...baseEmail,
      envelopeTo: "another@moestar.org",
      toAddresses: ["Netflix@moestar.org"],
    };
    expect(evaluateEmailAgainstRule(ccOnly, cfRule).allowed).toBe(true);
    const exact = {
      ...cfRule,
      whitelistConfig: { ...cfRule.whitelistConfig, recipientScope: "envelope" as const },
    };
    expect(evaluateEmailAgainstRule(ccOnly, exact).allowed).toBe(false);
    expect(evaluateEmailAgainstRule({ ...ccOnly, envelopeTo: null }, exact).allowed).toBe(false);
    expect(
      evaluateEmailAgainstRule({ ...ccOnly, envelopeTo: "netflix@moestar.org" }, exact).allowed,
    ).toBe(true);
    expect(
      evaluateEmailAgainstRule(
        { ...baseEmail, envelopeTo: "netflix@moestar.org", toAddresses: ["list@other.com"] },
        cfRule,
      ).allowed,
    ).toBe(true);
    expect(
      evaluateEmailAgainstRule(
        { ...baseEmail, envelopeTo: null, toAddresses: ["netflix@moestar.org"] },
        cfRule,
      ).allowed,
    ).toBe(true);
    expect(
      evaluateEmailAgainstRule(
        { ...baseEmail, envelopeTo: "apple@moestar.org", toAddresses: ["apple@moestar.org"] },
        cfRule,
      ).allowed,
    ).toBe(false);
    expect(
      evaluateEmailAgainstRule(
        { ...baseEmail, envelopeTo: "anything@moestar.org" },
        { ...cfRule, whitelistConfig: {} },
      ).allowed,
    ).toBe(true);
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
