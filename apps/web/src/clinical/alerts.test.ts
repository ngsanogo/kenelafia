import { describe, expect, it } from 'vitest'
import { CODED_RULE_DESCRIPTORS, COMPOSITE_ALERT_PARAMS, DIPSTICK_ORDER, evaluateAlerts } from './alerts'
import { THRESHOLDS } from './cpnContent'

/**
 * Clinical alert oracles.
 *
 * Expected thresholds below are the PRODUCT CONTRACT pinned by this suite (WHO / CPN practice
 * ranges). They are NOT derived by calling evaluateAlerts. Changing a threshold in the content
 * pack without updating these literals must turn the suite red.
 *
 * ⛔ the human-validation rule — medical validation of these thresholds by a qualified clinician is still
 * required before treating them as clinically reliable.
 */
describe('evaluateAlerts — clinical thresholds (identity + severity)', () => {
  it('gestational hypertension: SBP 145 → warning on ta-systolique; SBP 165 → critical', () => {
    const mild = evaluateAlerts({ 'ta-systolique': 145 }, { pregnant: true })
    expect(mild).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          conceptCode: 'ta-systolique',
          level: 'warning',
        }),
      ]),
    )
    expect(mild.find((a) => a.conceptCode === 'ta-systolique')?.message?.length).toBeGreaterThan(10)

    const severe = evaluateAlerts({ 'ta-systolique': 165 }, { pregnant: true })
    expect(severe).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          conceptCode: 'ta-systolique',
          level: 'critical',
        }),
      ]),
    )
  })

  it('anaemia in pregnancy: Hb 9 → warning on taux-hemoglobine; Hb 6 → critical', () => {
    const warn = evaluateAlerts({ 'taux-hemoglobine': 9 }, { pregnant: true })
    expect(warn).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ conceptCode: 'taux-hemoglobine', level: 'warning' }),
      ]),
    )
    const crit = evaluateAlerts({ 'taux-hemoglobine': 6 }, { pregnant: true })
    expect(crit).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ conceptCode: 'taux-hemoglobine', level: 'critical' }),
      ]),
    )
  })

  it('fetal heart rate 100 → critical on frequence-cardiaque-foetale', () => {
    const alerts = evaluateAlerts({ 'frequence-cardiaque-foetale': 100 })
    expect(alerts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          conceptCode: 'frequence-cardiaque-foetale',
          level: 'critical',
        }),
      ]),
    )
  })

  it('normal values → no alert', () => {
    expect(
      evaluateAlerts({ 'ta-systolique': 120, 'ta-diastolique': 75, 'taux-hemoglobine': 12 }),
    ).toEqual([])
  })

  it('child: adult/pregnancy thresholds ignored (SBP 145 raises no ta-systolique alert)', () => {
    const alerts = evaluateAlerts(
      { 'ta-systolique': 145 },
      { birthDate: '2020-06-01', atIso: '2026-06-01T10:00:00Z' },
    )
    expect(alerts.some((a) => a.conceptCode === 'ta-systolique')).toBe(false)
  })

  it('coded rules: danger signs, HIV, proteinuria, Rhesus — concept + level + messageKey', () => {
    const danger = evaluateAlerts({ 'signes-danger': ['CONVULSIONS'] })
    expect(danger).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          conceptCode: 'signes-danger',
          level: 'critical',
          messageKey: 'signesDanger',
          sourceKey: 'codedRuleSource',
        }),
      ]),
    )
    expect(evaluateAlerts({ 'signes-danger': ['AUCUN'] })).toEqual([])

    const hiv = evaluateAlerts({ 'serologie-vih': 'POSITIF' })
    expect(hiv).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          conceptCode: 'serologie-vih',
          level: 'critical',
          messageKey: 'vihPositif',
        }),
      ]),
    )

    const prot = evaluateAlerts({ proteinurie: 'DEUX_PLUS' })
    expect(prot).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          conceptCode: 'proteinurie',
          level: 'warning',
          messageKey: 'proteinurie',
        }),
      ]),
    )
    expect(evaluateAlerts({ proteinurie: 'TRACES' })).toEqual([])

    const rh = evaluateAlerts({ rhesus: 'RH_NEGATIF' })
    expect(rh).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          conceptCode: 'rhesus',
          level: 'warning',
          messageKey: 'rhesusNegatif',
        }),
      ]),
    )
  })

  it('signals 39.5 °C as a high fever and names the rule’s source', () => {
    const alerts = evaluateAlerts({ temperature: 39.5 })
    const fever = alerts.find((a) => a.conceptCode === 'temperature' && a.level === 'critical')
    expect(fever?.message).toContain('39')
    expect(fever?.source?.length).toBeGreaterThan(0)
  })

  it('sorts alerts most severe first and pins which concepts fired', () => {
    const alerts = evaluateAlerts(
      { 'ta-systolique': 145, 'serologie-vih': 'POSITIF' },
      { pregnant: true },
    )
    expect(alerts[0]).toMatchObject({ conceptCode: 'serologie-vih', level: 'critical' })
    expect(alerts.map((a) => a.conceptCode)).toEqual(
      expect.arrayContaining(['serologie-vih', 'ta-systolique']),
    )
    expect(
      alerts.every((a) => typeof a.contentVersion === 'string' && a.contentVersion.length > 0),
    ).toBe(true)
  })
})

describe('evaluateAlerts — adolescent pregnancy (antenatal thresholds whatever the age)', () => {
  // A 16-year-old at the visit: born 2010-03-01, seen 2026-10-01.
  const teen = { birthDate: '2010-03-01', atIso: '2026-10-01T09:00:00.000Z' }
  const severe = {
    'ta-systolique': 165,
    'ta-diastolique': 112,
    'taux-hemoglobine': 6.5,
    'frequence-cardiaque-foetale': 100,
    temperature: 39.4,
    'age-gestationnel-sa': 41,
  }

  it('raises every numeric antenatal alert for a pregnant 16-year-old', () => {
    const alerts = evaluateAlerts(severe, { ...teen, pregnant: true })
    const fired = (code: string, level: string) =>
      alerts.some((a) => a.conceptCode === code && a.level === level)
    expect(fired('ta-systolique', 'critical')).toBe(true)
    expect(fired('ta-diastolique', 'critical')).toBe(true)
    expect(fired('taux-hemoglobine', 'critical')).toBe(true)
    expect(fired('frequence-cardiaque-foetale', 'critical')).toBe(true)
    expect(fired('temperature', 'critical')).toBe(true)
    expect(fired('age-gestationnel-sa', 'warning')).toBe(true)
  })

  it('keeps the adult-only default for a 16-year-old not known to be pregnant', () => {
    const alerts = evaluateAlerts(severe, teen)
    expect(alerts.filter((a) => a.message !== undefined)).toEqual([])
  })
})

describe('evaluateAlerts — obstetric alerts only in a pregnancy', () => {
  const man = {
    birthDate: '1980-06-30',
    atIso: '2026-10-14T09:00:00.000Z',
    sex: 'male' as const,
    pregnant: false,
  }
  const bp = { 'ta-systolique': 165, 'ta-diastolique': 95 }
  const words = (alerts: ReturnType<typeof evaluateAlerts>) =>
    alerts.map((a) => `${a.message ?? a.messageKey ?? ''} ${a.source ?? ''}`).join(' | ')

  it('a man with a high blood pressure gets the general wording, without obstetrics', () => {
    const alerts = evaluateAlerts(bp, man)
    expect(alerts.map((a) => [a.conceptCode, a.level, a.message])).toEqual([
      ['ta-systolique', 'warning', 'PAS ≥ 140 mmHg : tension artérielle élevée — HTA à confirmer'],
      ['ta-diastolique', 'warning', 'PAD ≥ 90 mmHg : tension artérielle élevée — HTA à confirmer'],
    ])
    expect(words(alerts)).not.toMatch(/gravidique|éclampsie|CPN|maternalAge/)
  })

  it('a general patient reaches the critical level at 180 or 110, not at the antenatal 160', () => {
    const crit = evaluateAlerts({ 'ta-systolique': 182, 'ta-diastolique': 112 }, man)
    expect(crit.filter((a) => a.level === 'critical').map((a) => a.message)).toEqual([
      'PAS ≥ 180 mmHg : HTA sévère — rechercher une urgence hypertensive',
      'PAD ≥ 110 mmHg : HTA sévère — rechercher une urgence hypertensive',
    ])
    expect(evaluateAlerts({ 'ta-systolique': 179 }, man).map((a) => a.level)).toEqual(['warning'])
  })

  it('the same reading in a pregnancy raises the antenatal alerts and the maternal-age factor', () => {
    const woman = { ...man, sex: 'female' as const, pregnant: true }
    const alerts = evaluateAlerts(bp, woman)
    expect(alerts.map((a) => [a.conceptCode, a.level, a.message ?? a.messageKey])).toEqual([
      ['ta-systolique', 'critical', 'PAS ≥ 160 mmHg : HTA sévère — urgence (risque éclampsie)'],
      ['ta-systolique', 'warning', 'PAS ≥ 140 mmHg : HTA gravidique (dépistage pré-éclampsie)'],
      ['ta-diastolique', 'warning', 'PAD ≥ 90 mmHg : HTA gravidique (dépistage pré-éclampsie)'],
      ['date-naissance', 'info', 'maternalAge'],
    ])
  })

  it('no maternal-age factor for anyone not known to be pregnant', () => {
    const notPregnant = evaluateAlerts({}, { ...man, sex: 'female', pregnant: undefined })
    expect(notPregnant).toEqual([])
    expect(evaluateAlerts({}, man)).toEqual([])
  })

  it('the anaemia-of-pregnancy floor stays in pregnancy; severe anaemia applies to everyone', () => {
    expect(evaluateAlerts({ 'taux-hemoglobine': 9 }, man)).toEqual([])
    expect(evaluateAlerts({ 'taux-hemoglobine': 6 }, man).map((a) => a.message)).toEqual([
      'Hb < 7 g/dL : anémie sévère — référer',
    ])
  })
})

describe('evaluateAlerts — fundal height vs gestational age (McDonald window)', () => {
  const P = COMPOSITE_ALERT_PARAMS
  const discordance = (sa: number, hu: number) =>
    evaluateAlerts({ 'age-gestationnel-sa': sa, 'hauteur-uterine': hu }).some(
      (a) => a.messageKey === 'huAgDiscordance',
    )

  it('warns on a discordance above the tolerance inside the window, edges included', () => {
    expect(discordance(P.huAgSaMin, P.huAgSaMin + P.huAgToleranceCm + 1)).toBe(true)
    expect(discordance(35, 30)).toBe(true)
    expect(discordance(P.huAgSaMax, P.huAgSaMax - P.huAgToleranceCm - 1)).toBe(true)
    expect(discordance(28, 28 + P.huAgToleranceCm)).toBe(false)
  })

  it('stays silent outside the window', () => {
    expect(discordance(P.huAgSaMin - 1, 5)).toBe(false)
    expect(discordance(P.huAgSaMax + 1, 30)).toBe(false)
  })
})

describe('the signed rule text names the numbers the code runs', () => {
  const rule = (code: string, level: string) =>
    THRESHOLDS.find((t) => t.conceptCode === code && t.level === level && t.class !== 'absolute')
      ?.rule ?? ''
  const P = COMPOSITE_ALERT_PARAMS
  const dipstick = (code: string) => `≥ ${DIPSTICK_ORDER.indexOf(code) - 1}+`

  it('fundal height: window and tolerance', () => {
    expect(rule('hauteur-uterine', 'warning')).toContain(
      `> ${P.huAgToleranceCm} cm entre ${P.huAgSaMin} et ${P.huAgSaMax} SA`,
    )
  })

  it('pre-eclampsia: blood pressure and proteinuria', () => {
    expect(rule('proteinurie', 'critical')).toContain(
      `Protéinurie ${dipstick(P.preeclampsiaProteinuria)} associée à TA ≥ ${P.preeclampsiaSystolic}/${P.preeclampsiaDiastolic}`,
    )
  })

  it('fetal heart sounds and fetal movements: the gestational age they start at', () => {
    expect(rule('bruits-coeur-foetal', 'critical')).toContain(
      `à partir de ${P.fetalHeartAbsentFromSa} SA`,
    )
    expect(rule('mouvements-actifs-foetaux', 'warning')).toContain(
      `à partir de ${P.fetalMovementsAbsentFromSa} SA`,
    )
  })

  it('every coded, composite and info rule has a signed row at its own level', () => {
    const fired = [
      ...CODED_RULE_DESCRIPTORS.map((r) => [r.conceptCode, r.level]),
      ['proteinurie', 'critical'],
      ['hauteur-uterine', 'warning'],
      ['imc', 'info'],
      ['date-naissance', 'info'],
      ['gestite', 'info'],
    ]
    for (const [code, level] of fired) {
      expect(rule(code, level), `${code} ${level}`).not.toBe('')
    }
  })
})
