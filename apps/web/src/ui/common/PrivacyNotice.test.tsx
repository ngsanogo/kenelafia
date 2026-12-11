// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import { PrivacyNotice } from './PrivacyNotice'

describe('PrivacyNotice', () => {
  afterEach(cleanup)

  it('speaks of the account, not of an establishment, when none is known', () => {
    render(<PrivacyNotice />)
    expect(screen.getByLabelText(S.privacy.title)).toBeInTheDocument()
    expect(screen.getByText(S.privacy.accountBody)).toBeInTheDocument()
    // "This establishment records…" with no establishment named reads as someone else's page.
    expect(screen.queryByText(S.privacy.body)).not.toBeInTheDocument()
    expect(screen.queryByText(S.privacy.researchReuse)).not.toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: S.privacy.legalNav })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: S.privacy.more })).toHaveAttribute(
      'href',
      '/legal/confidentialite',
    )
    expect(screen.getByRole('link', { name: S.privacy.legalMentions })).toHaveAttribute(
      'href',
      '/legal/mentions',
    )
  })

  it('names the controller and public contact when provided', () => {
    render(
      <PrivacyNotice
        controller={{
          name: 'Cabinet Démo',
          phone: '+00 20 21 00 01',
          address: '1 Avenue de la Clinique',
          city: 'Demo',
        }}
      />,
    )
    expect(screen.getByText(S.privacy.controllerLabel)).toBeInTheDocument()
    expect(screen.getByText('Cabinet Démo')).toBeInTheDocument()
    expect(screen.getByText(/\+00 20 21 00 01/)).toBeInTheDocument()
    expect(screen.getByText(/1 Avenue de la Clinique, Demo/)).toBeInTheDocument()
    expect(screen.getByText(S.privacy.body)).toBeInTheDocument()
    expect(screen.getByText(S.privacy.researchReuse)).toBeInTheDocument()
    expect(screen.queryByText(S.privacy.accountBody)).not.toBeInTheDocument()
  })
})
