import Dexie, { type Table } from 'dexie'
import { newUuid } from '@/core/ids'
import { nowIso } from '@/core/clock'

/**
 * Registry of facilities (contexts) present on this workstation — local multi-facility.
 *
 * Each facility lives in its own IndexedDB database (`dbName`): no query can leak across
 * facilities since they never open the same database, and each keeps its own site singleton,
 * vault (DEK), IPP counters, and log.
 *
 * This registry is a small separate database (`kenelafia-facilities`) holding only non-sensitive
 * pointers (facility name, target database, dates) — no patient data — readable before opening any
 * facility database, to display the selector at startup.
 */

const REGISTRY_DB_NAME = 'kenelafia-facilities'

/** Non-sensitive pointer to a facility's sealed database. */
export interface WorkspaceEntry {
  /** Name of the facility's IndexedDB database (primary key of the registry). */
  dbName: string
  siteId: string
  name: string
  codePrefix: string
  createdAt: string
  /** Last opening (selector sort order: most recent first). */
  lastUsedAt: string
}

class WorkspaceRegistryDB extends Dexie {
  workspaces!: Table<WorkspaceEntry, string>
  constructor() {
    super(REGISTRY_DB_NAME)
    this.version(1).stores({ workspaces: 'dbName, lastUsedAt' })
  }
}

let _registry: WorkspaceRegistryDB | null = null
function registry(): WorkspaceRegistryDB {
  return (_registry ??= new WorkspaceRegistryDB())
}

/** Unique database name for a new facility (never reused). */
export function newWorkspaceDbName(): string {
  return `kenelafia-ws-${newUuid()}`
}

/** Facilities on this workstation, most recently opened first. */
export async function listWorkspaces(): Promise<WorkspaceEntry[]> {
  const rows = await registry().workspaces.toArray()
  return rows.sort((a, b) => (a.lastUsedAt < b.lastUsedAt ? 1 : a.lastUsedAt > b.lastUsedAt ? -1 : 0))
}

/** Adds/updates a facility in the registry (after a successful enrollment). */
export async function registerWorkspace(entry: WorkspaceEntry): Promise<void> {
  await registry().workspaces.put(entry)
}

/** Marks a facility as opened right now (moves it to the top of the selector). */
export async function touchWorkspace(dbName: string): Promise<void> {
  await registry().workspaces.update(dbName, { lastUsedAt: nowIso() })
}

/** Removes a facility from the registry (does not erase its data; internal use). */
async function removeWorkspace(dbName: string): Promise<void> {
  await registry().workspaces.delete(dbName)
}

/**
 * Permanently deletes a facility: its registry entry and its sealed database. Irreversible — call
 * only behind an explicit confirmation (health data).
 */
export async function deleteWorkspaceData(dbName: string): Promise<void> {
  await removeWorkspace(dbName)
  await Dexie.delete(dbName)
}

/** Tests only: closes the in-memory registry connection and erases the registry database. */
export async function __resetWorkspaceRegistryForTests(): Promise<void> {
  if (_registry) {
    _registry.close()
    _registry = null
  }
  await Dexie.delete(REGISTRY_DB_NAME)
}
