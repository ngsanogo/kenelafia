# Kéné Lafia

[![CI](https://github.com/ngsanogo/kenelafia/actions/workflows/ci.yml/badge.svg)](https://github.com/ngsanogo/kenelafia/actions/workflows/ci.yml)
[![Security](https://github.com/ngsanogo/kenelafia/actions/workflows/security.yml/badge.svg)](https://github.com/ngsanogo/kenelafia/actions/workflows/security.yml)

**Kéné Lafia** is an online-first electronic health record for ambulatory consultation. One hosted
instance serves every facility; each workstation is a progressive web app that keeps working through
network cuts and keeps what it saved through a power cut.

<p align="center">
  <img
    src="docs/images/clinic-patients.png"
    alt="Patient list in the clinical app (synthetic demo data)"
    width="960"
  />
</p>

<p align="center"><em>Patient records in the clinical app — synthetic demo data only.</em></p>

> **Not a medical device. Not for real patients.** Published for development and evaluation on
> synthetic data only. No clinical validation, certification, or security / legal review has taken
> place. Provided "as is" under the [MIT License](LICENSE). Before any real patient data, the
> operator must complete the
> [pre-production gates](docs/compliance/pre-production-gates.md).

## What you get

- **Chart and clinic day** — patients, visits, prescriptions, reports; agenda and online booking
  (`/rdv/<siteId>`); optional pharmacy, imaging and billing by contract module.
- **Patient-facing doors** — find a facility, book a slot, and manage visits without opening a chart.
- **One person, several facilities** — a patient account (`/patient`) enters each establishment
  that attached them; care stays where it was produced unless the patient grants a share.
- **Offline-resilient sync** — write on the workstation first (encrypted IndexedDB), then sync to
  the platform PostgreSQL source of truth when the network is up.
- **Geography-neutral** — currency, identifiers and catalogs are data; defaults use the CFA franc
  and a French clinical vocabulary.

Built for seated clinicians on desktop, laptop or tablet with a keyboard — not for phones.

**Current release:** [v0.1.1](https://github.com/ngsanogo/kenelafia/releases/tag/v0.1.1). Interfaces
and the sync protocol can still change in 0.x. Known limits:
[docs/limits.md](docs/limits.md).

## Try it

You need [mise](https://mise.jdx.dev) and Docker (Compose v2). Tried on macOS; CI runs on Linux.

```bash
mise install && pnpm bootstrap
pnpm demo    # http://demo.kenelafia.localhost — password DemoClinic2024!
```

Open `http://demo.kenelafia.localhost/pro/`, sign in as `medecin`, and open a chart. The patient
home is at `http://demo.kenelafia.localhost/`. Every demo account is listed in
[CONTRIBUTING.md](CONTRIBUTING.md).

The demo listens on loopback only; its password and keys are public — never expose it on a shared
network. All demo patients and phone numbers are made up.

For day-to-day coding:

```bash
pnpm dev     # PWA http://localhost:5173 · API http://localhost:3100/api/v1/health
pnpm check   # lint, format, typecheck, unit tests (no database)
```

## How it fits together

```mermaid
flowchart LR
    PWA["Workstation (PWA)<br/>encrypted cache + outbox"]
    API["sync-api + PostgreSQL<br/>source of truth · RLS per facility"]
    FS["RustFS<br/>attachments"]
    PWA -->|"HTTPS when online"| API
    API --> FS
```

Stack overview: React 19, TypeScript, Vite and Dexie on the workstation; Hono and PostgreSQL on the
server; self-hosted RustFS for attachments. Detail: [ARCHITECTURE.md](ARCHITECTURE.md).

## Documentation

| Audience | Start here |
| --- | --- |
| Install, test, commit, release | [CONTRIBUTING.md](CONTRIBUTING.md) |
| System design | [ARCHITECTURE.md](ARCHITECTURE.md), [apps/web](apps/web/README.md), [apps/sync-api](apps/sync-api/README.md) |
| Security and threat model | [SECURITY.md](SECURITY.md), [docs/threat-model.md](docs/threat-model.md) |
| Compliance drafts | [docs/compliance/](docs/compliance/) |
| Medical logic (unsigned) | [docs/medical-logic-registry.md](docs/medical-logic-registry.md) |
| FHIR / research data | [docs/fhir/](docs/fhir/), [docs/data.md](docs/data.md) |
| Ops runbooks | [docs/runbooks/](docs/runbooks/), [infra/scripts](infra/scripts/README.md) |
| Changelog | [CHANGELOG.md](CHANGELOG.md) |

Working rules for people and agents in this repository: [AGENTS.md](AGENTS.md).

## Production images

CI can publish container images to the GitHub Container Registry. The stack is `docker-compose.yml`;
every variable is documented in `.env.prod.example`. One deployment serves every facility (tenant
chosen at sign-in). Host install, TLS, `.env.prod` generation and off-site backups are the
operator's job, outside this repository — see [SECURITY.md](SECURITY.md).

## Bugs, questions, vulnerabilities

- Bug or request: [open an issue](https://github.com/ngsanogo/kenelafia/issues) (synthetic data only).
- Questions and what this project does not answer: [SUPPORT.md](SUPPORT.md).
- Security weakness: privately, as [SECURITY.md](SECURITY.md) says — never in an issue.
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE) © 2026 Issa Sanogo. Contributions under the same licence
([CONTRIBUTING.md](CONTRIBUTING.md)).

Third-party npm licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Clinical and terminology
corpora keep their own terms ([NOTICE](NOTICE)). Trademarks (HL7® FHIR®, LOINC®, OMOP, and others)
belong to their owners; this project is not affiliated with or endorsed by them or by WHO. See
[NOTICE](NOTICE) for the full attribution text.
