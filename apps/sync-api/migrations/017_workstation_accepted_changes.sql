-- How many changes the facility accepted from each workstation (ADR 0020). After a restore, the
-- facility's count can climb back above what a workstation saw before that workstation looks: a
-- colleague's pushes refill it. This count moves only with the workstation's own pushes, so it shows
-- that workstation that the server lost what it had sent. A push bumps it in the transaction that
-- records the changes; it starts at zero, and a workstation takes its first reading as its mark.

ALTER TABLE devices ADD COLUMN accepted_changes BIGINT NOT NULL DEFAULT 0;

COMMENT ON COLUMN devices.accepted_changes IS
  'Changes from this workstation the facility recorded a lasting verdict for (sync_received rows). Never decreases except by a restore.';

GRANT SELECT (accepted_changes), UPDATE (accepted_changes) ON devices TO kenelafia_app;
