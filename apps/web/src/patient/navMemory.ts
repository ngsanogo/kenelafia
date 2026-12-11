/**
 * Last directory search in this tab so "Retour" restores those results, not an empty `/annuaire`.
 */
import type { DirectoryQuery } from '@kenelafia/api-contract'
import { directorySearchPath } from './route'

const KEY = 'kenelafia.patient.directoryReturn'

export function rememberDirectorySearch(query: DirectoryQuery): void {
  try {
    sessionStorage.setItem(KEY, directorySearchPath(query))
  } catch {
    // Private mode / quota: bare `/annuaire` still works.
  }
}

export function directoryReturnHref(): string {
  try {
    const stored = sessionStorage.getItem(KEY)
    if (stored && stored.startsWith('/annuaire')) return stored
  } catch {
    // ignore
  }
  return '/annuaire'
}
