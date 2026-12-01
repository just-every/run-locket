CREATE TRIGGER lk_revoke_inactive_calendar AFTER UPDATE OF status ON oa_operators
WHEN NEW.status <> 'active'
BEGIN
  DELETE FROM lk_personal_calendars WHERE operator_id=NEW.id;
END;
