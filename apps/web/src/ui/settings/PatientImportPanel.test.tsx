// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { PatientImportOutcome } from '@/repo/patientImport'
import { S } from '@/i18n'
import { PatientImportPanel } from './PatientImportPanel'

const importPatients = vi.hoisted(() => vi.fn())
vi.mock('@/repo/patientImport', () => ({ importPatients }))

const rt = { repos: {}, patientIndex: {} } as unknown as AppRuntime
const session = { ctx: {} } as unknown as Session

/** The file as Excel on Windows saves it: one byte per letter, accents included. */
function pick(text: string) {
  const { container } = render(<PatientImportPanel rt={rt} session={session} />)
  const file = new File([Uint8Array.from(text, (c) => c.charCodeAt(0))], 'patients.csv')
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [file] } })
}

const HEADER = 'Nom;Prénoms;Sexe;Date de naissance;Téléphone;Village'

beforeEach(() => importPatients.mockReset())
afterEach(cleanup)

describe('PatientImportPanel', () => {
  it('shows the first patients as they will be recorded, accents included, before any is', async () => {
    pick(`${HEADER}\nTraoré;Aïssata;F;02/05/1994;00112233;Kati\nKeïta;Sékou;H;1988;;`)

    const preview = await screen.findByRole('table', { name: S.patientImport.previewTitle })
    const rows = within(preview).getAllByRole('row')
    expect(rows[1]).toHaveTextContent(/Traoré.*Aïssata.*2 mai 1994.*00112233.*Kati/)
    expect(rows[2]).toHaveTextContent(/Keïta.*Sékou.*1988/)
    expect(importPatients).not.toHaveBeenCalled()
  })

  it('says that the dates are month first, and offers nothing to import', async () => {
    pick(`${HEADER}\nTraoré;Awa;F;5/14/1994;;`)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      S.patientImport.fileMonthFirst(2, '5/14/1994'),
    )
    expect(screen.queryByRole('button', { name: S.patientImport.importButton(1) })).toBeNull()
  })

  it('names the missing columns as the file should', async () => {
    pick('Nom;Sexe;Date de naissance\nTraoré;F;1994')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      S.patientImport.fileMissingColumns('prénoms'),
    )
  })

  it('gives every line left out, to look at, or failed, past the tenth too', async () => {
    const outcome: PatientImportOutcome = {
      created: 1,
      skippedExactDuplicates: Array.from({ length: 12 }, (_, i) => ({
        line: i + 2,
        readableId: `CSK-${i}`,
      })),
      possibleDuplicates: [{ line: 14, readableId: 'CSK-NEW' }],
      failedLines: [15],
    }
    importPatients.mockResolvedValue(outcome)
    pick(`${HEADER}\nTraoré;Awa;F;1994;;`)
    fireEvent.click(await screen.findByRole('button', { name: S.patientImport.importButton(1) }))

    const left = await screen.findByRole('list', {
      name: S.patientImport.doneSkipped(12),
      hidden: true,
    })
    expect(within(left).getAllByRole('listitem', { hidden: true })).toHaveLength(12)
    expect(screen.getByText(S.patientImport.donePossibleItem(14, 'CSK-NEW'))).toBeInTheDocument()
    expect(screen.getByText(S.patientImport.doneFailedItem(15))).toBeInTheDocument()
  })
})
