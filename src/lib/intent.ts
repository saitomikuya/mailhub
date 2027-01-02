import { decryptJson, encryptJson, sha256Hex, timingSafeEqualStr } from "./crypto";

interface Intent {
  tag: "mailhub:intent:1";
  digest: string;
  until: number;
}

// Only the digest goes into the client-held ticket, never the underlying
// credentials, IDs or search terms. Canonicalise fields before calling.
function digest(purpose: string, sessionId: string, value: unknown) {
  return sha256Hex(JSON.stringify([purpose, sessionId, value]));
}

export function issueIntent(purpose: string, sessionId: string, value: unknown, ttl = 120_000) {
  return encryptJson<Intent>({
    tag: "mailhub:intent:1",
    digest: digest(purpose, sessionId, value),
    until: Date.now() + ttl,
  });
}

export function matchesIntent(purpose: string, sessionId: string, value: unknown, proof?: string) {
  if (!proof || proof.length > 1024) return false;
  try {
    const info = decryptJson<Intent>(proof);
    return (
      info.tag === "mailhub:intent:1" &&
      info.until > Date.now() &&
      timingSafeEqualStr(info.digest, digest(purpose, sessionId, value))
    );
  } catch {
    return false;
  }
}
