-- The approved routing manifest is immutable. Record provider-side changes beside it.
ALTER TABLE lk_packages ADD COLUMN signer_corrections TEXT NOT NULL DEFAULT '[]';
