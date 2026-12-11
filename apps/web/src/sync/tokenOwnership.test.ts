/**
 * Device sync token is tied to the last online login’s user; local-only login must not inherit
 * another person’s server role on a shared workstation.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearAllSyncTokens,
  clearSyncToken,
  loadSyncToken,
  saveSyncToken,
  syncTokenBelongsTo,
  syncTokenOwner,
} from './config'

const SITE = 'site-1'
const ADMIN = 'user-admin'
const CASHIER = 'user-cashier'

beforeEach(() => {
  clearAllSyncTokens()
})

describe('device token ownership', () => {
  it('recognises its owner, and only them', () => {
    saveSyncToken('tok-admin', SITE, ADMIN)
    expect(syncTokenOwner(SITE)).toBe(ADMIN)
    expect(syncTokenBelongsTo(SITE, ADMIN)).toBe(true)

    expect(syncTokenBelongsTo(SITE, CASHIER)).toBe(false)
  })

  it('FAIL-CLOSED: a token with no known owner belongs to nobody', () => {
    saveSyncToken('tok-device', SITE)
    expect(loadSyncToken(SITE)).toBe('tok-device')
    expect(syncTokenOwner(SITE)).toBeNull()
    expect(syncTokenBelongsTo(SITE, ADMIN)).toBe(false)
    expect(syncTokenBelongsTo(SITE, CASHIER)).toBe(false)
  })

  it('an undefined user never opens the shortcut', () => {
    saveSyncToken('tok-admin', SITE, ADMIN)
    expect(syncTokenBelongsTo(SITE, undefined)).toBe(false)
    expect(syncTokenBelongsTo(undefined, ADMIN)).toBe(false)
  })

  it('a new server login HANDS the token to its new owner', () => {
    saveSyncToken('tok-admin', SITE, ADMIN)
    saveSyncToken('tok-cashier', SITE, CASHIER)
    expect(syncTokenOwner(SITE)).toBe(CASHIER)
    expect(syncTokenBelongsTo(SITE, ADMIN)).toBe(false)
    expect(loadSyncToken(SITE)).toBe('tok-cashier')
  })

  it('signing out takes the token AND its owner', () => {
    saveSyncToken('tok-admin', SITE, ADMIN)
    clearSyncToken(SITE)
    expect(loadSyncToken(SITE)).toBeNull()
    // Owner must not outlive the token (orphan would let a later token pass as “mine”).
    expect(syncTokenOwner(SITE)).toBeNull()
  })

  it('sites do not lend each other their tokens', () => {
    saveSyncToken('tok-a', 'site-a', ADMIN)
    saveSyncToken('tok-b', 'site-b', CASHIER)
    expect(syncTokenBelongsTo('site-a', CASHIER)).toBe(false)
    expect(syncTokenBelongsTo('site-b', ADMIN)).toBe(false)
    clearAllSyncTokens()
    expect(syncTokenOwner('site-a')).toBeNull()
    expect(syncTokenOwner('site-b')).toBeNull()
  })
})
