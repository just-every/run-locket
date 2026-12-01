ALTER TABLE lk_proposals ADD COLUMN local_review_key TEXT;

CREATE UNIQUE INDEX lk_local_review_finding ON lk_proposals(agreement_id, local_review_key);
