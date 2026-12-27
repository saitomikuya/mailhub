export const PASSIVE_PROVIDERS = ["forward_virtual", "cloudflare_domain"] as const;

export function isPassiveProvider(provider: string): boolean {
  return (PASSIVE_PROVIDERS as readonly string[]).includes(provider);
}

export function isSyncableProvider(provider: string): boolean {
  return !isPassiveProvider(provider);
}

export function isCloudflareDomainProvider(provider: string): boolean {
  return provider === "cloudflare_domain";
}

export function normalizeCloudflareDomain(input: string): string {
  let value = input.trim().toLowerCase();
  value = value.replace(/^https?:\/\//, "");
  const slashIdx = value.indexOf("/");
  if (slashIdx !== -1) value = value.slice(0, slashIdx);
  value = value.replace(/^\*@/, "");
  value = value.replace(/^@/, "");
  value = value.replace(/^\*\./, "");
  value = value.replace(/\.+$/, "");
  return value.trim();
}

const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DOMAIN_TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;

export function isValidDomainName(domain: string): boolean {
  if (!domain || domain.length < 3 || domain.length > 253) return false;
  if (!domain.includes(".")) return false;
  const labels = domain.split(".");
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (!DOMAIN_LABEL_RE.test(label)) return false;
  }
  const tld = labels[labels.length - 1];
  return DOMAIN_TLD_RE.test(tld);
}

export function cloudflareDomainEmail(domain: string): string {
  return `*@${normalizeCloudflareDomain(domain)}`;
}

export function extractDomainFromWildcard(email: string): string {
  const trimmed = email.trim().toLowerCase();
  return trimmed.startsWith("*@") ? trimmed.slice(2) : trimmed;
}

export function resolveRecipientAddress(
  envelopeTo?: string | null,
  toAddresses?: string[] | null,
): string {
  const env = envelopeTo?.trim();
  if (env) return env;
  const first = toAddresses?.[0]?.trim();
  return first || "";
}
