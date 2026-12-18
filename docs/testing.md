# How we test here

> How the suites run, which kind of test lives where, and how to write one that can fail. Audience:
> engineers. The product owner: §5, §8 and §9.

---

## 0. Running the suites

Three scripts cover the unit and integration tests; `pnpm test:server` starts PostgreSQL itself
(`db:up`).

| Machine script | Covers | Needs PostgreSQL |
| --- | --- | --- |
| `pnpm test` | every workspace **except** `sync-api` (non-demo suites) | no |
| `pnpm test:demo` | web demo seed suites (AES-GCM heavy) | no |
| `pnpm test:server` | `sync-api` only | yes |

The exclusion in `pnpm test` is deliberate: a hand-written list of packages leaves a new workspace
covered by no gate, and a suite that never runs is indistinguishable from one that passes.

One workspace: `pnpm exec turbo run test --filter=@kenelafia/api-contract`. One file:
`pnpm --filter @kenelafia/web exec vitest run src/repo/patients.test.ts` (the workspace `test`
scripts add `--coverage` with whole-package floors, so a subset run through them exits red). Which
script runs where: [CONTRIBUTING.md](../CONTRIBUTING.md#quality-gate).

### What every suite runs under

- **A random order.** Vitest shuffles files and tests (`sequence.shuffle`) and prints
  `Running tests with seed "<n>"`; `--sequence.seed=<n>` replays it. The node:test suites run with
  `--test-randomize` and print `Randomized test order seed: <n>`; `--test-random-seed=<n>` replays
  it. A test that passes only after another one is broken. Playwright journeys keep their order.
- **No external network.** `packages/config/vitest/guards.js` refuses `fetch` and DNS for any host
  that is not this machine; it is the first setup file of every Vitest suite and is `--import`ed by
  `pnpm test:scripts`. Playwright's `failOnExternalRequest` fixture (`apps/web/e2e/fixtures.ts`) does
  the same in the browser. A suite that fakes a remote service injects its own `fetch`.
- **Warnings are errors.** The same file throws on any Node warning except a named, explained list.
- **A real PostgreSQL, one database per test file.** `apps/sync-api/vitest.globalSetup.ts` migrates
  a template database once with the product's own `runMigrations`; `vitest.setup.ts` clones it for
  each file with the production role's privileges and drops it afterwards. Files therefore run in
  parallel and in any order, and no other checkout can reach them.
- **A pinned clock and zone when the date matters.** `vi.useFakeTimers({ toFake: ['Date'] })` for
  "now", `inTimeZone(zone)` (`apps/web/src/test/timeZone.ts`) or `vi.stubEnv('TZ', …)` for the zone.
  A test that reads the real clock must pass at every hour of every day, including a weekend.
- **Synthetic data, built in the test.** Each file builds what it needs with small functions that
  return a valid object and take overrides (`seedSignedInSite`, `newPractice`, `facilityAccount`).
  A helper moves to a shared module at its third copy, not before. No real patient data, ever.

---

## 1. The defect is in the oracle

A test = **situation** + **action** + **oracle**. Hollow oracles stay **green** with no signal.

---

## 2. Oracle rules (non-negotiable)

### 2.1 Expected value comes from OUTSIDE the code under test

Three legitimate sources:

1. **Hand-calculated value** — `expect(gestationalAgeWeeks(ddr)).toBe(14)` from a calendar.
2. **Business invariant** — "after merge, exactly one live record remains".
3. **Round trip** — `create(x)` then `get(id)` returns `x`.

❌ Never call the code under test to produce the expected value.

### 2.2 Assert the COMPLETE observable state

```ts
// ❌ Route returns 200 and writes nothing — passes.
expect(res.status).toBe(200)

// ✅ Response + body + database state.
expect(res.status).toBe(403)
expect(rows[0].role).toBe('Physician') // unchanged
```

### 2.3 A NEGATIVE assertion requires a witness

Fixed-duration wait makes "nothing written" indistinguishable from "not yet".

```ts
// ❌ Passes if write takes 25 ms.
reportEvent('module.opened', {...}); await sleep(20)
expect(await readRecentFailures(db)).toHaveLength(0)

// ✅ Witness emitted after — pipe demonstrably drained.
reportEvent('sync.push_failed', {...})
const recent = await waitForFailures(1)
expect(recent.map((r) => r.code)).toEqual(['sync.push_failed'])
```

And a negative needs its positive twin: "the colleague's appointment does not block the slot" is
proven only next to "this physician's appointment does".

### 2.4 A guard that finds nothing must fail

```ts
expect(files.length, 'sweep found nothing — it is not looking where it thinks')
  .toBeGreaterThan(100)
```

### 2.5 Seen red, otherwise it is decoration

Temporarily sabotage the production line the test guards; verify red; restore. Name the sabotage in
the commit. A test written for a defect is first seen red against the defect itself.

### 2.6 Resource budget ≠ oracle

Raising timeout for slow seeding ≠ weakening an assertion. Shortening wait before negative
assertion destroys the oracle.

*(The Vitest budgets are `testTimeout` and `hookTimeout`, in `packages/config/vitest/node.js` for
the node workspaces and in `apps/web/vite.config.ts` for the web app.)*

### 2.7 Mock only what is not the product

A boundary may be replaced — the network, the clock, a remote service, a browser API the test
environment lacks. The product's own modules are not: a test that mocks the repository under the
screen proves the screen calls a mock. Assert on the result the product produces (a row, a
response, a rendered text), not on which internal function was called.

---

## 3. Derive a situation table (before coding)

Four questions → table → validate → code:

1. **INPUTS** — equivalence classes + boundaries.
2. **PRIOR STATES** that change behavior.
3. **FAILURES** — dependency down, concurrent calls, power loss mid-write.
4. **INVARIANTS** — true in all cases.

> Never deduce correct behavior by reading the code. Clinical ambiguity → ask a health professional (§5).

When the inputs form a space rather than a list (a day, opening hours, busy intervals, a clock), a
**property test** states the invariant once and lets fast-check search the space, boundaries
included: `packages/api-contract/src/bookingSlots.property.test.ts` is the model.

When the space is a schedule (who writes, who syncs, which request is lost, whose clock is off), a
**simulation** draws it from a seed and checks the end state against a record kept beside the code
under test: `apps/web/src/sync/syncSimulation.test.ts`. A failure names its seed, and `-t "seed
<n>:"` replays it. `KENELAFIA_SYNC_SIM_RUNS=5000` draws more seeds than the 100 every run checks.

---

## 4. Assertions that notice a change

Coverage measures that code was executed, not that a bug would be caught. For security, sync and
money logic, check by hand that the suite notices a bug: one sabotage per behaviour (flip a
comparison, drop a branch), run the suite, see it red, revert.

A test that notices a change still says nothing about whether the rule it guards is clinically
correct.

---

## 5. ⛔ What a test cannot validate

Pinning ≠ validating. Clinical thresholds (140/160 mmHg, Hb < 11) protect against silent drift —
**no health professional has validated them**. Same for the diagnosis lists, and for the ICD-10 codes
an operator attaches through the coding pack: the shape check proves no code fits its label.

---

## 6. Architectural sweeps (model to copy)

| Sweep | What it refuses |
| --- | --- |
| `sync-api/src/tenancy/tenantIsolation.test.ts` | `site_id` table without RLS |
| `sync-api/src/auth/routePermissions.test.ts` | a route whose access nobody wrote down |
| `web/src/repo/sealedByDefault.test.ts` | suite writing in clear |
| `web/src/test/sweeps/errorNameSweep.test.ts` | computed `this.name` (telemetry leak) |
| `web/src/test/sweeps/e2eCoverage.test.ts` | orphan E2E spec · spec that escapes the CSP fixture |
| `web/src/test/sweeps/reactAriaCspHashes.test.tsx` | CSP hash that no longer matches the style react-aria injects |
| `web/src/demo/bundleBoundary.test.ts` | demo fixtures in entry chunk |

**Exemplary**: `payloadCrypto.test.ts`, `toWireChange.test.ts`, `noPhi.test.ts`.
Read `sync-api/src/test/support.ts`: why an integration suite without its database must fail, not
pass empty.

---

## 7. Which kind of test lives where

| Kind | What it proves | Where |
| --- | --- | --- |
| Unit | a rule or a calculation, no browser, no database | `packages/*`, pure modules of the apps |
| Property | an invariant over a whole input space | `*.property.test.ts` (fast-check) |
| Integration, server | a use case from the HTTP route to PostgreSQL | `apps/sync-api/src/**/*.test.ts` |
| Integration, workstation | a repository against IndexedDB, under a real key | `apps/web/src/repo/*.test.ts` |
| Concurrency | two requests at the same moment | `booking/booking.concurrency.test.ts` |
| Simulation | several workstations converge whatever the schedule, cuts and clocks | `sync/syncSimulation.test.ts` |
| Access | every route × every role; every route from another facility | `auth/routePermissions.test.ts`, `tenancy/` |
| Migrations | once only, under concurrency, refusals, a failed migration leaves nothing | `db/db.test.ts` |
| Component | a screen, rendered in jsdom | `apps/web/src/**/*.test.tsx` |
| End-to-end | a journey through the browser, on a preview and on the built images | `apps/web/e2e/` |
| Accessibility | WCAG 2.2 A/AA on every screen, both themes, contrast included | `e2e/demo/a11y-smoke.spec.ts`; the bricks in `primitives.a11y.test.tsx` |
| Restore | backup, loss and documented restore of the built stack; a workstation sends back what the restore lost | `scripts/restore-drill.sh` |
| Static sweep | a rule over the source tree (§6) | named `*Sweep*` or under `test/sweeps/` |

Choose the layer by the object under test: a rule is a unit test, the database is an integration
test, a screen is a component test (milliseconds, not minutes). End-to-end is for full journeys.

What no command covers: load and endurance on a deployed stack, browsers other than Chromium,
usability, acceptance before a go-live, and the legal accessibility audit.

---

## 8. A bug found by a test

1. Keep the test that shows it, seen red against the bug.
2. Fix it in the same commit when the fix is yours to make.
3. When the fix needs a decision you cannot take, keep the test as a **strict expected failure** —
   `it.fails('… (#<issue>)', …)` is green while the bug is there and turns red the
   day someone fixes it, which forces the marker off — and open an issue for it.

A bug is never silenced by loosening the assertion that found it.

---

## 9. Before landing: checklist

- [ ] Each new test was seen red against a sabotage of the line it guards, named in the commit.
- [ ] The expected value comes from outside the code; the whole observable state is asserted; a
      negative assertion has a witness and a positive twin.
- [ ] No sleep, no implicit clock or time zone, no network, no state shared with another test: the
      file passes in any order (run it twice).
- [ ] One behaviour per test, named by what the product does, readable without the code.
- [ ] Mocks only at a boundary (§2.7).
- [ ] No threshold lowered, no test skipped, no assertion weakened to get green.
- [ ] `pnpm check` green locally; CI green on the pull request.
