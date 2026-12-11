import { S } from '@/i18n'
import type { User } from '@kenelafia/domain/entities'
import { roleLabel } from '@/auth/roleLabel'

/**
 * Contextual, per-screen help.
 *
 * A screen declares a help key and the app renders that topic in a modal. The help text lives in
 * the SAME i18n catalogue as every other UI string (`packages/i18n`), not in separate pages beside
 * the product: it is translated by the same mechanism and advances with the interface instead of
 * drifting from the screens it describes.
 *
 * This module holds only the STRUCTURE — which topics exist and which roles each addresses. Every
 * user-visible string (title, body, role labels) is resolved from `S.help`, never hard-coded here,
 * so the fr/en parity guard covers it like any other UI text.

 */

/**
 * Who a help topic addresses. Declared before the content, so a topic is written for its readers.
 * The application's own jobs, shown with the same labels as everywhere else.
 */
export type HelpRole = User['role'] | 'everyone'

/** Stable key a screen passes to request its help. Matches a key under `S.help.topics`. */
export type HelpTopicKey = 'patients'

/** The roles a topic addresses. The strings come from `S.help`; only the structure lives here. */
export const HELP_TOPICS: Record<HelpTopicKey, { roles: readonly HelpRole[] }> = {
  patients: { roles: ['Physician', 'Nurse', 'Midwife', 'MedicalSecretary'] },
}

/** Resolved help content for a topic — title, the roles it addresses, and the body paragraphs. */
export interface ResolvedHelp {
  title: string
  /** Role labels, resolved with `roleLabel`, in the order declared. */
  roles: readonly string[]
  body: readonly string[]
}

/**
 * Resolves a topic to its displayable strings. Kept separate from the component so the resolution
 * (registry structure + i18n lookup) is unit-testable without rendering.
 */
export function resolveHelp(topic: HelpTopicKey): ResolvedHelp {
  const content = S.help.topics[topic]
  const roles = HELP_TOPICS[topic].roles.map(helpRoleLabel)
  return { title: content.title, roles, body: content.body }
}

/** The label of a help audience: a job's label, or "every role". */
export function helpRoleLabel(role: HelpRole): string {
  return role === 'everyone' ? S.help.everyone : roleLabel(role)
}
