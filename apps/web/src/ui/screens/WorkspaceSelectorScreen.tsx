import { useState } from 'react'
import { AlertTriangle, ChevronRight, Trash2 } from 'lucide-react'
import { Alert, Button, IconButton } from '@/ui/common/primitives'
import { CenteredLayout, ScreenTitle } from './doorChrome'
import { S, fmt } from '@/i18n'
import { openAccount } from '@/ecosystem/accountRoute'
import type { WorkspaceEntry } from '@/app/workspaces'

/**
 * Facility selector at startup: the facilities OPENED IN THIS BROWSER. Shown when several coexist
 * on the workstation — or on demand via "Changer d'établissement". Each facility opens ITS sealed
 * database: records never mix (see app/workspaces). The facilities a person belongs to are listed
 * on their account (`/pro/compte`), which this screen links to.
 */
export function WorkspaceSelectorScreen({
  workspaces,
  onOpen,
  onCreate,
  onDelete,
  onSetupFirstDevice,
  notice,
}: {
  workspaces: WorkspaceEntry[]
  /** Why the list looks the way it does — e.g. a facility this browser just erased. */
  notice?: string
  onOpen: (dbName: string) => void
  /** Demo-only: create a new local establishment. */
  onCreate?: () => void
  /** Demo-only: delete local establishment data. */
  onDelete?: (entry: WorkspaceEntry) => void
  /** Production: open a local workspace shell then sign in (identifier + password). */
  onSetupFirstDevice?: () => void
}) {
  // Two-step delete confirmation (irreversible, §7): dbName awaiting confirmation.
  const [confirming, setConfirming] = useState<string | null>(null)

  return (
    <CenteredLayout brand>
      <ScreenTitle title={S.workspaces.title} subtitle={S.workspaces.subtitle} />

      {notice ? (
        <Alert tone="warn" icon={<AlertTriangle size={16} aria-hidden />}>
          {notice}
        </Alert>
      ) : null}

      <div className="flex flex-col gap-4">
        {workspaces.length === 0 ? (
          <p className="text-base text-muted">{S.workspaces.empty}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {workspaces.map((w) => (
              <li key={w.dbName}>
                {confirming === w.dbName ? (
                  <div className="flex flex-col gap-3 rounded-md bg-alert-soft p-4">
                    <p className="flex items-start gap-2 text-sm text-ink">
                      <span className="flex h-5 shrink-0 items-center">
                        <AlertTriangle size={16} className="text-alert" aria-hidden />
                      </span>
                      <span>{fmt(S.workspaces.deleteConfirmBody, { name: w.name })}</span>
                    </p>
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button onPress={() => setConfirming(null)}>{S.workspaces.deleteCancel}</Button>
                      <Button
                        variant="danger"
                        onPress={() => {
                          setConfirming(null)
                          onDelete?.(w)
                        }}
                      >
                        {S.workspaces.deleteConfirm}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onOpen(w.dbName)}
                      className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-fill"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block text-base font-semibold break-words text-ink">
                          {w.name}
                        </span>
                        <span className="block text-sm text-muted">{w.codePrefix}</span>
                      </span>
                      <ChevronRight size={16} className="shrink-0 text-muted" aria-hidden />
                    </button>
                    {onDelete ? (
                      <IconButton
                        label={fmt(S.workspaces.deleteAria, { name: w.name })}
                        onPress={() => setConfirming(w.dbName)}
                      >
                        <Trash2 size={16} aria-hidden />
                      </IconButton>
                    ) : null}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        {onCreate ? (
          <Button variant="primary" size="lg" onPress={onCreate} className="w-full">
            {S.workspaces.create}
          </Button>
        ) : onSetupFirstDevice ? (
          <Button variant="primary" size="lg" onPress={onSetupFirstDevice} className="w-full">
            {workspaces.length === 0 ? S.workspaces.signIn : S.workspaces.signInOther}
          </Button>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-sm text-muted">{S.workspaces.sealedNote}</p>
        <button
          type="button"
          onClick={() => openAccount()}
          className="inline-flex min-h-6 items-center self-start text-left text-sm text-ink underline underline-offset-2 transition-colors hover:text-muted"
        >
          {S.workspaces.accountEntry}
        </button>
      </div>
    </CenteredLayout>
  )
}
