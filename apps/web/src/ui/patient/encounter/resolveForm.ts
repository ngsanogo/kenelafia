import { getProgram } from '@/clinical/catalog'
import type { ProgramId } from '@kenelafia/domain/programs'
import type { FormDefinition } from '@kenelafia/domain/forms'

/** The clinical form of a program, general medicine's for a program the catalog does not list. */
export function resolveForm(programId: ProgramId): FormDefinition {
  return getProgram(programId)?.form ?? getProgram('general-medicine')!.form
}
