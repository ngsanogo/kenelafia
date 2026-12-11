import type { AllergyCategory } from '../entities'
import type { DrugClass } from './drugClasses'

/**
 * Common allergen catalog — primary-care starter set (FHIR AllergyIntolerance substance).
 *
 * ⛔ §7 STOP POINT. Reference data only — NOT clinically validated. Every site must review and adapt
 * before real use. `code` is the stable local identity; labels are French (clinical working language).
 *
 * This file carries more than labels: `classes` and `dciTokens` bridge this catalog to the
 * medication catalog, letting a prescription be checked against a patient's allergies.
 * The bridge is DATA on purpose, projected into the SIGNED content pack (`registry.ts`): a
 * clinician's correction is a re-signature (`pnpm content:sign`), not an application release —
 * clinical assertions must be correctable by the people qualified to correct them.
 */

export interface AllergenDef {
  code: string
  frLabel: string
  category: AllergyCategory
  keywords?: string[]
  /**
   * Families of `drugClasses` this allergy contraindicates: a prescribed line is flagged when its
   * medicine belongs to one of them. Absent where the record names one molecule and not a family
   * (`dciTokens` then matches it), and on non-medication allergens.
   *
   * ⛔ EVERY FAMILY IS A CLINICAL ASSERTION AWAITING VALIDATION (§7). "Allergic to sulfonamides
   * contraindicates sulfadoxine-pyrimethamine" is a statement a clinician signs, not a developer.
   */
  classes?: readonly DrugClass[]
  /**
   * INN tokens (lowercase, diacritic-free) matched against the text of a prescribed line: the way a
   * named molecule is recognised, on a catalogue line and on a free-text one.
   *
   * A textual match cannot see a family. On a line whose medicine is not placed in any family list
   * (free text, or a catalogue entry without `classes`), the ABSENCE of a match is therefore
   * reported as unverifiable rather than as safe.
   */
  dciTokens?: readonly string[]
}

export const ALLERGEN_CATALOG: readonly AllergenDef[] = [
  // Medications
  {
    code: 'PENICILLINE',
    frLabel: 'Pénicilline',
    category: 'medication',
    keywords: ['penicilline', 'benzylpenicilline'],
    // Deliberately the family, not one molecule: someone recorded as "allergic to penicillin" is
    // the broad statement, and it must cover amoxicillin.
    classes: ['penicillin'],
    dciTokens: ['penicilline', 'benzylpenicilline', 'amoxicilline', 'ampicilline', 'cloxacilline'],
  },
  {
    code: 'AMOXICILLINE',
    frLabel: 'Amoxicilline',
    category: 'medication',
    keywords: ['amoxicilline', 'augmentin'],
    // The named substance only, plus its clavulanate combination. NOT widened to the penicillin
    // family: a record naming one molecule is not a record naming the family, and widening it here
    // would silently rewrite what the clinician wrote. Cross-reactivity within penicillins is a
    // clinical question (§7) — if the answer is "widen it", a `classes` entry is added, and the
    // pack is re-signed.
    dciTokens: ['amoxicilline'],
  },
  {
    code: 'AMPICILLINE',
    frLabel: 'Ampicilline',
    category: 'medication',
    keywords: ['ampicilline'],
    dciTokens: ['ampicilline'],
  },
  {
    code: 'COTRIMOXAZOLE',
    frLabel: 'Sulfaméthoxazole + triméthoprime (Bactrim®)',
    category: 'medication',
    keywords: ['bactrim', 'cotrimoxazole', 'sulfamide'],
    dciTokens: ['cotrimoxazole', 'sulfamethoxazole', 'trimethoprime'],
  },
  {
    code: 'SULFAMIDES',
    frLabel: 'Sulfamides',
    category: 'medication',
    keywords: ['sulfamide', 'sulfonamide'],
    // The family holds the antibacterial sulfonamides AND the antimalarial one — this is the one
    // that matters most here: sulfadoxine + pyrimethamine, i.e. malaria IPT in pregnancy, one of
    // the most frequently issued prescriptions in this deployment context. A family that left it
    // out would look thorough and miss the commonest real exposure.
    classes: ['sulfonamide'],
    dciTokens: ['sulfamethoxazole', 'sulfadoxine', 'sulfadiazine', 'sulfasalazine'],
  },
  {
    code: 'AINS',
    frLabel: 'Anti-inflammatoires non stéroïdiens (AINS)',
    category: 'medication',
    keywords: ['ibuprofene', 'diclofenac', 'ains'],
    // Salicylates are included because NSAID/aspirin cross-reactivity is a recognised phenomenon,
    // not an oversight — the reciprocal link sits on ASPIRINE.
    classes: ['nsaid', 'analgesic-salicylate'],
    dciTokens: ['ibuprofene', 'diclofenac', 'aspirine', 'acide acetylsalicylique', 'indometacine'],
  },
  {
    code: 'ASPIRINE',
    frLabel: 'Acide acétylsalicylique (aspirine)',
    category: 'medication',
    keywords: ['aspirine', 'aas'],
    // The INN tokens reach the low-dose antiplatelet packaging too: the same molecule, which the
    // analgesic-salicylate family leaves out on purpose.
    classes: ['analgesic-salicylate', 'nsaid'],
    dciTokens: ['aspirine', 'acide acetylsalicylique'],
  },
  {
    code: 'CODEINE',
    frLabel: 'Codéine / opioïdes',
    category: 'medication',
    keywords: ['codeine', 'morphine', 'opioide'],
    // The family covers morphine and tramadol; the tokens reach codeine sold as an antitussive.
    classes: ['opioid'],
    dciTokens: ['codeine', 'morphine', 'tramadol'],
  },
  {
    code: 'LIDOCAINE',
    frLabel: 'Lidocaïne / anesthésiques locaux',
    category: 'medication',
    keywords: ['lidocaine', 'xylocaine'],
    // The tokens reach lidocaine whatever it is given for (antiarrhythmic, topical forms).
    classes: ['amide-local-anaesthetic'],
    dciTokens: ['lidocaine', 'xylocaine'],
  },
  // Foods
  {
    code: 'ARACHIDE',
    frLabel: 'Arachide',
    category: 'food',
    keywords: ['cacahuete', 'peanut'],
  },
  {
    code: 'LAIT-VACHE',
    frLabel: 'Lait de vache',
    category: 'food',
    keywords: ['lactose', 'lait'],
  },
  {
    code: 'OEUFS',
    frLabel: 'Œufs',
    category: 'food',
    keywords: ['oeuf'],
  },
  {
    code: 'POISSON',
    frLabel: 'Poisson',
    category: 'food',
    keywords: ['poisson', 'fruits de mer'],
  },
  {
    code: 'BLE',
    frLabel: 'Blé / gluten',
    category: 'food',
    keywords: ['gluten', 'ble'],
  },
  // Environment / biologic
  {
    code: 'LATEX',
    frLabel: 'Latex',
    category: 'environment',
    keywords: ['latex', 'gants'],
  },
  {
    code: 'POILS-ANIMAUX',
    frLabel: 'Poils / squames animaux',
    category: 'environment',
    keywords: ['poils', 'chat', 'chien'],
  },
  {
    code: 'POUSIERE',
    frLabel: 'Poussière / acariens',
    category: 'environment',
    keywords: ['acariens', 'poussiere'],
  },
  {
    code: 'PIQUES-INSECTES',
    frLabel: 'Piqûres d’insectes (abeilles, guêpes…)',
    category: 'biologic',
    keywords: ['abeille', 'guepe', 'venin'],
  },
  {
    code: 'AUTRE',
    frLabel: 'Autre (préciser)',
    category: 'other',
    keywords: [],
  },
] as const

const BY_CODE = new Map(ALLERGEN_CATALOG.map((a) => [a.code, a]))

export function getAllergen(code: string): AllergenDef | undefined {
  return BY_CODE.get(code)
}

export function allergenLabel(code: string, customLabel?: string): string {
  if (code === 'AUTRE' && customLabel?.trim()) return customLabel.trim()
  return getAllergen(code)?.frLabel ?? customLabel?.trim() ?? code
}
