-- Additive, kept compatible with the previous Web/Worker pair.
CREATE INDEX IF NOT EXISTS emails_recipients_text_trgm_idx
  ON emails USING gin ((to_addresses::text) gin_trgm_ops) WHERE is_deleted = false;
CREATE INDEX IF NOT EXISTS emails_delivery_page_idx
  ON emails (account_id, coalesce(nullif(lower(trim(envelope_to)), ''), lower(trim(to_addresses->>0))), received_at DESC, id DESC)
  WHERE is_deleted = false;
CREATE INDEX IF NOT EXISTS emails_envelope_page_idx
  ON emails (account_id, lower(trim(envelope_to)), received_at DESC, id DESC)
  WHERE is_deleted = false;
CREATE INDEX IF NOT EXISTS emails_otp_covering_idx
  ON emails (received_at DESC, id DESC) INCLUDE(is_read) WHERE is_deleted = false AND (
    jsonb_array_length(coalesce(extracted_data->'codes','[]'::jsonb)) > 0 OR
    jsonb_array_length(coalesce(extracted_data->'actionLinks','[]'::jsonb)) > 0);
CREATE INDEX IF NOT EXISTS share_rules_accounts_idx ON share_rules USING gin (account_ids);
CREATE INDEX IF NOT EXISTS share_rules_recent_idx ON share_rules (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS accounts_group_box_idx ON accounts (group_name, email, id);
CREATE INDEX IF NOT EXISTS accounts_parent_idx ON accounts (parent_catch_all_id) WHERE parent_catch_all_id IS NOT NULL;

-- Old links also consider To/Cc. Avoid expanding the same JSON array for
-- every message of a shared domain at query time.
CREATE OR REPLACE FUNCTION mailhub_normalized_recipients(addrs jsonb) RETURNS text[]
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT ARRAY(SELECT lower(btrim(addr)) FROM jsonb_array_elements_text(addrs) AS x(addr))
  $$;
CREATE INDEX IF NOT EXISTS emails_headers_gin_idx
  ON emails USING gin (mailhub_normalized_recipients(to_addresses)) WHERE is_deleted = false;
CREATE INDEX IF NOT EXISTS emails_sender_page_idx
  ON emails (account_id, lower(trim(from_address)), received_at DESC, id DESC)
  WHERE is_deleted = false;
