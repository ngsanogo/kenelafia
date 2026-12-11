import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_MARKER } from '@kenelafia/domain/demoData'
import { DEMO_PERSON_CREDENTIALS } from './config'
import { ensureDemoPatientLink } from './personAccount'

const linkPatientAccount = vi.fn()

vi.mock('@/api/facility', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/facility')>()
  return {
    ...actual,
    get linkPatientAccount() {
      return linkPatientAccount
    },
  }
})

describe('ensureDemoPatientLink', () => {
  beforeEach(() => {
    linkPatientAccount.mockReset()
    linkPatientAccount.mockResolvedValue(undefined)
  })

  it('links Aïssata Konaté to the demo person login', async () => {
    const konate = {
      id: 'patient-konate',
      family: 'Konaté',
      given: ['Aïssata'],
      adminNotes: DEMO_MARKER,
      phone: '+223 00 21 43 08',
    }
    const repos = {
      patients: {
        listActive: vi.fn().mockResolvedValue([konate, { id: 'other', family: 'Diallo', given: ['F'] }]),
      },
    }
    const result = await ensureDemoPatientLink(repos as never, 'demo-cdb')
    expect(result).toEqual({ linked: true, patientId: 'patient-konate' })
    expect(linkPatientAccount).toHaveBeenCalledWith(
      'demo-cdb',
      'patient-konate',
      DEMO_PERSON_CREDENTIALS.login,
    )
  })

  it('no-ops when Konaté is absent from the cohort', async () => {
    const repos = {
      patients: { listActive: vi.fn().mockResolvedValue([]) },
    }
    const result = await ensureDemoPatientLink(repos as never, 'demo-cdb')
    expect(result).toEqual({ linked: false })
    expect(linkPatientAccount).not.toHaveBeenCalled()
  })
})

describe('DEMO_PERSON_CREDENTIALS', () => {
  it('shares the staff demo password (one password to remember in the playbook)', async () => {
    const { DEMO_CREDENTIALS } = await import('./config')
    expect(DEMO_PERSON_CREDENTIALS.password).toBe(DEMO_CREDENTIALS.password)
    expect(DEMO_PERSON_CREDENTIALS.login).toBe('aissata')
  })
})
