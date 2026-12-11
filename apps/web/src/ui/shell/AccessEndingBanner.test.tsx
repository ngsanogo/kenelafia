// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { AccessEndingBanner } from './AccessEndingBanner'

const site = { timeZone: 'Africa/Bamako' }
// 2026-12-28, noon in Bamako (UTC).
const now = Date.UTC(2026, 11, 28, 12)

describe('AccessEndingBanner', () => {
  afterEach(cleanup)

  it('tells the person, within the week, the day their access ends', () => {
    render(<AccessEndingBanner user={{ accessEndsOn: '2026-12-31' }} site={site} nowMs={now} />)
    expect(screen.getByRole('status').textContent).toMatch(/31/)
  })

  it('says nothing with no end, an end further than a week, or an access already ended', () => {
    const { container } = render(
      <>
        <AccessEndingBanner user={{}} site={site} nowMs={now} />
        <AccessEndingBanner user={{ accessEndsOn: '2027-01-31' }} site={site} nowMs={now} />
        <AccessEndingBanner user={{ accessEndsOn: '2026-12-27' }} site={site} nowMs={now} />
      </>,
    )
    expect(container.textContent).toBe('')
  })
})
