-- Idle-account cut-off.
-- last_successful_login_at is stamped on every minted facility session; NULL means the person
-- has never signed in under this rule and is not cut. sites.security_settings.inactiveAccountDays
-- (0 = off, default 90 on new sites via DEFAULT_SITE_SECURITY) drives the refuse-and-deactivate
-- path in facilityUserClosure / admitToFacility.

ALTER TABLE facility_users
  ADD COLUMN IF NOT EXISTS last_successful_login_at TIMESTAMPTZ;

COMMENT ON COLUMN facility_users.last_successful_login_at IS
  'Last successful facility session mint. NULL = never under this rule (not cut).';

-- New sites omit security_settings and must inherit inactiveAccountDays: 90 with MFA on.
ALTER TABLE sites
  ALTER COLUMN security_settings
  SET DEFAULT '{"recoveryKeyEnabled":true,"mfaNewDeviceEnabled":true,"mfaMandatory":true,"inactiveAccountDays":90}'::jsonb;

COMMENT ON COLUMN sites.security_settings IS
  'Facility security baseline. Default matches DEFAULT_SITE_SECURITY (MFA on, recovery key on, idle 90 days).';
