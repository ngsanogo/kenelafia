# Medical logic registry — code present, clinical validation NOT done

Where the medical logic lives in the code, for engineers. The values a
clinician signs are on the French sign-off form,
[`clinical-content-to-validate.md`](clinical-content-to-validate.md), and the input bounds and
alert thresholds on `docs/clinical-thresholds-to-validate.md`.

Everything listed here may be implemented and tested as **software**. None of it may be described
as clinically reliable until a qualified health professional has signed it off.

## Status

| Status | Meaning |
|---|---|
| `draft-pack` | Values live in the signed clinical content pack, whose status is still `draft` (not clinician-approved) |
| `engine-unvalidated` | The rule engine exists in code; its tables or thresholds are provisional |
| `display-only` | Surfaces data; computes no care decision |
| `blocked-§7` | Must not be used as clinical guidance |

## Registry

| Area | Primary code | Status | Notes |
|---|---|---|---|
| ANC pathways, visit windows, form definitions | `apps/web/src/clinical/` + signed pack | `draft-pack` | Sign-off form: `clinical-content-to-validate.md` |
| Reference bands vs clinical thresholds | `apps/web/src/clinical/referenceBands.ts`, form `$fn`, pack thresholds | `draft-pack` | Values await sign-off |
| ANC alert rules and who they apply to | `apps/web/src/clinical/alerts.ts`, `thresholdScope.ts`, `thresholdAge.ts` + signed pack | `draft-pack` | The image that ships does not show them (`VITE_DISABLE_CLINICAL_SAFETY`, ADR 0018). Every rule the engine runs has a signed row (`alerts.test.ts`). A threshold without an age window applies to any known-pregnant patient, adolescents included; otherwise to adults only (question on `clinical-thresholds-to-validate.md` §3). Antenatal blood-pressure and Hb < 11 rows, and the maternal-age factor, apply only in a pregnancy (an open pregnancy record or a visit of one); everyone else gets the general adult blood-pressure rows (140/90 warning, 180/110 critical) — question on the same sheet, §2 |
| Input plausibility bounds (warn, confirm, refuse) | `apps/web/src/clinical/plausibility.ts` | `draft-pack` | Held equal to `clinical-thresholds-to-validate.md` by `signOffSheet.test.ts`; a pack row announcing a range must match its bound (`thresholdIntegrity.ts`) |
| External code mappings (LOINC, CVX, ICHI) and the operator's ICD-10 coding pack | `packages/domain/src/reference/`, `apps/web/src/clinical/` (`codingPack.ts`, `coding-pack.json`) | `draft-pack` | Candidates. A FHIR export carries them only once the signed pack is approved (`docs/fhir/conformance-profile.md`). No ICD-10 code ships: an operator who holds the right to use ICD-10 adds codes through the coding pack, and they leave under the same approval |
| Who a programme or a coded answer is offered to | `packages/domain/src/programs.ts` (`isEligible`), `apps/web/src/clinical/catalog.ts` (`PREGNANCY_ELIGIBILITY`, paediatrics), `answerEligibility.ts` (`offeredTo` on each answer) + signed pack | `draft-pack` | Antenatal care and "open a pregnancy" not offered to a patient recorded male or outside 10–55 years; paediatrics under 18; an answer marked for one sex (40 diagnoses among them) not offered to the other. Unknown sex or age hides nothing (`clinical-content-to-validate.md` §9, question 8) |
| Gestational age, EDD, BMI | `apps/web/src/clinical/obstetric.ts`, form `$fn` | `engine-unvalidated` | Term convention (280 vs 287 days) is an open question on the sign-off form |
| Prescription safety (allergy, dose/weight/age, pregnancy, interactions vs draft and current treatments) | `packages/domain/src/prescriptionSafety.ts` + `packages/domain/src/reference/` | `engine-unvalidated` | The image that ships does not run it (`VITE_DISABLE_CLINICAL_SAFETY`, ADR 0018). Where a build does, the UI warns that the data is draft; current treatments (the other prescriptions whose course has not ended, dispensed or not, and treatments the patient takes outside them, `MedicationStatement`) included for duplicate/interaction only, recognised only when picked from the catalogue or carrying an INN. The course of a prescription dispensed in full is its longest duration, else the units handed over ÷ the structured dose; with neither, it is not counted as current (`isTreatmentOngoing`). Daily dose: the structured dose the prescriber typed (amount per take × takes a day, in units of the form or in mg; the most takes a day on an as-needed line), else quantity ÷ duration; a dose in mL is not counted (`dose-unverifiable`) |
| Drug, vaccine and allergen catalogues | `packages/domain/src/reference/` | `engine-unvalidated` | Labels are in the clinical working language; do not translate them without sign-off |
| Immunisation due / late and catch-up limits | `packages/domain/src/immunization.ts`, `reference/vaccineCatalog.ts` (`maxAgeDays`) + signed pack | `draft-pack` | Past a line's catch-up limit (birth doses 14 days, rotavirus 24 months, others 60 months) the dose is neither due nor late; limits await sign-off (`clinical-content-to-validate.md` §12) |
| Diagnosis lists (primary care, obstetric) | `apps/web/src/clinical/diagnosisCatalogGeneral.ts`, `diagnosisContent.ts` | `draft-pack` | The project's own lists under local codes, grouped for the picker; selection, labels, groups and sex reservations await sign-off (`clinical-content-to-validate.md` §9, §10). No ICD-10 code ships |
| Growth curves | `packages/domain/src/growth.ts` | `blocked-§7` | No reference table ships, so no z-score and no malnutrition label; entered measurements still chart. A clinician must accept that absence before care use |
| Partogram concepts | `apps/web/src/clinical/partogramContent.ts` + `apps/web/src/ui/delivery/PartogramPanel.tsx` | `draft-pack` | UI records only; no WHO alert/action line (§7). Dilation and descent are refused outside their printed scale |
| SNIS / DHIS2 indicator mappings | `apps/web/src/reports/snis.ts` | `engine-unvalidated` | Aggregates only; screenings, anaemia and referrals are counted for the women seen in the period, on what was measured or decided in it; mappings to be validated by a supervisor |
| OMOP / FHIR projection | `apps/web/src/omop/`, `apps/web/src/fhir/` | `display-only` | Coding coverage is a metric, not clinical truth |

## When you change a row above

1. Preserve behaviour; a refactor that changes no value is fine.
2. Do not harden copy, defaults or UI so that they imply clinical approval.
3. Do not remove the draft / §7 warnings.
4. A change to a medical number goes through the sign-off form and a re-signed pack
   (`pnpm content:sign`); content trust is checked at start-up by
   `apps/web/src/clinical/contentTrust.ts`.

The production §7 checklist is in [`pre-production-gates.md`](compliance/pre-production-gates.md).
