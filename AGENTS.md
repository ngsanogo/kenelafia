# AGENTS.md — working rules

For everyone who works in this repository. Commands are in
[CONTRIBUTING.md](CONTRIBUTING.md), the map of the code in [ARCHITECTURE.md](ARCHITECTURE.md), how
to write tests in [docs/testing.md](docs/testing.md).

## The product

An online-first, offline-resilient **electronic health record** for ambulatory consultation,
geography-neutral (identifier schemes, payment methods and catalogs are data, not a country).

- One hosted app for every facility (SaaS): a single instance, each facility a tenant isolated by
  row-level security. A facility runs the modules its contract names (the chart, the agenda, the
  patient account, prescription, reports, billing, pharmacy, imaging, analytics, research),
  ticked by the platform operator only; a module that is off never breaks the ones that are on.
- The patient books on `/rdv/<siteId>`; one account per person on `/pro/compte`. Care stays in the
  establishment that produced it; another establishment sees it only when the patient grants it.
- Built for weak networks, power cuts and low-end devices: an entry in progress is saved on the workstation before anything else.

Product scope lives in the GitHub issues, not in the repository: what is open is the open issues.
A problem found on the way and not fixed in the same pull request becomes an issue.

## How we work

1. **Simple first.** A developer understands a file in one reading. One way to do each thing.
   Prefer standard tools and plain scripts over home-grown frameworks; delete before abstracting;
   abstract at the third occurrence, not before.
2. **Tests prove behaviour.** Every change ships with tests that fail without it. No external
   network, no real clock or time zone without pinning, no test switched off to get green.
3. **Work through pull requests.** Short-lived branch, small Conventional Commits (commitlint),
   `pnpm check` before pushing, merge when CI is green. Never force-push or rewrite `main`.
4. **Comments explain why, not what.** No document that restates the code or drifts from it;
   delete a document that has stopped being true.
5. **Never fake it.** If something does not work or a test fails, say so.
6. **Decide alone, reversibly.** Pick the simplest option that is easiest to undo; a choice that
   changes a contract (data model, protocol, security strategy, a package's job) gets a decision
   record in [docs/adr/](docs/adr/). A better choice later supersedes it with a new record.
7. **Learn once.** A trap paid for once, or a correction from the owner, becomes one line in
   [docs/lessons.md](docs/lessons.md); read it before starting.

## Done when

- The need is covered end to end, the screen included: refused cases, and the empty, loading and
  error states.
- `pnpm check` passed, and `pnpm test:server` when the server or the schema changed, and the e2e
  folder of a changed journey: run, not assumed.
- Permissions are checked on the server; every new wait on something outside the process is bounded.
- The change was seen working in the running app (`pnpm dev` or `pnpm demo`).
- What documents the change changed in the same commit.

## Hand-off

To the product owner, in French and plain words, in this order: what was done; what was verified
and how; what was not done or not verified, said plainly; the decisions taken; how to test it on
screen.

## Health data — always

- Encryption at rest (workstation and server) and in transit.
- Role-based access, least privilege; a researcher never sees identifying data.
- Immutable audit log of who read or changed which record.
- Multi-tenant isolation by PostgreSQL row-level security, failing closed.
- Missing configuration or secrets refuse to start.
- **No real patient data in development or tests**, no patient data in logs, no secret in code.
- Research exports are pseudonymised (never called anonymous), with consent tracking.

## Flag for a qualified human — do not pause

- **Medical logic** (doses, interactions, alerts, thresholds) must be validated by a health
  professional: implement it, then record it in `docs/medical-logic-registry.md`.
- **Before any real patient data**: security review and legal / data-protection review.
- **Before any production deployment**: a human go-live decision (deploying is outside this repo).

Never present any of these as signed off.

## Language

Everything in the repository is English, except user-facing locale content: the UI bundles in
`packages/i18n` (`fr.ts` is the source language), clinical catalog labels, and the clinician
sign-off forms in `docs/`. Every user-visible string goes through i18n; French is the default UI
language. Hand-offs to the product owner are in French (§ Hand-off).
