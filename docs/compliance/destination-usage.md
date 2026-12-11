# Intended use by module

> **Status: unsigned draft.** Written by the project's maintainer as engineering preparation. It is
> not legal advice, has not been reviewed by counsel or a data-protection officer, and does not state
> that any law is met. The operator of a deployment redoes it with its own advisers before any real
> patient data.

This page describes what each module does and what it must not be presented as. It is not a
manufacturer's statement of intended purpose, not a regulatory filing and not a classification: the
project has qualified this software under no medical-device regulation, in any country. The project
publishes the code for development and evaluation on synthetic data, not for use on real patients.
The operator of a deployment writes its own statement of intended use and settles, with counsel and a
clinician, whether what it puts into service is a medical device, before any claim that it is or is
not one. One section per id of `MODULE_IDS` (`packages/api-contract/src/modules.ts`).

## The product

An electronic health record and practice system for ambulatory consultation facilities. It helps
licensed professionals and facility staff to identify patients and keep their record; schedule and
book visits; record encounters and clinical documents; prescribe with advisory checks; bill care
(cash, mobile money, local insurance); produce operational and statutory reports and, when entitled,
pseudonymised research exports.

**Clinical decision support is advisory and unvalidated.** Threshold alerts, dose and weight checks,
allergy, pregnancy and interaction warnings, growth and obstetric screens are software behaviour
built on draft content that no health professional has validated. They warn or ask for a written
reason; they do not decide, withhold or administer treatment, and an absent warning says nothing
about safety. The licensed clinician remains responsible for every clinical decision.

**Not intended for:** autonomous diagnosis or treatment; closed-loop drug delivery; life-support
control; consumer self-diagnosis; national teletransmission or certification rails, unless a market
programme adds them.

## Working labels (not a classification)

| Label | Meaning |
|---|---|
| Admin / EHR | Records, schedules, displays or bills care. Whether that falls outside the medical-device definition is decided per jurisdiction, by the operator's advisers |
| Advisory CDS | Computes or highlights information that may influence a clinical decision, leaving the decision to the clinician. May qualify as a medical device (EU MDR Rule 11, US SaMD): the operator's advisers classify |

The labels sort the code for that discussion. None of this is a CE mark, a 510(k), a registration or
any authority's position, and no such step has been taken for this software.

## Decision-support surfaces (cross-cutting)

They ride the clinical screens of several modules and drive medical-device risk more than any module
does.

| Surface | Code | Behaviour | Working label |
|---|---|---|---|
| Threshold and composite alerts, risk suggestion (`suggestRiskLevel`) | `apps/web/src/clinical/alerts.ts`, `ClinicalAlertBanner` | Banner warnings from the signed clinical pack; a draft caption while the pack is unapproved | Advisory CDS |
| Vital and growth alerts | `apps/web/src/clinical/vitalAlerts.ts`, growth helpers | Age-aware warnings | Advisory CDS |
| Prescription safety: allergy, dose/weight/age, pregnancy, interactions | `packages/domain/src/prescriptionSafety.ts`, `packages/domain/src/reference/drugInteractions.ts`, `apps/web/src/clinical/doseSchedule.ts` | Warns; never doses automatically; the prescriber may override | Advisory CDS, high classification attention |
| Plausibility | `apps/web/src/clinical/plausibility.ts` | Data-entry sanity checks | Admin / EHR unless counsel says otherwise |

None of it has been validated by a clinician (`docs/clinical-content-to-validate.md`). **Rule:** a new
calculation or alert that orients a clinical decision is added to this table in the same change,
flagged for clinical validation, and keeps the warn-only contract.

## Modules

### `patients`

| | |
|---|---|
| **Intended use** | Create and maintain the patient identity and clinical chart: encounters, observations, conditions, allergies, immunisations, pregnancies and deliveries, consents, forms, certificates. |
| **Not intended** | Autonomous diagnosis; access to another establishment's chart without the patient's grant. |
| **Working label** | Admin / EHR for storage and display; embedded decision support is Advisory CDS. |
| **Care perimeter** | Within one establishment, staff with clinical or patient read see the facility's patients: shared practice charts, not a personal caseload. |

### `agenda`

| | |
|---|---|
| **Intended use** | Book, reschedule and cancel visits; recurring series; a staff follow-up worklist; public patient booking on `/rdv/<siteId>`. |
| **Not intended** | Triage that replaces a clinician; planning life-critical capacity. |
| **Working label** | Admin / EHR. |

### `reports`

| | |
|---|---|
| **Intended use** | Draft, sign, co-sign and amend clinical reports, and referral and counter-referral letters, tied to the chart. Signing records the signatory, the time and a SHA-256 digest of the content; it is not a certificate-based signature, and what legal value it has is the operator's to establish. A letter freezes the chart's allergies, current treatments and active problems as they stand at signature. |
| **Not intended** | Binding certificates outside the clinician's professional responsibility. |
| **Working label** | Admin / EHR (document management). The signer answers for the content. |

### `prescription`

| | |
|---|---|
| **Intended use** | Structured prescribing in the facility's workflow, with advisory safety checks. |
| **Not intended** | National e-prescription rails; closed-loop dispensing; automated choice of treatment. |
| **Working label** | Recording the prescription is Admin / EHR; the safety checks are Advisory CDS. Catalogues and thresholds need clinician validation before clinical reliability is claimed. |

### `billing`

| | |
|---|---|
| **Intended use** | Cash desk, mobile-money and insurance references, invoices, receipts, daily closing, coverage statements. |
| **Not intended** | Card payment processing; binding insurer adjudication; payroll. |
| **Working label** | Admin / EHR. |

### `pharmacy`

| | |
|---|---|
| **Intended use** | Stock, dispensing and the medication circuit, for facilities the operator entitles. |
| **Not intended** | Automated dispensing cabinets; compounding robots. |
| **Working label** | Admin / EHR; its use of the prescription checks stays Advisory CDS. |

### `imaging`

| | |
|---|---|
| **Intended use** | Imaging requests, clinical photos and signed reports, for facilities the operator entitles. A report signed by someone else waits in its prescriber's results to read until a clinician marks it read; a report signed again is unread again. |
| **Not intended** | A PACS/DICOM diagnostic workstation; image diagnosis by software. |
| **Working label** | Admin / EHR. |

### `analytics`

| | |
|---|---|
| **Intended use** | Aggregated operational indicators and an offline statutory file export (DHIS2-shaped data values), for facilities the operator entitles. |
| **Not intended** | An individual clinical decision taken from a dashboard tile; a live push that bypasses consent gates. |
| **Working label** | Admin / EHR (reporting). |

### `research`

| | |
|---|---|
| **Intended use** | Per-study research consent, cohort tools, pseudonymised and OMOP exports for research warehouses under a protocol or ethics reference, for facilities the operator entitles. |
| **Not intended** | Identifying research extracts; unsupervised re-identification; promoting health products; insurance exclusion or premium adjustment; using the identified warehouse feed as a research dataset. |
| **Working label** | Admin / EHR (secondary use). Legal basis and retention: `TODO (legal)` per country. Controls: [`dpia.md`](dpia.md#5-the-research-path). |
