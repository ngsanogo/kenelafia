import type { SettingsPageId } from './SettingsPagesNav'

export const SETTINGS_FOCUS_EVENT = 'kenelafia:settings-focus'
/** A section asked for before Settings was on screen; the next Settings to mount opens it. */
let pendingSection: string | null = null

export function takePendingSection(): string | null {
  const id = pendingSection
  pendingSection = null
  return id
}

export function pageOfPendingSection(
  sections: readonly { id: string; page: SettingsPageId }[],
): SettingsPageId | null {
  return sections.find((x) => x.id === pendingSection)?.page ?? null
}

/**
 * Open the page holding a settings section and bring the section into view (e.g. the sync review
 * queue from a workspace banner). Works whether Settings is already on screen or about to mount.
 */
export function focusSettingsSection(id: string): void {
  pendingSection = id
  window.dispatchEvent(new CustomEvent(SETTINGS_FOCUS_EVENT, { detail: id }))
}

/** Bring a rendered section into view, focus following the eye to its heading. */
export function scrollToSection(id: string): void {
  const target = document.getElementById(`settings-${id}`)
  if (!target) return
  pendingSection = null
  target.scrollIntoView?.({ block: 'start' })
  const heading = target.querySelector<HTMLElement>('h2')
  if (heading) {
    heading.tabIndex = -1
    heading.focus({ preventScroll: true })
  }
}
