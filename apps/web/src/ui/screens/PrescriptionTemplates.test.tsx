// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { PrescriptionTemplate } from '@kenelafia/domain/entities'
import type { AppRuntime } from '@/app/runtime'
import type { WriteContext } from '@/repo/repository'
import { S } from '@/i18n'

const listPrescriptionTemplates = vi.hoisted(() => vi.fn())
const savePrescriptionTemplate = vi.hoisted(() => vi.fn())
const archivePrescriptionTemplate = vi.hoisted(() => vi.fn())
vi.mock('@/repo/prescriptionTemplates', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/prescriptionTemplates')>()),
  listPrescriptionTemplates,
  savePrescriptionTemplate,
  archivePrescriptionTemplate,
}))

import { TemplateBar, TemplatesCard } from './PrescriptionTemplates'

const rt = { repos: {} } as unknown as AppRuntime
const ctx: WriteContext = { siteId: 's1', deviceId: 'd1', userId: 'u1', role: 'Physician' }
const line = { label: 'Paracétamol 500 mg', dosage: '1 cp x3/j' }

function template(id: string, ownerId: string, shared: boolean): PrescriptionTemplate {
  return {
    id,
    kind: 'PrescriptionTemplate',
    name: `Modèle ${id}`,
    ownerId,
    shared,
    active: true,
    lines: [line],
  } as PrescriptionTemplate
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function press(button: HTMLElement): void {
  fireEvent.pointerDown(button)
  fireEvent.pointerUp(button)
  fireEvent.click(button)
}

describe('prescription templates on screen', () => {
  it('keeps the complete lines as a template, shared when asked', async () => {
    listPrescriptionTemplates.mockResolvedValue([])
    savePrescriptionTemplate.mockResolvedValue(template('new', 'u1', true))
    render(<TemplateBar rt={rt} ctx={ctx} lines={[line]} onUse={vi.fn()} />)
    press(await screen.findByRole('button', { name: S.prescription.templateSave }))
    fireEvent.change(screen.getByRole('textbox', { name: S.prescription.templateName }), {
      target: { value: 'Fièvre adulte' },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: S.prescription.templateShared }))
    press(screen.getByRole('button', { name: S.prescription.templateSaveConfirm }))
    await vi.waitFor(() =>
      expect(savePrescriptionTemplate).toHaveBeenCalledWith(
        rt.repos,
        { name: 'Fièvre adulte', lines: [line], shared: true },
        ctx,
      ),
    )
    expect(await screen.findByText(/Modèle new/)).toBeInTheDocument()
  })

  it('offers no template to keep while no line is complete', async () => {
    listPrescriptionTemplates.mockResolvedValue([])
    render(<TemplateBar rt={rt} ctx={ctx} lines={[]} onUse={vi.fn()} />)
    await vi.waitFor(() => expect(listPrescriptionTemplates).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: S.prescription.templateSave })).toBeNull()
  })

  it('lists the prescriber’s templates and a colleague’s shared one, and archives only their own', async () => {
    listPrescriptionTemplates.mockResolvedValue([template('a', 'u1', false), template('b', 'u2', true)])
    archivePrescriptionTemplate.mockResolvedValue(undefined)
    render(<TemplatesCard rt={rt} ctx={ctx} />)
    expect(await screen.findByText('Modèle a')).toBeInTheDocument()
    expect(screen.getByText(S.prescription.templateFromColleague)).toBeInTheDocument()
    const archive = screen.getAllByRole('button', { name: S.prescription.templateArchive })
    expect(archive).toHaveLength(1)
    press(archive[0])
    await vi.waitFor(() => expect(archivePrescriptionTemplate).toHaveBeenCalledWith(rt.repos, 'a', ctx))
  })
})
