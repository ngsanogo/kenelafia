-- Finished encounters only reach the landing zone (occurred events).
select
  e.entity_id as encounter_uuid,
  e.person_key,
  (e.payload ->> 'periodStart')::date as period_start,
  (e.payload ->> 'periodEnd')::date as period_end,
  e.payload ->> 'visitKey' as visit_key
from {{ ref('stg_ops__entities') }} e
where e.entity_type = 'Encounter'
