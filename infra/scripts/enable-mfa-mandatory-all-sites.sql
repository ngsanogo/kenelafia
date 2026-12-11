-- Gate B: turn mfaMandatory on for every active facility that still parses as off.
-- Run against the production/staging Postgres as the owner role, after ops/medical sign-off.
-- See docs/runbooks/go-live-ops.md §2.

-- Preview
SELECT id, name, security_settings->>'mfaMandatory' AS mfa_mandatory
FROM sites
WHERE COALESCE((security_settings->>'mfaMandatory')::boolean, false) = false
  AND status = 'active';

-- Apply
BEGIN;
UPDATE sites
SET security_settings = jsonb_set(
  jsonb_set(
    COALESCE(security_settings, '{}'::jsonb),
    '{mfaMandatory}',
    'true'::jsonb,
    true
  ),
  '{mfaNewDeviceEnabled}',
  'true'::jsonb,
  true
)
WHERE COALESCE((security_settings->>'mfaMandatory')::boolean, false) = false
  AND status = 'active';
-- Review rowcount, then COMMIT; or ROLLBACK.
