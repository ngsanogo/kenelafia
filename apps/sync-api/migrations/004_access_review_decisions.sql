-- An access review records a decision for each account (ADR 0002): `subject_user_ids` are the ones
-- kept, `removed_user_ids` the ones whose access the reviewer removed. Reviews recorded before held
-- the whole roster as attested, and removed nobody.

ALTER TABLE entitlement_reviews
  ADD COLUMN IF NOT EXISTS removed_user_ids UUID[] NOT NULL DEFAULT '{}';

COMMENT ON COLUMN entitlement_reviews.subject_user_ids IS
  'Accounts the reviewer kept.';
COMMENT ON COLUMN entitlement_reviews.removed_user_ids IS
  'Accounts whose access the reviewer removed (a deactivation, applied through the sync).';
