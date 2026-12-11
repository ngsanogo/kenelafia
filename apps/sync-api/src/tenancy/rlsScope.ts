/**
 * Pool-level exceptions: queries on forced-RLS tables when no tenant exists yet. The pool connects
 * as the owner (RLS off); `withTenant` switches to `kenelafia_app` and sets `app.current_site`.
 *
 * Vitest wraps `pg` (`rlsScopeGuard.ts`) and refuses unlisted callers. {@link FORCED_RLS_TABLES}
 * must match the catalog (`tenantIsolation.test.ts`).
 */

/** Forced-RLS tables (static list for the guard; compared to `pg_class` in tests). */
export const FORCED_RLS_TABLES = [
  'access_audit',
  'access_audit_digest',
  'agenda_index',
  'attachment_objects',
  'client_telemetry',
  'concept_mapping',
  'device_mfa_trust',
  'emergency_access_reviews',
  'entities',
  'entity_purges',
  'entitlement_reviews',
  'facility_key_vaults',
  'facility_outbound_events',
  'facility_users',
  'facility_webauthn_challenges',
  'facility_webauthn_credentials',
  'facility_webhooks',
  'mfa_challenges',
  'online_bookings',
  'patient_actions',
  'patient_identity',
  'phone_rules',
  'security_incidents',
  'site_bootstrap_admins',
  'site_sync_state',
  'site_verification_documents',
  'sms_credit_ledger',
  'sms_messages',
  'subject_requests',
  'sync_received',
  'sync_review',
] as const

export type ForcedRlsTable = (typeof FORCED_RLS_TABLES)[number]

export interface PoolLevelRlsAccess {
  file: string
  fn: string
  tables: readonly ForcedRlsTable[]
  reason: string
}

export const POOL_LEVEL_RLS_ACCESS: readonly PoolLevelRlsAccess[] = [
  {
    file: 'auth/auth.ts',
    fn: 'findDeviceBearer',
    tables: ['facility_users'],
    reason:
      'the bearer token is what names the site: the device row, and its bound person role and ' +
      'session epoch on that same site, are read before any tenant exists',
  },
  {
    file: 'facility/service/credentials.ts',
    fn: 'findSiteIdsForUsername',
    tables: ['facility_users', 'site_bootstrap_admins'],
    reason:
      'sign-in by identifier alone must find which sites know the username before one ' +
      'is chosen; only site ids leave the function, and the password is then proven per site',
  },
  {
    file: 'ecosystem/service/account.ts',
    fn: 'membershipsOf',
    tables: ['facility_users'],
    reason:
      'account directory: one person lists every establishment they work at, with the live role ' +
      'there; the account has no tenant',
  },
  {
    file: 'ecosystem/service/grants.ts',
    fn: 'sharedReadsOf',
    tables: ['access_audit'],
    reason:
      'the patient account sees who read its record in each establishment that holds it: ' +
      "one read across the sites the person is linked to, narrowed by the account's own patient " +
      'links and the `ecosystem.shared_read` action; the account has no tenant',
  },
  {
    file: 'ecosystem/service/grants.ts',
    fn: 'granteeCanReceive',
    tables: ['facility_users'],
    reason:
      'account directory: may this person receive a chart grant — do they read charts at ANY ' +
      'establishment',
  },
  {
    file: 'mfa/service/challenge.ts',
    fn: 'findOpenChallenge',
    tables: ['mfa_challenges'],
    reason:
      'the MFA ticket arrives on an unauthenticated route and is what names the site; every later ' +
      'statement on the challenge runs under that site',
  },
  {
    file: 'platform/service.ts',
    fn: 'fetchSiteSummaries',
    tables: ['site_bootstrap_admins'],
    reason:
      'the platform console lists every facility; it reads only whether the bootstrap account was ' +
      'activated and its sign-in identifier, which the welcome sheet hands the facility',
  },
  {
    file: 'platform/service.ts',
    fn: 'createSite',
    tables: ['site_bootstrap_admins'],
    reason:
      'the platform provisions the bootstrap account; the tenant role holds SELECT only on that ' +
      'table, and the facility account it opens is written under asTenant',
  },
  {
    file: 'demo/demoFacility.ts',
    fn: 'ensureDemoFacility',
    tables: ['site_bootstrap_admins'],
    reason:
      'the local demo server provisions its own facility at boot the way the platform does ' +
      ', and only while demoSecretsAccepted; the facility account is written under asTenant',
  },
  {
    file: 'platform/service.ts',
    fn: 'markBootstrapActivated',
    tables: ['site_bootstrap_admins'],
    reason:
      'the tenant role holds SELECT only on the bootstrap account: a facility ' +
      'session must not write the account the platform provisioned',
  },
  {
    file: 'rights/service/openList.ts',
    fn: 'listPersonSubjectRequests',
    tables: ['subject_requests'],
    reason: "the account's own requests across every establishment, selected by the account id",
  },
  {
    file: 'rights/service/accountDeletion.ts',
    fn: 'deleteEcosystemAccount',
    tables: ['subject_requests'],
    reason:
      "closes the deleted account's open deletion requests wherever they were filed, selected by " +
      'the account id; each journal row is written under its own tenant',
  },
  {
    file: 'runtime/telemetry.ts',
    fn: 'purgeOldTelemetry',
    tables: ['client_telemetry'],
    reason:
      'the retention sweep drops expired technical counters of every site in one statement; the ' +
      'table holds no patient data and the cutoff is the only predicate',
  },
  {
    file: 'db/db.ts',
    fn: 'runMigrations',
    tables: FORCED_RLS_TABLES,
    reason: 'schema migrations are the owner by definition: they create the tables and their policies',
  },
]

const TABLE_REFERENCE = new RegExp(
  `\\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\\s+(${FORCED_RLS_TABLES.join('|')})\\b`,
  'gi',
)

export function forcedRlsTablesIn(sql: string): ForcedRlsTable[] {
  const found = new Set<ForcedRlsTable>()
  for (const match of sql.matchAll(TABLE_REFERENCE)) {
    found.add(match[1].toLowerCase() as ForcedRlsTable)
  }
  return [...found]
}

export interface QueryCallSite {
  file: string
  fn: string
}

const SRC_MARKER = '/apps/sync-api/src/'
const FRAME = /^\s*at (?:async )?(?:(.+?) \()?(.+?):\d+:\d+\)?$/

/**
 * First production frame in `apps/sync-api/src` (named fn of that file; arrow callbacks count as
 * their author). Null for test files and harness helpers that seed as the owner.
 */
export function queryCallSite(stack: string): QueryCallSite | null {
  const frames: { file: string; fn: string | null }[] = []
  for (const line of stack.split('\n')) {
    const match = FRAME.exec(line)
    if (!match) continue
    const location = match[2].replace(/^file:\/\//, '')
    const at = location.indexOf(SRC_MARKER)
    if (at < 0) continue
    const file = location.slice(at + SRC_MARKER.length)
    if (file.startsWith('tenancy/rlsScope')) continue
    const raw = match[1]?.trim() ?? null
    const fn = raw && raw !== '<anonymous>' ? (raw.split('.').pop() ?? raw) : null
    frames.push({ file, fn })
  }
  const first = frames[0]
  if (!first) return null
  if (isHarnessFile(first.file)) return null
  const named = frames.find((frame) => frame.file === first.file && frame.fn)
  return { file: first.file, fn: named?.fn ?? '<anonymous>' }
}

function isHarnessFile(file: string): boolean {
  return file.endsWith('.test.ts') || file === 'test/support.ts' || file === 'sync/testHelpers.ts'
}

export function unlistedRlsAccess(
  site: QueryCallSite,
  tables: readonly ForcedRlsTable[],
  allowed: readonly PoolLevelRlsAccess[] = POOL_LEVEL_RLS_ACCESS,
): ForcedRlsTable[] {
  const entry = allowed.find((a) => a.file === site.file && a.fn === site.fn)
  if (!entry) return [...tables]
  return tables.filter((table) => !entry.tables.includes(table))
}
