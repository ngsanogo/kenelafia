// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_BOOKING_POLICY } from '@kenelafia/api-contract'
import {
  dismissGettingStarted,
  gettingStartedComplete,
  gettingStartedDismissed,
  gettingStartedSteps,
  type StartFacts,
} from './gettingStarted'

function facts(over: Partial<StartFacts> = {}): StartFacts {
  return {
    site: {},
    pricedMotives: 0,
    bookableAgendas: 0,
    activeTariffs: 0,
    clinicianAccounts: 0,
    verificationDeposited: false,
    canEditBooking: true,
    canEditSms: true,
    smsCredit: 0,
    ...over,
  }
}

const states = (f: StartFacts) =>
  Object.fromEntries(gettingStartedSteps(f).map((step) => [step.id, step.state]))

afterEach(() => localStorage.clear())

describe('the getting-started steps', () => {
  it('lists every step as to do for a facility just created, in the order of setting it up', () => {
    const steps = gettingStartedSteps(facts())
    expect(steps.map((s) => [s.id, s.state])).toEqual([
      ['contact', 'todo'],
      ['motives', 'todo'],
      ['agenda', 'todo'],
      ['tariffs', 'todo'],
      ['team', 'todo'],
      ['verification', 'todo'],
      ['directory', 'todo'],
      ['sms', 'todo'],
    ])
    expect(gettingStartedComplete(steps)).toBe(false)
  })

  it('counts the contact done only with an address, a city and a phone', () => {
    const site = { address: '1 rue du Fleuve', city: 'Ségou', phone: '+223 00 20 00 00' }
    expect(states(facts({ site })).contact).toBe('done')
    expect(states(facts({ site: { ...site, phone: '  ' } })).contact).toBe('todo')
    expect(states(facts({ site: { ...site, city: undefined } })).contact).toBe('todo')
  })

  it('marks each step done by its own fact', () => {
    const done = states(
      facts({
        site: {
          address: 'a',
          city: 'b',
          phone: 'c',
          verified: true,
          booking: { ...DEFAULT_BOOKING_POLICY, directoryListed: true },
          sms: { enabled: true } as StartFacts['site']['sms'],
        },
        pricedMotives: 1,
        bookableAgendas: 1,
        activeTariffs: 3,
        clinicianAccounts: 1,
        smsCredit: 50,
      }),
    )
    expect(done).toEqual({
      contact: 'done',
      motives: 'done',
      agenda: 'done',
      tariffs: 'done',
      team: 'done',
      verification: 'done',
      directory: 'done',
      sms: 'done',
    })
    expect(
      gettingStartedComplete(
        gettingStartedSteps(
          facts({
            site: {
              address: 'a',
              city: 'b',
              phone: 'c',
              verified: true,
              booking: { ...DEFAULT_BOOKING_POLICY, directoryListed: true },
              sms: { enabled: true } as StartFacts['site']['sms'],
            },
            pricedMotives: 1,
            bookableAgendas: 1,
            activeTariffs: 3,
            clinicianAccounts: 1,
            smsCredit: 50,
          }),
        ),
      ),
    ).toBe(true)
  })

  it('keeps the list open while verification waits on the operator', () => {
    const steps = gettingStartedSteps(
      facts({
        site: {
          address: 'a',
          city: 'b',
          phone: 'c',
          booking: { ...DEFAULT_BOOKING_POLICY, directoryListed: true },
          sms: { enabled: true } as StartFacts['site']['sms'],
        },
        pricedMotives: 1,
        bookableAgendas: 1,
        activeTariffs: 1,
        clinicianAccounts: 1,
        verificationDeposited: true,
        smsCredit: 10,
      }),
    )
    expect(steps.find((s) => s.id === 'verification')?.state).toBe('waiting')
    expect(gettingStartedComplete(steps)).toBe(false)
  })

  it('refuses SMS as done when enabled without credit, and motives without a tariff', () => {
    expect(
      states(
        facts({
          site: { sms: { enabled: true } as StartFacts['site']['sms'] },
          smsCredit: 0,
          pricedMotives: 0,
        }),
      ).sms,
    ).toBe('todo')
    expect(states(facts({ pricedMotives: 0 })).motives).toBe('todo')
    expect(states(facts({ pricedMotives: 2 })).motives).toBe('done')
    expect(states(facts({ bookableAgendas: 0 })).agenda).toBe('todo')
    expect(states(facts({ bookableAgendas: 1 })).agenda).toBe('done')
  })

  it('leaves out a step this person may not read or act on, instead of asking for it', () => {
    const ids = gettingStartedSteps(
      facts({
        pricedMotives: null,
        bookableAgendas: null,
        activeTariffs: null,
        clinicianAccounts: null,
        verificationDeposited: null,
        canEditBooking: false,
        canEditSms: false,
        smsCredit: null,
      }),
    ).map((s) => s.id)
    expect(ids).toEqual(['contact'])
    // Verified, the verification step shows done whoever looks.
    expect(
      gettingStartedSteps(facts({ site: { verified: true }, verificationDeposited: null })).find(
        (s) => s.id === 'verification',
      )?.state,
    ).toBe('done')
  })

  it('opens the right place for each step', () => {
    const targets = Object.fromEntries(gettingStartedSteps(facts()).map((s) => [s.id, s.target]))
    expect(targets).toEqual({
      contact: { kind: 'settings', section: 'contact' },
      motives: { kind: 'settings', section: 'agenda-setup' },
      agenda: { kind: 'settings', section: 'agenda-setup' },
      tariffs: { kind: 'module', module: 'billing' },
      team: { kind: 'settings', section: 'users' },
      verification: { kind: 'settings', section: 'verification' },
      directory: { kind: 'settings', section: 'agenda-setup' },
      sms: { kind: 'settings', section: 'sms' },
    })
  })

  it('remembers a dismissal per facility on this workstation', () => {
    expect(gettingStartedDismissed('site-a')).toBe(false)
    dismissGettingStarted('site-a')
    expect(gettingStartedDismissed('site-a')).toBe(true)
    expect(gettingStartedDismissed('site-b')).toBe(false)
  })
})
