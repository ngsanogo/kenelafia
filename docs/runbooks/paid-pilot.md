# Paid pilot — operator checklist

What the operator configures before a paying ambulatory pilot, what the code already does,
and what only humans may sign ([AGENTS.md](../../AGENTS.md), "Flag for a qualified human";
[pre-production-gates.md](../compliance/pre-production-gates.md)). This list is for a
**paid pilot without real patient data** (synthetic / training charts only). Putting
real PHI on a deployment still requires every gate in `pre-production-gates.md`. The operator who
runs the pilot answers for it, towards the clinic and in law; no such pilot has been run.

## What the code already does (engineering, not a warranty)

This list says what the code does today, so that the operator knows what not to configure by
hand. It promises nothing to the clinic: what the clinic is promised is the contract's.

- Modules are the contract's: the operator ticks them on the platform console, and a facility
  never turns one on in Settings ([ADR 0011](../adr/0011-a-facility-buys-modules.md)).
- The contract is shown; an unpaid or over-limit facility is never cut off in the middle of a day.
- Creating a site can write its plan, trial or paid-until dates and SMS credit in one transaction;
  converting a lead is one transaction too.
- The getting-started list reads stored facts: priced motives, bookable hours, clinician account,
  SMS enabled with credit > 0; verification `waiting` does not auto-dismiss.
- Public doors: Professionnel → `/professionnels`, Se connecter → `/pro/`; Patient →
  compte / annuaire.
- Named journey « Partage entre établissements » on chart and Mon compte.
- Forced row-level security on every site-keyed table; device + person session on facility routes.

## Operator configures (before handing the clinic the URL)

1. **Support contact** — set `SUPPORT_PHONE`, `SUPPORT_EMAIL`, `SUPPORT_WHATSAPP`,
   `SUPPORT_HOURS` so Aide and `/professionnels` show a reachable person (`/config.js`).
2. **Legal imprint** — set `LEGAL_*` for the deployment's public `/legal` pages; an
   empty field is omitted, never invented.
3. **Offers** — publish active rows in `plans` (console `/platform` → offers): price,
   clinician limit, monthly SMS, optional modules. Demo seeds are not production prices.
4. **SMS driver** — configure the real SMS provider secrets the stack expects; a pilot
   with reminders needs credit granted at site creation (or afterwards) and `sms.enabled`
   on the facility after the administrator turns it on.
5. **Create the pilot site** — console: name, first administrator, **plan**, trial or
   paid-until dates, **SMS credit**, optional modules in the same create (or convert a
   lead). Verify the facility once the deposit is acceptable.
6. **Smoke on the empty site** — sign in as the new administrator: « Pour bien démarrer »
   must list what is still missing; after contact, seed motives+tariffs, weekly hours
   online, a clinician account, SMS with credit, and verification, the list clears only
   when those facts are true — not while verification is merely waiting.

## Residuals the buyer must accept (not cleared by this tree)

Link each residual to the human gate that owns it; do not present any as signed off.

| Residual | Why it stays open | Gate |
| --- | --- | --- |
| Clinical pack `*-draft` / unsigned production trust | No clinician has validated the doses, interactions and thresholds; CDS banners stay draft | Gate A clinical |
| Legal / DPIA / imprint counsel | `/legal` is engineering copy; `LEGAL_*` is operator fill-in | Gate A legal |
| Security review / pen-test | A threat model exists; no security review or penetration test has taken place | Gate A security |
| RustFS on the health-data path | Young 1.x object store; backup both halves together | Security + ops |
| Contract not metered | Unpaid / over-limit is shown, never enforced mid-day | Commercial |
| No national identifier / insurance rails | Geography-neutral product; local schemes are content | Product scope |
| Restore exercised on **this** host | Runbooks exist; each deployment must measure RTO/RPO | Gate B backups |

## After the pilot, before real patients

Stop. Complete [pre-production-gates.md](../compliance/pre-production-gates.md) A–C with
dated human signatures. Engineering green is not a go-live.
