// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { ConcurrentMeasuresBanner, concurrentMeasureLabel } from './ConcurrentMeasuresBanner'

afterEach(cleanup)

describe('ConcurrentMeasuresBanner', () => {
  it('renders nothing when no concept is concurrent', () => {
    const { container } = render(<ConcurrentMeasuresBanner conceptCodes={[]} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('names the concurrent fields and says another value is still active', () => {
    render(<ConcurrentMeasuresBanner conceptCodes={['poids', 'temperature']} />)
    expect(screen.getByRole('status')).toHaveTextContent(/plusieurs valeurs|more than one/i)
    expect(screen.getByRole('status').textContent).toContain(concurrentMeasureLabel('poids'))
    expect(screen.getByRole('status').textContent).toContain(concurrentMeasureLabel('temperature'))
  })
})
