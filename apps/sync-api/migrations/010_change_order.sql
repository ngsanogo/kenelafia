-- The order in which the server accepted the changes of a facility (ADR 0006).
--
-- A workstation used to ask for what is newer than the last `updated_at_hlc` it received. That is
-- the author's clock at the time of writing: a change sent late carries an older stamp than what
-- the other workstations already hold, and never reached them. Each accepted change now takes the
-- facility's next number, and a workstation asks for what comes after the last number it received.
--
-- The number is taken under a lock on the facility's `site_sync_state` row, held until the
-- transaction ends: numbers follow the order of the commits, so nothing can still appear below a
-- number someone has already read.

ALTER TABLE site_sync_state ADD COLUMN last_change_seq BIGINT NOT NULL DEFAULT 0;
ALTER TABLE entities ADD COLUMN change_seq BIGINT;

-- Existing records keep the order they were served in.
UPDATE entities e
   SET change_seq = o.n
  FROM (
    SELECT site_id, entity_type, id,
           row_number() OVER (PARTITION BY site_id ORDER BY updated_at_hlc, entity_type, id) AS n
      FROM entities
  ) o
 WHERE e.site_id = o.site_id AND e.entity_type = o.entity_type AND e.id = o.id;

INSERT INTO site_sync_state (site_id, last_change_seq)
SELECT site_id, MAX(change_seq) FROM entities GROUP BY site_id
ON CONFLICT (site_id) DO UPDATE SET last_change_seq = EXCLUDED.last_change_seq;

ALTER TABLE entities ALTER COLUMN change_seq SET NOT NULL;

-- On INSERT only, upserts included (their number is in EXCLUDED): a purge or a re-encryption
-- updates the row in place and must not send it again. Every writer gets a number, or fails.
CREATE FUNCTION number_entity_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO site_sync_state (site_id, last_change_seq) VALUES (NEW.site_id, 1)
  ON CONFLICT (site_id) DO UPDATE SET last_change_seq = site_sync_state.last_change_seq + 1
  RETURNING last_change_seq INTO NEW.change_seq;
  RETURN NEW;
END
$$;

CREATE TRIGGER entities_number_change
  BEFORE INSERT ON entities
  FOR EACH ROW EXECUTE FUNCTION number_entity_change();

CREATE UNIQUE INDEX idx_entities_site_seq ON entities (site_id, change_seq);
CREATE INDEX idx_entities_site_type_seq ON entities (site_id, entity_type, change_seq);

COMMENT ON COLUMN entities.change_seq IS
  'The facility''s number for the last accepted change of this record. Pull cursor; not the merge order, which is updated_at_hlc.';
COMMENT ON COLUMN site_sync_state.last_change_seq IS
  'The last number given to a change of this facility. Its row lock also makes the facility''s pushes run one at a time.';
