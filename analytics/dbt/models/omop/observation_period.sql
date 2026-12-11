-- One observation period per person: the span of their occurred, dated events — the same event
-- set the server archive uses (visits, facts, drugs, procedures).
with events as (
  select person_key, start_date as event_date from {{ ref('stg_ops__visit') }}
  union all
  select person_key, end_date from {{ ref('stg_ops__visit') }}
  union all
  select
    e.person_key,
    coalesce(
      e.payload ->> 'effectiveDate',
      e.payload ->> 'onsetDate',
      e.payload ->> 'recordedDate',
      e.payload ->> 'prescribedDate',
      e.payload ->> 'administeredDate',
      e.payload ->> 'performedDate',
      e.payload ->> 'deliveredDate'
    )::date
  from {{ ref('stg_ops__entities') }} e
  where e.entity_type in (
    'Observation', 'Condition', 'AllergyIntolerance', 'Prescription', 'Immunization',
    'Procedure', 'Delivery'
  )
),
bounds as (
  select person_key, min(event_date) as start_date, max(event_date) as end_date
  from events
  where event_date is not null
  group by person_key
)
select
  p.person_id as observation_period_id,
  p.person_id,
  b.start_date as observation_period_start_date,
  b.end_date as observation_period_end_date,
  32817 as period_type_concept_id -- EHR record
from bounds b
inner join {{ ref('stg_ops__patient') }} p on p.person_source_value = b.person_key
