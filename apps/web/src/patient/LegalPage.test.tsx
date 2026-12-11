// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { P } from './strings'
import { LegalPage } from './LegalPage'

describe('LegalPage', () => {
  afterEach(() => {
    cleanup()
    delete (globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__
  })

  it('lists the four documents on /legal', () => {
    render(<LegalPage pathname="/legal" />)
    expect(screen.getByRole('heading', { name: P.legal.index.title })).toBeInTheDocument()
    // Index nav and footer both link every doc — must agree.
    for (const link of screen.getAllByRole('link', { name: P.legal.links.mentions })) {
      expect(link).toHaveAttribute('href', '/legal/mentions')
    }
    for (const link of screen.getAllByRole('link', { name: P.legal.links.cookies })) {
      expect(link).toHaveAttribute('href', '/legal/cookies')
    }
  })

  it('shows the cookies policy without a tracker banner claim', () => {
    render(<LegalPage pathname="/legal/cookies" />)
    expect(screen.getByRole('heading', { name: P.legal.cookies.title })).toBeInTheDocument()
    expect(screen.getByText(P.legal.cookies.p1)).toBeInTheDocument()
    expect(screen.getByText(P.legal.cookies.thirdPartyBody)).toBeInTheDocument()
  })

  it('shows the public only the text: no drafting note, no line the operator left empty', () => {
    ;(globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__ = {
      legal: { publisherName: 'Opérateur Démo', hostingProvider: 'Hébergeur Démo' },
    }
    for (const doc of ['', '/mentions', '/confidentialite', '/cookies', '/cgu']) {
      render(<LegalPage pathname={`/legal${doc}`} />)
      const text = document.body.textContent ?? ''
      // Drafting / go-live notes stay in docs/compliance/pre-production-gates.md, never on page.
      expect(text, doc).not.toMatch(
        /conseil juridique|faire valider|valider juridiquement|à préciser|À compléter/i,
      )
      cleanup()
    }
    render(<LegalPage pathname="/legal/mentions" />)
    expect(screen.getByText('Opérateur Démo')).toBeInTheDocument()
    expect(screen.queryByText(`${P.legal.mentions.addressLabel} :`)).not.toBeInTheDocument()
    expect(screen.queryByText(new RegExp(`^${P.legal.mentions.dpoLabel}`))).not.toBeInTheDocument()
  })

  it('fills the imprint from deployment config when the operator set it', () => {
    ;(globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__ = {
      legal: {
        publisherName: 'Opérateur Démo',
        publisherAddress: '1 rue Test',
        publisherContact: 'contact@example.invalid',
        hostingProvider: 'Hébergeur Démo',
        dpoContact: 'dpo@example.invalid',
      },
    }
    render(<LegalPage pathname="/legal/mentions" />)
    expect(screen.getByText('Opérateur Démo')).toBeInTheDocument()
    expect(screen.getByText('Hébergeur Démo')).toBeInTheDocument()
    expect(screen.getByText('dpo@example.invalid')).toBeInTheDocument()
  })

  it('names the QR Code trademark holder on the legal notice', () => {
    render(<LegalPage pathname="/legal/mentions" />)
    expect(screen.getByRole('heading', { name: P.legal.mentions.trademarksHeading })).toBeInTheDocument()
    expect(screen.getByText(P.legal.mentions.trademarksBody)).toBeInTheDocument()
    expect(P.legal.mentions.trademarksBody).toMatch(/QR Code .*DENSO WAVE INCORPORATED/)
  })

  it('refuses an unknown slug', () => {
    render(<LegalPage pathname="/legal/inconnu" />)
    expect(screen.getByRole('heading', { name: P.legal.unknownTitle })).toBeInTheDocument()
  })
})
