/**
 * OMOP schema name from site id — must match `ops_extract.omop_schema_name` in the database (no override).
 */

/** Longest name that still leaves room for `<schema>_reader` in PostgreSQL's 63-byte identifiers. */
export const OMOP_SCHEMA_MAX_LENGTH = 56

/** What a site id may contain on its way into a dbt variable and a schema name. */
const SITE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/**
 * @param {string} siteId
 * @returns {string}
 */
export function omopSchemaName(siteId) {
  const id = String(siteId ?? '')
  if (!SITE_ID.test(id)) {
    throw new Error(`site id ${JSON.stringify(id)} is not a site id (letters, digits, '.', '_', '-')`)
  }
  const name = `omop_${id.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`
  if (name.length > OMOP_SCHEMA_MAX_LENGTH) {
    throw new Error(
      `site id ${JSON.stringify(id)} gives a schema name longer than ${OMOP_SCHEMA_MAX_LENGTH} characters`,
    )
  }
  return name
}
