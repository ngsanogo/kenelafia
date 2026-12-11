import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { verifyReportIntegrity } from '@/reports/clinicalReport'
import {
  amendReport,
  coSignReport,
  createReportDraft,
  DEFAULT_REPORT_TITLE,
  EmptyReportError,
  finalizeReport,
  isLetter,
  isReportSuperseded,
  listDraftReports,
  MissingRecipientError,
  countDraftReports,
  listFinalReports,
  listPatientReports,
  listReportsForEncounter,
  ReportAlreadyAmendedError,
  ReportAlreadyCoSignedError,
  ReportNotDraftError,
  ReportNotFinalError,
  SelfCoSignError,
  updateReportDraft,
} from './reports'

let db: KenelafiaDB
let repos: Repositories
let counter = 0
let patientId: string

const AUTHOR = 'author-1'
const SENIOR = 'senior-1'

const ctx: WriteContext = { siteId: 'site-1', deviceId: 'device-1', userId: AUTHOR, role: 'Physician' }
const seniorCtx: WriteContext = { ...ctx, userId: SENIOR, role: 'Physician' }

async function seedSite() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'Cabinet',
    codePrefix: 'CAB',
    createdAt: nowIso(),
    enrolledBy: AUTHOR,
  }
  await db.singletons.put(site)
}

async function seedUser(id: string, name: string, role: WriteContext['role']) {
  await repos.users.create({ id, name, username: id, role }, { ...ctx, userId: id, role })
}

beforeEach(async () => {
  db = openDb(`test-reports-${counter++}`)
  // Without a DEK the repository writes in plaintext and every sealed field reads back fine,
  // which would keep this suite green on broken production code.
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seedSite()
  await seedUser(AUTHOR, 'Dr Alpha', 'Physician')
  await seedUser(SENIOR, 'Dr Séni', 'Physician')
  const p = await repos.patients.create(
    {
      family: 'Traoré',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1992-05-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
})
afterEach(async () => {
  await db.delete()
})

describe('createReportDraft', () => {
  it('creates a draft with the author name snapshot and default title', async () => {
    const r = await createReportDraft(db, repos, { patientId, encounterId: 'enc-1' }, ctx)
    expect(r.status).toBe('draft')
    expect(r.authorId).toBe(AUTHOR)
    expect(r.authorName).toBe('Dr Alpha')
    expect(r.title).toBe(DEFAULT_REPORT_TITLE)
    expect(r.signature).toBeUndefined()
    expect((await listDraftReports(db, repos)).map((x) => x.id)).toEqual([r.id])
  })

  it('is forbidden for a cashier (no report:write)', async () => {
    await expect(
      createReportDraft(db, repos, { patientId }, { ...ctx, role: 'Cashier' }),
    ).rejects.toThrow(/not authorized for role/)
  })
})

describe('updateReportDraft', () => {
  it('edits the narrative while draft', async () => {
    const r = await createReportDraft(db, repos, { patientId }, ctx)
    const up = await updateReportDraft(db, repos, r.id, { narrative: 'Patient stable.' }, ctx)
    expect(up.narrative).toBe('Patient stable.')
  })

  it('refuses to edit a finalized report (immutable)', async () => {
    const r = await createReportDraft(db, repos, { patientId, narrative: 'RAS.' }, ctx)
    await finalizeReport(db, repos, r.id, {}, ctx)
    await expect(
      updateReportDraft(db, repos, r.id, { narrative: 'changement' }, ctx),
    ).rejects.toBeInstanceOf(ReportNotDraftError)
  })
})

describe('finalizeReport (signature)', () => {
  it('signs the report: status final, signature bound to a verifiable content hash', async () => {
    const r = await createReportDraft(db, repos, { patientId, narrative: 'Conclusion clinique.' }, ctx)
    const final = await finalizeReport(db, repos, r.id, { contentSnapshot: '{"obs":[]}' }, ctx)
    expect(final.status).toBe('final')
    expect(final.finalizedAt).toBeTruthy()
    expect(final.signature?.signatoryId).toBe(AUTHOR)
    expect(final.signature?.signatoryName).toBe('Dr Alpha')
    expect(final.signature?.signatoryRole).toBe('Physician')
    expect(final.signature?.contentHash).toMatch(/^[0-9a-f]{64}$/)
    expect(await verifyReportIntegrity(final)).toBe(true)
    // Leaves the draft worklist, joins the finalized board.
    expect(await listDraftReports(db, repos)).toEqual([])
    expect((await listFinalReports(db, repos)).map((x) => x.id)).toEqual([final.id])
  })

  it('sealing NEUTRALIZES a cleartext out-of-band write: the real narrative is what comes back', async () => {
    const r = await createReportDraft(db, repos, { patientId, narrative: 'Conclusion.' }, ctx)
    const final = await finalizeReport(db, repos, r.id, {}, ctx)

    // A cleartext write to `narrative` bypasses every domain guard; once sealed, that column is
    // not the source of truth — `hydrate` merges the decrypted fields over it, so the forged value
    // is silently overwritten on read.
    await db.clinicalReports.update(final.id, { narrative: 'Narratif falsifié.' })
    const readBack = await repos.reports.get(final.id)
    expect(readBack?.narrative).toBe('Conclusion.')
    expect(await verifyReportIntegrity(readBack!)).toBe(true)
  })

  it('detects tampering: RE-SEALING a modified narrative still fails the integrity check', async () => {
    const r = await createReportDraft(db, repos, { patientId, narrative: 'Conclusion.' }, ctx)
    const final = await finalizeReport(db, repos, r.id, {}, ctx)

    // Someone holding the session DEK can re-seal a modified narrative through the repository; the
    // envelope stays valid, so only the signature taken at finalization over the original text can
    // detect it — which is what `verifyReportIntegrity` checks.
    await repos.reports.update(final.id, { narrative: 'Narratif falsifié.' }, ctx)
    const tampered = await repos.reports.get(final.id)
    expect(tampered?.narrative).toBe('Narratif falsifié.')
    expect(await verifyReportIntegrity(tampered!)).toBe(false)
  })

  it('refuses to sign an empty narrative', async () => {
    const r = await createReportDraft(db, repos, { patientId, narrative: '   ' }, ctx)
    await expect(finalizeReport(db, repos, r.id, {}, ctx)).rejects.toBeInstanceOf(EmptyReportError)
  })

  it('refuses to finalize twice', async () => {
    const r = await createReportDraft(db, repos, { patientId, narrative: 'RAS.' }, ctx)
    await finalizeReport(db, repos, r.id, {}, ctx)
    await expect(finalizeReport(db, repos, r.id, {}, ctx)).rejects.toBeInstanceOf(ReportNotDraftError)
  })
})

describe('coSignReport', () => {
  async function finalized() {
    const r = await createReportDraft(db, repos, { patientId, narrative: 'RAS.' }, ctx)
    return finalizeReport(db, repos, r.id, {}, ctx)
  }

  it('a senior co-signs, sealing the same content hash', async () => {
    const final = await finalized()
    const co = await coSignReport(db, repos, final.id, seniorCtx)
    expect(co.coSignature?.signatoryId).toBe(SENIOR)
    expect(co.coSignature?.signatoryName).toBe('Dr Séni')
    expect(co.coSignature?.contentHash).toBe(final.signature?.contentHash)
    // coSignedBy mirrors the sealed signatoryId: report:cosign gates on it, and the read path
    // checks it before rendering the co-signature.
    expect(co.coSignedBy).toBe(SENIOR)
  })

  it('refuses a self co-signature (author = co-signer)', async () => {
    const final = await finalized()
    await expect(coSignReport(db, repos, final.id, ctx)).rejects.toBeInstanceOf(SelfCoSignError)
  })

  it('refuses a second co-signature', async () => {
    const final = await finalized()
    await coSignReport(db, repos, final.id, seniorCtx)
    await expect(coSignReport(db, repos, final.id, seniorCtx)).rejects.toBeInstanceOf(
      ReportAlreadyCoSignedError,
    )
  })

  it('refuses to co-sign a draft', async () => {
    const r = await createReportDraft(db, repos, { patientId, narrative: 'RAS.' }, ctx)
    await expect(coSignReport(db, repos, r.id, seniorCtx)).rejects.toBeInstanceOf(ReportNotFinalError)
  })

  it('is forbidden for a nurse (report:write but no report:cosign)', async () => {
    const final = await finalized()
    await seedUser('nurse-1', 'Infirmière', 'Nurse')
    await expect(
      coSignReport(db, repos, final.id, { ...ctx, userId: 'nurse-1', role: 'Nurse' }),
    ).rejects.toThrow(/not authorized for role/)
  })
})

describe('amendReport', () => {
  it('creates a new draft superseding the finalized report (append-only correction)', async () => {
    const r = await createReportDraft(db, repos, { patientId, narrative: 'Version 1.' }, ctx)
    const final = await finalizeReport(db, repos, r.id, {}, ctx)
    const amendment = await amendReport(db, repos, final.id, ctx)
    expect(amendment.status).toBe('draft')
    expect(amendment.supersedes).toBe(final.id)
    expect(amendment.narrative).toBe('Version 1.') // pre-filled from the original
    expect(await isReportSuperseded(db, final.id)).toBe(true)
    // The original stays intact (never overwritten).
    const original = await repos.reports.get(final.id)
    expect(original?.status).toBe('final')
  })

  it('refuses to amend a draft', async () => {
    const r = await createReportDraft(db, repos, { patientId, narrative: 'RAS.' }, ctx)
    await expect(amendReport(db, repos, r.id, ctx)).rejects.toBeInstanceOf(ReportNotFinalError)
  })

  it('refuses to amend twice (amend the latest version)', async () => {
    const r = await createReportDraft(db, repos, { patientId, narrative: 'RAS.' }, ctx)
    const final = await finalizeReport(db, repos, r.id, {}, ctx)
    await amendReport(db, repos, final.id, ctx)
    await expect(amendReport(db, repos, final.id, ctx)).rejects.toBeInstanceOf(ReportAlreadyAmendedError)
  })
})

/**
 * A referral or counter-referral letter is a report addressed to someone: signing it without its
 * recipient would print a letter nobody can route, so the repository refuses, whatever the screen.
 */
describe('letters', () => {
  async function letterDraft(recipient?: string) {
    return createReportDraft(
      db,
      repos,
      {
        patientId,
        encounterId: 'enc-1',
        purpose: 'referral',
        title: 'Lettre de référence',
        ...(recipient !== undefined ? { recipient } : {}),
      },
      ctx,
    )
  }

  it('keeps a consultation report free of any letter field', async () => {
    const r = await createReportDraft(db, repos, { patientId, purpose: 'consultation' }, ctx)
    expect(r).not.toHaveProperty('purpose')
    expect(r).not.toHaveProperty('recipient')
    expect(isLetter(r)).toBe(false)
  })

  it('refuses to sign a letter without its recipient, and signs it once it has one', async () => {
    const draft = await letterDraft('   ')
    expect(isLetter(draft)).toBe(true)
    expect(draft).not.toHaveProperty('recipient')
    await updateReportDraft(db, repos, draft.id, { narrative: 'Bilan cardiologique demandé.' }, ctx)
    await expect(finalizeReport(db, repos, draft.id, {}, ctx)).rejects.toBeInstanceOf(
      MissingRecipientError,
    )

    await updateReportDraft(db, repos, draft.id, { recipient: ' Hôpital de district A ' }, ctx)
    const signed = await finalizeReport(db, repos, draft.id, {}, ctx)
    expect(signed).toMatchObject({ status: 'final', recipient: 'Hôpital de district A' })
    expect(await verifyReportIntegrity(signed)).toBe(true)
  })

  it('never erases a recipient with a blank one', async () => {
    const draft = await letterDraft('Hôpital de district A')
    const kept = await updateReportDraft(db, repos, draft.id, { recipient: '' }, ctx)
    expect(kept.recipient).toBe('Hôpital de district A')
  })

  it('carries purpose and recipient into an amendment', async () => {
    const draft = await letterDraft('Hôpital de district A')
    await updateReportDraft(db, repos, draft.id, { narrative: 'Motif.' }, ctx)
    await finalizeReport(db, repos, draft.id, {}, ctx)
    const amendment = await amendReport(db, repos, draft.id, ctx)
    expect(amendment).toMatchObject({
      status: 'draft',
      purpose: 'referral',
      recipient: 'Hôpital de district A',
      supersedes: draft.id,
    })
  })
})

describe('list queries', () => {
  it('lists a patient reports (newest first) and an encounter reports', async () => {
    const a = await createReportDraft(db, repos, { patientId, encounterId: 'enc-1' }, ctx)
    const b = await createReportDraft(db, repos, { patientId, encounterId: 'enc-2' }, ctx)
    const patientReports = await listPatientReports(db, repos, patientId)
    expect(patientReports.map((x) => x.id)).toEqual([b.id, a.id])
    expect((await listReportsForEncounter(db, repos, 'enc-1')).map((x) => x.id)).toEqual([a.id])
  })

  /**
   * Pins that listings return the sealed fields (`title`, `narrative`), not just ids — comparing
   * only ids would stay green even if sealed fields came back `undefined`.
   */
  it('listings return the TEXT, not just ids (sealed round-trip)', async () => {
    const draft = await createReportDraft(
      db,
      repos,
      { patientId, encounterId: 'enc-9', title: 'CR de consultation', narrative: 'Texte réel.' },
      ctx,
    )

    // Ground truth: the text really is absent from the row at rest — the seal is not simulated.
    const raw = await db.clinicalReports.get(draft.id)
    expect(raw?.enc).toBeDefined()
    expect(raw?.narrative).toBeUndefined()
    expect(raw?.title).toBeUndefined()

    for (const listed of [
      (await listReportsForEncounter(db, repos, 'enc-9'))[0],
      (await listPatientReports(db, repos, patientId))[0],
      (await listDraftReports(db, repos))[0],
    ]) {
      expect(listed?.narrative).toBe('Texte réel.')
      expect(listed?.title).toBe('CR de consultation')
    }

    const final = await finalizeReport(db, repos, draft.id, {}, ctx)
    const signed = (await listFinalReports(db, repos))[0]
    expect(signed?.id).toBe(final.id)
    expect(signed?.narrative).toBe('Texte réel.')
    expect(signed?.title).toBe('CR de consultation')
    // The signature block is sealed too — the documents table prints the signatory from it.
    expect(signed?.signature?.signatoryName).toBeTruthy()
    expect(signed?.finalizedAt).toBeTruthy()
  })

  it('listDraftReports caps before hydrate (#45)', async () => {
    const created: string[] = []
    for (let i = 0; i < 8; i++) {
      const draft = await createReportDraft(
        db,
        repos,
        { patientId, encounterId: `enc-cap-${i}`, title: `Draft ${i}`, narrative: `n${i}` },
        ctx,
      )
      created.push(draft.id)
    }
    // Fresh database per test: exactly the eight drafts above, not "at least".
    expect(await countDraftReports(db)).toBe(8)

    const hydrateSpy = vi.spyOn(repos.reports, 'hydrateRows')
    const page = await listDraftReports(db, repos, 5)
    // The cap is applied BEFORE decryption — a hydrate-everything-then-slice implementation returns
    // the same five rows, so the length alone would not tell the two apart.
    expect(hydrateSpy).toHaveBeenCalledTimes(1)
    expect(hydrateSpy.mock.calls[0]?.[0]).toHaveLength(5)
    hydrateSpy.mockRestore()
    // ...and the five kept are the NEWEST, in order — not whichever five the index yielded first.
    expect(page.map((r) => r.id)).toEqual(created.slice(3).reverse())
    expect(page[0]?.title).toBe('Draft 7')
  })
})
