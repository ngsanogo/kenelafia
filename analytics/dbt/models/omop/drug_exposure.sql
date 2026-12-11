-- Prescription lines (active/completed) and completed immunizations → drug_exposure. Local
-- catalogue codes leave as DRUG|<code> / VACCINE|<code>; standard concepts come from a curated
-- row or the product crosswalk, never a same-spelled code from another system.
with rx as (
  select
    e.entity_id,
    e.person_key,
    e.payload,
    line.ordinality,
    line.value as line
  from {{ ref('stg_ops__entities') }} e
  cross join lateral jsonb_array_elements(coalesce(e.payload -> 'lines', '[]'::jsonb))
    with ordinality as line(value, ordinality)
  where e.entity_type = 'Prescription'
),
exposures as (
  select
    rx.entity_id,
    rx.ordinality,
    rx.person_key,
    rx.line ->> 'code' as code,
    'DRUG|' || (rx.line ->> 'code') as source_value,
    (rx.payload ->> 'prescribedDate')::date as start_date,
    case
      when (rx.line ->> 'durationDays') ~ '^\d+$'
        then (rx.payload ->> 'prescribedDate')::date + (rx.line ->> 'durationDays')::int
      else (rx.payload ->> 'prescribedDate')::date
    end as end_date,
    32838 as drug_type_concept_id, -- EHR prescription
    nullif(rx.line ->> 'quantity', '')::float8 as quantity,
    case when (rx.line ->> 'durationDays') ~ '^\d+$' then (rx.line ->> 'durationDays')::int end
      as days_supply,
    null::varchar as lot_number,
    rx.line ->> 'route' as route_source_value,
    nullif(rx.payload ->> 'encounterId', '')::uuid as encounter_uuid
  from rx
  where nullif(rx.line ->> 'code', '') is not null

  union all

  select
    e.entity_id,
    1,
    e.person_key,
    e.payload ->> 'vaccineCode',
    'VACCINE|' || (e.payload ->> 'vaccineCode'),
    (e.payload ->> 'administeredDate')::date,
    (e.payload ->> 'administeredDate')::date,
    32869, -- EHR administration record
    coalesce(nullif(e.payload ->> 'doseNumber', '')::float8, 1),
    null::int,
    e.payload ->> 'lotNumber',
    e.payload ->> 'route',
    nullif(e.payload ->> 'encounterId', '')::uuid
  from {{ ref('stg_ops__entities') }} e
  where e.entity_type = 'Immunization'
)
select
  row_number() over (order by x.entity_id, x.ordinality) as drug_exposure_id,
  p.person_id,
  {{ omop_concept_id('x.code', local_systems(), omop_targets('drug')) }} as drug_concept_id,
  x.start_date as drug_exposure_start_date,
  null::timestamp as drug_exposure_start_datetime,
  x.end_date as drug_exposure_end_date,
  null::timestamp as drug_exposure_end_datetime,
  null::date as verbatim_end_date,
  x.drug_type_concept_id,
  null::varchar as stop_reason,
  null::int as refills,
  x.quantity,
  x.days_supply,
  null::text as sig,
  0 as route_concept_id,
  x.lot_number,
  null::int as provider_id,
  v.visit_occurrence_id,
  null::int as visit_detail_id,
  x.source_value as drug_source_value,
  0 as drug_source_concept_id,
  x.route_source_value,
  null::varchar as dose_unit_source_value
from exposures x
inner join {{ ref('stg_ops__patient') }} p on p.person_source_value = x.person_key
left join {{ ref('stg_ops__visit') }} v on v.source_uuid = x.encounter_uuid
where x.start_date is not null
