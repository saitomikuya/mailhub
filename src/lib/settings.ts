import crypto from "node:crypto";
import { inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { systemSettings } from "@/db/schema";
import { decryptJson, encryptJson } from "./crypto";
import { getAppBaseUrl } from "./http";

export const SETTING_KEYS = [
  "appBaseUrl",
  "googleClientId",
  "googleClientSecret",
  "microsoftClientId",
  "microsoftClientSecret",
  "microsoftTenantId",
  "inboundWebhookSecret",
] as const;

export type SettingKey = (typeof SETTING_KEYS)[number];

export interface RuntimeSettings {
  appBaseUrl: string;
  googleClientId: string;
  googleClientSecret: string;
  microsoftClientId: string;
  microsoftClientSecret: string;
  microsoftTenantId: string;
  inboundWebhookSecret: string;
}

export type SettingSource = "db" | "env" | "none";

interface CachedSettings {
  expiresAt: number;
  dbMap: Map<SettingKey, string>;
}

const CACHE_TTL_MS = 5_000;
const globalCache = globalThis as unknown as {
  __mailhubSettingsCache?: CachedSettings;
};

export function invalidateSettingsCache(): void {
  globalCache.__mailhubSettingsCache = undefined;
}

export function maskSecret(value: string): string {
  const v = value.trim();
  if (!v) return "";
  if (v.length <= 8) return "•".repeat(v.length);
  return `${v.slice(0, 4)}••••${v.slice(-4)}`;
}

async function loadDbSettingsMap(): Promise<Map<SettingKey, string>> {
  const now = Date.now();
  const cached = globalCache.__mailhubSettingsCache;
  if (cached && cached.expiresAt > now) {
    return cached.dbMap;
  }

  const dbMap = new Map<SettingKey, string>();
  try {
    const db = getDb();
    const rows = await db.select().from(systemSettings);
    for (const row of rows) {
      if (!SETTING_KEYS.includes(row.key as SettingKey)) continue;
      try {
        const val = decryptJson<string>(row.valueEnc);
        if (typeof val === "string" && val.trim()) {
          dbMap.set(row.key as SettingKey, val.trim());
        }
      } catch {
        // ignore corrupted setting row
      }
    }
  } catch (err) {
    console.error("[settings] failed loading DB settings:", err instanceof Error ? err.message : err);
  }

  globalCache.__mailhubSettingsCache = {
    expiresAt: now + CACHE_TTL_MS,
    dbMap,
  };
  return dbMap;
}

function getEnvValue(key: SettingKey): string {
  switch (key) {
    case "appBaseUrl":
      return (process.env.APP_BASE_URL ?? "").trim().replace(/\/+$/, "");
    case "googleClientId":
      return (process.env.GOOGLE_CLIENT_ID ?? "").trim();
    case "googleClientSecret":
      return (process.env.GOOGLE_CLIENT_SECRET ?? "").trim();
    case "microsoftClientId":
      return (process.env.MICROSOFT_CLIENT_ID ?? "").trim();
    case "microsoftClientSecret":
      return (process.env.MICROSOFT_CLIENT_SECRET ?? "").trim();
    case "microsoftTenantId":
      return (process.env.MICROSOFT_TENANT_ID ?? "").trim();
    case "inboundWebhookSecret":
      return process.env.INBOUND_WEBHOOK_SECRET?.trim() === "change_me_to_random_secret"
        ? ""
        : (process.env.INBOUND_WEBHOOK_SECRET ?? "").trim();
  }
}

function resolveField(
  dbMap: Map<SettingKey, string>,
  key: SettingKey,
  fallback = "",
): { value: string; source: SettingSource } {
  const fromDb = dbMap.get(key);
  if (fromDb) return { value: fromDb, source: "db" };
  const fromEnv = getEnvValue(key);
  if (fromEnv) return { value: fromEnv, source: "env" };
  return { value: fallback, source: "none" };
}

export async function getRuntimeSettings(): Promise<RuntimeSettings> {
  const dbMap = await loadDbSettingsMap();
  return {
    appBaseUrl: resolveField(dbMap, "appBaseUrl").value.replace(/\/+$/, ""),
    googleClientId: resolveField(dbMap, "googleClientId").value,
    googleClientSecret: resolveField(dbMap, "googleClientSecret").value,
    microsoftClientId: resolveField(dbMap, "microsoftClientId").value,
    microsoftClientSecret: resolveField(dbMap, "microsoftClientSecret").value,
    microsoftTenantId: resolveField(dbMap, "microsoftTenantId", "common").value || "common",
    inboundWebhookSecret: resolveField(dbMap, "inboundWebhookSecret").value,
  };
}

export async function getSettingsOverview(request?: Request) {
  const dbMap = await loadDbSettingsMap();
  const appBase = resolveField(dbMap, "appBaseUrl");
  const gId = resolveField(dbMap, "googleClientId");
  const gSecret = resolveField(dbMap, "googleClientSecret");
  const mId = resolveField(dbMap, "microsoftClientId");
  const mSecret = resolveField(dbMap, "microsoftClientSecret");
  const mTenant = resolveField(dbMap, "microsoftTenantId", "common");
  const wh = resolveField(dbMap, "inboundWebhookSecret");

  const effectiveBaseUrl = (appBase.value || getAppBaseUrl(request)).replace(/\/+$/, "");

  return {
    appBaseUrl: {
      value: appBase.value,
      source: appBase.source,
    },
    googleClientId: {
      value: gId.value,
      source: gId.source,
    },
    googleClientSecret: {
      configured: Boolean(gSecret.value),
      masked: maskSecret(gSecret.value),
      source: gSecret.source,
    },
    microsoftClientId: {
      value: mId.value,
      source: mId.source,
    },
    microsoftClientSecret: {
      configured: Boolean(mSecret.value),
      masked: maskSecret(mSecret.value),
      source: mSecret.source,
    },
    microsoftTenantId: {
      value: mTenant.value || "common",
      source: mTenant.source,
    },
    inboundWebhookSecret: {
      configured: Boolean(wh.value),
      masked: maskSecret(wh.value),
      source: wh.source,
    },
    callbacks: {
      baseUrl: effectiveBaseUrl,
      gmailCallbackUrl: `${effectiveBaseUrl}/api/oauth/gmail/callback`,
      outlookCallbackUrl: `${effectiveBaseUrl}/api/oauth/outlook/callback`,
      cloudflareWebhookUrl: `${effectiveBaseUrl}/api/inbound/cloudflare`,
      privacyPolicyUrl: `${effectiveBaseUrl}/privacy`,
      termsOfServiceUrl: `${effectiveBaseUrl}/terms`,
    },
    status: {
      gmailOAuthReady: Boolean(gId.value && gSecret.value),
      outlookOAuthReady: Boolean(mId.value && mSecret.value),
      webhookReady: Boolean(wh.value),
    },
  };
}

export async function saveRuntimeSettings(input: {
  values?: Partial<Record<SettingKey, string | undefined>>;
  clearKeys?: SettingKey[];
  generateWebhookSecret?: boolean;
}): Promise<{ generatedWebhookSecret?: string }> {
  const db = getDb();
  const clearSet = new Set<SettingKey>(input.clearKeys ?? []);
  const updates = new Map<SettingKey, string>();
  let generatedWebhookSecret: string | undefined;

  if (input.values) {
    for (const key of SETTING_KEYS) {
      const raw = input.values[key];
      if (typeof raw !== "string") continue;
      const trimmed = key === "appBaseUrl" ? raw.trim().replace(/\/+$/, "") : raw.trim();
      if (trimmed) {
        updates.set(key, trimmed);
        clearSet.delete(key);
      }
    }
  }

  if (input.generateWebhookSecret) {
    generatedWebhookSecret = crypto.randomBytes(24).toString("hex");
    updates.set("inboundWebhookSecret", generatedWebhookSecret);
    clearSet.delete("inboundWebhookSecret");
  }

  await db.transaction(async (tx) => {
    if (clearSet.size > 0) {
      await tx.delete(systemSettings).where(inArray(systemSettings.key, Array.from(clearSet)));
    }
    const now = new Date();
    for (const [key, value] of updates.entries()) {
      const valueEnc = encryptJson(value);
      await tx
        .insert(systemSettings)
        .values({ key, valueEnc, updatedAt: now })
        .onConflictDoUpdate({ target: systemSettings.key, set: { valueEnc, updatedAt: now } });
    }
  });
  invalidateSettingsCache();
  return { generatedWebhookSecret };
}
