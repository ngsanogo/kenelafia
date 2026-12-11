/**
 * STARTER tariff grid — SEED data, not a fixed truth. Each site MUST adjust its prices
 * (Billing menu → tariff grid). These values are indicative orders of magnitude for the default demo catalog
 * (FCFA); they are NEITHER an official fee schedule NOR medical logic. The seed never overwrites an
 * existing tariff (idempotent by `code`) — see `repo/billing.ts`.
 *
 * Source language = French (like `MODULE_CATALOG`/`PROGRAM_CATALOG`): no runtime i18n on embedded data.
 * A tariff remains editable/renamable by the site after seeding.
 */
import type { TariffCategory } from './entities'

export interface DefaultTariff {
  code: string
  label: string
  category: TariffCategory
  priceXof: number
}

/** Common seed acts. INTEGER FCFA prices — review per site before any real collection. */
export const DEFAULT_TARIFFS: readonly DefaultTariff[] = [
  {
    code: 'CONSULT-GEN',
    label: 'Consultation de médecine générale',
    category: 'consultation',
    priceXof: 2000,
  },
  {
    code: 'CONSULT-CPN',
    label: 'Consultation prénatale (CPN)',
    category: 'consultation',
    priceXof: 1500,
  },
  { code: 'CONSULT-SPEC', label: 'Consultation spécialisée', category: 'consultation', priceXof: 5000 },
  { code: 'ACTE-PANSEMENT', label: 'Pansement simple', category: 'procedure', priceXof: 1000 },
  { code: 'ACTE-INJECTION', label: 'Injection', category: 'procedure', priceXof: 500 },
  { code: 'ACTE-SUTURE', label: 'Suture', category: 'procedure', priceXof: 3000 },
  { code: 'ACTE-ECHO-OBST', label: 'Échographie obstétricale', category: 'procedure', priceXof: 7500 },
  { code: 'EXAM-GLYCEMIE', label: 'Glycémie capillaire', category: 'investigation', priceXof: 1000 },
  {
    code: 'EXAM-TDR-PALU',
    label: 'Test de diagnostic rapide du malaria',
    category: 'investigation',
    priceXof: 1000,
  },
  { code: 'EXAM-GROUPAGE', label: 'Groupage sanguin', category: 'investigation', priceXof: 2000 },
  {
    code: 'MED-GENERIC',
    label: 'Médicament (tarif générique)',
    category: 'medication',
    priceXof: 500,
  },
  { code: 'MED-PARA-500', label: 'Paracétamol 500 mg', category: 'medication', priceXof: 75 },
  { code: 'MED-PARA-SIROP', label: 'Paracétamol sirop', category: 'medication', priceXof: 1500 },
  { code: 'MED-AMOX-500', label: 'Amoxicilline 500 mg', category: 'medication', priceXof: 120 },
  { code: 'MED-ACT-AL', label: 'ACT Artéméther-Luméfantrine', category: 'medication', priceXof: 2500 },
  {
    code: 'MED-COTRIMOX',
    label: 'Triméthoprime-Sulfaméthoxazole',
    category: 'medication',
    priceXof: 100,
  },
  { code: 'MED-ORS', label: 'SRO (sels de réhydratation orale)', category: 'medication', priceXof: 250 },
] as const
