import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react'
import { createRuntime, loadSite, type AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { requestPersistentStorage, refreshStorageEstimate, type StorageStatus } from '@/app/persist'
import { listWorkspaces, newWorkspaceDbName, type WorkspaceEntry } from '@/app/workspaces'
import { persistTabWorkspace, readPersistedTabWorkspace } from '@/auth/tabSession'
import { loadDemoBootstrap } from '@/demo/lazy'
import { demoFacilityByDbName, isDemoBootstrapEnabled } from '@/demo/config'
import { syncFacilityLocaleSession } from '@/i18n'
import { userFacingError } from '@/ui/common/errorMessage'
import type { EntryIntent } from '@/ecosystem/entryIntent'

const demoBootstrap = isDemoBootstrapEnabled()

export type ClinicalBootState = {
  runtime: AppRuntime | null
  setRuntime: Dispatch<SetStateAction<AppRuntime | null>>
  site: SiteSingleton | null
  setSite: Dispatch<SetStateAction<SiteSingleton | null>>
  storage: StorageStatus | null
  setStorage: Dispatch<SetStateAction<StorageStatus | null>>
  error: string | null
  setError: Dispatch<SetStateAction<string | null>>
  workspaces: WorkspaceEntry[] | null
  setWorkspaces: Dispatch<SetStateAction<WorkspaceEntry[] | null>>
  selected: { dbName: string; isNew: boolean } | null
  setSelected: Dispatch<SetStateAction<{ dbName: string; isNew: boolean } | null>>
  demoReady: boolean
  setDemoReady: Dispatch<SetStateAction<boolean>>
  demoProvisioning: boolean
  revokedNotice: boolean
  setRevokedNotice: Dispatch<SetStateAction<boolean>>
  openWorkspace: (dbName: string, isNew: boolean) => void
  recoverDemoOrShow: (err: unknown, cancelled: () => boolean) => Promise<void>
  demoSeedDone: MutableRefObject<boolean>
  didAutoSelect: MutableRefObject<boolean>
}

export function useClinicalBoot(bootEntry: MutableRefObject<EntryIntent | null>): ClinicalBootState {
  const [runtime, setRuntime] = useState<AppRuntime | null>(null)
  const [site, setSite] = useState<SiteSingleton | null>(null)
  const [storage, setStorage] = useState<StorageStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** Demo bootstrap: hold workspace until patients seeded; true when not in demo mode. */
  const [demoReady, setDemoReady] = useState(!demoBootstrap)
  /** Demo bootstrap: provisioning the consultation practice before showing the selector. */
  const [demoProvisioning, setDemoProvisioning] = useState(demoBootstrap)
  const [workspaces, setWorkspaces] = useState<WorkspaceEntry[] | null>(null)
  const [selected, setSelected] = useState<{ dbName: string; isNew: boolean } | null>(null)
  /** Set once this browser erased a facility the server said it revoked. */
  const [revokedNotice, setRevokedNotice] = useState(false)
  const didAutoSelect = useRef(false)
  const demoSeedDone = useRef(false)

  async function recoverDemoOrShow(err: unknown, cancelled: () => boolean): Promise<void> {
    try {
      const demo = await loadDemoBootstrap()
      const reloaded = await demo.recoverDemoBootFailure()
      if (cancelled() || reloaded) return
    } catch {
      /* the rebuild failed — show the original failure below */
    }
    if (!cancelled()) setError(userFacingError(err))
  }

  function openWorkspace(dbName: string, isNew: boolean) {
    if (!isNew) persistTabWorkspace(dbName)
    setSelected({ dbName, isNew })
  }

  /**
   * Entering from the account: the establishment's sealed database on this
   * workstation if it exists, a fresh one otherwise. Each establishment keeps its own database,
   * so a second establishment never shares the first one's rows.
   */
  function selectForEntry(ws: WorkspaceEntry[]): boolean {
    const wanted = bootEntry.current
    if (!wanted) return false
    const known = ws.find((w) => w.siteId === wanted.siteId)
    openWorkspace(known?.dbName ?? newWorkspaceDbName(), !known)
    return true
  }

  // Demo bootstrap: provision the consultation practice, then show the selector.
  useEffect(() => {
    let cancelled = false
    if (demoBootstrap) {
      void loadDemoBootstrap()
        .then((demo) => demo.bootstrapAllDemoFacilities())
        .then(() => listWorkspaces())
        .then(async (ws) => {
          if (cancelled) return
          setWorkspaces(ws)
          setDemoProvisioning(false)
          if (didAutoSelect.current) return
          didAutoSelect.current = true
          if (selectForEntry(ws)) return
          const restored = readPersistedTabWorkspace()
          const known = restored ? ws.find((w) => w.dbName === restored) : undefined
          const only = ws.length === 1 ? ws[0] : undefined
          const product = ws.find((w) => demoFacilityByDbName(w.dbName)?.id === 'cdb')
          const pick = known ?? only ?? product
          if (!pick) return
          persistTabWorkspace(pick.dbName)
          setSelected({ dbName: pick.dbName, isNew: false })
          const demo = await loadDemoBootstrap()
          demo.clearDemoBootHeal()
        })
        .catch((e) => {
          if (cancelled) return
          void recoverDemoOrShow(e, () => cancelled)
        })
      return () => {
        cancelled = true
      }
    }
    void listWorkspaces()
      .then((ws) => {
        if (cancelled) return
        setWorkspaces(ws)
        if (didAutoSelect.current) return
        didAutoSelect.current = true
        if (selectForEntry(ws)) return
        if (ws.length === 0) {
          // First launch (prod or demo): go straight to enrollment / first login.
          setSelected({ dbName: newWorkspaceDbName(), isNew: true })
          return
        }
        if (ws.length === 1) {
          persistTabWorkspace(ws[0].dbName)
          setSelected({ dbName: ws[0].dbName, isNew: false })
          return
        }
        const restored = readPersistedTabWorkspace()
        const known = restored ? ws.find((w) => w.dbName === restored) : undefined
        if (known) setSelected({ dbName: known.dbName, isNew: false })
      })
      .catch((e) => {
        if (!cancelled) setError(userFacingError(e))
      })
    return () => {
      cancelled = true
    }
    // Boot once: workspace list / demo provision must not re-run when helpers change identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Opens the sealed database of the chosen facility (re-run on every facility change).
  // Cleanly closes the previous connection (cleanup) — never two active databases at once.
  useEffect(() => {
    if (!selected) return
    let cancelled = false
    let created: AppRuntime | null = null
    void (async () => {
      const rt = await createRuntime(selected.dbName)
      created = rt
      if (cancelled) return rt.db.close() // effect unmounted (StrictMode) → no leaked connection
      const [loadedSite, storageStatus] = await Promise.all([
        loadSite(rt.db),
        requestPersistentStorage(),
      ])
      if (cancelled) return rt.db.close()
      if (loadedSite && syncFacilityLocaleSession(loadedSite.defaultLocale)) {
        window.location.reload()
        return
      }
      setRuntime(rt)
      setSite(loadedSite ?? null)
      setStorage(storageStatus)
    })().catch((e) => {
      created?.db.close()
      if (cancelled) return
      if (demoBootstrap) {
        void recoverDemoOrShow(e, () => cancelled)
        return
      }
      setError(userFacingError(e))
    })
    return () => {
      cancelled = true
      created?.db.close()
    }
  }, [selected])

  // Switching facility: purge session (each DB has its own users/DEK) and re-run demo hooks.
  useEffect(() => {
    if (!selected) return
    setSite(null)
    demoSeedDone.current = false
    if (demoBootstrap) setDemoReady(false)
    // Intentional: re-purge session only when the DATABASE changes (dbName), not on every new
    // object identity of `selected`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.dbName, demoBootstrap])

  // Storage monitoring (after boot): refreshes the saturation estimate and retries persistence on
  // visibility/install while not yet granted. `storageRef` avoids re-subscribing on every change.
  const storageRef = useRef<StorageStatus | null>(null)
  useEffect(() => {
    storageRef.current = storage
  }, [storage])
  useEffect(() => {
    if (!runtime) return
    let cancelled = false
    const apply = (s: StorageStatus | null) => {
      if (!cancelled && s) setStorage(s)
    }
    const refresh = () => refreshStorageEstimate(storageRef.current).then(apply)
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      if (!storageRef.current?.persisted) void requestPersistentStorage().then(apply)
      else void refresh()
    }
    const onInstalled = () => void requestPersistentStorage().then(apply)
    const id = window.setInterval(() => void refresh(), 5 * 60 * 1000)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('appinstalled', onInstalled)
    return () => {
      cancelled = true
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('appinstalled', onInstalled)
    }
  }, [runtime])

  return {
    runtime,
    setRuntime,
    site,
    setSite,
    storage,
    setStorage,
    error,
    setError,
    workspaces,
    setWorkspaces,
    selected,
    setSelected,
    demoReady,
    setDemoReady,
    demoProvisioning,
    revokedNotice,
    setRevokedNotice,
    openWorkspace,
    recoverDemoOrShow,
    demoSeedDone,
    didAutoSelect,
  }
}

export { demoBootstrap }
