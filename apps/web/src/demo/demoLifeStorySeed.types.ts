import type { Encounter, InvoiceLine, ObservationValue } from '@kenelafia/domain/entities'

export interface DemoSeedCounters {
  pregnancies: number
  encounters: number
  observations: number
  appointments: number
  consents: number
  invoices: number
  payments: number
  allergies: number
}

export interface DemoSeedHelpers {
  at: (delta: number, h?: number) => string
  date: (delta: number) => string
  vitals: (
    enc: Encounter,
    when: string,
    obs: Record<string, ObservationValue>,
    pregnancyId?: string,
  ) => Promise<Record<string, ObservationValue>>
  visit: (
    patient: import('@kenelafia/domain/entities').Patient,
    typeCode: string,
    typeLabel: string,
    whenDelta: number,
    opts?: { pregnancy?: import('@kenelafia/domain/entities').Pregnancy; finish?: boolean },
  ) => Promise<Encounter>
  invoice: (
    patient: import('@kenelafia/domain/entities').Patient,
    lines: InvoiceLine[],
    encounterId?: string,
  ) => Promise<{ id: string }>
  pay: (
    invoiceId: string,
    method: 'cash' | 'mobile-money' | 'insurance-tp' | 'waiver',
    amountXof: number,
    reference?: string,
  ) => Promise<unknown>
  appointment: (
    patient: import('@kenelafia/domain/entities').Patient,
    programId: string,
    startDelta: number,
    status: 'booked' | 'checked-in' | 'completed' | 'cancelled' | 'no-show',
    encounterId?: string,
  ) => Promise<void>
  consent: (
    patient: import('@kenelafia/domain/entities').Patient,
    purpose: 'research' | 'care' | 'quality',
    decision: 'permit' | 'deny',
  ) => Promise<void>
  allergy: (patient: import('@kenelafia/domain/entities').Patient, allergenCode: string) => Promise<void>
  history: (enc: Encounter, conceptCode: string, codes: string[]) => Promise<void>
  diagnosis: (enc: Encounter, conceptCode: string, code: string) => Promise<void>
  bmi: (enc: Encounter, value: number) => Promise<void>
}
