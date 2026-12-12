# Data engineering — OMOP, dbt, warehouse feed, vocabularies

The care record is the facility's encrypted JSONB entities. OMOP and FHIR are output formats
computed from it, never storage: OMOP-as-database would need a gigabyte-scale vocabulary at entry,
central integer ids that offline UUIDs and merges cannot give, and has no place for the agenda,
billing, forms or the audit log. This file covers every way data leaves for analysis or a
warehouse, how to run each, and the conventions they share. The FHIR contract — workstation
bundles and the server read API — is
[`docs/fhir/conformance-profile.md`](../docs/fhir/conformance-profile.md).

⛔ Synthetic data only until the reviews listed under [Human steps](#human-steps-before-relying-on-it)
are done.

## The surfaces

| Surface | Reached by | What leaves |
| --- | --- | --- |
| Research export (PWA: Research → cohort → OMOP export) | a role holding `research:export` | Pseudonymised CDM 5.4 ZIP of the cohort's consenting patients |
| `GET /api/v1/data/omop` | a `DataEngineer` device (`warehouse:read`) | Pseudonymised CDM 5.4 ZIP of the site's consenting patients |
| `GET /api/v1/data/summary`, `/entities`, `/purges` | the same | **Identified**, decrypted entity pages, and the erasure feed |
| Analytic schema `omop_<site>` | a login granted `omop_<site>_reader` | Pseudonymised CDM 5.4 tables built by dbt inside the facility database |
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
  site archive and the analytic schema share them; the PWA export derives its own from the facility
  key, so the two never match, by design.
- Every date moved 1 to 365 days into the past by the patient's own secret shift, kept to the day.
  Birth year only.
- Occurred events only (finished encounters, completed acts and doses); no free text.
- No ICD-10 code on the two server surfaces. The product ships none; an operator's coding pack is
  the only source, its codes are released once the clinical content is approved, and that approval
  is verified on the workstation, not on the server (§7.1).
- The site archive refuses fewer than five people (409 `data.omop_too_few_persons`).
- Real dates stay closed: `REAL_DATES_EXPORT_ENABLED` (`apps/web/src/omop/datePolicy.ts`) is false
  and no role holds `research:export-real-dates`. Opening them takes a legal review.

This is **pseudonymised personal data, not anonymous data**: whoever holds the secret and the care
store can link it back.

`OMOP_PSEUDONYM_SECRET` (32 characters or more) is the operator's. Without it both server surfaces
refuse (`/omop` answers 503 `data.omop_pseudonym_key_missing`, the extract exits 1). Keep it with
the other secrets: a new value gives every patient a new pseudonym and a new shift, and a warehouse
loaded under the old one cannot be extended.

**Erasure reaches both analytic copies on the server.** An erasure, a retention purge or an
erasure-ledger re-apply removes the person from the landing zone and the analytic schema in the
purging transaction; an offboarded
site loses both (sync-api schema, `ops_extract`). A ZIP is a snapshot: reload the whole archive, never
append to a previous one, or the warehouse keeps people who withdrew.

## The analytic schema (dbt)

```
entities (sealed JSONB)
  → ops_extract.entities   per-site snapshot: research permit only, allow-listed fields,
                           shifted dates, keyed pseudonym
  → dbt staging (ephemeral)
  → omop_<site>.*          CDM 5.4 tables, read through omop_<site>_reader
```

This folder is operator tooling: two Compose services and the dbt project, run against a facility
database the operator names. It ships no service of the product stack.

| Step | Command | What it does |
| --- | --- | --- |
| 1. Extract | `SITE_ID=<site> pnpm --filter @kenelafia/sync-api analytics:extract` | Rebuilds the site's landing rows. Needs the server's `DATABASE_URL`, payload and identity-vault keyrings and `OMOP_PSEUDONYM_SECRET`. In the image: `node dist/analytics/loadOpsExtractCli.js --allow-production`. |
| 2. DDL | `SITE_ID=<site> pnpm analytics:ddl` | The official CDM 5.4 tables, keys and indices into `omop_<site>`, then the role `omop_<site>_reader`. |
| 3. Models | `SITE_ID=<site> pnpm analytics:dbt:run` | Builds the OMOP tables. `node scripts/analytics-compose.mjs dbt build` also runs their data tests; `… all` runs steps 2 and 3. |

`pnpm analytics:dbt:compile` compiles the models without touching a table.

Steps 2 and 3 read an env file — `analytics/.env`, or the file `ANALYTICS_ENV_FILE` names — copied
from [`.env.example`](.env.example): the Docker network to join, and PostgreSQL's host, port,
database, role and password on it. Every value is required; `scripts/analytics-compose.mjs` names
the file, the Compose file and the project directory explicitly.

Access: `ops_extract` is read by the ELT only (the extract writes it as the owner, dbt reads it under
the role the operator runs it as). An analyst is given `GRANT "omop_<site>_reader" TO <login>`:
SELECT on that site's schema and on the open vocabulary ([`omop/reader-role.sql`](omop/reader-role.sql)),
no landing row, no other site, not the curated `concept_mapping`.

| Path | Role |
| --- | --- |
| [`omop/`](omop/) | The CDM DDL image. [`pin.env`](omop/pin.env) pins the OHDSI release by commit; [`fetch-ddl.sh`](omop/fetch-ddl.sh) downloads it at build and checks the three applied files (tables, primary keys, indices) against [`ddl.sha256`](omop/ddl.sha256); [`apply-ddl.sh`](omop/apply-ddl.sh) checks the landing zone and the schema name, applies the DDL once, then the reader role, and says why it leaves out the foreign-key file. |
| [`dbt/`](dbt/) | Ephemeral staging, then the OMOP models; concept ids from the vocabulary or `0`. |
| [`quality/fixtures/`](quality/fixtures/) | The synthetic care records and the row counts they must yield. |
| [`docker-compose.yml`](docker-compose.yml) | The two tool services; no default, no host gateway, no published port. |

To move to another CDM 5.4 patch: change `OMOP_CDM_RELEASE` and `OMOP_CDM_COMMIT` in `pin.env`,
rebuild, and replace `ddl.sha256` with the digests of the new files after reading their diff.

### Source → OMOP

The dbt models under [`dbt/models/omop/`](dbt/models/omop/) are the specification; this table is
their summary. Ids (`person_id`, `visit_occurrence_id`, …) are numbered per build: across builds,
follow the `*_source_value`.

| OMOP table | From (landing `entity_type`) | Rule |
| --- | --- | --- |
| `person` | `Patient` | Gender `male`→8507, `female`→8532, else 0; birth year only; `person_source_value` = `PSN-…` |
| `observation_period` | every dated event | One period per person: the span of their visits and facts |
| `visit_occurrence` | `Encounter` (finished) | Outpatient 9202; `visit_source_value` = `VIS-…`. `stg_ops__visit` numbers every visit once so facts point at the same id |
| `condition_occurrence` | `Condition` with an ICD-10 code and a date | Empty while the server withholds ICD-10 codes (an operator's coding pack is their only source) |
| `drug_exposure` | `Prescription` lines (`DRUG\|<code>`), completed `Immunization` (`VACCINE\|<code>`) | Dosage and instructions are typed text and never reach the landing zone |
| `measurement` | numeric `Observation` | Unit through its UCUM concept |
| `observation` | boolean and coded `Observation` (one row per coded answer), `AllergyIntolerance` (`ALLERGY\|<code>`) | |
| `procedure_occurrence` | completed `Procedure`, completed `Delivery` (`DELIVERY\|<mode>`) | The same sentinel as the PWA and the site archive |
| `cdm_source` | — | One row: CDM version, ETL version, vocabulary version, what the schema holds |

### Run it locally

⛔ **Optional / out-of-band.** This tree is data-engineering tooling, not on `pnpm check`, and not a
CI job. Run it when you change OMOP / dbt / the warehouse feed.

`pnpm analytics:pipeline` ([`scripts/analytics-pipeline-check.mjs`](../scripts/analytics-pipeline-check.mjs))
runs the whole path in a PostgreSQL container it starts and removes: it seals
[`quality/fixtures/care_synthetic.json`](quality/fixtures/care_synthetic.json) as the care store
would, extracts, applies the DDL, runs `dbt build`, then checks every table's row count against
[`quality/fixtures/pipeline-expected-counts.json`](quality/fixtures/pipeline-expected-counts.json),
the absence of every identity marker from landing and OMOP rows, the reader role's reach, and an
erasure. It needs Docker. Refresh the expected counts when an ETL change intentionally alters what
the fixture yields.

The same by hand, against the development database, so the schema stays there to be queried:

```bash
pnpm exec turbo run build --filter=@kenelafia/sync-api^...
pnpm db:up
docker exec kenelafia-postgres-1 createdb -U kenelafia kenelafia_analytics_check
export DATABASE_URL=postgres://kenelafia:kenelafia@localhost:5433/kenelafia_analytics_check
pnpm --filter @kenelafia/sync-api migrate
pnpm analytics:fixture:load          # refuses a database whose name does not end in _check or _test
export SITE_ID=11111111-1111-4111-8111-111111111111
pnpm --filter @kenelafia/sync-api analytics:extract
cp analytics/.env.example analytics/.env   # set ANALYTICS_DB_NAME=kenelafia_analytics_check
pnpm analytics:ddl
pnpm analytics:dbt:run
docker exec -i kenelafia-postgres-1 psql -U kenelafia -d kenelafia_analytics_check <<'SQL'
SET ROLE "omop_11111111_1111_4111_8111_111111111111_reader";
SELECT person_id, year_of_birth, person_source_value
  FROM omop_11111111_1111_4111_8111_111111111111.person;
SELECT count(*) FROM ops_extract.entities;   -- permission denied: the landing zone is not theirs
SQL
```

The seed and the extract read the payload keyring and `OMOP_PSEUDONYM_SECRET` from the root `.env`.
The schema name comes from `scripts/lib/omop-schema-name.mjs`; the database derives the same one and
the DDL step refuses if they differ. Start again with
`docker exec kenelafia-postgres-1 dropdb -U kenelafia kenelafia_analytics_check`.

Other checks: the landing zone (consent filter, allow-list, shifted dates, purge trigger,
offboarding) in `apps/sync-api/src/analytics/opsExtract.test.ts`, against PostgreSQL; the Compose
wrapper in `scripts/analytics-compose.test.mjs`, with a stub `docker`.

The fixture is a few hand-written patients, each exercising one model or one exclusion. They prove
the path, not volumes, distributions or unmapped-code rates. A larger generated population (from
Synthea, for instance) comes in through the same door — care-model entities seeded with
`analytics:seed-synthetic`, then extracted — never written into `ops_extract` directly, which would
skip the consent filter and the allow-list the path exists to prove.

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

**Loading the OMOP archive.** `GET /omop` → ZIP. The headers `X-Kenelafia-Omop-Persons`,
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
```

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

**A code is a (code system, code) pair, never a string.** Concept resolution on both server OMOP
surfaces (`apps/sync-api/src/omop/resolveConcepts.ts` and its dbt twin
[`dbt/macros/omop_concept.sql`](dbt/macros/omop_concept.sql)) matches the pair:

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
3. **OHDSI DataQualityDashboard and Achilles** on a populated schema, after the vocabulary load and
   the dbt run. No gate of this repository runs them: a green pipeline check is necessary, not
   sufficient.
4. **Operator licences**: an Athena account for its bundle; a SNOMED International affiliate
   licence before any SNOMED content; an AMA licence for CPT; the ATIH terms for CCAM; the right to use
   ICD-10 for a coding pack. Record these decisions before claiming those codes in production.
