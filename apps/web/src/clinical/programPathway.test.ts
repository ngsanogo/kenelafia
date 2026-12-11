import { describe, expect, it } from 'vitest'
import type { ProgramDef } from '@kenelafia/domain/programs'
import { PROGRAM_CATALOG, getProgram } from '@/clinical/catalog'
import { getConcept, getValueSet } from '@/clinical/registry'
import { evaluateAlerts } from '@/clinical/alerts'
import type { Observation, ProgramEnrollment, ProgramStateTransition } from '@kenelafia/domain/entities'
import {
  currentStates,
  initialStateOf,
  isActiveEnrollment,
  orderedTransitions,
  proposedTransitions,
  stateHistory,
  transitionDefects,
  validateProgramPathways,
} from '@kenelafia/domain/programPathway'

/** Pathway derivation: intervals from transitions, not stored state. */

let seq = 0
function tx(over: Partial<ProgramStateTransition>): ProgramStateTransition {
  seq += 1
  return {
    id: `t${seq}`,
    kind: 'ProgramStateTransition',
    enrollmentId: 'e1',
    patientId: 'p1',
    workflowCode: 'suivi',
    stateCode: 'suivie',
    effectiveAt: '2026-03-01',
    del: 0,
    updatedAt: '2026-03-01T00:00:00Z',
    updatedAtHlc: `hlc-${String(seq).padStart(3, '0')}`,
    ...over,
  } as ProgramStateTransition
}

function enrollment(over: Partial<ProgramEnrollment> = {}): ProgramEnrollment {
  return {
    id: 'e1',
    kind: 'ProgramEnrollment',
    patientId: 'p1',
    programId: 'cpn',
    enrolledAt: '2026-01-15',
    del: 0,
    updatedAt: '2026-01-15T00:00:00Z',
    updatedAtHlc: 'hlc-e1',
    ...over,
  } as ProgramEnrollment
}

const CPN = getProgram('cpn')!

describe('the ANC catalogue declares a well-formed pathway', () => {
  it('passes validation against the signed content pack', () => {
    const problems = validateProgramPathways(
      PROGRAM_CATALOG,
      (code) => getConcept(code) != null,
      (conceptCode, answerCode) => {
        const set = getConcept(conceptCode)?.answerSet
        return set != null && (getValueSet(set)?.answers.some((a) => a.code === answerCode) ?? false)
      },
    )
    expect(problems).toEqual([])
  })

  it('follows four independent axes, not one flat status', () => {
    expect(CPN.workflows?.map((w) => w.code)).toEqual(['suivi', 'risque', 'tpi', 'vat'])
  })

  it('keeps "perdue de vue" non-terminal — a woman who misses visits and returns is the ordinary case', () => {
    const suivi = CPN.workflows?.find((w) => w.code === 'suivi')
    expect(suivi?.states.find((s) => s.code === 'perdue-de-vue')?.terminal).toBeUndefined()
  })
})

describe('validateProgramPathways rejects malformed declarations', () => {
  const yes = () => true
  const base = { id: 'x', specialty: '', frLabel: '', frDescription: '', defaultEnabled: false }
  const of = (workflows: ProgramDef['workflows'], rules?: ProgramDef['transitionRules']) =>
    validateProgramPathways(
      [{ ...base, form: {}, workflows, transitionRules: rules } as unknown as ProgramDef],
      yes,
      yes,
    ).map((p) => p.message)

  it('demands exactly one initial state', () => {
    expect(
      of([
        {
          code: 'w',
          frLabel: '',
          states: [
            { code: 'a', frLabel: '' },
            { code: 'b', frLabel: '' },
          ],
        },
      ]),
    ).toContain('workflow w: expected exactly 1 initial state, found 0')
  })

  it('refuses an initial state that is also terminal', () => {
    expect(
      of([
        {
          code: 'w',
          frLabel: '',
          states: [
            { code: 'a', frLabel: '', initial: true, terminal: true },
            { code: 'b', frLabel: '' },
          ],
        },
      ]),
    ).toContain('workflow w: initial state is also terminal')
  })

  it('refuses a single-state workflow — it follows nothing', () => {
    expect(
      of([{ code: 'w', frLabel: '', states: [{ code: 'a', frLabel: '', initial: true }] }]),
    ).toContain('workflow w: a single-state workflow follows nothing')
  })

  it('refuses a rule pointing at a state the workflow does not have', () => {
    const w = [
      {
        code: 'w',
        frLabel: '',
        states: [
          { code: 'a', frLabel: '', initial: true },
          { code: 'b', frLabel: '' },
        ],
      },
    ]
    const r = [
      {
        trigger: 'coded-answer' as const,
        code: 'r',
        whenConcept: 'c',
        whenValue: 'v',
        workflowCode: 'w',
        toState: 'ghost',
      },
    ]
    expect(of(w, r)).toContain('rule r: workflow w has no state ghost')
  })

  it('refuses a rule whose concept is absent from the pack', () => {
    const w = [
      {
        code: 'w',
        frLabel: '',
        states: [
          { code: 'a', frLabel: '', initial: true },
          { code: 'b', frLabel: '' },
        ],
      },
    ]
    const r = [
      {
        trigger: 'coded-answer' as const,
        code: 'r',
        whenConcept: 'nope',
        whenValue: 'v',
        workflowCode: 'w',
        toState: 'b',
      },
    ]
    expect(
      validateProgramPathways(
        [{ ...base, form: {}, workflows: w, transitionRules: r } as unknown as ProgramDef],
        () => false,
        yes,
      ).map((p) => p.message),
    ).toContain('rule r: unknown concept nope')
  })
})

describe('currentStates', () => {
  it('reports the initial state, dated at enrolment, before any transition', () => {
    const states = currentStates(CPN, enrollment(), [])
    expect(states).toEqual([
      { workflowCode: 'suivi', stateCode: 'inscrite', since: '2026-01-15', terminal: false },
      { workflowCode: 'risque', stateCode: 'bas', since: '2026-01-15', terminal: false },
      { workflowCode: 'tpi', stateCode: 'tpi-0', since: '2026-01-15', terminal: false },
      { workflowCode: 'vat', stateCode: 'vat-0', since: '2026-01-15', terminal: false },
    ])
  })

  it('advances each workflow independently — the whole point of the abstraction', () => {
    const states = currentStates(CPN, enrollment(), [
      tx({ workflowCode: 'suivi', stateCode: 'suivie', effectiveAt: '2026-02-01' }),
      tx({ workflowCode: 'risque', stateCode: 'eleve', effectiveAt: '2026-04-10' }),
    ])
    expect(states.map((s) => [s.workflowCode, s.stateCode, s.since])).toEqual([
      ['suivi', 'suivie', '2026-02-01'],
      ['risque', 'eleve', '2026-04-10'],
      ['tpi', 'tpi-0', '2026-01-15'],
      ['vat', 'vat-0', '2026-01-15'],
    ])
  })

  it('flags a terminal state', () => {
    const states = currentStates(CPN, enrollment(), [
      tx({ workflowCode: 'suivi', stateCode: 'accouchee', effectiveAt: '2026-09-20' }),
    ])
    expect(states.find((s) => s.workflowCode === 'suivi')?.terminal).toBe(true)
  })

  it('ignores tombstoned transitions', () => {
    const states = currentStates(CPN, enrollment(), [
      tx({ workflowCode: 'risque', stateCode: 'eleve', effectiveAt: '2026-04-10', del: 1 }),
    ])
    expect(states.find((s) => s.workflowCode === 'risque')?.stateCode).toBe('bas')
  })
})

describe('stateHistory', () => {
  it('closes each interval at the next transition and leaves the last one open', () => {
    const history = stateHistory(
      [
        tx({ stateCode: 'suivie', effectiveAt: '2026-02-01' }),
        tx({ stateCode: 'perdue-de-vue', effectiveAt: '2026-05-01' }),
        tx({ stateCode: 'suivie', effectiveAt: '2026-06-01' }),
      ],
      'e1',
      'suivi',
    )
    expect(history.map((i) => [i.stateCode, i.from, i.to])).toEqual([
      ['suivie', '2026-02-01', '2026-05-01'],
      ['perdue-de-vue', '2026-05-01', '2026-06-01'],
      ['suivie', '2026-06-01', undefined],
    ])
  })

  it('collapses a re-affirmed state into ONE episode — three visits confirming high risk is not three episodes', () => {
    const history = stateHistory(
      [
        tx({ workflowCode: 'risque', stateCode: 'eleve', effectiveAt: '2026-03-01' }),
        tx({ workflowCode: 'risque', stateCode: 'eleve', effectiveAt: '2026-04-01' }),
        tx({ workflowCode: 'risque', stateCode: 'eleve', effectiveAt: '2026-05-01' }),
      ],
      'e1',
      'risque',
    )
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({ stateCode: 'eleve', from: '2026-03-01' })
    expect(history[0].to).toBeUndefined()
  })

  it('breaks same-day ties on the HLC — the only total order two workstations agree on', () => {
    const history = stateHistory(
      [
        tx({ id: 'late', stateCode: 'referee', effectiveAt: '2026-03-01', updatedAtHlc: 'hlc-900' }),
        tx({ id: 'early', stateCode: 'suivie', effectiveAt: '2026-03-01', updatedAtHlc: 'hlc-100' }),
      ],
      'e1',
      'suivi',
    )
    expect(history.map((i) => i.stateCode)).toEqual(['suivie', 'referee'])
  })

  it('does not mix workflows or enrolments', () => {
    const all = [
      tx({ workflowCode: 'risque', stateCode: 'eleve' }),
      tx({ enrollmentId: 'other', stateCode: 'referee' }),
      tx({ stateCode: 'suivie' }),
    ]
    expect(stateHistory(all, 'e1', 'suivi').map((i) => i.stateCode)).toEqual(['suivie'])
  })
})

describe('transitionDefects', () => {
  it('reports nothing on sound data', () => {
    expect(transitionDefects(CPN, enrollment(), [tx({ effectiveAt: '2026-02-01' })])).toEqual([])
  })

  it('flags a move recorded AFTER a terminal state — two workstations disagreed that it was over', () => {
    const defects = transitionDefects(CPN, enrollment(), [
      tx({ stateCode: 'accouchee', effectiveAt: '2026-09-01' }),
      tx({ stateCode: 'suivie', effectiveAt: '2026-09-15' }),
    ])
    expect(defects).toEqual([
      { kind: 'after-terminal', transitionId: expect.any(String), workflowCode: 'suivi' },
    ])
  })

  it('flags a transition predating the enrolment', () => {
    const defects = transitionDefects(CPN, enrollment(), [tx({ effectiveAt: '2025-12-01' })])
    expect(defects.map((d) => d.kind)).toEqual(['before-enrollment'])
  })

  it('flags a workflow or state the catalogue no longer declares, without throwing', () => {
    const defects = transitionDefects(CPN, enrollment(), [
      tx({ workflowCode: 'retired-axis', effectiveAt: '2026-02-01' }),
      tx({ workflowCode: 'suivi', stateCode: 'ghost', effectiveAt: '2026-02-02' }),
    ])
    expect(defects.map((d) => d.kind)).toEqual(['unknown-workflow', 'unknown-state'])
  })
})

describe('proposedTransitions — the declarative half of the pathway', () => {
  const obs = (value: unknown, over: Partial<Observation> = {}): Observation =>
    ({
      id: 'o1',
      kind: 'Observation',
      patientId: 'p1',
      encounterId: 'enc1',
      conceptCode: 'signes-danger',
      valueType: 'code',
      value,
      status: 'final',
      effectiveDateTime: '2026-04-10',
      del: 0,
      updatedAt: '',
      updatedAtHlc: 'h',
      ...over,
    }) as Observation

  const AT = '2026-04-10T10:00:00Z'
  const atLowRisk = currentStates(CPN, enrollment(), [])

  it('proposes high risk when a danger sign is present in a multi-select answer', () => {
    const proposals = proposedTransitions(
      CPN,
      { observations: [obs(['CONVULSIONS'])], at: AT },
      atLowRisk,
    )
    expect(proposals).toEqual([
      {
        workflowCode: 'risque',
        stateCode: 'eleve',
        ruleCode: 'danger-convulsions',
        observationId: 'o1',
      },
    ])
  })

  it('raises high risk for every danger sign the critical alert fires on, severe vomiting included', () => {
    const signs = (getValueSet('VS_SIGNES_DANGER')?.answers ?? [])
      .map((a) => a.code)
      .filter((code) => code !== 'AUCUN')
    expect(signs).toContain('VOMISSEMENTS_SEVERES')
    for (const sign of signs) {
      expect(evaluateAlerts({ 'signes-danger': [sign] })).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ conceptCode: 'signes-danger', level: 'critical' }),
        ]),
      )
      const proposals = proposedTransitions(CPN, { observations: [obs([sign])], at: AT }, atLowRisk)
      expect(proposals, sign).toEqual([expect.objectContaining({ stateCode: 'eleve' })])
    }
  })

  it('proposes ONCE when several danger signs are recorded in the same visit', () => {
    const proposals = proposedTransitions(
      CPN,
      { observations: [obs(['CONVULSIONS', 'FIEVRE', 'OEDEMES'])], at: AT },
      atLowRisk,
    )
    expect(proposals).toHaveLength(1)
  })

  it('proposes nothing for "no danger sign" — absence of a tick never de-escalates risk', () => {
    expect(proposedTransitions(CPN, { observations: [obs(['AUCUN'])], at: AT }, atLowRisk)).toEqual([])
  })

  it('does not re-propose a state the workflow is already in — "since" must not jump forward every visit', () => {
    const already = currentStates(CPN, enrollment(), [
      tx({ workflowCode: 'risque', stateCode: 'eleve', effectiveAt: '2026-03-12' }),
    ])
    expect(proposedTransitions(CPN, { observations: [obs(['CONVULSIONS'])], at: AT }, already)).toEqual(
      [],
    )
  })

  it('ignores an observation struck as entered-in-error', () => {
    const proposals = proposedTransitions(
      CPN,
      { observations: [obs(['CONVULSIONS'], { status: 'entered-in-error' })], at: AT },
      atLowRisk,
    )
    expect(proposals).toEqual([])
  })

  it('does not restart a workflow that reached a terminal state', () => {
    const delivered = currentStates(CPN, enrollment(), [
      tx({ workflowCode: 'suivi', stateCode: 'accouchee', effectiveAt: '2026-09-01' }),
    ])
    expect(
      proposedTransitions(CPN, { at: AT, visitCompleted: true, lastVisitAt: AT }, delivered),
    ).toEqual([])
  })
})

describe('enrolment lifecycle', () => {
  it('is active until it exits', () => {
    expect(isActiveEnrollment(enrollment())).toBe(true)
    expect(isActiveEnrollment(enrollment({ exitedAt: '2026-09-20' }))).toBe(false)
    expect(isActiveEnrollment(enrollment({ del: 1 }))).toBe(false)
  })

  it('orders transitions chronologically and drops tombstones', () => {
    const ordered = orderedTransitions(
      [
        tx({ id: 'c', effectiveAt: '2026-05-01' }),
        tx({ id: 'gone', effectiveAt: '2026-01-01', del: 1 }),
        tx({ id: 'a', effectiveAt: '2026-02-01' }),
      ],
      'e1',
    )
    expect(ordered.map((t) => t.id)).toEqual(['a', 'c'])
  })

  it('falls back to the first state when no initial flag is set', () => {
    expect(initialStateOf({ code: 'w', frLabel: '', states: [{ code: 'x', frLabel: '' }] })).toBe('x')
  })
})

describe('trigger: visit-completed', () => {
  const AT = '2026-04-10T10:00:00Z'

  it('turns "inscrite" into "suivie" at the first closed visit — no answer states that', () => {
    const p = proposedTransitions(
      CPN,
      { at: AT, visitCompleted: true, lastVisitAt: AT },
      currentStates(CPN, enrollment(), []),
    )
    expect(p).toEqual([
      { workflowCode: 'suivi', stateCode: 'suivie', ruleCode: 'suivi-premiere-visite' },
    ])
  })

  it('does not fire when no visit was completed', () => {
    expect(proposedTransitions(CPN, { at: AT }, currentStates(CPN, enrollment(), []))).toEqual([])
  })

  it('brings a woman BACK from "perdue de vue" when she returns', () => {
    const lost = currentStates(CPN, enrollment(), [
      tx({ workflowCode: 'suivi', stateCode: 'perdue-de-vue', effectiveAt: '2026-05-01' }),
    ])
    const p = proposedTransitions(CPN, { at: AT, visitCompleted: true, lastVisitAt: AT }, lost)
    expect(p).toEqual([{ workflowCode: 'suivi', stateCode: 'suivie', ruleCode: 'suivi-retour' }])
  })

  it('does not re-fire once already "suivie"', () => {
    const followed = currentStates(CPN, enrollment(), [
      tx({ workflowCode: 'suivi', stateCode: 'suivie', effectiveAt: '2026-02-01' }),
    ])
    expect(
      proposedTransitions(CPN, { at: AT, visitCompleted: true, lastVisitAt: AT }, followed),
    ).toEqual([])
  })
})

describe('trigger: inactivity — the one transition no write can carry', () => {
  const followed = () =>
    currentStates(CPN, enrollment(), [
      tx({ workflowCode: 'suivi', stateCode: 'suivie', effectiveAt: '2026-02-01' }),
    ])

  it('marks a woman lost to follow-up past the declared window', () => {
    const p = proposedTransitions(
      CPN,
      { at: '2026-04-10T00:00:00Z', lastVisitAt: '2026-02-01T00:00:00Z' },
      followed(),
    )
    expect(p).toEqual([
      { workflowCode: 'suivi', stateCode: 'perdue-de-vue', ruleCode: 'suivi-perdue-de-vue' },
    ])
  })

  it('stays silent inside the window', () => {
    const p = proposedTransitions(
      CPN,
      { at: '2026-03-15T00:00:00Z', lastVisitAt: '2026-02-01T00:00:00Z' },
      followed(),
    )
    expect(p).toEqual([])
  })

  it('fires exactly ON the boundary, not a day later', () => {
    const p = proposedTransitions(
      CPN,
      { at: '2026-04-02T00:00:00Z', lastVisitAt: '2026-02-01T00:00:00Z' },
      followed(),
    )
    expect(p.map((x) => x.ruleCode)).toEqual(['suivi-perdue-de-vue'])
  })

  it('stays silent when no visit was ever recorded — an unmeasurable gap is not a fact', () => {
    expect(proposedTransitions(CPN, { at: '2027-01-01T00:00:00Z' }, followed())).toEqual([])
  })

  it('does not fire on the very visit being closed', () => {
    const p = proposedTransitions(
      CPN,
      { at: '2026-04-10T00:00:00Z', visitCompleted: true, lastVisitAt: '2026-04-10T00:00:00Z' },
      followed(),
    )
    expect(p).toEqual([])
  })
})

describe('ordered ladders stay monotonic', () => {
  const AT = '2026-04-10T10:00:00Z'
  const obsOf = (conceptCode: string, value: string): Observation =>
    ({
      id: `o-${value}`,
      kind: 'Observation',
      patientId: 'p1',
      encounterId: 'enc1',
      conceptCode,
      valueType: 'code',
      value,
      status: 'final',
      effectiveDateTime: '2026-04-10',
      del: 0,
    }) as Observation

  const at = (workflowCode: string, stateCode: string) =>
    currentStates(CPN, enrollment(), [tx({ workflowCode, stateCode, effectiveAt: '2026-03-01' })])

  it('climbs the TPI-SP ladder dose by dose', () => {
    expect(
      proposedTransitions(
        CPN,
        { observations: [obsOf('tpi-sp-dose', 'TPISP1')], at: AT },
        currentStates(CPN, enrollment(), []),
      ).map((p) => p.stateCode),
    ).toEqual(['tpi-1'])

    expect(
      proposedTransitions(
        CPN,
        { observations: [obsOf('tpi-sp-dose', 'TPISP2')], at: AT },
        at('tpi', 'tpi-1'),
      ).map((p) => p.stateCode),
    ).toEqual(['tpi-2'])
  })

  it('treats doses 3, 4 and 5 alike — WHO counts three as a complete course', () => {
    for (const dose of ['TPISP3', 'TPISP4', 'TPISP5']) {
      expect(
        proposedTransitions(
          CPN,
          { observations: [obsOf('tpi-sp-dose', dose)], at: AT },
          at('tpi', 'tpi-2'),
        ).map((p) => p.stateCode),
      ).toEqual(['tpi-complet'])
    }
  })

  it('REFUSES to walk back down: a 1st dose recorded late does not undo a complete course', () => {
    expect(
      proposedTransitions(
        CPN,
        { observations: [obsOf('tpi-sp-dose', 'TPISP1')], at: AT },
        at('tpi', 'tpi-complet'),
      ),
    ).toEqual([])
  })

  it('marks a woman protected against tetanus from the second VAT dose', () => {
    expect(
      proposedTransitions(
        CPN,
        { observations: [obsOf('vat-dose', 'VAT2')], at: AT },
        at('vat', 'vat-1'),
      ).map((p) => p.stateCode),
    ).toEqual(['vat-protegee'])
  })

  it('does not walk the VAT ladder back down either', () => {
    expect(
      proposedTransitions(
        CPN,
        { observations: [obsOf('vat-dose', 'VAT1')], at: AT },
        at('vat', 'vat-protegee'),
      ),
    ).toEqual([])
  })
})
