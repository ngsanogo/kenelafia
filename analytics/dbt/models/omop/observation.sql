-- Boolean and coded observations (one row per coded answer) + allergies as ALLERGY|<code>.
with answers as (
  select e.entity_id, e.person_key, e.payload, a.value_text, a.ordinality
  from {{ ref('stg_ops__entities') }} e
  cross join lateral (
    select e.payload ->> 'value' as value_text, 1::bigint as ordinality
     where jsonb_typeof(e.payload -> 'value') = 'boolean'
    union all
    select x.value_text, x.ordinality
      from jsonb_array_elements_text(
        case when jsonb_typeof(e.payload -> 'value') = 'array' then e.payload -> 'value' else '[]'::jsonb end
      ) with ordinality as x(value_text, ordinality)
  ) a
  where e.entity_type = 'Observation'
    and e.payload ->> 'valueType' in ('boolean', 'code')
),
facts as (
  select
    a.entity_id,
    a.ordinality,
    a.person_key,
    (a.payload ->> 'effectiveDate')::date as observation_date,
    a.value_text as value_as_string,
    a.payload ->> 'conceptCode' as source_value,
    a.payload ->> 'conceptCode' as code,
    nullif(a.payload ->> 'encounterId', '')::uuid as encounter_uuid
  from answers a

  union all

  select
    e.entity_id,
    1,
    e.person_key,
    coalesce((e.payload ->> 'onsetDate')::date, (e.payload ->> 'recordedDate')::date),
    coalesce(e.payload ->> 'clinicalStatus', 'active'),
    'ALLERGY|' || (e.payload ->> 'allergenCode'),
    e.payload ->> 'allergenCode',
    nullif(e.payload ->> 'encounterId', '')::uuid
  from {{ ref('stg_ops__entities') }} e
  where e.entity_type = 'AllergyIntolerance'
)
select
  row_number() over (order by f.entity_id, f.ordinality) as observation_id,
  p.person_id,
  {{ omop_concept_id('f.code', local_systems(), omop_targets('observation')) }}
    as observation_concept_id,
  f.observation_date,
  null::timestamp as observation_datetime,
  32817 as observation_type_concept_id,
  null::float8 as value_as_number,
  f.value_as_string,
  0 as value_as_concept_id,
  null::int as qualifier_concept_id,
  0 as unit_concept_id,
  null::int as provider_id,
  v.visit_occurrence_id,
  null::int as visit_detail_id,
  f.source_value as observation_source_value,
  0 as observation_source_concept_id,
  null::varchar as unit_source_value,
  null::varchar as qualifier_source_value,
  null::int as value_source_concept_id,
  null::int as observation_event_id,
  0 as obs_event_field_concept_id
from facts f
inner join {{ ref('stg_ops__patient') }} p on p.person_source_value = f.person_key
left join {{ ref('stg_ops__visit') }} v on v.source_uuid = f.encounter_uuid
where f.observation_date is not null
