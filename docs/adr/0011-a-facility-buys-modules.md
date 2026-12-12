# 0011. A facility buys modules

- Date: 2026-12-11
- Status: Superseded by 0018

## Context

One hosted application serves every facility. A hospital may buy only the clinical record, and a
clinic may buy the appointment book and the patient account. Until now every facility was the
consultation practice: the record, the agenda, the prescription, the reports and the billing were
always on, a stored `false` on one of them was ignored, and public booking and the patient account
were open for everyone.

## Decision

Modules are entitlements on the facility (`packages/api-contract/src/modules.ts`).

- `record` is the clinical chart. `agenda` is the clinician's calendar and the public booking page.
  `portal` is the facility's part in the patient account.
- `patients`, the nominative file, is derived: it is on when the record, the agenda, or the portal
  is on. It is not a box an operator ticks. What the person consented to belongs to the file.
- Prescription, reports, billing, pharmacy, imaging, analytics and research require the record. The
  portal requires the agenda or the record. A stored flag whose dependency is off is off. A set
  with no module in it is refused, for a facility and for an offer.
- A config that says `moduleEntitlements: explicit` runs only the modules ticked. A config that
  does not is the consultation practice (record, agenda, portal, prescription, reports, billing)
  plus its stored options: a facility saved before this decision, and one that enrolled itself,
  keep working with no data migration. The platform console writes `explicit`, and ticks the
  consultation practice to start with.
- The server refuses a write to a kind whose module is off, closes public booking without the
  agenda, keeps a facility without the portal out of the patient account, and serves through the
  clinician FHIR read only the types the facility bought.
- On the workstation, a permission that acts in a module the facility does not run is taken off
  the session (`PERMISSION_MODULE`). Screens ask the session what the person may do, so none
  offers an act the server would park.

## Alternatives not taken

- Separate products per offer. One database, one sync protocol, and one place that enforces
  row-level security is the isolation the product already has; a second binary would fork it.
- Turning every existing facility off until an operator reticks modules, or rewriting every
  stored config in a migration. A config without the marker reads as the consultation practice.
- A module check beside each permission check on the workstation. More than a hundred screens ask
  the session; one of them forgotten would write a record the server never accepts.

## Consequences

Operators compose offers. A facility that bought the agenda and the portal has a patient file to
name the person, and no clinical screen or clinical write. Facility settings still refuse
`moduleFlags` and `moduleEntitlements`: only the platform console writes them.
