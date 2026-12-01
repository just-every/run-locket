CREATE TABLE lk_agreement_summaries (
 id TEXT PRIMARY KEY,
 agreement_id TEXT NOT NULL REFERENCES lk_agreements(id),
 version_id TEXT NOT NULL REFERENCES lk_versions(id),
 source_digest TEXT NOT NULL,
 content TEXT NOT NULL CHECK(json_valid(content)),
 created_by TEXT NOT NULL,
 created_at INTEGER NOT NULL
);
CREATE INDEX lk_agreement_summaries_agreement ON lk_agreement_summaries(agreement_id, created_at);
