import { describe, expect, it } from 'vitest'
import { APPOINTMENT_OCCUPYING_STATUSES } from '@kenelafia/api-contract'
import type { Appointment, AppointmentStatus, PractitionerUnavailability } from './entities'
import { findResourceConflicts, findSlotConflicts, findUnavailabilityConflicts } from './appointmentSlot'

const DR_A = 'user-a'
const DR_B = 'user-b'

function unavail(
  over: Partial<PractitionerUnavailability> & { id: string },
): PractitionerUnavailability {
  return {
    kind: 'PractitionerUnavailability',
    practitionerId: DR_A,
    start: '2026-07-16T09:00:00',
    end: '2026-07-16T12:00:00',
    siteId: 'site-1',
    version: 1,
    updatedAtHlc: '000000000000001:00001:dev',
    deletedAt: null,
    del: 0,
    ...over,
  } as PractitionerUnavailability
}

function appt(over: Partial<Appointment> & { id: string }): Appointment {
  return {
    kind: 'Appointment',
    patientId: 'pat-1',
    practitionerId: DR_A,
    programId: 'general-medicine',
    scheduledStart: '2026-07-16T09:00:00',
    status: 'booked',
    siteId: 'site-1',
    version: 1,
    updatedAtHlc: '000000000000001:00001:dev',
    deletedAt: null,
    del: 0,
    ...over,
  } as Appointment
}

describe('the occupying statuses the contract names', () => {
  it('are statuses an appointment can carry', () => {
    // Compile-fails if the contract names a status the entity lacks.
    const statuses: readonly AppointmentStatus[] = APPOINTMENT_OCCUPYING_STATUSES
    expect(statuses).toEqual(['booked', 'checked-in'])
  })
})

describe('findSlotConflicts', () => {
  const candidate = { practitionerId: DR_A, start: '2026-07-16T09:00:00', end: '2026-07-16T09:30:00' }

  it('flags an overlap for THE SAME practitioner', () => {
    const rows = [appt({ id: 'x', scheduledStart: '2026-07-16T09:15:00' })]
    expect(findSlotConflicts(candidate, rows).map((a) => a.id)).toEqual(['x'])
  })

  it('ignores ANOTHER practitioner at the same time (two doctors consulting in parallel)', () => {
    const rows = [appt({ id: 'x', practitionerId: DR_B, scheduledStart: '2026-07-16T09:15:00' })]
    expect(findSlotConflicts(candidate, rows)).toEqual([])
  })

  it('ignores cancelled, no-show or completed appointments (the slot is free)', () => {
    const rows = [
      appt({ id: 'a', status: 'cancelled', scheduledStart: '2026-07-16T09:05:00' }),
      appt({ id: 'b', status: 'no-show', scheduledStart: '2026-07-16T09:05:00' }),
      appt({ id: 'c', status: 'completed', scheduledStart: '2026-07-16T09:05:00' }),
    ]
    expect(findSlotConflicts(candidate, rows)).toEqual([])
  })

  it('flags an already CHECKED-IN appointment (the practitioner really is busy)', () => {
    const rows = [appt({ id: 'x', status: 'checked-in', scheduledStart: '2026-07-16T09:05:00' })]
    expect(findSlotConflicts(candidate, rows).map((a) => a.id)).toEqual(['x'])
  })

  it('does not flag itself when an appointment is being moved', () => {
    const rows = [appt({ id: 'self', scheduledStart: '2026-07-16T09:00:00' })]
    expect(findSlotConflicts({ ...candidate, excludeAppointmentId: 'self' }, rows)).toEqual([])
  })

  it('sorts conflicts from earliest to latest', () => {
    const rows = [
      appt({ id: 'tard', scheduledStart: '2026-07-16T09:20:00' }),
      appt({ id: 'tot', scheduledStart: '2026-07-16T08:50:00' }),
    ]
    expect(findSlotConflicts(candidate, rows).map((a) => a.id)).toEqual(['tot', 'tard'])
  })

  it('accounts for the DURATION of the existing appointment, not just its start time', () => {
    const rows = [
      appt({ id: 'long', scheduledStart: '2026-07-16T08:30:00', scheduledEnd: '2026-07-16T09:30:00' }),
    ]
    expect(findSlotConflicts(candidate, rows).map((a) => a.id)).toEqual(['long'])
  })

  it('applies the default duration to a legacy appointment with no end', () => {
    const rows = [appt({ id: 'legacy', scheduledStart: '2026-07-16T08:45:00' })] // → ends 09:15
    expect(findSlotConflicts(candidate, rows).map((a) => a.id)).toEqual(['legacy'])
  })
})

describe('findResourceConflicts (#39)', () => {
  const candidate = {
    practitionerId: DR_A,
    resourceId: 'room-2',
    start: '2026-07-16T09:00:00',
    end: '2026-07-16T09:30:00',
  }

  it('finds an overlapping appointment on the SAME resource, whatever the practitioner', () => {
    const rows = [
      appt({
        id: 'x',
        practitionerId: DR_B,
        resourceId: 'room-2',
        scheduledStart: '2026-07-16T09:15:00',
      }),
    ]
    expect(findResourceConflicts(candidate, rows).map((a) => a.id)).toEqual(['x'])
  })

  it('ignores appointments in another room', () => {
    const rows = [appt({ id: 'x', resourceId: 'room-3', scheduledStart: '2026-07-16T09:15:00' })]
    expect(findResourceConflicts(candidate, rows)).toEqual([])
  })

  it('returns nothing when the candidate books no resource ("no room" is not a clash)', () => {
    const rows = [appt({ id: 'x', resourceId: 'room-2', scheduledStart: '2026-07-16T09:15:00' })]
    expect(findResourceConflicts({ ...candidate, resourceId: undefined }, rows)).toEqual([])
  })

  it('does not flag a cancelled/no-show occupant (frees the room)', () => {
    const rows = [
      appt({
        id: 'x',
        resourceId: 'room-2',
        status: 'cancelled',
        scheduledStart: '2026-07-16T09:15:00',
      }),
    ]
    expect(findResourceConflicts(candidate, rows)).toEqual([])
  })

  it('never conflicts with the appointment being rescheduled', () => {
    const rows = [appt({ id: 'self', resourceId: 'room-2', scheduledStart: '2026-07-16T09:15:00' })]
    expect(findResourceConflicts({ ...candidate, excludeAppointmentId: 'self' }, rows)).toEqual([])
  })
})

describe('findUnavailabilityConflicts (#211)', () => {
  const start = '2026-07-16T10:00:00'
  const end = '2026-07-16T10:30:00'

  it('refuses a slot that falls inside a declared window', () => {
    const windows = [unavail({ id: 'w1', start: '2026-07-16T09:00:00', end: '2026-07-16T12:00:00' })]
    expect(findUnavailabilityConflicts(DR_A, start, end, windows).map((w) => w.id)).toEqual(['w1'])
  })

  it('refuses a slot that merely straddles the edge of a window (partial overlap)', () => {
    const windows = [unavail({ id: 'w1', start: '2026-07-16T10:15:00', end: '2026-07-16T11:00:00' })]
    expect(findUnavailabilityConflicts(DR_A, start, end, windows).map((w) => w.id)).toEqual(['w1'])
  })

  it('allows a slot that ends exactly when the window starts (half-open, back-to-back)', () => {
    const windows = [unavail({ id: 'w1', start: end, end: '2026-07-16T11:00:00' })]
    expect(findUnavailabilityConflicts(DR_A, start, end, windows)).toEqual([])
  })

  it('allows a slot that starts exactly when the window ends (half-open, back-to-back)', () => {
    const windows = [unavail({ id: 'w1', start: '2026-07-16T09:00:00', end: start })]
    expect(findUnavailabilityConflicts(DR_A, start, end, windows)).toEqual([])
  })

  it("ignores another practitioner's window (the block is per-practitioner)", () => {
    const windows = [
      unavail({
        id: 'w1',
        practitionerId: DR_B,
        start: '2026-07-16T09:00:00',
        end: '2026-07-16T12:00:00',
      }),
    ]
    expect(findUnavailabilityConflicts(DR_A, start, end, windows)).toEqual([])
  })

  it('returns every overlapping window, earliest first', () => {
    const windows = [
      unavail({ id: 'late', start: '2026-07-16T10:20:00', end: '2026-07-16T11:00:00' }),
      unavail({ id: 'early', start: '2026-07-16T09:45:00', end: '2026-07-16T10:10:00' }),
    ]
    expect(findUnavailabilityConflicts(DR_A, start, end, windows).map((w) => w.id)).toEqual([
      'early',
      'late',
    ])
  })
})

/** Every order of three items — a sort that only looks right for one input cannot pass. */
const PERMUTATIONS = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
]

describe('conflicts and unavailabilities come earliest first, whatever order they arrive in', () => {
  const candidate = {
    practitionerId: DR_A,
    resourceId: 'room-2',
    start: '2026-07-16T09:00:00',
    end: '2026-07-16T10:00:00',
  }
  const appointments = [
    appt({ id: 'first', scheduledStart: '2026-07-16T08:50:00', resourceId: 'room-2' }),
    appt({ id: 'second', scheduledStart: '2026-07-16T09:10:00', resourceId: 'room-2' }),
    appt({ id: 'third', scheduledStart: '2026-07-16T09:40:00', resourceId: 'room-2' }),
  ]
  const windows = [
    unavail({ id: 'first', start: '2026-07-16T08:00:00', end: '2026-07-16T09:10:00' }),
    unavail({ id: 'second', start: '2026-07-16T09:20:00', end: '2026-07-16T09:30:00' }),
    unavail({ id: 'third', start: '2026-07-16T09:50:00', end: '2026-07-16T11:00:00' }),
  ]

  it.each(PERMUTATIONS)('practitioner conflicts given in order %j', (...order) => {
    const conflicts = findSlotConflicts(
      candidate,
      order.map((i) => appointments[i]),
    )

    expect(conflicts.map((a) => a.id)).toEqual(['first', 'second', 'third'])
  })

  it.each(PERMUTATIONS)('room conflicts given in order %j', (...order) => {
    const conflicts = findResourceConflicts(
      candidate,
      order.map((i) => appointments[i]),
    )

    expect(conflicts.map((a) => a.id)).toEqual(['first', 'second', 'third'])
  })

  it.each(PERMUTATIONS)('unavailabilities given in order %j', (...order) => {
    const found = findUnavailabilityConflicts(
      DR_A,
      candidate.start,
      candidate.end,
      order.map((i) => windows[i]),
    )

    expect(found.map((w) => w.id)).toEqual(['first', 'second', 'third'])
  })
})

describe('the appointment being moved, and appointments without a room', () => {
  const candidate = {
    practitionerId: DR_A,
    resourceId: 'room-2',
    start: '2026-07-16T09:00:00',
    end: '2026-07-16T09:30:00',
    excludeAppointmentId: 'moved',
  }

  it('reports the other clashing appointment of the practitioner, never the one being moved', () => {
    const rows = [appt({ id: 'moved' }), appt({ id: 'other' })]

    expect(findSlotConflicts(candidate, rows).map((a) => a.id)).toEqual(['other'])
  })

  it('reports the other clashing appointment of the room, never the one being moved', () => {
    const rows = [
      appt({ id: 'moved', resourceId: 'room-2' }),
      appt({ id: 'other', resourceId: 'room-2' }),
    ]

    expect(findResourceConflicts(candidate, rows).map((a) => a.id)).toEqual(['other'])
  })

  it('sees no room clash between a slot without a room and an appointment without one', () => {
    const roomless = { practitionerId: DR_A, start: candidate.start, end: candidate.end }

    expect(findResourceConflicts(roomless, [appt({ id: 'no-room' })])).toEqual([])
  })
})
