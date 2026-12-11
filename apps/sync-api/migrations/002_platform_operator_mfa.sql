-- Platform operator TOTP (cross-tenant plane). Same field-envelope pattern as persons /
-- facility_users; crypto site id is the synthetic string `platform` (see platform/mfa.ts).

ALTER TABLE platform_operators
  ADD COLUMN IF NOT EXISTS totp_secret_enc TEXT,
  ADD COLUMN IF NOT EXISTS totp_enrolled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS totp_last_counter BIGINT,
  ADD COLUMN IF NOT EXISTS totp_pending_secret_enc TEXT,
  ADD COLUMN IF NOT EXISTS totp_pending_at TIMESTAMPTZ;

-- Second-factor tickets for the operator door. No site_id: the platform is not a tenant.
CREATE TABLE IF NOT EXISTS platform_operator_mfa_challenges (
  ticket_hash        TEXT PRIMARY KEY,
  operator_id        UUID NOT NULL REFERENCES platform_operators(id) ON DELETE CASCADE,
  purpose            TEXT NOT NULL CHECK (purpose IN ('verify', 'enroll')),
  pending_secret_enc TEXT,
  attempts           INTEGER NOT NULL DEFAULT 0,
  expires_at         TIMESTAMPTZ NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_platform_operator_mfa_challenges_expiry
  ON platform_operator_mfa_challenges (expires_at);
CREATE INDEX IF NOT EXISTS idx_platform_operator_mfa_challenges_operator
  ON platform_operator_mfa_challenges (operator_id);
