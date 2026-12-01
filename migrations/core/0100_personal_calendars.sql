CREATE TABLE lk_personal_calendars (
  operator_id TEXT NOT NULL PRIMARY KEY REFERENCES oa_operators(id) ON DELETE CASCADE,
  id TEXT NOT NULL UNIQUE
);
