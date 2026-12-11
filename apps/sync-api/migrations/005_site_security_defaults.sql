-- Align the column default with DEFAULT_SITE_SECURITY (packages/api-contract).
-- New rows that omit security_settings must start with MFA on and the recovery key on.
-- Existing rows are left alone: turning MFA on for a legacy facility is an operator act
-- (docs/runbooks/go-live-ops.md § 2), not a silent rewrite.

ALTER TABLE sites
  ALTER COLUMN security_settings
  SET DEFAULT '{"recoveryKeyEnabled":true,"mfaNewDeviceEnabled":true,"mfaMandatory":true}'::jsonb;

COMMENT ON COLUMN sites.security_settings IS
  'Facility security baseline. Default matches DEFAULT_SITE_SECURITY (MFA on, recovery key on).';
