// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { FormDefinition, FormItem } from '@kenelafia/domain/forms'
import { FormRenderer } from './FormRenderer'
import { CPN_FORM } from '@/clinical/cpnForm'
import type { FormState } from './engine'

/**
 * `longitudinal` groups render the host flowsheet panel; ordinary groups keep the entry grid.
 */

const state: FormState = { enabled: { weight: true }, values: {}, errors: {} }

function definition(items: FormItem[]): FormDefinition {
  return { code: 'probe', version: '1.0.0', title: 'Probe', items }
}

const weight: FormItem = { linkId: 'weight', type: 'field', conceptCode: 'poids' }

function renderForm(items: FormItem[], renderLongitudinal?: (item: FormItem) => React.ReactNode) {
  return render(
    <FormRenderer
      def={definition(items)}
      state={state}
      answers={{}}
      onChange={() => {}}
      renderLongitudinal={renderLongitudinal}
    />,
  )
}

afterEach(cleanup)

describe('FormRenderer — a group marked longitudinal', () => {
  it('renders the host panel instead of the entry grid', () => {
    renderForm([{ linkId: 'g-flow', type: 'group', longitudinal: true, items: [] }], () => (
      <table aria-label="flowsheet" />
    ))
    expect(screen.getByRole('table', { name: 'flowsheet' })).toBeInTheDocument()
  })

  it('is handed the group item, so one host can serve several longitudinal groups', () => {
    const renderLongitudinal = vi.fn(() => null)
    renderForm([{ linkId: 'g-flow', type: 'group', longitudinal: true, items: [] }], renderLongitudinal)
    expect(renderLongitudinal).toHaveBeenCalledWith(
      expect.objectContaining({ linkId: 'g-flow', longitudinal: true }),
    )
  })

  it('reaches a NESTED longitudinal group, not only a top-level one', () => {
    renderForm(
      [
        {
          linkId: 'g-outer',
          type: 'group',
          text: 'Outer',
          items: [{ linkId: 'g-flow', type: 'group', longitudinal: true, items: [] }],
        },
      ],
      () => <table aria-label="flowsheet" />,
    )
    expect(screen.getByRole('table', { name: 'flowsheet' })).toBeInTheDocument()
  })

  it('leaves every other group on the entry grid', () => {
    renderForm(
      [
        { linkId: 'g-flow', type: 'group', longitudinal: true, items: [] },
        { linkId: 'g-exam', type: 'group', text: 'Examen', items: [weight] },
      ],
      () => <table aria-label="flowsheet" />,
    )
    expect(screen.getByRole('table', { name: 'flowsheet' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Examen' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /Poids/ })).toBeInTheDocument()
  })
})

describe('FormRenderer — a host that supplies no panel', () => {
  it('still renders the rest of the form, so a print or non-pregnancy context is not broken', () => {
    renderForm([
      { linkId: 'g-flow', type: 'group', longitudinal: true, items: [] },
      { linkId: 'g-exam', type: 'group', text: 'Examen', items: [weight] },
    ])
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Examen' })).toBeInTheDocument()
  })
})

describe('the antenatal form declares the flowsheet', () => {
  // Pin that a shipped form actually carries the flag.
  it('puts a longitudinal group first, so the trend is above the fields', () => {
    expect(CPN_FORM.items[0].longitudinal).toBe(true)
  })

  it('bumped its version, because a stored version is immutable', () => {
    expect(CPN_FORM.version).not.toBe('0.5.0-draft')
  })
})
