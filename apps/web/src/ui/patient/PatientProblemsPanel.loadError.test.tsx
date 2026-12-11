// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { PatientProblemsPanel } from './PatientProblemsPanel'

/** A failed read must not look like "no diagnoses". */

const listPatientProblems = vi.hoisted(() => vi.fn())
vi.mock('@/repo/patientProblems', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/patientProblems')>()),
  listPatientProblems,
}))

const rt = { db: {}, repos: {} } as unknown as AppRuntime
const session = {
  user: { role: 'Physician', id: 'u1', username: 'doc', name: 'Dr' },
  ctx: { role: 'Physician', userId: 'u1', siteId: 's1', deviceId: 'd1' },
  permissionOverrides: undefined,
} as unknown as Session

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('PatientProblemsPanel — a read failure must not read as "no diagnoses"', () => {
  it('shows a loading skeleton (not empty) while the read is pending', async () => {
    let resolve!: (v: never[]) => void
    listPatientProblems.mockReturnValue(
      new Promise((r) => {
        resolve = r
      }),
    )
    render(<PatientProblemsPanel rt={rt} session={session} patientId="patient-1" />)
    expect(screen.getByText(S.patient.problemsTitle)).toBeInTheDocument()
    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    resolve([])
    await waitFor(() => expect(screen.getByText(S.patient.problemsEmpty)).toBeInTheDocument())
  })

  it('shows the load error when the read throws', async () => {
    listPatientProblems.mockRejectedValue(new Error('db closed'))
    render(<PatientProblemsPanel rt={rt} session={session} patientId="patient-1" />)
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())
    expect(screen.getByRole('alert')).toHaveTextContent(S.patient.problemsLoadError)
    expect(screen.getByText(S.patient.problemsTitle)).toBeInTheDocument()
  })

  it('shows the empty copy (still titled) when the read genuinely returns nothing', async () => {
    listPatientProblems.mockResolvedValue([])
    render(<PatientProblemsPanel rt={rt} session={session} patientId="patient-1" />)
    await waitFor(() => expect(listPatientProblems).toHaveBeenCalled())
    expect(await screen.findByText(S.patient.problemsEmpty)).toBeInTheDocument()
    expect(screen.getByText(S.patient.problemsTitle)).toBeInTheDocument()
  })
})
