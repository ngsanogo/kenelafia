// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { PatientHistoryPanel } from './PatientHistoryPanel'

const listPatientHistory = vi.hoisted(() => vi.fn())
vi.mock('@/repo/patientHistory', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/patientHistory')>()),
  listPatientHistory,
}))

const rt = { db: {}, repos: {} } as unknown as AppRuntime

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('PatientHistoryPanel — a read failure must not read as "no history"', () => {
  it('shows a loading skeleton (not empty) while the read is pending', async () => {
    let resolve!: (v: never[]) => void
    listPatientHistory.mockReturnValue(
      new Promise((r) => {
        resolve = r
      }),
    )
    render(<PatientHistoryPanel rt={rt} patientId="patient-1" />)
    expect(screen.getByText(S.history.title)).toBeInTheDocument()
    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    resolve([])
    await waitFor(() => expect(screen.queryByText(S.history.title)).toBeNull())
  })

  it('shows the load error when the read throws', async () => {
    listPatientHistory.mockRejectedValue(new Error('db closed'))
    render(<PatientHistoryPanel rt={rt} patientId="patient-1" />)
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())
    expect(screen.getByRole('alert')).toHaveTextContent(S.history.loadError)
  })
})
