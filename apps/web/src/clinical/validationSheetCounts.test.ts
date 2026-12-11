import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ALLERGEN_CATALOG } from '@kenelafia/domain/reference/allergyCatalog'
import {
  ADULT_DOSING_MIN_WEIGHT_KG,
  POSOLOGY_CATALOG,
} from '@kenelafia/domain/reference/posologyCatalog'
import { PREGNANCY_CONTRAINDICATIONS } from '@kenelafia/domain/reference/pregnancyContraindications'
import { DRUG_INTERACTIONS } from '@kenelafia/domain/reference/drugInteractions'
import { MEDICATION_CATALOG } from '@kenelafia/domain/prescriptionCatalog'
import { CHILD_IMMUNIZATION_SCHEDULE, VACCINE_CATALOG } from '@kenelafia/domain/reference/vaccineCatalog'
import { GENERAL_DIAGNOSIS_VALUE_SETS } from './diagnosisCatalogGeneral'
import { COMPOSITE_ALERT_PARAMS, DIPSTICK_ORDER } from './alerts'
import { CPN_CONTENT_VERSION, SCHEDULE_FANC4 } from './cpnContent'
import { PROGRAM_CATALOG } from './catalog'
import { NUMERIC_BOUNDS } from './plausibility'
import { getAnswer } from './registry'

/**
 * Pins row counts in `docs/clinical-content-to-validate.md` §11–§12 to the code — sheet accuracy,
 * not clinical correctness.
 */

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const SHEET = readFileSync(`${ROOT}docs/clinical-content-to-validate.md`, 'utf8')

function row(label: string): string {
  const line = SHEET.split('\n').find((l) => l.startsWith(`| ${label} |`))
  expect(line, `no row "${label}" in the sheet`).toBeDefined()
  return line!
}

const withFamily = ALLERGEN_CATALOG.filter((a) => (a.classes ?? []).length > 0).length
const medsPlaced = MEDICATION_CATALOG.filter((m) => m.classes).length
const medsInFamily = MEDICATION_CATALOG.filter((m) => (m.classes ?? []).length > 0).length

const EXPECTED: readonly [label: string, volume: string][] = [
  [
    'Allergènes (correspondance famille/DCI)',
    `${ALLERGEN_CATALOG.length} allergènes, dont ${withFamily} rattachés à une famille`,
  ],
  ['Bornes de dose / poids / âge', `${POSOLOGY_CATALOG.length} règles`],
  ['Bornes de dose / poids / âge', `seuil adulte **${ADULT_DOSING_MIN_WEIGHT_KG} kg**`],
  ['Contre-indications grossesse', `${PREGNANCY_CONTRAINDICATIONS.length} règles`],
  ['Associations dangereuses', `${DRUG_INTERACTIONS.length} paires`],
  [
    'Clé de jointure du formulaire',
    `${MEDICATION_CATALOG.length} médicaments, dont ${medsInFamily} rattachés à une famille, ${medsPlaced - medsInFamily} à aucune, ${MEDICATION_CATALOG.length - medsPlaced} non classés`,
  ],
  ['Catalogue vaccins', `${VACCINE_CATALOG.length} vaccins`],
  ['Calendrier PEV enfant', `${CHILD_IMMUNIZATION_SCHEDULE.length} lignes`],
]

describe('clinical-content-to-validate.md §11–§12 — volumes and sources', () => {
  it.each(EXPECTED)('%s states "%s"', (label, volume) => {
    expect(row(label)).toContain(volume)
  })

  it.each([...new Set(EXPECTED.map(([label]) => label))])(
    '%s names a source file that exists',
    (label) => {
      const path = /`([^`]+\.ts)`/.exec(row(label))?.[1]
      expect(path, `${label}: no source path`).toBeDefined()
      expect(existsSync(`${ROOT}${path}`), `${label}: ${path} does not exist`).toBe(true)
    },
  )
})

describe('clinical-content-to-validate.md — the general diagnosis control sheet', () => {
  const [general] = GENERAL_DIAGNOSIS_VALUE_SETS
  const groups = general.groups ?? []

  it('lists exactly the catalogue, label and local code', () => {
    const catalogue = general.answers.map((a) => `${a.frLabel} | ${a.code}`)
    const part = SHEET.slice(SHEET.indexOf('### Fiche de contrôle'))
    const sheet = [...part.matchAll(/^\| ([^|]+) \| `([^`]+)` \|/gm)].map(
      (m) => `${m[1].trim()} | ${m[2]}`,
    )
    expect(sheet.sort()).toEqual(catalogue.sort())
    expect(SHEET).toContain(`Fiche de contrôle (${catalogue.length} diagnostics`)
    expect(SHEET).toContain(
      `> ${catalogue.length} diagnostics de soins primaires ouest-africains, rangés en ${groups.length} groupes.`,
    )
  })

  it('files each diagnosis under the picker group it is shown in', () => {
    const part = SHEET.slice(SHEET.indexOf('### Fiche de contrôle'))
    const sections = part.split(/^### /m).slice(2)
    const titles = new Map(groups.map((g) => [g.code, g.frLabel]))
    for (const a of general.answers) {
      const title = (a.group && titles.get(a.group)) ?? 'Autres'
      const section = sections.find((s) => s.startsWith(`${title}\n`))
      expect(section, `no section "${title}"`).toBeDefined()
      expect(section, a.code).toContain(`| \`${a.code}\` |`)
    }
  })
})

/** CPN §1–§5 and pathway figures in the sign-off sheet must match the code. */
describe('clinical-content-to-validate.md — CPN values', () => {
  const P = COMPOSITE_ALERT_PARAMS

  it('names the pack version the code carries, in its header and at the signature', () => {
    expect(SHEET).toContain(`Statut du pack de contenu : **\`${CPN_CONTENT_VERSION}\`**`)
    expect(SHEET).toContain(`(doit être **\`${CPN_CONTENT_VERSION}\`**`)
    expect(SHEET).toContain(`Statut demandé au pack : \`${CPN_CONTENT_VERSION}\``)
  })

  it('states the FANC-4 windows of the schedule', () => {
    const [c1, ...rest] = SCHEDULE_FANC4
    const windows = [
      `${c1.code} < ${c1.saMax} SA`,
      ...rest.map((v) => `${v.code} ${v.saMin}–${v.saMax} SA`),
    ].join(' · ')
    expect(row('Calendrier de CPN')).toContain(windows)
  })

  it('states the composite and gestational-age rules of the alert engine', () => {
    const protein = `${DIPSTICK_ORDER.indexOf(P.preeclampsiaProteinuria) - 1}+`
    expect(row('Pré-éclampsie (composite)')).toContain(
      `TA ≥ ${P.preeclampsiaSystolic}/${P.preeclampsiaDiastolic} **ET** protéinurie ≥ **${protein}**`,
    )
    expect(row('Hauteur utérine')).toContain(`écart > **${P.huAgToleranceCm} cm**`)
    expect(row('Hauteur utérine')).toContain(`AG **${P.huAgSaMin}–${P.huAgSaMax} SA**`)
    expect(row('Bruits du cœur fœtal')).toContain(`AG ≥ **${P.fetalHeartAbsentFromSa} SA**`)
    expect(row('Mouvements actifs fœtaux')).toContain(`AG ≥ **${P.fetalMovementsAbsentFromSa} SA**`)
    expect(row('Âge maternel')).toContain(
      `< **${P.maternalAgeLow}** ans **ou** ≥ **${P.maternalAgeHigh}** ans`,
    )
    expect(row('Âge maternel')).toContain('| information')
    expect(row('Grande multiparité')).toContain(`gestité ≥ **${P.grandeMultipariteGestite}**`)
    expect(row('Grande multiparité')).toContain('| information')
  })

  it.each([
    ['Poids maternel', 'poids', 'kg'],
    ['Taille', 'taille', 'cm'],
    ['TA systolique', 'ta-systolique', 'mmHg'],
    ['TA diastolique', 'ta-diastolique', 'mmHg'],
    ['FCF', 'frequence-cardiaque-foetale', 'bpm'],
    ['Température', 'temperature', '°C'],
    ['Hauteur utérine', 'hauteur-uterine', 'cm'],
  ] as const)('§3 %s states the enforced input bound', (label, code, unit) => {
    const b = NUMERIC_BOUNDS[code]
    const line = SHEET.split('\n').find((l) => l.startsWith(`| ${label} |`) && l.split('|').length === 6)
    expect(line, `no §3 row "${label}"`).toBeDefined()
    const [, , min, max] = line!.split('|').map((c) => c.trim())
    expect(min.replace(` ${unit}`, '')).toBe(String(b.min))
    expect(max.replace(` ${unit}`, '')).toBe(String(b.max))
  })

  it('counts and names every danger sign that raises high risk', () => {
    const cpn = PROGRAM_CATALOG.find((p) => p.id === 'cpn')!
    const signs: string[] = []
    for (const r of cpn.transitionRules ?? []) {
      if (r.trigger === 'coded-answer' && r.whenConcept === 'signes-danger') signs.push(r.whenValue)
    }
    const line = row('Signes de danger')
    expect(line).toContain(`Un des ${signs.length} signes coché`)
    for (const sign of signs) {
      const label = getAnswer('VS_SIGNES_DANGER', sign)?.frLabel ?? ''
      expect(line.toLowerCase(), sign).toContain(label.split(/[\s/(]/)[0].toLowerCase())
    }
  })
})
