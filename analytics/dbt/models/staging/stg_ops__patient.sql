-- One OMOP person per landing Patient. person_id is a sequence over the keyed pseudonym (unique
-- within a build; a 31-bit hash is not). Across builds, follow person_source_value.
select
  row_number() over (order by e.person_key) as person_id,
  e.person_key as person_source_value,
  e.payload ->> 'gender' as gender,
  (e.payload ->> 'birthYear')::int as year_of_birth
from {{ ref('stg_ops__entities') }} e
where e.entity_type = 'Patient'
