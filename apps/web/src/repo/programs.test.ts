import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import type { Observation } from '@kenelafia/domain/entities'
import { recordObservation, startEncounter } from './clinical'
import {
  applyPathwayRulesForVisit,
  sweepInactivePathways,
  applyTransitionRules,
  closeCpnPathwayForPregnancy,
  duplicateEnrollments,
  enrollPatient,
  exitEnrollment,
  findActiveEnrollment,
  listTransitions,
  readCurrentStates,
  recordTransition,
} from './programs'

/**
 * Longitudinal programme repository — the write side of the pathway.
 *
 * What is worth testing here is what the pure derivation cannot enforce: idempotent enrolment,
 * refusal to move a closed pathway, refusal of a no-op transition, and the fact that sealing keeps
 * the clinical content out of the clear while leaving the cohort index usable.
 */

let db: KenelafiaDB
let repos: Repositories
let counter = 0

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'Midwife',
}

beforeEach(async () => {
  db = openDb(`test-programs-${counter++}`)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCom',
    codePrefix: 'CS',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
})
afterEach(async () => {
  await db.delete()
})

const enrol = (over: Partial<Parameters<typeof enrollPatient>[2]> = {}) =>
  enrollPatient(db, repos, { patientId: 'p1', programId: 'cpn', subjectId: 'preg-1', ...over }, ctx)

function obs(value: string[]): Observation {
  return {
    id: 'o1',
    kind: 'Observation',
    patientId: 'p1',
    encounterId: 'enc-1',
    conceptCode: 'signes-danger',
    valueType: 'code',
    value,
    status: 'final',
    effectiveDateTime: '2026-04-10',
    del: 0,
  } as Observation
}

describe('enrollPatient', () => {
  it('creates an enrolment and finds it again', async () => {
    const e = await enrol()
    expect(e.programId).toBe('cpn')
    await expect(findActiveEnrollment(db, repos, 'p1', 'cpn', 'preg-1')).resolves.toMatchObject({
      id: e.id,
    })
  })

  it('is IDEMPOTENT — a midwife tapping twice must not create two pathways', async () => {
    const first = await enrol()
    const second = await enrol()
    expect(second.id).toBe(first.id)
  })

  it('separates enrolments for two different pregnancies of the same woman', async () => {
    const a = await enrol({ subjectId: 'preg-1' })
    const b = await enrol({ subjectId: 'preg-2' })
    expect(b.id).not.toBe(a.id)
  })

  it('re-enrols after the previous pathway was closed', async () => {
    const first = await enrol()
    await exitEnrollment(db, repos, first.id, 'ACCOUCHEMENT', ctx)
    const second = await enrol({ subjectId: 'preg-2' })
    expect(second.id).not.toBe(first.id)
  })

  it('refuses an unknown programme instead of storing an unreadable pathway', async () => {
    await expect(enrol({ programId: 'astrology' })).rejects.toThrow(/Unknown programme/)
  })
})

describe('recordTransition', () => {
  it('moves a workflow and shows up in the derived state', async () => {
    const e = await enrol()
    await recordTransition(
      db,
      repos,
      { enrollmentId: e.id, workflowCode: 'risque', stateCode: 'eleve', effectiveAt: '2026-04-10' },
      ctx,
    )
    const states = await readCurrentStates(db, repos, e)
    expect(states.find((s) => s.workflowCode === 'risque')).toMatchObject({
      stateCode: 'eleve',
      since: '2026-04-10',
    })
  })

  it('leaves the other workflows untouched — the axes are independent', async () => {
    const e = await enrol()
    await recordTransition(
      db,
      repos,
      { enrollmentId: e.id, workflowCode: 'risque', stateCode: 'eleve' },
      ctx,
    )
    const states = await readCurrentStates(db, repos, e)
    expect(states.find((s) => s.workflowCode === 'suivi')?.stateCode).toBe('inscrite')
    expect(states.find((s) => s.workflowCode === 'tpi')?.stateCode).toBe('tpi-0')
  })

  it('refuses a no-op — "since" must not creep forward on every visit', async () => {
    const e = await enrol()
    await recordTransition(
      db,
      repos,
      { enrollmentId: e.id, workflowCode: 'risque', stateCode: 'eleve', effectiveAt: '2026-03-12' },
      ctx,
    )
    const again = await recordTransition(
      db,
      repos,
      { enrollmentId: e.id, workflowCode: 'risque', stateCode: 'eleve', effectiveAt: '2026-05-20' },
      ctx,
    )
    expect(again).toBeNull()
    const states = await readCurrentStates(db, repos, e)
    expect(states.find((s) => s.workflowCode === 'risque')?.since).toBe('2026-03-12')
  })

  it('refuses a transition on a CLOSED pathway', async () => {
    const e = await enrol()
    await exitEnrollment(db, repos, e.id, 'ACCOUCHEMENT', ctx)
    await expect(
      recordTransition(
        db,
        repos,
        { enrollmentId: e.id, workflowCode: 'risque', stateCode: 'eleve' },
        ctx,
      ),
    ).rejects.toThrow(/closed/)
  })

  it('refuses a workflow or state the catalogue does not declare', async () => {
    const e = await enrol()
    await expect(
      recordTransition(db, repos, { enrollmentId: e.id, workflowCode: 'ghost', stateCode: 'x' }, ctx),
    ).rejects.toThrow(/no workflow ghost/)
    await expect(
      recordTransition(db, repos, { enrollmentId: e.id, workflowCode: 'risque', stateCode: 'x' }, ctx),
    ).rejects.toThrow(/no state x/)
  })

  it('refuses an unknown enrolment', async () => {
    await expect(
      recordTransition(
        db,
        repos,
        { enrollmentId: 'nope', workflowCode: 'risque', stateCode: 'eleve' },
        ctx,
      ),
    ).rejects.toThrow(/Unknown enrolment/)
  })
})

describe('applyTransitionRules', () => {
  it('moves risk to high when a danger sign is recorded, and stamps the rule', async () => {
    const e = await enrol()
    const written = await applyTransitionRules(db, repos, e, [obs(['CONVULSIONS'])], ctx, 'enc-1')
    // Two axes move on one closed visit: risk (the danger sign) and follow-up (the visit itself).
    expect(written.map((t) => t.workflowCode).sort()).toEqual(['risque', 'suivi'])
    expect(written.find((t) => t.workflowCode === 'risque')).toMatchObject({
      stateCode: 'eleve',
      ruleCode: 'danger-convulsions',
      encounterId: 'enc-1',
    })
    expect(written.find((t) => t.workflowCode === 'suivi')).toMatchObject({
      stateCode: 'suivie',
      ruleCode: 'suivi-premiere-visite',
    })
  })

  it('writes ONCE for several danger signs in one visit', async () => {
    const e = await enrol()
    const written = await applyTransitionRules(db, repos, e, [obs(['FIEVRE', 'OEDEMES'])], ctx)
    // One proposal per axis: both signs say "high risk" once. `suivi` moves on its own account.
    expect(written.filter((t) => t.workflowCode === 'risque')).toHaveLength(1)
  })

  it('writes nothing on a second visit that repeats the same sign', async () => {
    const e = await enrol()
    await applyTransitionRules(db, repos, e, [obs(['CONVULSIONS'])], ctx)
    const second = await applyTransitionRules(db, repos, e, [obs(['CONVULSIONS'])], ctx)
    // Nothing new: risk is already high and the woman is already followed.
    expect(second).toEqual([])
    await expect(listTransitions(db, repos, e.id)).resolves.toHaveLength(2)
  })

  it('writes nothing for "no danger sign" — absence never de-escalates risk', async () => {
    const e = await enrol()
    const written = await applyTransitionRules(db, repos, e, [obs(['AUCUN'])], ctx)
    // The visit still moves `suivi`; what must not happen is a risk transition.
    expect(written.some((t) => t.workflowCode === 'risque')).toBe(false)
  })

  it('writes nothing on a closed pathway', async () => {
    const e = await enrol()
    await exitEnrollment(db, repos, e.id, 'ACCOUCHEMENT', ctx)
    const closed = (await db.programEnrollments.get(e.id))!
    expect(await applyTransitionRules(db, repos, closed, [obs(['CONVULSIONS'])], ctx)).toEqual([])
  })
})

describe('sealing keeps the clinical content out of the clear', () => {
  it('leaves stateCode sealed but the cohort index readable', async () => {
    const e = await enrol()
    await recordTransition(
      db,
      repos,
      { enrollmentId: e.id, workflowCode: 'risque', stateCode: 'eleve', reason: 'convulsions' },
      ctx,
    )
    const rawTransition = (await db.programStateTransitions.toArray())[0] as unknown as Record<
      string,
      unknown
    >
    expect(rawTransition.enc).toBeDefined()
    // Clinical content is inside the envelope…
    expect(rawTransition.stateCode).toBeUndefined()
    expect(rawTransition.workflowCode).toBeUndefined()
    expect(rawTransition.reason).toBeUndefined()
    // …the FK skeleton and chronological key stay queryable.
    expect(rawTransition.patientId).toBe('p1')
    expect(rawTransition.effectiveAt).toBeDefined()

    const rawEnrollment = (await db.programEnrollments.toArray())[0] as unknown as Record<
      string,
      unknown
    >
    // programId stays clear: `[del+programId]` is the morning follow-up list, and an index over a
    // sealed field silently returns nothing.
    expect(rawEnrollment.programId).toBe('cpn')
  })

  it('still derives the right state through the seal', async () => {
    const e = await enrol()
    await recordTransition(
      db,
      repos,
      { enrollmentId: e.id, workflowCode: 'suivi', stateCode: 'suivie' },
      ctx,
    )
    const states = await readCurrentStates(db, repos, e)
    expect(states.find((s) => s.workflowCode === 'suivi')?.stateCode).toBe('suivie')
  })
})

describe('duplicateEnrollments — the repair path offline-first cannot avoid', () => {
  it('reports two active enrolments for the same pregnancy', async () => {
    const a = await enrol()
    // Simulates the other workstation's row arriving through sync, which no read-before-write can
    // prevent: both writes are valid and neither conflicts.
    await repos.programEnrollments.create(
      { patientId: 'p1', programId: 'cpn', subjectId: 'preg-1', enrolledAt: '2026-01-20' },
      ctx,
    )
    const groups = await duplicateEnrollments(db, repos, 'p1')
    expect(groups).toHaveLength(1)
    expect(groups[0].map((e) => e.id)).toContain(a.id)
  })

  it('reports nothing when pathways differ by subject', async () => {
    await enrol({ subjectId: 'preg-1' })
    await enrol({ subjectId: 'preg-2' })
    expect(await duplicateEnrollments(db, repos, 'p1')).toEqual([])
  })
})

describe('applyPathwayRulesForVisit — the single integration point', () => {
  /** A real visit: encounter + one observation, through the normal clinical write path. */
  async function visitWithDangerSign(value: string[]): Promise<string> {
    const enc = await startEncounter(
      db,
      repos,
      { patientId: 'p1', typeCode: 'CPN1', typeLabel: 'CPN 1', at: '2026-04-10T09:00:00Z' },
      ctx,
    )
    await recordObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId: 'p1',
        conceptCode: 'signes-danger',
        value,
        effectiveDateTime: '2026-04-10T09:10:00Z',
      },
      ctx,
    )
    return enc.id
  }

  it('moves the ANC risk axis from an observation recorded during the visit', async () => {
    const e = await enrol()
    const encounterId = await visitWithDangerSign(['CONVULSIONS'])
    const written = await applyPathwayRulesForVisit(db, repos, 'p1', encounterId, ctx)

    expect(written.find((t) => t.workflowCode === 'risque')).toMatchObject({
      stateCode: 'eleve',
      encounterId,
    })
    const states = await readCurrentStates(db, repos, e)
    expect(states.find((s) => s.workflowCode === 'risque')?.stateCode).toBe('eleve')
  })

  it('does nothing when the patient has no open pathway', async () => {
    const encounterId = await visitWithDangerSign(['CONVULSIONS'])
    expect(await applyPathwayRulesForVisit(db, repos, 'p1', encounterId, ctx)).toEqual([])
  })

  it('does nothing when the visit recorded no danger sign', async () => {
    await enrol()
    const encounterId = await visitWithDangerSign(['AUCUN'])
    const written = await applyPathwayRulesForVisit(db, repos, 'p1', encounterId, ctx)
    expect(written.some((t) => t.workflowCode === 'risque')).toBe(false)
  })

  it('applies to EVERY open pathway, not just the one matching the visit type', async () => {
    // The danger sign is recorded on a CPN1 encounter, but a second pathway is open for another
    // pregnancy. Rules are concept-driven, so both are evaluated.
    const a = await enrol({ subjectId: 'preg-1' })
    const b = await enrol({ subjectId: 'preg-2' })
    const encounterId = await visitWithDangerSign(['FIEVRE'])
    const written = await applyPathwayRulesForVisit(db, repos, 'p1', encounterId, ctx)

    const risk = written.filter((t) => t.workflowCode === 'risque')
    expect(risk).toHaveLength(2)
    expect(risk.map((t) => t.enrollmentId).sort()).toEqual([a.id, b.id].sort())
  })
})

describe('sweepInactivePathways — the rule no write can carry', () => {
  async function visitOn(at: string): Promise<void> {
    await startEncounter(db, repos, { patientId: 'p1', typeCode: 'CPN1', typeLabel: 'CPN 1', at }, ctx)
  }

  it('marks a woman lost to follow-up past the window', async () => {
    const e = await enrol()
    await visitOn('2026-02-01T09:00:00Z')
    const written = await sweepInactivePathways(db, repos, 'p1', '2026-04-10T09:00:00Z', ctx)

    expect(written.map((t) => t.ruleCode)).toEqual(['suivi-perdue-de-vue'])
    const states = await readCurrentStates(db, repos, e)
    expect(states.find((s) => s.workflowCode === 'suivi')?.stateCode).toBe('perdue-de-vue')
  })

  it('writes nothing inside the window', async () => {
    await enrol()
    await visitOn('2026-02-01T09:00:00Z')
    expect(await sweepInactivePathways(db, repos, 'p1', '2026-03-01T09:00:00Z', ctx)).toEqual([])
  })

  it('writes nothing when no visit was ever recorded — an unmeasurable gap is not a fact', async () => {
    await enrol()
    expect(await sweepInactivePathways(db, repos, 'p1', '2027-01-01T09:00:00Z', ctx)).toEqual([])
  })

  it('is idempotent: sweeping twice does not add a second transition', async () => {
    const e = await enrol()
    await visitOn('2026-02-01T09:00:00Z')
    await sweepInactivePathways(db, repos, 'p1', '2026-04-10T09:00:00Z', ctx)
    const again = await sweepInactivePathways(db, repos, 'p1', '2026-04-20T09:00:00Z', ctx)
    expect(again).toEqual([])
    await expect(listTransitions(db, repos, e.id)).resolves.toHaveLength(1)
  })

  it('writes nothing on a closed pathway', async () => {
    const e = await enrol()
    await visitOn('2026-02-01T09:00:00Z')
    await exitEnrollment(db, repos, e.id, 'ACCOUCHEMENT', ctx)
    expect(await sweepInactivePathways(db, repos, 'p1', '2026-04-10T09:00:00Z', ctx)).toEqual([])
  })
})

describe('closeCpnPathwayForPregnancy — delivery / pregnancy close must exit ANC', () => {
  it('moves suivi to accouchee and exits the enrolment', async () => {
    const e = await enrol()
    const result = await closeCpnPathwayForPregnancy(
      db,
      repos,
      'p1',
      'preg-1',
      'delivered',
      ctx,
      '2026-09-20T10:00:00Z',
    )
    expect(result.transitions.map((t) => t.stateCode)).toEqual(['accouchee'])
    expect(result.exited).toHaveLength(1)
    expect(result.exited[0]?.exitedAt).toBe('2026-09-20')
    expect(result.exited[0]?.outcome).toBe('ACCOUCHEMENT')
    const states = await readCurrentStates(db, repos, e)
    expect(states.find((s) => s.workflowCode === 'suivi')).toMatchObject({
      stateCode: 'accouchee',
      terminal: true,
    })
    expect(await findActiveEnrollment(db, repos, 'p1', 'cpn', 'preg-1')).toBeUndefined()
  })

  it('uses grossesse-interrompue for an abortion', async () => {
    await enrol()
    const result = await closeCpnPathwayForPregnancy(
      db,
      repos,
      'p1',
      'preg-1',
      'aborted',
      ctx,
      '2026-06-01T08:00:00Z',
    )
    expect(result.transitions.map((t) => t.stateCode)).toEqual(['grossesse-interrompue'])
    expect(result.exited[0]?.outcome).toBe('GROSSESSE_INTERROMPUE')
  })

  it('is a no-op when no open CPN enrolment matches the pregnancy', async () => {
    await enrol({ subjectId: 'other-preg' })
    const result = await closeCpnPathwayForPregnancy(db, repos, 'p1', 'preg-1', 'delivered', ctx)
    expect(result).toEqual({ transitions: [], exited: [] })
  })

  it('closes subject-less CPN enrolments so Accueil cannot chase them', async () => {
    await enrollPatient(db, repos, { patientId: 'p1', programId: 'cpn' }, ctx)
    const result = await closeCpnPathwayForPregnancy(db, repos, 'p1', 'preg-1', 'delivered', ctx)
    expect(result.exited).toHaveLength(1)
    expect(await findActiveEnrollment(db, repos, 'p1', 'cpn')).toBeUndefined()
  })
})
