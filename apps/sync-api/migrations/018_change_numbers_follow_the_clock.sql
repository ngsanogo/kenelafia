-- A change number is never given twice, even by a server restored from a backup (ADR 0020).
--
-- A restored facility starts again from the last number its backup held. The next changes took the
-- numbers it had already given before the loss, and a workstation that had read past them asked
-- for what came after its cursor: it never received those changes, and kept values the server no
-- longer held. A number is now at least the server's clock in milliseconds. A restore takes minutes,
-- and every number given before it is below the clock by then.
--
-- Numbers still follow the order of the commits: each is taken under the lock on the facility's
-- row and is above the last one. Two changes in one millisecond take the next numbers, a little
-- ahead of the clock. Existing numbers stay as they are; the first new one jumps to the clock.

CREATE OR REPLACE FUNCTION number_entity_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  clock_ms bigint := floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint;
BEGIN
  INSERT INTO site_sync_state (site_id, last_change_seq) VALUES (NEW.site_id, clock_ms)
  ON CONFLICT (site_id) DO UPDATE
    SET last_change_seq = GREATEST(site_sync_state.last_change_seq + 1, clock_ms)
  RETURNING last_change_seq INTO NEW.change_seq;
  RETURN NEW;
END
$$;

COMMENT ON COLUMN site_sync_state.last_change_seq IS
  'The last number given to a change of this facility: above the one before, and at least the server clock in milliseconds. Its row lock also makes the facility''s pushes run one at a time.';
