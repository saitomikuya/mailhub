-- Additive so a previous release can still write its own heartbeat.
ALTER TABLE mail_worker
  ADD COLUMN IF NOT EXISTS provider_limit smallint NOT NULL DEFAULT 4,
  ADD COLUMN IF NOT EXISTS pressure_reason text;
