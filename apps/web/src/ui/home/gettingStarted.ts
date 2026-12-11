import type { SiteSingleton } from '@kenelafia/domain/identity'

/**
 * The getting-started list of a facility's administrator: what a clinic still
 * has to set up before it runs, computed from what this workstation already holds. Pure, so each
 * rule is tested without a screen.
 *
 * A step marked `waiting` still blocks "complete": the facility cannot serve patients online until
 * the operator verifies it, and auto-dismiss must not hide that.
 */
type StartStepId =
  'contact' | 'motives' | 'agenda' | 'tariffs' | 'team' | 'verification' | 'directory' | 'sms'

/** `waiting`: done on the facility's side, waiting on someone else (the operator's check). */
type StartStepState = 'done' | 'waiting' | 'todo'

/** Where a step is completed: a Settings section, or a module's screen. */
export type StartStepTarget =
  { kind: 'settings'; section: string } | { kind: 'module'; module: 'billing' }

export interface StartStep {
  id: StartStepId
  state: StartStepState
  target: StartStepTarget
}

/**
 * What the list is computed from. A count is `null` when this person may not read it or not act
 * on it — the step is then left out rather than shown as a task they cannot do.
 */
export interface StartFacts {
  site: Pick<SiteSingleton, 'address' | 'city' | 'phone' | 'verified' | 'booking' | 'sms'>
  /** Active motives that name a tariff (public price + desk pricing). */
  pricedMotives: number | null
  /** Online-bookable agendas that also have at least one weekly hour. */
  bookableAgendas: number | null
  activeTariffs: number | null
  /** Active accounts whose role writes the clinical record (`clinical:write`). */
  clinicianAccounts: number | null
  /** A verification document is ready on the server; `null` when this person cannot deposit one. */
  verificationDeposited: boolean | null
  /** This person may change the booking policy (`directoryListed`) and the text-message settings. */
  canEditBooking: boolean
  canEditSms: boolean
  /**
   * Text-message credit left on the server; `null` when unread (offline / no right). SMS is done
   * only when enabled and this balance is greater than zero.
   */
  smsCredit: number | null
}

const filled = (value: string | undefined) => (value ?? '').trim() !== ''
const state = (done: boolean): StartStepState => (done ? 'done' : 'todo')
const settings = (section: string): StartStepTarget => ({ kind: 'settings', section })

export function gettingStartedSteps(facts: StartFacts): StartStep[] {
  const { site } = facts
  const smsEnabled = site.sms?.enabled === true
  const smsReady = smsEnabled && (facts.smsCredit ?? 0) > 0
  const steps: (StartStep | null)[] = [
    {
      id: 'contact',
      state: state(filled(site.address) && filled(site.city) && filled(site.phone)),
      target: settings('contact'),
    },
    facts.pricedMotives === null
      ? null
      : { id: 'motives', state: state(facts.pricedMotives > 0), target: settings('agenda-setup') },
    facts.bookableAgendas === null
      ? null
      : { id: 'agenda', state: state(facts.bookableAgendas > 0), target: settings('agenda-setup') },
    facts.activeTariffs === null
      ? null
      : {
          id: 'tariffs',
          state: state(facts.activeTariffs > 0),
          target: { kind: 'module', module: 'billing' },
        },
    facts.clinicianAccounts === null
      ? null
      : { id: 'team', state: state(facts.clinicianAccounts > 0), target: settings('users') },
    site.verified === true
      ? { id: 'verification', state: 'done', target: settings('verification') }
      : facts.verificationDeposited === null
        ? null
        : {
            id: 'verification',
            state: facts.verificationDeposited ? 'waiting' : 'todo',
            target: settings('verification'),
          },
    facts.canEditBooking
      ? {
          id: 'directory',
          state: state(site.booking?.directoryListed === true),
          target: settings('agenda-setup'),
        }
      : null,
    facts.canEditSms ? { id: 'sms', state: state(smsReady), target: settings('sms') } : null,
  ]
  return steps.filter((step): step is StartStep => step !== null)
}

/**
 * Nothing left that blocks a running clinic: every step is `done`. A step still waiting on the
 * operator (verification) keeps the list visible.
 */
export function gettingStartedComplete(steps: readonly StartStep[]): boolean {
  return steps.every((step) => step.state === 'done')
}

const DISMISSED_PREFIX = 'kenelafia.gettingStarted.dismissed.'

/** The administrator closed the list, or finished it, on this workstation, for this facility. */
export function gettingStartedDismissed(siteId: string): boolean {
  try {
    return localStorage.getItem(DISMISSED_PREFIX + siteId) === '1'
  } catch {
    return false
  }
}

export function dismissGettingStarted(siteId: string): void {
  try {
    localStorage.setItem(DISMISSED_PREFIX + siteId, '1')
  } catch {
    // Storage refused (private mode, quota): the list stays until the facility is set up.
  }
}
