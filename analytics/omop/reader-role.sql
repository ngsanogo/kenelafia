-- One site's reader role: SELECT on that site's analytic schema and the facility's open
-- vocabulary tables only — no other site's schema, no landing row, no care table.
-- Applied by apply-ddl.sh with -v schema=omop_<site> -v reader=omop_<site>_reader. An analyst's
-- login is given it by the operator: GRANT "omop_<site>_reader" TO <login>;
SELECT format('CREATE ROLE %I NOLOGIN', :'reader')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'reader')
\gexec
SELECT format('GRANT USAGE ON SCHEMA %I TO %I', :'schema', :'reader')
\gexec
SELECT format('GRANT SELECT ON ALL TABLES IN SCHEMA %I TO %I', :'schema', :'reader')
\gexec
-- Tables dbt rebuilds are re-granted by dbt (`+grants` in dbt_project.yml); this covers DDL
-- tables dbt never touches.
SELECT format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT ON TABLES TO %I', :'schema', :'reader')
\gexec
-- Open vocabulary in public: reference rows, no patient. Curated crosswalk (concept_mapping)
-- is not part of it.
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'reader')
\gexec
SELECT format('GRANT SELECT ON public.%I TO %I', t, :'reader')
  FROM unnest(array[
    'vocabulary', 'domain', 'concept_class', 'concept', 'source_to_concept_map',
    'relationship', 'concept_relationship', 'concept_synonym', 'concept_ancestor'
  ]) AS t
 WHERE to_regclass(format('public.%I', t)) IS NOT NULL
\gexec
