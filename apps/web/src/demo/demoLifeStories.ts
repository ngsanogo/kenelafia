import type { DemoPatientSeed } from '@kenelafia/domain/demoData'
import type { DemoPathology } from './demoLongitudinal'

/** Timeline depth for procedural demo patients (longitudinal richness). */
const DEMO_TIMELINE_YEARS = 20
export const DEMO_TIMELINE_DAYS = DEMO_TIMELINE_YEARS * 365

type LifeStoryArchetype =
  | 'multipara_lifetime'
  | 'cpn_ongoing'
  | 'hta_chronic'
  | 'diabetes_followup'
  | 'pediatric_growth'
  | 'palu_recurrent'
  | 'anemia_pregnancies'
  | 'annual_prevention'
  | 'preclampsia_survivor'
  | 'sickle_cell'
  | 'malnutrition_recovery'
  | 'well_child_series'
  | 'occupational_male'
  | 'mixed_primary_care'
  | 'research_participant'
  | 'rural_sparse'
  | 'postpartum_series'
  | 'asthma_adult'
  | 'elderly_multimorbid'
  | 'young_adult_checkups'
  | 'prescription_cycle'
  | 'vitals_screening'
  | 'full_care_path'

type LifeStoryEvent =
  | {
      type: 'pregnancy'
      lmpDelta: number
      gravida: number
      para: number
      cpnMaxRank: 1 | 2 | 3 | 4
      completed: boolean
      pathology?: DemoPathology
      inProgressRank?: number
      poidsStart: number
      taille: number
      taSysStart: number
      taDiaStart: number
      hbStart: number
      postnatalMg?: number
    }
  | {
      type: 'mg_series'
      lastDelta: number
      spanDays: number
      count: number
      poidsStart: number
      taille: number
      taSysStart: number
      taDiaStart: number
      taTrend?: 'stable' | 'rising' | 'improving'
    }
  | {
      type: 'palu_episode'
      lastDelta: number
      poids: number
      taille: number
      diagnose?: boolean
    }
  | {
      type: 'ped_series'
      lastDelta: number
      spanDays: number
      count: number
      poidsStart: number
      tailleStart: number
      ageMonthsStart: number
    }
  | { type: 'chir_visit'; delta: number; poids: number; taille: number }
  | { type: 'allergy'; allergenCode: string }
  | { type: 'history_medicaux'; delta: number; codes: string[] }
  | { type: 'history_familiaux'; delta: number; codes: string[] }
  | { type: 'diagnosis_mg'; episodeIndex: number; code: string }
  | { type: 'diagnosis_cpn'; pregnancyIndex: number; cpnRank: 1 | 2 | 3 | 4; code: string }
  | {
      type: 'appointment'
      delta: number
      programId: string
      status: 'booked' | 'checked-in' | 'completed' | 'cancelled' | 'no-show'
    }
  | { type: 'consent'; purpose: 'research' | 'care' | 'quality'; decision: 'permit' | 'deny' }
  | { type: 'invoice_bundle'; payMethod?: 'cash' | 'mobile-money' | 'insurance-tp' | 'waiver' | 'none' }
  | { type: 'prescription_cycle'; mgEpisodeIndex: number; kind: 'palu' | 'hta'; fullDispense?: boolean }
  | { type: 'vitals_screening'; lastDelta: number; spanDays: number; count: number }

export interface LifeStoryPlan {
  index: number
  archetype: LifeStoryArchetype
  events: LifeStoryEvent[]
}

const ARCHETYPES: LifeStoryArchetype[] = [
  'multipara_lifetime',
  'cpn_ongoing',
  'hta_chronic',
  'diabetes_followup',
  'pediatric_growth',
  'palu_recurrent',
  'anemia_pregnancies',
  'annual_prevention',
  'preclampsia_survivor',
  'sickle_cell',
  'malnutrition_recovery',
  'well_child_series',
  'occupational_male',
  'mixed_primary_care',
  'research_participant',
  'rural_sparse',
  'postpartum_series',
  'asthma_adult',
  'elderly_multimorbid',
  'young_adult_checkups',
  'prescription_cycle',
  'vitals_screening',
  'full_care_path',
]

const GENERAL_DX = [
  'PALUDISME',
  'HTA-ESSENTIELLE',
  'DIABETE-TYPE-2',
  'ANEMIE-FERRIPRIVE',
  'ASTHME',
  'TUBERCULOSE-PULMONAIRE',
  'DREPANOCYTOSE-SANS-CRISE',
  'GASTRO-ENTERITE-INFECTIEUSE',
] as const

const ALLERGENS = ['PENICILLINE', 'ARACHIDE', 'COTRIMOXAZOLE', 'LATEX'] as const

function birthYear(seed: DemoPatientSeed): number {
  return Number.parseInt(seed.birthDate.slice(0, 4), 10)
}

function isFemale(seed: DemoPatientSeed): boolean {
  return seed.gender === 'female'
}

function isChild(seed: DemoPatientSeed): boolean {
  const age = new Date().getFullYear() - birthYear(seed)
  return age < 16
}

function pick<T>(arr: readonly T[], i: number): T {
  return arr[i % arr.length]
}

function clampDelta(delta: number): number {
  return Math.max(-DEMO_TIMELINE_DAYS + 30, Math.min(delta, 365))
}

/** Quarterly MG visits over `years` ending near `endDelta`. */
function mgQuarterlySeries(
  years: number,
  endDelta: number,
  base: Omit<
    Extract<LifeStoryEvent, { type: 'mg_series' }>,
    'type' | 'lastDelta' | 'spanDays' | 'count'
  >,
): LifeStoryEvent[] {
  const count = years * 4
  const spanDays = years * 365
  return [{ type: 'mg_series', lastDelta: clampDelta(endDelta), spanDays, count, ...base }]
}

const FEMALE_ONLY_ARCHETYPES: LifeStoryArchetype[] = [
  'multipara_lifetime',
  'cpn_ongoing',
  'anemia_pregnancies',
  'preclampsia_survivor',
  'postpartum_series',
]

/** Deterministic life story for procedural patient `index` (0..86). Pure — no I/O. */
export function planLifeStory(index: number, seed: DemoPatientSeed): LifeStoryPlan {
  let archetype = pick(ARCHETYPES, index)
  if (isChild(seed)) {
    archetype = index % 3 === 0 ? 'pediatric_growth' : 'well_child_series'
  } else if (!isFemale(seed) && FEMALE_ONLY_ARCHETYPES.includes(archetype)) {
    archetype = pick(['hta_chronic', 'occupational_male', 'mixed_primary_care', 'palu_recurrent'], index)
  }

  const taille = 155 + (index % 22)
  const poids = 48 + (index % 35)
  const events: LifeStoryEvent[] = []
  const t = (yearsAgo: number, extraDays = 0) => clampDelta(-yearsAgo * 365 - (index % 90) - extraDays)

  switch (archetype) {
    case 'multipara_lifetime': {
      for (const [yi, yearsAgo] of [0, 1, 2, 3].entries()) {
        if (yearsAgo === 0) continue
        const lmp = t(yearsAgo, 40)
        events.push({
          type: 'pregnancy',
          lmpDelta: lmp,
          gravida: yi + 1,
          para: yi,
          cpnMaxRank: 4,
          completed: yearsAgo > 1,
          pathology: yearsAgo === 2 ? 'anemia' : yearsAgo === 3 ? 'hta' : undefined,
          inProgressRank: yearsAgo === 1 ? 4 : undefined,
          poidsStart: poids + yi * 2,
          taille,
          taSysStart: 108 + yi * 3,
          taDiaStart: 68 + yi * 2,
          hbStart: 11.5 - yi * 0.2,
          postnatalMg: yearsAgo > 1 ? 3 : undefined,
        })
        if (yearsAgo === 3) {
          events.push({ type: 'diagnosis_cpn', pregnancyIndex: 2, cpnRank: 3, code: 'PREECLAMPSIE' })
        }
      }
      events.push({ type: 'history_familiaux', delta: t(18), codes: ['HTA_FAM', 'DIABETE_FAM'] })
      events.push({
        type: 'consent',
        purpose: 'research',
        decision: index % 2 === 0 ? 'permit' : 'deny',
      })
      break
    }
    case 'cpn_ongoing': {
      events.push(
        ...mgQuarterlySeries(2, t(3, 0), {
          poidsStart: poids,
          taille,
          taSysStart: 108,
          taDiaStart: 68,
          taTrend: 'stable',
        }),
      )
      events.push({
        type: 'pregnancy',
        lmpDelta: t(0, 200),
        gravida: (index % 4) + 1,
        para: index % 3,
        cpnMaxRank: 4,
        completed: false,
        inProgressRank: 4,
        pathology: index % 5 === 0 ? 'anemia' : undefined,
        poidsStart: poids,
        taille,
        taSysStart: 110,
        taDiaStart: 70,
        hbStart: 10.8,
      })
      events.push({ type: 'appointment', delta: t(0, 50), programId: 'cpn', status: 'checked-in' })
      break
    }
    case 'hta_chronic': {
      events.push(
        ...mgQuarterlySeries(12, -14, {
          poidsStart: poids + 8,
          taille,
          taSysStart: 128 + (index % 15),
          taDiaStart: 82 + (index % 10),
          taTrend: 'rising',
        }),
      )
      events.push({ type: 'diagnosis_mg', episodeIndex: 8, code: 'HTA-ESSENTIELLE' })
      events.push({ type: 'prescription_cycle', mgEpisodeIndex: 8, kind: 'hta', fullDispense: true })
      events.push({ type: 'history_medicaux', delta: t(14), codes: ['HTA_CHRONIQUE'] })
      events.push({ type: 'allergy', allergenCode: pick(ALLERGENS, index) })
      break
    }
    case 'diabetes_followup': {
      events.push(
        ...mgQuarterlySeries(8, -21, {
          poidsStart: poids + 12,
          taille,
          taSysStart: 122,
          taDiaStart: 78,
          taTrend: 'stable',
        }),
      )
      events.push({ type: 'diagnosis_mg', episodeIndex: 4, code: 'DIABETE-TYPE-2' })
      events.push({ type: 'prescription_cycle', mgEpisodeIndex: 4, kind: 'hta', fullDispense: true })
      events.push({ type: 'history_medicaux', delta: t(10), codes: ['DIABETE'] })
      events.push({ type: 'history_familiaux', delta: t(10), codes: ['DIABETE_FAM'] })
      break
    }
    case 'pediatric_growth': {
      events.push({
        type: 'ped_series',
        lastDelta: -14,
        spanDays: 540,
        count: 12,
        poidsStart: 8 + (index % 5),
        tailleStart: 68 + (index % 10),
        ageMonthsStart: 8 + (index % 6),
      })
      events.push({ type: 'consent', purpose: 'care', decision: 'permit' })
      break
    }
    case 'palu_recurrent': {
      for (const ya of [2, 6, 11, 16]) {
        events.push({
          type: 'palu_episode',
          lastDelta: t(ya, 10),
          poids: poids - 2,
          taille,
          diagnose: ya === 2 || ya === 11,
        })
      }
      events.push({ type: 'history_medicaux', delta: t(17), codes: ['ANEMIE_CHRONIQUE'] })
      break
    }
    case 'anemia_pregnancies': {
      for (const ya of [4, 9]) {
        events.push({
          type: 'pregnancy',
          lmpDelta: t(ya, 30),
          gravida: ya === 4 ? 2 : 3,
          para: ya === 4 ? 1 : 2,
          cpnMaxRank: 4,
          completed: true,
          pathology: 'anemia',
          poidsStart: poids,
          taille,
          taSysStart: 112,
          taDiaStart: 72,
          hbStart: 10.2,
          postnatalMg: 2,
        })
        events.push({
          type: 'diagnosis_cpn',
          pregnancyIndex: ya === 4 ? 0 : 1,
          cpnRank: 2,
          code: 'ANEMIE-GROSSESSE',
        })
      }
      break
    }
    case 'annual_prevention': {
      for (let y = 1; y <= 15; y++) {
        events.push({
          type: 'mg_series',
          lastDelta: t(y, 0),
          spanDays: 14,
          count: 1,
          poidsStart: poids + y * 0.3,
          taille,
          taSysStart: 115,
          taDiaStart: 72,
          taTrend: 'stable',
        })
      }
      events.push({ type: 'appointment', delta: 14, programId: 'general-medicine', status: 'booked' })
      break
    }
    case 'preclampsia_survivor': {
      events.push({
        type: 'pregnancy',
        lmpDelta: t(8, 60),
        gravida: 2,
        para: 1,
        cpnMaxRank: 4,
        completed: true,
        pathology: 'severe',
        poidsStart: poids,
        taille,
        taSysStart: 118,
        taDiaStart: 74,
        hbStart: 11,
        postnatalMg: 4,
      })
      events.push({ type: 'diagnosis_cpn', pregnancyIndex: 0, cpnRank: 3, code: 'PREECLAMPSIE-SEVERE' })
      events.push(
        ...mgQuarterlySeries(4, -30, {
          poidsStart: poids + 4,
          taille,
          taSysStart: 138,
          taDiaStart: 88,
          taTrend: 'improving',
        }),
      )
      break
    }
    case 'sickle_cell': {
      events.push(
        ...mgQuarterlySeries(10, -7, {
          poidsStart: poids,
          taille: taille - 5,
          taSysStart: 118,
          taDiaStart: 76,
          taTrend: 'stable',
        }),
      )
      events.push({ type: 'history_medicaux', delta: t(19), codes: ['DREPANOCYTOSE'] })
      events.push({ type: 'diagnosis_mg', episodeIndex: 12, code: 'DREPANOCYTOSE-SANS-CRISE' })
      events.push({
        type: 'palu_episode',
        lastDelta: t(3, 5),
        poids: poids - 3,
        taille: taille - 5,
        diagnose: true,
      })
      break
    }
    case 'malnutrition_recovery': {
      events.push({
        type: 'ped_series',
        lastDelta: t(1, 20),
        spanDays: 360,
        count: 10,
        poidsStart: 7.5,
        tailleStart: 72,
        ageMonthsStart: 18,
      })
      events.push({ type: 'diagnosis_mg', episodeIndex: 3, code: 'MALNUTRITION-SEVERE' })
      break
    }
    case 'well_child_series': {
      events.push({
        type: 'ped_series',
        lastDelta: -30,
        spanDays: 720,
        count: 8,
        poidsStart: 11 + (index % 4),
        tailleStart: 80 + (index % 8),
        ageMonthsStart: 24 + (index % 12),
      })
      break
    }
    case 'occupational_male': {
      events.push(
        ...mgQuarterlySeries(6, -45, {
          poidsStart: poids + 6,
          taille: taille + 10,
          taSysStart: 124,
          taDiaStart: 80,
          taTrend: 'stable',
        }),
      )
      events.push({ type: 'chir_visit', delta: t(5, 12), poids: poids + 5, taille: taille + 10 })
      events.push({ type: 'history_medicaux', delta: t(8), codes: ['TABAC'] })
      events.push({ type: 'diagnosis_mg', episodeIndex: 6, code: pick(GENERAL_DX, index) })
      break
    }
    case 'mixed_primary_care': {
      events.push(
        ...mgQuarterlySeries(5, -60, {
          poidsStart: poids,
          taille,
          taSysStart: 116,
          taDiaStart: 74,
          taTrend: index % 2 === 0 ? 'improving' : 'stable',
        }),
      )
      events.push({
        type: 'palu_episode',
        lastDelta: t(4, 8),
        poids,
        taille,
        diagnose: true,
      })
      events.push({ type: 'prescription_cycle', mgEpisodeIndex: 0, kind: 'palu', fullDispense: true })
      if (isFemale(seed) && birthYear(seed) < 2005) {
        events.push({
          type: 'pregnancy',
          lmpDelta: t(3, 100),
          gravida: 1,
          para: 0,
          cpnMaxRank: 4,
          completed: true,
          poidsStart: poids,
          taille,
          taSysStart: 110,
          taDiaStart: 70,
          hbStart: 11.2,
        })
      }
      events.push({
        type: 'invoice_bundle',
        payMethod: pick(['cash', 'mobile-money', 'insurance-tp'], index),
      })
      break
    }
    case 'research_participant': {
      events.push(
        ...mgQuarterlySeries(4, -90, {
          poidsStart: poids,
          taille,
          taSysStart: 114,
          taDiaStart: 72,
          taTrend: 'stable',
        }),
      )
      events.push({ type: 'consent', purpose: 'research', decision: 'permit' })
      events.push({ type: 'consent', purpose: 'quality', decision: 'permit' })
      events.push({ type: 'diagnosis_mg', episodeIndex: 2, code: pick(GENERAL_DX, index + 3) })
      break
    }
    case 'rural_sparse': {
      for (const ya of [2, 5, 8, 11, 14, 17, 19]) {
        events.push({
          type: 'mg_series',
          lastDelta: t(ya, index % 30),
          spanDays: 7,
          count: 1,
          poidsStart: poids + ya * 0.2,
          taille,
          taSysStart: 112 + (index % 8),
          taDiaStart: 70,
          taTrend: 'stable',
        })
      }
      break
    }
    case 'postpartum_series': {
      events.push({
        type: 'pregnancy',
        lmpDelta: t(1, 180),
        gravida: (index % 3) + 2,
        para: (index % 3) + 1,
        cpnMaxRank: 4,
        completed: true,
        poidsStart: poids + 5,
        taille,
        taSysStart: 116,
        taDiaStart: 74,
        hbStart: 11,
        postnatalMg: 5,
      })
      events.push({ type: 'diagnosis_cpn', pregnancyIndex: 0, cpnRank: 4, code: 'GROSSESSE-NORMALE' })
      break
    }
    case 'asthma_adult': {
      events.push(
        ...mgQuarterlySeries(7, -10, {
          poidsStart: poids,
          taille,
          taSysStart: 118,
          taDiaStart: 76,
          taTrend: 'stable',
        }),
      )
      events.push({ type: 'history_medicaux', delta: t(12), codes: ['ASTHME'] })
      events.push({ type: 'diagnosis_mg', episodeIndex: 5, code: 'ASTHME' })
      events.push({
        type: 'palu_episode',
        lastDelta: t(2, 15),
        poids,
        taille,
        diagnose: false,
      })
      break
    }
    case 'elderly_multimorbid': {
      events.push(
        ...mgQuarterlySeries(15, -5, {
          poidsStart: poids + 10,
          taille,
          taSysStart: 142,
          taDiaStart: 86,
          taTrend: 'improving',
        }),
      )
      events.push({ type: 'history_medicaux', delta: t(18), codes: ['HTA_CHRONIQUE', 'DIABETE'] })
      events.push({ type: 'history_familiaux', delta: t(18), codes: ['CARDIOPATHIE_FAM'] })
      events.push({ type: 'diagnosis_mg', episodeIndex: 20, code: 'HTA-ESSENTIELLE' })
      events.push({ type: 'diagnosis_mg', episodeIndex: 35, code: 'DIABETE-TYPE-2' })
      events.push({ type: 'allergy', allergenCode: pick(ALLERGENS, index + 1) })
      break
    }
    case 'young_adult_checkups': {
      events.push(
        ...mgQuarterlySeries(3, -120, {
          poidsStart: poids - 4,
          taille,
          taSysStart: 108,
          taDiaStart: 68,
          taTrend: 'stable',
        }),
      )
      events.push({ type: 'appointment', delta: 21, programId: 'general-medicine', status: 'booked' })
      events.push({ type: 'consent', purpose: 'care', decision: 'permit' })
      break
    }
    case 'prescription_cycle': {
      events.push({
        type: 'palu_episode',
        lastDelta: t(1, 5),
        poids,
        taille,
        diagnose: true,
      })
      events.push({
        type: 'prescription_cycle',
        mgEpisodeIndex: 0,
        kind: 'palu',
        fullDispense: index % 3 !== 0,
      })
      events.push(
        ...mgQuarterlySeries(3, -90, {
          poidsStart: poids + 2,
          taille,
          taSysStart: 130,
          taDiaStart: 84,
          taTrend: 'improving',
        }),
      )
      events.push({ type: 'prescription_cycle', mgEpisodeIndex: 5, kind: 'hta', fullDispense: true })
      break
    }
    case 'vitals_screening': {
      events.push({ type: 'vitals_screening', lastDelta: -30, spanDays: 720, count: 10 })
      events.push({
        type: 'mg_series',
        lastDelta: -400,
        spanDays: 365,
        count: 2,
        poidsStart: poids,
        taille,
        taSysStart: 114,
        taDiaStart: 72,
        taTrend: 'stable',
      })
      break
    }
    case 'full_care_path': {
      events.push(
        ...mgQuarterlySeries(5, -200, {
          poidsStart: poids,
          taille,
          taSysStart: 118,
          taDiaStart: 76,
          taTrend: 'rising',
        }),
      )
      events.push({ type: 'prescription_cycle', mgEpisodeIndex: 8, kind: 'hta' })
      events.push({
        type: 'palu_episode',
        lastDelta: t(2, 10),
        poids: poids - 1,
        taille,
        diagnose: true,
      })
      events.push({ type: 'prescription_cycle', mgEpisodeIndex: 12, kind: 'palu' })
      if (isFemale(seed)) {
        events.push({
          type: 'pregnancy',
          lmpDelta: t(4, 80),
          gravida: 2,
          para: 1,
          cpnMaxRank: 4,
          completed: true,
          poidsStart: poids + 3,
          taille,
          taSysStart: 112,
          taDiaStart: 72,
          hbStart: 10.8,
          pathology: 'anemia',
        })
      }
      break
    }
  }

  if (!events.some((e) => e.type === 'appointment')) {
    events.push({
      type: 'appointment',
      delta: (index % 2 === 0 ? -1 : 1) * (7 + (index % 25)),
      programId: isFemale(seed) ? 'cpn' : 'general-medicine',
      status: pick(['booked', 'completed', 'cancelled', 'no-show', 'checked-in'], index),
    })
  }
  if (!events.some((e) => e.type === 'invoice_bundle')) {
    events.push({
      type: 'invoice_bundle',
      payMethod: index % 4 === 0 ? 'none' : pick(['cash', 'waiver', 'mobile-money'], index),
    })
  }
  if (index % 7 === 0 && !events.some((e) => e.type === 'consent')) {
    events.push({ type: 'consent', purpose: 'research', decision: index % 14 === 0 ? 'deny' : 'permit' })
  }

  events.sort((a, b) => eventDelta(a) - eventDelta(b))
  return { index, archetype, events }
}

function eventDelta(e: LifeStoryEvent): number {
  switch (e.type) {
    case 'pregnancy':
      return e.lmpDelta
    case 'mg_series':
      return e.lastDelta - e.spanDays
    case 'palu_episode':
      return e.lastDelta - 14
    case 'ped_series':
      return e.lastDelta - e.spanDays
    case 'chir_visit':
    case 'history_medicaux':
    case 'history_familiaux':
    case 'appointment':
      return e.delta
    case 'allergy':
    case 'consent':
    case 'invoice_bundle':
      return 0
    case 'diagnosis_mg':
    case 'diagnosis_cpn':
    case 'prescription_cycle':
      return 0
    case 'vitals_screening':
      return e.lastDelta - e.spanDays
  }
}

/** Minimum visits expected for a procedural plan (sanity check in tests). */
export function plannedVisitCount(plan: LifeStoryPlan): number {
  let n = 0
  for (const e of plan.events) {
    if (e.type === 'pregnancy') n += e.cpnMaxRank + (e.postnatalMg ?? 0)
    else if (e.type === 'mg_series') n += e.count
    else if (e.type === 'palu_episode') n += 3
    else if (e.type === 'ped_series') n += e.count
    else if (e.type === 'chir_visit') n += 1
    else if (e.type === 'vitals_screening') n += e.count
  }
  return n
}

export function allArchetypesCovered(plans: LifeStoryPlan[]): boolean {
  const seen = new Set(plans.map((p) => p.archetype))
  return ARCHETYPES.every((a) => seen.has(a))
}
