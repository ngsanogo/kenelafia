/**
 * Default test secrets and guards for every suite. `??=` so a file can override (e.g. delete
 * `SYNC_PAYLOAD_SECRET` to test boot refusal).
 */
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { installRlsScopeGuard } from './src/tenancy/rlsScopeGuard.js'

process.env.KENELAFIA_FAST_KDF ??= '1'

process.env.SYNC_PAYLOAD_SECRET ??= 'test-payload-secret-min32-characters!!'
process.env.SYNC_IDENTITY_SECRET ??= 'test-identity-secret-min32-characters!!'
process.env.SYNC_ENROLL_SECRET ??= 'test-enroll-secret-32-characters-long'
process.env.SYNC_TOKEN_PEPPER ??= 'test-token-pepper-32-characters-long'
process.env.PERSON_SESSION_SECRET ??= 'test-person-session-secret-32-chars!'
process.env.DATABASE_URL ??= 'postgres://kenelafia:kenelafia@localhost:5433/kenelafia_test'
process.env.PG_POOL_MAX ??= '5'

// Per-file DB clone from the run template; teardown drops all run DBs together (not per file).
const template = process.env.KENELAFIA_TEST_DB_TEMPLATE
if (template) {
  const name = `${process.env.KENELAFIA_TEST_DB_PREFIX}_f${randomBytes(4).toString('hex')}_test`
  const maintenance = new URL(process.env.DATABASE_URL)
  maintenance.pathname = '/postgres'
  const admin = new pg.Client({ connectionString: maintenance.toString() })
  await admin.connect()
  try {
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE "${template}"`)
    await copyDatabasePrivileges(admin, template, name)
  } finally {
    await admin.end()
  }
  const own = new URL(process.env.DATABASE_URL)
  own.pathname = `/${name}`
  process.env.DATABASE_URL = own.toString()
  process.env.TEST_DATABASE_URL = own.toString()
}
process.env.CORS_ORIGIN ??= '*'
process.env.PLATFORM_OPERATOR_USERNAME ??= 'platform'
process.env.PLATFORM_OPERATOR_PASSWORD ??= 'test-platform-password-min16'
// Suites that login as platform without a TOTP step opt out; dedicated MFA tests force true.
process.env.PLATFORM_OPERATOR_MFA_REQUIRED ??= 'false'
process.env.S3_OPTIONAL ??= 'true'

installRlsScopeGuard()

/**
 * Clone inherits table grants from TEMPLATE but not DATABASE-level ACL; copy from the template after
 * CREATE (migration 001 revokes temp-table create from the app role).
 */
async function copyDatabasePrivileges(admin: pg.Client, from: string, to: string): Promise<void> {
  const acl = async (db: string) =>
    (
      await admin.query<{ acl: string | null }>(
        `SELECT array_to_string(ARRAY(SELECT item::text FROM unnest(datacl) item ORDER BY 1), ',') AS acl
           FROM pg_database WHERE datname = $1`,
        [db],
      )
    ).rows[0]?.acl ?? null
  const wanted = await acl(from)
  if (wanted === null || wanted === '') return
  const { rows } = await admin.query<{ grantee: string; privilege: string; grantable: boolean }>(
    `SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(r.rolname) END AS grantee,
            a.privilege_type AS privilege, a.is_grantable AS grantable
       FROM pg_database d, aclexplode(d.datacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee
      WHERE d.datname = $1`,
    [from],
  )
  await admin.query(`REVOKE ALL ON DATABASE "${to}" FROM PUBLIC`)
  for (const { grantee, privilege, grantable } of rows) {
    await admin.query(
      `GRANT ${privilege} ON DATABASE "${to}" TO ${grantee}${grantable ? ' WITH GRANT OPTION' : ''}`,
    )
  }
  const got = await acl(to)
  if (got !== wanted) {
    throw new Error(`test database privileges ${got} differ from the template's ${wanted}`)
  }
}
