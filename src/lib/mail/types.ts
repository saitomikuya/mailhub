export interface GmailOAuthCredentials {
  type: "gmail_oauth";
  refreshToken: string;
  accessToken?: string;
  expiryDate?: number;
  email: string;
}

export interface OutlookOAuthCredentials {
  type: "outlook_oauth";
  refreshToken: string;
  accessToken?: string;
  expiresAt?: number;
  clientId?: string;
  clientSecret?: string;
  tenantId?: string;
  email: string;
}

export interface ImapCredentials {
  type: "imap";
  host: string;
  port: number;
  secure: boolean;
  username: string;
  authMode: "password" | "xoauth2";
  password?: string;
  // Used when authMode === "xoauth2" (e.g. Outlook / Gmail Refresh Token batch import)
  oauthProvider?: "outlook" | "gmail";
  clientId?: string;
  clientSecret?: string;
  tenantId?: string;
  refreshToken?: string;
  accessToken?: string;
  expiresAt?: number;
}

export type AccountCredentials = GmailOAuthCredentials | OutlookOAuthCredentials | ImapCredentials;

export interface SyncResult {
  busy?: boolean;
  hasMore?: boolean;
  warning?: string;
  retryAt?: Date;
  paused?: boolean;
  fetched: number;
  inserted: number;
  nextCursor?: string | null;
  updatedCredentials?: AccountCredentials;
}

export interface EmailFlagPatch {
  isRead?: boolean;
  isStarred?: boolean;
  isDeleted?: boolean;
}
