import { describe, expect, it } from "vitest";
import {
  decryptJson,
  encryptJson,
  generateSecureToken,
  hashPassword,
  timingSafeEqualStr,
  verifyPassword,
} from "@/lib/crypto";

describe("crypto utilities", () => {
  it("encrypts and decrypts JSON payloads with AES-256-GCM", () => {
    const sample = {
      type: "gmail_oauth",
      email: "alice@gmail.com",
      refreshToken: "1//0g_secret_token",
    };
    const enc = encryptJson(sample);
    expect(enc).not.toContain("secret_token");
    expect(enc.split(".")).toHaveLength(3);
    const dec = decryptJson<typeof sample>(enc);
    expect(dec).toEqual(sample);
  });

  it("rejects tampered ciphertext", () => {
    const enc = encryptJson({ hello: "world" });
    const parts = enc.split(".");
    const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -2)}AA`;
    expect(() => decryptJson(tampered)).toThrow();
  });

  it("hashes and verifies passwords with scrypt", async () => {
    const hash = await hashPassword("MyS3cure!Pass");
    expect(hash.startsWith("scrypt:")).toBe(true);
    expect(await verifyPassword("MyS3cure!Pass", hash)).toBe(true);
    expect(await verifyPassword("WrongPassword", hash)).toBe(false);
  });

  it("generates high-entropy URL-safe tokens", () => {
    const t1 = generateSecureToken(24);
    const t2 = generateSecureToken(24);
    expect(t1).not.toBe(t2);
    expect(t1.length).toBeGreaterThanOrEqual(32);
    expect(/^[A-Za-z0-9_-]+$/.test(t1)).toBe(true);
  });

  it("compares strings in constant time", () => {
    expect(timingSafeEqualStr("abc123", "abc123")).toBe(true);
    expect(timingSafeEqualStr("abc123", "abc124")).toBe(false);
    expect(timingSafeEqualStr("short", "longer-string")).toBe(false);
  });
});
