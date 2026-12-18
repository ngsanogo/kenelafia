-- The analytic warehouse leaves the product (ADR 0019). What dbt built here goes first: each
-- facility's `omop_<site>` schema and its reader role, through the function the offboarding purge
-- used. A pseudonymised copy left behind would have nothing to erase it any more. Then the landing
-- zone, its functions and the trigger that kept it in step with a purge.

DO $$
DECLARE
  site text;
BEGIN
  FOR site IN
    SELECT id FROM sites
    UNION
    SELECT DISTINCT site_id FROM ops_extract.entities
  LOOP
    PERFORM ops_extract.forget_site(site);
  END LOOP;
END
$$;

DROP TRIGGER ops_extract_forget_purged ON entity_purges;

DROP SCHEMA ops_extract CASCADE;
