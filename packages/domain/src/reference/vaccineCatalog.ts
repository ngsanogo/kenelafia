/**
 * Vaccine catalogue + immunisation schedule — the code master behind the `Immunization` entity.
 *
 * Two separate lists, because they change for different reasons and at different rates: a vaccine
 * is a product, recorded once given and never reinterpreted; a schedule is a national policy, which
 * a ministry revises and which differs from one country to the next. A dose on record names a
 * vaccine, never a schedule, so a new calendar changes what is due without touching what was given.
 *
 * ⛔ §7 — DRAFT CLINICAL CONTENT, NOT VALIDATED. This schedule follows the WHO EPI pattern common to
 * West Africa, but **every country adjusts it** and a due date computed from an unvalidated calendar
 * must never be presented to a clinician as authoritative. What is safe here is the
 * STRUCTURE — recording which dose was given, when, and from which lot. What needs a qualified
 * health professional, per deployment, is the calendar itself.
 *
 * Source language = French, as clinical catalogue content.
 */
import type { MedicationRoute } from '../entities'

/** Who a schedule line applies to. Age-based rules are meaningless for the maternal series. */
export type ImmunizationTarget = 'child' | 'pregnancy' | 'adult'

export interface VaccineCatalogEntry {
  /** Stable internal code — the value frozen onto an `Immunization` record. Never renumbered. */
  code: string
  /** French label (frozen onto the record at administration time). */
  label: string
  /** What the vaccine protects against, for display and grouping. */
  protectsAgainst: string
  /** Doses in the standard primary series. Absent = not a fixed series (boosters, campaigns). */
  seriesDoses?: number
  route?: MedicationRoute
  target: ImmunizationTarget
  /**
   * CVX code (vaccines administered). Source: CDC; the code set is otherwise available on the
   * agency's website at no charge, and its use here implies no endorsement (NOTICE). CANDIDATE — §7.
   * Frozen onto OMOP `drug_source_value` / FHIR `Immunization.vaccineCode` as a parallel coding,
   * never as identity.
   */
  cvx?: string
}

export const VACCINE_CATALOG: readonly VaccineCatalogEntry[] = [
  {
    code: 'VAC-BCG',
    label: 'BCG',
    protectsAgainst: 'Tuberculose',
    seriesDoses: 1,
    route: 'intradermal',
    target: 'child',
    cvx: '19',
  },
  {
    code: 'VAC-HEPB-NAISS',
    label: 'Hépatite B (dose de naissance)',
    protectsAgainst: 'Hépatite B',
    seriesDoses: 1,
    route: 'im',
    target: 'child',
    cvx: '08',
  },
  {
    code: 'VAC-VPO',
    label: 'Vaccin polio oral (VPO)',
    protectsAgainst: 'Poliomyélite',
    seriesDoses: 4,
    route: 'oral',
    target: 'child',
    cvx: '02',
  },
  {
    code: 'VAC-VPI',
    label: 'Vaccin polio inactivé (VPI)',
    protectsAgainst: 'Poliomyélite',
    seriesDoses: 1,
    route: 'im',
    target: 'child',
    cvx: '10',
  },
  {
    code: 'VAC-PENTA',
    label: 'Pentavalent (DTC-HepB-Hib)',
    protectsAgainst: 'Diphtérie, tétanos, coqueluche, hépatite B, Haemophilus influenzae b',
    seriesDoses: 3,
    route: 'im',
    target: 'child',
    cvx: '102',
  },
  {
    code: 'VAC-PNEUMO',
    label: 'Pneumocoque conjugué',
    protectsAgainst: 'Infections à pneumocoque',
    seriesDoses: 3,
    route: 'im',
    target: 'child',
    cvx: '133',
  },
  {
    code: 'VAC-ROTA',
    label: 'Rotavirus',
    protectsAgainst: 'Diarrhées à rotavirus',
    seriesDoses: 2,
    route: 'oral',
    target: 'child',
    cvx: '116',
  },
  {
    code: 'VAC-RR',
    label: 'Rougeole-Rubéole (RR)',
    protectsAgainst: 'Rougeole, rubéole',
    seriesDoses: 2,
    route: 'sc',
    target: 'child',
    cvx: '04',
  },
  {
    code: 'VAC-ROR',
    label: 'Rougeole-Oreillons-Rubéole (ROR)',
    protectsAgainst: 'Rougeole, oreillons, rubéole',
    seriesDoses: 2,
    route: 'sc',
    target: 'child',
    cvx: '03',
  },
  {
    code: 'VAC-FIEVRE-JAUNE',
    label: 'Fièvre jaune',
    protectsAgainst: 'Fièvre jaune',
    seriesDoses: 1,
    route: 'sc',
    target: 'child',
    cvx: '37',
  },
  {
    code: 'VAC-MENA',
    label: 'Méningocoque A',
    protectsAgainst: 'Méningite à méningocoque A',
    seriesDoses: 1,
    route: 'im',
    target: 'child',
    cvx: '108',
  },
  {
    code: 'VAC-MENACWY',
    label: 'Méningocoque ACWY',
    protectsAgainst: 'Méningite à méningocoque A, C, W, Y',
    seriesDoses: 1,
    route: 'im',
    target: 'adult',
    cvx: '114',
  },
  {
    code: 'VAC-VAT',
    label: 'Vaccin antitétanique (VAT)',
    protectsAgainst: 'Tétanos maternel et néonatal',
    seriesDoses: 5,
    route: 'im',
    target: 'pregnancy',
    cvx: '113',
  },
  {
    code: 'VAC-TDAP',
    label: 'dTca (diphtérie-tétanos-coqueluche acellulaire)',
    protectsAgainst: 'Diphtérie, tétanos, coqueluche',
    seriesDoses: 1,
    route: 'im',
    target: 'adult',
    cvx: '115',
  },
  {
    code: 'VAC-HPV',
    label: 'Papillomavirus (HPV)',
    protectsAgainst: 'Infection à papillomavirus',
    seriesDoses: 2,
    route: 'im',
    target: 'adult',
    cvx: '165',
  },
  {
    code: 'VAC-HEPA',
    label: 'Hépatite A',
    protectsAgainst: 'Hépatite A',
    seriesDoses: 2,
    route: 'im',
    target: 'adult',
    cvx: '83',
  },
  {
    code: 'VAC-VARICELLE',
    label: 'Varicelle',
    protectsAgainst: 'Varicelle',
    seriesDoses: 2,
    route: 'sc',
    target: 'child',
    cvx: '21',
  },
  {
    code: 'VAC-GRIPPE',
    label: 'Grippe saisonnière',
    protectsAgainst: 'Grippe',
    route: 'im',
    target: 'adult',
    cvx: '141',
  },
  {
    code: 'VAC-COVID',
    label: 'COVID-19',
    protectsAgainst: 'COVID-19',
    route: 'im',
    target: 'adult',
    cvx: '208',
  },
  {
    code: 'VAC-TYPH',
    label: 'Fièvre typhoïde',
    protectsAgainst: 'Fièvre typhoïde',
    seriesDoses: 1,
    route: 'im',
    target: 'adult',
    cvx: '101',
  },
  {
    code: 'VAC-HIB',
    label: 'Haemophilus influenzae b',
    protectsAgainst: 'Haemophilus influenzae b',
    seriesDoses: 3,
    route: 'im',
    target: 'child',
    cvx: '17',
  },
] as const

/** One line of the national calendar: which dose of which vaccine, at what age. */
export interface ImmunizationScheduleEntry {
  vaccineCode: string
  /** 1-based rank within the vaccine's series. */
  doseNumber: number
  /**
   * Recommended age at administration, in DAYS since birth.
   *
   * Days, not weeks or months: mixing units is how "6 weeks" quietly becomes "6 months" in a
   * comparison. Callers convert once, at the edge, for display.
   */
  ageDays: number
  /** French label of the contact ("Naissance", "6 semaines"…). */
  contactLabel: string
  /**
   * Oldest age, in DAYS since birth, at which this dose is still given as a catch-up. Past it the
   * line is neither due nor late: the child calendar no longer applies to that patient for that
   * dose. Absent: no limit.
   *
   * Without it a 46-year-old read "0 dose(s) sur 19" and a BCG "En retard" since 1980. ⛔ §7 DRAFT —
   * the values below are proposed catch-up limits (`docs/clinical-content-to-validate.md` §12).
   */
  maxAgeDays?: number
}

/**
 * A national calendar, as a VERSIONED unit.
 *
 * The wrapper is the point of this type, and it is what a flat array of lines could not express:
 * two countries do not vaccinate on the same calendar, and one country does not vaccinate this year
 * on last year's. A calendar therefore says where it applies, from which date, and whether it is the
 * one in force, so adding a country's new edition is a DATA edit inside the signed pack — not a
 * release, and not a migration of the doses already recorded, which reference a vaccine code and
 * never a schedule.
 *
 * `territory: null` is the generic WHO-EPI pattern deliberately belonging to no country: it is what
 * a deployment falls back to before anyone has validated a national calendar for it, and
 * `selectImmunizationSchedule` returns it labelled as such so a screen can say which calendar it
 * used rather than implying a national one.
 */
export interface ImmunizationSchedule {
  /** Stable identity, never renumbered. */
  code: string
  /** Country the calendar governs (ISO 3166-1 alpha-2), or `null` for the country-neutral pattern. */
  territory: string | null
  /** Date this edition applies from, `YYYY-MM-DD`: a ministry revises its calendar on a date. */
  effectiveFrom: string
  /**
   * The edition in force. A superseded edition stays in the pack for reference with `false`, and
   * at most one per (territory, target) is in force — asserted by the content checks.
   */
  inForce: boolean
  target: ImmunizationTarget
  /** French label, shown when a screen states which calendar produced a due date. */
  label: string
  entries: readonly ImmunizationScheduleEntry[]
}

const WEEK = 7
const MONTH = 30

/**
 * Catch-up limits (`maxAgeDays`), proposed from the WHO table for interrupted or delayed routine
 * immunisation. ⛔ §7 DRAFT, each awaiting a clinician:
 *  - birth doses of hepatitis B and oral polio are given within the first 14 days, after which the
 *    series starts with the 6-week doses instead;
 *  - rotavirus is not started or continued after 24 months;
 *  - every other child dose is caught up until the 5th birthday (60 months).
 */
const BIRTH_DOSE_LIMIT = 14
const ROTAVIRUS_LIMIT = 24 * MONTH
const CHILD_CATCH_UP_LIMIT = 60 * MONTH

/**
 * Country-neutral child EPI lines. ⛔ §7 DRAFT — see the file header.
 *
 * Sorted by age then vaccine code so a "next due" scan is a single ordered pass.
 */
const GENERIC_CHILD_LINES: readonly ImmunizationScheduleEntry[] = [
  {
    vaccineCode: 'VAC-BCG',
    doseNumber: 1,
    ageDays: 0,
    contactLabel: 'Naissance',
    maxAgeDays: CHILD_CATCH_UP_LIMIT,
  },
  {
    vaccineCode: 'VAC-HEPB-NAISS',
    doseNumber: 1,
    ageDays: 0,
    contactLabel: 'Naissance',
    maxAgeDays: BIRTH_DOSE_LIMIT,
  },
  {
    vaccineCode: 'VAC-VPO',
    doseNumber: 1,
    ageDays: 0,
    contactLabel: 'Naissance',
    maxAgeDays: BIRTH_DOSE_LIMIT,
  },

  {
    vaccineCode: 'VAC-PENTA',
    doseNumber: 1,
    ageDays: 6 * WEEK,
    contactLabel: '6 semaines',
    maxAgeDays: CHILD_CATCH_UP_LIMIT,
  },
  {
    vaccineCode: 'VAC-PNEUMO',
    doseNumber: 1,
    ageDays: 6 * WEEK,
    contactLabel: '6 semaines',
    maxAgeDays: CHILD_CATCH_UP_LIMIT,
  },
  {
    vaccineCode: 'VAC-ROTA',
    doseNumber: 1,
    ageDays: 6 * WEEK,
    contactLabel: '6 semaines',
    maxAgeDays: ROTAVIRUS_LIMIT,
  },
  {
    vaccineCode: 'VAC-VPO',
    doseNumber: 2,
    ageDays: 6 * WEEK,
    contactLabel: '6 semaines',
    maxAgeDays: CHILD_CATCH_UP_LIMIT,
  },

  {
    vaccineCode: 'VAC-PENTA',
    doseNumber: 2,
    ageDays: 10 * WEEK,
    contactLabel: '10 semaines',
    maxAgeDays: CHILD_CATCH_UP_LIMIT,
  },
  {
    vaccineCode: 'VAC-PNEUMO',
    doseNumber: 2,
    ageDays: 10 * WEEK,
    contactLabel: '10 semaines',
    maxAgeDays: CHILD_CATCH_UP_LIMIT,
  },
  {
    vaccineCode: 'VAC-ROTA',
    doseNumber: 2,
    ageDays: 10 * WEEK,
    contactLabel: '10 semaines',
    maxAgeDays: ROTAVIRUS_LIMIT,
  },
  {
    vaccineCode: 'VAC-VPO',
    doseNumber: 3,
    ageDays: 10 * WEEK,
    contactLabel: '10 semaines',
    maxAgeDays: CHILD_CATCH_UP_LIMIT,
  },

  {
    vaccineCode: 'VAC-PENTA',
    doseNumber: 3,
    ageDays: 14 * WEEK,
    contactLabel: '14 semaines',
    maxAgeDays: CHILD_CATCH_UP_LIMIT,
  },
  {
    vaccineCode: 'VAC-PNEUMO',
    doseNumber: 3,
    ageDays: 14 * WEEK,
    contactLabel: '14 semaines',
    maxAgeDays: CHILD_CATCH_UP_LIMIT,
  },
  {
    vaccineCode: 'VAC-VPI',
    doseNumber: 1,
    ageDays: 14 * WEEK,
    contactLabel: '14 semaines',
    maxAgeDays: CHILD_CATCH_UP_LIMIT,
  },
  {
    vaccineCode: 'VAC-VPO',
    doseNumber: 4,
    ageDays: 14 * WEEK,
    contactLabel: '14 semaines',
    maxAgeDays: CHILD_CATCH_UP_LIMIT,
  },

  {
    vaccineCode: 'VAC-FIEVRE-JAUNE',
    doseNumber: 1,
    ageDays: 9 * MONTH,
    contactLabel: '9 mois',
    maxAgeDays: CHILD_CATCH_UP_LIMIT,
  },
  {
    vaccineCode: 'VAC-MENA',
    doseNumber: 1,
    ageDays: 9 * MONTH,
    contactLabel: '9 mois',
    maxAgeDays: CHILD_CATCH_UP_LIMIT,
  },
  {
    vaccineCode: 'VAC-RR',
    doseNumber: 1,
    ageDays: 9 * MONTH,
    contactLabel: '9 mois',
    maxAgeDays: CHILD_CATCH_UP_LIMIT,
  },

  {
    vaccineCode: 'VAC-RR',
    doseNumber: 2,
    ageDays: 15 * MONTH,
    contactLabel: '15 mois',
    maxAgeDays: CHILD_CATCH_UP_LIMIT,
  },
] as const

/**
 * Every calendar this build knows. ⛔ §7 DRAFT — none of them is clinically validated.
 *
 * One entry today, and that is the honest state: the WHO-EPI pattern common to West Africa. A
 * national schedule is added HERE, as data, with its own territory and date — never by editing the
 * generic one, which every deployment without a validated national calendar still falls back to.
 *
 * There is deliberately no maternal (tetanus) schedule yet. `VAC-VAT` is in the catalogue and the
 * structure supports `target: 'pregnancy'`, but writing the doses down would be authoring clinical
 * content, which needs a qualified health professional per deployment (§7).
 */
export const IMMUNIZATION_SCHEDULES: readonly ImmunizationSchedule[] = [
  {
    code: 'EPI-WHO-GENERIC-CHILD',
    territory: null,
    effectiveFrom: '2026-01-01',
    inForce: true,
    target: 'child',
    label: 'Calendrier PEV générique (modèle OMS) — non validé',
    entries: GENERIC_CHILD_LINES,
  },
] as const

/**
 * The child lines of the generic schedule.
 *
 * Kept as a named export because it is the default every computation falls back to, and derived
 * from `IMMUNIZATION_SCHEDULES` rather than declared beside it: two lists of doses that must agree
 * is exactly the drift this repository keeps paying for.
 */
export const CHILD_IMMUNIZATION_SCHEDULE: readonly ImmunizationScheduleEntry[] =
  IMMUNIZATION_SCHEDULES.find((s) => s.code === 'EPI-WHO-GENERIC-CHILD')?.entries ?? []

/**
 * The calendar to use for a deployment, by country.
 *
 * Falls back to the country-neutral pattern rather than refusing, and the caller can tell which it
 * got: the returned schedule carries its `territory` and its `label`. Refusing outright would remove
 * a working feature from every site whose national calendar nobody has validated yet — which is all
 * of them today — while silently substituting one country's calendar for another's would be the
 * false confidence §7 exists to prevent. Saying which calendar answered is the middle the product
 * can defend.
 *
 * A schedule out of force is never selected: `inForce: false` is how a superseded edition stays in
 * the pack for reference without ever producing a due date.
 */
export function selectImmunizationSchedule(
  country: string | null | undefined,
  target: ImmunizationTarget = 'child',
  // Injectable like `scheduleFor`'s list, and for a reason beyond symmetry: the shipped pack holds
  // ONE calendar, so the rules below (national beats generic, out of force never wins, latest
  // edition wins) cannot be exercised against it. A test that reimplemented the choice would prove only
  // that the copy works.
  all: readonly ImmunizationSchedule[] = IMMUNIZATION_SCHEDULES,
): ImmunizationSchedule | undefined {
  const inForce = all.filter((s) => s.inForce && s.target === target)
  const national = country
    ? inForce
        .filter((s) => s.territory === country)
        // Most recent edition wins when a country carries several in force; the content check
        // refuses that state, so this only decides which one a broken pack would use.
        .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0]
    : undefined
  return national ?? inForce.find((s) => s.territory === null)
}

/**
 * Structural problems in a set of calendars, as messages. Empty means sound.
 *
 * Takes its inputs rather than reading the module constants, so the rules can be exercised on
 * fabricated calendars: the shipped pack holds one schedule and could never trigger "two calendars
 * in force for one country" — a check nothing can make fail is a check nobody can trust.
 *
 * It says nothing about whether a calendar is clinically CORRECT; that is a §7 human judgement.
 */
export function validateImmunizationSchedules(
  schedules: readonly ImmunizationSchedule[],
  knownVaccineCodes: ReadonlySet<string>,
): string[] {
  const problems: string[] = []
  const seenCodes = new Set<string>()
  const inForceKeys = new Set<string>()

  for (const schedule of schedules) {
    for (const entry of schedule.entries) {
      // A line naming a vaccine that cannot be recorded would compute a due date for a dose no
      // one can ever give.
      if (!knownVaccineCodes.has(entry.vaccineCode)) {
        problems.push(
          `Immunization schedule ${schedule.code} → unknown vaccine code: ${entry.vaccineCode}`,
        )
      }
      // A catch-up limit at or before the dose's own age closes the window before it opens: the
      // dose would never be due for anyone, silently.
      if (entry.maxAgeDays !== undefined && entry.maxAgeDays <= entry.ageDays) {
        problems.push(
          `Immunization schedule ${schedule.code} → ${entry.vaccineCode} dose ${entry.doseNumber}: catch-up limit ${entry.maxAgeDays} d is not after its age ${entry.ageDays} d`,
        )
      }
    }
    if (seenCodes.has(schedule.code)) {
      problems.push(`Immunization schedule code duplicated: ${schedule.code}`)
    }
    seenCodes.add(schedule.code)
    // Two calendars IN FORCE for one territory and target means the due dates a clinician reads
    // depend on which one the selection happened to pick. Refuse the pack instead.
    if (schedule.inForce) {
      const key = `${schedule.territory ?? '*'}#${schedule.target}`
      if (inForceKeys.has(key)) problems.push(`Two immunization schedules in force for ${key}`)
      inForceKeys.add(key)
    }
  }
  // A deployment with no validated national calendar falls back to the country-neutral one; if it
  // disappeared, every due date would silently vanish rather than fail.
  if (!schedules.some((s) => s.inForce && s.territory === null && s.target === 'child')) {
    problems.push('No country-neutral child immunization schedule in force to fall back to')
  }
  return problems
}

const BY_CODE = new Map<string, VaccineCatalogEntry>(VACCINE_CATALOG.map((v) => [v.code, v]))

export function findVaccine(code: string): VaccineCatalogEntry | undefined {
  return BY_CODE.get(code)
}

/** Schedule lines for one vaccine, ordered by dose, within one schedule (generic by default). */
export function scheduleFor(
  vaccineCode: string,
  schedule: readonly ImmunizationScheduleEntry[] = CHILD_IMMUNIZATION_SCHEDULE,
): ImmunizationScheduleEntry[] {
  return schedule
    .filter((e) => e.vaccineCode === vaccineCode)
    .sort((a, b) => a.doseNumber - b.doseNumber)
}
