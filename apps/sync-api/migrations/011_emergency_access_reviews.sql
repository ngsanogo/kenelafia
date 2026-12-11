-- The review of an emergency access (a break-glass, or a prescription that overrode a safety
-- barrier): one decision per journal row, by someone other than the person who acted (ADR 0009).
-- Until now the review was a procedure only, and nothing recorded that it had been done.
--
-- Append-only, like the journal it reviews: a decision is never changed. The journal row itself
-- stays untouched (`access_audit` has no UPDATE grant but the re-encryption of `reason`), so the
-- decision lives beside it, keyed by the row's id. No foreign key: retention may reap the old end of
-- the journal, and the decision then stays as the trace that it was reviewed.

CREATE TABLE emergency_access_reviews (
  site_id     TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  audit_id    UUID NOT NULL,
  decision    TEXT NOT NULL CHECK (decision IN ('justified', 'escalated')),
  reviewed_by UUID NOT NULL,
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, audit_id)
);

CREATE INDEX idx_emergency_access_reviews_site_at
  ON emergency_access_reviews (site_id, reviewed_at DESC);

-- What waits for a review is read from the journal: its emergency rows, newest or oldest first.
CREATE INDEX idx_access_audit_emergency
  ON access_audit (site_id, at DESC)
  WHERE emergency;

ALTER TABLE emergency_access_reviews ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON emergency_access_reviews
  USING (site_id = current_setting('app.current_site', true))
  WITH CHECK (site_id = current_setting('app.current_site', true));
GRANT SELECT, INSERT ON emergency_access_reviews TO kenelafia_app;

COMMENT ON TABLE emergency_access_reviews IS
  'One decision per emergency row of access_audit: justified, or escalated for an inquiry. Append-only.';
COMMENT ON COLUMN emergency_access_reviews.reviewed_by IS
  'The person the server proved. Never the author of the reviewed row.';
