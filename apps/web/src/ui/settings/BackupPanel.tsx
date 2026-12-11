import { useCallback, useState, type ChangeEvent } from 'react'
import { useLoadEffect } from '../common/useLoadEffect'
import { Download, KeyRound, Lock, ShieldAlert, ShieldCheck, Upload } from 'lucide-react'
import { Button, Card, Field } from '@/ui/common/primitives'
import type { AppRuntime } from '@/app/runtime'
import { sessionActor, sessionCan, type Session } from '@/auth/session'
import { assertBreakGlassEligible } from '@kenelafia/api-contract'
import { logAccessBestEffort, recordBreakGlass } from '@/repo/accessLog'
import { exportBackup, importBackup, restoreBackup, type ImportedBackup } from '@/backup/backup'
import { useExportConfirm } from '@/ui/common/ExportConfirmDialog'
import type { EncryptedContainer } from '@/backup/crypto'
import { assessLocalBackupRisk, readLastBackupAt, recordBackupTaken } from '@/repo/backupStatus'
import type { BackupRisk } from '@kenelafia/domain/backupRisk'
import { BackupRiskBanner } from '../shell/BackupRiskBanner'
import { downloadTextFile } from '@/ui/common/download'
import { nowIso } from '@/core/clock'
import { S } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import { userFacingError } from '@/ui/common/errorMessage'

/**
 * Encrypted backup/restore on external media (USB key). The file is encrypted (AES-GCM) with a
 * passphrase that is never stored; on import, the fingerprint is verified before any merge.
 * Restore merges without overwriting a more recent local write (LWW HLC) or the workstation identity.
 *
 * Since the central server, this is no longer the only safety net: synced data also lives
 * on the server, whose database is archived continuously for point-in-time recovery (pgBackRest).
 * This backup protects what has not left the workstation yet — exactly what
 * `@kenelafia/domain/backupRisk` measures.
 */
export function BackupPanel({ rt, session }: { rt: AppRuntime; session: Session }) {
  const [risk, setRisk] = useState<BackupRisk | null>(null)
  const [lastBackupAt, setLastBackupAt] = useState<string | undefined>(undefined)

  // Re-read on mount and after each successful export: the banner must disappear before the eyes of
  // the user who just backed up, otherwise the advice looks ignored.
  //
  // Never reject: this banner is advice, not a panel function. If the read fails (database closed by
  // another tab migrating schema, app shutting down mid-read…), stay silent — silence is already the
  // default — and the export/import buttons remain usable. Letting the promise reject would break
  // the screen for simple advice.
  const refresh = useCallback(async () => {
    try {
      const [next, last] = await Promise.all([
        assessLocalBackupRisk(rt.db, nowIso()),
        readLastBackupAt(rt.db),
      ])
      setRisk(next)
      setLastBackupAt(last)
    } catch {
      // Advice unavailable → say nothing rather than lie or crash.
    }
  }, [rt])

  useLoadEffect(refresh)

  return (
    <Card title={S.backup.title} description={S.backup.intro}>
      {risk ? <BackupRiskBanner risk={risk} /> : null}
      <p className="mb-6 text-sm text-ink">
        {lastBackupAt ? S.backup.lastBackup(formatRecordedDay(lastBackupAt)) : S.backup.neverBackedUp}
      </p>
      <div className="grid gap-x-10 gap-y-8 sm:grid-cols-2">
        <ExportSection rt={rt} session={session} onExported={refresh} />
        <ImportSection rt={rt} session={session} />
      </div>
    </Card>
  )
}

function ExportSection({
  rt,
  session,
  onExported,
}: {
  rt: AppRuntime
  session: Session
  onExported: () => Promise<void>
}) {
  const [pass, setPass] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null)
  const confirmExport = useExportConfirm()

  // Export = patient data leaving the workstation → `data:export` permission (RBAC §7.2). A role
  // without it may still export in emergency via break-glass (justification logged).
  const canExport = sessionCan(session, 'data:export')
  const [bgReason, setBgReason] = useState('')
  const [bgUnlocked, setBgUnlocked] = useState(false)
  const exportAllowed = canExport || (bgUnlocked && !canExport)

  async function unlockBreakGlass() {
    if (!bgReason.trim() || canExport) return
    // Hard refuse if permission is not eligible: break-glass opens `data:export`, never
    // administration, so the eligibility list must be checked explicitly.
    assertBreakGlassEligible('data:export', session.user.role)
    await recordBreakGlass(
      rt.db,
      { actor: sessionActor(session), targetType: 'backup', reason: bgReason.trim() },
      rt.keyProvider,
    )
    setBgUnlocked(true)
  }

  async function run() {
    if (!exportAllowed) return
    if (pass.length < 8) return setMsg(S.backup.passphraseTooShort)
    // Typo safety net: a mistyped passphrase would encrypt without error a file that
    // nobody could ever open again. Require it twice identically before exporting.
    if (pass !== confirm) return setMsg(S.backup.passphraseMismatch)

    const gate = await confirmExport({
      sensitivity: 'encrypted',
      title: S.exportGate.titleEncrypted,
      facts: [S.exportGate.factBackup],
      mode: 'encrypted',
    })
    if (!gate.ok) return

    setBusy(true)
    setMsg(null)
    setRecoveryKey(null)
    try {
      // Single timestamp for export and its audit trail: the bundle carries `exportedAt`, and protection
      // is tied to that date. Two distinct `nowIso()` calls would create a gap where a
      // change would look "covered" when it is not.
      const at = nowIso()
      const {
        container,
        bundle,
        recoveryKey: rk,
      } = await exportBackup(rt.db, rt.device.deviceId, pass, at, rt.readGuard)
      downloadTextFile(
        JSON.stringify(container),
        `kenelafia-sauvegarde-${at.slice(0, 10)}.json`,
        'application/json',
      )
      // After download: timestamp only what actually left the workstation.
      await recordBackupTaken(rt.db, at)
      await onExported()
      setPass('')
      setConfirm('')
      setRecoveryKey(rk)
      setMsg(S.backup.exportDone(bundle.counts.patients, bundle.counts.observations))
      void logAccessBestEffort(
        rt.db,
        {
          actor: sessionActor(session),
          action: 'export',
          targetType: 'backup',
          emergency: !canExport,
          reason: bgUnlocked ? bgReason.trim() : undefined,
        },
        rt.keyProvider,
      )
    } catch (e) {
      setMsg(userFacingError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="flex flex-col gap-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
        <Download size={16} aria-hidden className="shrink-0" /> {S.backup.exportTitle}
      </h3>
      <Field
        label={S.backup.passphrase}
        type="password"
        value={pass}
        onChange={setPass}
        autoComplete="new-password"
        description={S.backup.passphraseHint}
      />
      <Field
        label={S.backup.passphraseConfirm}
        type="password"
        value={confirm}
        onChange={setConfirm}
        autoComplete="new-password"
      />
      {!canExport && !bgUnlocked ? (
        <div className="flex flex-col gap-3 rounded-md bg-warn-soft px-4 py-3">
          <p className="flex items-center gap-2 text-sm font-semibold text-ink">
            <ShieldAlert size={16} aria-hidden className="shrink-0" /> {S.backup.administratorOnly}
          </p>
          <p className="text-sm text-ink">{S.backup.breakGlassHint}</p>
          <Field
            label={S.backup.breakGlassReason}
            value={bgReason}
            onChange={setBgReason}
            autoComplete="off"
          />
          <div>
            <Button onPress={() => void unlockBreakGlass()} isDisabled={!bgReason.trim()}>
              {S.backup.breakGlassAction}
            </Button>
          </div>
        </div>
      ) : null}
      {bgUnlocked ? (
        <p className="flex items-center gap-2 text-sm font-medium text-warn">
          <ShieldAlert size={16} aria-hidden className="shrink-0" /> {S.backup.breakGlassActive}
        </p>
      ) : null}
      <div>
        <Button
          onPress={() => void run()}
          isDisabled={busy || pass.length < 8 || pass !== confirm || !exportAllowed}
        >
          {busy ? S.backup.exporting : S.backup.exportAction}
        </Button>
      </div>
      {msg ? <p className="text-sm text-ink">{msg}</p> : null}
      {recoveryKey ? (
        <div className="flex flex-col gap-1 rounded-md bg-warn-soft px-4 py-3">
          <p className="flex items-center gap-2 text-sm font-semibold text-ink">
            <KeyRound size={16} aria-hidden className="shrink-0" /> {S.backup.recoveryKeyTitle}
          </p>
          <p className="font-mono text-base font-semibold break-all text-ink select-all">
            {recoveryKey}
          </p>
          <p className="text-sm text-ink">{S.backup.recoveryKeyHint}</p>
        </div>
      ) : null}
    </section>
  )
}

function ImportSection({ rt, session }: { rt: AppRuntime; session: Session }) {
  // Restoring merges an uploaded bundle into the live clinical database — data injection, a privileged
  // admin act (RBAC `data:import`, AdminSI only). Anyone could sign their own backup, so a caregiver
  // without this permission must not be able to inject one.
  const canImport = sessionCan(session, 'data:import')
  const [pass, setPass] = useState('')
  const [container, setContainer] = useState<EncryptedContainer | null>(null)
  const [preview, setPreview] = useState<ImportedBackup | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  function pickFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    setPreview(null)
    setMsg(null)
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        setContainer(JSON.parse(reader.result as string) as EncryptedContainer)
      } catch {
        setMsg(S.backup.unreadableFile)
      }
    }
    reader.readAsText(file)
  }

  async function verify() {
    if (!container) return setMsg(S.backup.pickFileFirst)
    setBusy(true)
    setMsg(null)
    try {
      setPreview(await importBackup(container, pass))
    } catch (e) {
      setMsg(userFacingError(e))
    } finally {
      setBusy(false)
    }
  }

  async function restore() {
    if (!preview || !canImport) return
    setBusy(true)
    try {
      const stats = await restoreBackup(rt.db, preview.bundle)
      setMsg(S.backup.restoreDone(stats.applied, stats.skipped))
      setPreview(null)
      setConfirming(false)
    } catch (e) {
      setMsg(userFacingError(e))
    } finally {
      setBusy(false)
    }
  }

  if (!canImport) {
    return (
      <section className="flex flex-col gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
          <Upload size={16} aria-hidden className="shrink-0" /> {S.backup.restoreTitle}
        </h3>
        <p className="flex items-center gap-2 text-sm text-muted">
          <Lock size={16} aria-hidden className="shrink-0" />
          {S.backup.restoreForbidden}
        </p>
      </section>
    )
  }

  return (
    <section className="flex flex-col gap-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
        <Upload size={16} aria-hidden className="shrink-0" /> {S.backup.restoreTitle}
      </h3>
      <input
        type="file"
        accept="application/json,.json"
        onChange={pickFile}
        aria-label={S.backup.restoreTitle}
        className="text-sm text-muted file:mr-3 file:min-h-10 file:cursor-pointer file:rounded-md file:border-0 file:bg-fill file:px-4 file:text-sm file:font-medium file:text-ink hover:file:bg-fill-strong"
      />
      <Field
        label={S.backup.restorePassphrase}
        type="password"
        value={pass}
        onChange={setPass}
        autoComplete="off"
      />
      {!preview ? (
        <div>
          <Button onPress={() => void verify()} isDisabled={busy || !container}>
            {busy ? S.backup.verifying : S.backup.verifyAction}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col items-start gap-2 text-sm">
          <p
            className={`flex items-center gap-2 font-medium ${preview.digestOk ? 'text-ok' : 'text-alert'}`}
          >
            {preview.digestOk ? (
              <ShieldCheck size={16} aria-hidden className="shrink-0" />
            ) : (
              <ShieldAlert size={16} aria-hidden className="shrink-0" />
            )}
            {preview.digestOk ? S.backup.digestOk : S.backup.digestBad}
          </p>
          <p className="text-ink">
            {S.backup.restoreSummary(
              preview.bundle.counts.patients,
              preview.bundle.counts.observations,
              formatRecordedDay(preview.bundle.exportedAt),
            )}
          </p>
          {/* Two presses: the merge into the live record cannot be taken back. */}
          {confirming ? (
            <Button variant="danger" onPress={() => void restore()} isDisabled={busy}>
              {S.backup.restoreConfirm}
            </Button>
          ) : (
            <Button onPress={() => setConfirming(true)} isDisabled={busy || !preview.digestOk}>
              {S.backup.restoreAction}
            </Button>
          )}
        </div>
      )}
      {msg ? <p className="text-sm text-ink">{msg}</p> : null}
    </section>
  )
}
