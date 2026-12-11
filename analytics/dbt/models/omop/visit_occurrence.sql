-- Finished encounters → outpatient (9202) visits. visit_source_value is the keyed visit token,
-- never the UUID.
select
  v.visit_occurrence_id,
  p.person_id,
  v.visit_concept_id,
  v.start_date as visit_start_date,
  null::timestamp as visit_start_datetime,
  v.end_date as visit_end_date,
  null::timestamp as visit_end_datetime,
  32817 as visit_type_concept_id, -- EHR
  null::int as provider_id,
  null::int as care_site_id,
  v.visit_key as visit_source_value,
  0 as visit_source_concept_id,
  0 as admitted_from_concept_id,
  null::varchar as admitted_from_source_value,
  0 as discharged_to_concept_id,
  null::varchar as discharged_to_source_value,
  null::int as preceding_visit_occurrence_id
from {{ ref('stg_ops__visit') }} v
inner join {{ ref('stg_ops__patient') }} p on p.person_source_value = v.person_key
