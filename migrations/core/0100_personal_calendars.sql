CREATE TABLE lk_personal_calendars (
  operator_id TEXT NOT NULL PRIMARY KEY REFERENCES oa_operators(id) ON DELETE CASCADE,
  id TEXT NOT NULL UNIQUE
);

CREATE INDEX lk_calendar_confirmed_terms ON lk_terms(agreement_id) WHERE status='confirmed';
CREATE INDEX lk_calendar_open_obligations ON lk_obligations(agreement_id) WHERE status='confirmed' AND due_date IS NOT NULL;
CREATE INDEX lk_calendar_sent_notices ON lk_notices(agreement_id) WHERE status='sent';
