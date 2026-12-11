/**
 * Resolve OMOP `*_concept_id` from facility vocabulary tables.
 *
 * Unmapped codes stay at 0 ("No matching concept") — we never invent Athena ids.
 * Order: validated `concept_mapping` (site override, then global) → `source_to_concept_map`
 * → the code's own row in `concept`, when that row is a standard concept.
 *
 * A CODE IS A PAIR, NEVER A STRING. `U99.0` in ICD-10, a local drug code `0001` and an NDC code
 * `0001` are three different things that happen to share characters. Every lookup below is keyed on
 * the code system a `*_source_value` belongs to — read from the CDM table it sits in and from its
 * sentinel prefix — and restricted to the target vocabularies that table can hold, so a code can
 * no longer borrow the mapping of a same-spelled code from another system or another domain.
 *
 * The conventions, which curated rows (`pnpm data:mapping:upsert`) must follow to be found:
 *  - a `condition_source_value` is an ICD-10 code: `source_system` is one of
 *    {@link ICD10_SYSTEMS};
 *  - every other value is a local catalogue code of this product, written bare (without its
 *    `DRUG|`, `ALLERGY|`… prefix, as the product's own `source_to_concept_map` seed writes it):
 *    `source_system` is `Kenelafia`.
 *
 * §7.1 — every resolved id is a candidate mapping until a qualified clinician validates it.
 */

import type { CdmExport } from '@kenelafia/omop-cdm'
import type pg from 'pg'

/** ICD-10 and its national editions, in the order a match is preferred. */
const ICD10_SYSTEMS = ['CIM10', 'ICD10CM', 'ICD10', 'ICD10GM'] as const
/** This product's own catalogue codes (the `Kenelafia` vocabulary). */
const LOCAL_SYSTEMS = ['Kenelafia'] as const

const SENTINELS = ['DRUG|', 'ALLERGY|', 'VACCINE|', 'PREG|', 'DELIVERY|'] as const

/** What a CDM table's `*_source_value` is written in, and what its `*_concept_id` may point to. */
interface DomainRule {
  /** Code systems of an unprefixed value (a prefixed value is always local). */
  unprefixedSystems: readonly string[]
  /** Vocabularies a curated or `source_to_concept_map` target may come from, most preferred first. */
  targets: readonly string[]
}

const CONDITION: DomainRule = {
  unprefixedSystems: ICD10_SYSTEMS,
  targets: [...ICD10_SYSTEMS],
}
const MEASUREMENT: DomainRule = { unprefixedSystems: LOCAL_SYSTEMS, targets: ['LOINC', 'Kenelafia'] }
const DRUG: DomainRule = {
  unprefixedSystems: LOCAL_SYSTEMS,
  targets: ['RxNorm', 'RxNorm Extension', 'ATC', 'CVX', 'NDC', 'BDPM', 'Kenelafia'],
}
const OBSERVATION: DomainRule = { unprefixedSystems: LOCAL_SYSTEMS, targets: ['LOINC', 'Kenelafia'] }
const PROCEDURE: DomainRule = {
  unprefixedSystems: LOCAL_SYSTEMS,
  targets: ['CCAM', 'ICD10PCS', 'HCPCS', 'Kenelafia'],
}

interface SourceCode {
  /** The code systems this code may be written under, most preferred first. */
  systems: readonly string[]
  code: string
}

/** The code a `*_source_value` names, and in which code system. */
function sourceCodeOf(value: string | null | undefined, rule: DomainRule): SourceCode | null {
  if (value == null) return null
  const s = value.trim()
  if (s === '') return null
  for (const prefix of SENTINELS) {
    if (s.startsWith(prefix)) {
      const code = s.slice(prefix.length)
      return code ? { systems: LOCAL_SYSTEMS, code } : null
    }
  }
  return { systems: rule.unprefixedSystems, code: s }
}

const keyOf = (systems: readonly string[], code: string): string => `${systems.join(',')}\t${code}`

/**
 * Concept ids for every code of ONE code-system family (`systems`) within one domain (`targets`).
 * Returns code → concept id.
 */
async function lookupFamily(
  client: pg.PoolClient,
  codes: string[],
  systems: readonly string[],
  targets: readonly string[],
  siteId: string | null,
): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const accept = (code: string, raw: string) => {
    const id = Number(raw)
    if (Number.isFinite(id) && id > 0 && !out.has(code)) out.set(code, id)
  }

  // 1. Curated mappings win (operator-validated): the site's override, then the global row; among
  //    targets, the domain's preferred vocabulary; then the newest.
  const curated = await client.query<{ source_code: string; target_concept_id: string }>(
    `SELECT DISTINCT ON (source_code) source_code, target_concept_id::text
       FROM concept_mapping
      WHERE source_code = ANY($1::text[])
        AND source_system = ANY($2::text[])
        AND target_vocabulary_id = ANY($3::text[])
        AND status = 'validated'
        AND target_concept_id IS NOT NULL
        AND target_concept_id <> 0
        AND (site_id IS NULL OR site_id = $4)
      ORDER BY source_code,
               CASE WHEN site_id IS NOT NULL THEN 0 ELSE 1 END,
               array_position($2::text[], source_system),
               array_position($3::text[], target_vocabulary_id::text),
               updated_at DESC`,
    [codes, [...systems], [...targets], siteId],
  )
  for (const r of curated.rows) accept(r.source_code, r.target_concept_id)

  let missing = codes.filter((c) => !out.has(c))
  if (missing.length === 0) return out

  // 2. The crosswalk table, on its natural key (source vocabulary, source code, target vocabulary).
  const crosswalk = await client.query<{ source_code: string; target_concept_id: string }>(
    `SELECT DISTINCT ON (source_code) source_code, target_concept_id::text
       FROM source_to_concept_map
      WHERE source_code = ANY($1::text[])
        AND source_vocabulary_id = ANY($2::text[])
        AND target_vocabulary_id = ANY($3::text[])
        AND target_concept_id <> 0
        AND invalid_reason IS NULL
      ORDER BY source_code,
               array_position($2::text[], source_vocabulary_id::text),
               array_position($3::text[], target_vocabulary_id::text),
               target_concept_id`,
    [missing, [...systems], [...targets]],
  )
  for (const r of crosswalk.rows) accept(r.source_code, r.target_concept_id)

  missing = codes.filter((c) => !out.has(c))
  if (missing.length === 0) return out

  // 3. The code's own concept — in its own vocabulary, never a same-spelled code of another one —
  //    when it is a STANDARD concept: a `*_concept_id` holds standard concepts (OMOP CDM
  //    conventions), and a non-standard one there is what a data-quality check rejects first.
  const own = await client.query<{ concept_code: string; concept_id: string }>(
    `SELECT DISTINCT ON (concept_code) concept_code, concept_id::text
       FROM concept
      WHERE concept_code = ANY($1::text[])
        AND vocabulary_id = ANY($2::text[])
        AND standard_concept = 'S'
        AND invalid_reason IS NULL
      ORDER BY concept_code,
               array_position($2::text[], vocabulary_id::text),
               concept_id`,
    [missing, [...systems]],
  )
  for (const r of own.rows) accept(r.concept_code, r.concept_id)
  return out
}

interface ConceptSourceRow {
  source: string | null
  conceptId: number
  setConceptId: (id: number) => void
}

async function resolveRows(
  client: pg.PoolClient,
  rows: ConceptSourceRow[],
  rule: DomainRule,
  siteId: string | null,
): Promise<number> {
  // Group the codes by code-system family: one family is one set of lookups.
  const families = new Map<string, { systems: readonly string[]; codes: Set<string> }>()
  for (const row of rows) {
    const sc = sourceCodeOf(row.source, rule)
    if (!sc) continue
    const fam = sc.systems.join(',')
    const entry = families.get(fam) ?? { systems: sc.systems, codes: new Set<string>() }
    entry.codes.add(sc.code)
    families.set(fam, entry)
  }
  const resolvedIds = new Map<string, number>()
  for (const { systems, codes } of families.values()) {
    const ids = await lookupFamily(client, [...codes], systems, rule.targets, siteId)
    for (const [code, id] of ids) resolvedIds.set(keyOf(systems, code), id)
  }

  let resolved = 0
  for (const row of rows) {
    const sc = sourceCodeOf(row.source, rule)
    if (!sc || row.conceptId !== 0) continue
    const id = resolvedIds.get(keyOf(sc.systems, sc.code))
    if (id == null) continue
    row.setConceptId(id)
    resolved += 1
  }
  return resolved
}

export interface ResolveCdmOptions {
  /** Facility site — enables site-scoped `concept_mapping` overrides. */
  siteId?: string | null
}

/**
 * Mutates a CDM export in place: fills concept ids when vocabulary rows exist.
 * Returns how many fact cells were upgraded from 0.
 */
export async function resolveCdmConceptIds(
  client: pg.PoolClient,
  cdm: CdmExport,
  options: ResolveCdmOptions = {},
): Promise<{ resolved: number }> {
  const siteId = options.siteId ?? null
  let resolved = 0

  resolved += await resolveRows(
    client,
    (cdm.condition_occurrence ?? []).map((row) => ({
      source: row.condition_source_value,
      conceptId: row.condition_concept_id,
      setConceptId: (id: number) => {
        row.condition_concept_id = id
      },
    })),
    CONDITION,
    siteId,
  )
  resolved += await resolveRows(
    client,
    (cdm.measurement ?? []).map((row) => ({
      source: row.measurement_source_value,
      conceptId: row.measurement_concept_id,
      setConceptId: (id: number) => {
        row.measurement_concept_id = id
      },
    })),
    MEASUREMENT,
    siteId,
  )
  resolved += await resolveRows(
    client,
    (cdm.drug_exposure ?? []).map((row) => ({
      source: row.drug_source_value,
      conceptId: row.drug_concept_id,
      setConceptId: (id: number) => {
        row.drug_concept_id = id
      },
    })),
    DRUG,
    siteId,
  )
  resolved += await resolveRows(
    client,
    (cdm.observation ?? []).map((row) => ({
      source: row.observation_source_value,
      conceptId: row.observation_concept_id,
      setConceptId: (id: number) => {
        row.observation_concept_id = id
      },
    })),
    OBSERVATION,
    siteId,
  )
  resolved += await resolveRows(
    client,
    (cdm.procedure_occurrence ?? []).map((row) => ({
      source: row.procedure_source_value,
      conceptId: row.procedure_concept_id,
      setConceptId: (id: number) => {
        row.procedure_concept_id = id
      },
    })),
    PROCEDURE,
    siteId,
  )

  return { resolved }
}
