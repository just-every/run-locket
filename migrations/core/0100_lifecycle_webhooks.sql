CREATE TABLE lk_lifecycle_webhook (
  id TEXT PRIMARY KEY CHECK (id = 'installation'),
  revision INTEGER NOT NULL,
  endpoint TEXT,
  key_id TEXT NOT NULL,
  key_digest TEXT,
  configured_by TEXT NOT NULL,
  CHECK ((endpoint IS NULL) = (key_digest IS NULL))
);

CREATE TABLE lk_lifecycle_webhook_deliveries (
  id TEXT PRIMARY KEY,
  agreement_id TEXT NOT NULL REFERENCES lk_agreements(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('request.created', 'agreement.approved', 'agreement.executed')),
  occurred_at INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'sending', 'retrying', 'delivered', 'failed', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  lease_until INTEGER,
  history TEXT NOT NULL DEFAULT '[]',
  cancellation TEXT
);

CREATE INDEX lk_lifecycle_webhook_due ON lk_lifecycle_webhook_deliveries(status, next_attempt_at);
CREATE INDEX lk_lifecycle_webhook_recent ON lk_lifecycle_webhook_deliveries(occurred_at DESC);
CREATE INDEX lk_lifecycle_webhook_agreement ON lk_lifecycle_webhook_deliveries(agreement_id);
