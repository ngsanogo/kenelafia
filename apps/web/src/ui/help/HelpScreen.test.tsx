// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import type { Session } from '@/auth/session'
import { MODULE_IDS, type ModuleFlagContext, type ModuleId, type Role } from '@kenelafia/api-contract'
import { HelpScreen, guidesFor, whatsappHref } from './HelpScreen'

afterEach(() => {
  cleanup()
  delete (globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__
})

function sessionOf(role: Role): Session {
  return { user: { id: 'u', name: 'X', role }, ctx: { role } } as unknown as Session
}

/** A facility that never chose its modules: the consultation practice. */
const PRACTICE: ModuleFlagContext = {}

function facilityWith(...modules: ModuleId[]): ModuleFlagContext {
  return {
    moduleEntitlements: 'explicit',
    moduleFlags: Object.fromEntries(modules.map((id) => [id, true])),
  }
}

describe('guidesFor', () => {
  it('gives each post its own guide first, and the offline guide to everyone', () => {
    expect(guidesFor(sessionOf('ItAdmin'), PRACTICE)[0]).toBe('start')
    expect(guidesFor(sessionOf('Physician'), PRACTICE)).toEqual(['clinician', 'share', 'offline'])
    expect(guidesFor(sessionOf('Midwife'), PRACTICE)).toEqual(['clinician', 'share', 'offline'])
    // The secretary of a small clinic also collects at the desk.
    expect(guidesFor(sessionOf('MedicalSecretary'), PRACTICE)).toEqual(['desk', 'cash', 'offline'])
    expect(guidesFor(sessionOf('Cashier'), PRACTICE)).toEqual(['cash', 'offline'])
  })

  it('names the sharing-across-organisations journey in the care guide list', () => {
    expect(S.helpCentre.guides.share.title).toBe('Partage entre établissements')
    expect(S.ecosystem.sharedTitle).toBe(S.helpCentre.guides.share.title)
    expect(S.ecosystem.grantsTitle).toBe(S.helpCentre.guides.share.title)
  })
})

describe('whatsappHref', () => {
  it('keeps the digits a wa.me link expects, and refuses what is not a number', () => {
    expect(whatsappHref('+223 00 70 00 00')).toBe('https://wa.me/22300700000')
    expect(whatsappHref('—')).toBeNull()
  })
})

describe('HelpScreen', () => {
  it('opens the guide of the person’s post and folds the others', () => {
    render(<HelpScreen session={sessionOf('Cashier')} site={PRACTICE} />)

    expect(screen.getByRole('heading', { name: S.helpCentre.guides.cash.title })).toBeInTheDocument()
    expect(screen.getByText(S.helpCentre.guides.cash.steps.queue)).toBeVisible()
    // Folded guides are summaries of closed <details>, not headings.
    expect(screen.queryByRole('heading', { name: S.helpCentre.guides.clinician.title })).toBeNull()
    expect(screen.getByText(S.helpCentre.guides.clinician.title).tagName).toBe('SUMMARY')
  })

  it('speaks only of the modules the facility runs', () => {
    const { guides } = S.helpCentre
    render(<HelpScreen session={sessionOf('ItAdmin')} site={facilityWith('record')} />)

    expect(screen.getByText(guides.start.steps.team)).toBeVisible()
    expect(screen.getByText(guides.clinician.steps.open)).toBeInTheDocument()
    for (const absent of [
      guides.start.steps.agenda,
      guides.start.steps.tariffs,
      guides.start.steps.poster,
      guides.clinician.steps.prescribe,
      guides.clinician.steps.bill,
      guides.desk.title,
      guides.cash.title,
      guides.pharmacy.title,
    ]) {
      expect(screen.queryByText(absent)).toBeNull()
    }
  })

  it('leaves no step of a guide out where every module runs', () => {
    render(<HelpScreen session={sessionOf('ItAdmin')} site={facilityWith(...MODULE_IDS)} />)
    for (const guide of Object.values(S.helpCentre.guides)) {
      for (const step of Object.values(guide.steps)) {
        expect(screen.getByText(step)).toBeInTheDocument()
      }
    }
  })

  it('shows the operator’s support contact when the deployment sets one', () => {
    ;(globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__ = {
      support: {
        phone: '+223 00 20 00 00',
        email: 'aide@example.invalid',
        whatsapp: '',
        hours: '8 h–18 h',
      },
    }
    render(<HelpScreen session={sessionOf('Physician')} site={PRACTICE} />)

    expect(screen.getByRole('link', { name: '+223 00 20 00 00' })).toHaveAttribute(
      'href',
      'tel:+22300200000',
    )
    expect(screen.getByRole('link', { name: 'aide@example.invalid' })).toHaveAttribute(
      'href',
      'mailto:aide@example.invalid',
    )
    expect(screen.queryByText(S.helpCentre.supportNone)).toBeNull()
    expect(screen.getByText(new RegExp('8 h–18 h'))).toBeInTheDocument()
  })

  it('says whom to ask when no support contact is set, and invents none', () => {
    render(<HelpScreen session={sessionOf('Physician')} site={PRACTICE} />)

    expect(screen.getByText(S.helpCentre.supportNone)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /@/ })).toBeNull()
  })
})
