/** Must match PostgreSQL `ops_extract.omop_schema_name` (also asserted in sync-api tests). */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { OMOP_SCHEMA_MAX_LENGTH, omopSchemaName } from './omop-schema-name.mjs'

describe('omopSchemaName', () => {
  it('derives the name the database derives', () => {
    assert.equal(
      omopSchemaName('11111111-1111-4111-8111-111111111111'),
      'omop_11111111_1111_4111_8111_111111111111',
    )
    assert.equal(omopSchemaName('Site.A-9'), 'omop_site_a_9')
    assert.equal(omopSchemaName('test-x_9'), 'omop_test_x_9')
    assert.equal(omopSchemaName('a'.repeat(51)), `omop_${'a'.repeat(51)}`)
    assert.equal(OMOP_SCHEMA_MAX_LENGTH, 56)
  })

  it('refuses a name PostgreSQL would truncate (the database answers NULL for it)', () => {
    assert.throws(() => omopSchemaName('a'.repeat(52)), /longer than 56/)
  })

  it('refuses what is not a site id, before it reaches SQL or a dbt variable', () => {
    for (const bad of ['', "x'; drop schema public; --", 'a b', '-lead', 'é']) {
      assert.throws(() => omopSchemaName(bad), /not a site id/, bad)
    }
  })
})
