import type { ConceptDef, ValueSetDef } from './types'

/**
 * Obstetric / antenatal diagnoses — the project's own list, each under a stable LOCAL code
 * (`AnswerDef.code`), its identity everywhere. ⚠️ MEDICAL STOP POINT: a DRAFT whose selection and
 * labels are to be VALIDATED BY A CLINICIAN before clinical or research use
 * (`docs/clinical-content-to-validate.md`). No answer carries an ICD-10 code: an operator attaches
 * them through the coding pack (`codingPack.ts`). The structured `diagnostic-obstetrical` coexists
 * with free text — nothing overwritten.
 */

const SOURCE = 'Liste du projet (suivi de grossesse), à valider'

const VS_DIAGNOSTIC_OBSTETRICAL = 'VS_DIAGNOSTIC_OBSTETRICAL'

export const DIAGNOSIS_CONCEPT_CODE = 'diagnostic-obstetrical'

/** Every answer concerns a pregnancy, so none is offered to a patient recorded male. */
const FEMALE = { sex: 'female' } as const

export const DIAGNOSIS_VALUE_SETS: ValueSetDef[] = [
  {
    id: VS_DIAGNOSTIC_OBSTETRICAL,
    frLabel: 'Diagnostics obstétricaux',
    answers: [
      { code: 'GROSSESSE-NORMALE', frLabel: 'Grossesse normale (suivi)', offeredTo: FEMALE },
      { code: 'GROSSESSE-RISQUE', frLabel: 'Grossesse à haut risque (suivi)', offeredTo: FEMALE },
      { code: 'ANEMIE-GROSSESSE', frLabel: 'Anémie au cours de la grossesse', offeredTo: FEMALE },
      { code: 'PREECLAMPSIE', frLabel: 'Pré-éclampsie', offeredTo: FEMALE },
      { code: 'PREECLAMPSIE-SEVERE', frLabel: 'Pré-éclampsie sévère', offeredTo: FEMALE },
      { code: 'ECLAMPSIE', frLabel: 'Éclampsie', offeredTo: FEMALE },
      { code: 'HTA-GESTATIONNELLE', frLabel: 'Hypertension gestationnelle', offeredTo: FEMALE },
      { code: 'HTA-CHRONIQUE', frLabel: 'Hypertension chronique et grossesse', offeredTo: FEMALE },
      { code: 'DIABETE-GESTATIONNEL', frLabel: 'Diabète gestationnel', offeredTo: FEMALE },
      { code: 'PALUDISME-GROSSESSE', frLabel: 'Paludisme au cours de la grossesse', offeredTo: FEMALE },
      { code: 'INFECTION-URINAIRE', frLabel: 'Infection urinaire et grossesse', offeredTo: FEMALE },
      { code: 'VIH-GROSSESSE', frLabel: 'Infection à VIH et grossesse', offeredTo: FEMALE },
      { code: 'SYPHILIS-GROSSESSE', frLabel: 'Syphilis et grossesse', offeredTo: FEMALE },
      { code: 'HEPATITE-GROSSESSE', frLabel: 'Hépatite virale et grossesse', offeredTo: FEMALE },
      { code: 'MENACE-AVORTEMENT', frLabel: 'Menace d’avortement', offeredTo: FEMALE },
      { code: 'AVORTEMENT-SPONTANE', frLabel: 'Avortement spontané', offeredTo: FEMALE },
      { code: 'GEU', frLabel: 'Grossesse extra-utérine', offeredTo: FEMALE },
      { code: 'MAP', frLabel: 'Menace d’accouchement prématuré', offeredTo: FEMALE },
      { code: 'RPM', frLabel: 'Rupture prématurée des membranes', offeredTo: FEMALE },
      { code: 'PLACENTA-PRAEVIA', frLabel: 'Placenta prævia', offeredTo: FEMALE },
      { code: 'HRP', frLabel: 'Hématome rétroplacentaire', offeredTo: FEMALE },
      { code: 'RCIU', frLabel: 'Retard de croissance intra-utérin (suivi)', offeredTo: FEMALE },
      { code: 'GROSSESSE-MULTIPLE', frLabel: 'Grossesse multiple', offeredTo: FEMALE },
      { code: 'PRESENTATION-SIEGE', frLabel: 'Présentation du siège (suivi)', offeredTo: FEMALE },
      {
        code: 'HYPEREMESIS',
        frLabel: 'Vomissements de la grossesse (hyperémèse)',
        offeredTo: FEMALE,
      },
      { code: 'MORT-FOETALE', frLabel: 'Mort fœtale in utero (suivi)', offeredTo: FEMALE },
      { code: 'INCOMPATIBILITE-RHESUS', frLabel: 'Iso-immunisation rhésus (suivi)', offeredTo: FEMALE },
      { code: 'AUTRE', frLabel: 'Autre (préciser en texte libre)', offeredTo: FEMALE },
    ],
  },
]

export const DIAGNOSIS_CONCEPTS: ConceptDef[] = [
  {
    code: DIAGNOSIS_CONCEPT_CODE,
    frLabel: 'Diagnostic obstétrical codé',
    frLabelShort: 'Diag. codé',
    valueType: 'code',
    answerSet: VS_DIAGNOSTIC_OBSTETRICAL,
    section: 'Conclusion',
    isDiagnosis: true,
    source: SOURCE,
  },
]
