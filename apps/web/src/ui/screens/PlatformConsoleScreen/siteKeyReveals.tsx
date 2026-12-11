import { useState } from 'react'
import { AlertTriangle, Check, Copy } from 'lucide-react'
import type { CreateSiteResponse } from '@kenelafia/api-contract'
import { Alert, Button } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { ConsolePage } from './ConsolePage'

function CopyableValue({
  label,
  value,
  copyLabel,
  copied,
  onCopy,
}: {
  label: string
  value: string
  copyLabel: string
  copied: boolean
  onCopy: () => void
}) {
  return (
    <div className="flex flex-col gap-2">
      <dt className="text-muted">{label}</dt>
      <dd className="flex flex-col items-start gap-2">
        <code className="block w-full rounded-md bg-fill px-3 py-2 font-mono text-sm break-all text-ink">
          {value}
        </code>
        <Button onPress={onCopy}>
          {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
          {copied ? S.platform.created.copied : copyLabel}
        </Button>
      </dd>
    </div>
  )
}

export function RegeneratedKeyReveal({
  regenerated,
  onDone,
}: {
  regenerated: { name: string; installationKey: string }
  onDone: () => void
}) {
  const [copied, setCopied] = useState(false)

  function copy() {
    void navigator.clipboard.writeText(regenerated.installationKey).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    })
  }

  return (
    <ConsolePage narrow>
      <header>
        <h1 className="text-xl font-semibold">{S.platform.console.regeneratedTitle}</h1>
      </header>
      <Alert tone="warn" icon={<AlertTriangle size={16} aria-hidden />}>
        {fmt(S.platform.console.regeneratedSubtitle, { name: regenerated.name })}
      </Alert>
      <dl className="flex flex-col gap-6">
        <CopyableValue
          label={S.platform.created.installationKey}
          value={regenerated.installationKey}
          copyLabel={S.platform.created.copyToken}
          copied={copied}
          onCopy={copy}
        />
      </dl>
      <Button variant="primary" className="self-start" onPress={onDone}>
        {S.platform.created.done}
      </Button>
    </ConsolePage>
  )
}

export function CreatedSiteReveal({
  created,
  onDone,
}: {
  created: CreateSiteResponse
  onDone: () => void
}) {
  const [copied, setCopied] = useState<'token' | 'siteId' | null>(null)

  function copy(text: string, kind: 'token' | 'siteId') {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(kind)
      window.setTimeout(() => setCopied(null), 2000)
    })
  }

  return (
    <ConsolePage narrow>
      <header>
        <h1 className="text-xl font-semibold">{S.platform.created.title}</h1>
        <p className="mt-1 text-muted">{S.platform.created.subtitle}</p>
      </header>
      <dl className="flex flex-col gap-6">
        <div className="flex flex-col gap-1">
          <dt className="text-muted">{S.platform.created.siteName}</dt>
          <dd className="text-base font-medium break-words">{created.site.name}</dd>
        </div>
        <div className="flex flex-col gap-1">
          <dt className="text-muted">{S.platform.created.adminUsername}</dt>
          <dd className="text-base font-medium break-words">{created.bootstrapAdmin.username}</dd>
        </div>
        <CopyableValue
          label={S.platform.created.siteId}
          value={created.site.siteId}
          copyLabel={S.platform.created.copySiteId}
          copied={copied === 'siteId'}
          onCopy={() => copy(created.site.siteId, 'siteId')}
        />
        <CopyableValue
          label={S.platform.created.installationKey}
          value={created.installationKey}
          copyLabel={S.platform.created.copyToken}
          copied={copied === 'token'}
          onCopy={() => copy(created.installationKey, 'token')}
        />
      </dl>
      <Alert tone="warn" icon={<AlertTriangle size={16} aria-hidden />}>
        {S.platform.created.keyOnce}
      </Alert>
      <Button variant="primary" className="self-start" onPress={onDone}>
        {S.platform.created.done}
      </Button>
    </ConsolePage>
  )
}
