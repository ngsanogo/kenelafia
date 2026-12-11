import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import {
  assertCdmConformant,
  buildCdmExport,
  buildCdmManifest,
  cdmExportToArchive,
  cdmExportToCsvFiles,
  checkCdmConformance,
  computeCodingCoverage,
  type CdmArchive,
} from '@kenelafia/omop-cdm'
import { withTenant } from '../db/db.js'
import { requireIdentityKeyring, requirePayloadKeyring } from '../config.js'
import { decryptPayload, encryptField } from '../crypto/payloadCrypto.js'
import { insertAccessAuditRow } from '../audit/accessAuditDigest.js'
import { rejoinPatientRows } from '../crypto/identityVault.js'
import type { DataFeedAuth } from '../data/service.js'
import { projectSiteEntitiesToOmopSubjects, type SiteEntityBags } from './projectEntities.js'
import { requireOmopPseudonymSecret, sitePseudonymiser } from './pseudonym.js'
import type { Consent } from '@kenelafia/domain/entities'
import { readMergeRootsForResearch, researchPermittedPatients } from './researchConsent.js'
import { resolveCdmConceptIds } from './resolveConcepts.js'

/**
 * The fewest distinct people a site OMOP archive may describe, the floor the PWA research export
 * applies (`DEFAULT_K`, DPIA risk R7). An archive of one or two people is a description of them to
 * anyone who knows the facility, whatever the pseudonyms. An empty archive discloses nobody and is
 * served: it is the right answer when nobody permitted research.
 */
const OMOP_MIN_PERSONS = 5

/** Fewer than {@link OMOP_MIN_PERSONS} people permitted research: refuse rather than single them out. */
export class OmopTooFewPersonsError extends Error {
  constructor(readonly persons: number) {
    super(`OMOP archive would describe ${persons} person(s); the floor is ${OMOP_MIN_PERSONS}.`)
    this.name = 'OmopTooFewPersonsError'
  }
}

const BAG_OF = {
  Patient: 'patients',
  Encounter: 'encounters',
  Observation: 'observations',
  Condition: 'conditions',
  Prescription: 'prescriptions',
  Immunization: 'immunizations',
  Procedure: 'procedures',
  Delivery: 'deliveries',
  AllergyIntolerance: 'allergies',
  Pregnancy: 'pregnancies',
} as const satisfies Record<string, keyof SiteEntityBags>

type ExportKind = keyof typeof BAG_OF

async function loadKindPayloads(
  client: pg.PoolClient,
  siteId: string,
  entityType: ExportKind | 'Consent',
): Promise<Record<string, unknown>[]> {
  const keyring = requirePayloadKeyring()
  const identityKeyring = requireIdentityKeyring()
  const res = await client.query<{ id: string; payload: Record<string, unknown> }>(
    `SELECT id, payload FROM entities
       WHERE site_id = $1 AND entity_type = $2
         AND deleted_at IS NULL AND purged_at IS NULL`,
    [siteId, entityType],
  )
  // A Patient's identifying half (sex, birth date) lives in the identity vault, not in
  // entities.payload — rejoined here with one vault read for the kind.
  const rows = await rejoinPatientRows(
    client,
    siteId,
    res.rows.map((r) => ({
      id: r.id,
      kind: entityType,
      payload: decryptPayload(keyring, siteId, r.payload),
    })),
    identityKeyring,
  )
  return rows.map(({ id, payload }) => {
    const { enc: _enc, ...domain } = payload
    return { ...domain, id: domain.id ?? id }
  })
}

export interface SiteOmopExportResult {
  archive: CdmArchive
  persons: number
  /** Live patients left out because they did not permit research. */
  withoutConsent: number
  tableCounts: Record<string, number>
  codingCoverage: ReturnType<typeof computeCodingCoverage>
  /** Fact cells upgraded from concept_id 0 to a standard concept. */
  conceptsResolved: number
}

/**
 * Build a conformant OMOP CDM 5.4 ZIP of the site's patients who permitted research.
 *
 * Pseudonymised and date-shifted, like the PWA research export: `person_source_value` and
 * `visit_source_value` are keyed pseudonyms (`pseudonym.ts`), dates move by each patient's secret
 * shift, the birth date keeps its year. Gated by `warehouse:read` at the route, journalled as
 * `DataFeedOmop`. Real dates stay closed: reopening them needs the legal review names and
 * the `research:export-real-dates` permission, which no role holds. §7.2 before real patients.
 *
 * Throws `OmopPseudonymKeyError` when the operator configured no pseudonym secret, and
 * {@link OmopTooFewPersonsError} under the floor; the route maps both to a problem.
 */
export async function exportSiteOmopCdm(
  pool: pg.Pool,
  auth: DataFeedAuth,
): Promise<SiteOmopExportResult> {
  // Before any read: no secret, no export — never a fallback key.
  const pseudonymiser = sitePseudonymiser(requireOmopPseudonymSecret(), auth.siteId)
  return withTenant(pool, auth.siteId, async (client) => {
    const bags: SiteEntityBags = {
      patients: [],
      encounters: [],
      observations: [],
      conditions: [],
      prescriptions: [],
      immunizations: [],
      procedures: [],
      deliveries: [],
      allergies: [],
      pregnancies: [],
    }
    for (const [kind, bag] of Object.entries(BAG_OF) as [ExportKind, keyof SiteEntityBags][]) {
      bags[bag] = await loadKindPayloads(client, auth.siteId, kind)
    }
    const consents = (await loadKindPayloads(client, auth.siteId, 'Consent')) as unknown as Consent[]
    const rootOf = await readMergeRootsForResearch(client, requirePayloadKeyring(), auth.siteId)

    const { subjects, withoutConsent } = projectSiteEntitiesToOmopSubjects(
      bags,
      pseudonymiser,
      researchPermittedPatients(consents, rootOf),
    )
    if (subjects.length > 0 && subjects.length < OMOP_MIN_PERSONS) {
      throw new OmopTooFewPersonsError(subjects.length)
    }

    const day = new Date().toISOString().slice(0, 10)
    const cdm = buildCdmExport(
      subjects,
      {
        sourceName: 'Kenelafia facility warehouse export',
        sourceAbbreviation: 'KENELAFIA',
        holder: auth.siteId,
        sourceDescription:
          'Pseudonymised, date-shifted OMOP CDM 5.4 export of the patients who permitted research (warehouse:read).',
        etlReference: 'https://hl7.org/fhir/uv/omop/INFORMATIVE1/en/',
        sourceReleaseDate: day,
        cdmReleaseDate: day,
      },
      'deidentified',
    )
    // Standard concept ids from the facility's vocabulary tables where a row exists;
    // anything else stays 0 — never an invented Athena id.
    const { resolved: conceptsResolved } = await resolveCdmConceptIds(client, cdm, {
      siteId: auth.siteId,
    })
    const violations = checkCdmConformance(cdm)
    assertCdmConformant(cdm)
    const codingCoverage = computeCodingCoverage(cdm)
    const files = cdmExportToCsvFiles(cdm)
    const tableCounts = {
      cdm_source: cdm.cdm_source.length,
      person: cdm.person.length,
      observation_period: cdm.observation_period.length,
      visit_occurrence: cdm.visit_occurrence.length,
      condition_occurrence: cdm.condition_occurrence.length,
      measurement: cdm.measurement.length,
      observation: cdm.observation.length,
      drug_exposure: cdm.drug_exposure.length,
      procedure_occurrence: cdm.procedure_occurrence.length,
    }
    const manifest = buildCdmManifest({
      exportedAt: new Date().toISOString(),
      datePolicy: 'deidentified',
      tableCounts,
      violations: violations.length,
      codingCoverage,
      files,
    })
    const archive = cdmExportToArchive(files, manifest, `kenelafia-omop-cdm-${day}`)

    await insertAccessAuditRow(client, {
      id: randomUUID(),
      siteId: auth.siteId,
      deviceId: auth.deviceId,
      userId: auth.userId,
      userIdAttested: 'attested',
      authoritativeUserId: auth.userId,
      action: 'export',
      targetType: 'DataFeedOmop',
      targetId: null,
      emergency: false,
      reason: encryptField(
        requirePayloadKeyring(),
        auth.siteId,
        `omop-cdm persons=${subjects.length} withoutConsent=${withoutConsent} tables=${files.length} conceptsResolved=${conceptsResolved}`,
      ),
      at: new Date().toISOString(),
    })

    return {
      archive,
      persons: subjects.length,
      withoutConsent,
      tableCounts,
      codingCoverage,
      conceptsResolved,
    }
  })
}
