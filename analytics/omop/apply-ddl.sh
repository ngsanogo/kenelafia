#!/bin/sh
# Apply the official OMOP CDM 5.4 DDL (baked into the image; see fetch-ddl.sh) to ONE site's
# analytic schema, then create or refresh that site's reader role (reader-role.sql).
#
# Connection: libpq PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD (analytics/docker-compose.yml).
# OMOP_SCHEMA comes from scripts/analytics-compose.mjs and must match
# ops_extract.omop_schema_name in the sync-api schema, or nothing is applied — erasure looks
# for a site's analytic rows under that name.
set -eu
: "${SITE_ID:?SITE_ID is required}"
: "${OMOP_SCHEMA:?OMOP_SCHEMA is required (scripts/analytics-compose.mjs sets it)}"
here=$(cd "$(dirname "$0")" && pwd)
ddl="$here/ddl"

sql() { psql -X -q -v ON_ERROR_STOP=1 -At "$@"; }

landing=$(echo "SELECT to_regclass('ops_extract.entities') IS NOT NULL" | sql)
if [ "$landing" != "t" ]; then
  echo "ops_extract.entities is missing: run the sync-api migrations on this database first." >&2
  exit 1
fi

derived=$(echo "SELECT coalesce(ops_extract.omop_schema_name(:'site'), '')" | sql -v site="$SITE_ID")
if [ "$derived" != "$OMOP_SCHEMA" ]; then
  echo "schema name mismatch: the database derives '$derived' for this site, the caller passed '$OMOP_SCHEMA'." >&2
  exit 1
fi

present=$(echo "SELECT to_regclass(format('%I.%I', :'schema', 'person')) IS NOT NULL" | sql -v schema="$OMOP_SCHEMA")
if [ "$present" = "t" ]; then
  echo "$OMOP_SCHEMA already holds the CDM tables: DDL not re-applied."
else
  # One transaction: a failure leaves no half-built schema.
  {
    echo "CREATE SCHEMA IF NOT EXISTS \"$OMOP_SCHEMA\";"
    # Not the constraints file: its FKs point every concept_id at this schema's empty vocabulary
    # tables (vocabulary lives in public), and dbt rebuilds the fact tables they would bind.
    # v5.4.3's constraints file also references a vocabulary PK its primary_keys file no longer
    # creates.
    for part in ddl primary_keys indices; do
      sed "s/@cdmDatabaseSchema/\"$OMOP_SCHEMA\"/g" "$ddl/OMOPCDM_postgresql_5.4_${part}.sql"
    done
  } | sql -1 -f -
  echo "$OMOP_SCHEMA: OMOP CDM 5.4 DDL applied."
fi

sql -v schema="$OMOP_SCHEMA" -v reader="${OMOP_SCHEMA}_reader" -f "$here/reader-role.sql"
echo "${OMOP_SCHEMA}_reader: SELECT on $OMOP_SCHEMA and the open vocabulary, nothing else."
