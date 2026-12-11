// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import {
  Alert,
  Badge,
  BottomBanner,
  Button,
  Card,
  EmptyState,
  Field,
  IconButton,
  IconCircle,
  ModalShell,
  NativePasswordInput,
  NativeSelect,
  nextTabIndex,
  NumberInput,
  SectionHeading,
  SegmentedControl,
  SelectField,
  Sheet,
  TabPanel,
  TabStrip,
} from './primitives'

describe('primitives (design system)', () => {
  afterEach(cleanup)

  it('Alert exposes status role by default', () => {
    render(<Alert tone="warn">Attention</Alert>)
    expect(screen.getByRole('status')).toHaveTextContent('Attention')
  })

  it('Alert error uses alert role', () => {
    render(
      <Alert tone="error" role="alert">
        Erreur
      </Alert>,
    )
    expect(screen.getByRole('alert')).toHaveClass('text-alert')
  })

  it('Badge applies semantic warn tone', () => {
    render(<Badge tone="warn">En attente</Badge>)
    // Ink on warn-soft meets WCAG AA; colour alone never carries meaning.
    expect(screen.getByText('En attente')).toHaveClass('bg-warn-soft', 'text-ink')
  })

  it('TabStrip marks selected tab with aria-selected', () => {
    render(
      <TabStrip
        aria-label="Sections"
        tabs={[
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
        ]}
        selected="b"
        onSelect={() => {}}
      />,
    )
    expect(screen.getByRole('tab', { name: 'B' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'A' })).toHaveAttribute('aria-selected', 'false')
  })

  it('TabStrip marks a second group with a break that is not itself a tab', () => {
    const { container } = render(
      <TabStrip
        aria-label="Dossier"
        tabs={[
          { id: 'a', label: 'Résumé' },
          { id: 'b', label: 'Identité', groupStart: true },
        ]}
        selected="a"
        onSelect={() => {}}
      />,
    )
    expect(screen.getAllByRole('tab')).toHaveLength(2)
    expect(container.querySelector('[role="presentation"]')).toBeTruthy()
    expect(screen.getByRole('tablist').className).toMatch(/flex-nowrap/)
  })

  it('TabStrip scrolls horizontally instead of wrapping tabs onto many rows', () => {
    render(
      <TabStrip
        aria-label="Dossier"
        tabs={[
          { id: 'a', label: 'Identité' },
          { id: 'b', label: 'Consultations' },
          { id: 'c', label: 'Prescriptions' },
          { id: 'd', label: 'Laboratoire' },
          { id: 'e', label: 'Imagerie' },
          { id: 'f', label: 'Facturation' },
          { id: 'g', label: 'Documents' },
          { id: 'h', label: 'Rendez-vous' },
        ]}
        selected="a"
        onSelect={() => {}}
      />,
    )
    const list = screen.getByRole('tablist')
    expect(list.className).toMatch(/flex-nowrap/)
    expect(list.className).toMatch(/overflow-x-auto/)
    for (const tab of screen.getAllByRole('tab')) {
      expect(tab.className).toMatch(/shrink-0/)
    }
  })

  it('TabPanel renders only when selected', () => {
    const { rerender } = render(
      <TabPanel tabId="a" selected="a">
        Contenu A
      </TabPanel>,
    )
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Contenu A')

    rerender(
      <TabPanel tabId="a" selected="b">
        Contenu A
      </TabPanel>,
    )
    expect(screen.queryByRole('tabpanel')).not.toBeInTheDocument()
  })

  it('SegmentedControl marks active option with aria-pressed', () => {
    render(
      <SegmentedControl
        aria-label="Filter"
        options={[
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
        ]}
        selected="a"
        onSelect={() => {}}
      />,
    )
    expect(screen.getByRole('button', { name: 'A' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'B' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('SectionHeading renders a level-2 heading by default and a level-3 on request', () => {
    const { rerender } = render(<SectionHeading title="Follow-ups" />)
    expect(screen.getByRole('heading', { level: 2, name: 'Follow-ups' })).toBeInTheDocument()
    rerender(<SectionHeading title="Follow-ups" level="h3" />)
    expect(screen.getByRole('heading', { level: 3, name: 'Follow-ups' })).toBeInTheDocument()
  })

  it('SectionHeading renders its description and action', () => {
    render(
      <SectionHeading
        title="Patients"
        description="Search by record number or name"
        action={<button type="button">New</button>}
      />,
    )
    expect(screen.getByText('Search by record number or name')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New' })).toBeInTheDocument()
  })

  it('EmptyState surfaces its title and optional call to action', () => {
    render(
      <EmptyState
        title="No patient found"
        description="Try another spelling"
        action={<button type="button">New patient</button>}
      />,
    )
    expect(screen.getByText('No patient found')).toBeInTheDocument()
    expect(screen.getByText('Try another spelling')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New patient' })).toBeInTheDocument()
  })

  // TabStrip carries a roving tabindex, which is only half of the WAI-ARIA tabs pattern.
  // These four assertions are the other half: without an arrow-key handler a keyboard user
  // reaches the strip and cannot move inside it at all.
  it('nextTabIndex wraps on the arrows and jumps to the ends on Home/End', () => {
    expect(nextTabIndex('ArrowRight', 0, 3)).toBe(1)
    expect(nextTabIndex('ArrowRight', 2, 3)).toBe(0)
    expect(nextTabIndex('ArrowLeft', 0, 3)).toBe(2)
    expect(nextTabIndex('ArrowDown', 1, 3)).toBe(2)
    expect(nextTabIndex('ArrowUp', 1, 3)).toBe(0)
    expect(nextTabIndex('Home', 2, 3)).toBe(0)
    expect(nextTabIndex('End', 0, 3)).toBe(2)
  })

  it('nextTabIndex ignores keys it does not own, so Tab still leaves the strip', () => {
    expect(nextTabIndex('Tab', 0, 3)).toBeNull()
    expect(nextTabIndex('Enter', 0, 3)).toBeNull()
    expect(nextTabIndex(' ', 0, 3)).toBeNull()
    expect(nextTabIndex('ArrowRight', 0, 0)).toBeNull()
  })

  it('TabStrip moves selection and focus with the arrow keys', () => {
    function Harness() {
      const [selected, setSelected] = useState<'a' | 'b' | 'c'>('a')
      return (
        <TabStrip
          aria-label="Sections"
          tabs={[
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' },
            { id: 'c', label: 'C' },
          ]}
          selected={selected}
          onSelect={setSelected}
        />
      )
    }
    render(<Harness />)
    const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key })
    screen.getByRole('tab', { name: 'A' }).focus()

    press('ArrowRight')
    expect(screen.getByRole('tab', { name: 'B' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'B' })).toHaveFocus()

    press('ArrowLeft')
    press('ArrowLeft')
    expect(screen.getByRole('tab', { name: 'C' })).toHaveFocus()

    press('Home')
    expect(screen.getByRole('tab', { name: 'A' })).toHaveFocus()

    press('End')
    expect(screen.getByRole('tab', { name: 'C' })).toHaveFocus()

    // A key the strip does not own must fall through — otherwise Tab could never leave it.
    press('Tab')
    expect(screen.getByRole('tab', { name: 'C' })).toHaveFocus()
  })

  /**
   * Navigation is relative to the FOCUSED tab, not to the selected one. The two only come apart
   * when a controlled parent declines the selection — as here, where `selected` is pinned. Without
   * this the arrow key would move relative to `selected` and throw the user back to a tab they are
   * not standing on.
   */
  it('TabStrip navigates from the focused tab even when the parent declines the selection', () => {
    render(
      <TabStrip
        aria-label="Sections"
        tabs={[
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
          { id: 'c', label: 'C' },
        ]}
        selected="a"
        onSelect={() => {}}
      />,
    )
    const c = screen.getByRole('tab', { name: 'C' })
    c.focus()
    fireEvent.keyDown(c, { key: 'ArrowRight' })
    // From C (index 2) the next tab wraps to A — not B, which is what "next after `selected`" gives.
    expect(screen.getByRole('tab', { name: 'A' })).toHaveFocus()
  })

  it('TabStrip renders a badge count on a tab', () => {
    render(
      <TabStrip
        aria-label="Sections"
        tabs={[
          { id: 'a', label: 'A', badge: 3, ariaLabel: 'A (3)' },
          { id: 'b', label: 'B' },
        ]}
        selected="a"
        onSelect={() => {}}
      />,
    )
    expect(screen.getByText('3')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'A (3)' })).toBeInTheDocument()
    // Visible text keeps a space between label and badge (WCAG 2.5.3 / label-in-name).
    expect(screen.getByRole('tab', { name: 'A (3)' }).textContent).toBe('A 3')
  })

  it('Button applies the requested variant and stays disabled when asked', () => {
    render(
      <Button variant="danger" isDisabled>
        Supprimer
      </Button>,
    )
    const button = screen.getByRole('button', { name: 'Supprimer' })
    expect(button).toBeDisabled()
    expect(button).toHaveClass('bg-alert')
  })

  it('IconButton exposes its label to assistive tech', () => {
    let pressed = 0
    render(
      <IconButton label="Fermer" onPress={() => (pressed += 1)}>
        <span aria-hidden>x</span>
      </IconButton>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Fermer' }))
    expect(pressed).toBe(1)
  })

  it('NativePasswordInput hides the value until the toggle is pressed', () => {
    render(<NativePasswordInput aria-label="Code" defaultValue="secret" />)
    const input = screen.getByLabelText('Code')
    expect(input).toHaveAttribute('type', 'password')

    fireEvent.click(screen.getByRole('button', { name: S.common.showPassword }))
    expect(input).toHaveAttribute('type', 'text')

    fireEvent.click(screen.getByRole('button', { name: S.common.hidePassword }))
    expect(input).toHaveAttribute('type', 'password')
  })

  it('NativeSelect wraps itself in a label and marks a required field', () => {
    const { rerender } = render(
      <NativeSelect label="Sexe" isRequired>
        <option value="f">F</option>
      </NativeSelect>,
    )
    expect(screen.getByLabelText(/Sexe/)).toBeInTheDocument()
    expect(screen.getByText(S.common.required)).toBeInTheDocument()

    // Without a label it is the bare control — no wrapper, nothing to announce twice.
    rerender(
      <NativeSelect aria-label="Sexe" multiple>
        <option value="f">F</option>
      </NativeSelect>,
    )
    expect(screen.getByLabelText('Sexe')).toHaveAttribute('multiple')
  })

  it('Field renders its description and reveals a password on request', () => {
    render(<Field label="Mot de passe" type="password" description="8 caractères minimum" isRequired />)
    expect(screen.getByText('8 caractères minimum')).toBeInTheDocument()
    expect(screen.getByText(S.common.required)).toBeInTheDocument()

    const input = screen.getByLabelText(/Mot de passe/)
    expect(input).toHaveAttribute('type', 'password')
    fireEvent.click(screen.getByRole('button', { name: S.common.showPassword }))
    expect(screen.getByLabelText(/Mot de passe/)).toHaveAttribute('type', 'text')
  })

  it('Field without a type renders a plain input', () => {
    render(<Field label="Village" inputMode="text" placeholder="Sanankoroba" />)
    expect(screen.getByPlaceholderText('Sanankoroba')).toBeInTheDocument()
    expect(screen.queryByText(S.common.required)).not.toBeInTheDocument()
  })

  it('NumberInput labels its control and shows its description', () => {
    render(<NumberInput label="Poids" description="en kg" isRequired />)
    expect(screen.getByText('en kg')).toBeInTheDocument()
    expect(screen.getByText(S.common.required)).toBeInTheDocument()
    expect(screen.getByLabelText(/Poids/)).toBeInTheDocument()
  })

  it('SelectField reports the chosen option through onChange', () => {
    const chosen: string[] = []
    render(
      <SelectField
        label="Service"
        options={[
          { key: 'med', label: 'Médecine' },
          { key: 'chir', label: 'Chirurgie' },
        ]}
        selectedKey="med"
        onChange={(k) => chosen.push(k)}
        isRequired
      />,
    )
    // React Aria's Select opens its listbox on keyboard activation of the trigger. Hold the
    // trigger in a local: once the popover is open the accessible name is served by the listbox,
    // so re-querying it by name fails.
    const trigger = screen.getByRole('button', { name: /Service/ })
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    fireEvent.click(screen.getByRole('option', { name: 'Chirurgie' }))
    expect(chosen).toEqual(['chir'])
  })

  it('Card is a plain surface without header props, and a titled section with them', () => {
    const { rerender } = render(<Card>corps</Card>)
    expect(screen.queryByRole('heading')).not.toBeInTheDocument()

    rerender(
      <Card title="Constantes" description="dernier relevé" action={<span>action</span>}>
        corps
      </Card>,
    )
    expect(screen.getByRole('heading', { level: 2, name: /Constantes/ })).toBeInTheDocument()
    expect(screen.getByText('dernier relevé')).toBeInTheDocument()
    expect(screen.getByText('action')).toBeInTheDocument()
  })

  it('ModalShell names its dialog and closes on the close button', () => {
    let closed = 0
    render(
      <ModalShell
        onClose={() => (closed += 1)}
        title="Confirmer"
        description="action définitive"
        size="lg"
      >
        corps
      </ModalShell>,
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAccessibleName('Confirmer')
    expect(dialog).toHaveAccessibleDescription('action définitive')

    fireEvent.click(screen.getByRole('button', { name: S.common.close }))
    expect(closed).toBe(1)
  })

  it('Sheet names its dialog from its title and renders its subtitle', () => {
    let closed = 0
    render(
      <Sheet onClose={() => (closed += 1)} title="Konaté" subtitle="09:00">
        corps
      </Sheet>,
    )
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Konaté')
    expect(screen.getByText('09:00')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: S.common.close }))
    expect(closed).toBe(1)
  })

  it('BottomBanner exposes a labelled dialog when asked', () => {
    render(
      <BottomBanner role="dialog" aria-label="Installer">
        contenu
      </BottomBanner>,
    )
    expect(screen.getByRole('dialog', { name: 'Installer' })).toHaveTextContent('contenu')
  })

  it('IconCircle is decorative and takes its shape from the prop', () => {
    const { container } = render(
      <IconCircle tone="warn" shape="square">
        <span>i</span>
      </IconCircle>,
    )
    const circle = container.querySelector('span[aria-hidden="true"]')
    expect(circle).toHaveClass('rounded-md')
    expect(circle).toHaveClass('bg-warn-soft')
  })
})
