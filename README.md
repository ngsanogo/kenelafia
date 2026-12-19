# Kéné Lafia — Electronic Health Record

[![CI](https://github.com/ngsanogo/kenelafia/actions/workflows/ci.yml/badge.svg)](https://github.com/ngsanogo/kenelafia/actions/workflows/ci.yml)
[![Security](https://github.com/ngsanogo/kenelafia/actions/workflows/security.yml/badge.svg)](https://github.com/ngsanogo/kenelafia/actions/workflows/security.yml)

**Kéné Lafia** is an online-first electronic health record for ambulatory consultation, designed
to run as a hosted service (SaaS): one app and one instance for every facility, installable as a web
app (PWA), designed to keep working through network cuts and to keep what it saved through a power
cut.

> **Not a medical device. Not for real patients.** Kéné Lafia is published for development and
> evaluation on synthetic data only, and has never held a real patient's record. It has not been
> qualified, certified, CE-marked or cleared as a medical device anywhere. Its clinical content and
> decision support (doses, interactions, alerts, thresholds) are not clinically validated, and no
> security, legal or data-protection review of it has taken place. It is provided "as is", without
> warranty of any kind, under the [MIT License](LICENSE). Whoever deploys it is the operator of that
> deployment and answers for it, before any real patient: hosting, lawful basis, clinical validation,
> security review and regulatory status
> ([docs/compliance/pre-production-gates.md](docs/compliance/pre-production-gates.md)).

- **One product, sold by module**: the chart, the agenda and online booking, the patient account,
  prescription, reports, billing, pharmacy, imaging, analytics and research. A consultation
  practice runs the first six; a facility can also run the agenda alone. The platform operator
  ticks what the contract names; a facility never shops for a module in Settings. A health centre
  is several clinicians, each with an agenda.
- **The patient books the visit** on `/rdv/<siteId>`: a clinician and a time, never a chart. The
  desk attaches the booking to the patient's record.
- **One account per person** on `/patient` (staff reach it from the clinical app at `/pro/compte`).
  It enters each establishment that attached that person. Care stays in the establishment that
  produced it; another establishment sees it only when the patient grants it.
- **Clinical programmes are data**: the antenatal pathway ships with multi-visit follow-up; other
  programmes become JSON definitions.
- **Geography-neutral**: the currency is chosen for each facility; identifier schemes, reporting packs
  and catalogs are modules and data. The default catalogs use the CFA franc and a French-language
  clinical vocabulary.

Targets: desktop PCs, tablets and laptops used by a seated clinician with a keyboard — not
smartphones.

## Status

Version 0.1.1 (first published: 0.1.0). The product runs end to end on synthetic data and has
never held a real patient's record. Nothing here is certified, and no clinician, lawyer or security
auditor has signed anything off: the list of what must be true first is
[docs/compliance/pre-production-gates.md](docs/compliance/pre-production-gates.md). Interfaces,
the database schema and the sync protocol can still change between 0.x versions.

## How it works

```mermaid
flowchart TD
    PWA["Clinician workstation (PWA)<br/>IndexedDB = encrypted cache + outbox<br/>SyncEngine = automatic push/pull"]
    API["apps/sync-api — one hosted PostgreSQL, the source of truth for every facility<br/>row-level security per facility · encrypted payloads · journals"]
    FS["Self-hosted RustFS<br/>attachments"]
    PWA -->|"HTTPS, when the network is up"| API
    API -->|"S3 API"| FS
```

Every change is written on the workstation first, in one atomic, encrypted IndexedDB transaction,
then synchronised to the platform's server, which is the source of truth. Identifiers are UUIDs made on
the client; concurrent edits merge field by field on a hybrid logical clock. A patient record has two
halves — the database and the attachments — and both are backed up.

**Stack:** pnpm + Turborepo monorepo. React 19, TypeScript (strict), Vite, Tailwind, Dexie
(IndexedDB) on the workstation; Hono and PostgreSQL on the server; self-hosted RustFS for
attachments; Docker Compose with Traefik labels; Vitest and Playwright. French is the default UI
language; the repository itself is English.

## Getting started

You need [mise](https://mise.jdx.dev), which installs the pinned Node, pnpm and linters, and Docker
with Compose v2 for PostgreSQL, the object store and the demo. It has been tried only on macOS,
and in CI on Linux.

```bash
mise install && pnpm bootstrap
pnpm dev     # code: http://localhost:5173
pnpm demo    # the product as it ships: http://demo.kenelafia.localhost — password DemoClinic2024!
```

To see it work, run `pnpm demo`, open `http://demo.kenelafia.localhost/pro/`, sign in as `medecin`
with that password and open a patient's chart; the patient home, at
`http://demo.kenelafia.localhost/`, searches facilities by specialty and city and books a time.
Every demo account is listed in [CONTRIBUTING.md](CONTRIBUTING.md).

The demo answers on this machine only: its edge listens on `127.0.0.1`. Its accounts, its password
and its keys are public, so never put it on a network that others reach. Its patients, facilities
and phone numbers are made up; no demo number can belong to anyone.

`pnpm bootstrap` copies `.env.example` to `.env`: its values are for a local machine only, and
`.env` is never committed. A real deployment reads `.env.prod`, whose every variable
`.env.prod.example` documents and whose secrets are generated, never written by hand.

```bash
pnpm check         # lint, format, typecheck, unit tests — no database needed
pnpm test:server   # the server suites; starts PostgreSQL in Docker
pnpm e2e e2e/demo  # the browser journeys, after `pnpm e2e:install`
```

Everything else — commands, the quality gate, commits and releases — is in
[CONTRIBUTING.md](CONTRIBUTING.md).

## Known limits

- **Not for real patients yet.** See the warning at the top.
- **Medical logic is not validated.** Doses, interactions, alerts and thresholds are implemented
  and listed in [docs/medical-logic-registry.md](docs/medical-logic-registry.md); none is signed
  off by a clinician. The interaction list is home-grown and incomplete: silence does not mean safe.
- **Clinical content and the default catalogs are in French**, with the CFA franc as the default
  currency. The growth-standard tables are not shipped, so growth z-scores are empty.
- **Seated use.** Desktop, laptop and tablet with a keyboard; phones are not a target for the
  clinical app.
- **Platforms.** Development has been tried only on macOS, and CI runs on Linux (GitHub's Ubuntu
  runners). Windows has not been tried. The images are built for `linux/amd64` and `linux/arm64`.
- **Directory map.** The map shows OpenStreetMap tiles only once the operator names the
  installation and a contact in `MAP_TILE_USER_AGENT`, as OpenStreetMap's tile policy asks;
  otherwise its markers sit on an empty background.
- **One API process.** Rate limits are counted in the process; a second replica is refused at boot.
- **Hosting is the operator's.** TLS, the edge, disk encryption, off-site backups and deployment
  are outside this repository ([SECURITY.md](SECURITY.md) lists what the stack expects).
- **Clinical and terminology corpora keep their own terms** ([NOTICE](NOTICE)).
- **No ICD-10 code ships.** Diagnoses carry the project's own codes; an operator who holds the right
  to use ICD-10 adds codes through the coding pack
  ([runbook](docs/runbooks/clinical-content-ceremony.md)). Without one, SNIS morbidity is not
  counted.

## Documentation

| Question                                  | Document                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------ |
| Working rules                             | [AGENTS.md](AGENTS.md)                                                                     |
| How to install, run, test, commit         | [CONTRIBUTING.md](CONTRIBUTING.md)                                                                 |
| How the system is built                   | [ARCHITECTURE.md](ARCHITECTURE.md), [apps/web](apps/web/README.md), [apps/sync-api](apps/sync-api/README.md) |
| How to write tests                        | [docs/testing.md](docs/testing.md)                                                         |
| Security policy and threat model          | [SECURITY.md](SECURITY.md), [docs/threat-model.md](docs/threat-model.md)                  |
| Privacy and compliance drafts             | [docs/compliance/](docs/compliance/)                                                       |
| Medical logic awaiting clinician sign-off | [docs/medical-logic-registry.md](docs/medical-logic-registry.md), [docs/clinical-content-to-validate.md](docs/clinical-content-to-validate.md) |
| FHIR export and read API                  | [docs/fhir/conformance-profile.md](docs/fhir/conformance-profile.md)                      |
| Research data: OMOP, warehouse feed, vocabularies | [docs/data.md](docs/data.md)                                                 |
| What changed in each version              | [CHANGELOG.md](CHANGELOG.md)                                                               |
| Release, key rotation, break-glass review | [docs/runbooks/](docs/runbooks/)                                                           |
| Backup and restore contract               | [infra/scripts/README.md](infra/scripts/README.md)                                         |
| What is left to build                     | GitHub issues                                                                              |

## Production

This repository builds container images (CI publishes them to the GitHub Container Registry when a
maintainer runs the Images workflow) and holds the stack that runs them, `docker-compose.yml`,
whose variables `.env.prod.example` documents. One deployment serves every facility: a facility is
a tenant, chosen at sign-in, never by host name. The stack publishes no port: it joins the host's Traefik edge network and declares its routing as
labels. Installing a host, generating `.env.prod`, deploying and copying backups off site are the
operator's, outside this repository.

## Bugs, questions, vulnerabilities

- A bug or a request: [open an issue](https://github.com/ngsanogo/kenelafia/issues), with synthetic
  data only. Never paste anything about a real patient.
- A question, or what this project does not answer: [SUPPORT.md](SUPPORT.md).
- A security weakness: privately, as [SECURITY.md](SECURITY.md) says. Never in an issue.
- Taking part: [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE) © 2026 Issa Sanogo. Contributions are accepted under the same licence
([CONTRIBUTING.md](CONTRIBUTING.md)).

The MIT License covers this project's own code and documentation. Third-party npm packages keep
their licences, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Clinical and
terminology content (LOINC, UCUM, CVX, the WHO essential-medicines list, the OMOP field
specification and the others) keeps its own terms, described in [NOTICE](NOTICE), and so does the
code of conduct (CC BY 4.0).

## Credits

Built on the open-source projects named in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), among
them React, Vite, Dexie, Leaflet, Hono, PostgreSQL, RustFS, Traefik, Vitest and Playwright. Map
tiles, where the operator turns them on, are © OpenStreetMap contributors. The interoperability
layer follows the HL7® FHIR® standard (R4) and the OHDSI OMOP Common Data Model 5.4.

This material contains content from LOINC (http://loinc.org). LOINC is copyright © Regenstrief
Institute, Inc. and the Logical Observation Identifiers Names and Codes (LOINC) Committee and is
available at no cost under the license at http://loinc.org/license. LOINC® is a registered United
States trademark of Regenstrief Institute, Inc.

**Trademarks.** HL7, FHIR and the FHIR [FLAME DESIGN] are the registered trademarks of Health Level
Seven International and their use does not constitute endorsement by HL7. QR Code is a registered
trademark of DENSO WAVE INCORPORATED. SNOMED CT®, OMOP and OHDSI, DHIS2, PostgreSQL, OpenStreetMap
and the other names in this repository belong to their owners ([NOTICE](NOTICE)). This project is
not affiliated with or endorsed by any of them, nor by the World Health Organization (WHO).
