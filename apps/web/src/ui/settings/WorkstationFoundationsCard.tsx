import { useEffect, useState } from 'react'
import { Card } from '@/ui/common/primitives'
import { readHlc, type AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { Session } from '@/auth/session'
import type { StorageStatus } from '@/app/persist'
import { hlcToString } from '@/core/hlc'
import { roleLabel } from '@/auth/roleLabel'
import { S } from '@/i18n'
import { quietCatch } from '@/ui/shell/quietCatch'

/** Workstation identity / durability for IT admins — not on the clinical Home screen. */
export function WorkstationFoundationsCard({
  rt,
  site,
  session,
  storage,
}: {
  rt: AppRuntime
  site: SiteSingleton
  session: Session
  storage: StorageStatus | null
}) {
  const [hlc, setHlc] = useState('—')
  useEffect(() => {
    readHlc(rt.db)
      .then((s) => setHlc(hlcToString(s, rt.device.deviceId)))
      .catch(quietCatch('settings.foundations.hlc'))
  }, [rt])

  return (
    <Card title={S.home.foundationsTitle} description={S.home.foundationsBody}>
      <dl className="grid grid-cols-2 gap-x-8 gap-y-4 text-sm sm:grid-cols-3">
        <Meta label={S.home.metaSite} value={site.name} />
        <Meta label={S.home.metaCodePrefix} value={site.codePrefix} />
        <Meta label={S.home.metaDevice} value={rt.device.deviceId.slice(0, 8) + '…'} mono />
        <Meta label={S.home.metaHlc} value={hlc} mono />
        <Meta
          label={S.home.metaStorage}
          value={
            storage?.persisted
              ? S.home.storagePersistent
              : storage?.supported
                ? S.home.storageNotGuaranteed
                : S.home.storageUnknown
          }
        />
        <Meta label={S.home.metaRecovery} value={S.home.recoveryRequeued(rt.recovery.requeued)} />
        <Meta
          label={S.home.metaCpnSchedule}
          value={site.cpnSchedule === 'WHO8' ? S.home.cpnWho8 : S.home.cpnFanc4}
        />
        <Meta label={S.home.metaTerm} value={site.termDays === 287 ? S.home.term287 : S.home.term280} />
        <Meta label={S.home.metaRole} value={roleLabel(session.user.role)} />
      </dl>
    </Card>
  )
}

function Meta({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted">{label}</dt>
      <dd className={`mt-1 text-ink ${mono ? 'font-mono break-all' : 'break-words'}`}>{value}</dd>
    </div>
  )
}
