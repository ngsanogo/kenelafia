// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import type { Session } from '@/auth/session'
import { S } from '@/i18n'
import { BackupPanel } from './BackupPanel'

/**
 * What this test covers: the panel's resilience — not the risk rule (proven as a pure unit in
 * `domain/backupRisk.test.ts`), nor the banner's rendering (`BackupRiskBanner.test.tsx`).
 *
 * A failed risk read (e.g. database closed mid-read) must not escape as an unhandled rejection: the
 * advice stays silent, and the export/import buttons remain usable.
 */

let openDbs: AppRuntime[] = []
const dbNames: string[] = []
let counter = 0

async function setup() {
  const dbName = `kenelafia-backup-panel-test-${counter++}`
  dbNames.push(dbName)
  const rt = await createRuntime(dbName)
  openDbs.push(rt)
  const { site, user } = await enroll(rt, {
    siteName: 'CSCOM Test',
    codePrefix: 'CSK',
    userName: 'Dr Test',
    username: 'dtest',
    role: 'ItAdmin',
    password: 'SecurePass2024!',
  })
  const session: Session = {
    user,
    ctx: { siteId: site.siteId, deviceId: rt.device.deviceId, userId: user.id, role: user.role },
  }
  return { rt, session }
}

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  for (const rt of openDbs) rt.db.close()
  openDbs = []
  for (const name of dbNames.splice(0)) await Dexie.delete(name)
})

describe('BackupPanel — the advice never breaks the screen', () => {
  it('stays usable when the risk lookup fails, and says nothing', async () => {
    const { rt, session } = await setup()
    const status = await import('@/repo/backupStatus')
    // The exact field failure: the database closes while the banner is reading it.
    vi.spyOn(status, 'assessLocalBackupRisk').mockRejectedValue(
      new Error('DatabaseClosedError Database has been closed'),
    )

    render(<BackupPanel rt={rt} session={session} />)

    // The panel mounts and its primary function is still on offer…
    expect(await screen.findByRole('heading', { name: /sauvegarde/i })).toBeInTheDocument()
    // …and the advice, for its part, keeps quiet: no banner invented out of a failed read.
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    // The rejection is caught: were `refresh()` to let the promise escape, Vitest would fail the
    // suite out with an "Unhandled Rejection".
  })

  it('shows the banner when the lookup succeeds and work is at risk', async () => {
    const { rt, session } = await setup()
    const status = await import('@/repo/backupStatus')
    vi.spyOn(status, 'assessLocalBackupRisk').mockResolvedValue({
      level: 'danger',
      atRiskCount: 12,
      atRiskDays: 4,
      atRiskSince: '2026-07-12T08:00:00Z',
    })

    render(<BackupPanel rt={rt} session={session} />)

    const banner = await screen.findByRole('status')
    expect(banner.textContent ?? '').toContain('12')
  })
})

describe('BackupPanel — the file to restore', () => {
  it('names the file picked, and forgets the one before it when the new one cannot be read', async () => {
    const { rt, session } = await setup()
    const { container } = render(<BackupPanel rt={rt} session={session} />)
    const pick = (name: string, text: string) =>
      fireEvent.change(container.querySelector('input[type="file"]')!, {
        target: { files: [new File([text], name, { type: 'application/json' })] },
      })
    const verify = () => screen.getByRole('button', { name: S.backup.verifyAction })
    expect(verify()).toBeDisabled()

    pick('samedi.json', '{}')
    expect(await screen.findByText('samedi.json')).toBeInTheDocument()
    await waitFor(() => expect(verify()).toBeEnabled())

    pick('photo.json', 'pas une sauvegarde')
    expect(await screen.findByText(S.backup.unreadableFile)).toBeInTheDocument()
    expect(screen.getByText('photo.json')).toBeInTheDocument()
    expect(screen.queryByText('samedi.json')).not.toBeInTheDocument()
    expect(verify()).toBeDisabled()
  })
})
