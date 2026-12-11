// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate, type Session } from '@/auth/session'
import { S } from '@/i18n'
import type { Patient } from '@kenelafia/domain/entities'
import { enrollPatient, recordTransition } from '@/repo/programs'
import { PathwaySection } from './PathwaySection'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'

/**
 * Pathway UI through the seal (`workflowCode`/`stateCode` live in the envelope). Also pins that
 * engine-written transitions show as system decisions.
 */

let openRuntimes: AppRuntime[] = []
const dbNames: string[] = []
let counter = 0

async function setup(): Promise<{ rt: AppRuntime; session: Session; patient: Patient }> {
  const dbName = `kenelafia-pathway-panel-test-${counter++}`
  dbNames.push(dbName)
  const rt = await createRuntime(dbName)
  openRuntimes.push(rt)
  const password = 'SecurePass2024!'
  const { site, user } = await enroll(rt, {
    siteName: 'CSCOM Test',
    codePrefix: 'CSK',
    userName: 'Sage-femme',
    username: 'sagefemme',
    role: 'Midwife',
    password,
  })
  const auth = await authenticate(rt, site, 'sagefemme', password)
  if (!auth?.session.dek) throw new Error('expected unlocked DEK')
  rt.keyProvider.setDek(auth.session.dek)
  rt.readGuard.set({ kind: 'session', ctx: { role: user.role } })
  const patient = await rt.repos.patients.create(
    {
      family: 'Diallo',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1996-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    auth.session.ctx,
  )
  return { rt, session: auth.session, patient }
}

afterEach(async () => {
  cleanup()
  for (const rt of openRuntimes) rt.db.close()
  openRuntimes = []
  await Promise.all(dbNames.splice(0).map((n) => Dexie.delete(n)))
})

describe('PathwaySection', () => {
  it('says so plainly when the patient has no open pathway', async () => {
    const { rt, session, patient } = await setup()
    render(<PathwaySection rt={rt} session={session} patientId={patient.id} />)
    expect(await screen.findByText(S.pathway.none)).toBeInTheDocument()
  })

  it('renders every workflow of an enrolment at its initial state, dated at enrolment', async () => {
    const { rt, session, patient } = await setup()
    await enrollPatient(
      rt.db,
      rt.repos,
      { patientId: patient.id, programId: 'cpn', subjectId: 'preg-1', enrolledAt: '2026-01-15' },
      session.ctx,
    )
    render(<PathwaySection rt={rt} session={session} patientId={patient.id} />)

    expect(await screen.findByText('Statut de suivi')).toBeInTheDocument()
    expect(screen.getByText('Inscrite')).toBeInTheDocument()
    expect(screen.getByText('Niveau de risque')).toBeInTheDocument()
    expect(screen.getByText('Bas risque')).toBeInTheDocument()
    expect(screen.getByText('Prophylaxie TPI-SP')).toBeInTheDocument()
    expect(screen.getAllByText(formatRecordedDate('2026-01-15')).length).toBeGreaterThan(0)
  })

  it('shows a state moved by a clinician, with its date', async () => {
    const { rt, session, patient } = await setup()
    const e = await enrollPatient(
      rt.db,
      rt.repos,
      { patientId: patient.id, programId: 'cpn', subjectId: 'preg-1', enrolledAt: '2026-01-15' },
      session.ctx,
    )
    await recordTransition(
      rt.db,
      rt.repos,
      {
        enrollmentId: e.id,
        workflowCode: 'risque',
        stateCode: 'eleve',
        effectiveAt: '2026-03-12',
      },
      session.ctx,
    )
    render(<PathwaySection rt={rt} session={session} patientId={patient.id} />)

    expect(await screen.findByText('Haut risque')).toBeInTheDocument()
    const riskRow = screen.getByText('Haut risque').closest('tr')!
    expect(within(riskRow).getByText(formatRecordedDate('2026-03-12'))).toBeInTheDocument()
    // Clinician move — no system badge.
    expect(screen.queryByText(S.pathway.bySystem)).not.toBeInTheDocument()
  })

  it('MARKS a state the system decided — automation must never pass for judgement', async () => {
    const { rt, session, patient } = await setup()
    const e = await enrollPatient(
      rt.db,
      rt.repos,
      { patientId: patient.id, programId: 'cpn', subjectId: 'preg-1' },
      session.ctx,
    )
    await recordTransition(
      rt.db,
      rt.repos,
      {
        enrollmentId: e.id,
        workflowCode: 'risque',
        stateCode: 'eleve',
        ruleCode: 'danger-convulsions',
      },
      session.ctx,
    )
    render(<PathwaySection rt={rt} session={session} patientId={patient.id} />)

    expect(await screen.findByText('Haut risque')).toBeInTheDocument()
    expect(screen.getAllByText(S.pathway.bySystem).length).toBeGreaterThan(0)
  })

  it('offers the change control to a writer', async () => {
    const { rt, session, patient } = await setup()
    await enrollPatient(
      rt.db,
      rt.repos,
      { patientId: patient.id, programId: 'cpn', subjectId: 'preg-1' },
      session.ctx,
    )
    render(<PathwaySection rt={rt} session={session} patientId={patient.id} />)
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: S.pathway.change }).length).toBe(4)
    })
  })

  it('warns when two open enrolments split one follow-up in two', async () => {
    const { rt, session, patient } = await setup()
    await enrollPatient(
      rt.db,
      rt.repos,
      { patientId: patient.id, programId: 'cpn', subjectId: 'preg-1' },
      session.ctx,
    )
    // Offline store cannot enforce uniqueness — panel must warn on a duplicate enrolment.
    await rt.repos.programEnrollments.create(
      { patientId: patient.id, programId: 'cpn', subjectId: 'preg-1', enrolledAt: '2026-01-20' },
      session.ctx,
    )
    render(<PathwaySection rt={rt} session={session} patientId={patient.id} />)
    expect(await screen.findByText(S.pathway.duplicateWarning)).toBeInTheDocument()
  })
})
