-- A workplace is active only once the account it names has confirmed it (ADR 0014). No existing row
-- records that answer, so each one waits for it. Signing in at the establishment itself does not
-- depend on this table.

ALTER TABLE person_memberships DROP CONSTRAINT person_memberships_status_check;
ALTER TABLE person_memberships ADD CONSTRAINT person_memberships_status_check
  CHECK (status IN ('invited', 'active', 'revoked'));
ALTER TABLE person_memberships ALTER COLUMN status SET DEFAULT 'invited';

UPDATE person_memberships SET status = 'invited' WHERE status = 'active';
