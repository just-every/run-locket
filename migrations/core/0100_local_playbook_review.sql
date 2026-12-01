ALTER TABLE lk_proposals ADD COLUMN local_playbook_id TEXT REFERENCES lk_playbook_versions(id);

CREATE INDEX lk_proposals_local_review ON lk_proposals(agreement_id, local_playbook_id, json_extract(payload, '$.versionId'))
WHERE local_playbook_id IS NOT NULL;
