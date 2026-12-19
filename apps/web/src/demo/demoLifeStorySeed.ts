import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import type { Encounter, InvoiceLine, Patient, Pregnancy } from '@kenelafia/domain/entities'
import { CPN_DAYS_FROM_LMP } from './demoLongitudinal'
import {
  cpnVitalsForRank,
  mgVitalsForVisit,
  paluVitalsForVisit,
  pediatricVitalsForVisit,
  spacedVisitDeltas,
} from './demoLongitudinal'
import type { LifeStoryPlan } from './demoLifeStories'
import { openPregnancy, closePregnancy } from '@/repo/pregnancy'
import type { DemoSeedCounters, DemoSeedHelpers } from './demoLifeStorySeed.types'
import {
  seedPrescriptionCycle,
  seedVitalsScreening,
  type DemoClinicalCounters,
  type DemoPharmacyStock,
} from './demoClinicalPaths'

const CONSULT_GEN: InvoiceLine = {
  tariffCode: 'CONSULT-GEN',
  label: 'Consultation de médecine générale',
  category: 'consultation',
  unitPriceXof: 2000,
  quantity: 1,
}

function cpnDay(lmpDelta: number, rank: 1 | 2 | 3 | 4): number {
  return lmpDelta + CPN_DAYS_FROM_LMP[rank - 1]
}

/** Execute one procedural patient's 20-year life story. */
export async function seedProceduralLifeStory(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
  patient: Patient,
  plan: LifeStoryPlan,
  h: DemoSeedHelpers,
  d: DemoSeedCounters,
  clinical: { stock: DemoPharmacyStock | null; cx: DemoClinicalCounters },
): Promise<void> {
  const pregnancies: Pregnancy[] = []
  const pregnancyEncounters: Encounter[][] = []
  const mgEncounters: Encounter[][] = []
  const flatMgEncounters: Encounter[] = []
  const flatPaluEncounters: Encounter[] = []
  let firstEnc: Encounter | undefined

  const encounterEvents = plan.events.filter((e) =>
    ['pregnancy', 'mg_series', 'palu_episode', 'ped_series', 'chir_visit', 'vitals_screening'].includes(
      e.type,
    ),
  )
  const attachEvents = plan.events.filter((e) => !encounterEvents.includes(e))

  for (const event of encounterEvents) {
    await dispatchEvent(event)
  }
  for (const event of attachEvents) {
    await dispatchEvent(event)
  }

  async function dispatchEvent(event: (typeof plan.events)[number]): Promise<void> {
    switch (event.type) {
      case 'pregnancy': {
        const preg = await openPregnancy(
          db,
          repos,
          patient.id,
          {
            lmp: h.date(event.lmpDelta),
            gravida: event.gravida,
            para: event.para,
          },
          ctx,
        )
        d.pregnancies++
        const encs: Encounter[] = []
        for (
          let rank = 1 as 1 | 2 | 3 | 4;
          rank <= event.cpnMaxRank;
          rank = (rank + 1) as 1 | 2 | 3 | 4
        ) {
          const day = cpnDay(event.lmpDelta, rank)
          // A visit after today has not happened: the chart would show it, open, dated next month.
          if (day > 0) break
          const enc = await h.visit(patient, `CPN${rank}`, `CPN ${rank}`, day, {
            pregnancy: preg,
            finish: true,
          })
          const obs = await h.vitals(
            enc,
            h.at(day),
            cpnVitalsForRank(rank, {
              poidsStart: event.poidsStart,
              taille: event.taille,
              taSysStart: event.taSysStart,
              taDiaStart: event.taDiaStart,
              hbStart: event.hbStart,
              pathology: event.pathology,
            }),
            preg.id,
          )
          if (typeof obs.imc === 'number') await h.bmi(enc, obs.imc)
          encs.push(enc)
          firstEnc ??= enc
        }
        if (event.completed) {
          const deliveryDay = cpnDay(event.lmpDelta, 4) + 14
          await closePregnancy(
            db,
            repos,
            preg.id,
            {
              outcome: 'completed',
              deliveryDate: h.date(deliveryDay),
              deliveryMode: event.gravida % 3 === 0 ? 'VOIE_HAUTE' : 'VOIE_BASSE_SPONTANEE',
              deliveryOutcome: 'NE_VIVANT',
            },
            ctx,
          )
        }
        if (event.postnatalMg) {
          const deltas = spacedVisitDeltas(event.postnatalMg, cpnDay(event.lmpDelta, 4) + 30, 90)
          for (let i = 0; i < deltas.length; i++) {
            const enc = await h.visit(patient, 'MG', 'Médecine générale', deltas[i], { finish: true })
            await h.vitals(
              enc,
              h.at(deltas[i]),
              mgVitalsForVisit({
                poidsStart: event.poidsStart + 4,
                taille: event.taille,
                taSysStart: event.taSysStart + 8,
                taDiaStart: event.taDiaStart + 4,
                visitIndex: i,
                visitCount: event.postnatalMg,
                taTrend: 'improving',
              }),
            )
            encs.push(enc)
            flatMgEncounters.push(enc)
          }
        }
        pregnancies.push(preg)
        pregnancyEncounters.push(encs)
        break
      }
      case 'mg_series': {
        const deltas = spacedVisitDeltas(event.count, event.lastDelta, event.spanDays)
        const encs: Encounter[] = []
        for (let i = 0; i < deltas.length; i++) {
          const enc = await h.visit(patient, 'MG', 'Médecine générale', deltas[i], { finish: true })
          await h.vitals(
            enc,
            h.at(deltas[i]),
            mgVitalsForVisit({
              poidsStart: event.poidsStart,
              taille: event.taille,
              taSysStart: event.taSysStart,
              taDiaStart: event.taDiaStart,
              visitIndex: i,
              visitCount: event.count,
              taTrend: event.taTrend,
            }),
          )
          encs.push(enc)
          flatMgEncounters.push(enc)
          firstEnc ??= enc
        }
        mgEncounters.push(encs)
        break
      }
      case 'palu_episode': {
        const deltas = spacedVisitDeltas(3, event.lastDelta, 14)
        for (let i = 0; i < 3; i++) {
          const enc = await h.visit(patient, 'PALU', 'Consultation malaria', deltas[i], {
            finish: true,
          })
          await h.vitals(
            enc,
            h.at(deltas[i]),
            paluVitalsForVisit(i, { poids: event.poids, taille: event.taille }),
          )
          if (event.diagnose && i === 0) await h.diagnosis(enc, 'diagnostic-general', 'PALUDISME')
          flatPaluEncounters.push(enc)
          firstEnc ??= enc
        }
        break
      }
      case 'ped_series': {
        const deltas = spacedVisitDeltas(event.count, event.lastDelta, event.spanDays)
        for (let i = 0; i < deltas.length; i++) {
          const enc = await h.visit(patient, 'PED', 'Consultation pédiatrique', deltas[i], {
            finish: true,
          })
          await h.vitals(
            enc,
            h.at(deltas[i]),
            pediatricVitalsForVisit({
              poidsStart: event.poidsStart,
              tailleStart: event.tailleStart,
              ageMonthsStart: event.ageMonthsStart,
              visitIndex: i,
              visitCount: event.count,
            }),
          )
          firstEnc ??= enc
        }
        break
      }
      case 'chir_visit': {
        const enc = await h.visit(patient, 'CHIR', 'Consultation chirurgicale', event.delta, {
          finish: true,
        })
        await h.vitals(enc, h.at(event.delta), {
          poids: event.poids,
          taille: event.taille,
          'ta-systolique': 120,
          'ta-diastolique': 78,
        })
        firstEnc ??= enc
        break
      }
      case 'allergy':
        await h.allergy(patient, event.allergenCode)
        break
      case 'history_medicaux': {
        const enc =
          firstEnc ?? (await h.visit(patient, 'MG', 'Médecine générale', event.delta, { finish: true }))
        await h.history(enc, 'atcd-medicaux-codes', event.codes)
        firstEnc ??= enc
        break
      }
      case 'history_familiaux': {
        const enc =
          firstEnc ?? (await h.visit(patient, 'MG', 'Médecine générale', event.delta, { finish: true }))
        await h.history(enc, 'atcd-familiaux-codes', event.codes)
        firstEnc ??= enc
        break
      }
      case 'diagnosis_cpn': {
        const encs = pregnancyEncounters[event.pregnancyIndex]
        const enc = encs?.find((e) => e.type.text?.includes(`CPN ${event.cpnRank}`))
        if (enc) await h.diagnosis(enc, 'diagnostic-obstetrical', event.code)
        break
      }
      case 'diagnosis_mg': {
        const enc = flatMgEncounters[event.episodeIndex]
        if (enc) await h.diagnosis(enc, 'diagnostic-general', event.code)
        break
      }
      case 'appointment':
        await h.appointment(patient, event.programId, event.delta, event.status)
        break
      case 'consent':
        await h.consent(patient, event.purpose, event.decision)
        break
      case 'invoice_bundle': {
        const enc =
          firstEnc ?? (await h.visit(patient, 'MG', 'Médecine générale', -30, { finish: true }))
        const inv = await h.invoice(patient, [CONSULT_GEN], enc.id)
        if (event.payMethod && event.payMethod !== 'none') {
          const ref =
            event.payMethod === 'mobile-money'
              ? `OM-${plan.index}`
              : event.payMethod === 'insurance-tp'
                ? `PEC-DEMO-${plan.index}`
                : undefined
          await h.pay(inv.id, event.payMethod, 2000, ref)
        }
        firstEnc ??= enc
        break
      }
      case 'prescription_cycle': {
        const enc =
          event.kind === 'palu'
            ? (flatPaluEncounters[event.mgEpisodeIndex] ?? flatMgEncounters[event.mgEpisodeIndex])
            : flatMgEncounters[event.mgEpisodeIndex]
        if (enc) {
          await seedPrescriptionCycle(
            db,
            repos,
            ctx,
            patient,
            enc,
            event.kind,
            clinical.stock,
            enc.periodStart,
            clinical.cx,
            { fullDispense: event.fullDispense },
          )
        }
        break
      }
      case 'vitals_screening': {
        const encs = await seedVitalsScreening(patient, h, event.count, event.lastDelta, event.spanDays)
        if (encs[0]) firstEnc ??= encs[0]
        break
      }
    }
  }
}
