-- An idle account is refused at the door, not deactivated (ADR 0004): `deactivated_at` follows the
-- `User` record alone (persist.ts), so the next edit of the record would lift a deactivation the
-- server had written by itself.
--
-- The delay runs from the last sign-in or from `idle_clock_started_at`, whichever is later: the
-- account's creation, then every time an account manager gives the access back. It is kept apart
-- from `last_successful_login_at` so that column never shows a sign-in that did not happen.
-- Existing accounts start their clock at this migration: nobody is cut for the time before it.

ALTER TABLE facility_users
  ADD COLUMN IF NOT EXISTS idle_clock_started_at TIMESTAMPTZ NOT NULL DEFAULT now();

COMMENT ON COLUMN facility_users.idle_clock_started_at IS
  'The idle delay runs from here when it is later than last_successful_login_at: creation, reopening, reactivation, or a last day moved ahead.';

COMMENT ON COLUMN facility_users.last_successful_login_at IS
  'Last password the server accepted, at sign-in or at unlock; NULL = none yet.';
