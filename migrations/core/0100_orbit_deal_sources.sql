CREATE TABLE lk_orbit_deal_sources (
 agreement_id TEXT PRIMARY KEY REFERENCES lk_agreements(id) ON DELETE CASCADE,
 origin TEXT NOT NULL,
 deal_id TEXT NOT NULL,
 products TEXT NOT NULL CHECK(json_valid(products))
);
