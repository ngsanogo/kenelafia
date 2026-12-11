{#
  Concept resolution, the SQL twin of apps/sync-api/src/omop/resolveConcepts.ts.

  A code is a (code system, code) pair, never a string: every lookup is restricted to the code
  systems the value is written in (`systems`) and to the vocabularies its table may point to
  (`targets`). Order: a validated curated mapping (this site's override first), then the
  crosswalk, then the code's own concept when it is a standard one. Never an invented id: 0 when
  nothing matches. ⛔ the human-validation rule — every id is a candidate until a clinician validates it.
#}

{% macro icd10_systems() %}{{ return(['CIM10', 'ICD10CM', 'ICD10', 'ICD10GM']) }}{% endmacro %}
{% macro local_systems() %}{{ return(['Kenelafia']) }}{% endmacro %}

{% macro omop_targets(domain) %}
  {%- set targets = {
    'condition': ['CIM10', 'ICD10CM', 'ICD10', 'ICD10GM'],
    'measurement': ['LOINC', 'Kenelafia'],
    'drug': ['RxNorm', 'RxNorm Extension', 'ATC', 'CVX', 'NDC', 'BDPM', 'Kenelafia'],
    'observation': ['LOINC', 'Kenelafia'],
    'procedure': ['CCAM', 'ICD10PCS', 'HCPCS', 'Kenelafia'],
    'unit': ['UCUM'],
  } -%}
  {{ return(targets[domain]) }}
{% endmacro %}

{% macro sql_text_array(values) -%}
  array[{%- for v in values -%}'{{ v }}'{{ ', ' if not loop.last }}{%- endfor -%}]::text[]
{%- endmacro %}

{% macro omop_concept_id(code_sql, systems, targets) -%}
coalesce(
  (
    select cm.target_concept_id
      from {{ source('vocabulary', 'concept_mapping') }} cm
     where cm.source_code = ({{ code_sql }})::text
       and cm.source_system = any({{ sql_text_array(systems) }})
       and cm.target_vocabulary_id = any({{ sql_text_array(targets) }})
       and cm.status = 'validated'
       and cm.target_concept_id is not null
       and cm.target_concept_id <> 0
       and (cm.site_id is null or cm.site_id = '{{ var("site_id") }}')
     order by case when cm.site_id is not null then 0 else 1 end,
              array_position({{ sql_text_array(systems) }}, cm.source_system),
              array_position({{ sql_text_array(targets) }}, cm.target_vocabulary_id::text),
              cm.updated_at desc
     limit 1
  ),
  (
    select m.target_concept_id
      from {{ source('vocabulary', 'source_to_concept_map') }} m
     where m.source_code = ({{ code_sql }})::text
       and m.source_vocabulary_id = any({{ sql_text_array(systems) }})
       and m.target_vocabulary_id = any({{ sql_text_array(targets) }})
       and m.target_concept_id <> 0
       and m.invalid_reason is null
     order by array_position({{ sql_text_array(systems) }}, m.source_vocabulary_id::text),
              array_position({{ sql_text_array(targets) }}, m.target_vocabulary_id::text),
              m.target_concept_id
     limit 1
  ),
  (
    select c.concept_id
      from {{ source('vocabulary', 'concept') }} c
     where c.concept_code = ({{ code_sql }})::text
       and c.vocabulary_id = any({{ sql_text_array(systems) }})
       and c.standard_concept = 'S'
       and c.invalid_reason is null
     order by array_position({{ sql_text_array(systems) }}, c.vocabulary_id::text), c.concept_id
     limit 1
  ),
  0
)
{%- endmacro %}
