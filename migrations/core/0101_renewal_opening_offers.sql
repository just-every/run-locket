ALTER TABLE lk_renewal_rounds ADD COLUMN kind TEXT NOT NULL DEFAULT 'counter' CHECK(kind IN ('counter','opening'));
ALTER TABLE lk_renewal_rounds ADD COLUMN message_draft TEXT;
ALTER TABLE lk_renewal_rounds ADD COLUMN sent_reference TEXT;
ALTER TABLE lk_renewal_rounds ADD COLUMN sent_by TEXT;
ALTER TABLE lk_renewal_rounds ADD COLUMN sent_at INTEGER;

CREATE TABLE lk_renewal_amendment_sources (
 agreement_id TEXT NOT NULL REFERENCES lk_agreements(id),
 source_id TEXT NOT NULL,
 PRIMARY KEY(agreement_id,source_id)
);

-- Retain access to the same source set for amendments generated before this migration.
WITH RECURSIVE sources(agreement_id,source_id) AS (
 SELECT r.amendment_id,json_extract(member.value,'$.id')
 FROM lk_renewal_rounds r JOIN lk_agreements a ON a.id=r.amendment_id
 JOIN lk_renewal_mandates m ON m.id=r.mandate_id JOIN lk_renewal_briefs b ON b.id=m.brief_id
 JOIN json_each(b.sources) member
 UNION
 SELECT prior.agreement_id,json_extract(member.value,'$.id')
 FROM sources prior JOIN lk_renewal_rounds r ON r.amendment_id=prior.source_id
 JOIN lk_renewal_mandates m ON m.id=r.mandate_id JOIN lk_renewal_briefs b ON b.id=m.brief_id
 JOIN json_each(b.sources) member
)
INSERT INTO lk_renewal_amendment_sources SELECT agreement_id,source_id FROM sources;
