-- =============================================================================
-- The sync API's PostgreSQL schema.
-- -----------------------------------------------------------------------------
-- Applied once, in one transaction, by `runMigrations` (src/db/db.ts), which records the file name
-- in `schema_migrations`. A file the ledger has recorded is never edited: the next schema change is
-- a new file, `002_<what>.sql`, applied after this one.
--
-- TENANT ISOLATION IS ENFORCED BY THE DATABASE.
-- Every table that carries `site_id` and serves one facility has row-level security ENABLED and
-- FORCED, with one policy named `tenant_isolation`:
--
--     site_id = current_setting('app.current_site', true)
--
-- `current_setting(..., true)` returns NULL when no tenant is set, so the policy then matches no
-- row: a query that forgot its tenant sees nothing (fail-closed) instead of everything. FORCE makes
-- the policy bind the table owner too. RLS does not bind a superuser, so facility queries run as the
-- NON-superuser role `kenelafia_app`, entered with `SET LOCAL ROLE` by `withTenant` (src/db/db.ts).
--
-- The few tables without RLS are read BEFORE a tenant is known (a bearer lookup, a login) or span
-- tenants (the platform, the person account). Each says why below, and the tenant role holds no
-- write grant on them. `src/tenancy/tenantIsolation.test.ts` fails when a `site_id` table ships
-- without forced RLS and the policy above, or without a reason in its allowlist.
-- =============================================================================


-- =============================================================================
-- Roles, schema privileges, extensions
-- =============================================================================

-- Roles are cluster-wide: another database of the same cluster may already have created them.
-- NOLOGIN: nobody connects as these roles; the owner connection switches to them per transaction,
-- so they need no password at all.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kenelafia_app') THEN
    CREATE ROLE kenelafia_app NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kenelafia_identity') THEN
    CREATE ROLE kenelafia_identity NOLOGIN;
  END IF;
END $$;

-- `SET ROLE` needs membership: the role that applies this file is the one the API connects as.
GRANT kenelafia_app TO CURRENT_USER;
GRANT kenelafia_identity TO CURRENT_USER;

COMMENT ON ROLE kenelafia_identity IS
  'Identity vault only (identity.patient_identity); entered via SET LOCAL ROLE inside identityVault.ts, never a login.';

-- The tenant role uses the schema; it never creates in it. A facility session that reaches SQL must
-- not invent a table or a schema outside RLS.
GRANT USAGE ON SCHEMA public TO kenelafia_app;
REVOKE CREATE ON SCHEMA public FROM kenelafia_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
DO $$
BEGIN
  EXECUTE format('REVOKE CREATE ON DATABASE %I FROM kenelafia_app', current_database());
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM kenelafia_app', current_database());
  -- Every role holds TEMPORARY through PUBLIC by default; the revoke above means nothing without
  -- this one. Only the database owner, which applies migrations, keeps it.
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
END $$;

-- The "which query costs the most" view. The library is preloaded by infra/postgres/postgresql.conf;
-- without the preload the extension is still created and the view stays empty. It stores normalised
-- query text ($n placeholders), never a bound value.
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;


-- =============================================================================
-- Facilities
-- =============================================================================

-- One row per facility (tenant). No RLS: it has `id`, not `site_id`, and the platform reads it
-- across tenants. The tenant role only reads it; provisioning, offboarding and the purge stamps are
-- written by the owner, so a facility session cannot forge "this facility's data is gone".
CREATE TABLE sites (
  id                      TEXT PRIMARY KEY,
  name                    TEXT NOT NULL,
  code_prefix             TEXT NOT NULL,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  status                  TEXT NOT NULL DEFAULT 'active',
  -- Deterministic HMAC of the installation key (`hashToken`): found by equality, never decrypted.
  enroll_token_hash       TEXT,
  provisioned_at          TIMESTAMPTZ,
  provisioned_by          UUID,
  security_settings       JSONB NOT NULL DEFAULT '{"recoveryKeyEnabled":false,"mfaNewDeviceEnabled":false}',
  enroll_token_rotated_at TIMESTAMPTZ,
  -- Set when the facility is offboarded; starts the window after which its data is purged.
  offboarded_at           TIMESTAMPTZ,
  -- Set once that purge ran. The row stays as the record that the facility existed and was erased.
  purged_at               TIMESTAMPTZ,
  -- Client-shaped site configuration the server stores and serves verbatim.
  config                  JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- Public booking and outward chart-access requests open only once an operator verified the
  -- facility's documents.
  verified_at             TIMESTAMPTZ
);

CREATE INDEX idx_sites_enroll_token_hash ON sites (enroll_token_hash) WHERE enroll_token_hash IS NOT NULL;

GRANT SELECT ON sites TO kenelafia_app;

-- The server's identity per facility, so a workstation notices a server that lost what it
-- acknowledged (a wipe changes `epoch`; a restore from backup moves `accepted_changes` backwards),
-- and the per-site server HLC that re-stamps an applied merge above the stored watermark
-- (src/sync/serverHlc.ts). A table of its own because the tenant role updates it inside `withTenant`
-- and holds only SELECT on `sites`.
CREATE TABLE site_sync_state (
  site_id            TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  epoch              UUID NOT NULL DEFAULT gen_random_uuid(),
  accepted_changes   BIGINT NOT NULL DEFAULT 0,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  server_hlc_millis  BIGINT NOT NULL DEFAULT 0,
  server_hlc_counter INTEGER NOT NULL DEFAULT 0
);

ALTER TABLE site_sync_state ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON site_sync_state
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE ON site_sync_state TO kenelafia_app;

-- Next station number per facility, so each workstation's receipts form their own series.
-- A counter, not MAX(station_no) + 1: a revoked workstation's number is never handed out again.
-- No RLS: allocated in the owner transaction that binds a workstation at sign-in, before any tenant
-- is known.
CREATE TABLE site_station_counters (
  site_id TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  next_no INTEGER NOT NULL CHECK (next_no >= 1)
);

-- The first administrator account the platform provisions with a facility. The tenant
-- role reads it to open the facility account; only the owner writes it.
CREATE TABLE site_bootstrap_admins (
  site_id       TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  admin_user_id UUID NOT NULL,
  name          TEXT NOT NULL,
  username      TEXT NOT NULL,
  password_hash JSONB NOT NULL,
  role          TEXT NOT NULL DEFAULT 'ItAdmin',
  activated_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX idx_site_bootstrap_username ON site_bootstrap_admins (LOWER(username));

ALTER TABLE site_bootstrap_admins ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON site_bootstrap_admins
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT ON site_bootstrap_admins TO kenelafia_app;


-- =============================================================================
-- Platform operator
-- =============================================================================
-- The operator console (`/api/v1/platform`) runs as the owner: none of these tables is granted to
-- the tenant role.

CREATE TABLE platform_operators (
  id            UUID PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  password_hash JSONB NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at TIMESTAMPTZ
);

CREATE TABLE platform_sessions (
  token_hash  TEXT PRIMARY KEY,
  operator_id UUID NOT NULL REFERENCES platform_operators(id) ON DELETE CASCADE,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_platform_sessions_expires ON platform_sessions (expires_at);

-- No RLS: platform scope, and `site_id` is NULL for an act that concerns no facility.
CREATE TABLE platform_audit_log (
  id          UUID PRIMARY KEY,
  operator_id UUID REFERENCES platform_operators(id),
  action      TEXT NOT NULL,
  site_id     TEXT,
  detail      JSONB NOT NULL DEFAULT '{}',
  at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_platform_audit_at ON platform_audit_log (at DESC);

-- The documents a facility uploads for its verification. Metadata only: the
-- bytes live in object storage under <site>/verification/<id>/. Uploaded by a facility user or by
-- an operator, never both.
CREATE TABLE site_verification_documents (
  id                      UUID PRIMARY KEY,
  site_id                 TEXT NOT NULL REFERENCES sites(id),
  kind                    TEXT NOT NULL
                            CHECK (kind IN ('practice_authorization', 'professional_order', 'other')),
  file_name               TEXT NOT NULL,
  content_type            TEXT NOT NULL,
  size_bytes              BIGINT NOT NULL CHECK (size_bytes > 0),
  sha256                  TEXT NOT NULL,
  object_key              TEXT NOT NULL,
  status                  TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready')),
  uploaded_by_user_id     UUID,
  uploaded_by_operator_id UUID REFERENCES platform_operators(id),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  ready_at                TIMESTAMPTZ,
  CHECK (
    (uploaded_by_user_id IS NOT NULL AND uploaded_by_operator_id IS NULL)
    OR (uploaded_by_user_id IS NULL AND uploaded_by_operator_id IS NOT NULL)
  )
);

CREATE INDEX site_verification_documents_site_status_idx ON site_verification_documents (site_id, status);

ALTER TABLE site_verification_documents ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON site_verification_documents
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON site_verification_documents TO kenelafia_app;


-- =============================================================================
-- Facility accounts, workstations, sign-in
-- =============================================================================

-- A facility's server-side accounts. Facility login reads and upgrades credentials under
-- the tenant role; the tenant role never deletes an account.
CREATE TABLE facility_users (
  site_id                 TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  user_id                 UUID NOT NULL,
  username                TEXT NOT NULL,
  name                    TEXT NOT NULL,
  role                    TEXT NOT NULL,
  password_hash           JSONB NOT NULL,
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Second factor per person: 'inherit' follows the facility setting.
  mfa_mode                TEXT NOT NULL DEFAULT 'inherit' CHECK (mfa_mode IN ('inherit', 'required', 'off')),
  -- TOTP secrets are field envelopes (application-layer AES-GCM), never plaintext.
  totp_secret_enc         TEXT,
  totp_enrolled_at        TIMESTAMPTZ,
  totp_last_counter       BIGINT,
  -- A self-service setup's candidate secret, until a code from it is confirmed.
  totp_pending_secret_enc TEXT,
  totp_pending_at         TIMESTAMPTZ,
  -- While set, every device bound to the person is refused and the password no longer opens the
  -- facility.
  deactivated_at          TIMESTAMPTZ,
  session_epoch           INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, user_id)
);

COMMENT ON COLUMN facility_users.session_epoch IS
  'Bumped on password change, logout, and deactivation; person JWT claim sv must match.';

CREATE UNIQUE INDEX idx_facility_users_site_username ON facility_users (site_id, LOWER(username));

ALTER TABLE facility_users ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON facility_users
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE ON facility_users TO kenelafia_app;

-- Enrolled workstations. No RLS: the bearer token resolves to its site BEFORE any tenant is known.
-- The token hash is the secret, so the tenant role sees only the label and the last sync, and stamps
-- the last sync at the end of a push.
CREATE TABLE devices (
  id           UUID PRIMARY KEY,
  site_id      TEXT NOT NULL REFERENCES sites(id),
  label        TEXT,
  token_hash   TEXT NOT NULL UNIQUE,
  enrolled_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_sync_at TIMESTAMPTZ,
  -- The person who signed in to obtain the token: the server resolves the caller's role from it.
  -- NULL for a workstation enrolled with the shared secret, which therefore holds no role.
  user_id      UUID,
  -- Sliding expiry, refreshed while the workstation syncs: an abandoned or stolen one logs out.
  expires_at   TIMESTAMPTZ NOT NULL,
  -- The workstation's receipt series, allocated from site_station_counters.
  station_no   INTEGER
);

-- A device's user belongs to the device's own site: a cross-tenant binding is refused by the
-- database. `SET NULL (user_id)` names the column on purpose: a bare SET NULL on a composite key
-- would also null `site_id`, which is NOT NULL, and deleting a facility user would fail.
-- Deactivating a user keeps the workstation and its pending outbox; it only loses its role.
ALTER TABLE devices
  ADD CONSTRAINT devices_user_fk
  FOREIGN KEY (site_id, user_id) REFERENCES facility_users (site_id, user_id)
  ON DELETE SET NULL (user_id)
  DEFERRABLE INITIALLY DEFERRED;

-- Not redundant with idx_devices_user: that one is partial and cannot answer for a NULL user.
CREATE INDEX idx_devices_site ON devices (site_id);
CREATE INDEX idx_devices_user ON devices (site_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX devices_site_station_unique ON devices (site_id, station_no) WHERE station_no IS NOT NULL;

GRANT SELECT (id, site_id, label, last_sync_at) ON devices TO kenelafia_app;
GRANT UPDATE (last_sync_at) ON devices TO kenelafia_app;

-- The hash of a revoked workstation's token, so it is told `auth.device_revoked` and erases what it
-- holds instead of re-enrolling with its cache intact (SEC-04). No RLS and no tenant grant: read
-- before any tenant is known, like `devices`.
CREATE TABLE revoked_device_tokens (
  token_hash TEXT PRIMARY KEY,
  site_id    TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  device_id  UUID NOT NULL,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX idx_revoked_device_tokens_site ON revoked_device_tokens (site_id);

-- Per-account brute-force lockout on /facility/login and /platform/login. Persistent, so a restart
-- does not reset an attacker's counter. No RLS and no tenant grant: login runs before any tenant
-- exists, and a platform login has no site. Key columns are NOT NULL ('' for no site) because
-- `ON CONFLICT` never matches a NULL.
CREATE TABLE login_attempts (
  scope        TEXT NOT NULL,             -- 'facility' | 'platform'
  site_id      TEXT NOT NULL DEFAULT '',
  username     TEXT NOT NULL,
  failed       INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, site_id, username)
);

-- Open second-factor tickets. The ticket lookup on the unauthenticated MFA route runs as the owner
-- before the site is known (a named exception in src/tenancy/rlsScope.ts); every tenant-role
-- statement is confined to its site by RLS.
CREATE TABLE mfa_challenges (
  ticket_hash        TEXT PRIMARY KEY,
  site_id            TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  user_id            UUID NOT NULL,
  device_id          UUID NOT NULL,
  device_label       TEXT,
  purpose            TEXT NOT NULL CHECK (purpose IN ('verify', 'enroll')),
  pending_secret_enc TEXT,
  expires_at         TIMESTAMPTZ NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- A ticket takes a bounded number of wrong codes, then it is deleted.
  attempts           INTEGER NOT NULL DEFAULT 0,
  -- Which door opened it: the facility password, or the person account entering a facility.
  door               TEXT NOT NULL DEFAULT 'facility' CHECK (door IN ('facility', 'account')),
  FOREIGN KEY (site_id, user_id) REFERENCES facility_users (site_id, user_id) ON DELETE CASCADE
);

CREATE INDEX idx_mfa_challenges_expiry ON mfa_challenges (expires_at);
CREATE INDEX idx_mfa_challenges_user ON mfa_challenges (site_id, user_id);

ALTER TABLE mfa_challenges ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON mfa_challenges
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON mfa_challenges TO kenelafia_app;

-- A remembered workstation is a secret it holds, not an id it names: the hash of a random
-- token handed out once after a successful second factor, one row per (site, device, person).
CREATE TABLE device_mfa_trust (
  site_id      TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  -- Revoking or deleting the workstation drops what it was trusted for.
  device_id    UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  user_id      UUID NOT NULL,
  token_hash   TEXT NOT NULL,
  verified_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  PRIMARY KEY (site_id, device_id, user_id),
  FOREIGN KEY (site_id, user_id) REFERENCES facility_users (site_id, user_id) ON DELETE CASCADE
);

CREATE INDEX idx_device_mfa_trust_user ON device_mfa_trust (site_id, user_id);
-- Serves the device foreign key, checked on every `devices` delete.
CREATE INDEX idx_device_mfa_trust_device ON device_mfa_trust (device_id);

ALTER TABLE device_mfa_trust ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON device_mfa_trust
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON device_mfa_trust TO kenelafia_app;

-- Passkeys of facility professionals: a phishing-resistant second factor beside TOTP.
CREATE TABLE facility_webauthn_credentials (
  id            UUID PRIMARY KEY,
  site_id       TEXT NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  user_id       UUID NOT NULL,
  -- Base64url credential id from the authenticator.
  credential_id TEXT NOT NULL,
  public_key    BYTEA NOT NULL,
  counter       BIGINT NOT NULL DEFAULT 0,
  transports    TEXT[] NOT NULL DEFAULT '{}',
  backed_up     BOOLEAN NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at  TIMESTAMPTZ,
  UNIQUE (site_id, credential_id)
);

CREATE INDEX facility_webauthn_credentials_user_idx ON facility_webauthn_credentials (site_id, user_id);

ALTER TABLE facility_webauthn_credentials ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON facility_webauthn_credentials
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON facility_webauthn_credentials TO kenelafia_app;

-- Short-lived WebAuthn challenges, in the database so that several API replicas share them.
CREATE TABLE facility_webauthn_challenges (
  challenge_hash TEXT PRIMARY KEY,
  site_id        TEXT NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  user_id        UUID NOT NULL,
  purpose        TEXT NOT NULL CHECK (purpose IN ('register', 'authenticate')),
  expires_at     TIMESTAMPTZ NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX facility_webauthn_challenges_expiry_idx ON facility_webauthn_challenges (expires_at);

ALTER TABLE facility_webauthn_challenges ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON facility_webauthn_challenges
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON facility_webauthn_challenges TO kenelafia_app;


-- =============================================================================
-- Records and synchronisation
-- =============================================================================

-- The facility's records, mirrored from the workstations. `payload` is an encrypted envelope; only
-- the columns below are readable by the server.
CREATE TABLE entities (
  id             UUID NOT NULL,
  site_id        TEXT NOT NULL REFERENCES sites(id),
  entity_type    TEXT NOT NULL,
  payload        JSONB NOT NULL,
  version        INT NOT NULL,
  updated_at_hlc TEXT NOT NULL,
  deleted_at     TIMESTAMPTZ,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Set when a tombstone's payload was stripped of PHI. `version` and `updated_at_hlc` are left as
  -- they were, so a purged tombstone is never re-pulled as a change.
  purged_at      TIMESTAMPTZ,
  -- The patient a row belongs to, beside the encrypted payload, so an erasure is an index lookup
  -- rather than a decrypt-scan of the whole site. NULL when no patient is linked.
  subject_id     TEXT,
  PRIMARY KEY (site_id, entity_type, id)
);

CREATE INDEX idx_entities_hlc ON entities (site_id, updated_at_hlc);
CREATE INDEX idx_entities_site_type_hlc ON entities (site_id, entity_type, updated_at_hlc);
CREATE INDEX idx_entities_tombstone_unpurged ON entities (site_id, deleted_at)
  WHERE deleted_at IS NOT NULL AND purged_at IS NULL;
CREATE INDEX idx_entities_site_subject ON entities (site_id, subject_id)
  WHERE subject_id IS NOT NULL AND purged_at IS NULL;

ALTER TABLE entities ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON entities
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON entities TO kenelafia_app;

-- Every change the server gave a verdict to, deduplicated forever after. Metadata and a hash only:
-- no copy of the payload. `change_id` is chosen by the client, so it is unique per site, not
-- globally — a global key would let one facility block or swallow another's change.
CREATE TABLE sync_received (
  change_id    UUID NOT NULL,
  site_id      TEXT NOT NULL REFERENCES sites(id),
  device_id    UUID NOT NULL,
  entity_type  TEXT NOT NULL,
  entity_id    UUID NOT NULL,
  outcome      TEXT NOT NULL,
  received_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  payload_hash TEXT,
  PRIMARY KEY (site_id, change_id)
);

CREATE INDEX idx_sync_received_site ON sync_received (site_id, received_at DESC);

ALTER TABLE sync_received ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sync_received
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON sync_received TO kenelafia_app;

-- Changes parked for a human decision. The fields the review list shows are columns, so `payload`
-- (the whole clinical change) stays encrypted at rest.
CREATE TABLE sync_review (
  change_id   UUID NOT NULL,
  site_id     TEXT NOT NULL,
  device_id   UUID NOT NULL,
  reason      TEXT NOT NULL,
  payload     JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  entity_type TEXT,
  entity_id   UUID,
  op          TEXT,
  PRIMARY KEY (site_id, change_id)
);

CREATE INDEX idx_sync_review_site_created ON sync_review (site_id, created_at DESC);
-- Review and replay look a change up by `change_id` alone, which the primary key cannot serve.
CREATE INDEX idx_sync_review_change ON sync_review (change_id);

ALTER TABLE sync_review ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sync_review
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON sync_review TO kenelafia_app;

-- The order to forget, for the workstations. A purge does not move the record's HLC, so
-- the pull would never carry it; this feed does. `seq` is the client cursor: an integer that cannot
-- go backwards and depends on no clock. One row per record, however many paths purge it.
CREATE TABLE entity_purges (
  seq         BIGSERIAL PRIMARY KEY,
  site_id     TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL,
  entity_id   UUID NOT NULL,
  purged_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (site_id, entity_type, entity_id)
);

CREATE INDEX idx_entity_purges_site_seq ON entity_purges (site_id, seq);

ALTER TABLE entity_purges ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON entity_purges
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT ON entity_purges TO kenelafia_app;
GRANT USAGE, SELECT ON SEQUENCE entity_purges_seq_seq TO kenelafia_app;
-- The trigger that makes a purge also reach the warehouse landing zone is defined with it, at the
-- end of this file.

-- Attachment metadata. The bytes live in the S3-compatible store, never in PostgreSQL.
CREATE TABLE attachment_objects (
  site_id       TEXT NOT NULL REFERENCES sites(id),
  attachment_id UUID NOT NULL,
  object_key    TEXT NOT NULL,
  sha256        TEXT NOT NULL,
  size_bytes    BIGINT NOT NULL,
  content_type  TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending',
  uploaded_at   TIMESTAMPTZ,
  PRIMARY KEY (site_id, attachment_id)
);

CREATE INDEX attachment_objects_site_status_idx ON attachment_objects (site_id, status);

ALTER TABLE attachment_objects ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON attachment_objects
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON attachment_objects TO kenelafia_app;


-- =============================================================================
-- Identity vault
-- =============================================================================
-- A patient's identifying attributes live apart from the clinical payload, under their own keyring
-- (SYNC_IDENTITY_SECRET) and their own database role. Only `kenelafia_identity`
-- holds grants here, entered with `SET LOCAL ROLE` inside src/crypto/identityVault.ts while the
-- tenant setting stays in place, so RLS still confines it to one facility. Clinical code running as
-- `kenelafia_app` that names the vault fails with `permission denied`.

CREATE SCHEMA identity;

COMMENT ON SCHEMA identity IS
  'Identifying Patient attributes, encrypted under SYNC_IDENTITY_SECRET; clinical payloads stay in public.entities.';

GRANT USAGE ON SCHEMA identity TO kenelafia_identity;

CREATE TABLE identity.patient_identity (
  site_id    TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  patient_id UUID NOT NULL,
  payload    JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, patient_id)
);

COMMENT ON TABLE identity.patient_identity IS
  'Per-patient identity half (names, contacts, dossier number, …), AES-GCM envelope under the identity keyring.';

ALTER TABLE identity.patient_identity ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON identity.patient_identity
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
-- DELETE: an erasure, or an identity half whose every field was cleared, removes the row.
GRANT SELECT, INSERT, UPDATE, DELETE ON identity.patient_identity TO kenelafia_identity;


-- =============================================================================
-- Access journal and security registers
-- =============================================================================

-- Who did what to which record, and when (AGENTS.md §5). IDs and action codes only, no PHI label.
-- Append-only for the tenant role, with two narrow exceptions enforced by RESTRICTIVE policies below.
CREATE TABLE access_audit (
  id                    UUID PRIMARY KEY,
  site_id               TEXT NOT NULL REFERENCES sites(id),
  device_id             UUID NOT NULL,
  -- The author the workstation declares. A bare UUID on purpose: no foreign key, because
  -- deactivating a user must never remove the trace of what they did.
  user_id               UUID NOT NULL,
  action                TEXT NOT NULL,
  target_type           TEXT,
  target_id             UUID,
  emergency             BOOLEAN NOT NULL DEFAULT false,
  -- A break-glass justification, as a field envelope.
  reason                TEXT,
  at                    TIMESTAMPTZ NOT NULL,
  received_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Whether the declared author matches the user bound to the device token. The default
  -- under-claims: a row nobody verified reads 'unbound', never 'attested'.
  user_id_attested      TEXT NOT NULL DEFAULT 'unbound' CHECK (user_id_attested IN ('attested', 'unbound', 'mismatch')),
  authoritative_user_id UUID,
  actor_kind            TEXT NOT NULL DEFAULT 'user' CHECK (actor_kind IN ('user', 'system')),
  session_id            TEXT,
  request_id            UUID,
  changed_fields        TEXT[]
);

COMMENT ON COLUMN access_audit.authoritative_user_id IS
  'User bound to the device token (server-established, auth.userId). NULL when the device has no user binding. The workstation claim stays in user_id; the match label stays in user_id_attested.';
COMMENT ON COLUMN access_audit.actor_kind IS
  'user = authenticated facility person (or workstation-declared author); system = automated server path with no person at the keyboard.';
COMMENT ON COLUMN access_audit.session_id IS
  'Person-session correlation id (<userId>:<auth_time epoch seconds>). Never a bearer or JWT.';
COMMENT ON COLUMN access_audit.request_id IS
  'Request correlation: sync changeId for entity writes, or a fresh UUID for journal view/export.';
COMMENT ON COLUMN access_audit.changed_fields IS
  'Field NAMES touched by a write. Values are NOT stored here (PHI minimisation); see sealed payloads.';

CREATE INDEX idx_access_audit_site_at ON access_audit (site_id, at DESC);
CREATE INDEX idx_access_audit_site_user_at ON access_audit (site_id, user_id, at DESC);
CREATE INDEX idx_access_audit_site_action_at ON access_audit (site_id, action, at DESC);
CREATE INDEX idx_access_audit_site_target_at ON access_audit (site_id, target_id, at DESC)
  WHERE target_id IS NOT NULL;
-- "Show me the unverified entries": partial, since 'attested' is the bulk of a healthy journal.
CREATE INDEX idx_access_audit_unattested ON access_audit (site_id, at DESC)
  WHERE user_id_attested <> 'attested';

ALTER TABLE access_audit ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON access_audit
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));

-- Retention may delete only the OLD end of the journal. A restrictive policy is ANDed with the tenant
-- policy, so a delete needs the right tenant AND a row past this floor, whatever window is
-- configured. The floor is the blast radius of a compromised application role, not the retention
-- policy (`accessAuditRetentionDays()` clamps to the same 90 days).
CREATE POLICY access_audit_retention_floor ON access_audit
  AS RESTRICTIVE
  FOR DELETE
  USING (at < now() - interval '90 days');

-- A key rotation may re-encrypt a justification and do nothing else: the UPDATE grant
-- covers `reason` alone, and this policy forbids giving a reason to a row that had none or blanking
-- one that exists.
CREATE POLICY access_audit_reason_rekey_only ON access_audit
  AS RESTRICTIVE
  FOR UPDATE
  USING (reason IS NOT NULL)
  WITH CHECK (reason IS NOT NULL);

GRANT SELECT, INSERT, DELETE ON access_audit TO kenelafia_app;
GRANT UPDATE (reason) ON access_audit TO kenelafia_app;

-- One digest per journal row, written in the same transaction, so altering or deleting a row takes a
-- second, visible act. A separate table with no foreign key, and no DELETE or UPDATE for
-- the tenant role: the digest must outlive its row, so a deleted row leaves a detectable orphan.
-- Unkeyed SHA-256 in the same database: it detects corruption; it does not prove authorship.
CREATE TABLE access_audit_digest (
  id         UUID PRIMARY KEY,
  site_id    TEXT NOT NULL REFERENCES sites(id),
  -- The event time, so an orphan is classified (reaped by retention, or deleted) without its row.
  at         TIMESTAMPTZ NOT NULL,
  digest     BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_access_audit_digest_site_at ON access_audit_digest (site_id, at);

ALTER TABLE access_audit_digest ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON access_audit_digest
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT ON access_audit_digest TO kenelafia_app;

-- Periodic attestation that each person's entitlements are still right (SEC-HAB-5/6). Append-only.
CREATE TABLE entitlement_reviews (
  site_id          TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  review_id        UUID NOT NULL,
  reviewed_by      UUID NOT NULL,
  reviewed_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  subject_user_ids UUID[] NOT NULL,
  note             TEXT,
  PRIMARY KEY (site_id, review_id)
);

CREATE INDEX idx_entitlement_reviews_site_at ON entitlement_reviews (site_id, reviewed_at DESC);

ALTER TABLE entitlement_reviews ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON entitlement_reviews
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT ON entitlement_reviews TO kenelafia_app;

-- The facility's register of security and personal-data incidents.
CREATE TABLE security_incidents (
  site_id     TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  incident_id UUID NOT NULL,
  opened_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  opened_by   UUID,
  closed_at   TIMESTAMPTZ,
  severity    TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  category    TEXT NOT NULL CHECK (category IN (
    'unauthorized_access', 'loss_or_theft', 'misdirected_disclosure',
    'integrity_failure', 'availability', 'other'
  )),
  summary     TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('open', 'contained', 'closed')),
  PRIMARY KEY (site_id, incident_id)
);

CREATE INDEX idx_security_incidents_site_opened ON security_incidents (site_id, opened_at DESC);

ALTER TABLE security_incidents ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON security_incidents
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE ON security_incidents TO kenelafia_app;


-- =============================================================================
-- Public booking
-- =============================================================================

-- A patient books on the public page without the facility's device token or the key that seals the
-- chart, so the booking lives here until a signed-in desk imports it. The identity is a
-- field envelope; the slot and the confirmation code stay readable for the free-slot query and the
-- uniqueness checks. `claimed` is a two-minute lock so that two desks do not both import one row.
CREATE TABLE online_bookings (
  id                   UUID PRIMARY KEY,
  site_id              TEXT NOT NULL REFERENCES sites(id),
  practitioner_user_id UUID NOT NULL,
  scheduled_start      TEXT NOT NULL,
  scheduled_end        TEXT NOT NULL,
  status               TEXT NOT NULL,
  confirmation_code    TEXT NOT NULL,
  identity_enc         TEXT NOT NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_by           TEXT,
  claimed_until        TIMESTAMPTZ,
  -- The appointment the desk created from the booking. Once the server holds it, its own status and
  -- time decide whether the slot is busy (`busyOn`, src/booking/service.ts).
  appointment_id       UUID,
  CONSTRAINT online_bookings_status CHECK (status IN ('booked', 'claimed', 'imported', 'cancelled'))
);

-- Two patients cannot hold one practitioner's slot while a desk has not yet taken the booking.
-- Imported and cancelled rows leave the index: their occupancy is decided elsewhere, or is gone.
CREATE UNIQUE INDEX online_bookings_slot_unique ON online_bookings (site_id, practitioner_user_id, scheduled_start)
  WHERE status IN ('booked', 'claimed');
CREATE UNIQUE INDEX online_bookings_code_unique ON online_bookings (site_id, confirmation_code);
CREATE INDEX online_bookings_site_status ON online_bookings (site_id, status);

ALTER TABLE online_bookings ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON online_bookings
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE ON online_bookings TO kenelafia_app;


-- =============================================================================
-- The person account: one login, many establishments
-- =============================================================================
-- The control plane that exists BEFORE a tenant is chosen and ACROSS tenants.
-- No RLS and no grant to the tenant role: the account service reads these tables as the owner and
-- decrypts `entities` only after the grant check. Clinical rows stay in `entities`, under RLS. The
-- tables that carry `site_id` name it so, and the RLS allowlist has to justify each one.

CREATE TABLE persons (
  id                      UUID PRIMARY KEY,
  login                   TEXT NOT NULL UNIQUE,
  display_name            TEXT NOT NULL,
  password_hash           JSONB NOT NULL,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- The account's own second factor, sealed like the facility one.
  totp_secret_enc         TEXT,
  totp_enrolled_at        TIMESTAMPTZ,
  totp_last_counter       BIGINT,
  totp_pending_secret_enc TEXT,
  totp_pending_at         TIMESTAMPTZ,
  session_epoch           INTEGER NOT NULL DEFAULT 0
);

COMMENT ON COLUMN persons.session_epoch IS
  'Bumped on account logout (and password change when that door exists); ecosystem JWT claim sv must match.';

-- Which establishments the account works in, as which facility account.
CREATE TABLE person_memberships (
  person_id        UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  site_id          TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  facility_user_id UUID NOT NULL,
  role             TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (person_id, site_id),
  FOREIGN KEY (site_id, facility_user_id) REFERENCES facility_users (site_id, user_id) ON DELETE CASCADE
);

-- One facility account belongs to one person: a second link would make a shared-chart read
-- ambiguous about who is asking.
CREATE UNIQUE INDEX person_memberships_one_person_per_user ON person_memberships (site_id, facility_user_id)
  WHERE status = 'active';

-- Which chart, at which establishment, is the account's own.
CREATE TABLE patient_links (
  person_id  UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  site_id    TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  patient_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, patient_id)
);

CREATE INDEX idx_patient_links_person ON patient_links (person_id);

-- The patient opened one establishment (`site_id`) to one clinician. NULL `expires_at`: until revoked.
CREATE TABLE chart_grants (
  id                UUID PRIMARY KEY,
  patient_person_id UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  grantee_person_id UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  site_id           TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  granted_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at        TIMESTAMPTZ,
  expires_at        TIMESTAMPTZ,
  CHECK (patient_person_id <> grantee_person_id)
);

CREATE UNIQUE INDEX chart_grants_one_live ON chart_grants (patient_person_id, grantee_person_id, site_id)
  WHERE revoked_at IS NULL;
CREATE INDEX idx_chart_grants_grantee ON chart_grants (grantee_person_id) WHERE revoked_at IS NULL;
CREATE INDEX idx_chart_grants_expiry ON chart_grants (expires_at)
  WHERE revoked_at IS NULL AND expires_at IS NOT NULL;

-- A clinician, working in `site_id`, asks the patient to open the establishments the patient was
-- seen in elsewhere; each place the patient opens becomes a grant. The motive is a field envelope
-- keyed by the request's site (`reason_enc`), re-encrypted by the key-rotation walk.
CREATE TABLE chart_access_requests (
  id                  UUID PRIMARY KEY,
  requester_person_id UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  patient_person_id   UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  site_id             TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
  requested_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at         TIMESTAMPTZ,
  reason_enc          TEXT,
  CHECK (requester_person_id <> patient_person_id),
  CHECK ((status = 'pending') = (resolved_at IS NULL))
);

-- One open question per clinician and patient: asking again returns the first.
CREATE UNIQUE INDEX chart_access_requests_one_pending ON chart_access_requests (requester_person_id, patient_person_id)
  WHERE status = 'pending';
CREATE INDEX idx_chart_access_requests_patient_pending ON chart_access_requests (patient_person_id, requested_at DESC)
  WHERE status = 'pending';
CREATE INDEX idx_chart_access_requests_requester
  ON chart_access_requests (requester_person_id, patient_person_id, requested_at DESC);

-- Second-factor tickets of the account door. No `site_id`: the account is not a tenant. Looked up by
-- ticket hash alone, as the owner.
CREATE TABLE person_mfa_challenges (
  ticket_hash        TEXT PRIMARY KEY,
  person_id          UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  purpose            TEXT NOT NULL CHECK (purpose IN ('verify', 'enroll')),
  pending_secret_enc TEXT,
  attempts           INTEGER NOT NULL DEFAULT 0,
  expires_at         TIMESTAMPTZ NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_person_mfa_challenges_expiry ON person_mfa_challenges (expires_at);
CREATE INDEX idx_person_mfa_challenges_person ON person_mfa_challenges (person_id);


-- =============================================================================
-- Data-subject requests
-- =============================================================================

-- Access, erasure and account-deletion requests, closed honestly: a request that could not
-- be honoured completely stays open, and `last_attempt_*` says why.
CREATE TABLE subject_requests (
  site_id               TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  request_id            UUID NOT NULL,
  kind                  TEXT NOT NULL CHECK (kind IN ('access', 'erasure', 'account_deletion')),
  status                TEXT NOT NULL CHECK (status IN ('received', 'fulfilled', 'refused')),
  patient_id            UUID,
  ecosystem_account_id  UUID,
  requested_by          TEXT NOT NULL CHECK (requested_by IN ('patient', 'staff')),
  actor_user_id         UUID,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at             TIMESTAMPTZ,
  closed_by             UUID,
  last_attempt_at       TIMESTAMPTZ,
  last_attempt_complete BOOLEAN,
  PRIMARY KEY (site_id, request_id),
  CONSTRAINT subject_requests_closed_check CHECK ((status = 'received') = (closed_at IS NULL))
);

CREATE INDEX idx_subject_requests_status ON subject_requests (site_id, status, created_at DESC);
-- Filing the same request twice returns the open one instead of queueing a copy.
CREATE UNIQUE INDEX subject_requests_one_open_per_record ON subject_requests (site_id, patient_id, kind)
  WHERE status = 'received' AND patient_id IS NOT NULL;
CREATE UNIQUE INDEX subject_requests_one_open_per_account ON subject_requests (site_id, ecosystem_account_id, kind)
  WHERE status = 'received' AND patient_id IS NULL AND ecosystem_account_id IS NOT NULL;
-- The person lists their own requests across establishments on `#/compte`.
CREATE INDEX idx_subject_requests_account ON subject_requests (ecosystem_account_id, created_at DESC)
  WHERE ecosystem_account_id IS NOT NULL;

ALTER TABLE subject_requests ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON subject_requests
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE ON subject_requests TO kenelafia_app;


-- =============================================================================
-- Integrations: API keys, webhooks, the event feed
-- =============================================================================

-- Integration API keys, hashed like device tokens. No RLS and no tenant grant: the bearer lookup
-- finds the site before any tenant is known, and a tenant grant would read every site's key hashes.
CREATE TABLE facility_api_keys (
  site_id      TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  key_id       UUID NOT NULL,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  created_by   UUID,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ,
  PRIMARY KEY (site_id, key_id)
);

-- Signed outbound webhooks. The HMAC secret is a field envelope; delivery
-- health keeps a status code and a closed reason, never a request or response body.
CREATE TABLE facility_webhooks (
  site_id              TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  webhook_id           UUID NOT NULL,
  url                  TEXT NOT NULL,
  secret_enc           TEXT NOT NULL,
  events               TEXT[] NOT NULL,
  enabled              BOOLEAN NOT NULL DEFAULT true,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_attempt_at      TIMESTAMPTZ,
  last_success_at      TIMESTAMPTZ,
  last_status          INTEGER,
  last_error           TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  disabled_at          TIMESTAMPTZ,
  PRIMARY KEY (site_id, webhook_id),
  CONSTRAINT facility_webhooks_last_error_check CHECK (
    last_error IS NULL
    OR last_error IN ('timeout', 'network', 'dns', 'address_refused', 'redirect', 'http_status')
  ),
  CONSTRAINT facility_webhooks_failures_check CHECK (consecutive_failures >= 0)
);

ALTER TABLE facility_webhooks ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON facility_webhooks
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON facility_webhooks TO kenelafia_app;

-- The facility's event feed: ids and times only. `seq` is the feed cursor, allocated by the database;
-- the writer takes a per-site lock, so one site's events also commit in `seq` order and a reader can
-- never see a smaller `seq` appear behind one it has read. DELETE serves the retention job only.
CREATE TABLE facility_outbound_events (
  site_id    TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  event_id   UUID NOT NULL,
  kind       TEXT NOT NULL,
  payload    JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  seq        BIGINT GENERATED ALWAYS AS IDENTITY,
  PRIMARY KEY (site_id, event_id)
);

CREATE INDEX idx_facility_outbound_events_created ON facility_outbound_events (site_id, created_at);
CREATE UNIQUE INDEX idx_facility_outbound_events_site_seq ON facility_outbound_events (site_id, seq);

ALTER TABLE facility_outbound_events ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON facility_outbound_events
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, DELETE ON facility_outbound_events TO kenelafia_app;


-- =============================================================================
-- Operations: background jobs, workstation telemetry
-- =============================================================================

-- Periodic sweeps, declared in data and claimed under a lease that expires. No `site_id` and no RLS
-- on purpose: a sweep must reach every facility, including one that never connects. Only the owner
-- reads or writes it; the set of jobs is the code's (`registerBackgroundJobs`).
CREATE TABLE background_jobs (
  name             TEXT PRIMARY KEY,
  -- An operator switch: a paused job keeps its history.
  active           BOOLEAN NOT NULL DEFAULT true,
  -- 0 means manual only: registered, visible, never scheduled.
  interval_minutes INTEGER NOT NULL CHECK (interval_minutes >= 0),
  next_run         TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- In the future: a worker holds the job. In the past: that worker died, and the lease may be
  -- taken over. A boolean could not tell the two apart and would stop the job forever.
  lock_expires_at  TIMESTAMPTZ,
  last_started_at  TIMESTAMPTZ,
  last_success_at  TIMESTAMPTZ,
  -- The error NAME only: a sweep failure can quote a row value.
  last_error       TEXT,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_background_jobs_due ON background_jobs (next_run) WHERE active;

-- Aggregated health counters of the workstations: a closed vocabulary, no patient data.
-- Pseudonymous, not anonymous: device + role + day identifies a person in a solo practice. Every key
-- column is NOT NULL with a '-' sentinel, because `ON CONFLICT` never matches a NULL. `epoch` changes
-- when a workstation's local store is reset, so the GREATEST() merge does not swallow a counter that
-- restarted at zero.
CREATE TABLE client_telemetry (
  site_id     TEXT NOT NULL REFERENCES sites(id),
  device_id   UUID NOT NULL,
  epoch       UUID NOT NULL,
  day         DATE NOT NULL,
  code        TEXT NOT NULL,
  module      TEXT NOT NULL DEFAULT '-',
  role        TEXT NOT NULL DEFAULT '-',
  error_name  TEXT NOT NULL DEFAULT '-',
  duration    TEXT NOT NULL DEFAULT '-',
  navigation  TEXT NOT NULL DEFAULT '-',
  app_version TEXT NOT NULL,
  engine      TEXT NOT NULL,
  count       INTEGER NOT NULL DEFAULT 0,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, device_id, epoch, day, code, module, role, error_name,
               duration, navigation, app_version, engine)
);

CREATE INDEX idx_client_telemetry_site_day ON client_telemetry (site_id, day DESC);

ALTER TABLE client_telemetry ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON client_telemetry
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON client_telemetry TO kenelafia_app;


-- =============================================================================
-- OMOP CDM 5.4 vocabulary
-- =============================================================================
-- Reference nomenclatures, never patient rows: no `site_id`, so no RLS, and the tenant role only
-- reads them. Columns follow the official OMOP CDM 5.4 PostgreSQL DDL. The rows
-- are not in this file: `runMigrations` seeds them from the catalogues after every migration run,
-- then loads the open packs present under VOCABULARY_PACK_DIR.

CREATE TABLE vocabulary (
  vocabulary_id         VARCHAR(20) PRIMARY KEY,
  vocabulary_name       VARCHAR(255) NOT NULL,
  vocabulary_reference  VARCHAR(255),
  vocabulary_version    VARCHAR(255),
  vocabulary_concept_id INTEGER NOT NULL
);

CREATE TABLE domain (
  domain_id         VARCHAR(20) PRIMARY KEY,
  domain_name       VARCHAR(255) NOT NULL,
  domain_concept_id INTEGER NOT NULL
);

CREATE TABLE concept_class (
  concept_class_id         VARCHAR(20) PRIMARY KEY,
  concept_class_name       VARCHAR(255) NOT NULL,
  concept_class_concept_id INTEGER NOT NULL
);

-- concept_id >= 2 000 000 000 is assigned here; published OMOP ids are kept as OMOP publishes them,
-- and no Athena id is ever invented for a LOINC or CVX row.
CREATE TABLE concept (
  concept_id       INTEGER PRIMARY KEY,
  concept_name     VARCHAR(255) NOT NULL,
  domain_id        VARCHAR(20) NOT NULL,
  vocabulary_id    VARCHAR(20) NOT NULL,
  concept_class_id VARCHAR(20) NOT NULL,
  standard_concept VARCHAR(1),
  concept_code     VARCHAR(50) NOT NULL,
  valid_start_date DATE NOT NULL,
  valid_end_date   DATE NOT NULL,
  invalid_reason   VARCHAR(1)
);

CREATE UNIQUE INDEX concept_vocab_code ON concept (vocabulary_id, concept_code);
CREATE INDEX concept_code_idx ON concept (concept_code);

CREATE TABLE source_to_concept_map (
  source_code             VARCHAR(50) NOT NULL,
  source_concept_id       INTEGER NOT NULL,
  source_vocabulary_id    VARCHAR(20) NOT NULL,
  source_code_description VARCHAR(255),
  target_concept_id       INTEGER NOT NULL,
  target_vocabulary_id    VARCHAR(20) NOT NULL,
  valid_start_date        DATE NOT NULL,
  valid_end_date          DATE NOT NULL,
  invalid_reason          VARCHAR(1),
  PRIMARY KEY (source_vocabulary_id, source_code, target_vocabulary_id)
);

CREATE TABLE relationship (
  relationship_id         VARCHAR(20) PRIMARY KEY,
  relationship_name       VARCHAR(255) NOT NULL,
  is_hierarchical         VARCHAR(1) NOT NULL,
  defines_ancestry        VARCHAR(1) NOT NULL,
  reverse_relationship_id VARCHAR(20) NOT NULL,
  relationship_concept_id INTEGER NOT NULL
);

CREATE TABLE concept_relationship (
  concept_id_1     INTEGER NOT NULL,
  concept_id_2     INTEGER NOT NULL,
  relationship_id  VARCHAR(20) NOT NULL,
  valid_start_date DATE NOT NULL,
  valid_end_date   DATE NOT NULL,
  invalid_reason   VARCHAR(1),
  PRIMARY KEY (concept_id_1, concept_id_2, relationship_id)
);

CREATE INDEX idx_concept_relationship_id_2 ON concept_relationship (concept_id_2);

CREATE TABLE concept_synonym (
  concept_id           INTEGER NOT NULL,
  concept_synonym_name VARCHAR(1000) NOT NULL,
  language_concept_id  INTEGER NOT NULL,
  PRIMARY KEY (concept_id, concept_synonym_name, language_concept_id)
);

CREATE TABLE concept_ancestor (
  ancestor_concept_id      INTEGER NOT NULL,
  descendant_concept_id    INTEGER NOT NULL,
  min_levels_of_separation INTEGER NOT NULL,
  max_levels_of_separation INTEGER NOT NULL,
  PRIMARY KEY (ancestor_concept_id, descendant_concept_id)
);

CREATE INDEX idx_concept_ancestor_descendant ON concept_ancestor (descendant_concept_id);

-- Which open pack is loaded, from where, and how many concepts it contributed.
CREATE TABLE vocabulary_pack (
  pack_id        VARCHAR(64) PRIMARY KEY,
  vocabulary_ids TEXT[] NOT NULL,
  source_uri     TEXT NOT NULL,
  source_version VARCHAR(64) NOT NULL,
  loaded_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  concept_count  INTEGER NOT NULL DEFAULT 0,
  notes          TEXT
);

GRANT SELECT ON vocabulary, domain, concept_class, concept, source_to_concept_map,
  relationship, concept_relationship, concept_synonym, concept_ancestor, vocabulary_pack
  TO kenelafia_app;

-- concept_id allocator for the open packs. The catalogue seed hashes into 2 000 000 000 ..
-- 2 099 999 999; a pack of ~100k codes takes sequential ids above it instead, where a hash would
-- lose codes to collisions.
CREATE SEQUENCE kenelafia_concept_id_seq
  AS integer
  INCREMENT BY 1
  MINVALUE 2100000000
  MAXVALUE 2147483647
  START WITH 2100000000
  NO CYCLE;

GRANT USAGE, SELECT ON SEQUENCE kenelafia_concept_id_seq TO kenelafia_app;

-- Curated crosswalk from a local or pack code to an OMOP row, with an explicit status. A row with
-- `site_id` NULL is shared reference data every facility reads; a non-null `site_id` overrides it
-- for one facility. The tenant role only reads: a facility that could write a global row would change
-- it for every facility, so curation runs as the owner (scripts/upsert-concept-mapping.mjs).
CREATE TABLE concept_mapping (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id              TEXT REFERENCES sites(id) ON DELETE CASCADE,
  source_system        TEXT NOT NULL,
  source_code          TEXT NOT NULL,
  source_display       TEXT,
  target_vocabulary_id VARCHAR(20) NOT NULL,
  target_concept_code  VARCHAR(50),
  target_concept_id    INTEGER,
  status               TEXT NOT NULL CHECK (status IN ('validated', 'proposed', 'todo')),
  author               TEXT,
  notes                TEXT,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE concept_mapping IS
  'Operator/terminologist crosswalk from a local or pack code to an OMOP vocabulary row; not synced PHI.';
COMMENT ON COLUMN concept_mapping.site_id IS
  'NULL = global mapping for all facilities; non-null = override for one site only.';
COMMENT ON COLUMN concept_mapping.target_concept_id IS
  'OMOP concept.concept_id when known; NULL or 0 when still unmapped (export uses concept_id 0).';

CREATE UNIQUE INDEX concept_mapping_global_uq ON concept_mapping (source_system, source_code, target_vocabulary_id)
  WHERE site_id IS NULL;
CREATE UNIQUE INDEX concept_mapping_site_uq ON concept_mapping (site_id, source_system, source_code, target_vocabulary_id)
  WHERE site_id IS NOT NULL;
CREATE INDEX idx_concept_mapping_status ON concept_mapping (status, updated_at DESC);
CREATE INDEX idx_concept_mapping_target ON concept_mapping (target_vocabulary_id, target_concept_code);

ALTER TABLE concept_mapping ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON concept_mapping
  FOR SELECT
  USING (site_id IS NULL OR site_id = current_setting('app.current_site', true));
GRANT SELECT ON concept_mapping TO kenelafia_app;


-- =============================================================================
-- Warehouse landing zone (ops_extract)
-- =============================================================================
-- A minimised, pseudonymous snapshot that dbt projects into each facility's `omop_<site>` schema
--. Rebuilt from `entities` by the extract (src/analytics/opsExtract.ts), and
-- forgotten when the care store purges. Reached by the owner and by the role the operator runs dbt
-- under; never by the tenant role, never by an analyst, who reads their site's analytic schema
-- through that site's reader role (analytics/omop/reader-role.sql).

CREATE SCHEMA ops_extract;

COMMENT ON SCHEMA ops_extract IS
  'Warehouse landing zone for the analytic OMOP schemas; not the care store.';

CREATE TABLE ops_extract.entities (
  site_id      TEXT NOT NULL,
  entity_type  TEXT NOT NULL,
  entity_id    UUID NOT NULL,
  person_key   TEXT NOT NULL,
  payload      JSONB NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, entity_type, entity_id)
);

-- A patient's erasure forgets all of that person's rows at once.
CREATE INDEX ops_extract_entities_person ON ops_extract.entities (site_id, person_key);

COMMENT ON TABLE ops_extract.entities IS
  'Per-site snapshot for dbt: allow-listed fields of the records of patients who permitted research, '
  'dates shifted per patient, the patient named by a keyed pseudonym. Personal data (pseudonymised), '
  'not anonymous. Rebuilt by the extract; rows leave when the care store purges them.';
COMMENT ON COLUMN ops_extract.entities.site_id IS
  'The facility; dbt builds one site at a time into omop_<site>.';
COMMENT ON COLUMN ops_extract.entities.entity_type IS
  'The care entity kind: Patient, Encounter, Admission, Observation, Condition, Prescription, '
  'Immunization, Procedure, Delivery or AllergyIntolerance. No other kind is copied.';
COMMENT ON COLUMN ops_extract.entities.entity_id IS
  'Care UUID of the source record: the key the purge trigger and the next extract match on. Never '
  'copied into an analytic schema.';
COMMENT ON COLUMN ops_extract.entities.person_key IS
  'PSN-… keyed HMAC pseudonym of the patient (OMOP_PSEUDONYM_SECRET); person_source_value downstream.';
COMMENT ON COLUMN ops_extract.entities.payload IS
  'Allow-listed fields only (apps/sync-api/src/analytics/extractProjection.ts): no name, identifier, '
  'free text or exact date.';
COMMENT ON COLUMN ops_extract.entities.extracted_at IS
  'When the extract that wrote this snapshot ran.';

-- The site's analytic schema name, the SQL twin of `scripts/lib/omop-schema-name.mjs` (the same
-- vectors test both). NULL when the name would not leave room for its reader role (`<schema>_reader`)
-- inside PostgreSQL's 63-byte identifiers: a longer name would be truncated, and two sites could then
-- share a schema.
CREATE FUNCTION ops_extract.omop_schema_name(p_site text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN length(derived.name) <= 56 THEN derived.name END
    FROM (SELECT 'omop_' || regexp_replace(lower(p_site), '[^a-z0-9_]', '_', 'g') AS name) AS derived
$$;

-- The functions below run as their owner (SECURITY DEFINER), because the tenant role that queues a
-- purge holds no grant on this schema, and nobody else may call them.

-- Remove one person from the site's analytic schema, every table that carries person_id included.
-- A schema that was never built is nothing to forget.
CREATE FUNCTION ops_extract.forget_person_in_omop(p_site text, p_person text)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  s text := ops_extract.omop_schema_name(p_site);
  t record;
BEGIN
  IF s IS NULL THEN
    RETURN;
  END IF;
  IF to_regclass(format('%I.%I', s, 'person')) IS NULL THEN
    RETURN;
  END IF;
  FOR t IN
    SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid
     WHERE n.nspname = s AND c.relkind IN ('r', 'p') AND c.relname <> 'person'
       AND a.attname = 'person_id' AND NOT a.attisdropped
  LOOP
    EXECUTE format(
      'DELETE FROM %I.%I WHERE person_id IN (SELECT person_id FROM %I.person WHERE person_source_value = $1)',
      s, t.relname, s)
      USING p_person;
  END LOOP;
  EXECUTE format('DELETE FROM %I.person WHERE person_source_value = $1', s) USING p_person;
END
$$;

-- Remove from the site's analytic schema every person the landing snapshot no longer holds: a
-- withdrawn consent, a deleted chart. Called by the extract at the end of its transaction.
CREATE FUNCTION ops_extract.forget_absent_persons(p_site text) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  s text := ops_extract.omop_schema_name(p_site);
  absent text := 'SELECT p.person_id FROM %I.person p WHERE NOT EXISTS ('
    || 'SELECT 1 FROM ops_extract.entities e WHERE e.site_id = $1 AND e.entity_type = ''Patient'' '
    || 'AND e.person_key = p.person_source_value)';
  t record;
  n integer;
BEGIN
  IF s IS NULL THEN
    RETURN 0;
  END IF;
  IF to_regclass(format('%I.%I', s, 'person')) IS NULL THEN
    RETURN 0;
  END IF;
  FOR t IN
    SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid
     WHERE n.nspname = s AND c.relkind IN ('r', 'p') AND c.relname <> 'person'
       AND a.attname = 'person_id' AND NOT a.attisdropped
  LOOP
    EXECUTE format('DELETE FROM %I.%I WHERE person_id IN (' || absent || ')', s, t.relname, s)
      USING p_site;
  END LOOP;
  EXECUTE format('DELETE FROM %I.person WHERE person_id IN (' || absent || ')', s, s) USING p_site;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- Every purge the care store queues for its workstations (retention sweep, subject erasure, the
-- erasure-ledger re-apply after a restore) forgets the landing row in the same transaction; a purged
-- Patient also takes the rest of that person's landing rows and their analytic rows.
CREATE FUNCTION ops_extract.forget_purged() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  forgotten text;
BEGIN
  DELETE FROM ops_extract.entities e
   WHERE e.site_id = NEW.site_id AND e.entity_type = NEW.entity_type AND e.entity_id = NEW.entity_id
  RETURNING e.person_key INTO forgotten;
  IF NEW.entity_type = 'Patient' AND forgotten IS NOT NULL THEN
    DELETE FROM ops_extract.entities WHERE site_id = NEW.site_id AND person_key = forgotten;
    PERFORM ops_extract.forget_person_in_omop(NEW.site_id, forgotten);
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER ops_extract_forget_purged
  AFTER INSERT ON entity_purges
  FOR EACH ROW EXECUTE FUNCTION ops_extract.forget_purged();

-- An offboarded facility's purge (src/sites/siteOffboardingPurge.ts) removes its landing rows, its
-- analytic schema and that schema's reader role. A role that still holds privileges elsewhere cannot
-- be dropped; the data is gone either way, so that case warns instead of failing the purge.
CREATE FUNCTION ops_extract.forget_site(p_site text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  s text := ops_extract.omop_schema_name(p_site);
  reader text := ops_extract.omop_schema_name(p_site) || '_reader';
BEGIN
  DELETE FROM ops_extract.entities WHERE site_id = p_site;
  IF s IS NULL THEN
    RETURN;
  END IF;
  EXECUTE format('DROP SCHEMA IF EXISTS %I CASCADE', s);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = reader) THEN
    BEGIN
      EXECUTE format('DROP OWNED BY %I', reader);
      EXECUTE format('DROP ROLE %I', reader);
    EXCEPTION WHEN dependent_objects_still_exist OR object_in_use THEN
      RAISE WARNING 'reader role % kept: it still holds privileges outside this database', reader;
    END;
  END IF;
END
$$;

REVOKE ALL ON FUNCTION ops_extract.forget_person_in_omop(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops_extract.forget_absent_persons(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops_extract.forget_purged() FROM PUBLIC;
REVOKE ALL ON FUNCTION ops_extract.forget_site(text) FROM PUBLIC;

-- ============================================================================
-- agenda index
-- ============================================================================

-- =============================================================================
-- The agenda index: who is busy when, readable without decrypting the site
-- =============================================================================
-- One row per Appointment and per PractitionerUnavailability the server holds, maintained in the
-- same transaction as the entity row (src/agenda/agendaIndex.ts, called from `saveEntity`). Free
-- slots, reminders and the patient's own appointments read it instead of decrypting every
-- appointment of the facility on every request. It carries times, ids and states only — no name,
-- no motive text, no note — and follows its entity row: purged with it, deleted with it.

CREATE TABLE agenda_index (
  site_id         TEXT NOT NULL,
  entity_type     TEXT NOT NULL,
  entity_id       UUID NOT NULL,
  -- Ids as the workstation wrote them: TEXT, so a malformed client value can never abort a push.
  practitioner_id TEXT,
  -- The patient, for an appointment; NULL for an unavailability.
  subject_id      TEXT,
  -- Normalised facility wall clock, `YYYY-MM-DDTHH:mm:ss`, half-open [start_wall, end_wall).
  start_wall      TEXT NOT NULL,
  end_wall        TEXT NOT NULL,
  -- Appointment status (`booked`, `checked-in`, …); NULL for an unavailability.
  status          TEXT,
  motive_id       TEXT,
  -- How the appointment was made: `desk`, `online` or `account`; NULL on rows older than the field.
  origin          TEXT,
  -- When the entity was first written, as the workstation stamped it.
  created_at      TIMESTAMPTZ,
  deleted         BOOLEAN NOT NULL,
  PRIMARY KEY (site_id, entity_type, entity_id),
  CONSTRAINT agenda_index_entity_type CHECK (entity_type IN ('Appointment', 'PractitionerUnavailability')),
  CONSTRAINT agenda_index_interval CHECK (start_wall < end_wall),
  FOREIGN KEY (site_id, entity_type, entity_id) REFERENCES entities (site_id, entity_type, id) ON DELETE CASCADE
);

CREATE INDEX agenda_index_practitioner_start ON agenda_index (site_id, practitioner_id, start_wall)
  WHERE NOT deleted;
CREATE INDEX agenda_index_subject ON agenda_index (site_id, subject_id)
  WHERE subject_id IS NOT NULL;
CREATE INDEX agenda_index_start ON agenda_index (site_id, start_wall)
  WHERE NOT deleted;

ALTER TABLE agenda_index ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON agenda_index
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON agenda_index TO kenelafia_app;

-- Set once the index holds every agenda row the site had before it existed (the first read builds
-- it, src/agenda/agendaIndex.ts); NULL means "not built yet", never "empty".
ALTER TABLE site_sync_state ADD COLUMN agenda_index_built_at TIMESTAMPTZ;

-- ============================================================================
-- facility key vault
-- ============================================================================

-- =============================================================================
-- The facility key vault: one data key per facility, reaching every workstation
-- =============================================================================
-- Each member's workstation keeps the facility's data key wrapped under that member's password. A
-- workstation a member signs in to for the first time fetches the wraps here instead of minting a
-- key of its own; without it, two workstations of one facility sealed with two keys and
-- could not read each other's records. The wraps are opaque to the server: it never holds a
-- password-derived key. `version` serialises concurrent publications (compare-and-set).

CREATE TABLE facility_key_vaults (
  site_id    TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  vault      JSONB NOT NULL,
  version    INTEGER NOT NULL CHECK (version >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID
);

ALTER TABLE facility_key_vaults ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON facility_key_vaults
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON facility_key_vaults TO kenelafia_app;

-- ============================================================================
-- booking v2
-- ============================================================================

-- =============================================================================
-- Online booking v2: a booking names its visit motive
-- =============================================================================
-- The public page books a motive, not a fixed half hour: the desk receives which motive, whether the
-- patient says the facility already knows them, and whether they asked for text reminders.
-- `phone_hash` is a keyed digest of the normalised phone number (never the number): it counts the
-- bookings one number holds before a desk has attached any of them. Rows written before this
-- migration carry none of these and read as a booking without a motive.

ALTER TABLE online_bookings
  ADD COLUMN motive_id         UUID,
  ADD COLUMN phone_hash        TEXT,
  ADD COLUMN returning_patient BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN sms_reminders     BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX online_bookings_pending_phone ON online_bookings (site_id, phone_hash)
  WHERE status IN ('booked', 'claimed');

-- An offboarded facility's bookings leave with it (src/sites/siteOffboardingPurge.ts); the purge
-- runs under the tenant role, which could read and change them but not delete them.
GRANT DELETE ON online_bookings TO kenelafia_app;

-- ============================================================================
-- patient actions
-- ============================================================================

-- =============================================================================
-- A patient changes their own appointment: manage links and patient actions
-- =============================================================================
-- A booking hands the patient a link (`/r/<token>`) to see, cancel or move that one appointment.
-- The token is looked up before any facility is known, so the link table is control plane, like
-- `devices`: it stores the token's SHA-256, never the token, and names the booking it opens.

CREATE TABLE manage_links (
  token_hash TEXT PRIMARY KEY,
  site_id    TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  booking_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX manage_links_booking ON manage_links (site_id, booking_id);
CREATE INDEX manage_links_expiry ON manage_links (expires_at);

-- The server cannot write a sealed appointment. A change to one a desk already holds waits here
-- until a workstation applies it (pending → claimed → applied | rejected). While it is open, the
-- old time is free and a move's new time is held, so nobody else books either meanwhile.
CREATE TABLE patient_actions (
  id              UUID PRIMARY KEY,
  site_id         TEXT NOT NULL REFERENCES sites(id),
  booking_id      UUID NOT NULL,
  appointment_id  UUID NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('cancel', 'move')),
  new_start       TEXT,
  new_end         TEXT,
  practitioner_id UUID,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'claimed', 'applied', 'rejected')),
  claimed_by      TEXT,
  claimed_until   TIMESTAMPTZ,
  rejection       TEXT CHECK (rejection IN ('not_found', 'not_booked', 'unavailable')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at      TIMESTAMPTZ,
  CONSTRAINT patient_actions_move_target CHECK (
    (kind = 'move') = (new_start IS NOT NULL AND new_end IS NOT NULL AND practitioner_id IS NOT NULL)
  )
);
-- One open change per appointment: a second waits for the desk to decide the first.
CREATE UNIQUE INDEX patient_actions_open ON patient_actions (site_id, appointment_id)
  WHERE status IN ('pending', 'claimed');

ALTER TABLE patient_actions ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON patient_actions
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON patient_actions TO kenelafia_app;

-- ============================================================================
-- sms
-- ============================================================================

-- =============================================================================
-- Text messages to patients: confirmation and reminders
-- =============================================================================
-- One row per message the server plans: a booking's confirmation, a reminder per lead before a
-- visit, an administrator's test. `dedupe_key` makes planning idempotent — a reminder is planned
-- once per visit, lead and time; a visit moved to another time gets new keys, and its old reminders
-- are dropped at sending time because the visit no longer starts when they say. The number is
-- encrypted (`to_enc`), a keyed digest of it (`phone_hash`) matches an opt-out; the text is not
-- kept: it is rendered when the message leaves, from the facility's own template.

CREATE TABLE sms_messages (
  id                UUID PRIMARY KEY,
  site_id           TEXT NOT NULL REFERENCES sites(id),
  kind              TEXT NOT NULL CHECK (kind IN ('confirmation', 'reminder', 'test')),
  dedupe_key        TEXT NOT NULL,
  booking_id        UUID,
  appointment_id    UUID,
  -- The visit's wall-clock start when the message was planned.
  appointment_start TEXT,
  practitioner_id   UUID,
  planned_for       TIMESTAMPTZ NOT NULL,
  status            TEXT NOT NULL DEFAULT 'planned'
                    CHECK (status IN ('planned', 'sending', 'sent', 'delivered', 'failed', 'cancelled', 'suppressed')),
  suppression       TEXT CHECK (suppression IN ('opted_out', 'no_credit', 'changed', 'disabled')),
  to_enc            TEXT NOT NULL,
  phone_hash        TEXT NOT NULL,
  segments          INTEGER NOT NULL DEFAULT 0,
  attempts          INTEGER NOT NULL DEFAULT 0,
  next_attempt_at   TIMESTAMPTZ,
  provider_id       TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at           TIMESTAMPTZ,
  delivered_at      TIMESTAMPTZ,
  CONSTRAINT sms_messages_dedupe UNIQUE (site_id, dedupe_key)
);
CREATE INDEX sms_messages_due ON sms_messages (site_id, planned_for) WHERE status = 'planned';
CREATE INDEX sms_messages_journal ON sms_messages (site_id, created_at DESC);

ALTER TABLE sms_messages ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sms_messages
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON sms_messages TO kenelafia_app;

-- The facility's message credit, as a journal: a grant by the operator, a debit per message sent,
-- a refund when the gateway refused it. The balance is the sum; rows are never rewritten.
CREATE TABLE sms_credit_ledger (
  id         BIGSERIAL PRIMARY KEY,
  site_id    TEXT NOT NULL REFERENCES sites(id),
  delta      INTEGER NOT NULL,
  reason     TEXT NOT NULL CHECK (reason IN ('grant', 'send', 'refund')),
  message_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX sms_credit_ledger_site ON sms_credit_ledger (site_id);

ALTER TABLE sms_credit_ledger ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sms_credit_ledger
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
-- DELETE only for the offboarding purge; the application never rewrites a ledger row.
GRANT SELECT, INSERT, DELETE ON sms_credit_ledger TO kenelafia_app;
GRANT USAGE ON SEQUENCE sms_credit_ledger_id_seq TO kenelafia_app;

-- A number that asked for no more messages from this facility (its keyed digest, never the number).
CREATE TABLE phone_rules (
  site_id    TEXT NOT NULL REFERENCES sites(id),
  phone_hash TEXT NOT NULL,
  rule       TEXT NOT NULL CHECK (rule IN ('opt_out')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, phone_hash, rule)
);

ALTER TABLE phone_rules ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON phone_rules
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT, DELETE ON phone_rules TO kenelafia_app;

-- A message carries the patient's manage link, so the booking keeps the link's token,
-- encrypted under the payload keyring like the identity beside it. `manage_links` keeps only the
-- digest that finds the booking.
ALTER TABLE online_bookings ADD COLUMN manage_token_enc TEXT;

-- ============================================================================
-- account appointments
-- ============================================================================

-- =============================================================================
-- A person's appointments in their account
-- =============================================================================
-- A booking made while signed in to the account belongs to that person. The account lists its
-- appointments before any facility is chosen, so the link between the person and the booking is
-- control plane, like `patient_links`: the booking itself stays a tenant row.

CREATE TABLE person_bookings (
  person_id  UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  site_id    TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  booking_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, booking_id)
);
CREATE INDEX person_bookings_person ON person_bookings (person_id);

-- ============================================================================
-- booking blocks
-- ============================================================================

-- =============================================================================
-- A number the desk barred from online booking after repeated no-shows
-- =============================================================================
-- Same table as the text-message opt-out: a keyed digest of the number, never the number.

ALTER TABLE phone_rules DROP CONSTRAINT phone_rules_rule_check;
ALTER TABLE phone_rules ADD CONSTRAINT phone_rules_rule_check CHECK (rule IN ('opt_out', 'booking_block'));

-- ============================================================================
-- earlier offers
-- ============================================================================

-- =============================================================================
-- An earlier free time, texted to a patient who asked to hear of one
-- =============================================================================
-- The patient asks from their appointment's link; the request lives on the booking the link opens,
-- with the earliest time the patient already knew of — free when they asked, then the last one
-- offered — so only a time earlier than that, one that freed up, is offered. An offer is a text
-- message like any other: planned once per booking and time, and dropped at sending time if the
-- appointment no longer starts when it did.

ALTER TABLE online_bookings
  ADD COLUMN earlier_wanted_at    TIMESTAMPTZ,
  ADD COLUMN earlier_offered_start TEXT,
  ADD COLUMN earlier_offered_at   TIMESTAMPTZ;
CREATE INDEX online_bookings_earlier ON online_bookings (site_id, earlier_wanted_at)
  WHERE earlier_wanted_at IS NOT NULL;

ALTER TABLE sms_messages DROP CONSTRAINT sms_messages_kind_check;
ALTER TABLE sms_messages ADD CONSTRAINT sms_messages_kind_check
  CHECK (kind IN ('confirmation', 'reminder', 'offer', 'test'));
-- The earlier time an offer names.
ALTER TABLE sms_messages ADD COLUMN offer_start TEXT;

-- ============================================================================
-- sms recalls
-- ============================================================================

-- =============================================================================
-- A recall texted to a patient due for a follow-up, sent by the desk
-- =============================================================================
-- The workstation knows who is due — antenatal care, a child's vaccines — and asks the server to
-- text them; the server checks consent, number and opt-out. A recall names the patient it is for,
-- so a second one within the week is refused, and nothing else ties it to an appointment.

ALTER TABLE sms_messages DROP CONSTRAINT sms_messages_kind_check;
ALTER TABLE sms_messages ADD CONSTRAINT sms_messages_kind_check
  CHECK (kind IN ('confirmation', 'reminder', 'offer', 'recall', 'test'));
-- The chart a recall was sent for (a patient id, never a name).
ALTER TABLE sms_messages ADD COLUMN subject_id TEXT;
CREATE INDEX sms_messages_recall ON sms_messages (site_id, subject_id, created_at)
  WHERE kind = 'recall';

-- ============================================================================
-- account profiles
-- ============================================================================

-- =============================================================================
-- The people an account books for
-- =============================================================================
-- The holder's own booking details and the relatives they book for — a child, a parent. Control
-- plane, like `person_bookings`: the account reads them before any facility is chosen. The names,
-- birth date and number are one field envelope under the account plane's key, re-encrypted by the
-- key rotation's account walk. A profile opens no chart.

CREATE TABLE person_profiles (
  id           UUID PRIMARY KEY,
  person_id    UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  relationship TEXT NOT NULL CHECK (relationship IN ('self', 'child', 'parent', 'partner', 'other')),
  identity_enc TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX person_profiles_person ON person_profiles (person_id, created_at);
-- One holder per account.
CREATE UNIQUE INDEX person_profiles_one_self ON person_profiles (person_id) WHERE relationship = 'self';

-- Which of the account's people a booking made signed in is for. A profile removed later leaves
-- the booking in the account, under no name.
ALTER TABLE person_bookings
  ADD COLUMN profile_id UUID REFERENCES person_profiles(id) ON DELETE SET NULL;

-- ============================================================================
-- commercial
-- ============================================================================

-- =============================================================================
-- Offers, customer contracts and demo requests
-- =============================================================================
-- The operator sells the product by contract: no card payment, no metering, nothing that
-- refuses a facility's work. These tables hold what the operator publishes and records, and what
-- prospects send from the public professional page. None of them holds patient data.

-- The offers. Operator data: the public page lists the active ones, the console edits them. A local
-- demo seeds three examples; production seeds nothing, prices being the operator's decision. Prices
-- are whole minor units of `currency` as ISO 4217 defines them (XOF has none).
CREATE TABLE plans (
  id                TEXT PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  name              TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  tagline           TEXT NOT NULL DEFAULT '' CHECK (length(tagline) <= 200),
  currency          TEXT NOT NULL DEFAULT 'XOF' CHECK (currency ~ '^[A-Z]{3}$'),
  monthly_price     INTEGER NOT NULL CHECK (monthly_price >= 0),
  yearly_price      INTEGER CHECK (yearly_price >= 0),
  -- NULL = no limit. Shown against the facility's clinician accounts, never enforced.
  max_practitioners INTEGER CHECK (max_practitioners >= 1),
  sms_per_month     INTEGER NOT NULL DEFAULT 0 CHECK (sms_per_month >= 0),
  -- Optional modules included; the API accepts only sellable module ids.
  modules           TEXT[] NOT NULL DEFAULT '{}',
  highlighted       BOOLEAN NOT NULL DEFAULT false,
  sort_order        INTEGER NOT NULL DEFAULT 0,
  active            BOOLEAN NOT NULL DEFAULT true,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A customer's contract lives on its facility's row, like its configuration: the offer,
-- the trial's and the payment's last days, and whom the operator invoices. The tenant role already
-- reads `sites` (SELECT, 001_schema.sql) and writes none of it; only the operator sets these.
-- A plan a facility holds cannot be deleted (no ON DELETE): it is deactivated instead.
ALTER TABLE sites
  ADD COLUMN plan_id       TEXT REFERENCES plans (id),
  ADD COLUMN trial_ends_on DATE,
  ADD COLUMN paid_until    DATE,
  ADD COLUMN billing_name  TEXT NOT NULL DEFAULT '' CHECK (length(billing_name) <= 120),
  ADD COLUMN billing_phone TEXT NOT NULL DEFAULT '' CHECK (length(billing_phone) <= 20),
  ADD COLUMN billing_email TEXT NOT NULL DEFAULT '' CHECK (length(billing_email) <= 254);
CREATE INDEX idx_sites_plan ON sites (plan_id) WHERE plan_id IS NOT NULL;

-- Demo requests from the public professional page. Control plane: a request arrives before any
-- facility exists, and only the operator reads it (RLS_ALLOWLIST, tenantIsolation.test.ts); the
-- tenant role holds no privilege on it. A prospect's business contact is personal data:
-- `sales-lead-purge` deletes a converted or declined request 180 days after its last change, and
-- an open one a year after.
CREATE TABLE sales_leads (
  id                 UUID PRIMARY KEY,
  facility_name      TEXT NOT NULL CHECK (length(facility_name) BETWEEN 1 AND 120),
  contact_name       TEXT NOT NULL CHECK (length(contact_name) BETWEEN 1 AND 120),
  phone              TEXT NOT NULL CHECK (length(phone) BETWEEN 1 AND 20),
  email              TEXT NOT NULL DEFAULT '' CHECK (length(email) <= 254),
  city               TEXT NOT NULL CHECK (length(city) BETWEEN 1 AND 80),
  country            TEXT NOT NULL DEFAULT '' CHECK (length(country) <= 80),
  practitioner_count INTEGER CHECK (practitioner_count >= 1),
  -- The offer the prospect looked at, kept as text: a plan deleted later leaves the request whole.
  plan_id            TEXT,
  message            TEXT NOT NULL DEFAULT '' CHECK (length(message) <= 1000),
  status             TEXT NOT NULL DEFAULT 'new'
                     CHECK (status IN ('new', 'contacted', 'converted', 'declined')),
  -- The facility created from it. A reference, not tenancy: the row stays the operator's.
  site_id            TEXT REFERENCES sites (id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_sales_leads_status ON sales_leads (status, created_at DESC);
CREATE INDEX idx_sales_leads_site ON sales_leads (site_id) WHERE site_id IS NOT NULL;
