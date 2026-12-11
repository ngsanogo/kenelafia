/**
 * Example price-list rows for the local demo only (`demoSecretsAccepted`). Production seeds
 * nothing. `ON CONFLICT DO NOTHING` so console edits survive restarts.
 */
import type pg from 'pg'
import type { Plan } from '@kenelafia/api-contract'

/** Example prices in FCFA (XOF has no minor unit). Names are what the demo console shows. */
const DEMO_PLANS: readonly Plan[] = [
  {
    id: 'cabinet',
    name: 'Cabinet',
    tagline: 'Un ou deux soignants',
    currency: 'XOF',
    monthlyPrice: 25_000,
    yearlyPrice: 250_000,
    maxPractitioners: 2,
    smsPerMonth: 100,
    modules: [],
    highlighted: false,
    sortOrder: 1,
    active: true,
  },
  {
    id: 'centre-de-sante',
    name: 'Centre de santé',
    tagline: 'Jusqu’à dix soignants, pharmacie comprise',
    currency: 'XOF',
    monthlyPrice: 60_000,
    yearlyPrice: 600_000,
    maxPractitioners: 10,
    smsPerMonth: 500,
    modules: ['pharmacy', 'analytics'],
    highlighted: true,
    sortOrder: 2,
    active: true,
  },
  {
    id: 'clinique',
    name: 'Clinique',
    tagline: 'Soignants illimités, tous les modules',
    currency: 'XOF',
    monthlyPrice: 150_000,
    yearlyPrice: 1_500_000,
    maxPractitioners: null,
    smsPerMonth: 2_000,
    modules: ['pharmacy', 'imaging', 'analytics', 'research'],
    highlighted: false,
    sortOrder: 3,
    active: true,
  },
]

/** The plan the demo facility holds, so its Settings show a contract. */
const DEMO_FACILITY_PLAN = 'centre-de-sante'

export async function ensureDemoPlans(pool: pg.Pool): Promise<void> {
  for (const plan of DEMO_PLANS) {
    await pool.query(
      `INSERT INTO plans (id, name, tagline, currency, monthly_price, yearly_price, max_practitioners,
                          sms_per_month, modules, highlighted, sort_order, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (id) DO NOTHING`,
      [
        plan.id,
        plan.name,
        plan.tagline,
        plan.currency,
        plan.monthlyPrice,
        plan.yearlyPrice,
        plan.maxPractitioners,
        plan.smsPerMonth,
        plan.modules,
        plan.highlighted,
        plan.sortOrder,
        plan.active,
      ],
    )
  }
}

/** Assign the demo facility its example plan once (paid a year ahead); leave console edits alone. */
export async function ensureDemoSubscription(pool: pg.Pool, siteId: string): Promise<void> {
  await pool.query(
    `UPDATE sites
        SET plan_id = (SELECT id FROM plans WHERE id = $2),
            paid_until = (now() + interval '1 year')::date
      WHERE id = $1 AND plan_id IS NULL AND paid_until IS NULL AND trial_ends_on IS NULL`,
    [siteId, DEMO_FACILITY_PLAN],
  )
}
