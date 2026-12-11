-- An account's last day: the server mirror of `User.accessEndsOn`, written by the sync apply like
-- the deactivation. A calendar day on the facility's wall clock, inclusive; NULL is no end. Every
-- gate that reads `deactivated_at` reads it too (`accessEndState`, packages/api-contract).

ALTER TABLE facility_users ADD COLUMN IF NOT EXISTS access_ends_on DATE;

COMMENT ON COLUMN facility_users.access_ends_on IS
  'Last day the person may sign in, on the facility wall clock; NULL = no end. Mirrors User.accessEndsOn.';
