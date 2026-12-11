// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { patientFr as P } from '@kenelafia/i18n/patient/fr'
import { NotFoundPage } from './NotFoundPage'

describe('an address no patient page answers', () => {
  afterEach(cleanup)

  it('says so, and offers the directory and the home instead of a dead end', () => {
    render(<NotFoundPage />)
    expect(screen.getByRole('heading', { level: 1, name: P.notFound.title })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: P.directory.title })).toHaveAttribute('href', '/annuaire')
    expect(screen.getByRole('link', { name: P.backToHome })).toHaveAttribute('href', '/')
    expect(document.title).toBe(P.notFound.title)
  })
})
