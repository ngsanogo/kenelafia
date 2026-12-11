-- Every visit_occurrence row and its id, in one place so visits and facts agree on it: the
-- finished encounters, every one ambulatory (9202).
select
  row_number() over (order by enc.visit_key) as visit_occurrence_id,
  enc.encounter_uuid as source_uuid,
  enc.person_key,
  enc.visit_key,
  9202 as visit_concept_id,
  enc.period_start as start_date,
  coalesce(enc.period_end, enc.period_start) as end_date
from {{ ref('stg_ops__encounter') }} enc
