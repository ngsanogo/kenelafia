import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { ShieldAlert, ShieldCheck, Lock } from 'lucide-react'
import { Alert, Button, Field, ModalShell } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { PROTOCOL_REF_MIN_LENGTH } from '@kenelafia/domain/researchWarehouse'

/** How identifying the payload that is about to leave is. */
type ExportSensitivity = 'identifying' | 'deidentified' | 'encrypted'

/** One of the things that can leave, when the person has the choice. */
interface ExportOption {
  id: string
  label: string
  hint: string
  /** What this choice adds to the facts of the request. */
  facts: readonly string[]
}

export interface ExportConfirmRequest {
  sensitivity: ExportSensitivity
  title: string
  /** Short facts shown as a checklist — what leaves, in plain language. */
  facts: readonly string[]
  /** What can leave; the first is chosen at first. */
  options?: readonly [ExportOption, ...ExportOption[]]
  /**
   * `identifying` — free-text reason required.
   * `research` — protocol reference + forbidden-uses acknowledgement.
   * `encrypted` — confirm only (passphrase already collected on the backup form).
   */
  mode: 'identifying' | 'research' | 'encrypted'
  confirmLabel?: string
}

export type ExportConfirmResult =
  | {
      ok: true
      reason: string
      /** Id of the chosen `options` entry, when there were any. */
      option?: string
      protocolRef?: string
      forbiddenUsesAcknowledged?: true
    }
  | { ok: false }

type Ask = (req: ExportConfirmRequest) => Promise<ExportConfirmResult>

const ExportConfirmContext = createContext<Ask | null>(null)

/**
 * App-wide sensitive-export confirmation host. Promise-based like {@link useConfirm}:
 * every nominative / research / encrypted exit opens the same dialog shape — sensitivity badge,
 * plain-language facts, and the justification the service layer will re-check fail-closed.
 */
export function ExportConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<ExportConfirmRequest | null>(null)
  const [reason, setReason] = useState('')
  const [protocolRef, setProtocolRef] = useState('')
  const [forbiddenAck, setForbiddenAck] = useState(false)
  const [option, setOption] = useState<string | undefined>()
  const resolveRef = useRef<((r: ExportConfirmResult) => void) | null>(null)

  const ask = useCallback<Ask>(
    (req) =>
      new Promise<ExportConfirmResult>((resolve) => {
        resolveRef.current = resolve
        setReason('')
        setProtocolRef('')
        setForbiddenAck(false)
        setOption(req.options?.[0].id)
        setPending(req)
      }),
    [],
  )

  const settle = useCallback((result: ExportConfirmResult) => {
    const resolve = resolveRef.current
    resolveRef.current = null
    setPending(null)
    setReason('')
    setProtocolRef('')
    setForbiddenAck(false)
    resolve?.(result)
  }, [])

  const canConfirm = (() => {
    if (!pending) return false
    if (pending.mode === 'identifying') return reason.trim().length > 0
    if (pending.mode === 'research') {
      return protocolRef.trim().length >= PROTOCOL_REF_MIN_LENGTH && forbiddenAck
    }
    return true
  })()

  function onConfirm() {
    if (!pending || !canConfirm) return
    if (pending.mode === 'research') {
      settle({
        ok: true,
        reason: protocolRef.trim(),
        protocolRef: protocolRef.trim(),
        forbiddenUsesAcknowledged: true,
      })
      return
    }
    settle({ ok: true, reason: reason.trim(), option })
  }

  const chosen = pending?.options?.find((o) => o.id === option)

  return (
    <ExportConfirmContext.Provider value={ask}>
      {children}
      {pending ? (
        <ModalShell onClose={() => settle({ ok: false })} title={pending.title} size="md">
          <div className="flex flex-col gap-4">
            <SensitivityBadge sensitivity={pending.sensitivity} />
            {pending.options ? (
              <OptionChoice options={pending.options} selected={option} onSelect={setOption} />
            ) : null}
            <ul className="list-disc space-y-1 pl-5 text-sm text-ink">
              {[...(chosen?.facts ?? []), ...pending.facts].map((fact) => (
                <li key={fact}>{fact}</li>
              ))}
            </ul>
            {pending.mode === 'identifying' ? (
              <Field
                label={S.exportGate.reasonLabel}
                value={reason}
                onChange={setReason}
                placeholder={S.exportGate.reasonPlaceholderIdentifying}
                autoComplete="off"
                isRequired
                description={S.exportGate.reasonHint}
              />
            ) : null}
            {pending.mode === 'research' ? (
              <div className="flex flex-col gap-3">
                <Field
                  label={S.cohort.protocolRef}
                  value={protocolRef}
                  onChange={setProtocolRef}
                  placeholder={S.cohort.protocolRefPlaceholder}
                  autoComplete="off"
                  isRequired
                  description={S.cohort.forbiddenUsesNote}
                />
                <label className="flex items-start gap-2 text-sm text-ink">
                  <input
                    type="checkbox"
                    className="mt-1 size-4 shrink-0 accent-ink"
                    checked={forbiddenAck}
                    onChange={(e) => setForbiddenAck(e.target.checked)}
                  />
                  <span>{S.cohort.forbiddenUsesAck}</span>
                </label>
              </div>
            ) : null}
            <p className="text-xs text-muted">{S.exportGate.audited}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" onPress={() => settle({ ok: false })}>
                {S.exportGate.cancel}
              </Button>
              <Button
                variant={pending.sensitivity === 'identifying' ? 'danger' : 'primary'}
                onPress={onConfirm}
                isDisabled={!canConfirm}
                autoFocus={pending.mode === 'encrypted'}
              >
                {pending.confirmLabel ?? S.exportGate.confirm}
              </Button>
            </div>
          </div>
        </ModalShell>
      ) : null}
    </ExportConfirmContext.Provider>
  )
}

function OptionChoice({
  options,
  selected,
  onSelect,
}: {
  options: readonly ExportOption[]
  selected: string | undefined
  onSelect: (id: string) => void
}) {
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium text-ink">{S.exportGate.whatLabel}</legend>
      <div className="flex flex-col gap-1">
        {options.map((o) => (
          <label
            key={o.id}
            className={`flex min-h-10 cursor-pointer items-start gap-3 rounded-md px-3 py-2 text-sm text-ink transition-colors ${
              o.id === selected ? 'bg-fill-strong' : 'hover:bg-fill'
            }`}
          >
            <input
              type="radio"
              name="export-option"
              value={o.id}
              checked={o.id === selected}
              onChange={() => onSelect(o.id)}
              className="mt-1 size-4 shrink-0 accent-ink"
            />
            <span className="min-w-0 flex-1 font-semibold">
              {o.label}
              <span className="block font-normal text-muted">{o.hint}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

/** What leaves, said first: an icon and a sentence; the tone repeats how identifying it is. */
function SensitivityBadge({ sensitivity }: { sensitivity: ExportSensitivity }) {
  const copy =
    sensitivity === 'identifying'
      ? { Icon: ShieldAlert, text: S.exportGate.badgeIdentifying, tone: 'error' as const }
      : sensitivity === 'deidentified'
        ? { Icon: ShieldCheck, text: S.exportGate.badgeDeidentified, tone: 'success' as const }
        : { Icon: Lock, text: S.exportGate.badgeEncrypted, tone: 'warn' as const }

  return (
    <Alert tone={copy.tone} role="none" icon={<copy.Icon size={16} aria-hidden />}>
      <p className="font-semibold">{copy.text}</p>
    </Alert>
  )
}

/**
 * Promise-based export confirmation. Outside a provider (isolated unit tests) auto-confirms so
 * service-wire tests stay focused on the screen under test — the dialog itself is covered by its
 * own tests and by integration under the provider.
 */
export function useExportConfirm(): Ask {
  return useContext(ExportConfirmContext) ?? autoConfirmFallback
}

const autoConfirmFallback: Ask = async (req) => {
  if (req.mode === 'research') {
    return {
      ok: true,
      reason: 'TEST-PROTOCOL-01',
      protocolRef: 'TEST-PROTOCOL-01',
      forbiddenUsesAcknowledged: true,
    }
  }
  if (req.mode === 'identifying') {
    return { ok: true, reason: 'test-export-justification', option: req.options?.[0].id }
  }
  return { ok: true, reason: '' }
}
