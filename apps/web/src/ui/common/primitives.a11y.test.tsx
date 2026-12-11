// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import axe from 'axe-core'
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Field,
  IconButton,
  ModalShell,
  NativePasswordInput,
  NativeSelect,
  NumberInput,
  SegmentedControl,
  SelectField,
  Sheet,
  TabPanel,
  TabStrip,
} from './primitives'

/**
 * WCAG 2.1 / 2.2 A and AA, judged by axe on the design-system bricks a screen is built from.
 *
 * Color contrast stays out: jsdom does not compute used colors, so that rule cannot go red
 * here. Contrast is checked by a person on a small screen.
 * A page landmark is supplied by the fixture (`<main>`), because a brick is not a page.
 */
const RULES: axe.RunOptions = {
  runOnly: {
    type: 'tag',
    values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
  },
  rules: { 'color-contrast': { enabled: false } },
}

function violationsOf(results: axe.AxeResults): string {
  return results.violations
    .map((v) => {
      const where = v.nodes.map((n) => n.target.join(' ')).join('; ')
      return `${v.id} (${v.impact}): ${v.help} — ${where}`
    })
    .join('\n')
}

describe('design-system bricks meet WCAG A and AA', () => {
  afterEach(cleanup)

  it('everyday controls have no axe violation, and button names were actually judged', async () => {
    const { container } = render(
      <main>
        <Button>Enregistrer</Button>
        <IconButton label="Fermer">
          <span aria-hidden>×</span>
        </IconButton>
        <Field label="Nom" placeholder="Nom affiché" />
        <NumberInput label="Poids" />
        <NativePasswordInput aria-label="Mot de passe" defaultValue="secret" />
        <NativeSelect label="Langue" defaultValue="fr">
          <option value="fr">Français</option>
        </NativeSelect>
        <SelectField
          label="Programme"
          options={[{ key: 'general', label: 'Médecine générale' }]}
          selectedKey="general"
          onChange={() => {}}
        />
        <Alert tone="warn">Stockage bientôt saturé</Alert>
        <Card title="Dossier">
          <p>Aucun antécédent.</p>
        </Card>
        <TabStrip
          aria-label="Dossier"
          tabs={[
            { id: 'summary', label: 'Résumé' },
            { id: 'identity', label: 'Identité' },
          ]}
          selected="summary"
          onSelect={() => {}}
        />
        <TabPanel tabId="summary" selected="summary">
          <p>Résumé du dossier.</p>
        </TabPanel>
        <SegmentedControl
          aria-label="Filtre"
          options={[
            { id: 'all', label: 'Tout' },
            { id: 'mine', label: 'Les miens' },
          ]}
          selected="all"
          onSelect={() => {}}
        />
        <EmptyState
          title="Aucun patient"
          description="La liste est vide."
          action={<Button>Ajouter</Button>}
        />
      </main>,
    )

    const results = await axe.run(container, RULES)
    expect(
      results.passes.some((p) => p.id === 'button-name'),
      'axe did not judge button names',
    ).toBe(true)
    expect(violationsOf(results), violationsOf(results)).toBe('')
  })

  it('a dialog names itself and traps no unlabelled control', async () => {
    const { baseElement } = render(
      <ModalShell onClose={() => {}} title="Confirmer" description="Action définitive">
        <Field label="Motif" />
        <Button>Confirmer</Button>
      </ModalShell>,
    )
    const results = await axe.run(baseElement, RULES)
    expect(results.passes.some((p) => p.id === 'button-name')).toBe(true)
    expect(violationsOf(results), violationsOf(results)).toBe('')
  })

  it('a side panel names itself', async () => {
    const { baseElement } = render(
      <Sheet onClose={() => {}} title="Rendez-vous" subtitle="10:30">
        <Button>Accueillir</Button>
      </Sheet>,
    )
    const results = await axe.run(baseElement, RULES)
    expect(results.passes.some((p) => p.id === 'button-name')).toBe(true)
    expect(violationsOf(results), violationsOf(results)).toBe('')
  })
})
