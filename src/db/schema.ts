import {
  pgTable,
  uuid,
  text,
  boolean,
  integer,
  timestamp,
  jsonb,
  uniqueIndex,
  index,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

export type AccountProvider =
  | "gmail_oauth"
  | "outlook_oauth"
  | "imap"
  | "forward_virtual"
  | "cloudflare_domain";

export type AccountStatus = "active" | "paused" | "error";

export type ShareMode = "OTP" | "RECEIPT";

export type ShareAction = "VIEW" | "REFRESH" | "DOWNLOAD_EML" | "DOWNLOAD_PDF" | "DOWNLOAD_ATTACHMENT";

export interface ExtractedCode {
  code: string;
  label: string;
  confidence: number;
  source: "platform" | "heuristic" | "custom";
}

export interface ExtractedLink {
  url: string;
  label: string;
  kind: "verify" | "household" | "receipt" | "action";
}

export interface ReceiptSummary {
  orderId?: string;
  amount?: string;
  currency?: string;
  date?: string;
  item?: string;
}

export interface ExtractedEmailData {
  platform?: string;
  codes: ExtractedCode[];
  actionLinks: ExtractedLink[];
  receiptSummary?: ReceiptSummary;
}

export interface WhitelistConfig {
  senderDomains?: string[];
  senderEmails?: string[];
  recipientEmails?: string[];
  // Missing on existing links, which continue to match envelope or To/Cc.
  recipientScope?: "envelope" | "headers" | "domain";
  subjectKeywords?: string[];
  subjectRegex?: string;
  bodyKeywords?: string[];
}

export interface BlacklistConfig {
  useDefaultSensitivePreset: boolean;
  disabledDefaultKeywords?: string[];
  keywords?: string[];
  regex?: string;
}

export interface ActionLinkConfig {
  labelKeywords?: string[];
  urlKeywords?: string[];
  allowRegex?: string;
  excludeKeywords?: string[];
  blockSensitiveLinks?: boolean;
  maxLinks?: number;
}

export const adminUsers = pgTable("admin_users", {
  id: uuid("id").defaultRandom().primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  totpSecretEnc: text("totp_secret_enc"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const adminSessions = pgTable(
  "admin_sessions",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => adminUsers.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("admin_sessions_user_id_idx").on(table.userId)],
);

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    email: text("email").notNull(),
    displayName: text("display_name").notNull().default(""),
    groupName: text("group_name").notNull().default("默认分组"),
    notes: text("notes").notNull().default(""),
    provider: text("provider").$type<AccountProvider>().notNull(),
    isCatchAll: boolean("is_catch_all").notNull().default(false),
    parentCatchAllId: uuid("parent_catch_all_id").references((): AnyPgColumn => accounts.id, {
      onDelete: "set null",
    }),
    credentialsEnc: text("credentials_enc"),
    syncCursor: text("sync_cursor"),
    syncDueAt: timestamp("sync_due_at", { withTimezone: true }),
    retryAt: timestamp("retry_at", { withTimezone: true }),
    authBlocked: boolean("auth_blocked").notNull().default(false),
    syncFailures: integer("sync_failures").notNull().default(0),
    syncWarning: text("sync_warning"),
    syncIntervalSec: integer("sync_interval_sec").notNull().default(120),
    status: text("status").$type<AccountStatus>().notNull().default("active"),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("accounts_email_idx").on(table.email),
    index("accounts_provider_idx").on(table.provider),
    index("accounts_status_idx").on(table.status),
  ],
);

export const emails = pgTable(
  "emails",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    remoteId: text("remote_id").notNull(),
    messageId: text("message_id"),
    fromAddress: text("from_address").notNull().default(""),
    fromName: text("from_name").notNull().default(""),
    toAddresses: jsonb("to_addresses").$type<string[]>().notNull().default([]),
    envelopeTo: text("envelope_to"),
    subject: text("subject").notNull().default(""),
    snippet: text("snippet").notNull().default(""),
    textBody: text("text_body").notNull().default(""),
    htmlBodySanitized: text("html_body_sanitized").notNull().default(""),
    extractedData: jsonb("extracted_data")
      .$type<ExtractedEmailData>()
      .notNull()
      .default({ codes: [], actionLinks: [] }),
    rawEmlPath: text("raw_eml_path"),
    receivedAt: timestamp("received_at", { withTimezone: true }).defaultNow().notNull(),
    isRead: boolean("is_read").notNull().default(false),
    isStarred: boolean("is_starred").notNull().default(false),
    isDeleted: boolean("is_deleted").notNull().default(false),
    hasAttachments: boolean("has_attachments").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("emails_account_remote_uidx").on(table.accountId, table.remoteId),
    index("emails_account_received_idx").on(table.accountId, table.receivedAt),
    index("emails_received_at_idx").on(table.receivedAt),
    index("emails_from_address_idx").on(table.fromAddress),
  ],
);

export const emailFlagJobs = pgTable("email_flag_jobs", {
  emailId: uuid("email_id")
    .primaryKey()
    .references(() => emails.id, { onDelete: "cascade" }),
  revision: uuid("revision").notNull().defaultRandom(),
  patch: jsonb("patch")
    .$type<{ isRead?: boolean; isStarred?: boolean; isDeleted?: boolean }>()
    .notNull(),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  lastError: text("last_error"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const attachments = pgTable(
  "attachments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    emailId: uuid("email_id")
      .notNull()
      .references(() => emails.id, { onDelete: "cascade" }),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull().default("application/octet-stream"),
    sizeBytes: integer("size_bytes").notNull().default(0),
    cid: text("cid"),
    storagePath: text("storage_path").notNull(),
    isInline: boolean("is_inline").notNull().default(false),
  },
  (table) => [index("attachments_email_id_idx").on(table.emailId)],
);

export const shareRules = pgTable("share_rules", {
  id: uuid("id").defaultRandom().primaryKey(),
  token: text("token").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  passcodeHash: text("passcode_hash"),
  sourceEmailId: uuid("source_email_id"),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  mode: text("mode").$type<ShareMode>().notNull().default("OTP"),
  isActive: boolean("is_active").notNull().default(true),
  accountIds: jsonb("account_ids").$type<string[]>().notNull().default([]),
  whitelistConfig: jsonb("whitelist_config").$type<WhitelistConfig>().notNull().default({}),
  blacklistConfig: jsonb("blacklist_config")
    .$type<BlacklistConfig>()
    .notNull()
    .default({ useDefaultSensitivePreset: true }),
  timeWindowMinutes: integer("time_window_minutes"),
  maxItems: integer("max_items").notNull().default(20),
  allowRawBody: boolean("allow_raw_body").notNull().default(true),
  allowActionLinks: boolean("allow_action_links").notNull().default(false),
  actionLinkConfig: jsonb("action_link_config").$type<ActionLinkConfig>().notNull().default({}),
  allowDownloadEml: boolean("allow_download_eml").notNull().default(true),
  allowDownloadPdf: boolean("allow_download_pdf").notNull().default(true),
  allowDownloadAttachments: boolean("allow_download_attachments").notNull().default(true),
  refreshCooldownSec: integer("refresh_cooldown_sec").notNull().default(15),
  customExtractRegex: text("custom_extract_regex"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const shareAccessLogs = pgTable(
  "share_access_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ruleId: uuid("rule_id")
      .notNull()
      .references(() => shareRules.id, { onDelete: "cascade" }),
    action: text("action").$type<ShareAction>().notNull(),
    emailId: uuid("email_id"),
    clientIp: text("client_ip").notNull().default(""),
    userAgent: text("user_agent").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("share_access_logs_rule_created_idx").on(table.ruleId, table.createdAt)],
);

export const systemSettings = pgTable("system_settings", {
  key: text("key").primaryKey(),
  valueEnc: text("value_enc").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const appMeta = pgTable("app_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export type AdminUser = typeof adminUsers.$inferSelect;
export type Account = typeof accounts.$inferSelect;
export type Email = typeof emails.$inferSelect;
export type Attachment = typeof attachments.$inferSelect;
export type ShareRule = typeof shareRules.$inferSelect;
export type ShareAccessLog = typeof shareAccessLogs.$inferSelect;
export type SystemSetting = typeof systemSettings.$inferSelect;
