-- One person per patient who permitted research. Birth year only; no identity reaches the
-- landing zone, so none can reach this table.
select
  p.person_id,
  case p.gender
    when 'male' then 8507
    when 'female' then 8532
    else 0
  end as gender_concept_id,
  p.year_of_birth,
  null::int as month_of_birth,
  null::int as day_of_birth,
  null::timestamp as birth_datetime,
  0 as race_concept_id,
  0 as ethnicity_concept_id,
  null::int as location_id,
  null::int as provider_id,
  null::int as care_site_id,
  p.person_source_value,
  p.gender as gender_source_value,
  0 as gender_source_concept_id,
  null::varchar as race_source_value,
  0 as race_source_concept_id,
  null::varchar as ethnicity_source_value,
  0 as ethnicity_source_concept_id
from {{ ref('stg_ops__patient') }} p
where p.year_of_birth is not null
