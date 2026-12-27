CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS admin_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  totp_secret_enc text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_sessions_user_id_idx ON admin_sessions(user_id);

CREATE TABLE IF NOT EXISTS accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  display_name text NOT NULL DEFAULT '',
  group_name text NOT NULL DEFAULT '默认分组',
  notes text NOT NULL DEFAULT '',
  provider text NOT NULL,
  is_catch_all boolean NOT NULL DEFAULT false,
  parent_catch_all_id uuid REFERENCES accounts(id) ON DELETE SET NULL,
  credentials_enc text,
  sync_cursor text,
  sync_interval_sec integer NOT NULL DEFAULT 120,
  status text NOT NULL DEFAULT 'active',
  last_sync_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS accounts_email_idx ON accounts(email);
CREATE INDEX IF NOT EXISTS accounts_provider_idx ON accounts(provider);
CREATE INDEX IF NOT EXISTS accounts_status_idx ON accounts(status);

CREATE TABLE IF NOT EXISTS emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  remote_id text NOT NULL,
  message_id text,
  from_address text NOT NULL DEFAULT '',
  from_name text NOT NULL DEFAULT '',
  to_addresses jsonb NOT NULL DEFAULT '[]'::jsonb,
  subject text NOT NULL DEFAULT '',
  snippet text NOT NULL DEFAULT '',
  text_body text NOT NULL DEFAULT '',
  html_body_sanitized text NOT NULL DEFAULT '',
  extracted_data jsonb NOT NULL DEFAULT '{"codes":[],"actionLinks":[]}'::jsonb,
  raw_eml_path text,
  received_at timestamptz NOT NULL DEFAULT now(),
  is_read boolean NOT NULL DEFAULT false,
  is_starred boolean NOT NULL DEFAULT false,
  is_deleted boolean NOT NULL DEFAULT false,
  has_attachments boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS emails_account_remote_uidx ON emails(account_id, remote_id);
CREATE INDEX IF NOT EXISTS emails_account_received_idx ON emails(account_id, received_at DESC);
CREATE INDEX IF NOT EXISTS emails_received_at_idx ON emails(received_at DESC);
CREATE INDEX IF NOT EXISTS emails_from_address_idx ON emails(from_address);
CREATE INDEX IF NOT EXISTS emails_subject_trgm_idx ON emails USING gin (subject gin_trgm_ops);
CREATE INDEX IF NOT EXISTS emails_text_body_trgm_idx ON emails USING gin (text_body gin_trgm_ops);
CREATE INDEX IF NOT EXISTS emails_from_address_trgm_idx ON emails USING gin (from_address gin_trgm_ops);

CREATE TABLE IF NOT EXISTS attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email_id uuid NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
  filename text NOT NULL,
  content_type text NOT NULL DEFAULT 'application/octet-stream',
  size_bytes integer NOT NULL DEFAULT 0,
  cid text,
  storage_path text NOT NULL,
  is_inline boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS attachments_email_id_idx ON attachments(email_id);

CREATE TABLE IF NOT EXISTS share_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token text NOT NULL UNIQUE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  mode text NOT NULL DEFAULT 'OTP',
  is_active boolean NOT NULL DEFAULT true,
  account_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  whitelist_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  blacklist_config jsonb NOT NULL DEFAULT '{"useDefaultSensitivePreset":true}'::jsonb,
  time_window_minutes integer,
  max_items integer NOT NULL DEFAULT 20,
  allow_raw_body boolean NOT NULL DEFAULT true,
  allow_download_eml boolean NOT NULL DEFAULT true,
  allow_download_pdf boolean NOT NULL DEFAULT true,
  allow_download_attachments boolean NOT NULL DEFAULT true,
  refresh_cooldown_sec integer NOT NULL DEFAULT 15,
  custom_extract_regex text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS share_access_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_id uuid NOT NULL REFERENCES share_rules(id) ON DELETE CASCADE,
  action text NOT NULL,
  email_id uuid,
  client_ip text NOT NULL DEFAULT '',
  user_agent text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS share_access_logs_rule_created_idx ON share_access_logs(rule_id, created_at DESC);

CREATE TABLE IF NOT EXISTS system_settings (
  key text PRIMARY KEY,
  value_enc text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS emails_active_received_idx ON emails(received_at DESC) WHERE is_deleted = false;
CREATE INDEX IF NOT EXISTS emails_unread_account_idx ON emails(account_id) WHERE is_deleted = false AND is_read = false;
CREATE INDEX IF NOT EXISTS admin_sessions_expires_at_idx ON admin_sessions(expires_at);

-- Additive upgrades. Old application versions can still read this schema.
ALTER TABLE share_rules ADD COLUMN IF NOT EXISTS expires_at timestamptz;
ALTER TABLE share_rules ADD COLUMN IF NOT EXISTS passcode_hash text;
-- Intentionally no ON DELETE SET NULL. A removed message must never broaden a share.
ALTER TABLE share_rules ADD COLUMN IF NOT EXISTS source_email_id uuid;

CREATE INDEX IF NOT EXISTS emails_active_page_idx ON emails(received_at DESC, id DESC) WHERE is_deleted = false;
CREATE INDEX IF NOT EXISTS emails_active_account_page_idx ON emails(account_id, received_at DESC, id DESC) WHERE is_deleted = false;
CREATE INDEX IF NOT EXISTS emails_from_name_trgm_idx ON emails USING gin (from_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS accounts_provider_lower_email_idx ON accounts(provider, lower(email));

-- The latest change for a message wins. Only the sync worker contacts providers.
CREATE TABLE IF NOT EXISTS email_flag_jobs (
  email_id uuid PRIMARY KEY REFERENCES emails(id) ON DELETE CASCADE,
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  patch jsonb NOT NULL,
  attempts int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS email_flag_jobs_due_idx ON email_flag_jobs(next_attempt_at) WHERE attempts < 4;

-- Separate action button sharing from raw body viewing.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'share_rules' AND column_name = 'allow_action_links'
  ) THEN
    ALTER TABLE share_rules ADD COLUMN allow_action_links boolean NOT NULL DEFAULT false;
    UPDATE share_rules SET allow_action_links = allow_raw_body;
  END IF;
END $$;
ALTER TABLE share_rules ADD COLUMN IF NOT EXISTS action_link_config jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Partial indexes for inbox unread counts and filtered lists.
CREATE INDEX IF NOT EXISTS emails_active_account_read_idx ON emails(account_id, is_read) WHERE is_deleted = false;
CREATE INDEX IF NOT EXISTS emails_active_read_idx ON emails(is_read) WHERE is_deleted = false;
CREATE INDEX IF NOT EXISTS emails_active_starred_idx ON emails(received_at DESC, id DESC) WHERE is_deleted = false AND is_starred = true;
CREATE INDEX IF NOT EXISTS emails_active_attachments_idx ON emails(received_at DESC, id DESC) WHERE is_deleted = false AND has_attachments = true;

