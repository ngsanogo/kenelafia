// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { Appointment, Patient } from '@kenelafia/domain/entities'
import { S } from '@/i18n'
import { DayRegister, registerOrder, registerRows, unavailabilityOnDay } from './DayRegister'

function appt(id: string, time: string, status: Appointment['status'] = 'booked'): Appointment {
  return {
    id,
    kind: 'Appointment',
    patientId: `p-${id}`,
    programId: 'general-medicine',
    scheduledStart: `2026-10-13T${time}:00`,
    status,
  } as Appointment
}

function patient(id: string, family: string, given: string): Patient {
  return { id: `p-${id}`, kind: 'Patient', family, given: [given] } as unknown as Patient
}

describe('registerRows', () => {
  it('orders by time, heads each half-day once, and draws "now" before the first thing to come', () => {
    const rows = registerRows(
      [appt('b', '14:00'), appt('a', '08:30'), appt('c', '10:00')],
      [{ id: 'u', practitionerId: 'x', start: '2026-10-13T12:00', end: '2026-10-13T13:00' }],
      '09:15',
    )
    expect(rows.map((r) => (r.kind === 'appointment' ? r.appointment.id : r.kind))).toEqual([
      'group',
      'a',
      'now',
      'c',
      'unavailable',
      'group',
      'b',
    ])
  })

  it('puts "now" last when the whole day is behind, and nowhere on another day', () => {
    expect(registerRows([appt('a', '08:30')], [], '18:00').map((r) => r.kind)).toEqual([
      'group',
      'appointment',
      'now',
    ])
    expect(registerRows([appt('a', '08:30')], [], null).some((r) => r.kind === 'now')).toBe(false)
  })
})

describe('registerOrder', () => {
  it('orders same-time appointments by clinician, then patient, whatever the store returned', () => {
    const rows = [
      { ...appt('c', '09:00'), practitionerId: 'u2' },
      { ...appt('b', '09:00'), practitionerId: 'u1' },
      { ...appt('a', '09:00'), practitionerId: 'u1' },
      appt('d', '08:30'),
    ]
    const patients = new Map([
      ['p-a', patient('a', 'Touré', 'Awa')],
      ['p-b', patient('b', 'Cissé', 'Oumou')],
      ['p-c', patient('c', 'Bah', 'Fanta')],
    ])
    const names = new Map([
      ['u1', 'Dr Médecin'],
      ['u2', 'Mme Sage-femme'],
    ])
    expect([...rows].sort(registerOrder(patients, names)).map((r) => r.id)).toEqual(['d', 'b', 'a', 'c'])
    expect(
      [...rows]
        .reverse()
        .sort(registerOrder(patients, names))
        .map((r) => r.id),
    ).toEqual(['d', 'b', 'a', 'c'])
  })
})

describe('unavailabilityOnDay', () => {
  it('cuts a window crossing days to the day shown', () => {
    const w = { id: 'u', practitionerId: 'x', start: '2026-10-12T14:00', end: '2026-10-14T10:00' }
    expect(unavailabilityOnDay([w], '2026-10-12')[0]).toMatchObject({
      start: '2026-10-12T14:00',
      end: '2026-10-12T23:59',
    })
    expect(unavailabilityOnDay([w], '2026-10-13')[0]).toMatchObject({
      start: '2026-10-13T00:00',
      end: '2026-10-13T23:59',
    })
    expect(unavailabilityOnDay([w], '2026-10-15')).toEqual([])
  })
})

describe('DayRegister', () => {
  afterEach(cleanup)

  const rows = [appt('a', '08:30', 'checked-in'), appt('b', '09:00'), appt('c', '09:30')]
  const patients = new Map(
    [
      patient('a', 'Konaté', 'Aïssata'),
      patient('b', 'Kouyaté-Traoré', 'Fatoumata Binta'),
      patient('c', 'Diallo', 'Awa'),
    ].map((p) => [p.id, p] as const),
  )

  function renderRegister(selectedId: string | null, onSelect = vi.fn(), onActivate = vi.fn()) {
    render(
      <DayRegister
        appointments={rows}
        unavailability={[]}
        patients={patients}
        practitionerNames={new Map()}
        showPractitioner={false}
        selectedId={selectedId}
        now={null}
        onSelect={onSelect}
        onActivate={onActivate}
      />,
    )
    return { onSelect, onActivate }
  }

  it('writes the whole name and the status in words', () => {
    renderRegister(null)
    expect(screen.getByRole('button', { name: /Kouyaté-Traoré Fatoumata Binta/ })).toBeInTheDocument()
    expect(screen.getAllByText(S.appointment.statusBooked)).toHaveLength(2)
  })

  it('keeps one tab stop, moves with the arrows and acts on Enter', () => {
    const { onSelect, onActivate } = renderRegister('b')
    const names = rows.map((r) =>
      screen.getByRole('button', { name: new RegExp(patients.get(r.patientId)!.family) }),
    )
    expect(names.map((b) => b.tabIndex)).toEqual([-1, 0, -1])
    fireEvent.keyDown(names[1], { key: 'ArrowDown' })
    expect(onSelect).toHaveBeenLastCalledWith(rows[2])
    fireEvent.keyDown(names[1], { key: 'Home' })
    expect(onSelect).toHaveBeenLastCalledWith(rows[0])
    fireEvent.keyDown(names[1], { key: 'Enter' })
    expect(onActivate).toHaveBeenCalledWith(rows[1])
  })
})
