-- Source identities prevent retries from adopting or overwriting a local operator.
CREATE TABLE lk_ironclad_people (
  source_id TEXT PRIMARY KEY,
  operator_id TEXT NOT NULL UNIQUE REFERENCES oa_operators(id) ON DELETE CASCADE
);
