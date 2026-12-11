import type { MedicationForm } from './entities'
import type { DrugClass } from './reference/drugClasses'

/**
 * Convenience medication catalog to compose a prescription without retyping everything.
 *
 * ⛔⛔ §7 STOP POINT (MEDICAL LOGIC) — MUST BE VALIDATED BY A CLINICIAN BEFORE ANY REAL USE.
 * This list is raw REFERENCE DATA: international nonproprietary name (INN), galenic form and usual
 * PACKAGING strength. It encodes and suggests:
 *   • NO posology (dose, frequency, duration) — entirely entered by the prescriber;
 *   • NO indication, contraindication, precaution or interaction;
 *   • NO weight/age computation.
 * It has NOT been reviewed by a health professional. Every site must REVIEW it, ADAPT it to its
 * formulary and have it clinically VALIDATED. `code` is a stable local identifier (not a regulatory
 * code); strengths are only entry defaults, editable line by line.
 *
 * ORIGIN. Which medicines are listed, and their usual strengths, draw on the WHO electronic
 * Essential Medicines List: "WHO electronic Essential Medicines List (eEML), World Health
 * Organization, 2020. https://list.essentialmeds.org/ (beta version 1.0). Licence: CC BY 3.0 IGO."
 * (https://creativecommons.org/licenses/by/3.0/igo/). Changes were made: a short selection for primary care, French names, the project's own local
 * codes and display groups, and entries the list does not hold. This is an adaptation of an
 * original work by World Health Organization (WHO). Views and opinions expressed in the adaptation
 * are the sole responsibility of the author or authors of the adaptation and are not endorsed by
 * World Health Organization (WHO). This translation was not created by the World Health
 * Organization (WHO). WHO is not responsible for the content or accuracy of this translation. The
 * original English edition shall be the binding and authentic edition.
 *
 * Data content (INN, category) is kept in French — the clinical working language — exactly like the
 * other embedded catalogs (see reference/examCatalog). Only the code (comments, identifiers, enum
 * codes) is English, per the project language rule; user-facing UI chrome text goes through i18n.
 */
export interface MedicationCatalogItem {
  /** Stable local identifier (not a regulatory code). */
  code: string
  /** International nonproprietary name (active ingredient), clinical working language. */
  dci: string
  form: MedicationForm
  /** Usual packaging strength / concentration (entry default, editable). */
  strength?: string
  /** Therapeutic class — DISPLAY GROUPING only (not a prescribing rule). */
  category: string
  /**
   * The families of `reference/drugClasses` this medicine belongs to: what the allergy, pregnancy
   * and interaction rules match on. An empty list says it was placed and belongs to none of them.
   * ABSENT where nobody has placed the medicine yet: the line is then matched by INN only, and the
   * allergy check reports it as unverifiable instead of clearing it. ⛔ §7 — each entry is a clinical
   * assertion awaiting validation.
   */
  classes?: readonly DrugClass[]
}

/**
 * Synthetic seed (TO BE VALIDATED). Deliberately short and generic: it demonstrates assisted entry,
 * it is not an exhaustive formulary. No real patient data, no dosing advice.
 */
export const MEDICATION_CATALOG: readonly MedicationCatalogItem[] = [
  // Analgesics / antipyretics
  {
    code: 'PARA-500',
    classes: [],
    dci: 'Paracétamol',
    form: 'tablet',
    strength: '500 mg',
    category: 'Antalgique / antipyrétique',
  },
  {
    code: 'PARA-SIROP',
    classes: [],
    dci: 'Paracétamol',
    form: 'syrup',
    strength: '120 mg/5 mL',
    category: 'Antalgique / antipyrétique',
  },
  {
    code: 'IBUP-400',
    classes: ['nsaid'],
    dci: 'Ibuprofène',
    form: 'tablet',
    strength: '400 mg',
    category: 'Anti-inflammatoire (AINS)',
  },
  {
    code: 'ASA-500',
    classes: ['analgesic-salicylate'],
    dci: 'Acide acétylsalicylique',
    form: 'tablet',
    strength: '500 mg',
    category: 'Antalgique / antipyrétique',
  },
  {
    // Keeps the CODEINE allergen reachable: the one opioid of this short list.
    code: 'PARA-COD',
    classes: ['opioid'],
    dci: 'Paracétamol + Codéine',
    form: 'tablet',
    strength: '500/30 mg',
    category: 'Antalgique (palier 2)',
  },

  // Antimalarials
  {
    code: 'ACT-AL',
    classes: [],
    dci: 'Artéméther + Luméfantrine',
    form: 'tablet',
    strength: '20/120 mg',
    category: 'Antipaludéen (CTA)',
  },
  {
    code: 'ACT-ASAQ',
    classes: [],
    dci: 'Artésunate + Amodiaquine',
    form: 'tablet',
    category: 'Antipaludéen (CTA)',
  },
  {
    code: 'ARTESUNATE-INJ',
    classes: [],
    dci: 'Artésunate',
    form: 'injectable',
    strength: '60 mg',
    category: 'Antipaludéen (grave)',
  },
  {
    code: 'SP',
    classes: ['sulfonamide'],
    dci: 'Sulfadoxine + Pyriméthamine',
    form: 'tablet',
    strength: '500/25 mg',
    category: 'Antipaludéen (TPI)',
  },

  // Antibiotics
  {
    code: 'AMOX-500',
    classes: ['penicillin'],
    dci: 'Amoxicilline',
    form: 'capsule',
    strength: '500 mg',
    category: 'Antibiotique (bêta-lactamine)',
  },
  {
    code: 'AMOX-SUSP',
    classes: ['penicillin'],
    dci: 'Amoxicilline',
    form: 'syrup',
    strength: '250 mg/5 mL',
    category: 'Antibiotique (bêta-lactamine)',
  },
  {
    code: 'AMOXCLAV',
    classes: ['penicillin'],
    dci: 'Amoxicilline + Acide clavulanique',
    form: 'tablet',
    strength: '500/125 mg',
    category: 'Antibiotique (bêta-lactamine)',
  },
  {
    // Keeps the AMPICILLINE allergen reachable, and lets a penicillin allergy oppose it too.
    code: 'AMPI-INJ',
    classes: ['penicillin'],
    dci: 'Ampicilline',
    form: 'injectable',
    strength: '1 g',
    category: 'Antibiotique (bêta-lactamine)',
  },
  {
    code: 'COTRIMOX',
    classes: ['sulfonamide'],
    dci: 'Cotrimoxazole (Sulfaméthoxazole + Triméthoprime)',
    form: 'tablet',
    strength: '400/80 mg',
    category: 'Antibiotique',
  },
  {
    code: 'METRO-500',
    dci: 'Métronidazole',
    form: 'tablet',
    strength: '500 mg',
    category: 'Antibiotique / antiparasitaire',
  },
  {
    code: 'CIPRO-500',
    classes: ['fluoroquinolone'],
    dci: 'Ciprofloxacine',
    form: 'tablet',
    strength: '500 mg',
    category: 'Antibiotique (fluoroquinolone)',
  },
  {
    code: 'CEFTRIAX-INJ',
    classes: [],
    dci: 'Ceftriaxone',
    form: 'injectable',
    strength: '1 g',
    category: 'Antibiotique (céphalosporine)',
  },
  {
    // Keeps the LIDOCAINE allergen reachable. An amide local anaesthetic, a primary-care staple
    // for suturing and minor procedures.
    code: 'LIDO-INJ',
    classes: ['amide-local-anaesthetic'],
    dci: 'Lidocaïne',
    form: 'injectable',
    strength: '1 %',
    category: 'Anesthésique local',
  },

  // Antiparasitics / deworming
  {
    code: 'ALBEND-400',
    classes: ['benzimidazole'],
    dci: 'Albendazole',
    form: 'tablet',
    strength: '400 mg',
    category: 'Antiparasitaire (déparasitage)',
  },
  {
    code: 'MEBEND-100',
    classes: ['benzimidazole'],
    dci: 'Mébendazole',
    form: 'tablet',
    strength: '100 mg',
    category: 'Antiparasitaire (déparasitage)',
  },

  // Pregnancy / nutrition (ANC supplementation)
  {
    code: 'FER-FOL',
    dci: 'Fer + Acide folique',
    form: 'tablet',
    strength: '60 mg / 0,4 mg',
    category: 'Supplémentation (grossesse)',
  },
  {
    code: 'FOLATE-5',
    classes: [],
    dci: 'Acide folique',
    form: 'tablet',
    strength: '5 mg',
    category: 'Supplémentation',
  },

  // Digestive
  {
    code: 'ORS',
    dci: 'Sels de réhydratation orale (SRO)',
    form: 'solution',
    strength: 'sachet',
    category: 'Réhydratation',
  },
  {
    code: 'ZINC-20',
    classes: [],
    dci: 'Sulfate de zinc',
    form: 'tablet',
    strength: '20 mg',
    category: 'Digestif (diarrhée)',
  },
  {
    code: 'OMEPRAZOLE-20',
    classes: [],
    dci: 'Oméprazole',
    form: 'capsule',
    strength: '20 mg',
    category: 'Digestif (IPP)',
  },

  // Respiratory / allergy
  {
    code: 'SALBUTAMOL-INH',
    classes: [],
    dci: 'Salbutamol',
    form: 'solution',
    strength: '100 µg/dose',
    category: 'Respiratoire (bronchodilatateur)',
  },
  {
    code: 'CETIRIZINE-10',
    classes: [],
    dci: 'Cétirizine',
    form: 'tablet',
    strength: '10 mg',
    category: 'Antihistaminique',
  },

  // Chronic
  {
    code: 'AMLODIPINE-5',
    classes: [],
    dci: 'Amlodipine',
    form: 'tablet',
    strength: '5 mg',
    category: 'Antihypertenseur',
  },
  {
    code: 'METFORMINE-500',
    classes: [],
    dci: 'Metformine',
    form: 'tablet',
    strength: '500 mg',
    category: 'Antidiabétique',
  },
] as const

const BY_CODE = new Map(MEDICATION_CATALOG.map((m) => [m.code, m]))

/** Catalog medication by code, or `undefined`. */
export function getMedication(code: string): MedicationCatalogItem | undefined {
  return BY_CODE.get(code)
}

/**
 * Simple substring search (INN or category), case/accent-insensitive. Entry aid — never a clinical
 * filter.
 */
export function searchMedications(query: string, limit = 20): MedicationCatalogItem[] {
  const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  const q = norm(query.trim())
  if (!q) return MEDICATION_CATALOG.slice(0, limit)
  return MEDICATION_CATALOG.filter((m) => norm(m.dci).includes(q) || norm(m.category).includes(q)).slice(
    0,
    limit,
  )
}
