import { describe, expect, it } from 'vitest'
import type {
  AllergyIntolerance,
  Observation,
  ObservationValue,
  UncodedTerm,
} from '@kenelafia/domain/entities'
import { conceptToCodeable } from '@/clinical/registry'
import { DIAGNOSIS_CONCEPT_CODE } from '@/clinical/diagnosisContent'
import {
  ALLERGY_OBSERVATION_PREFIX,
  countUncodedTerms,
  exportableClinicalObservations,
  projectAllergyFacts,
  projectClinicalFacts,
  projectUncodedTermFacts,
} from './clinicalFacts'

const meta = {
  siteId: 'site-1',
  originDeviceId: 'd1',
  version: 1,
  createdAt: '2026-06-01T10:00:00Z',
  createdBy: 'u',
  createdDevice: 'd1',
  updatedAt: '2026-06-01T10:00:00Z',
  updatedBy: 'u',
  updatedDevice: 'd1',
  updatedAtHlc: '000000001700000:00001:d1',
  deletedAt: null,
  del: 0 as const,
  schemaVersion: 1,
}

function obs(
  conceptCode: string,
  valueType: Observation['valueType'],
  value: ObservationValue,
  over: Partial<Observation> = {},
): Observation {
  return {
    ...meta,
    id: `o-${conceptCode}`,
    kind: 'Observation',
    patientId: 'p1',
    encounterId: 'enc-1',
    code: conceptToCodeable(conceptCode),
    conceptCode,
    valueType,
    value,
    status: 'final',
    effectiveDateTime: '2026-06-01',
    ...over,
  }
}

describe('OMOP clinicalFacts — exportability filtering', () => {
  it('excludes CIM-10 diagnoses, drafts, errors and superseded observations', () => {
    const list: Observation[] = [
      obs('poids', 'quantity', 62),
      obs(DIAGNOSIS_CONCEPT_CODE, 'code', 'PREECLAMPSIE'),
      obs('poids', 'quantity', 60, { status: 'preliminary' }),
      obs('poids', 'quantity', 58, { status: 'entered-in-error' }),
      obs('poids', 'quantity', 61, { id: 'o-old' }),
      obs('poids', 'quantity', 63, { id: 'o-new', supersedes: 'o-old' }),
    ]
    const exportable = exportableClinicalObservations(list)
    expect(exportable.map((o) => o.id)).toEqual(['o-poids', 'o-new'])
  })
})

describe('OMOP clinicalFacts — measurement / observation projection', () => {
  it('numeric measurement → measurement with source LOINC and unit', () => {
    const facts = projectClinicalFacts([obs('poids', 'quantity', 65.5)])
    expect(facts).toHaveLength(1)
    expect(facts[0]).toMatchObject({
      domain: 'measurement',
      valueAsNumber: 65.5,
      valueAsString: null,
      sourceCode: '29463-7',
      unitSource: 'kg',
    })
  })

  it('boolean → observation with value_as_string true/false', () => {
    const facts = projectClinicalFacts([
      obs('reference-specialiste', 'boolean', true),
      obs('reference-specialiste', 'boolean', false, { id: 'o-ref2' }),
    ])
    expect(facts).toHaveLength(2)
    expect(facts[0]?.domain).toBe('observation')
    expect(facts[0]?.valueAsString).toBe('true')
    expect(facts[1]?.valueAsString).toBe('false')
  })

  it('unfolded components (blood pressure) → two distinct measurements', () => {
    // The registry has no blood-pressure PANEL concept, so the parent carries a real one. Its own
    // code is irrelevant here by design: when components are present the projection reads them and
    // ignores the parent — which is exactly what the two assertions below pin.
    const ta = obs('ta-systolique', 'quantity', 0, {
      components: [
        {
          code: conceptToCodeable('ta-systolique'),
          valueType: 'quantity',
          value: 130,
          unitCode: 'mm[Hg]',
        },
        {
          code: conceptToCodeable('ta-diastolique'),
          valueType: 'quantity',
          value: 85,
          unitCode: 'mm[Hg]',
        },
      ],
    })
    const facts = projectClinicalFacts([ta])
    expect(facts).toHaveLength(2)
    expect(facts.map((f) => f.sourceCode).sort()).toEqual(['8462-4', '8480-6'])
    expect(facts.every((f) => f.domain === 'measurement')).toBe(true)
  })

  it('computed concept (BMI) is ignored', () => {
    expect(projectClinicalFacts([obs('imc', 'quantity', 22)])).toHaveLength(0)
  })

  it('multi-select coded concept → one OMOP observation PER code (never a joined string)', () => {
    // `facteurs-risque` is a real valueType:'code' concept with MULTIPLE answers (CPN history).
    const facts = projectClinicalFacts([obs('facteurs-risque', 'code', ['diabete', 'hta-chronique'])])
    expect(facts).toHaveLength(2)
    expect(facts.every((f) => f.domain === 'observation')).toBe(true)
    // No joined value "diabete,hta-chronique": each code is a distinct fact.
    expect(facts.map((f) => f.valueAsString).sort()).toEqual(['diabete', 'hta-chronique'])
    for (const f of facts) {
      expect(f.valueAsString).not.toContain(',')
      expect(f.valueAsNumber).toBeNull()
      // The concept stays in observation_source_value; the answer code in value_as_string.
      expect(f.sourceCode).toBe('facteurs-risque')
    }
    // A distinct `sourceId` per code → deterministic ordering in buildCdmExport, no collision.
    expect(new Set(facts.map((f) => f.sourceId)).size).toBe(2)
  })

  it('plain coded concept (single answer) → a single observation', () => {
    const facts = projectClinicalFacts([obs('facteurs-risque', 'code', 'diabete')])
    expect(facts).toHaveLength(1)
    expect(facts[0]?.valueAsString).toBe('diabete')
  })

  it('empty multi-select → no fact at all', () => {
    expect(projectClinicalFacts([obs('facteurs-risque', 'code', [])])).toHaveLength(0)
  })

  it('multi-select INSIDE a component → one observation per code (component branch)', () => {
    const panel = obs('facteurs-risque', 'code', 'ignored', {
      components: [
        {
          code: conceptToCodeable('facteurs-risque'),
          valueType: 'code',
          value: ['diabete', 'hta-chronique'],
        },
      ],
    })
    const facts = projectClinicalFacts([panel])
    expect(facts).toHaveLength(2)
    expect(facts.map((f) => f.valueAsString).sort()).toEqual(['diabete', 'hta-chronique'])
    expect(new Set(facts.map((f) => f.sourceId)).size).toBe(2)
  })
})

describe('OMOP clinicalFacts — de-identification (§5)', () => {
  it('exports NO free-text observation (potential PHI)', () => {
    // motif-consultation is a real valueType:'string' concept (clinical narrative = PHI).
    const facts = projectClinicalFacts([
      obs('motif-consultation', 'string', 'Mme Traoré, village de Kati, tel 00 12 34 56'),
    ])
    expect(facts).toHaveLength(0)
  })

  it('exports NO date value (real-date leak + reversal of the date shift)', () => {
    // date-prochain-rdv is a real valueType:'dateTime' concept.
    const facts = projectClinicalFacts([obs('date-prochain-rdv', 'dateTime', '2026-08-15')])
    expect(facts).toHaveLength(0)
  })

  it('no raw date/text value survives the projection (mixed input)', () => {
    const facts = projectClinicalFacts([
      obs('poids', 'quantity', 60),
      obs('motif-consultation', 'string', 'texte identifiant 1994-03-15'),
      obs('date-prochain-rdv', 'dateTime', '2026-08-15', { id: 'o-rdv' }),
    ])
    // Only the numeric fact survives; no exported string carries an ISO date or free text.
    expect(facts).toHaveLength(1)
    expect(facts[0]?.domain).toBe('measurement')
    for (const f of facts) {
      expect(f.valueAsString).toBeNull()
    }
  })
})

function allergy(over: Partial<AllergyIntolerance> = {}): AllergyIntolerance {
  return {
    ...meta,
    id: 'alg-1',
    kind: 'AllergyIntolerance',
    patientId: 'p1',
    encounterId: 'enc-1',
    allergenCode: 'PENICILLINE',
    allergenLabel: 'Pénicilline',
    category: 'medication',
    clinicalStatus: 'active',
    verificationStatus: 'confirmed',
    criticality: 'high',
    reaction: 'choc anaphylactique chez Mme Traoré (Kati)',
    reactionSeverity: 'severe',
    onsetDate: '2025-03-15',
    notes: 'note libre potentiellement identifiante',
    recordedAt: '2026-06-01T10:00:00Z',
    recordedBy: 'u',
    ...over,
  }
}

describe('OMOP projectAllergyFacts — structured allergies → warehouse', () => {
  it('one allergy → one "ALLERGY|<code>" OMOP observation carrying the clinical status', () => {
    const facts = projectAllergyFacts([allergy()])
    expect(facts).toHaveLength(1)
    expect(facts[0]).toMatchObject({
      domain: 'observation',
      sourceCode: `${ALLERGY_OBSERVATION_PREFIX}|PENICILLINE`,
      valueAsString: 'active',
      valueAsNumber: null,
      startDate: '2025-03-15', // onsetDate takes precedence
    })
  })

  it('de-identification §5: never the free narrative (reaction / notes / label)', () => {
    const facts = projectAllergyFacts([allergy()])
    const serialized = JSON.stringify(facts)
    expect(serialized).not.toContain('anaphylactique')
    expect(serialized).not.toContain('Traoré')
    expect(serialized).not.toContain('Kati')
    expect(serialized).not.toContain('note libre')
    expect(serialized).not.toContain('Pénicilline') // the label is never exported (only the code)
  })

  it('without onsetDate → falls back to the recording date (date-only)', () => {
    const facts = projectAllergyFacts([allergy({ onsetDate: undefined })])
    expect(facts[0]?.startDate).toBe('2026-06-01')
  })

  it('PARTIAL onsetDate (year only) → falls back to recording date, allergy NEVER dropped', () => {
    const facts = projectAllergyFacts([allergy({ onsetDate: '2020' })])
    expect(facts).toHaveLength(1)
    expect(facts[0]?.startDate).toBe('2026-06-01')
  })

  it('two allergies for one patient → two distinct observations', () => {
    const facts = projectAllergyFacts([
      allergy({ id: 'alg-1', allergenCode: 'PENICILLINE' }),
      allergy({ id: 'alg-2', allergenCode: 'ARACHIDE', category: 'food' }),
    ])
    expect(facts).toHaveLength(2)
    expect(new Set(facts.map((f) => f.sourceId)).size).toBe(2)
    expect(facts.map((f) => f.sourceCode).sort()).toEqual([
      `${ALLERGY_OBSERVATION_PREFIX}|ARACHIDE`,
      `${ALLERGY_OBSERVATION_PREFIX}|PENICILLINE`,
    ])
  })

  it('refuted allergy is excluded (clinically ruled out, not a fact)', () => {
    expect(projectAllergyFacts([allergy({ verificationStatus: 'refuted' })])).toHaveLength(0)
  })

  it('resolved status is kept (research history)', () => {
    const facts = projectAllergyFacts([allergy({ clinicalStatus: 'resolved' })])
    expect(facts[0]?.valueAsString).toBe('resolved')
  })

  it('AUTRE allergen: the generic code is exported, the free-text substance never disclosed', () => {
    const facts = projectAllergyFacts([
      allergy({ allergenCode: 'AUTRE', allergenLabel: 'Arachide du village de Kati' }),
    ])
    expect(facts[0]?.sourceCode).toBe(`${ALLERGY_OBSERVATION_PREFIX}|AUTRE`)
    expect(JSON.stringify(facts)).not.toContain('Kati')
  })
})

/**
 * How an uncoded term reaches the export: a MAPPED term exports on its assigned
 * code; `proposed`/`rejected` stay out of the export but are counted; free text never leaks (the
 * de-identification invariant). The fixtures carry the kind of nominative free text a diagnosis narrative
 * might hide (a patient name, a village), and the export must never surface any of it.
 */
function uncodedTerm(over: Partial<UncodedTerm> = {}): UncodedTerm {
  return {
    ...meta,
    id: `ut-${over.state ?? 'proposed'}-${over.obsId ?? 'o1'}`,
    kind: 'UncodedTerm',
    patientId: 'p1',
    encounterId: 'enc-1',
    obsId: 'o1',
    effectiveDateTime: '2026-06-01',
    state: 'proposed',
    conceptCode: 'diagnostic-principal',
    typedText: 'Paludisme grave chez Mme Diarra du village de Kati',
    ...over,
  }
}

describe('projectUncodedTermFacts — a mapped uncoded term in the export', () => {
  const exportable = new Set(['o1'])

  it('a MAPPED term produces one fact keyed on its assignedCode', () => {
    const facts = projectUncodedTermFacts(
      [
        uncodedTerm({
          state: 'mapped',
          assignedCode: 'PALUDISME-GROSSESSE',
          retainedLabel: 'Paludisme',
        }),
      ],
      exportable,
    )
    expect(facts).toHaveLength(1)
    expect(facts[0].conceptCode).toBe('PALUDISME-GROSSESSE')
    expect(facts[0].sourceCode).toBe('PALUDISME-GROSSESSE')
    expect(facts[0].valueAsString).toBe('PALUDISME-GROSSESSE')
    expect(facts[0].domain).toBe('observation')
    expect(facts[0].startDate).toBe('2026-06-01')
    expect(facts[0].encounterId).toBe('enc-1')
  })

  it('never exports the free text — not what was typed, not the retained label', () => {
    const facts = projectUncodedTermFacts(
      [
        uncodedTerm({
          state: 'mapped',
          assignedCode: 'PALUDISME-GROSSESSE',
          retainedLabel: 'Mme Diarra du village de Kati',
        }),
      ],
      exportable,
    )
    const serialized = JSON.stringify(facts)
    expect(serialized).not.toContain('Diarra')
    expect(serialized).not.toContain('Kati')
  })

  it('a PROPOSED or REJECTED term is NOT exported, but is COUNTED (never silently null)', () => {
    const terms = [
      uncodedTerm({ state: 'proposed', obsId: 'o1' }),
      uncodedTerm({ state: 'rejected', obsId: 'o2', rejectionReason: 'not a diagnosis' }),
      uncodedTerm({ state: 'mapped', obsId: 'o3', assignedCode: 'GROSSESSE-NORMALE' }),
    ]
    const facts = projectUncodedTermFacts(terms, new Set(['o1', 'o2', 'o3']))
    // Only the mapped one exports.
    expect(facts).toHaveLength(1)
    expect(facts[0].conceptCode).toBe('GROSSESSE-NORMALE')
    // But the waiting/dismissed ones are visible in the tally, not lost.
    expect(countUncodedTerms(terms)).toEqual({ proposed: 1, mapped: 1, rejected: 1 })
  })

  it('the STATE gate alone keeps a non-mapped term out — even one carrying a valid code', () => {
    // A code-like `assignedCode` on a non-`mapped` state must NOT export: only the state gate
    // stops it here (the code-presence and code-shape checks both pass), so this isolates that gate.
    const facts = projectUncodedTermFacts(
      [
        uncodedTerm({ state: 'proposed', obsId: 'o1', assignedCode: 'GROSSESSE-NORMALE' }),
        uncodedTerm({ state: 'rejected', obsId: 'o2', assignedCode: 'GROSSESSE-NORMALE' }),
      ],
      new Set(['o1', 'o2']),
    )
    expect(facts).toHaveLength(0)
  })

  it('drops a mapped term whose source observation is superseded — no double count', () => {
    // `o-superseded` is not in the exportable set (its diagnosis was corrected); the successor
    // observation carries its own uncoded term. Exporting this one too would count the diagnosis twice.
    const facts = projectUncodedTermFacts(
      [uncodedTerm({ state: 'mapped', obsId: 'o-superseded', assignedCode: 'PALUDISME-GROSSESSE' })],
      exportable,
    )
    expect(facts).toHaveLength(0)
  })

  it('defends in depth: a non-code assignedCode never reaches a fact', () => {
    const facts = projectUncodedTermFacts(
      [uncodedTerm({ state: 'mapped', assignedCode: 'un paludisme grave' })],
      exportable,
    )
    expect(facts).toHaveLength(0)
  })

  it('a soft-deleted term is neither exported nor counted', () => {
    const deleted = uncodedTerm({ state: 'mapped', assignedCode: 'GROSSESSE-NORMALE', del: 1 })
    expect(projectUncodedTermFacts([deleted], exportable)).toHaveLength(0)
    expect(countUncodedTerms([deleted])).toEqual({ proposed: 0, mapped: 0, rejected: 0 })
  })
})
