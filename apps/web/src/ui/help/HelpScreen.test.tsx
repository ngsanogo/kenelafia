// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import type { Session } from '@/auth/session'
import type { Role } from '@kenelafia/api-contract'
import { HelpScreen, guidesFor, whatsappHref } from './HelpScreen'

afterEach(() => {
  cleanup()
  delete (globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__
})

function sessionOf(role: Role): Session {
  return { user: { id: 'u', name: 'X', role }, ctx: { role } } as unknown as Session
}

describe('guidesFor', () => {
  it('gives each post its own guide first, and the offline guide to everyone', () => {
    expect(guidesFor(sessionOf('ItAdmin'))[0]).toBe('start')
    expect(guidesFor(sessionOf('Physician'))).toEqual(['clinician', 'share', 'offline'])
    expect(guidesFor(sessionOf('Midwife'))).toEqual(['clinician', 'share', 'offline'])
    // The secretary of a small clinic also collects at the desk.
    expect(guidesFor(sessionOf('MedicalSecretary'))).toEqual(['desk', 'cash', 'offline'])
    expect(guidesFor(sessionOf('Cashier'))).toEqual(['cash', 'offline'])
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
    render(<HelpScreen session={sessionOf('Cashier')} />)

    expect(screen.getByRole('heading', { name: S.helpCentre.guides.cash.title })).toBeInTheDocument()
    expect(screen.getByText(S.helpCentre.guides.cash.steps[0])).toBeVisible()
    // Folded guides are summaries of closed <details>, not headings.
    expect(screen.queryByRole('heading', { name: S.helpCentre.guides.clinician.title })).toBeNull()
    expect(screen.getByText(S.helpCentre.guides.clinician.title).tagName).toBe('SUMMARY')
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
    render(<HelpScreen session={sessionOf('Physician')} />)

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
    render(<HelpScreen session={sessionOf('Physician')} />)

    expect(screen.getByText(S.helpCentre.supportNone)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /@/ })).toBeNull()
  })
})
