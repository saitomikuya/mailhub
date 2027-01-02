import type { AccountProvider, AccountStatus, ExtractedEmailData } from "@/db/schema";

export interface Mailbox {
  id: string;
  email: string;
  displayName: string;
  notes: string;
  groupName: string;
  provider: AccountProvider;
  status: AccountStatus;
  unreadCount: number;
  totalCount: number;
  pendingChanges: number;
  failedChanges: number;
  isCatchAll: boolean;
  parentCatchAllId: string | null;
  syncIntervalSec: number;
  lastSyncAt: string | null;
  lastError: string | null;
  shareRuleNames?: string[];
  shareCount?: number;
  retryAt?: string | null;
  authBlocked?: boolean;
  syncWarning?: string | null;
  childCount?: number;
}
export interface Mailboxes {
  accounts: Mailbox[];
  page?: number;
  pageSize?: number;
  total?: number;
  matched?: number;
  groups?: string[];
  issues?: number;
  active?: number;
  health?: {
    online: boolean;
    queued: number;
    running: number;
    ageSec: number;
    requests: number;
    units: number;
    logins: number;
    limited: number;
    retries: number;
    merged: number;
    idle: number;
    freeBytes: number | null;
    dbWait: number;
    providerLimit: number | null;
    pressureReason: import("@/lib/mail/host-pressure").PressureReason | null;
  };
  oauthConfigured: { gmail: boolean; outlook: boolean };
  webhookConfigured: boolean;
  appBaseUrl: string;
  cloudflareWebhookUrl: string;
}

export interface Message {
  revision: string;
  id: string;
  accountId: string;
  accountEmail: string;
  accountDisplayName: string;
  accountProvider: string;
  fromAddress: string;
  fromName: string;
  toAddresses: string[];
  envelopeTo: string | null;
  subject: string;
  snippet: string;
  extractedData: ExtractedEmailData;
  receivedAt: string;
  isRead: boolean;
  isStarred: boolean;
  hasAttachments: boolean;
}

export interface FullMessage extends Message {
  textBody: string;
  htmlBodySanitized: string;
  hasRawEml: boolean;
  attachments: Array<{ id: string; filename: string; contentType: string; sizeBytes: number }>;
}

export type FilterMode = "all" | "unreadOnly" | "starredOnly" | "hasOtp" | "hasAttachments";
export type BulkAction = "markRead" | "markUnread" | "star" | "unstar" | "delete" | "markAllRead";
export type FlagPatch = { isRead?: boolean; isStarred?: boolean; isDeleted?: boolean };
export type MessagePage = {
  emails: Message[];
  total: number;
  unread: number;
  page: number;
  pageSize: number;
  precise?: boolean;
  hasNext?: boolean;
  nextCursor?: string;
  prevCursor?: string;
};

export function shortTime(date: string) {
  const now = new Date();
  const d = new Date(date);
  if (now.toDateString() === d.toDateString())
    return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  now.setDate(now.getDate() - 1);
  if (now.toDateString() === d.toDateString()) return "昨天";
  return d.toLocaleDateString("zh-CN", {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
  });
}
