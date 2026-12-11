import { useState, type FormEvent } from 'react'
import { AlertTriangle } from 'lucide-react'
import type { SiteSummary } from '@kenelafia/api-contract'
import { renamePlatformSite } from '@/api/platform'
import { S, fmt } from '@/i18n'
import { Alert, Button, Field, SectionHeading } from '@/ui/common/primitives'

/**
 * Rename a facility. Its record prefix is printed in every record number it already
 * issued, so the form says it stays and offers no way to change it.
 */
export function SiteRenameForm({
  site,
  onRenamed,
}: {
  site: SiteSummary
  onRenamed: () => Promise<void>
}) {
  const [name, setName] = useState(site.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    if (!name.trim()) {
      setError(S.platform.rename.errName)
      return
    }
    setBusy(true)
    try {
      await renamePlatformSite(site.siteId, name.trim())
      await onRenamed()
    } catch {
      setError(S.platform.console.actionError)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <SectionHeading
        level="h3"
        title={S.platform.rename.title}
        description={fmt(S.platform.rename.hint, { prefix: site.codePrefix })}
      />
      <Field label={S.platform.rename.name} value={name} onChange={setName} maxLength={120} />
      {error ? (
        <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
          {error}
        </Alert>
      ) : null}
      <Button type="submit" className="self-start" isDisabled={busy}>
        {S.platform.rename.save}
      </Button>
    </form>
  )
}
