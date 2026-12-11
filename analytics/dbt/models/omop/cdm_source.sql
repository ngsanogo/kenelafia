select
  'Kenelafia facility analytic extract' as cdm_source_name,
  'KLF' as cdm_source_abbreviation,
  'Kenelafia' as cdm_holder,
  'Pseudonymised, date-shifted OMOP CDM of the patients who permitted research, built by dbt '
    || 'from ops_extract. Care data is not stored as OMOP.'
    as source_description,
  'site:' || '{{ var("site_id") }}' as source_documentation_reference,
  'analytics/dbt@{{ var("etl_version") }}' as cdm_etl_reference,
  current_date as source_release_date,
  current_date as cdm_release_date,
  '{{ var("cdm_version") }}' as cdm_version,
  0 as cdm_version_concept_id,
  coalesce(
    (select max(vocabulary_version) from {{ source('vocabulary', 'vocabulary') }}),
    'unknown'
  ) as vocabulary_version
