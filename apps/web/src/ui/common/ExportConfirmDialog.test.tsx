// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { useState } from 'react'
import { Button } from '@/ui/common/primitives'
import { ExportConfirmProvider, useExportConfirm } from './ExportConfirmDialog'
import { S } from '@/i18n'

function IdentifyingHarness() {
  const ask = useExportConfirm()
  const [result, setResult] = useState('')
  return (
    <div>
      <Button
        onPress={() => {
          void ask({
            sensitivity: 'identifying',
            title: S.exportGate.titleIdentifying,
            facts: ['Fact one'],
            mode: 'identifying',
          }).then((r) => setResult(r.ok ? `ok:${r.reason}` : 'cancel'))
        }}
      >
        Open
      </Button>
      <span data-testid="result">{result}</span>
    </div>
  )
}

function ResearchHarness() {
  const ask = useExportConfirm()
  const [result, setResult] = useState('')
  return (
    <div>
      <Button
        onPress={() => {
          void ask({
            sensitivity: 'deidentified',
            title: S.exportGate.titleDeidentified,
            facts: ['Fact research'],
            mode: 'research',
          }).then((r) =>
            setResult(
              r.ok && r.protocolRef
                ? `ok:${r.protocolRef}:${r.forbiddenUsesAcknowledged ? 'ack' : 'no'}`
                : 'cancel',
            ),
          )
        }}
      >
        Open research
      </Button>
      <span data-testid="result">{result}</span>
    </div>
  )
}

function ChoiceHarness() {
  const ask = useExportConfirm()
  const [result, setResult] = useState('')
  return (
    <div>
      <Button
        onPress={() => {
          void ask({
            sensitivity: 'identifying',
            title: S.exportGate.titleIdentifying,
            facts: ['Common fact'],
            options: [
              { id: 'all', label: 'Everything', hint: 'All of it', facts: ['Fact of everything'] },
              { id: 'short', label: 'Short', hint: 'A part', facts: ['Fact of the short one'] },
            ],
            mode: 'identifying',
          }).then((r) => setResult(r.ok ? `ok:${r.option}` : 'cancel'))
        }}
      >
        Open choice
      </Button>
      <span data-testid="result">{result}</span>
    </div>
  )
}

/** What the dialog answered: a promise later than the press, in an element that is there from the start. */
const answer = () => screen.getByTestId('result')

describe('ExportConfirmDialog', () => {
  afterEach(cleanup)

  it('blocks identifying confirm until a reason is typed', async () => {
    render(
      <ExportConfirmProvider>
        <IdentifyingHarness />
      </ExportConfirmProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(await screen.findByText(S.exportGate.badgeIdentifying)).toBeInTheDocument()

    const confirm = screen.getByRole('button', { name: S.exportGate.confirm })
    expect(confirm).toBeDisabled()

    fireEvent.change(screen.getByPlaceholderText(S.exportGate.reasonPlaceholderIdentifying), {
      target: { value: 'transfert hôpital régional' },
    })
    expect(confirm).not.toBeDisabled()
    fireEvent.click(confirm)
    await waitFor(() => expect(answer()).toHaveTextContent('ok:transfert hôpital régional'))
  })

  it('requires protocol reference and forbidden-uses ack for research', async () => {
    render(
      <ExportConfirmProvider>
        <ResearchHarness />
      </ExportConfirmProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open research' }))
    expect(await screen.findByText(S.exportGate.badgeDeidentified)).toBeInTheDocument()

    const confirm = screen.getByRole('button', { name: S.exportGate.confirm })
    expect(confirm).toBeDisabled()

    fireEvent.change(screen.getByPlaceholderText(S.cohort.protocolRefPlaceholder), {
      target: { value: 'MR-004' },
    })
    expect(confirm).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox'))
    expect(confirm).not.toBeDisabled()
    fireEvent.click(confirm)
    await waitFor(() => expect(answer()).toHaveTextContent('ok:MR-004:ack'))
  })

  it('says what each choice takes out, starts on the first and answers with the one chosen', async () => {
    render(
      <ExportConfirmProvider>
        <ChoiceHarness />
      </ExportConfirmProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open choice' }))
    expect(await screen.findByRole('radio', { name: /Everything/ })).toBeChecked()
    expect(screen.getByText('Fact of everything')).toBeInTheDocument()
    expect(screen.getByText('Common fact')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: /Short/ }))
    expect(screen.getByText('Fact of the short one')).toBeInTheDocument()
    expect(screen.queryByText('Fact of everything')).toBeNull()
    expect(screen.getByText('Common fact')).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText(S.exportGate.reasonPlaceholderIdentifying), {
      target: { value: 'transfert' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.exportGate.confirm }))
    await waitFor(() => expect(answer()).toHaveTextContent('ok:short'))
  })

  it('cancel settles as not ok', async () => {
    render(
      <ExportConfirmProvider>
        <IdentifyingHarness />
      </ExportConfirmProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    fireEvent.click(await screen.findByRole('button', { name: S.exportGate.cancel }))
    await waitFor(() => expect(answer()).toHaveTextContent('cancel'))
  })
})
