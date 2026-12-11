/**
 * Catalogue of performable clinical ACTS — the code master behind the `Procedure` entity. The act
 * is a clinical fact, its price a `Tariff` that a site sets and revises on its own; `tariffCode`
 * carries the link.
 *
 * ⛔ §7 — DRAFT CLINICAL CONTENT. This list is a starting selection of the acts a primary-care
 * centre or a district hospital commonly performs, and has NOT been validated by a qualified health
 * professional. It is safe as a data structure; it is not yet authoritative as a nomenclature. Treat
 * additions the same way.
 *
 * Source language = French, like `DEFAULT_TARIFFS` and `PROGRAM_CATALOG`: this is clinical catalogue
 * content, which the language rule exempts from the English-only repository rule. Do NOT translate these
 * labels without a §7 medical validation for the target deployment.
 *
 * ON EXTERNAL CODE SYSTEMS — `ichi` is present as a SLOT and left unset. WHO's International
 * Classification of Health Interventions is the geography-neutral successor to ICD-9-CM procedures
 * (positions the product as geography-neutral, which rules out CCAM as a default). Filling it
 * demands the real published codes; inventing plausible ones would produce a catalogue that looks
 * mapped and is not — a worse failure than an honest gap.
 */
import type { ProcedureCategory } from '@kenelafia/domain/entities'

export interface ProcedureCatalogEntry {
  /** Stable internal code — the value frozen onto a `Procedure` record. Never renumbered. */
  code: string
  /** French clinical label (frozen onto the record at capture time). */
  label: string
  category: ProcedureCategory
  /**
   * `Tariff.code` to bill when this act is recorded, when one applies. Absent = the act carries no
   * separate charge (it is covered by the consultation, or the site does not bill it).
   */
  tariffCode?: string
  /** WHO ICHI code. Intentionally unset — see the header note on external code systems. */
  ichi?: string
}

/**
 * Starter catalogue. Ordered by category then by frequency of use, because the picker renders in
 * this order and the commonest act should be the shortest to reach.
 */
export const PROCEDURE_CATALOG: readonly ProcedureCatalogEntry[] = [
  // ── Nursing acts — the highest-volume, least-documented family (the dressing room).
  {
    code: 'ACT-PANSEMENT',
    label: 'Pansement simple',
    category: 'nursing',
    tariffCode: 'ACTE-PANSEMENT',
  },
  { code: 'ACT-PANSEMENT-COMPLEXE', label: 'Pansement complexe / brûlure', category: 'nursing' },
  {
    code: 'ACT-INJECTION-IM',
    label: 'Injection intramusculaire',
    category: 'nursing',
    tariffCode: 'ACTE-INJECTION',
  },
  {
    code: 'ACT-INJECTION-IV',
    label: 'Injection intraveineuse',
    category: 'nursing',
    tariffCode: 'ACTE-INJECTION',
  },
  {
    code: 'ACT-INJECTION-SC',
    label: 'Injection sous-cutanée',
    category: 'nursing',
    tariffCode: 'ACTE-INJECTION',
  },
  { code: 'ACT-PERFUSION', label: 'Pose de perfusion', category: 'nursing' },
  { code: 'ACT-SONDAGE-URINAIRE', label: 'Sondage urinaire', category: 'nursing' },
  { code: 'ACT-SONDE-NASOGASTRIQUE', label: 'Pose de sonde nasogastrique', category: 'nursing' },
  { code: 'ACT-ABLATION-FILS', label: 'Ablation de fils', category: 'nursing' },
  { code: 'ACT-AEROSOL', label: 'Aérosolthérapie', category: 'nursing' },
  { code: 'ACT-OXYGENOTHERAPIE', label: 'Oxygénothérapie', category: 'nursing' },
  { code: 'ACT-TRANSFUSION', label: 'Transfusion sanguine', category: 'nursing' },

  // ── Minor surgery — done in a treatment room, not a theatre.
  { code: 'ACT-SUTURE', label: 'Suture de plaie', category: 'minor-surgery', tariffCode: 'ACTE-SUTURE' },
  { code: 'ACT-INCISION-DRAINAGE', label: 'Incision et drainage d’abcès', category: 'minor-surgery' },
  { code: 'ACT-PARAGE', label: 'Parage de plaie', category: 'minor-surgery' },
  {
    code: 'ACT-EXTRACTION-CORPS-ETRANGER',
    label: 'Extraction de corps étranger',
    category: 'minor-surgery',
  },
  { code: 'ACT-BIOPSIE-CUTANEE', label: 'Biopsie cutanée', category: 'minor-surgery' },
  { code: 'ACT-CIRCONCISION', label: 'Circoncision', category: 'minor-surgery' },
  { code: 'ACT-PONCTION-ASCITE', label: 'Ponction d’ascite', category: 'minor-surgery' },
  { code: 'ACT-PONCTION-PLEURALE', label: 'Ponction pleurale', category: 'minor-surgery' },
  { code: 'ACT-PONCTION-LOMBAIRE', label: 'Ponction lombaire', category: 'minor-surgery' },
  { code: 'ACT-PLATRE', label: 'Pose de plâtre / attelle', category: 'minor-surgery' },
  { code: 'ACT-REDUCTION-LUXATION', label: 'Réduction de luxation', category: 'minor-surgery' },

  // ── Theatre surgery.
  { code: 'ACT-CESARIENNE', label: 'Césarienne', category: 'surgery' },
  { code: 'ACT-LAPAROTOMIE', label: 'Laparotomie exploratrice', category: 'surgery' },
  { code: 'ACT-APPENDICECTOMIE', label: 'Appendicectomie', category: 'surgery' },
  { code: 'ACT-HERNIORRAPHIE', label: 'Cure de hernie', category: 'surgery' },
  { code: 'ACT-HYSTERECTOMIE', label: 'Hystérectomie', category: 'surgery' },
  {
    code: 'ACT-LAPAROTOMIE-GEU',
    label: 'Laparotomie pour grossesse extra-utérine',
    category: 'surgery',
  },
  { code: 'ACT-OSTEOSYNTHESE', label: 'Ostéosynthèse', category: 'surgery' },
  { code: 'ACT-AMPUTATION', label: 'Amputation', category: 'surgery' },
  {
    code: 'ACT-LAPAROTOMIE-OCCLUSION',
    label: 'Laparotomie pour occlusion intestinale',
    category: 'surgery',
  },

  // ── Obstetric acts.
  { code: 'ACT-ACCOUCHEMENT-VOIE-BASSE', label: 'Accouchement par voie basse', category: 'obstetric' },
  { code: 'ACT-DELIVRANCE-DIRIGEE', label: 'Délivrance dirigée', category: 'obstetric' },
  { code: 'ACT-DELIVRANCE-ARTIFICIELLE', label: 'Délivrance artificielle', category: 'obstetric' },
  { code: 'ACT-REVISION-UTERINE', label: 'Révision utérine', category: 'obstetric' },
  { code: 'ACT-EPISIOTOMIE', label: 'Épisiotomie', category: 'obstetric' },
  { code: 'ACT-SUTURE-PERINEE', label: 'Suture de déchirure périnéale', category: 'obstetric' },
  { code: 'ACT-VENTOUSE', label: 'Extraction par ventouse', category: 'obstetric' },
  { code: 'ACT-FORCEPS', label: 'Extraction par forceps', category: 'obstetric' },
  {
    code: 'ACT-AMNIOTOMIE',
    label: 'Amniotomie (rupture artificielle des membranes)',
    category: 'obstetric',
  },
  { code: 'ACT-REANIMATION-NEONATALE', label: 'Réanimation du nouveau-né', category: 'obstetric' },
  { code: 'ACT-AMIU', label: 'Aspiration manuelle intra-utérine (AMIU)', category: 'obstetric' },
  { code: 'ACT-POSE-DIU', label: 'Pose de dispositif intra-utérin', category: 'obstetric' },
  { code: 'ACT-RETRAIT-DIU', label: 'Retrait de dispositif intra-utérin', category: 'obstetric' },
  { code: 'ACT-POSE-IMPLANT', label: 'Pose d’implant contraceptif', category: 'obstetric' },
  { code: 'ACT-RETRAIT-IMPLANT', label: 'Retrait d’implant contraceptif', category: 'obstetric' },

  // ── Diagnostic acts performed at the bedside (imaging ORDERS live on `ImagingOrder`).
  {
    code: 'ACT-ECHO-OBSTETRICALE',
    label: 'Échographie obstétricale',
    category: 'diagnostic',
    tariffCode: 'ACTE-ECHO-OBST',
  },
  { code: 'ACT-ECHO-ABDOMINALE', label: 'Échographie abdominale', category: 'diagnostic' },
  { code: 'ACT-ECG', label: 'Électrocardiogramme', category: 'diagnostic' },
  {
    code: 'ACT-GLYCEMIE-CAPILLAIRE',
    label: 'Glycémie capillaire',
    category: 'diagnostic',
    tariffCode: 'EXAM-GLYCEMIE',
  },
  { code: 'ACT-FROTTIS-CERVICAL', label: 'Frottis cervico-utérin', category: 'diagnostic' },
  { code: 'ACT-IVA', label: 'Inspection visuelle à l’acide acétique (IVA)', category: 'diagnostic' },

  // ── Emergency / resuscitation.
  { code: 'ACT-REANIMATION-CARDIO', label: 'Réanimation cardio-respiratoire', category: 'emergency' },
  { code: 'ACT-INTUBATION', label: 'Intubation orotrachéale', category: 'emergency' },
  { code: 'ACT-DRAINAGE-THORACIQUE', label: 'Drainage thoracique', category: 'emergency' },
  { code: 'ACT-LAVAGE-GASTRIQUE', label: 'Lavage gastrique', category: 'emergency' },
] as const

const BY_CODE = new Map<string, ProcedureCatalogEntry>(PROCEDURE_CATALOG.map((p) => [p.code, p]))

export function findProcedure(code: string): ProcedureCatalogEntry | undefined {
  return BY_CODE.get(code)
}

/**
 * Accent- and case-insensitive search over labels and codes.
 *
 * Normalises with NFD + combining-mark stripping because the labels are French and the clinician
 * types on whatever keyboard the workstation has: "episiotomie" must find « Épisiotomie ». Without
 * this, half the obstetric catalogue is unreachable from a keyboard with no dead keys.
 */
export function searchProcedures(query: string): ProcedureCatalogEntry[] {
  const q = normalizeForSearch(query)
  if (q.length === 0) return [...PROCEDURE_CATALOG]
  return PROCEDURE_CATALOG.filter(
    (p) => normalizeForSearch(p.label).includes(q) || normalizeForSearch(p.code).includes(q),
  )
}

function normalizeForSearch(value: string): string {
  return (
    value
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      // Typographic apostrophe (U+2019) is what the labels use; keyboards produce U+0027.
      .replace(/’/g, "'")
      .toLowerCase()
      .trim()
  )
}
