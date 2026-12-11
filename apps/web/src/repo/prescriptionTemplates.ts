/**
 * Prescription templates: named sets of lines a prescriber starts from (own or shared). Never issued
 * as-is — the prescription made from them is checked and sealed like any other.
 *
 * Synced configuration, merged field by field; never deleted, archived by its owner.
 */
import { assertPermissionForContext } from '@kenelafia/api-contract'
import type { MedicationLine, PrescriptionTemplate } from '@kenelafia/domain/entities'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'

export const TEMPLATE_NAME_MAX = 80

export class TemplateInputError extends Error {
  constructor(readonly field: 'name' | 'lines' | 'owner') {
    super(`Invalid prescription template: ${field}`)
    this.name = 'TemplateInputError'
  }
}

/** This prescriber's own templates and the shared ones, by name. */
export async function listPrescriptionTemplates(
  repos: Repositories,
  userId: string,
): Promise<PrescriptionTemplate[]> {
  const all = await repos.prescriptionTemplates.listActive()
  return all
    .filter((t) => t.active && (t.ownerId === userId || t.shared))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Keep a prescription's lines under a name. Only what was prescribed — never what was dispensed. */
export async function savePrescriptionTemplate(
  repos: Repositories,
  input: { name: string; lines: readonly MedicationLine[]; shared: boolean },
  ctx: WriteContext,
): Promise<PrescriptionTemplate> {
  assertPermissionForContext(ctx, 'prescription:write')
  const name = input.name.trim()
  if (!name || name.length > TEMPLATE_NAME_MAX) throw new TemplateInputError('name')
  const lines = input.lines
    .filter((line) => line.label.trim() !== '' && line.dosage.trim() !== '')
    .map((line) => {
      const kept = { ...line }
      delete kept.dispensedQuantity
      return kept
    })
  if (lines.length === 0) throw new TemplateInputError('lines')
  return repos.prescriptionTemplates.create(
    { name, lines, ownerId: ctx.userId, shared: input.shared, active: true },
    ctx,
  )
}

/** Archive a template. Only its owner may; a colleague who does not want a shared one leaves it. */
export async function archivePrescriptionTemplate(
  repos: Repositories,
  id: string,
  ctx: WriteContext,
): Promise<void> {
  assertPermissionForContext(ctx, 'prescription:write')
  const template = await repos.prescriptionTemplates.get(id)
  if (!template || template.ownerId !== ctx.userId) throw new TemplateInputError('owner')
  await repos.prescriptionTemplates.update(id, { active: false }, ctx)
}
