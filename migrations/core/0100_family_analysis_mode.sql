ALTER TABLE lk_family_analyses ADD COLUMN mode TEXT NOT NULL DEFAULT 'model'
 CHECK(mode IN ('model','recorded_notice'));
