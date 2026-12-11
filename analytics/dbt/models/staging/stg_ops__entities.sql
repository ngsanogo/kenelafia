-- One site's landing rows: allow-listed fields, dates shifted per patient, keyed pseudonym.
-- Care UUIDs are join keys among landing rows only and never enter the analytic schema.
select e.entity_type, e.entity_id, e.person_key, e.payload
from {{ source('ops_extract', 'entities') }} e
where e.site_id = '{{ var("site_id") }}'
