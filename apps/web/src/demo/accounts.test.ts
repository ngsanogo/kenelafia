import { describe, it, expect, beforeEach } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, loadSite, type AppRuntime } from '@/app/runtime'
import { authenticate } from '@/auth/session'
import { facilityToday, userAccessEnd } from '@/auth/accessEnd'
import { enroll } from '@/auth/enrollment'
import { SINGLETON } from '@kenelafia/domain/identity'
import { DEMO_CREDENTIALS, DEMO_FACILITIES, DEMO_ROLE_ACCOUNTS, demoFacilityCopy } from './config'
import { ensureDemoAccounts, ensureDemoAgenda, ensureDemoSiteConfig } from './accounts'
import { listMotives } from '@/repo/visitMotives'
import { listTariffs } from '@/repo/billing'
import { bootstrapDemoFacility, ensureDemoExhaustive, ensureDemoSiteAndSession } from './bootstrap'

const CDB = DEMO_FACILITIES[0]

describe('demo accounts', () => {
  beforeEach(async () => {
    for (const f of DEMO_FACILITIES) await Dexie.delete(f.dbName)
  })

  it('creates the consultation demo role accounts', async () => {
    const rt = await createRuntime(CDB.dbName)
    try {
      const { auth } = await ensureDemoSiteAndSession(rt, CDB)
      rt.keyProvider.setDek(auth.session.dek)

      await ensureDemoSiteConfig(rt, auth.session, CDB)
      const site = await loadSite(rt.db)
      expect(site?.enabledPrograms).toContain('pediatrics')
      expect(site?.enabledPrograms).toContain('surgery')

      const { created, policies } = await ensureDemoAccounts(rt, auth.session)
      expect(created).toBe(DEMO_ROLE_ACCOUNTS.length)
      expect(policies).toBe(0)

      const again = await ensureDemoAccounts(rt, auth.session)
      expect(again.created).toBe(0)

      const medecin = await authenticate(rt, site!, 'medecin', DEMO_CREDENTIALS.password)
      expect(medecin?.session.user.role).toBe('Physician')
      // The intern's last day is set a few days ahead: ending, not ended.
      const intern = await authenticate(rt, site!, 'stagiaire', DEMO_CREDENTIALS.password)
      expect(userAccessEnd(intern!.session.user, facilityToday(site))).toBe('ending')
    } finally {
      rt.db.close()
    }
    // PBKDF2 enroll + role accounts exceed vitest's 5 s default on CI.
  }, 90_000)

  it('prices the motives patients book online from the default tariffs, once', async () => {
    const rt = await createRuntime(CDB.dbName)
    try {
      const { auth } = await ensureDemoSiteAndSession(rt, CDB)
      rt.keyProvider.setDek(auth.session.dek)
      rt.readGuard.set({
        kind: 'session',
        ctx: { role: auth.session.user.role, permissionOverrides: auth.session.permissionOverrides },
      })
      await ensureDemoAgenda(rt, auth.session)
      await ensureDemoAgenda(rt, auth.session)

      const tariffs = await listTariffs(rt.db, rt.repos)
      const general = tariffs.filter((t) => t.code === 'CONSULT-GEN')
      expect(general).toHaveLength(1)
      const byType = new Map((await listMotives(rt.repos)).map((m) => [m.legacyTypeId, m]))
      expect(byType.get('consultation')?.tariffId).toBe(general[0]?.id)
      expect(byType.get('follow-up')?.tariffId).toBe(general[0]?.id)
      expect(byType.get('prevention')).toBeDefined()
      expect(byType.get('prevention')?.tariffId).toBeUndefined()
    } finally {
      rt.db.close()
    }
  }, 90_000)

  it('CDB entitles every sellable module so each tab is exercisable in pnpm demo', async () => {
    const cdb = DEMO_FACILITIES[0]
    await bootstrapDemoFacility(cdb)
    const rt = await createRuntime(cdb.dbName)
    try {
      const site = await loadSite(rt.db)
      expect(site?.moduleFlags?.pharmacy).toBe(true)
      expect(site?.moduleFlags?.imaging).toBe(true)
      expect(site?.moduleFlags?.analytics).toBe(true)
      expect(site?.moduleFlags?.research).toBe(true)
    } finally {
      rt.db.close()
    }
    // Full bootstrap under parallel PBKDF2 load needs more than 90 s.
  }, 180_000)
})

/** Pins stable demo user ids across concurrent browser setups of one facility. */
describe('demo accounts on several browsers of one facility', () => {
  const SECOND = `${CDB.dbName}-second-browser`

  beforeEach(async () => {
    for (const f of DEMO_FACILITIES) await Dexie.delete(f.dbName)
    await Dexie.delete(SECOND)
  })

  async function usernamesToIds(rt: AppRuntime): Promise<Record<string, string>> {
    const users = await rt.repos.users.listActive()
    return Object.fromEntries(users.map((u) => [u.username, u.id]))
  }

  it('two browsers setting the demo up at once give each account the same id', async () => {
    const first = await createRuntime(CDB.dbName)
    const second = await createRuntime(SECOND)
    try {
      const { site, auth } = await ensureDemoSiteAndSession(first, CDB)
      first.keyProvider.setDek(auth.session.dek)
      const enrolled = await enroll(second, {
        siteId: site.siteId,
        userId: auth.session.user.id,
        siteName: demoFacilityCopy(CDB.id).siteName,
        codePrefix: CDB.codePrefix,
        userName: DEMO_CREDENTIALS.userName,
        username: DEMO_CREDENTIALS.username,
        role: DEMO_CREDENTIALS.role,
        password: DEMO_CREDENTIALS.password,
      })
      const secondAuth = await authenticate(
        second,
        enrolled.site,
        DEMO_CREDENTIALS.username,
        DEMO_CREDENTIALS.password,
      )
      second.keyProvider.setDek(secondAuth!.session.dek)

      await ensureDemoAccounts(first, auth.session)
      await ensureDemoAccounts(second, secondAuth!.session)

      const atFirst = await usernamesToIds(first)
      expect(Object.keys(atFirst).sort()).toEqual(
        ['admin', ...DEMO_ROLE_ACCOUNTS.map((a) => a.username)].sort(),
      )
      expect(await usernamesToIds(second)).toEqual(atFirst)
    } finally {
      first.db.close()
      second.db.close()
    }
  }, 180_000)

  it('a browser that holds an account never creates it again, whatever its identifier became', async () => {
    const rt = await createRuntime(CDB.dbName)
    try {
      const { auth } = await ensureDemoSiteAndSession(rt, CDB)
      rt.keyProvider.setDek(auth.session.dek)
      await ensureDemoAccounts(rt, auth.session)
      const medecin = (await rt.repos.users.listActive()).find((u) => u.username === 'medecin')!
      // Renamed twin as after sync reconcile — setup must not create a second medecin.
      await rt.repos.users.update(medecin.id, { username: 'medecin-6159' }, auth.session.ctx)
      await rt.db.singletons.delete(SINGLETON.demoAccounts)

      const again = await ensureDemoAccounts(rt, auth.session)

      expect(again.created).toBe(0)
      const names = (await rt.repos.users.listActive()).map((u) => u.username)
      expect(names.filter((n) => n.startsWith('medecin'))).toEqual(['medecin-6159'])
    } finally {
      rt.db.close()
    }
  }, 120_000)

  it('the setup runs for the administrator only, and a secretary’s sign-in neither repeats nor fails on it', async () => {
    const rt = await createRuntime(CDB.dbName)
    try {
      const { site, auth } = await ensureDemoSiteAndSession(rt, CDB)
      rt.keyProvider.setDek(auth.session.dek)
      await ensureDemoAccounts(rt, auth.session)
      const desk = await authenticate(rt, site, 'secretaire', DEMO_CREDENTIALS.password)
      rt.readGuard.set({ kind: 'session', ctx: { role: desk!.session.user.role } })

      await expect(ensureDemoExhaustive(rt, desk!.session, CDB)).resolves.toBeUndefined()
      rt.readGuard.set({ kind: 'session', ctx: { role: auth.session.user.role } })
      expect(await listMotives(rt.repos)).toEqual([])

      await ensureDemoExhaustive(rt, auth.session, CDB)
      expect((await listMotives(rt.repos)).length).toBeGreaterThan(0)
    } finally {
      rt.db.close()
    }
  }, 120_000)
})
