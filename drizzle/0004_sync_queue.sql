-- Additive schema. The previous web/worker pair can still read the mailbox rows.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS retry_at timestamptz;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS auth_blocked boolean NOT NULL DEFAULT false;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS sync_failures integer NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS sync_warning text;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS sync_due_at timestamptz;
-- Older workers only stored the reason. Exclude those rows from the due
-- scan so invalid grants cannot keep healthy mailboxes out of the batch.
UPDATE accounts SET auth_blocked=true
WHERE NOT auth_blocked AND status='error' AND last_error ~* 'insufficient permission|权限不足|invalid_grant|unauthorized_client|authenticationfailed|invalid credentials|invalid_client|aadsts(700082|70043|50173)|token.*过期|已失效';
CREATE TABLE IF NOT EXISTS mail_sync_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid REFERENCES accounts(id) ON DELETE SET NULL,
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','done','failed','cancelled')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  ready_at timestamptz NOT NULL DEFAULT now(),
  priority smallint NOT NULL DEFAULT 0,
  followup boolean NOT NULL DEFAULT false,
  background boolean NOT NULL DEFAULT false,
  lease uuid,
  lease_until timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  added integer NOT NULL DEFAULT 0,
  fetched integer NOT NULL DEFAULT 0,
  errors integer NOT NULL DEFAULT 0
);
ALTER TABLE mail_sync_jobs ADD COLUMN IF NOT EXISTS followup boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS sync_one_active ON mail_sync_jobs(account_id) WHERE state IN ('queued','running');
CREATE INDEX IF NOT EXISTS sync_ready ON mail_sync_jobs(ready_at,requested_at) WHERE state='queued';
CREATE INDEX IF NOT EXISTS sync_expiry ON mail_sync_jobs(finished_at) WHERE finished_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS mail_sync_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  summary jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS sync_run_recent ON mail_sync_runs(created_at DESC);
CREATE TABLE IF NOT EXISTS mail_sync_targets (
  run_id uuid NOT NULL REFERENCES mail_sync_runs(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES mail_sync_jobs(id) ON DELETE CASCADE,
  cancelled boolean NOT NULL DEFAULT false,
  PRIMARY KEY (run_id,job_id)
);
CREATE INDEX IF NOT EXISTS sync_target_job ON mail_sync_targets(job_id);
CREATE TABLE IF NOT EXISTS mail_rate_buckets (
  key text PRIMARY KEY,
  available_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mail_traffic (
  minute timestamptz NOT NULL,
  provider text NOT NULL,
  requests integer NOT NULL DEFAULT 0,
  units integer NOT NULL DEFAULT 0,
  logins integer NOT NULL DEFAULT 0,
  throttled integer NOT NULL DEFAULT 0,
  retries integer NOT NULL DEFAULT 0,
  merged integer NOT NULL DEFAULT 0,
  PRIMARY KEY (minute,provider)
);
CREATE TABLE IF NOT EXISTS mail_worker (
  id text PRIMARY KEY,
  seen_at timestamptz NOT NULL DEFAULT now(),
  idle integer NOT NULL DEFAULT 0,
  free_bytes bigint,
  db_wait integer NOT NULL DEFAULT 0
);
-- GCRA, serialized per key. Rejecting a request does not reserve another
-- future slot. Keys are sorted so simultaneous project/user gates cannot deadlock.
CREATE OR REPLACE FUNCTION mail_budget(keys text[], costs float8[], bursts float8[])
RETURNS double precision LANGUAGE plpgsql AS $$
DECLARE
  k int;
  t timestamptz;
  allowed timestamptz;
  retry double precision := 0;
BEGIN
  FOR k IN SELECT i FROM generate_subscripts(keys,1) i ORDER BY keys[i] LOOP
    INSERT INTO mail_rate_buckets(key) VALUES(keys[k]) ON CONFLICT DO NOTHING;
    SELECT available_at INTO allowed FROM mail_rate_buckets WHERE key=keys[k] FOR UPDATE;
    retry := greatest(retry, extract(epoch FROM (allowed-clock_timestamp()))*1000 + costs[k] - bursts[k]);
  END LOOP;
  IF retry > 0 THEN RETURN ceil(retry); END IF;
  t := clock_timestamp();
  FOR k IN 1..array_length(keys,1) LOOP
    UPDATE mail_rate_buckets SET available_at=greatest(available_at,t)+costs[k]*interval '1 millisecond'
      WHERE key=keys[k];
  END LOOP;
  RETURN 0;
END $$;
