// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { BrandLockup, CenteredLayout, DoorCard } from './doorChrome'
import { S } from '@/i18n'

afterEach(() => cleanup())

describe('CenteredLayout', () => {
  it('puts branded doors on the same soft-green paper as the public home', () => {
    const { container } = render(
      <CenteredLayout brand>
        <p>door</p>
      </CenteredLayout>,
    )
    expect(container.firstChild).toHaveClass('bg-fill')
    expect(screen.getByRole('link', { name: S.topBar.publicHomeAria })).toHaveTextContent(S.app.name)
    expect(screen.getByRole('button', { name: S.topBar.languageMenu })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: S.appearance.title })).toBeInTheDocument()
  })

  it('keeps the unbranded shell on the page token', () => {
    const { container } = render(
      <CenteredLayout>
        <p>splash</p>
      </CenteredLayout>,
    )
    expect(container.firstChild).toHaveClass('bg-page')
  })

  it('reserves bottom space so a fixed install banner cannot cover door CTAs', () => {
    const { container } = render(
      <CenteredLayout brand>
        <p>door</p>
      </CenteredLayout>,
    )
    expect(container.firstChild).toHaveClass('pb-28')
  })
})

describe('DoorCard', () => {
  it('is a sheet of its own colour', () => {
    const { container } = render(
      <DoorCard>
        <p>form</p>
      </DoorCard>,
    )
    expect(container.firstChild).toHaveClass('bg-surface')
  })

  it('holds the form of every branded door: its fields and buttons are filled like the paper', () => {
    const doors = readdirSync(__dirname)
      .filter((file) => file.endsWith('Screen.tsx'))
      .map((file) => ({ file, source: readFileSync(join(__dirname, file), 'utf8') }))
      .filter(({ source }) => source.includes('<CenteredLayout brand>'))
    expect(doors.length).toBeGreaterThan(2)
    expect(doors.filter(({ source }) => !source.includes('<DoorCard>')).map(({ file }) => file)).toEqual(
      [],
    )
  })
})

describe('BrandLockup', () => {
  it('names the product in the accent, linking home', () => {
    render(<BrandLockup />)
    const link = screen.getByRole('link', { name: S.topBar.publicHomeAria })
    expect(link).toHaveAttribute('href', '/')
    expect(link).toHaveClass('text-accent')
  })
})
