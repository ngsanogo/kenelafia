-- Numeric observations → measurement. The extract keeps values only for numeric, boolean and
-- coded answers (free text never lands). Source is the local concept code; standard concept from
-- a curated row or the product crosswalk.
select
  row_number() over (order by e.entity_id) as measurement_id,
  p.person_id,
  {{ omop_concept_id("e.payload ->> 'conceptCode'", local_systems(), omop_targets('measurement')) }}
    as measurement_concept_id,
  (e.payload ->> 'effectiveDate')::date as measurement_date,
  null::timestamp as measurement_datetime,
  null::varchar as measurement_time,
  32817 as measurement_type_concept_id,
  0 as operator_concept_id,
  (e.payload ->> 'value')::float8 as value_as_number,
  0 as value_as_concept_id,
  case
    when nullif(e.payload ->> 'unitCode', '') is not null
      then {{ omop_concept_id("e.payload ->> 'unitCode'", ['UCUM'], omop_targets('unit')) }}
    else 0
  end as unit_concept_id,
  null::float8 as range_low,
  null::float8 as range_high,
  null::int as provider_id,
  v.visit_occurrence_id,
  null::int as visit_detail_id,
  e.payload ->> 'conceptCode' as measurement_source_value,
  0 as measurement_source_concept_id,
  e.payload ->> 'unitCode' as unit_source_value,
  0 as unit_source_concept_id,
  null::varchar as value_source_value,
  null::int as measurement_event_id,
  0 as meas_event_field_concept_id
from {{ ref('stg_ops__entities') }} e
inner join {{ ref('stg_ops__patient') }} p on p.person_source_value = e.person_key
left join {{ ref('stg_ops__visit') }} v
  on v.source_uuid = nullif(e.payload ->> 'encounterId', '')::uuid
where e.entity_type = 'Observation'
  and e.payload ->> 'valueType' in ('quantity', 'integer')
  and jsonb_typeof(e.payload -> 'value') = 'number'
