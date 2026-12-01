CREATE TABLE lk_email_intake_messages (
 id TEXT PRIMARY KEY,
 digest TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('attached','held','dismissed')),
 agreement_id TEXT REFERENCES lk_agreements(id) ON DELETE CASCADE,
 sender_id TEXT,
 sender_email TEXT,
 subject TEXT,
 body TEXT,
 reason TEXT,
 needs_details INTEGER NOT NULL DEFAULT 0 CHECK(needs_details IN (0,1)),
 received_at INTEGER NOT NULL,
 CHECK((status='attached')=(agreement_id IS NOT NULL))
);
CREATE INDEX lk_email_intake_agreement ON lk_email_intake_messages(agreement_id,received_at);
CREATE INDEX lk_email_intake_queue ON lk_email_intake_messages(status,received_at,id);
