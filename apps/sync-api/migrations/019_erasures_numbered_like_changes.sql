-- The erasure feed is numbered like the changes (ADR 0021).
--
-- `entity_purges.seq` came from one sequence for every facility, taken before the commit. Two
-- erasures of one facility in flight together could commit out of order: a workstation that read
-- the later number moved its cursor past the earlier one, committed after, and never deleted that
-- record. A restore set the sequence back, and the next erasures took numbers the workstations had
-- already read past. A purge now takes its facility's next number from the counter the changes
-- use: under the facility's lock until the commit (ADR 0006), and at least the server clock in
-- milliseconds (ADR 0020). Numbers already given stay; the next ones are above them.
--
-- A number given explicitly is kept: only the tests give one.

ALTER TABLE entity_purges ALTER COLUMN seq DROP DEFAULT;
DROP SEQUENCE entity_purges_seq_seq;

-- Numbers are now the facility's own: two facilities can hold the same one.
ALTER TABLE entity_purges DROP CONSTRAINT entity_purges_pkey;
ALTER TABLE entity_purges ADD PRIMARY KEY (site_id, seq);
DROP INDEX idx_entity_purges_site_seq;

CREATE FUNCTION number_entity_purge() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  clock_ms bigint := floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint;
BEGIN
  IF NEW.seq IS NOT NULL THEN
    RETURN NEW;
  END IF;
  INSERT INTO site_sync_state (site_id, last_change_seq) VALUES (NEW.site_id, clock_ms)
  ON CONFLICT (site_id) DO UPDATE
    SET last_change_seq = GREATEST(site_sync_state.last_change_seq + 1, clock_ms)
  RETURNING last_change_seq INTO NEW.seq;
  RETURN NEW;
END
$$;

CREATE TRIGGER entity_purges_number
  BEFORE INSERT ON entity_purges
  FOR EACH ROW EXECUTE FUNCTION number_entity_purge();

COMMENT ON COLUMN entity_purges.seq IS
  'The facility''s number for this erasure, from site_sync_state.last_change_seq: given under the facility''s lock, at least the server clock in milliseconds. A workstation''s purge cursor.';

COMMENT ON COLUMN site_sync_state.last_change_seq IS
  'The last number given to a change or an erasure of this facility: above the one before, and at least the server clock in milliseconds. Its row lock also makes the facility''s pushes and erasures run one at a time.';
