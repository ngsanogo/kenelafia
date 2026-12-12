/**
 * Partogram intrapartum flowsheet — modelled as repeated `Observation` rows (FHIR / OMOP compatible),
 * not a bespoke entity on `Delivery`.
 *
 * §7 — NO ACTION LINE, NO ALERT LINE, NO THRESHOLD here; WHO alert/action lines are clinical
 * decision rules, not unvalidated software advice. LOINC omitted until a safe mapping exists — a
 * guessed code merges unrelated series downstream.
 */
import type { ConceptDef, ValueSetDef } from './types'

const SECTION = 'Partogramme'

export const PARTOGRAM_CONCEPTS: ConceptDef[] = [
  {
    code: 'dilatation-cervicale',
    frLabel: 'Dilatation cervicale',
    frLabelShort: 'Dilatation',
    valueType: 'integer',
    section: SECTION,
    unit: 'cm',
    unitCode: 'cm',
    source: 'Partogramme OMS — graduation 0 à 10 cm',
  },
  {
    code: 'descente-presentation',
    frLabel: 'Descente de la présentation (cinquièmes au-dessus du détroit supérieur)',
    frLabelShort: 'Descente',
    valueType: 'integer',
    section: SECTION,
    unit: '/5',
    unitCode: '{score}',
    source: 'Partogramme OMS — 5/5 = tête entièrement au-dessus, 0/5 = engagée',
  },
  {
    code: 'contractions-frequence',
    frLabel: 'Contractions par 10 minutes',
    frLabelShort: 'CU/10 min',
    valueType: 'integer',
    section: SECTION,
    unit: '/10 min',
    unitCode: '{count}',
  },
  {
    code: 'contractions-duree',
    frLabel: 'Durée des contractions',
    frLabelShort: 'Durée CU',
    valueType: 'integer',
    section: SECTION,
    unit: 's',
    unitCode: 's',
  },
  {
    code: 'rythme-cardiaque-foetal',
    frLabel: 'Rythme cardiaque fœtal',
    frLabelShort: 'RCF',
    valueType: 'integer',
    section: SECTION,
    unit: 'bpm',
    unitCode: '/min',
    source: 'Surveillance intrapartum — distinct de « bruits du cœur fœtal » (CPN, présence/absence)',
  },
  {
    code: 'liquide-amniotique',
    frLabel: 'Liquide amniotique',
    frLabelShort: 'LA',
    valueType: 'code',
    answerSet: 'VS_LIQUIDE_AMNIOTIQUE',
    section: SECTION,
  },
  {
    code: 'moulage-cranien',
    frLabel: 'Modelage crânien',
    frLabelShort: 'Modelage',
    valueType: 'code',
    answerSet: 'VS_MOULAGE_CRANIEN',
    section: SECTION,
  },
  {
    code: 'ocytocine-debit',
    frLabel: 'Ocytocine — débit',
    frLabelShort: 'Ocytocine',
    valueType: 'integer',
    section: SECTION,
    unit: 'mUI/min',
    unitCode: '[IU]/min',
    source: 'Consigné tel qu’administré — aucune posologie suggérée par l’application (§7)',
  },
]

export const PARTOGRAM_VALUE_SETS: ValueSetDef[] = [
  {
    id: 'VS_LIQUIDE_AMNIOTIQUE',
    frLabel: 'Liquide amniotique',
    answers: [
      { code: 'MEMBRANES_INTACTES', frLabel: 'Membranes intactes' },
      { code: 'CLAIR', frLabel: 'Clair' },
      { code: 'MECONIAL', frLabel: 'Méconial' },
      { code: 'SANGLANT', frLabel: 'Sanglant' },
      { code: 'ABSENT', frLabel: 'Absent (sec)' },
    ],
  },
  {
    id: 'VS_MOULAGE_CRANIEN',
    frLabel: 'Modelage crânien',
    answers: [
      { code: 'AUCUN', frLabel: 'Aucun (os séparés)' },
      { code: 'PLUS_1', frLabel: '+ (os affrontés)' },
      { code: 'PLUS_2', frLabel: '++ (chevauchement réductible)' },
      { code: 'PLUS_3', frLabel: '+++ (chevauchement irréductible)' },
    ],
  },
]

/**
 * The ends of each scale, as the paper partogram prints them: outside them there is nothing to mark.
 * Not thresholds. A count, a duration and a rate start at zero and have no written end.
 */
const PARTOGRAM_SCALES: Record<string, { min: number; max: number }> = {
  'dilatation-cervicale': { min: 0, max: 10 },
  'descente-presentation': { min: 0, max: 5 },
}

export function partogramScale(conceptCode: string): { min: number; max?: number } {
  return PARTOGRAM_SCALES[conceptCode] ?? { min: 0 }
}

export const PARTOGRAM_CONCEPT_CODES: readonly string[] = PARTOGRAM_CONCEPTS.map((c) => c.code)
