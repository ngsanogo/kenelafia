# Data that leaves the care record: OMOP, the warehouse feed, vocabularies

The care record is the facility's encrypted JSONB entities. OMOP and FHIR are output formats
computed from it, never storage: OMOP-as-database would need a gigabyte-scale vocabulary at entry,
central integer ids that offline UUIDs and merges cannot give, and has no place for the agenda,
billing, forms or the audit log. This file covers every way data leaves for analysis or a
warehouse, how to run each, and the conventions they share. The FHIR contract — workstation
bundles and the server read API — is
[`docs/fhir/conformance-profile.md`](fhir/conformance-profile.md).

⛔ Synthetic data only until the reviews listed under [Human steps](#human-steps-before-relying-on-it)
are done.

## The surfaces

| Surface | Reached by | What leaves |
| --- | --- | --- |
| Research export (PWA: Research → cohort → OMOP export) | a role holding `research:export` | Pseudonymised CDM 5.4 ZIP of the cohort's consenting patients |
| `GET /api/v1/data/omop` | a `DataEngineer` device (`warehouse:read`) | Pseudonymised CDM 5.4 ZIP of the site's consenting patients |
| `GET /api/v1/data/summary`, `/entities`, `/purges` | the same | **Identified**, decrypted entity pages, and the erasure feed |
| `/api/v1/fhir/R4` | a person session holding `fhir:read` | Identified FHIR R4 (see the conformance profile) |
| Workstation FHIR bundle | `data:export` | Identified FHIR R4 bundle (see the conformance profile) |

`research:export`, `warehouse:read` and `fhir:read` come from the base role only
(`ROLE_PERMISSIONS` in `packages/api-contract/src/rbac.ts`); a person's exception cannot grant them,
since `GRANTABLE_PERMISSIONS` does not list them. `research:export` is break-glass eligible.

Both ZIPs hold nine CSV tables (`cdm_source`, `person`, `observation_period`, `visit_occurrence`,
`condition_occurrence`, `measurement`, `observation`, `drug_exposure`, `procedure_occurrence`) and a
`MANIFEST.json` (CDM version, counts, date policy, conformance result). The field list of every
table is `packages/omop-cdm/src/spec.ts`, shared by the PWA and the server; an export that breaks it
fails instead of leaving.

The PWA export asks, before it downloads, for a protocol or ethics reference and an acknowledgement
of the forbidden uses, and journals counts and protocol. On screen: Research → cohort → preview →
OMOP export; `person.csv` carries pseudonyms and birth years only, and every other table shifted
dates.

### What every pseudonymised surface keeps

- Only patients whose effective research decision is a permit.
- Persons and visits are named by keyed pseudonyms (`PSN-…`, `VIS-…`): HMAC-SHA256 under a
  per-site key derived from `OMOP_PSEUDONYM_SECRET` (`apps/sync-api/src/omop/pseudonym.ts`). The
  PWA export derives its own from the facility key, so the two never match, by design.
- Every date moved 1 to 365 days into the past by the patient's own secret shift, kept to the day.
  Birth year only.
- Occurred events only (finished encounters, completed acts and doses); no free text.
- No ICD-10 code in the site archive. The product ships none; an operator's coding pack is
  the only source, its codes are released once the clinical content is approved, and that approval
  is verified on the workstation, not on the server (§7.1).
- The site archive refuses fewer than five people (409 `data.omop_too_few_persons`).
- Real dates stay closed: `REAL_DATES_EXPORT_ENABLED` (`apps/web/src/omop/datePolicy.ts`) is false
  and no role holds `research:export-real-dates`. Opening them takes a legal review.

This is **pseudonymised personal data, not anonymous data**: whoever holds the secret and the care
store can link it back.

`OMOP_PSEUDONYM_SECRET` (32 characters or more) is the operator's. Without it the site archive
refuses (503 `data.omop_pseudonym_key_missing`). Keep it with the other secrets: a new value gives
every patient a new pseudonym and a new shift, and a warehouse loaded under the old one cannot be
extended.

**A ZIP is a snapshot.** Reload the whole archive, never append to a previous one, or the warehouse
keeps people who withdrew. The product keeps no analytic copy of its own on the server (ADR 0019).

## The warehouse feed (`/api/v1/data`)

The facility's ELT reads through four read-only routes. `/summary`, `/entities` and `/purges` serve
**identified** patient data under the health-data rules; `/omop` is the pseudonymised archive above. Wiring
the identified feed to a research consumer would skip consent, pseudonyms and shifted dates. Ad-hoc
SQL against the database bypasses the role checks, the tenant isolation and the access journal: it
is neither surface.

**Identity.** A facility administrator creates a `DataEngineer` account in Settings. It is a service
account, offered beside the staff roles (`PRACTICE_SERVICE_ROLES`), holding `warehouse:read` and
nothing else. The pipeline signs in once from its own stable device id; if the facility requires a
second factor on new workstations, this first sign-in needs a TOTP code too:

```bash
curl -sX POST https://<PUBLIC_DOMAIN>/api/v1/facility/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"etl-warehouse","password":"<password>",
       "deviceId":"<uuid v4, stable per runner>","deviceLabel":"ETL runner"}'
```

Keep `deviceToken` and send it as `Authorization: Bearer <deviceToken>` on every call. It slides on
use, so only an idle runner expires (`DEVICE_TOKEN_TTL_MS` in `apps/sync-api/src/auth/auth.ts`).
There is no person-session header on this mount. A 429 carries `Retry-After`.

**Plan and verify.** `GET /summary` gives per-kind `rowCount`, `tombstoneCount`, `maxUpdatedAtHlc`
and `purgeHead`. Compare what you loaded against `rowCount`: that turns "the stream ended" into
"the stream was complete".

**Pull entities, one kind at a time.** `GET /entities?kind=Patient&limit=500&since=<cursor>`.
Payloads are the full decrypted record; tombstones are served, because a warehouse must learn about
deletions.

| Field | Meaning |
| --- | --- |
| `hasMore` | This page was full: keep pulling now. |
| `nextSince` | The cursor of the last row served: store it, resume there next run. |
| `changeSeq` | On each row, the order in which the server accepted its last change. |

Pages follow the order in which the server accepted the changes, not their authors' clocks: a
change a workstation sends hours late is still served after the cursor you hold. A record comes back
each time it changes; of two copies of one record, keep the one with the higher `changeSeq`.

Persist the cursor **per page**, so a killed run resumes where it stopped. Treat it as opaque. A
cursor from before ADR 0008 (`<stamp>` or `<stamp>|<id>`) starts the feed again from the beginning,
once: that order could skip a change sent late. Any other malformed cursor is refused (400), never
reset to the beginning: fix the state, do not retry blind.

**Apply erasures — an obligation.** `GET /purges?since=<seq>&limit=500` lists rows erased at the
data subject's request; they stop being served by `/entities`. Each entry is an order to delete
that row downstream. Run it on every load: a warehouse that skips it becomes the copy that outlives
the right to erase.

**Journal.** Every call to the four routes writes a row in the facility's access journal, naming
the ETL user, in the same transaction as the read: if journalling fails, the read fails with it.
Administrators see these reads in the access log.

**Loading the OMOP archive.** `GET /omop` → ZIP. It is how a facility's own warehouse gets OMOP
tables: the product runs no ELT of its own. The headers `X-Kenelafia-Omop-Persons`,
`X-Kenelafia-Omop-Without-Consent` and `X-Kenelafia-Omop-Concepts-Resolved` count who is in, who
was left out, and how many concepts resolved. Check `MANIFEST.json` for
`conformance.conformant: true` and `datePolicy: "deidentified"`, load each CSV into OHDSI CDM 5.4
tables, and reload the whole archive each time. A consumer of `/entities` that maps to OMOP itself
(for instance along the HL7 Vulcan FHIR-to-OMOP guide) carries the consent filter, the
pseudonymisation and the erasures itself.

**Verifying a deployment.** `apps/sync-api/src/data/data.test.ts` proves the behaviour against
PostgreSQL, not a real deployment's TLS, proxy and container configuration. Against a deployment,
with a throwaway `DataEngineer` account: a paginated walk returns as many rows as `/summary`
counts; an erased patient leaves `/entities` and appears in `/purges`; a clinical account gets 403
on `/entities`.

## Vocabularies

The OMOP vocabulary tables live in the facility database's `public` schema: no `site_id`, no
patient data. Migrations create them and seed a small backbone from the catalogues; full
terminologies are downloaded or supplied by the operator, never committed.

```bash
pnpm vocabulary:fetch        # open packs into var/vocabulary/ (gitignored), or $VOCABULARY_PACK_DIR
pnpm vocabulary:load         # migrations, then upsert every pack present (DATABASE_URL)
pnpm vocabulary:load:fetch   # both
pnpm eunomia:fetch           # OHDSI GiBleed zip into var/eunomia/ (gitignored); optional --extract
```

**Eunomia (OHDSI sample CDMs).** GiBleed and other EunomiaDatasets files are for local checks of
OMOP *shape*, not for loading into the chart and not for a product warehouse (ADR 0019 removed
`analytics/`). Column names used by the export package are pinned in
`packages/omop-cdm/src/eunomiaHeaders.ts`; the zip stays off git because its rows carry Athena
`concept_id` values. SynPUF and large Synthea Eunomia sets are hundreds of megabytes — fetch them
yourself if needed; the product only automates GiBleed.

| Source | `vocabulary_id` | How it loads |
| --- | --- | --- |
| ICD-10-CM, ICD-10-PCS, HCPCS Level II, NDC, CVX | `ICD10CM`, `ICD10PCS`, `HCPCS`, `NDC`, `CVX` | `vocabulary:fetch` from public US sources (`apps/sync-api/src/vocabulary/openPacks.ts`) |
| OHDSI Athena bundle (LOINC, ATC, UCUM, RxNorm, …) | as in the bundle | Optional: the operator downloads it with their own Athena account, extracts the CSVs into `var/vocabulary/athena/`, runs `vocabulary:load`; recorded as pack `athena-operator` |
| SNOMED CT | — | **Refused**: a bundle whose `VOCABULARY.csv` names SNOMED is rejected, SNOMED rows are skipped. Needs a SNOMED International affiliate licence the product does not hold |
| CPT-4 | — | **Never loaded**: numeric HCPCS rows are skipped (AMA licence) |
| CCAM | — | No loader: procedures keep local codes and resolve to `0` |

The sync-api also loads packs at boot when files are present. The product stack does not pass
`VOCABULARY_PACK_DIR` to the container: load from a checkout or a job that reaches the same
database. A `concept_id` comes from the source file or, for a new row, from
`kenelafia_concept_id_seq` (≥ 2.1e9); application code never invents one. Terminology licences and
attributions are in [`NOTICE`](../NOTICE). Dependency licences are allow-listed in
[`licenses.policy.json`](../licenses.policy.json) (exceptions carry their reason), checked by
`pnpm licenses:check`.

| Table | Role |
| --- | --- |
| `vocabulary`, `domain`, `concept_class`, `concept` | CDM 5.4 core |
| `relationship`, `concept_relationship`, `concept_synonym`, `concept_ancestor` | Satellites |
| `source_to_concept_map` | Pack → standard maps, seeded and loaded |
| `vocabulary_pack` | Which pack loaded, its version and URI |
| `concept_mapping` | Curated crosswalk: forced RLS, nullable `site_id` for a site override, read-only for the tenant role |

## Coded values

Every coded value on an entity carries a **local code** — the identity — under a frozen system URI
(`CODE_SYSTEM` in `packages/domain/src/fhir/namespace.ts`; local concepts `LOCAL_CODE_SYSTEM` and
the helpers `localConcept`, `localCodeOf`, `isConceptCodeLike` in `packages/domain/src/coding.ts`),
a display label (French in the default catalogues), and optionally a standard coding (LOINC,
UCUM… in `EXTERNAL_SYSTEM`; ICD-10 from an operator's coding pack only) alongside, never instead. Every standard code in the catalogues
is a candidate until a clinician signs the content pack (§7.1).

**A code is a (code system, code) pair, never a string.** Concept resolution on the server's OMOP
archive (`apps/sync-api/src/omop/resolveConcepts.ts`) matches the pair:

| `*_source_value` | Code system (`concept_mapping.source_system`, `source_to_concept_map.source_vocabulary_id`, `concept.vocabulary_id`) |
| --- | --- |
| `condition_source_value` (an ICD-10 code) | `CIM10`, `ICD10CM`, `ICD10`, `ICD10GM` |
| `DRUG\|…`, `VACCINE\|…`, `ALLERGY\|…`, `DELIVERY\|…` and every other local code | `Kenelafia`, the code written bare (no prefix) |

Each lookup is restricted to the target vocabularies the CDM table may hold (a drug never takes a
LOINC target). Order: a validated curated row (the site's override first), then the crosswalk, then
the code's own concept when it is standard; else `0`.

### Concept mapping

Two layers hold the decisions:

| Layer | Where | Who writes | Purpose |
| --- | --- | --- | --- |
| `UncodedTerm` | Synced entities | Clinicians capture, terminologists resolve, on the workstation | Keeps a free-text term the signed pack cannot code; exported only once mapped to a controlled code |
| `concept_mapping` | PostgreSQL, global reference | The operator, as database owner | Durable crosswalk with status `validated`, `proposed` or `todo` — codes and labels only, never patient narrative |

A narrative diagnosis files an `UncodedTerm` (`captureUncodedTerm`). A `clinical:write` holder
works the queue in Settings (`UncodedTermsPanel`): map it to a code that passes
`isConceptCodeLike`, or dismiss it. Only mapped terms reach the OMOP export, under their assigned
code (`apps/web/src/repo/uncodedTerms.ts`). No job copies these decisions into `concept_mapping`;
the operator curates it:

```bash
DATABASE_URL=postgres://… pnpm data:mapping:upsert \
  --source-system Kenelafia --source-code AMOX500 \
  --target-vocabulary <vocabulary_id> --target-code <code> \
  --status validated --author <curator> [--site-id <uuid>]
```

`scripts/upsert-concept-mapping.mjs` never invents a `concept_id`: it looks the target up in
`concept` and stores null when absent. `--source-system` must name the code system of the source
code, or the row is never found: an ICD-10 code under `CIM10`, `ICD10CM`, `ICD10` or `ICD10GM`; a
local catalogue code under `Kenelafia`, written bare (`AMOX500`, not `DRUG|AMOX500`). Leave
`--site-id` out for a mapping that holds for every facility; set it only for one facility's
override. Only `validated` rows resolve concepts.

## Human steps before relying on it

1. **Security and legal review** before any real patient enters any of these surfaces
, including counsel on the legal basis for analytics on consent-filtered
   pseudonymised data, the date-shift magnitude and the five-person floor of the site archive.
2. **Clinical validation** of every concept mapping and of the content pack before an analysis relies
   on a code; the server's ICD-10 barrier lifts only once that approval reaches the server (§7.1).
3. **OHDSI DataQualityDashboard and Achilles** on a warehouse loaded from the archive, after the
   vocabulary load. No gate of this repository runs them.
4. **Operator licences**: an Athena account for its bundle; a SNOMED International affiliate
   licence before any SNOMED content; an AMA licence for CPT; the ATIH terms for CCAM; the right to use
   ICD-10 for a coding pack. Record these decisions before claiming those codes in production.
