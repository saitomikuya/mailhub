import { simpleParser, type AddressObject, type HeaderValue } from "mailparser";

export interface ParsedAttachment {
  filename: string;
  contentType: string;
  sizeBytes: number;
  cid: string | null;
  isInline: boolean;
  content: Buffer;
}

export interface ParsedEmailMessage {
  messageId: string | null;
  fromAddress: string;
  fromName: string;
  toAddresses: string[];
  subject: string;
  date: Date;
  text: string;
  html: string;
  attachments: ParsedAttachment[];
  forwardingCandidates: string[];
}

function extractEmailAddressesFromText(input: string): string[] {
  const matches = input.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) ?? [];
  return matches.map((m) => m.toLowerCase().trim());
}

function flattenAddressObject(addr?: AddressObject | AddressObject[]): Array<{
  address: string;
  name: string;
}> {
  if (!addr) return [];
  const arr = Array.isArray(addr) ? addr : [addr];
  const result: Array<{ address: string; name: string }> = [];
  for (const item of arr) {
    for (const v of item.value ?? []) {
      if (v.address) {
        result.push({
          address: v.address.toLowerCase().trim(),
          name: (v.name ?? "").trim(),
        });
      }
    }
  }
  return result;
}

function headerValueToStrings(val: HeaderValue | undefined): string[] {
  if (!val) return [];
  if (typeof val === "string") return [val];
  if (Array.isArray(val)) return val.map((v) => String(v));
  if (typeof val === "object") {
    if ("text" in val && typeof val.text === "string") return [val.text];
    if ("value" in val && Array.isArray(val.value)) {
      return val.value
        .map((v) => (typeof v === "object" && v && "address" in v ? String(v.address) : String(v)))
        .filter(Boolean);
    }
  }
  return [];
}

export function extractForwardingCandidates(
  headers: Map<string, HeaderValue>,
  toAddresses: string[],
  envelopeTo?: string,
): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();

  const push = (email: string) => {
    const clean = email.toLowerCase().trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      candidates.push(clean);
    }
  };

  if (envelopeTo) {
    for (const addr of extractEmailAddressesFromText(envelopeTo)) push(addr);
  }

  // Ordered by reliability for forwarded/catch-all attribution
  const priorityHeaders = [
    "x-original-to",
    "x-forwarded-to",
    "x-forwarded-for",
    "envelope-to",
    "delivered-to",
    "resent-from",
    "x-envelope-to",
  ];

  for (const name of priorityHeaders) {
    const val = headers.get(name);
    for (const raw of headerValueToStrings(val)) {
      for (const addr of extractEmailAddressesFromText(raw)) push(addr);
    }
  }

  for (const to of toAddresses) push(to);
  return candidates;
}

function resolveMessageDate(
  parsedDate: unknown,
  headers: Map<string, HeaderValue>,
  fallbackDate?: Date,
): Date {
  if (parsedDate instanceof Date && !Number.isNaN(parsedDate.getTime())) {
    return parsedDate;
  }
  if (fallbackDate instanceof Date && !Number.isNaN(fallbackDate.getTime())) {
    return fallbackDate;
  }
  const receivedValues = headerValueToStrings(headers.get("received"));
  for (const val of receivedValues) {
    const idx = val.lastIndexOf(";");
    if (idx === -1) continue;
    const candidate = new Date(val.slice(idx + 1).trim());
    if (!Number.isNaN(candidate.getTime())) return candidate;
  }
  const qqMidValues = headerValueToStrings(headers.get("x-qq-mid"));
  const minMs = Date.UTC(2000, 0, 1);
  const maxMs = Date.now() + 24 * 60 * 60 * 1000;
  for (const val of qqMidValues) {
    const match = val.match(/(?:^|\b|[^0-9])t(\d{10})t/);
    if (!match) continue;
    const ms = Number(match[1]) * 1000;
    if (Number.isFinite(ms) && ms >= minMs && ms <= maxMs) {
      return new Date(ms);
    }
  }
  return new Date();
}

export async function parseRawMime(
  rawBuffer: Buffer,
  envelopeTo?: string,
  fallbackDate?: Date,
): Promise<ParsedEmailMessage> {
  // PostgreSQL text and JSONB cannot store NUL. Keep the original raw bytes and
  // attachments untouched while normalizing decoded display strings.
  const clean = (s: string) => s.replaceAll("\0", "");
  const parsed = await simpleParser(rawBuffer);

  const fromList = flattenAddressObject(parsed.from);
  const fromAddress = fromList[0]?.address ?? "";
  const fromName = fromList[0]?.name ?? "";

  const toList = flattenAddressObject(parsed.to);
  const ccList = flattenAddressObject(parsed.cc);
  const toAddresses = Array.from(
    new Set([...toList.map((t) => t.address), ...ccList.map((c) => c.address)]),
  );

  const html = typeof parsed.html === "string" ? parsed.html : "";
  const text = (parsed.text ?? "").trim();

  const attachments: ParsedAttachment[] = (parsed.attachments ?? []).map((att) => {
    const rawCid = att.cid ?? att.contentId ?? null;
    const cleanCid = rawCid ? rawCid.replace(/^<|>$/g, "").trim() : null;
    const isInline =
      att.contentDisposition === "inline" ||
      (Boolean(cleanCid) && Boolean(html) && html.includes(`cid:${cleanCid}`));
    return {
      filename: clean(att.filename || `attachment-${cleanCid || "file"}`),
      contentType: att.contentType || "application/octet-stream",
      sizeBytes: att.size ?? att.content.length,
      cid: cleanCid ? clean(cleanCid) : null,
      isInline,
      content: Buffer.from(att.content),
    };
  });

  const forwardingCandidates = extractForwardingCandidates(parsed.headers, toAddresses, envelopeTo);

  return {
    messageId: parsed.messageId ? clean(parsed.messageId.trim()) : null,
    fromAddress: clean(fromAddress),
    fromName: clean(fromName),
    toAddresses: toAddresses.map(clean),
    subject: clean(parsed.subject ?? "").trim(),
    date: resolveMessageDate(parsed.date, parsed.headers, fallbackDate),
    text: clean(text),
    html: clean(html),
    attachments,
    forwardingCandidates,
  };
}

export function matchVirtualAccountByCandidates(
  candidates: string[],
  accounts: Array<{ id: string; email: string; provider: string }>,
  catchAllAccountId?: string,
): string | null {
  const virtuals = accounts.filter(
    (a) => a.provider === "forward_virtual" && a.id !== catchAllAccountId,
  );
  for (const cand of candidates) {
    const match = virtuals.find((a) => a.email.toLowerCase().trim() === cand);
    if (match) return match.id;
  }
  // Secondary match: other registered non-catch-all accounts
  const others = accounts.filter((a) => a.id !== catchAllAccountId);
  for (const cand of candidates) {
    const match = others.find((a) => a.email.toLowerCase().trim() === cand);
    if (match) return match.id;
  }
  return catchAllAccountId ?? null;
}
