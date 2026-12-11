// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import { StaffPrivacyNotice } from './StaffPrivacyNotice'

describe('StaffPrivacyNotice', () => {
  afterEach(cleanup)

  it('names the access journal and telemetry, and links the legal pack', () => {
    render(<StaffPrivacyNotice />)
    expect(screen.getByLabelText(S.staffPrivacy.title)).toBeInTheDocument()
    expect(screen.getByText(S.staffPrivacy.body)).toBeInTheDocument()
    expect(screen.getByText(S.staffPrivacy.counselNote)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: S.privacy.legalCookies })).toHaveAttribute(
      'href',
      '/legal/cookies',
    )
  })

  it('hides the counsel line in the compact sign-in form', () => {
    render(<StaffPrivacyNotice compact />)
    expect(screen.queryByText(S.staffPrivacy.counselNote)).not.toBeInTheDocument()
  })
})
