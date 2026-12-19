import { describe, expect, it } from 'vitest'
import { fr } from './fr'
import { en } from './en'

/**
 * The screens a clinician reads in a working day speak a clinician's language.
 *
 * Words that describe how the software works (synchronisation, packs, seals, local storage,
 * coded fields) once reached the desk, the chart, the visit, the prescription and the agenda.
 * They mean nothing to a physician, and some read as a promise that the app checked something
 * medical: « Sceau vérifié » next to a prescription, « Contrôle assisté — ce que l'application
 * vérifie » with every check switched off. This sweep keeps them out of those screens.
 *
 * Technical words stay where a technical reader goes: the administrator's settings, the
 * server's health, research exports.
 */

const CLINICIAN_SCREENS = [
  'app',
  'install',
  'common',
  'nav',
  'topBar',
  'shortcuts',
  'commandPalette',
  'home',
  'errors',
  'lock',
  'patient',
  'pathway',
  'pregnancy',
  'agenda',
  'appointment',
  'waitlist',
  'waitingRoom',
  'worklist',
  'timeline',
  'documents',
  'reports',
  'certificates',
  'attachments',
  'syncStatus',
  'summary',
  'clinical',
  'encounter',
  'help',
  'helpCentre',
  'imaging',
  'procedures',
  'immunization',
  'delivery',
  'growth',
  'allergy',
  'history',
  'prescription',
] as const

/** Technical words, and wording that suggests the app vouches for something medical. */
const DEVELOPER_FR: readonly RegExp[] = [
  /synchronis/i,
  /\bsync\b/i,
  /\bpack\b/i,
  /\bsceau\b|scellé/i,
  /intégrité/i,
  /\bcodée?s?\b/i,
  /\b(?:données|stockage|travail|modifications|configuration) locale?s?\b/i,
  /\bpurg/i,
  /embarqu/i,
  /\bHS\b/,
  /\bDocs\b/,
  /palette de commandes/i,
  /contrôle assisté|contrôle de sécurité|ce que l’application vérifie/i,
  /\bcatalogue\b/i,
  /\bcontexte patient\b/i,
  /\bmodule\b/i,
  /\bboot\b|\buuid\b|\bETL\b|WGS84|\bPWA\b/,
]

const DEVELOPER_EN: readonly RegExp[] = [
  /\bsync(?:ed|ing|s)?\b|synchronis/i,
  /\bpack\b/i,
  /\bseal(?:ed)?\b/i,
  /integrity/i,
  /\blocal (?:data|storage|work|changes)\b/i,
  /\bcatalogue\b/i,
  /assisted check|safety check|what the app verifies/i,
]

type Rec = Record<string, unknown>

/** Every text under a key, with its path. A function's source holds each of its branches. */
function texts(value: unknown, path: string): [string, string][] {
  if (typeof value === 'string') return [[path, value]]
  if (typeof value === 'function') return [[path, String(value)]]
  if (Array.isArray(value)) return value.flatMap((v, i) => texts(v, `${path}[${i}]`))
  if (value && typeof value === 'object') {
    return Object.entries(value as Rec).flatMap(([k, v]) => texts(v, `${path}.${k}`))
  }
  return []
}

function offending(bundle: Rec, words: readonly RegExp[]): string[] {
  return CLINICIAN_SCREENS.flatMap((ns) => texts(bundle[ns], ns))
    .filter(([, text]) => words.some((w) => w.test(text)))
    .map(([path, text]) => `${path}: ${text}`)
}

describe('the screens of a clinician’s day speak a clinician’s language', () => {
  it('reads every namespace it names', () => {
    for (const ns of CLINICIAN_SCREENS) expect(fr[ns], ns).toBeTruthy()
    expect(CLINICIAN_SCREENS.flatMap((ns) => texts(fr[ns], ns)).length).toBeGreaterThan(1500)
  })

  it('in French', () => {
    expect(offending(fr as unknown as Rec, DEVELOPER_FR)).toEqual([])
  })

  it('in English', () => {
    expect(offending(en as unknown as Rec, DEVELOPER_EN)).toEqual([])
  })

  it('counting in words, never « (s) », on every screen', () => {
    // A field that takes one name or several, and an alert's text that is reread with its rules.
    const notACount = new Set(['patient.given', 'clinical.alerts.signesDanger'])
    for (const bundle of [fr, en] as unknown as Rec[]) {
      const left = Object.keys(bundle)
        .flatMap((ns) => texts(bundle[ns], ns))
        .filter(([path, text]) => /\((?:s|es)\)/.test(text) && !notACount.has(path))
        .map(([path]) => path)
      expect(left).toEqual([])
    }
  })
})
