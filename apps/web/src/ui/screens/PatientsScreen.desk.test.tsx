// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { PatientsScreen } from './PatientsScreen'
import { PatientIndex } from '@/repo/patientIndex'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { Role } from '@kenelafia/api-contract'

/**
 * Register actions match what the role can finish: create needs write; labour ward needs
 * clinical:read — not merely patient:read.
 */
afterEach(cleanup)

function renderAs(role: Role) {
  const rt = { patientIndex: new PatientIndex() } as unknown as AppRuntime
  const session = {
    user: { id: 'u-1', name: 'Agent', username: 'agent', role },
    ctx: { siteId: 'site-1', deviceId: 'device-1', userId: 'u-1', role },
  } as unknown as Session
  render(
    <PatientsScreen
      rt={rt}
      site={{ siteId: 'site-1', name: 'Cabinet' } as SiteSingleton}
      session={session}
      storage={null}
      nav={{ goTo: () => {}, dispatch: () => {} }}
      intent={null}
    />,
  )
}

describe('the patient register offers what the role can do', () => {
  it.each([
    ['Cashier', false, false],
    ['MedicalSecretary', true, false],
    ['Midwife', true, true],
  ] as const)('%s: new patient %s, labour ward %s', async (role, canCreate, seesWard) => {
    renderAs(role)

    expect(await screen.findByRole('heading', { name: S.patient.listTitle })).toBeInTheDocument()
    expect(screen.queryAllByRole('button', { name: S.patient.new })).toHaveLength(canCreate ? 1 : 0)
    expect(screen.queryAllByRole('button', { name: S.delivery.wardButton })).toHaveLength(
      seesWard ? 1 : 0,
    )
  })
})
