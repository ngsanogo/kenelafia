import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  generateSigningKeyPair,
  importPrivateKey,
  keyFingerprint,
  signText,
  SIGNING_ALGORITHM,
  type SigningKeyPairJwk,
} from '@/core/signature'
import {
  buildContentPackPayload,
  contentPackHash,
  manifestSigningInput,
  parseApprovalStatus,
  isApprovedStatus,
  CONTENT_MANIFEST_FORMAT,
  DRAFT_STATUS,
  type ClinicalContentStatus,
  type ContentPackManifest,
  type SignedContentPack,
} from './contentPack'
import {
  verifyContentPackTrust,
  initContentTrust,
  getContentTrust,
  isClinicalContentApproved,
  __resetContentTrustForTests,
  EMBEDDED_SIGNED_PACK,
  TRUST_ANCHORS,
  parseTrustAnchors,
  type TrustAnchor,
  type TrustAnchorPurpose,
} from './contentTrust'
import { validateContentPack } from './registry'

// Spy that DEFAULTS to the real implementation: every other test in this file keeps checking the
// content actually shipped. Only the test that needs an inconsistent pack overrides it — the
// registry's own data is module-level and frozen at import, so there is no other way to hold a
// structurally broken pack in the hand.
vi.mock('./registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./registry')>()
  return { ...actual, validateContentPack: vi.fn(actual.validateContentPack) }
})

const HASH = 'a'.repeat(64) // dummy content hash for the fixtures
const DRAFT: ClinicalContentStatus = { status: 'draft' }
const APPROVED: ClinicalContentStatus = {
  status: 'clinician-approved',
  approvedBy: 'Dr Aïcha Traoré',
  country: 'ML',
  approvedAt: '2026-07-11',
  contentVersion: '0.2.0',
}

async function anchorOf(
  pair: SigningKeyPairJwk,
  opts: { keyIdOverride?: string; purpose?: TrustAnchorPurpose; label?: string } = {},
): Promise<TrustAnchor> {
  const keyId = opts.keyIdOverride ?? (await keyFingerprint(pair.publicJwk))
  return {
    label: opts.label ?? 'test',
    purpose: opts.purpose ?? 'production',
    keyId,
    jwk: pair.publicJwk,
  }
}

async function signPack(
  pair: SigningKeyPairJwk,
  opts: { approval?: ClinicalContentStatus; contentHash?: string } = {},
): Promise<SignedContentPack> {
  const keyId = await keyFingerprint(pair.publicJwk)
  const manifest: ContentPackManifest = {
    format: CONTENT_MANIFEST_FORMAT,
    v: 1,
    algorithm: SIGNING_ALGORITHM,
    keyId,
    contentVersion: '0.2.0-test',
    contentHash: opts.contentHash ?? HASH,
    approval: opts.approval ?? DRAFT,
    signedAt: '2026-07-12T00:00:00.000Z',
  }
  const priv = await importPrivateKey(pair.privateJwk)
  const signature = await signText(priv, manifestSigningInput(manifest))
  return { manifest, signature }
}

afterEach(() => __resetContentTrustForTests())

describe('parseApprovalStatus / isApprovedStatus (status shapes)', () => {
  it('accepts a well-formed draft and approval', () => {
    expect(parseApprovalStatus({ status: 'draft' })).toEqual(DRAFT)
    expect(parseApprovalStatus(APPROVED)).toEqual(APPROVED)
  })
  it('rejects invalid shapes → null', () => {
    expect(parseApprovalStatus(null)).toBeNull()
    expect(parseApprovalStatus({ status: 'approved' })).toBeNull()
    expect(parseApprovalStatus({ status: 'clinician-approved' })).toBeNull() // missing fields
    expect(parseApprovalStatus({ status: 'clinician-approved', approvedBy: 42 })).toBeNull()
  })
  it('isApprovedStatus distinguishes draft and approved', () => {
    expect(isApprovedStatus(DRAFT)).toBe(false)
    expect(isApprovedStatus(APPROVED)).toBe(true)
  })
})

describe('verifyContentPackTrust — trust barrier (step 1.4)', () => {
  it('missing pack → "unsigned", not approved, without integrity failure', async () => {
    const r = await verifyContentPackTrust(null, HASH, [])
    expect(r.state).toBe('unsigned')
    expect(isApprovedStatus(r.status)).toBe(false)
    expect(r.integrityFailure).toBe(false)
  })

  it('valid signature + trusted key + matching content + draft → verified-draft', async () => {
    const pair = await generateSigningKeyPair()
    const pack = await signPack(pair, { approval: DRAFT, contentHash: HASH })
    const r = await verifyContentPackTrust(pack, HASH, [await anchorOf(pair)])
    expect(r.state).toBe('verified-draft')
    expect(isApprovedStatus(r.status)).toBe(false)
    expect(r.integrityFailure).toBe(false)
  })

  it('valid signature + trusted key + matching content + approved → verified-approved', async () => {
    const pair = await generateSigningKeyPair()
    const pack = await signPack(pair, { approval: APPROVED, contentHash: HASH })
    const r = await verifyContentPackTrust(pack, HASH, [await anchorOf(pair)])
    expect(r.state).toBe('verified-approved')
    expect(isApprovedStatus(r.status)).toBe(true)
    expect(r.integrityFailure).toBe(false)
  })

  it('FORGERY: elevate draft→approved after signing (signature kept) → bad-signature', async () => {
    const pair = await generateSigningKeyPair()
    const pack = await signPack(pair, { approval: DRAFT, contentHash: HASH })
    // The attacker rewrites the status in the manifest but cannot re-sign without the private key.
    const forged: SignedContentPack = {
      manifest: { ...pack.manifest, approval: APPROVED },
      signature: pack.signature,
    }
    const r = await verifyContentPackTrust(forged, HASH, [await anchorOf(pair)])
    expect(r.state).toBe('bad-signature')
    expect(isApprovedStatus(r.status)).toBe(false)
    expect(r.integrityFailure).toBe(true)
  })

  it('FORGERY: "approved" manifest signed by an UNKNOWN key → untrusted-key', async () => {
    const attacker = await generateSigningKeyPair()
    const trusted = await generateSigningKeyPair()
    const pack = await signPack(attacker, { approval: APPROVED, contentHash: HASH })
    const r = await verifyContentPackTrust(pack, HASH, [await anchorOf(trusted)])
    expect(r.state).toBe('untrusted-key')
    expect(isApprovedStatus(r.status)).toBe(false)
    expect(r.integrityFailure).toBe(true)
  })

  it('CONTENT TAMPERED WITH since signing (different hash) → hash-mismatch', async () => {
    const pair = await generateSigningKeyPair()
    const pack = await signPack(pair, { approval: APPROVED, contentHash: HASH })
    const r = await verifyContentPackTrust(pack, 'b'.repeat(64), [await anchorOf(pair)])
    expect(r.state).toBe('hash-mismatch')
    expect(isApprovedStatus(r.status)).toBe(false)
    expect(r.integrityFailure).toBe(true)
  })

  it('TAMPERED signature → bad-signature', async () => {
    const pair = await generateSigningKeyPair()
    const pack = await signPack(pair, { contentHash: HASH })
    const tampered: SignedContentPack = {
      manifest: pack.manifest,
      signature: (pack.signature.startsWith('A') ? 'B' : 'A') + pack.signature.slice(1),
    }
    const r = await verifyContentPackTrust(tampered, HASH, [await anchorOf(pair)])
    expect(r.state).toBe('bad-signature')
    expect(r.integrityFailure).toBe(true)
  })

  it('algorithm DOWNGRADE (unexpected algorithm) → malformed', async () => {
    const pair = await generateSigningKeyPair()
    const pack = await signPack(pair, { contentHash: HASH })
    const bad: SignedContentPack = {
      manifest: { ...pack.manifest, algorithm: 'RSA-PKCS1' as never },
      signature: pack.signature,
    }
    const r = await verifyContentPackTrust(bad, HASH, [await anchorOf(pair)])
    expect(r.state).toBe('malformed')
    expect(r.integrityFailure).toBe(true)
  })

  it('malformed manifest (missing field) → malformed', async () => {
    const pair = await generateSigningKeyPair()
    const pack = await signPack(pair, { contentHash: HASH })
    const rec = pack.manifest as unknown as Record<string, unknown>
    delete rec.contentHash
    const r = await verifyContentPackTrust(pack, HASH, [await anchorOf(pair)])
    expect(r.state).toBe('malformed')
    expect(r.integrityFailure).toBe(true)
  })

  it('the anchor is selected by its RECOMPUTED fingerprint, not by its keyId field (anti-spoofing)', async () => {
    const pair = await generateSigningKeyPair()
    const pack = await signPack(pair, { approval: APPROVED, contentHash: HASH })
    // The anchor advertises a LYING keyId, but its jwk is the right one → the recomputed fingerprint matches.
    const lyingAnchor = await anchorOf(pair, { keyIdOverride: 'keyId-mensonger-0000' })
    const r = await verifyContentPackTrust(pack, HASH, [lyingAnchor])
    expect(r.state).toBe('verified-approved')
  })

  it('DOES NOT THROW on an anchor whose key is structurally invalid → untrusted-key (the "never throws" contract)', async () => {
    // EC JWK with too-short coordinates: keyFingerprint succeeds (it hashes JSON) but importPublicKey REJECTS.
    const badJwk = { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'AAAA' } as JsonWebKey
    const keyId = await keyFingerprint(badJwk)
    const manifest: ContentPackManifest = {
      format: CONTENT_MANIFEST_FORMAT,
      v: 1,
      algorithm: SIGNING_ALGORITHM,
      keyId,
      contentVersion: '0.2.0-test',
      contentHash: HASH,
      approval: DRAFT,
      signedAt: '2026-07-12T00:00:00.000Z',
    }
    const signed: SignedContentPack = { manifest, signature: 'AAAA' }
    const r = await verifyContentPackTrust(signed, HASH, [
      { label: 'bad', purpose: 'production', keyId, jwk: badJwk },
    ])
    expect(r.state).toBe('untrusted-key')
    expect(r.integrityFailure).toBe(true)
  })

  it('surfaces the matching anchor purpose and label on a verified pack', async () => {
    const pair = await generateSigningKeyPair()
    const pack = await signPack(pair, { approval: APPROVED, contentHash: HASH })
    const r = await verifyContentPackTrust(pack, HASH, [
      await anchorOf(pair, { purpose: 'development', label: 'dev-fixture' }),
    ])
    expect(r.state).toBe('verified-approved')
    expect(r.anchorPurpose).toBe('development')
    expect(r.anchorLabel).toBe('dev-fixture')
  })
})

describe('parseTrustAnchors — purpose is mandatory (fail-closed)', () => {
  it('keeps only anchors with a valid purpose', () => {
    const parsed = parseTrustAnchors({
      anchors: [
        {
          label: 'ok',
          purpose: 'development',
          keyId: 'k1',
          jwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' },
        },
        { label: 'missing-purpose', keyId: 'k2', jwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } },
        {
          label: 'bad-purpose',
          purpose: 'staging',
          keyId: 'k3',
          jwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' },
        },
      ],
    })
    expect(parsed).toEqual([
      {
        label: 'ok',
        purpose: 'development',
        keyId: 'k1',
        jwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' },
      },
    ])
  })
})

describe('EMBEDDED clinical content pack — repository consistency', () => {
  it('the shipped pack is signed by a trust anchor AND matches the live content', async () => {
    // Anti-DRIFT guard: if the content changed without being re-signed, this test fails → `pnpm content:sign`.
    const liveHash = await contentPackHash(buildContentPackPayload())
    const r = await verifyContentPackTrust(EMBEDDED_SIGNED_PACK, liveHash, TRUST_ANCHORS)
    expect(r.state).toBe('verified-draft')
    expect(r.integrityFailure).toBe(false)
  })

  it('at least one trust anchor is embedded, and every embedded anchor declares a purpose', () => {
    expect(TRUST_ANCHORS.length).toBeGreaterThan(0)
    for (const a of TRUST_ANCHORS) {
      expect(a.purpose === 'development' || a.purpose === 'production').toBe(true)
    }
  })

  it('the shipped pack is verified under a development-purpose anchor (pre-ceremony)', async () => {
    const liveHash = await contentPackHash(buildContentPackPayload())
    const r = await verifyContentPackTrust(EMBEDDED_SIGNED_PACK, liveHash, TRUST_ANCHORS)
    expect(r.state).toBe('verified-draft')
    expect(r.anchorPurpose).toBe('development')
    expect(r.anchorLabel).toBe('dev-2026c')
  })

  it('initContentTrust() verifies the embedded pack → content NOT approved (draft), without breaking', async () => {
    const r = await initContentTrust()
    expect(r.state).toBe('verified-draft')
    expect(getContentTrust().state).toBe('verified-draft')
    expect(isClinicalContentApproved()).toBe(false) // §7 barrier: the real content stays UNVALIDATED
  })
})

/**
 * `validateContentPack()` must be enforced at boot, not only in tests, to be a barrier rather than
 * an assertion about the repository.
 */
describe('initContentTrust — pack STRUCTURE is checked at boot, before provenance', () => {
  afterEach(() => {
    __resetContentTrustForTests()
  })

  it('an internally inconsistent pack is never honoured, however impeccable its signature', async () => {
    const problems = ['Concept tension → value set not found: VS_ABSENT']
    vi.mocked(validateContentPack).mockReturnValueOnce(problems)

    const r = await initContentTrust()

    // A signature proves WHO published the pack. It says nothing about whether the pack can be used
    // correctly: a concept pointing at a value set that does not exist drives a wrong care decision
    // and a wrong export no matter who signed it.
    expect(r.state).toBe('invalid-content')
    expect(r.status).toEqual(DRAFT_STATUS)
    expect(r.integrityFailure).toBe(true)
    expect(r.contentProblems).toEqual(problems)
    // Reaching the SCREEN is the whole point: `ClinicalContentWarning` reads the memoized result and
    // `integrityFailure` is what escalates it to the reinforced message.
    expect(getContentTrust().state).toBe('invalid-content')
    expect(isClinicalContentApproved()).toBe(false)
  })

  it('boot consults the barrier on the REAL pack too, and that pack is consistent', async () => {
    // "Fails closed" does not mean "healthy": a check that only ever refuses would
    // be indistinguishable from one wired to a broken pack. The shipped content must pass it.
    const r = await initContentTrust()
    expect(vi.mocked(validateContentPack)).toHaveBeenCalled()
    expect(r.state).not.toBe('invalid-content')
  })
})

describe('Pack fingerprint (determinism)', () => {
  it('the same payload produces the same fingerprint', async () => {
    expect(await contentPackHash()).toBe(await contentPackHash())
  })
  it('a modified payload produces a different fingerprint', async () => {
    const base = buildContentPackPayload()
    const mutated = { ...base, versions: { ...base.versions, cpn: '9.9.9' } }
    expect(await contentPackHash(mutated)).not.toBe(await contentPackHash(base))
  })
})

describe('Fingerprint coverage — clinical DATA beyond CPN is covered (review 1.4)', () => {
  it('the payload includes plausibility bounds, coded rules, composite params, dipstick, milestones', () => {
    const p = buildContentPackPayload()
    expect(p.numericBounds['frequence-cardiaque-foetale']).toBeDefined() // confirm-gated fetal heart rate bound
    expect(p.codedRuleDescriptors.length).toBeGreaterThan(0)
    expect(p.compositeAlertParams.preeclampsiaSystolic).toBe(140)
    expect(p.dipstickOrder).toContain('DEUX_PLUS')
    expect(p.fixedMilestones.some((m) => m.code === 'ECHO12')).toBe(true)
  })

  it('tampering with the composite pre-eclampsia threshold changes the fingerprint (no more false assurance)', async () => {
    const base = buildContentPackPayload()
    const mutated = {
      ...base,
      compositeAlertParams: { ...base.compositeAlertParams, preeclampsiaSystolic: 900 },
    }
    expect(await contentPackHash(mutated)).not.toBe(await contentPackHash(base))
  })

  it('tampering with the blocking fetal heart rate bound changes the fingerprint', async () => {
    const base = buildContentPackPayload()
    const mutated = {
      ...base,
      numericBounds: {
        ...base.numericBounds,
        'frequence-cardiaque-foetale': { min: 0, max: 999 },
      },
    }
    expect(await contentPackHash(mutated)).not.toBe(await contentPackHash(base))
  })

  it('tampering with a coded rule’s severity changes the fingerprint', async () => {
    const base = buildContentPackPayload()
    const mutated = {
      ...base,
      codedRuleDescriptors: base.codedRuleDescriptors.map((r, i) =>
        i === 0 ? { ...r, level: 'info' as const } : r,
      ),
    }
    expect(await contentPackHash(mutated)).not.toBe(await contentPackHash(base))
  })

  it('the payload includes the posology bounds — the dose/weight/age barrier is SIGNED content (#63)', () => {
    const p = buildContentPackPayload()
    expect(p.posologyBounds.length).toBeGreaterThan(0)
    // A concrete bound, read off the table by hand: without this the projection could ship empty and
    // the fingerprint would still "cover" a barrier that carries nothing.
    expect(p.posologyBounds.find((b) => b.code === 'AMOX-500')?.mgPerKgPerDay).toEqual({
      min: 20,
      max: 90,
    })
  })

  it('tampering with a posology ceiling changes the fingerprint (a dose bound is a clinical assertion)', async () => {
    const base = buildContentPackPayload()
    const mutated = {
      ...base,
      posologyBounds: base.posologyBounds.map((b, i) =>
        i === 0 ? { ...b, adultMaxMgPerDay: 999_999 } : b,
      ),
    }
    expect(await contentPackHash(mutated)).not.toBe(await contentPackHash(base))
  })

  it('the payload includes the adult-dosing weight — the paediatric/adult dose boundary is SIGNED', () => {
    const p = buildContentPackPayload()
    expect(typeof p.adultDosingMinWeightKg).toBe('number')
    expect(p.adultDosingMinWeightKg).toBeGreaterThan(0)
  })

  it('changing the adult-dosing weight changes the fingerprint (the boundary is a clinical assertion)', async () => {
    const base = buildContentPackPayload()
    const mutated = { ...base, adultDosingMinWeightKg: base.adultDosingMinWeightKg + 5 }
    expect(await contentPackHash(mutated)).not.toBe(await contentPackHash(base))
  })

  it('the payload includes the pregnancy contraindications — signed content (#64)', () => {
    const p = buildContentPackPayload()
    expect(p.pregnancyContraindications.length).toBeGreaterThan(0)
    // NSAIDs are contraindicated in the third trimester only — read off the table by hand.
    expect(p.pregnancyContraindications.find((c) => c.code === 'AINS-T3')?.trimesters).toEqual([3])
    // And nothing opposes the family that IPTp lives on — the double-sided-risk guard.
    const sp = p.medicationSafetyCoding.find((m) => m.code === 'SP')?.classes ?? []
    expect(sp).toEqual(['sulfonamide'])
    expect(p.pregnancyContraindications.every((c) => !c.classes.some((k) => sp.includes(k)))).toBe(true)
  })

  it('widening a pregnancy contraindication changes the fingerprint (a trimester scope is an assertion)', async () => {
    const base = buildContentPackPayload()
    const mutated = {
      ...base,
      pregnancyContraindications: base.pregnancyContraindications.map((c, i) =>
        i === 0 ? { ...c, trimesters: [1, 2, 3] as const } : c,
      ),
    }
    expect(await contentPackHash(mutated)).not.toBe(await contentPackHash(base))
  })

  it('the payload includes the drug interactions — signed content (#62)', () => {
    const p = buildContentPackPayload()
    expect(p.drugInteractions.length).toBeGreaterThan(0)
    // The NSAID + salicylate pair, read off the table by hand.
    const nsaid = p.drugInteractions.find((r) => r.code === 'AINS-SALICYLE')
    expect(nsaid?.classesA).toEqual(['nsaid'])
    expect(nsaid?.classesB).toEqual(['analgesic-salicylate'])
  })

  it('widening an interaction class changes the fingerprint (a family pair is an assertion)', async () => {
    const base = buildContentPackPayload()
    const mutated = {
      ...base,
      drugInteractions: base.drugInteractions.map((r, i) =>
        i === 0 ? { ...r, classesA: ['nsaid', 'opioid'] as const } : r,
      ),
    }
    expect(await contentPackHash(mutated)).not.toBe(await contentPackHash(base))
  })

  it('the payload includes the medication SAFETY JOIN KEY — the molecule→family/INN mapping is SIGNED', () => {
    const p = buildContentPackPayload()
    expect(p.medicationSafetyCoding.length).toBeGreaterThan(0)
    // The two codes the double-sided-risk guard hinges on, read off the catalog by hand: SP must
    // stay in the one family the pregnancy rules never name, and analgesic aspirin must keep
    // joining as a salicylate at an analgesic dose (the NSAID/T3 rule), never as nothing.
    expect(p.medicationSafetyCoding.find((m) => m.code === 'SP')?.classes).toEqual(['sulfonamide'])
    expect(p.medicationSafetyCoding.find((m) => m.code === 'ASA-500')?.classes).toEqual([
      'analgesic-salicylate',
    ])
    // Placed in no family list (matched by INN only) is a signed assertion, distinct from "in none".
    expect(p.medicationSafetyCoding.find((m) => m.code === 'METRO-500')?.classes).toBeNull()
    expect(p.medicationSafetyCoding.find((m) => m.code === 'PARA-500')?.classes).toEqual([])
  })

  it('re-routing a drug’s family changes the fingerprint (the join key is a clinical assertion too)', async () => {
    const base = buildContentPackPayload()
    // Silently take analgesic aspirin out of its family so the third-trimester NSAID block stops
    // firing — it must not be silent.
    const mutated = {
      ...base,
      medicationSafetyCoding: base.medicationSafetyCoding.map((m) =>
        m.code === 'ASA-500' ? { ...m, classes: [] } : m,
      ),
    }
    expect(await contentPackHash(mutated)).not.toBe(await contentPackHash(base))
  })

  it('the payload includes the program pathways — workflows and transition rules are SIGNED', () => {
    const p = buildContentPackPayload()
    const cpn = p.programs.find((prog) => prog.id === 'cpn')
    expect(cpn).toBeDefined()
    // Hand-read facts from the catalog, not read back through the projection under test:
    // 12 danger signs each escalate risk to 'eleve'…
    const dangerRules = cpn!.transitionRules.filter(
      (r) => r.whenConcept === 'signes-danger' && r.toState === 'eleve',
    )
    expect(dangerRules).toHaveLength(12)
    // …lost-to-follow-up is the 60-day inactivity threshold flagged "to be validated"…
    const lost = cpn!.transitionRules.find((r) => r.code === 'suivi-perdue-de-vue')
    expect(lost?.trigger).toBe('inactivity')
    expect(lost?.afterDays).toBe(60)
    // …and the TPI ladder's monotonicity guard is part of the signed bytes.
    expect(cpn!.transitionRules.find((r) => r.code === 'tpi-dose-1')?.fromStates).toEqual(['tpi-0'])
    // The form binding (frozen version) and its semantic skeleton ride along.
    expect(cpn!.form.code).toBe('cpn')
    expect(cpn!.form.items.length).toBeGreaterThan(0)
  })

  it('tampering with the lost-to-follow-up threshold changes the fingerprint (a pathway rule is clinical content)', async () => {
    const base = buildContentPackPayload()
    const mutated = {
      ...base,
      programs: base.programs.map((prog) => ({
        ...prog,
        transitionRules: prog.transitionRules.map((r) =>
          r.code === 'suivi-perdue-de-vue' ? { ...r, afterDays: 365 } : r,
        ),
      })),
    }
    expect(await contentPackHash(mutated)).not.toBe(await contentPackHash(base))
  })

  it('dropping a ladder guard changes the fingerprint (fromStates is what keeps doses monotonic)', async () => {
    const base = buildContentPackPayload()
    // The silent tampering the guard exists for: without fromStates, a 1st dose recorded late
    // drags a woman already on her third dose back down to one.
    const mutated = {
      ...base,
      programs: base.programs.map((prog) => ({
        ...prog,
        transitionRules: prog.transitionRules.map((r) =>
          r.code === 'tpi-dose-1' ? { ...r, fromStates: null } : r,
        ),
      })),
    }
    expect(await contentPackHash(mutated)).not.toBe(await contentPackHash(base))
  })
})

describe('isClinicalContentApproved — the §7 barrier the screens and exports read', () => {
  it('embedded content is in draft (NOT approved) by default — §7 safeguard', () => {
    expect(isClinicalContentApproved()).toBe(false)
  })

  it('content approved by a clinician is considered trustworthy', () => {
    const approved: ClinicalContentStatus = {
      status: 'clinician-approved',
      approvedBy: 'Dr Aïcha Traoré',
      country: 'ML',
      approvedAt: '2026-07-11',
      contentVersion: '0.2.0',
    }
    expect(isClinicalContentApproved(approved)).toBe(true)
  })

  it('an explicit draft remains untrustworthy', () => {
    expect(isClinicalContentApproved({ status: 'draft' })).toBe(false)
  })
})
