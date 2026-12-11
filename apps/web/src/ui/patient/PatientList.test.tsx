// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { PatientList } from './PatientList'
import { PatientIndex, SEARCH_LIMIT } from '@/repo/patientIndex'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Patient } from '@kenelafia/domain/entities'

/**
 * Load-more pagination: the patient list is capped at SEARCH_LIMIT and "Afficher plus" reveals
 * the next page. These drive the real {@link PatientIndex} (its own slice/sort) through the real
 * component, so the +1-probe window logic is proven end to end. The negative assertion (no button once
 * the whole set is shown) and the reset-on-new-query assertion are the load-bearing ones.
 */

// A patient with just the fields listRecent (sort/filter) and the row render read; enough for the
// index and the list, nothing encrypted. `familyNormalized` lets the search path match too.
function makePatient(i: number): Patient {
  const n = String(i).padStart(3, '0')
  return {
    id: `p-${n}`,
    family: `Doe${n}`,
    given: [`Given${n}`],
    familyNormalized: `doe${n}`,
    givenNormalized: `given${n}`,
    readableId: `CSK-${n}`,
    birthDate: '1990-01-01',
    birthDateEstimated: false,
    deceasedBoolean: false,
    del: 0, // replaceAll indexes active records only (del === 0)
    // Distinct + ordered so the recency sort is deterministic (millis field, 000..999 fits).
    updatedAt: `2026-01-01T00:00:00.${n}Z`,
  } as unknown as Patient
}

function runtimeWith(count: number): AppRuntime {
  const index = new PatientIndex()
  index.replaceAll(Array.from({ length: count }, (_, i) => makePatient(i)))
  return { patientIndex: index } as unknown as AppRuntime
}

// Body rows: the first row of the table is its head.
const rows = () => screen.getAllByRole('row').slice(1)
const loadMore = () => screen.queryByRole('button', { name: S.common.loadMore })

afterEach(cleanup)

describe('PatientList — load-more pagination (#303)', () => {
  it('shows exactly one page and a "Load more" button when more records exist', () => {
    render(<PatientList rt={runtimeWith(120)} onOpen={vi.fn()} onNew={vi.fn()} />)
    expect(rows()).toHaveLength(SEARCH_LIMIT)
    expect(loadMore()).toBeInTheDocument()
  })

  it('reveals the next page on each "Load more", and hides the button once all are shown', () => {
    render(<PatientList rt={runtimeWith(120)} onOpen={vi.fn()} onNew={vi.fn()} />)
    expect(rows()).toHaveLength(50)

    fireEvent.click(loadMore()!)
    expect(rows()).toHaveLength(100)
    expect(loadMore()).toBeInTheDocument()

    fireEvent.click(loadMore()!)
    expect(rows()).toHaveLength(120) // the whole set — no probe row beyond it
    expect(loadMore()).not.toBeInTheDocument()
  })

  it('offers NO "Load more" when the whole set fits in one page', () => {
    render(<PatientList rt={runtimeWith(30)} onOpen={vi.fn()} onNew={vi.fn()} />)
    expect(rows()).toHaveLength(30)
    expect(loadMore()).not.toBeInTheDocument()
  })

  it('resets the window to the first page when the search query changes', () => {
    render(<PatientList rt={runtimeWith(120)} onOpen={vi.fn()} onNew={vi.fn()} />)
    fireEvent.click(loadMore()!) // widen to 100
    expect(rows()).toHaveLength(100)

    // "doe" prefixes every familyNormalized, so all 120 still match — but the window is back to one
    // page, proving a new query does not inherit the previous depth.
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'doe' } })
    expect(rows()).toHaveLength(SEARCH_LIMIT)
    expect(loadMore()).toBeInTheDocument()
  })

  it('offers the labour-ward board when the screen wires it', () => {
    const onLabourWard = vi.fn()
    render(
      <PatientList rt={runtimeWith(3)} onOpen={vi.fn()} onNew={vi.fn()} onLabourWard={onLabourWard} />,
    )
    fireEvent.click(screen.getByRole('button', { name: S.delivery.wardButton }))
    expect(onLabourWard).toHaveBeenCalledOnce()
  })

  it('hides the labour-ward button when the screen does not wire it', () => {
    render(<PatientList rt={runtimeWith(3)} onOpen={vi.fn()} onNew={vi.fn()} />)
    expect(screen.queryByRole('button', { name: S.delivery.wardButton })).toBeNull()
  })

  it('opens the chart from anywhere on the row, and from the keyboard on the name', () => {
    const onOpen = vi.fn()
    render(<PatientList rt={runtimeWith(3)} onOpen={onOpen} onNew={vi.fn()} />)
    // A plain cell (the record number), not the name: the whole line is the mouse target.
    fireEvent.click(screen.getAllByText('CSK-002').at(-1)!)
    expect(onOpen).toHaveBeenLastCalledWith('p-002')
    // The name is the row's one keyboard control; Enter on a native button fires its click.
    const name = screen.getByRole('button', { name: 'Doe001 Given001' })
    name.focus()
    fireEvent.click(name)
    expect(onOpen).toHaveBeenLastCalledWith('p-001')
    expect(onOpen).toHaveBeenCalledTimes(2)
  })

  it('moves from the search field down the rows and back up with the arrow keys', () => {
    render(<PatientList rt={runtimeWith(3)} onOpen={vi.fn()} onNew={vi.fn()} />)
    const search = screen.getByRole('searchbox')
    expect(search).toHaveFocus() // the screen opens on its search
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    const [first, second] = screen.getAllByRole('button', { name: /^Doe/ })
    expect(first).toHaveFocus()
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(second).toHaveFocus()
    fireEvent.keyDown(second, { key: 'ArrowUp' })
    fireEvent.keyDown(first, { key: 'ArrowUp' })
    expect(search).toHaveFocus()
  })

  it('says what to do when nothing matches', () => {
    render(<PatientList rt={runtimeWith(3)} onOpen={vi.fn()} onNew={vi.fn()} />)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzqx' } })
    expect(screen.getByText(S.patient.emptySearch)).toBeInTheDocument()
    expect(screen.getByText(S.patient.emptySearchHint)).toBeInTheDocument()
  })

  it('leaves out the last-visit column for a reader without a session that may read visits', () => {
    render(<PatientList rt={runtimeWith(3)} onOpen={vi.fn()} onNew={vi.fn()} />)
    expect(screen.queryByRole('columnheader', { name: S.patient.colLastVisit })).toBeNull()
  })
})
