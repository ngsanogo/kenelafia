import { describe, it, expect, afterEach } from 'vitest'
import Dexie from 'dexie'
import { openDb } from '@/repo/db/schema'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { HLC_ZERO } from '@/core/hlc'
import { nowIso } from '@/core/clock'
import {
  shouldRefuseUnapprovedContentBoot,
  shouldRefuseDevAnchorBoot,
  ensureDevice,
  loadSite,
  loadVault,
  readHlc,
} from './runtime'

/**
 * The one flag combination that must refuse boot: a production image, not a Vitest run,
 * with no draft-content opt-out, on a pack that is neither approved nor a signed draft.
 */
const REFUSING = {
  isProd: true,
  isTestMode: false,
  allowsDraft: false,
  contentApproved: false,
  signedDraft: false,
} as const

/**
 * Production image, not a Vitest run, no draft bench, pack verified under a development anchor
 * and stamped approved. The public development key must not be able to certify a protocol.
 */
const REFUSING_DEV_ANCHOR = {
  isProd: true,
  isTestMode: false,
  allowsDraft: false,
  anchorPurpose: 'development' as const,
  contentApproved: true,
} as const

/**
 * Facility databases opened by a test, deleted afterwards. The global fake-indexeddb is shared
 * across the file (src/test/setup.ts), so each test uses its own unique db name and cleans up.
 */
const CREATED_DBS: string[] = []
function freshDb(label: string) {
  const name = `runtime-test-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  CREATED_DBS.push(name)
  return openDb(name)
}
afterEach(async () => {
  for (const n of CREATED_DBS.splice(0)) await Dexie.delete(n)
})

describe('shouldRefuseUnapprovedContentBoot (§7 boot barrier, issue #53)', () => {
  it('refuses ONLY a production, non-test, non-draft build on an unapproved pack', () => {
    expect(shouldRefuseUnapprovedContentBoot(REFUSING)).toBe(true)
  })

  it('permits boot when the build is not production', () => {
    expect(shouldRefuseUnapprovedContentBoot({ ...REFUSING, isProd: false })).toBe(false)
  })

  it('permits boot in test mode (a Vitest run is exactly test mode)', () => {
    expect(shouldRefuseUnapprovedContentBoot({ ...REFUSING, isTestMode: true })).toBe(false)
  })

  it('permits boot when the build allows draft clinical content (demo / E2E bench)', () => {
    expect(shouldRefuseUnapprovedContentBoot({ ...REFUSING, allowsDraft: true })).toBe(false)
  })

  it('permits boot when the clinical content pack is approved', () => {
    expect(shouldRefuseUnapprovedContentBoot({ ...REFUSING, contentApproved: true })).toBe(false)
  })

  it('permits boot on a signed draft — the banner, not a refusal, carries the limit', () => {
    expect(shouldRefuseUnapprovedContentBoot({ ...REFUSING, signedDraft: true })).toBe(false)
  })

  it('is true for EXACTLY one of the 32 flag combinations, and it is the refusing one', () => {
    const bools = [false, true]
    const trueCases: {
      isProd: boolean
      isTestMode: boolean
      allowsDraft: boolean
      contentApproved: boolean
      signedDraft: boolean
    }[] = []
    for (const isProd of bools) {
      for (const isTestMode of bools) {
        for (const allowsDraft of bools) {
          for (const contentApproved of bools) {
            for (const signedDraft of bools) {
              const input = { isProd, isTestMode, allowsDraft, contentApproved, signedDraft }
              if (shouldRefuseUnapprovedContentBoot(input)) trueCases.push(input)
            }
          }
        }
      }
    }
    expect(trueCases).toEqual([
      {
        isProd: true,
        isTestMode: false,
        allowsDraft: false,
        contentApproved: false,
        signedDraft: false,
      },
    ])
  })
})

describe('shouldRefuseDevAnchorBoot (§7.1 — DEV trust root stays refuseable after approval)', () => {
  it('refuses a production build that claims approval under the public development key', () => {
    expect(shouldRefuseDevAnchorBoot(REFUSING_DEV_ANCHOR)).toBe(true)
  })

  it('lets a signed draft under that same key boot — approval is what the public key cannot grant', () => {
    expect(shouldRefuseDevAnchorBoot({ ...REFUSING_DEV_ANCHOR, contentApproved: false })).toBe(false)
    expect(
      shouldRefuseUnapprovedContentBoot({
        isProd: true,
        isTestMode: false,
        allowsDraft: false,
        contentApproved: true,
        signedDraft: false,
      }),
    ).toBe(false)
  })

  it('permits boot when the verifying anchor is production-purpose', () => {
    expect(shouldRefuseDevAnchorBoot({ ...REFUSING_DEV_ANCHOR, anchorPurpose: 'production' })).toBe(
      false,
    )
  })

  it('permits boot when no anchor was bound (unsigned / untrusted — status gate owns those)', () => {
    expect(shouldRefuseDevAnchorBoot({ ...REFUSING_DEV_ANCHOR, anchorPurpose: undefined })).toBe(false)
  })

  it('permits boot on demo / E2E draft benches', () => {
    expect(shouldRefuseDevAnchorBoot({ ...REFUSING_DEV_ANCHOR, allowsDraft: true })).toBe(false)
  })

  it('permits boot in Vitest / non-production builds', () => {
    expect(shouldRefuseDevAnchorBoot({ ...REFUSING_DEV_ANCHOR, isTestMode: true })).toBe(false)
    expect(shouldRefuseDevAnchorBoot({ ...REFUSING_DEV_ANCHOR, isProd: false })).toBe(false)
  })

  it('is true only when a production image claims approval under the development key', () => {
    const bools = [false, true]
    const purposes = ['development', 'production', undefined] as const
    const trueCases: {
      isProd: boolean
      isTestMode: boolean
      allowsDraft: boolean
      anchorPurpose: (typeof purposes)[number]
      contentApproved: boolean
    }[] = []
    for (const isProd of bools) {
      for (const isTestMode of bools) {
        for (const allowsDraft of bools) {
          for (const contentApproved of bools) {
            for (const anchorPurpose of purposes) {
              const input = { isProd, isTestMode, allowsDraft, anchorPurpose, contentApproved }
              if (shouldRefuseDevAnchorBoot(input)) trueCases.push(input)
            }
          }
        }
      }
    }
    expect(trueCases).toEqual([
      {
        isProd: true,
        isTestMode: false,
        allowsDraft: false,
        anchorPurpose: 'development',
        contentApproved: true,
      },
    ])
  })
})

describe('ensureDevice', () => {
  it('returns the same deviceId on a second call and persists a single device record', async () => {
    const db = freshDb('device')
    const first = await ensureDevice(db)
    const second = await ensureDevice(db)

    expect(first.key).toBe(SINGLETON.device)
    expect(second.deviceId).toBe(first.deviceId)
    // A second call must re-read, not create a duplicate: only the device singleton exists.
    expect(await db.singletons.count()).toBe(1)
    db.close()
  })
})

describe('loadSite / loadVault / readHlc on a fresh database', () => {
  it('loadSite returns undefined when no site singleton is present', async () => {
    const db = freshDb('site')
    expect(await loadSite(db)).toBeUndefined()
    db.close()
  })

  it('loadSite returns the persisted site once one is written (reads the site key)', async () => {
    const db = freshDb('site-rw')
    expect(await loadSite(db)).toBeUndefined()
    const site: SiteSingleton = {
      key: SINGLETON.site,
      siteId: 'site-1',
      name: 'CSCOM Test',
      codePrefix: 'CST',
      createdAt: nowIso(),
      enrolledBy: 'u1',
    }
    await db.singletons.put(site)
    const loaded = await loadSite(db)
    expect(loaded?.siteId).toBe('site-1')
    expect(loaded?.codePrefix).toBe('CST')
    db.close()
  })

  it('loadVault returns undefined when no vault singleton is present', async () => {
    const db = freshDb('vault')
    expect(await loadVault(db)).toBeUndefined()
    db.close()
  })

  it('readHlc returns HLC_ZERO (lastMillis 0, counter 0) when no HLC singleton is present', async () => {
    const db = freshDb('hlc')
    const state = await readHlc(db)
    expect(state).toEqual(HLC_ZERO)
    expect(state).toEqual({ lastMillis: 0, counter: 0 })
    db.close()
  })
})
