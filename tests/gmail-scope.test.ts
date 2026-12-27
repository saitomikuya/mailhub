import { describe, expect, it } from "vitest";
import { formatGmailError, hasGmailMailScope } from "@/lib/mail/gmail";

describe("Gmail OAuth scope validation & error formatting", () => {
  it("accepts gmail.modify, gmail.readonly, and mail.google.com scopes", () => {
    expect(
      hasGmailMailScope(
        "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.modify",
      ),
    ).toBe(true);
    expect(hasGmailMailScope(null, ["email", "https://www.googleapis.com/auth/gmail.readonly"])).toBe(
      true,
    );
    expect(hasGmailMailScope("https://mail.google.com/")).toBe(true);
  });

  it("rejects tokens that only have identity/email scopes", () => {
    expect(
      hasGmailMailScope("email openid https://www.googleapis.com/auth/userinfo.email"),
    ).toBe(false);
    expect(hasGmailMailScope(null, ["email", "openid"])).toBe(false);
    expect(hasGmailMailScope("")).toBe(false);
  });

  it("formats Insufficient Permission and invalid_grant into clear Chinese guidance", () => {
    const permErr = formatGmailError({
      code: 403,
      message: "Insufficient Permission",
      errors: [{ reason: "insufficientPermissions" }],
    });
    expect(permErr).toContain("Gmail 权限不足");
    expect(permErr).toContain("重新授权");

    const grantErr = formatGmailError(new Error("invalid_grant: Token has been expired or revoked."));
    expect(grantErr).toContain("invalid_grant");
    expect(grantErr).toContain("重新授权");
  });
});
