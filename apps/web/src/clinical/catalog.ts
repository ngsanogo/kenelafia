import {
  isEligible,
  type Eligibility,
  type EligibilitySubject,
  type ProgramDef,
  type ProgramId,
  type ProgramTransitionRule,
  type ProgramWorkflowDef,
} from '@kenelafia/domain/programs'
import { ADULT_AGE_MIN_YEARS } from './thresholdAge'
import { CPN_FORM } from './cpnForm'
import { MALARIA_FORM } from './malariaForm'
import { VITALS_FORM } from './vitalsForm'
import { GENERAL_FORM } from './generalForm'
import { PEDIATRICS_FORM } from './pediatricsForm'
import { VALUE_SETS } from './cpnContent'
import type { VisitScheduleEntry } from './types'

/**
 * ANC pathway — three orthogonal axes, drawn from the WHO/FANC protocol. `suivi` mirrors
 * `Pregnancy.status`; `risque` and `tpi`/`vat` track facts `Pregnancy.status` cannot carry.
 * `perdue-de-vue` is deliberately NOT terminal: a woman who misses two visits and comes back is the
 * ordinary case in the field, not an exception, and a terminal state would have made her return
 * unrecordable.
 */
const CPN_WORKFLOWS: readonly ProgramWorkflowDef[] = [
  {
    code: 'suivi',
    frLabel: 'Statut de suivi',
    states: [
      { code: 'inscrite', frLabel: 'Inscrite', initial: true },
      { code: 'suivie', frLabel: 'Suivie' },
      { code: 'perdue-de-vue', frLabel: 'Perdue de vue' },
      { code: 'referee', frLabel: 'Référée' },
      { code: 'accouchee', frLabel: 'Accouchée', terminal: true },
      { code: 'grossesse-interrompue', frLabel: 'Grossesse interrompue', terminal: true },
    ],
  },
  {
    code: 'risque',
    frLabel: 'Niveau de risque',
    states: [
      { code: 'bas', frLabel: 'Bas risque', initial: true },
      { code: 'eleve', frLabel: 'Haut risque' },
    ],
  },
  {
    /**
     * TPI-SP ladder, aligned on `VS_TPI_SP_DOSE` (TPISP1…TPISP5) and on the WHO rule that three
     * doses from the second trimester constitute a complete course. A separate `tpi-3` state would
     * duplicate `tpi-complet` — the same clinical fact — and a dashboard would double-count it.
     *
     * `tpi-complet` is NOT terminal even though the course is complete: doses 4 and 5 exist in the
     * value set and are given in practice, and a terminal state would make them unrecordable.
     */
    code: 'tpi',
    frLabel: 'Prophylaxie TPI-SP',
    states: [
      { code: 'tpi-0', frLabel: 'Aucune dose', initial: true },
      { code: 'tpi-1', frLabel: '1 dose' },
      { code: 'tpi-2', frLabel: '2 doses' },
      { code: 'tpi-complet', frLabel: 'Schéma complet (≥ 3 doses)' },
    ],
  },
  {
    /**
     * Tetanus immunisation, aligned on `VS_VAT_DOSE` (VAT1…VAT5). Two doses is the threshold at
     * which the newborn is considered protected against neonatal tetanus, which is why the ladder
     * names it rather than merely counting.
     */
    code: 'vat',
    frLabel: 'Vaccination antitétanique (VAT)',
    states: [
      { code: 'vat-0', frLabel: 'Non vaccinée', initial: true },
      { code: 'vat-1', frLabel: '1 dose' },
      { code: 'vat-protegee', frLabel: 'Protégée (≥ 2 doses)' },
    ],
  },
]

/**
 * Every danger sign of `VS_SIGNES_DANGER` except `AUCUN`, in answer order.
 *
 * Read off the value set rather than listed by hand, so the alert (which fires on any sign) and
 * the risk ladder cannot disagree on what a danger sign is. ⛔ §7.1 — whether each sign justifies
 * high risk on its own is on the clinician sheet.
 */
const CPN_DANGER_SIGNS: readonly string[] = (
  VALUE_SETS.find((v) => v.id === 'VS_SIGNES_DANGER')?.answers ?? []
)
  .map((a) => a.code)
  .filter((code) => code !== 'AUCUN')

/**
 * Who can carry a pregnancy, for offering antenatal care and "open a pregnancy": not a patient
 * recorded male, and between 10 and 55 years. ⛔ §7 — the window is a proposal awaiting a clinician
 * (`docs/clinical-content-to-validate.md` §9).
 */
export const PREGNANCY_ELIGIBILITY: Eligibility = { sex: 'female', minAgeYears: 10, maxAgeYears: 55 }

/** Paediatrics: under 18, the adult floor of `thresholdAge.ts`. ⛔ §7 — same sheet. */
const PAEDIATRIC_ELIGIBILITY: Eligibility = { maxAgeYears: ADULT_AGE_MIN_YEARS - 1 }

/** Embedded catalog — "new program = JSON + entry here". */
export const PROGRAM_CATALOG: readonly ProgramDef[] = [
  {
    id: 'cpn',
    specialty: 'Obstétrique',
    frLabel: 'Consultation prénatale (CPN)',
    frDescription: 'Suivi de grossesse — protocole FANC/OMS.',
    form: CPN_FORM,
    requiresPregnancy: true,
    eligibility: PREGNANCY_ELIGIBILITY,
    defaultEnabled: true,
    workflows: CPN_WORKFLOWS,
    /**
     * CLINICAL CONTENT TO BE VALIDATED (see docs/clinical-content-to-validate.md). The mechanism
     * is engineering; the thresholds below are protocol and must be signed off by a clinician
     * before any real patient. `validateProgramPathways` guarantees only that they refer to
     * concepts, answers, workflows and states that exist — never that they are clinically right.
     */
    transitionRules: [
      // --- Risk: danger signs move it UP only -------------------------------------------------
      // `AUCUN` is deliberately absent: the concept is multi-select, and established risk is
      // de-escalated by a clinician, never by the absence of a tick.
      ...CPN_DANGER_SIGNS.map((sign): ProgramTransitionRule => ({
        trigger: 'coded-answer',
        code: `danger-${sign.toLowerCase()}`,
        whenConcept: 'signes-danger',
        whenValue: sign,
        workflowCode: 'risque',
        toState: 'eleve',
      })),

      // --- TPI-SP ladder ----------------------------------------------------------------------
      // `fromStates` is what makes the ladder monotonic: a 1st dose recorded at a late visit must
      // not drag a woman already on her third dose back down to one.
      {
        trigger: 'coded-answer',
        code: 'tpi-dose-1',
        whenConcept: 'tpi-sp-dose',
        whenValue: 'TPISP1',
        workflowCode: 'tpi',
        toState: 'tpi-1',
        fromStates: ['tpi-0'],
      },
      {
        trigger: 'coded-answer',
        code: 'tpi-dose-2',
        whenConcept: 'tpi-sp-dose',
        whenValue: 'TPISP2',
        workflowCode: 'tpi',
        toState: 'tpi-2',
        fromStates: ['tpi-0', 'tpi-1'],
      },
      // Doses 3, 4 and 5 all mean "complete course" (WHO: >= 3 from the second trimester).
      ...['TPISP3', 'TPISP4', 'TPISP5'].map((dose): ProgramTransitionRule => ({
        trigger: 'coded-answer',
        code: `tpi-${dose.toLowerCase()}`,
        whenConcept: 'tpi-sp-dose',
        whenValue: dose,
        workflowCode: 'tpi',
        toState: 'tpi-complet',
      })),

      // --- VAT ladder -------------------------------------------------------------------------
      {
        trigger: 'coded-answer',
        code: 'vat-dose-1',
        whenConcept: 'vat-dose',
        whenValue: 'VAT1',
        workflowCode: 'vat',
        toState: 'vat-1',
        fromStates: ['vat-0'],
      },
      ...['VAT2', 'VAT3', 'VAT4', 'VAT5'].map((dose): ProgramTransitionRule => ({
        trigger: 'coded-answer',
        code: `vat-${dose.toLowerCase()}`,
        whenConcept: 'vat-dose',
        whenValue: dose,
        workflowCode: 'vat',
        toState: 'vat-protegee',
      })),

      // --- Follow-up axis ---------------------------------------------------------------------
      // A closed visit is what turns "enrolled" into "followed": no answer states it, the
      // consultation itself does.
      {
        trigger: 'visit-completed',
        code: 'suivi-premiere-visite',
        workflowCode: 'suivi',
        toState: 'suivie',
        fromStates: ['inscrite'],
      },
      // Lost to follow-up is defined by NOTHING happening, so it is the one transition no write can
      // ever carry. 60 days ~ two missed monthly contacts on the WHO 8-contact schedule.
      // ⚠️ threshold to be validated.
      {
        trigger: 'inactivity',
        code: 'suivi-perdue-de-vue',
        workflowCode: 'suivi',
        toState: 'perdue-de-vue',
        afterDays: 60,
        fromStates: ['inscrite', 'suivie'],
      },
      // Coming back closes the gap. Without this, a woman who returns stays "lost" forever and the
      // follow-up list lies in the direction that costs a life.
      {
        trigger: 'visit-completed',
        code: 'suivi-retour',
        workflowCode: 'suivi',
        toState: 'suivie',
        fromStates: ['perdue-de-vue'],
      },
    ],
  },
  {
    id: 'vitals',
    specialty: 'Transversal',
    frLabel: 'Constantes vitales',
    frDescription: 'Poids, taille, TA, pouls, température, IMC — toute spécialité.',
    form: VITALS_FORM,
    defaultEnabled: true,
  },
  {
    id: 'general-medicine',
    specialty: 'Médecine générale',
    frLabel: 'Consultation générale',
    frDescription: 'Anamnèse, examen, diagnostic, conduite à tenir.',
    form: GENERAL_FORM,
    defaultEnabled: true,
  },
  {
    id: 'malaria',
    specialty: 'Infectiologie',
    frLabel: 'Paludisme',
    frDescription: 'Dépistage, traitement et prophylaxie.',
    form: MALARIA_FORM,
    defaultEnabled: true,
  },
  {
    id: 'pediatrics',
    specialty: 'Pédiatrie',
    frLabel: 'Consultation pédiatrique',
    frDescription: 'Consultation enfant — croissance, vaccins, constantes.',
    form: PEDIATRICS_FORM,
    eligibility: PAEDIATRIC_ELIGIBILITY,
    defaultEnabled: false,
  },
  {
    id: 'surgery',
    specialty: 'Chirurgie',
    frLabel: 'Consultation chirurgicale',
    frDescription: 'Consultation spécialisée — examen + indication opératoire.',
    form: GENERAL_FORM,
    defaultEnabled: false,
  },
]

const BY_ID = new Map(PROGRAM_CATALOG.map((p) => [p.id, p]))

export function getProgram(id: string): ProgramDef | undefined {
  return BY_ID.get(id as ProgramId)
}

export function enabledPrograms(sitePrograms?: ProgramId[] | null): ProgramDef[] {
  const ids = sitePrograms ?? PROGRAM_CATALOG.filter((p) => p.defaultEnabled).map((p) => p.id)
  return ids.map((id) => getProgram(id)).filter((p): p is ProgramDef => p != null)
}

/** The enabled programmes this patient can be offered today (sex, age — `Eligibility`). */
export function programsOfferedTo(
  programs: readonly ProgramDef[],
  patient: EligibilitySubject,
  at: Date,
): ProgramDef[] {
  return programs.filter((p) => isEligible(p.eligibility, patient, at))
}

export function defaultEnabledProgramIds(): ProgramId[] {
  return PROGRAM_CATALOG.filter((p) => p.defaultEnabled).map((p) => p.id)
}

export function programEncounterCode(program: ProgramDef): string {
  const map: Record<ProgramId, string> = {
    cpn: 'CPN',
    vitals: 'VITALS',
    'general-medicine': 'MG',
    malaria: 'PALU',
    pediatrics: 'PED',
    surgery: 'CHIR',
  }
  return map[program.id] ?? program.id.toUpperCase().replace(/-/g, '_')
}

/**
 * The name a visit of this type carries in the chart, whoever starts it: an antenatal contact by
 * its rank in the facility's schedule (« 2e CPN »), any other visit by its programme
 * (« Consultation générale »).
 */
export function encounterTypeLabel(
  typeCode: string,
  schedule: readonly VisitScheduleEntry[] = [],
): string {
  const contact = schedule.find((v) => v.code === typeCode)
  if (contact) return contact.frLabel
  const program =
    PROGRAM_CATALOG.find((p) => programEncounterCode(p) === typeCode) ??
    (typeCode.startsWith('CPN') ? getProgram('cpn') : undefined)
  return program?.frLabel ?? typeCode
}

/** Derives the program from the recorded encounter type. */
export function programIdFromEncounterType(typeCode: string | undefined): ProgramId {
  if (!typeCode) return 'general-medicine'
  if (typeCode.startsWith('CPN')) return 'cpn'
  if (typeCode === 'PALU') return 'malaria'
  if (typeCode === 'VITALS') return 'vitals'
  if (typeCode === 'MG') return 'general-medicine'
  if (typeCode === 'PED') return 'pediatrics'
  if (typeCode === 'CHIR') return 'surgery'
  return 'general-medicine'
}
