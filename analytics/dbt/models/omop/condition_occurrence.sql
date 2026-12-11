-- Curated problems with an ICD-10 code. The extract withholds the code until clinical content is
-- approved (disclosure barrier in apps/sync-api/src/omop/projectEntities.ts), so this table stays
-- empty until then — empty, not a guessed diagnosis.
select
  row_number() over (order by e.entity_id) as condition_occurrence_id,
  p.person_id,
  {{ omop_concept_id("e.payload ->> 'icd10'", icd10_systems(), omop_targets('condition')) }}
    as condition_concept_id,
  coalesce((e.payload ->> 'onsetDate')::date, (e.payload ->> 'recordedDate')::date)
    as condition_start_date,
  null::timestamp as condition_start_datetime,
  (e.payload ->> 'abatementDate')::date as condition_end_date,
  null::timestamp as condition_end_datetime,
  32817 as condition_type_concept_id,
  null::varchar as condition_status_source_value,
  0 as condition_status_concept_id,
  null::varchar as stop_reason,
  null::int as provider_id,
  v.visit_occurrence_id,
  null::int as visit_detail_id,
  e.payload ->> 'icd10' as condition_source_value,
  0 as condition_source_concept_id
from {{ ref('stg_ops__entities') }} e
inner join {{ ref('stg_ops__patient') }} p on p.person_source_value = e.person_key
left join {{ ref('stg_ops__visit') }} v
  on v.source_uuid = nullif(e.payload ->> 'encounterId', '')::uuid
where e.entity_type = 'Condition'
  and nullif(e.payload ->> 'icd10', '') is not null
  and coalesce(e.payload ->> 'onsetDate', e.payload ->> 'recordedDate') is not null
