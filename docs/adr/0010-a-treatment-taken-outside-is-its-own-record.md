# 0010. A treatment taken outside our prescriptions is its own record

- Date: 2026-12-11
- Status: Accepted

## Context

The duplicate and interaction checks, and the reconciliation shown while a prescription is written,
compare a draft with the patient's active treatments. Until now, those were only the lines of the
facility's own active prescriptions. What the patient takes besides goes unseen: a medicine bought
without a prescription, a traditional remedy, a treatment from another prescriber. In ambulatory
care where self-medication is common, that is often the very treatment a new line duplicates or
interacts with. The chart could only hold it as free text in a visit, which no check reads.

## Decision

A new entity kind, `MedicationStatement` (named after the FHIR resource), records one medicine the
patient reports taking: its source (`self-medication`, `traditional`, `other-prescriber`), its name,
the catalogue code and INN when it was picked from the catalogue, how it is taken and a free detail,
all sealed; `patientId`, `status` and `recordedAt` stay cleartext. Its status is `active`, `stopped`
or `entered-in-error`, and a closed row is kept with who closed it. It is clinical: read under
`clinical:read`, written under `clinical:write`, in the `patients` module, synced, never dispensed,
billed or sealed.

The active ones join the lines the duplicate and interaction checks read, both while the
prescription is typed and when it is issued, and the usual treatments of the reconciliation, where
a treatment prescribed here wins over the same one reported from outside. The summary lists them
under the current treatments, where they are recorded and closed. A referral letter lists them
after the prescribed ones; the patient's FHIR export carries them as `MedicationStatement`.

## Alternatives not taken

- **A prescription with an "external" flag.** A prescription is an order: it is sealed by its
  prescriber, dispensed, billed and counted in stock. Every reader of prescriptions would have had to
  learn to skip it, and the seal would have named as prescriber someone who prescribed nothing.
- **A free-text field on the patient.** No check can read it, and it has no lifecycle: a treatment
  stopped would stay written until someone edits the text.
- **An observation of the visit.** It would tie a long-running treatment to one visit and lose it
  from the active list once that visit is old.

## Consequences

- A workstation pulls by kind and asks only for the kinds it knows: one not yet updated never
  receives these rows and keeps working, without them in its checks until it is updated.
- A medicine typed by name only is listed and exported but recognised by no check; the form says so
  and offers the catalogue first.
- The research extract does not copy this kind: what a patient says they take is not a drug
  exposure the facility can vouch for. To decide if a study needs it.
- The checks that read these rows are draft clinical content (`docs/medical-logic-registry.md`).
