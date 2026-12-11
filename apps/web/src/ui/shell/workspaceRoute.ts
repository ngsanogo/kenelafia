/**
 * The clinical shell's address: `/pro/<screen>` names the screen on show, so the browser's
 * Back returns to the previous screen — on a tablet, the system's back gesture too — and a reload
 * opens the same screen again.
 *
 * Screen ids only, never a patient's: an address lands in the browser's history, its autocomplete
 * and a screenshot, and a chart's id there would say who was seen. `/pro/compte`, `/pro/platform`
 * and an old `#/rdv` link are other doors (`App.tsx`), never a screen id.
 */
import { useEffect, useRef } from 'react'
import { parseProPath, workspacePath } from '@/app/proRoute'
import type { WorkspaceTabId } from './TopBar'

export function workspaceHref(tab: WorkspaceTabId): string {
  return workspacePath(tab)
}

/** The screen an address names, or `null` when it names none of `available`. */
export function tabFromPath(
  pathname: string,
  available: readonly WorkspaceTabId[],
): WorkspaceTabId | null {
  const loc = parseProPath(pathname)
  if (!loc || loc.door !== 'shell' || !loc.tab) return null
  return (available as readonly string[]).includes(loc.tab) ? (loc.tab as WorkspaceTabId) : null
}

/**
 * Keeps the address on the screen on show, and shows the screen Back returns to. The screen the
 * shell opens on replaces the address it was opened with; each later screen is one step of history.
 */
export function useWorkspaceAddress(
  tab: WorkspaceTabId,
  available: readonly WorkspaceTabId[],
  show: (tab: WorkspaceTabId) => void,
): void {
  const opened = useRef(false)
  useEffect(() => {
    const wanted = workspaceHref(tab)
    if (window.location.pathname !== wanted) {
      if (opened.current) window.history.pushState(null, '', wanted)
      else window.history.replaceState(window.history.state, '', wanted)
    }
    opened.current = true
  }, [tab])

  // A stable key, so the listener is not replaced on every render of the shell.
  const availableKey = available.join(' ')
  useEffect(() => {
    const ids = availableKey.split(' ') as WorkspaceTabId[]
    const onPop = () => {
      const named = tabFromPath(window.location.pathname, ids)
      if (named) show(named)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [availableKey, show])
}
