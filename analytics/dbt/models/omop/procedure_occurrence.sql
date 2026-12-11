-- Completed procedures + completed deliveries as DELIVERY|<mode> (the sentinel the PWA and the
-- server archive use).
with acts as (
  select
    e.entity_id,
    e.person_key,
    (e.payload ->> 'performedDate')::date as procedure_date,
    e.payload ->> 'code' as code,
    e.payload ->> 'code' as source_value,
    e.payload ->> 'laterality' as modifier_source_value,
    nullif(e.payload ->> 'encounterId', '')::uuid as encounter_uuid
  from {{ ref('stg_ops__entities') }} e
  where e.entity_type = 'Procedure'

  union all

  select
    e.entity_id,
    e.person_key,
    (e.payload ->> 'deliveredDate')::date,
    nullif(e.payload ->> 'deliveryMode', ''),
    coalesce('DELIVERY|' || nullif(e.payload ->> 'deliveryMode', ''), 'DELIVERY'),
    null::varchar,
    nullif(e.payload ->> 'encounterId', '')::uuid
  from {{ ref('stg_ops__entities') }} e
  where e.entity_type = 'Delivery'
)
select
  row_number() over (order by a.entity_id) as procedure_occurrence_id,
  p.person_id,
  case
    when a.code is not null
      then {{ omop_concept_id('a.code', local_systems(), omop_targets('procedure')) }}
    else 0
  end as procedure_concept_id,
  a.procedure_date,
  null::timestamp as procedure_datetime,
  null::date as procedure_end_date,
  null::timestamp as procedure_end_datetime,
  32817 as procedure_type_concept_id,
  0 as modifier_concept_id,
  null::int as quantity,
  null::int as provider_id,
  v.visit_occurrence_id,
  null::int as visit_detail_id,
  a.source_value as procedure_source_value,
  0 as procedure_source_concept_id,
  a.modifier_source_value
from acts a
inner join {{ ref('stg_ops__patient') }} p on p.person_source_value = a.person_key
left join {{ ref('stg_ops__visit') }} v on v.source_uuid = a.encounter_uuid
where a.procedure_date is not null
