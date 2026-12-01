CREATE TABLE lk_renewal_mandates (
 id TEXT PRIMARY KEY,
 brief_id TEXT NOT NULL REFERENCES lk_renewal_briefs(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL,
 template_version_id TEXT NOT NULL REFERENCES lk_template_versions(id),
 target_cents INTEGER NOT NULL CHECK(target_cents >= 0),
 maximum_cents INTEGER NOT NULL CHECK(maximum_cents >= target_cents),
 minimum_months INTEGER NOT NULL CHECK(minimum_months >= 1),
 maximum_months INTEGER NOT NULL CHECK(maximum_months >= minimum_months),
 clause_limits TEXT NOT NULL,
 set_by TEXT NOT NULL,
 set_at INTEGER NOT NULL,
 UNIQUE(brief_id, revision)
);

CREATE TABLE lk_renewal_rounds (
 id TEXT PRIMARY KEY,
 mandate_id TEXT NOT NULL REFERENCES lk_renewal_mandates(id) ON DELETE CASCADE,
 agreement_id TEXT NOT NULL REFERENCES lk_agreements(id) ON DELETE CASCADE,
 renewal_id TEXT NOT NULL,
 deadline_at INTEGER NOT NULL,
 number INTEGER NOT NULL,
 counteroffer TEXT NOT NULL,
 counter_reference TEXT NOT NULL,
 response TEXT,
 escalation TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','escalated','approved','rejected','accepted')),
 recorded_by TEXT NOT NULL,
 recorded_at INTEGER NOT NULL,
 reviewed_by TEXT,
 reviewed_at INTEGER,
 review_reason TEXT,
 accepted_offer TEXT CHECK(accepted_offer IN ('counteroffer','response')),
 acceptance_reference TEXT,
 accepted_by TEXT,
 accepted_at INTEGER,
 amendment_id TEXT,
 UNIQUE(mandate_id, number)
);
CREATE UNIQUE INDEX lk_renewal_accepted_cycle ON lk_renewal_rounds(renewal_id, deadline_at) WHERE status='accepted';
