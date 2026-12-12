-- The first administrator of a facility has one account, in `facility_users`, like everyone there.
-- The platform keeps who it provisioned and whether the facility has been opened, not a second copy
-- of the password and the role, which stayed as they were on the first day.

ALTER TABLE site_bootstrap_admins DROP COLUMN password_hash, DROP COLUMN role;

-- Only the platform reads it now.
REVOKE SELECT ON site_bootstrap_admins FROM kenelafia_app;
