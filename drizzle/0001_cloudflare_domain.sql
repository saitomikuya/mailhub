-- Cloudflare domain inbox support: store exact SMTP envelope recipient for BCC/forwarding accuracy and fast filtering.
ALTER TABLE emails ADD COLUMN IF NOT EXISTS envelope_to text;
CREATE INDEX IF NOT EXISTS emails_account_envelope_to_idx ON emails(account_id, lower(envelope_to)) WHERE is_deleted = false AND envelope_to IS NOT NULL;
CREATE INDEX IF NOT EXISTS emails_envelope_to_trgm_idx ON emails USING gin (envelope_to gin_trgm_ops);
