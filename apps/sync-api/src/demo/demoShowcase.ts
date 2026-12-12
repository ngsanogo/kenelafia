/**
 * Fictional bookable facilities for the local demo directory (no real phones). Each publishes the
 * synced desks data a real site would; nobody signs in. Coordinates match the named neighbourhood.
 */
import { createHash, randomBytes } from 'node:crypto'
import type pg from 'pg'
import {
  DEFAULT_BOOKING_POLICY,
  hashPassword,
  type AcceptedPaymentMethod,
  type BookingPolicy,
  type IsoWeekday,
  type Specialty,
  type WeeklyRange,
} from '@kenelafia/api-contract'
import { requirePayloadKeyring } from '../config.js'
import { encryptPayload } from '../crypto/payloadCrypto.js'
import { withTenant } from '../db/db.js'
import { log } from '../runtime/observability.js'
import { serializeHlc } from '../sync/serverHlc.js'

interface ShowcaseClinician {
  key: string
  name: string
  role: 'Physician' | 'Midwife' | 'Nurse'
  specialty: Specialty
  languages: readonly string[]
  presentation?: string
  /** Opening ranges; the facility's hours when absent. */
  weekly?: readonly WeeklyRange[]
}

interface ShowcaseMotive {
  key: string
  label: string
  durationMinutes: number
  audience: 'public' | 'returning'
  priceXof: number
  /** Clinician keys; every clinician of the facility when absent. */
  clinicians?: readonly string[]
  instructions?: string
}

export interface ShowcaseFacility {
  siteId: string
  name: string
  codePrefix: string
  city: string
  timeZone: string
  address: string
  latitude: number
  longitude: number
  presentation: string
  accessInfo?: string
  paymentMethods: readonly AcceptedPaymentMethod[]
  clinicians: readonly ShowcaseClinician[]
  motives: readonly ShowcaseMotive[]
}

const WEEKDAYS: readonly IsoWeekday[] = [1, 2, 3, 4, 5]

/** Monday to Friday 8:00–12:30 and 14:30–17:30, Saturday morning. */
const WEEKDAYS_AND_SATURDAY: readonly WeeklyRange[] = [
  ...WEEKDAYS.flatMap((weekday) => [
    { weekday, start: '08:00', end: '12:30' },
    { weekday, start: '14:30', end: '17:30' },
  ]),
  { weekday: 6, start: '08:00', end: '12:00' },
]

/** Monday to Friday, mornings only. */
const MORNINGS: readonly WeeklyRange[] = WEEKDAYS.map((weekday) => ({
  weekday,
  start: '08:00',
  end: '13:00',
}))

/** Tuesday and Thursday afternoons, for a visiting specialist. */
const TWO_AFTERNOONS: readonly WeeklyRange[] = ([2, 4] as const).map((weekday) => ({
  weekday,
  start: '14:00',
  end: '18:00',
}))

export const DEMO_SHOWCASE: readonly ShowcaseFacility[] = [
  {
    siteId: 'demo-flamboyants',
    name: 'Cabinet médical Les Flamboyants',
    codePrefix: 'FLA',
    city: 'Bamako',
    timeZone: 'Africa/Bamako',
    address: 'Badalabougou Est, rue 136',
    latitude: 12.6262,
    longitude: -7.9941,
    presentation:
      'Médecine générale pour toute la famille, certificats et suivi des maladies chroniques (tension, diabète).',
    accessInfo: 'Deuxième rue après le pont des Martyrs, portail vert.',
    paymentMethods: ['cash', 'mobile-money', 'insurance'],
    clinicians: [
      {
        key: 'sangare',
        name: 'Dr Awa Sangaré',
        role: 'Physician',
        specialty: 'general-practice',
        languages: ['fr', 'bm'],
      },
      {
        key: 'maiga',
        name: 'Dr Ibrahim Maïga',
        role: 'Physician',
        specialty: 'general-practice',
        languages: ['fr', 'bm', 'en'],
      },
    ],
    motives: [
      { key: 'consult', label: 'Consultation', durationMinutes: 20, audience: 'public', priceXof: 5000 },
      {
        key: 'control',
        label: 'Consultation de contrôle',
        durationMinutes: 15,
        audience: 'returning',
        priceXof: 3000,
      },
      {
        key: 'certificate',
        label: 'Certificat médical',
        durationMinutes: 15,
        audience: 'public',
        priceXof: 5000,
        instructions: 'Apportez une pièce d’identité.',
      },
    ],
  },
  {
    siteId: 'demo-nyeta',
    name: 'Centre de santé Nyèta',
    codePrefix: 'NYE',
    city: 'Bamako',
    timeZone: 'Africa/Bamako',
    address: 'Lafiabougou, près du marché',
    latitude: 12.6431,
    longitude: -8.0476,
    presentation:
      'Centre de santé de quartier : consultations, suivi de grossesse, vaccination des enfants et soins infirmiers.',
    paymentMethods: ['cash', 'mobile-money'],
    clinicians: [
      {
        key: 'coulibaly',
        name: 'Dr Moussa Coulibaly',
        role: 'Physician',
        specialty: 'general-practice',
        languages: ['fr', 'bm'],
      },
      {
        key: 'diallo',
        name: 'Kadiatou Diallo, sage-femme',
        role: 'Midwife',
        specialty: 'midwifery',
        languages: ['fr', 'bm', 'ff'],
        presentation: 'Consultations prénatales et postnatales, planification familiale.',
      },
      {
        key: 'traore',
        name: 'Seydou Traoré, infirmier',
        role: 'Nurse',
        specialty: 'nursing',
        languages: ['fr', 'bm'],
        weekly: MORNINGS,
      },
    ],
    motives: [
      {
        key: 'consult',
        label: 'Consultation',
        durationMinutes: 15,
        audience: 'public',
        priceXof: 2000,
        clinicians: ['coulibaly'],
      },
      {
        key: 'cpn',
        label: 'Consultation prénatale',
        durationMinutes: 30,
        audience: 'public',
        priceXof: 1500,
        clinicians: ['diallo'],
        instructions: 'Apportez votre carnet de grossesse.',
      },
      {
        key: 'vaccination',
        label: 'Vaccination de l’enfant',
        durationMinutes: 15,
        audience: 'public',
        priceXof: 500,
        clinicians: ['traore'],
        instructions: 'Apportez le carnet de vaccination de l’enfant.',
      },
      {
        key: 'dressing',
        label: 'Pansement',
        durationMinutes: 15,
        audience: 'returning',
        priceXof: 1000,
        clinicians: ['traore'],
      },
    ],
  },
  {
    siteId: 'demo-sinignesigi',
    name: 'Clinique Sinignèsigi',
    codePrefix: 'SIN',
    city: 'Bamako',
    timeZone: 'Africa/Bamako',
    address: 'ACI 2000, avenue du Mali',
    latitude: 12.6298,
    longitude: -8.0284,
    presentation: 'Pédiatrie, médecine interne et gynécologie, sur rendez-vous.',
    paymentMethods: ['cash', 'mobile-money', 'insurance'],
    clinicians: [
      {
        key: 'toure',
        name: 'Dr Fatoumata Touré',
        role: 'Physician',
        specialty: 'pediatrics',
        languages: ['fr', 'bm'],
      },
      {
        key: 'keita',
        name: 'Dr Bakary Keïta',
        role: 'Physician',
        specialty: 'internal-medicine',
        languages: ['fr', 'en'],
      },
      {
        key: 'dembele',
        name: 'Dr Mariam Dembélé',
        role: 'Physician',
        specialty: 'obstetrics-gynecology',
        languages: ['fr', 'bm'],
        weekly: TWO_AFTERNOONS,
      },
    ],
    motives: [
      {
        key: 'pediatrics',
        label: 'Consultation de pédiatrie',
        durationMinutes: 30,
        audience: 'public',
        priceXof: 10000,
        clinicians: ['toure'],
      },
      {
        key: 'internal',
        label: 'Consultation de médecine interne',
        durationMinutes: 30,
        audience: 'public',
        priceXof: 15000,
        clinicians: ['keita'],
      },
      {
        key: 'gyneco',
        label: 'Consultation de gynécologie',
        durationMinutes: 30,
        audience: 'public',
        priceXof: 15000,
        clinicians: ['dembele'],
      },
      {
        key: 'control',
        label: 'Consultation de contrôle',
        durationMinutes: 15,
        audience: 'returning',
        priceXof: 7500,
      },
    ],
  },
  {
    siteId: 'demo-sourire-du-fleuve',
    name: 'Cabinet dentaire Sourire du Fleuve',
    codePrefix: 'SDF',
    city: 'Bamako',
    timeZone: 'Africa/Bamako',
    address: 'Hippodrome, rue 330',
    latitude: 12.6512,
    longitude: -7.9922,
    presentation: 'Soins dentaires adultes et enfants, détartrage, urgences dentaires le matin.',
    paymentMethods: ['cash', 'mobile-money'],
    clinicians: [
      {
        key: 'sissoko',
        name: 'Dr Oumar Sissoko',
        role: 'Physician',
        specialty: 'dentistry',
        languages: ['fr', 'bm'],
      },
    ],
    motives: [
      {
        key: 'consult',
        label: 'Consultation dentaire',
        durationMinutes: 20,
        audience: 'public',
        priceXof: 7500,
      },
      { key: 'scaling', label: 'Détartrage', durationMinutes: 30, audience: 'public', priceXof: 15000 },
      {
        key: 'care',
        label: 'Soin de carie',
        durationMinutes: 45,
        audience: 'returning',
        priceXof: 20000,
      },
    ],
  },
  {
    siteId: 'demo-lumiere',
    name: 'Cabinet d’ophtalmologie Lumière',
    codePrefix: 'LUM',
    city: 'Bamako',
    timeZone: 'Africa/Bamako',
    address: 'Hamdallaye ACI, rue 500',
    latitude: 12.6371,
    longitude: -8.0231,
    presentation: 'Consultations d’ophtalmologie, contrôle de la vue et suivi du glaucome.',
    paymentMethods: ['cash', 'insurance'],
    clinicians: [
      {
        key: 'konate',
        name: 'Dr Aminata Konaté',
        role: 'Physician',
        specialty: 'ophthalmology',
        languages: ['fr', 'bm'],
      },
    ],
    motives: [
      {
        key: 'consult',
        label: 'Consultation d’ophtalmologie',
        durationMinutes: 20,
        audience: 'public',
        priceXof: 10000,
      },
      {
        key: 'vision',
        label: 'Contrôle de la vue',
        durationMinutes: 15,
        audience: 'public',
        priceXof: 7500,
      },
    ],
  },
  {
    siteId: 'demo-coeur-du-mande',
    name: 'Cabinet de cardiologie Cœur du Mandé',
    codePrefix: 'CDM',
    city: 'Bamako',
    timeZone: 'Africa/Bamako',
    address: 'Djélibougou, route de Koulikoro',
    latitude: 12.6683,
    longitude: -7.9636,
    presentation: 'Consultations de cardiologie et suivi de l’hypertension.',
    paymentMethods: ['cash', 'mobile-money', 'insurance'],
    clinicians: [
      {
        key: 'diarra',
        name: 'Dr Souleymane Diarra',
        role: 'Physician',
        specialty: 'cardiology',
        languages: ['fr', 'bm'],
      },
    ],
    motives: [
      {
        key: 'consult',
        label: 'Consultation de cardiologie',
        durationMinutes: 30,
        audience: 'public',
        priceXof: 15000,
        instructions: 'Apportez vos derniers résultats d’analyses et vos ordonnances en cours.',
      },
      {
        key: 'bp',
        label: 'Contrôle de tension',
        durationMinutes: 15,
        audience: 'returning',
        priceXof: 5000,
      },
    ],
  },
  {
    siteId: 'demo-faladie-sante',
    name: 'Centre médical Faladié Santé',
    codePrefix: 'FAS',
    city: 'Bamako',
    timeZone: 'Africa/Bamako',
    address: 'Faladié Sokoro, près de la mosquée',
    latitude: 12.6018,
    longitude: -7.9618,
    presentation: 'Médecine générale et santé de la femme.',
    paymentMethods: ['cash', 'mobile-money'],
    clinicians: [
      {
        key: 'cisse',
        name: 'Dr Aïssata Cissé',
        role: 'Physician',
        specialty: 'general-practice',
        languages: ['fr', 'bm'],
      },
      {
        key: 'sidibe',
        name: 'Rokia Sidibé, sage-femme',
        role: 'Midwife',
        specialty: 'midwifery',
        languages: ['fr', 'bm'],
      },
    ],
    motives: [
      {
        key: 'consult',
        label: 'Consultation',
        durationMinutes: 20,
        audience: 'public',
        priceXof: 3000,
        clinicians: ['cisse'],
      },
      {
        key: 'cpn',
        label: 'Consultation prénatale',
        durationMinutes: 30,
        audience: 'public',
        priceXof: 2000,
        clinicians: ['sidibe'],
      },
      {
        key: 'pf',
        label: 'Planification familiale',
        durationMinutes: 20,
        audience: 'public',
        priceXof: 1500,
        clinicians: ['sidibe'],
      },
    ],
  },
  {
    siteId: 'demo-espoir',
    name: 'Cabinet de pédiatrie L’Espoir',
    codePrefix: 'ESP',
    city: 'Bamako',
    timeZone: 'Africa/Bamako',
    address: 'Sotuba, route de l’aéroport',
    latitude: 12.6571,
    longitude: -7.9338,
    presentation: 'Suivi des nourrissons et des enfants, vaccinations, consultations le samedi matin.',
    paymentMethods: ['cash', 'mobile-money'],
    clinicians: [
      {
        key: 'doumbia',
        name: 'Dr Hawa Doumbia',
        role: 'Physician',
        specialty: 'pediatrics',
        languages: ['fr', 'bm'],
      },
    ],
    motives: [
      {
        key: 'consult',
        label: 'Consultation de pédiatrie',
        durationMinutes: 20,
        audience: 'public',
        priceXof: 7500,
      },
      {
        key: 'newborn',
        label: 'Visite du nouveau-né',
        durationMinutes: 30,
        audience: 'public',
        priceXof: 7500,
        instructions: 'Apportez le carnet de santé de l’enfant.',
      },
    ],
  },
  {
    siteId: 'demo-palmiers-cocody',
    name: 'Cabinet médical Les Palmiers',
    codePrefix: 'PAL',
    city: 'Abidjan',
    timeZone: 'Africa/Abidjan',
    address: 'Cocody Angré, 8e tranche',
    latitude: 5.3925,
    longitude: -3.9852,
    presentation: 'Médecine générale et dermatologie.',
    paymentMethods: ['cash', 'mobile-money', 'insurance'],
    clinicians: [
      {
        key: 'nguessan',
        name: 'Dr Adjoua N’Guessan',
        role: 'Physician',
        specialty: 'general-practice',
        languages: ['fr'],
      },
      {
        key: 'kone',
        name: 'Dr Sékou Koné',
        role: 'Physician',
        specialty: 'dermatology',
        languages: ['fr', 'dyu'],
        weekly: TWO_AFTERNOONS,
      },
    ],
    motives: [
      {
        key: 'consult',
        label: 'Consultation',
        durationMinutes: 20,
        audience: 'public',
        priceXof: 10000,
        clinicians: ['nguessan'],
      },
      {
        key: 'derma',
        label: 'Consultation de dermatologie',
        durationMinutes: 30,
        audience: 'public',
        priceXof: 20000,
        clinicians: ['kone'],
      },
    ],
  },
  {
    siteId: 'demo-bel-air-yopougon',
    name: 'Centre de santé Bel Air',
    codePrefix: 'BEL',
    city: 'Abidjan',
    timeZone: 'Africa/Abidjan',
    address: 'Yopougon Selmer',
    latitude: 5.3461,
    longitude: -4.0755,
    presentation: 'Consultations de médecine générale et suivi de grossesse.',
    paymentMethods: ['cash', 'mobile-money'],
    clinicians: [
      {
        key: 'kouame',
        name: 'Dr Brou Kouamé',
        role: 'Physician',
        specialty: 'general-practice',
        languages: ['fr'],
      },
      {
        key: 'kouassi',
        name: 'Aya Kouassi, sage-femme',
        role: 'Midwife',
        specialty: 'midwifery',
        languages: ['fr'],
      },
    ],
    motives: [
      {
        key: 'consult',
        label: 'Consultation',
        durationMinutes: 20,
        audience: 'public',
        priceXof: 5000,
        clinicians: ['kouame'],
      },
      {
        key: 'cpn',
        label: 'Consultation prénatale',
        durationMinutes: 30,
        audience: 'public',
        priceXof: 3000,
        clinicians: ['kouassi'],
      },
    ],
  },
  {
    siteId: 'demo-teranga-plateau',
    name: 'Cabinet médical Téranga',
    codePrefix: 'TER',
    city: 'Dakar',
    timeZone: 'Africa/Dakar',
    address: 'Plateau, rue Carnot',
    latitude: 14.6697,
    longitude: -17.4381,
    presentation: 'Médecine générale et ORL au centre-ville.',
    paymentMethods: ['cash', 'mobile-money', 'insurance'],
    clinicians: [
      {
        key: 'ndiaye',
        name: 'Dr Fatou Ndiaye',
        role: 'Physician',
        specialty: 'general-practice',
        languages: ['fr', 'wo'],
      },
      {
        key: 'diop',
        name: 'Dr Mamadou Diop',
        role: 'Physician',
        specialty: 'ent',
        languages: ['fr', 'wo'],
        weekly: MORNINGS,
      },
    ],
    motives: [
      {
        key: 'consult',
        label: 'Consultation',
        durationMinutes: 20,
        audience: 'public',
        priceXof: 10000,
        clinicians: ['ndiaye'],
      },
      {
        key: 'ent',
        label: 'Consultation ORL',
        durationMinutes: 30,
        audience: 'public',
        priceXof: 20000,
        clinicians: ['diop'],
      },
    ],
  },
  {
    siteId: 'demo-baobab-parcelles',
    name: 'Centre de santé Baobab',
    codePrefix: 'BAO',
    city: 'Dakar',
    timeZone: 'Africa/Dakar',
    address: 'Parcelles Assainies, unité 15',
    latitude: 14.7604,
    longitude: -17.4397,
    presentation: 'Pédiatrie et santé maternelle.',
    paymentMethods: ['cash', 'mobile-money'],
    clinicians: [
      {
        key: 'sow',
        name: 'Dr Awa Sow',
        role: 'Physician',
        specialty: 'pediatrics',
        languages: ['fr', 'wo'],
      },
      {
        key: 'fall',
        name: 'Ndèye Fall, sage-femme',
        role: 'Midwife',
        specialty: 'midwifery',
        languages: ['fr', 'wo'],
      },
    ],
    motives: [
      {
        key: 'pediatrics',
        label: 'Consultation de pédiatrie',
        durationMinutes: 20,
        audience: 'public',
        priceXof: 7500,
        clinicians: ['sow'],
      },
      {
        key: 'cpn',
        label: 'Consultation prénatale',
        durationMinutes: 30,
        audience: 'public',
        priceXof: 3000,
        clinicians: ['fall'],
      },
    ],
  },
  {
    siteId: 'demo-wend-panga',
    name: 'Clinique Wend-Panga',
    codePrefix: 'WEN',
    city: 'Ouagadougou',
    timeZone: 'Africa/Ouagadougou',
    address: 'Ouaga 2000, avenue Kadiogo',
    latitude: 12.3215,
    longitude: -1.5023,
    presentation: 'Médecine générale et gynécologie-obstétrique.',
    paymentMethods: ['cash', 'mobile-money', 'insurance'],
    clinicians: [
      {
        key: 'ouedraogo',
        name: 'Dr Issouf Ouédraogo',
        role: 'Physician',
        specialty: 'general-practice',
        languages: ['fr', 'mos'],
      },
      {
        key: 'kabore',
        name: 'Dr Salimata Kaboré',
        role: 'Physician',
        specialty: 'obstetrics-gynecology',
        languages: ['fr', 'mos'],
      },
    ],
    motives: [
      {
        key: 'consult',
        label: 'Consultation',
        durationMinutes: 20,
        audience: 'public',
        priceXof: 7500,
        clinicians: ['ouedraogo'],
      },
      {
        key: 'gyneco',
        label: 'Consultation de gynécologie',
        durationMinutes: 30,
        audience: 'public',
        priceXof: 15000,
        clinicians: ['kabore'],
      },
    ],
  },
]

/** A stable UUID v4-shaped id for a showcase row, so every boot finds the row it wrote before. */
function showcaseId(seed: string): string {
  const h = createHash('sha256').update(`kenelafia-demo-showcase:${seed}`).digest()
  h[6] = (h[6] & 0x0f) | 0x40
  h[8] = (h[8] & 0x3f) | 0x80
  const hex = h.subarray(0, 16).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** The site configuration a showcase facility publishes (contact, booking policy, clock). */
function showcaseConfig(facility: ShowcaseFacility): Record<string, unknown> {
  // Typed, so a misspelt policy field fails the build instead of making the policy unreadable.
  const booking: BookingPolicy = {
    ...DEFAULT_BOOKING_POLICY,
    enabled: true,
    directoryListed: true,
    presentation: facility.presentation,
    ...(facility.accessInfo ? { accessInfo: facility.accessInfo } : {}),
    paymentMethods: [...facility.paymentMethods],
    languages: [...new Set(facility.clinicians.flatMap((c) => c.languages))],
  }
  return {
    timeZone: facility.timeZone,
    city: facility.city,
    address: facility.address,
    latitude: facility.latitude,
    longitude: facility.longitude,
    booking,
  }
}

/** The synced entities a showcase facility's desks would have published. */
function showcaseEntities(facility: ShowcaseFacility): {
  id: string
  type: 'Tariff' | 'VisitMotive' | 'PractitionerAgenda'
  payload: Record<string, unknown>
}[] {
  const site = facility.siteId
  const userId = (key: string) => showcaseId(`${site}:user:${key}`)
  const rows: ReturnType<typeof showcaseEntities> = []
  facility.motives.forEach((motive, index) => {
    const tariffId = showcaseId(`${site}:tariff:${motive.key}`)
    rows.push({
      id: tariffId,
      type: 'Tariff',
      payload: {
        id: tariffId,
        kind: 'Tariff',
        siteId: site,
        code: `${facility.codePrefix}-${motive.key.toUpperCase()}`,
        frLabel: motive.label,
        category: 'consultation',
        priceXof: motive.priceXof,
        active: true,
      },
    })
    const motiveId = showcaseId(`${site}:motive:${motive.key}`)
    rows.push({
      id: motiveId,
      type: 'VisitMotive',
      payload: {
        id: motiveId,
        kind: 'VisitMotive',
        siteId: site,
        label: motive.label,
        durationMinutes: motive.durationMinutes,
        audience: motive.audience,
        practitionerIds: (motive.clinicians ?? []).map(userId),
        ...(motive.instructions ? { instructions: motive.instructions } : {}),
        tariffId,
        sortOrder: index,
        active: true,
      },
    })
  })
  for (const clinician of facility.clinicians) {
    const id = showcaseId(`${site}:agenda:${clinician.key}`)
    rows.push({
      id,
      type: 'PractitionerAgenda',
      payload: {
        id,
        kind: 'PractitionerAgenda',
        siteId: site,
        practitionerId: userId(clinician.key),
        onlineBookable: true,
        acceptsNewPatients: true,
        specialty: clinician.specialty,
        languages: [...clinician.languages],
        ...(clinician.presentation ? { presentation: clinician.presentation } : {}),
        stepMinutes: 15,
        weekly: [...(clinician.weekly ?? WEEKDAYS_AND_SATURDAY)],
      },
    })
  }
  return rows
}

/**
 * Provision showcase facilities; refresh public config each boot; unlist demo sites no longer named.
 */
export async function ensureDemoShowcase(pool: pg.Pool, demoFacilityId: string): Promise<void> {
  const keyring = requirePayloadKeyring()
  const security = JSON.stringify({
    recoveryKeyEnabled: false,
    mfaNewDeviceEnabled: false,
    mfaMandatory: false,
    inactiveAccountDays: 0,
  })
  for (const facility of DEMO_SHOWCASE) {
    const config = JSON.stringify(showcaseConfig(facility))
    const inserted = await pool.query<{ created: boolean }>(
      `INSERT INTO sites (id, name, code_prefix, status, provisioned_at, security_settings, config, verified_at)
       VALUES ($1, $2, $3, 'active', now(), $4, $5::jsonb, now())
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, config = EXCLUDED.config
       RETURNING (xmax = 0) AS created`,
      [facility.siteId, facility.name, facility.codePrefix, security, config],
    )
    const created = inserted.rows[0]?.created === true
    await withTenant(pool, facility.siteId, async (client) => {
      for (const clinician of facility.clinicians) {
        const exists = await client.query(
          'SELECT 1 FROM facility_users WHERE site_id = $1 AND user_id = $2',
          [facility.siteId, showcaseId(`${facility.siteId}:user:${clinician.key}`)],
        )
        if (exists.rowCount) continue
        // A password nobody knows: these accounts exist to name a clinician, never to sign in.
        const passwordHash = await hashPassword(randomBytes(24).toString('base64url'))
        await client.query(
          `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            facility.siteId,
            showcaseId(`${facility.siteId}:user:${clinician.key}`),
            `${clinician.key}.${facility.codePrefix.toLowerCase()}`,
            clinician.name,
            clinician.role,
            JSON.stringify(passwordHash),
          ],
        )
      }
      const hlc = serializeHlc({ millis: Date.now(), counter: 0 })
      for (const row of showcaseEntities(facility)) {
        await client.query(
          `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc)
           VALUES ($1, $2, $3, $4::jsonb, 1, $5)
           ON CONFLICT (site_id, entity_type, id) DO UPDATE SET payload = EXCLUDED.payload`,
          [
            row.id,
            facility.siteId,
            row.type,
            JSON.stringify(encryptPayload(keyring, facility.siteId, row.payload)),
            hlc,
          ],
        )
      }
    })
    if (created) log('info', 'demo_showcase_provisioned', { site: facility.siteId })
  }
  const kept = DEMO_SHOWCASE.map((f) => f.siteId)
  await pool.query(
    `UPDATE sites
        SET config = jsonb_set(config, '{booking,directoryListed}', 'false'::jsonb)
      WHERE id LIKE 'demo-%'
        AND id <> $1
        AND NOT (id = ANY($2::text[]))
        AND config->'booking'->>'directoryListed' = 'true'`,
    [demoFacilityId, kept],
  )
}
