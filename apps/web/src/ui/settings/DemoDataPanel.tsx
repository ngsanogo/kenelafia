import { useState } from 'react'
import { CircleCheck } from 'lucide-react'
import { Button, Card } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { loadDemoSeed } from '@/demo/lazy'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { demoSeedMessage } from './demoSeedMessage'

/**
 * Loads synthetic patients for demo/dev (idempotent). Own file, `lazy()` behind `demoToolsEnabled()`,
 * so the demo graph never lands in the production bundle.
 */
export default function DemoDataPanel({ rt, session }: { rt: AppRuntime; session: Session }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  async function load(force?: boolean) {
    setBusy(true)
    setMessage(null)
    try {
      const { seedDemoData } = await loadDemoSeed()
      const result = await seedDemoData(rt.db, rt.repos, rt.patientIndex, session.ctx, { force })
      setMessage(demoSeedMessage(result))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title={S.settings.demo} description={S.settings.demoHint}>
      <div className="flex flex-wrap items-center gap-2">
        <Button onPress={() => void load()} isDisabled={busy}>
          {busy ? S.settings.demoBusy : S.settings.demoLoad}
        </Button>
        <Button variant="quiet" onPress={() => void load(true)} isDisabled={busy}>
          {busy ? S.settings.demoBusy : S.settings.demoBulkLoad}
        </Button>
        {message ? (
          <span role="status" className="inline-flex items-center gap-1 text-sm text-ink">
            <CircleCheck size={16} aria-hidden className="shrink-0" />
            {message}
          </span>
        ) : null}
      </div>
      <p className="mt-3 text-sm text-muted">{S.settings.demoBulkHint}</p>
      <p className="mt-1 text-sm text-muted">{S.settings.demoTestOnly}</p>
    </Card>
  )
}
