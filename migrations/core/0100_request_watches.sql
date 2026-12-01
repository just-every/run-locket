CREATE TABLE lk_request_watches (
 id TEXT PRIMARY KEY,
 agreement_id TEXT NOT NULL REFERENCES lk_agreements(id) ON DELETE CASCADE,
 operator_id TEXT NOT NULL,
 UNIQUE(agreement_id,operator_id)
);
CREATE INDEX lk_request_watches_operator ON lk_request_watches(operator_id);

-- Pending external delivery is tied to the original subscription, even after a rewatch.
ALTER TABLE lk_notifications ADD COLUMN watch_id TEXT;
