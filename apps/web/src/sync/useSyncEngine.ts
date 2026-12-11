import { useEffect, useState, useCallback, useRef } from 'react'
import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { KeyProvider } from '@/repo/keyProvider'
import { SyncEngine, type SyncEngineSnapshot } from './engine'
import type { DivergenceVerdict } from '@kenelafia/api-contract'
import { quietCatch } from '@/ui/shell/quietCatch'

function initialSnapshot(): SyncEngineSnapshot {
  return {
    browserOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
    serverReachability: 'unknown',
    live: false,
    enrolled: false,
    pendingCount: 0,
    reviewCount: 0,
    siteReviewCount: 0,
    phase: 'idle',
    lastSuccessAt: null,
    lastError: null,
    lastAttachmentErrors: 0,
    divergence: null,
  }
}

export interface UseSyncEngineOptions {
  paused?: boolean
  keyProvider?: KeyProvider
  /**
   * Demo-only hook to wipe and restart; production stops sync and waits for a human — this machine
   * may hold the only copy after divergence.
   */
  onDivergence?: (verdict: DivergenceVerdict) => Promise<void> | void
}

export function useSyncEngine(rt: AppRuntime, site: SiteSingleton, opts: UseSyncEngineOptions = {}) {
  const [snapshot, setSnapshot] = useState<SyncEngineSnapshot>(initialSnapshot)
  const engineRef = useRef<SyncEngine | null>(null)
  const pausedRef = useRef(opts.paused ?? false)
  pausedRef.current = opts.paused ?? false
  // Ref: rebuilding the engine on every render would retrigger sync on every keystroke.
  const onDivergenceRef = useRef(opts.onDivergence)
  onDivergenceRef.current = opts.onDivergence

  useEffect(() => {
    const engine = new SyncEngine({
      db: rt.db,
      siteId: site.siteId,
      deviceId: rt.device.deviceId,
      site: { siteId: site.siteId, siteName: site.name, codePrefix: site.codePrefix },
      device: { deviceId: rt.device.deviceId, label: rt.device.label },
      autoEnroll: true,
      keyProvider: opts.keyProvider ?? rt.keyProvider,
      readGuard: rt.readGuard,
      paused: () => pausedRef.current,
      onDivergence: onDivergenceRef.current,
    })
    engineRef.current = engine
    const unsub = engine.subscribe(setSnapshot)
    void engine.start()
    return () => {
      unsub()
      engine.stop()
      engineRef.current = null
    }
  }, [
    rt.db,
    rt.device.deviceId,
    rt.device.label,
    rt.keyProvider,
    rt.readGuard,
    site.siteId,
    site.name,
    site.codePrefix,
    opts.keyProvider,
  ])

  // On unlock, sync immediately so a lock-left banner clears; first render is not a resume (`start`).
  const wasPaused = useRef(opts.paused ?? false)
  useEffect(() => {
    const paused = opts.paused ?? false
    const resumed = wasPaused.current && !paused
    wasPaused.current = paused
    if (resumed) void engineRef.current?.resume().catch(quietCatch('sync.refreshStatus'))
  }, [opts.paused])

  const refreshStatus = useCallback(async () => {
    await engineRef.current?.refreshStatus()
  }, [])

  const triggerSync = useCallback(async () => {
    return engineRef.current?.sync({ quiet: false }) ?? null
  }, [])

  const resumeAfterRollback = useCallback(async () => {
    return engineRef.current?.resumeAfterRollback() ?? null
  }, [])

  return { snapshot, refreshStatus, triggerSync, resumeAfterRollback }
}
