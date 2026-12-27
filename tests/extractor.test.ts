import { describe, expect, it } from "vitest";
import {
  extractEmailData,
  filterActionLinks,
  sanitizeStoredActionLinks,
} from "@/lib/extractor";

describe("OTP & action link extractor", () => {
  it("extracts Netflix 4-digit sign-in code and household confirm link", () => {
    const data = extractEmailData({
      fromAddress: "info@account.netflix.com",
      subject: "Your Netflix temporary access code",
      textBody: "Enter this code to watch temporarily:\n\n4829\n\nThank you!",
      htmlBody: `<p>Your code is <strong>4829</strong></p><a href="https://www.netflix.com/account/travel/verify?nftoken=abc123">Get Code</a><a href="https://www.netflix.com/account/update-primary-location?token=xyz">Yes, This Was Me</a>`,
    });

    expect(data.platform).toBe("Netflix");
    expect(data.codes[0]?.code).toBe("4829");
    expect(data.actionLinks.length).toBe(2);
    expect(data.actionLinks.some((l) => l.kind === "household")).toBe(true);
  });

  it("extracts Apple ID 6-digit verification code", () => {
    const data = extractEmailData({
      fromAddress: "appleid@id.apple.com",
      subject: "Verify your Apple Account",
      textBody: "Your Apple ID verification code is: 739104. It expires in 10 minutes.",
    });

    expect(data.platform).toBe("Apple");
    expect(data.codes[0]?.code).toBe("739104");
  });

  it("extracts Apple receipt summary (order ID, amount, date)", () => {
    const data = extractEmailData({
      fromAddress: "no_reply@email.apple.com",
      subject: "Your receipt from Apple.",
      textBody: `
        ORDER ID: MK8X291PQ7
        DATE: Dec 20, 2026
        iCloud+ with 200GB storage
        TOTAL: $2.99
      `,
    });

    expect(data.platform).toBe("Apple");
    expect(data.receiptSummary?.orderId).toBe("MK8X291PQ7");
    expect(data.receiptSummary?.amount).toBe("$2.99");
    expect(data.receiptSummary?.currency).toBe("USD");
  });

  it("extracts Apple receipt summary cleanly from HTML-only emails without merging tags", () => {
    const data = extractEmailData({
      fromAddress: "no_reply@email.apple.com",
      subject: "Your receipt from Apple.",
      textBody: "",
      htmlBody: `<table><tr><td><p>ORDER ID: MK8X291PQ7</p><p>DATE: Dec 27, 2026</p><p>TOTAL: $14.99</p></td></tr></table>`,
    });

    expect(data.receiptSummary?.orderId).toBe("MK8X291PQ7");
    expect(data.receiptSummary?.amount).toBe("$14.99");
  });

  it("extracts Chinese heuristic OTP while ignoring years and colors", () => {
    const data = extractEmailData({
      fromAddress: "noreply@openai.com",
      subject: "OpenAI 登录验证码",
      textBody: "© 2026 OpenAI. 背景色 #123456。您的登录验证码是 582013，请在 10 分钟内使用。",
    });

    expect(data.platform).toBe("OpenAI");
    expect(data.codes.some((c) => c.code === "582013")).toBe(true);
    expect(data.codes.some((c) => c.code === "2026")).toBe(false);
    expect(data.codes.some((c) => c.code === "123456")).toBe(false);
  });

  it("supports custom regex extraction override", () => {
    const data = extractEmailData({
      fromAddress: "noreply@example.com",
      subject: "Auth token",
      textBody: "Your special token is [AB-9941]!",
      customRegex: "token is \\[([A-Z0-9-]+)\\]",
    });

    expect(data.codes[0]?.code).toBe("AB-9941");
    expect(data.codes[0]?.source).toBe("custom");
  });

  it("extracts French Apple receipt summary with trailing Euro currency", () => {
    const data = extractEmailData({
      fromAddress: "no_reply@email.apple.com",
      subject: "Votre reçu Apple",
      textBody: "DATE: 19 déc. 2026\nN° de commande: MM4X912AB\nTOTAL 19,16 €",
    });

    expect(data.platform).toBe("Apple");
    expect(data.receiptSummary?.orderId).toBe("MM4X912AB");
    expect(data.receiptSummary?.amount).toBe("19,16 €");
    expect(data.receiptSummary?.currency).toBe("EUR");
  });

  it("extracts French modern Apple subscription receipt total from PayPal instead of Sous-total", () => {
    const data = extractEmailData({
      fromAddress: "no_reply@email.apple.com",
      subject: "Votre reçu Apple",
      textBody:
        "Facture\n18 décembre 2026\nSéquence\u00A0: 1-10000000001\nN° de commande : MK5Y0DEMO2\nDocument\u00A0: 700000000001\nChatGPT\n22,99\u00A0€\nDont TVA à 20\u00A0%3,83\u00A0€\nSous-total\n19,16\u00A0€\n3,83\u00A0€\nPayPal\n22,99\u00A0€",
    });

    expect(data.platform).toBe("Apple");
    expect(data.receiptSummary?.orderId).toBe("MK5Y0DEMO2");
    expect(data.receiptSummary?.amount).toBe("22,99 €");
    expect(data.receiptSummary?.currency).toBe("EUR");
    expect(data.receiptSummary?.date).toBe("18 décembre 2026");
  });

  it("extracts French modern Apple refund amount accurately", () => {
    const data = extractEmailData({
      fromAddress: "no_reply@email.apple.com",
      subject: "Votre reçu Apple",
      textBody:
        "18 décembre 2026\nN° de commande : MK5Y00DEMO01\n-1,86\u00A0€\nSous-total\n-1,55\u00A0€\n-0,31\u00A0€\nPayPal (Remboursement)\n-1,86\u00A0€",
    });

    expect(data.receiptSummary?.orderId).toBe("MK5Y00DEMO01");
    expect(data.receiptSummary?.amount).toBe("-1,86 €");
    expect(data.receiptSummary?.currency).toBe("EUR");
  });

  it("ignores Sous-total and extracts explicit TOTAL on French table Apple receipt", () => {
    const data = extractEmailData({
      fromAddress: "no_reply@email.apple.com",
      subject: "Votre reçu Apple",
      textBody:
        "Facture COMPTE APPLE demo@example.com DATE DE LA FACTURE 8 oct. 2026 N° DE COMMANDE MK5Y11ABCD Sous-total 14,99 € TVA facturée à 20 % 3,00 € TOTAL 17,99 €",
    });

    expect(data.receiptSummary?.orderId).toBe("MK5Y11ABCD");
    expect(data.receiptSummary?.amount).toBe("17,99 €");
    expect(data.receiptSummary?.currency).toBe("EUR");
    expect(data.receiptSummary?.date).toBe("8 oct. 2026");
  });

  it("extracts Turkish Lira thousands-formatted TOTAL on Apple receipt", () => {
    const data = extractEmailData({
      fromAddress: "no_reply@email.apple.com",
      subject: "Your receipt from Apple.",
      textBody:
        "ORDER ID: MQDEMO1234\nINVOICE DATE: 21 Dec 2026\nSubtotal ₺2.458,33\nTOTAL: ₺2.949,99",
    });

    expect(data.receiptSummary?.orderId).toBe("MQDEMO1234");
    expect(data.receiptSummary?.amount).toBe("₺2.949,99");
    expect(data.receiptSummary?.currency).toBe("TRY");
    expect(data.receiptSummary?.date).toBe("21 Dec 2026");
  });

  it("extracts only the safe Netflix get-code link and strips change-password/help links", () => {
    const data = extractEmailData({
      fromAddress: "info@account.netflix.com",
      subject: "您的临时访问代码",
      textBody: "请点击下方按钮获取您的临时访问代码。",
      htmlBody: `
        <a href="https://www.netflix.com/account/travel/verify?nftoken=abc123">获取代码</a>
        <a href="https://www.netflix.com/ManageAccountAccess?nftoken=xyz">注销您无法识别的设备</a>
        <a href="https://www.netflix.com/password?nftoken=reset123">更改密码</a>
        <a href="https://help.netflix.com/zh-cn/node/123?nftoken=help123">了解更多</a>
      `,
    });

    expect(data.platform).toBe("Netflix");
    expect(data.actionLinks).toHaveLength(1);
    expect(data.actionLinks[0]?.label).toBe("获取代码");
    expect(data.actionLinks[0]?.url).toContain("/account/travel/verify");
  });

  it("sanitizes legacy stored Netflix actionLinks by dropping password and help links", () => {
    const cleaned = sanitizeStoredActionLinks([
      {
        url: "https://www.netflix.com/account/travel/verify?nftoken=abc123",
        label: "获取代码",
        kind: "verify",
      },
      {
        url: "https://www.netflix.com/password?nftoken=reset123",
        label: "更改密码",
        kind: "verify",
      },
      {
        url: "https://help.netflix.com/en/node/999?nftoken=help123",
        label: "了解更多",
        kind: "verify",
      },
      {
        url: "https://www.netflix.com/youraccount?nftoken=acct123",
        label: "管理账户",
        kind: "verify",
      },
    ]);

    expect(cleaned).toHaveLength(1);
    expect(cleaned[0]?.label).toBe("获取代码");
  });

  it("filters generic HTML action links by label, url, regex, exclude, sensitivity, and maxLinks", () => {
    const html = `
      <a href="https://app.example.com/magic/confirm?t=1">一键登录</a>
      <a href="https://app.example.com/magic/confirm?t=2">确认访问</a>
      <a href="https://app.example.com/password/reset?t=3">更改密码</a>
      <a href="https://app.example.com/unsubscribe?t=4">退订通知</a>
    `;

    const byLabelAndLimit = filterActionLinks({
      htmlBody: html,
      config: {
        labelKeywords: ["登录", "确认"],
        excludeKeywords: ["取消"],
        blockSensitiveLinks: true,
        maxLinks: 1,
      },
    });
    expect(byLabelAndLimit).toHaveLength(1);
    expect(byLabelAndLimit[0]?.label).toBe("一键登录");

    const byUrlAndRegex = filterActionLinks({
      htmlBody: html,
      config: {
        urlKeywords: ["/magic/confirm"],
        allowRegex: "确认访问",
      },
    });
    expect(byUrlAndRegex).toHaveLength(1);
    expect(byUrlAndRegex[0]?.label).toBe("确认访问");

    const allowSensitive = filterActionLinks({
      htmlBody: html,
      config: {
        labelKeywords: ["更改密码"],
        blockSensitiveLinks: false,
      },
    });
    expect(allowSensitive).toHaveLength(1);
    expect(allowSensitive[0]?.label).toBe("更改密码");

    const invalidRegex = filterActionLinks({
      htmlBody: html,
      config: {
        allowRegex: "[",
      },
    });
    expect(invalidRegex).toEqual([]);
  });

  it("ignores currency amounts like 1500 TL and USD 2500 near code keywords", () => {
    const tl = extractEmailData({
      fromAddress: "orders@example.com",
      subject: "1500 TL App Store Card",
      textBody: "Here is your redeem code for your 1500 TL App Store Card.",
    });
    expect(tl.codes).toEqual([]);

    const usd = extractEmailData({
      fromAddress: "orders@example.com",
      subject: "Gift card",
      textBody: "USD 2500 gift code order confirmed.",
    });
    expect(usd.codes.some((c) => c.code === "2500")).toBe(false);
  });

  it("still extracts genuine verification codes", () => {
    const data = extractEmailData({
      fromAddress: "noreply@example.com",
      subject: "Verification",
      textBody: "Your verification code is 482913.",
    });
    expect(data.codes[0]?.code).toBe("482913");
  });

  it("skips heuristic codes on Apple receipt emails", () => {
    const data = extractEmailData({
      fromAddress: "no_reply@email.apple.com",
      subject: "Your receipt from Apple.",
      textBody: "ORDER ID: MK8X291PQ7\nDATE: Dec 20, 2026\n1500 TL App Store code\nTOTAL: ₺1.500,00",
    });
    expect(data.receiptSummary?.orderId).toBe("MK8X291PQ7");
    expect(data.codes).toEqual([]);
  });
});
