// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { onTelemetryEvent, type TelemetryEvent } from '@/core/observability'
import type { SafetyFinding } from '@kenelafia/domain/prescriptionSafety'
import { rankSafetyFindings, SafetyPanel } from './SafetyPanel'

/**
 * Where the barrier is actually met.
 *
 * `prescribe` refuses a blocked write and counts that, but the issue button is disabled long before
 * a prescriber can reach it: someone who reads the alert and gives up never calls the repository at
 * all. Counting only there would have produced a number that is structurally near-zero and reads as
 * "this alert is rarely hit" when it means "we are not looking where it is hit".
 *
 * The counters have no effect on what is rendered, so nothing here can be inferred from the DOM —
 * a screen-level test would walk straight past a counter that never fires.
 */

const blocking: SafetyFinding = {
  kind: 'allergy-class',
  severity: 'blocking',
  lineIndex: 0,
  lineLabel: 'Amoxicilline 500 mg',
  allergenCode: 'PENICILLINE',
}

const warning: SafetyFinding = {
  kind: 'duplicate-ingredient',
  severity: 'warning',
  lineIndex: 1,
  lineLabel: 'Paracétamol 500 mg',
}

let events: TelemetryEvent[]
let stop: () => void

const codes = (): string[] => events.map((e) => e.code)

function renderPanel(findings: readonly SafetyFinding[], overrideReason = '') {
  return render(
    <SafetyPanel
      findings={findings}
      blocked={findings.some((f) => f.severity === 'blocking')}
      overrideReason={overrideReason}
      onOverrideReason={() => {}}
      prescriberRole="Physician"
    />,
  )
}

beforeEach(() => {
  events = []
  stop = onTelemetryEvent((e) => events.push(e))
})
afterEach(() => {
  stop()
  cleanup() // no globals:true → explicit DOM cleanup between tests
})

describe('SafetyPanel — the alert is counted where it is shown', () => {
  it('counts a blocking alert, with the role that met it', () => {
    renderPanel([blocking])
    expect(codes()).toEqual(['prescription.safety_blocked'])
    expect(events[0].role).toBe('Physician')
  })

  it('counts an advisory finding, which stopped nothing and so left no trace at all', () => {
    renderPanel([warning])
    expect(codes()).toEqual(['prescription.safety_warning'])
  })

  it('counts each severity once when a draft carries both', () => {
    renderPanel([blocking, warning])
    expect(codes().sort()).toEqual(['prescription.safety_blocked', 'prescription.safety_warning'])
  })

  /**
   * The rate these counters exist for is against `prescription.safety_overridden`, which is one per
   * prescription. Findings are recomputed on every keystroke, so counting per render — or per
   * finding — would inflate the denominator until the ratio meant nothing.
   */
  it('counts once per drafting episode, not once per keystroke', () => {
    const { rerender } = renderPanel([blocking])
    for (const reason of ['A', 'Al', 'All', 'Alle']) {
      rerender(
        <SafetyPanel
          findings={[blocking]}
          blocked
          overrideReason={reason}
          onOverrideReason={() => {}}
          prescriberRole="Physician"
        />,
      )
    }
    expect(codes()).toEqual(['prescription.safety_blocked'])
  })

  /**
   * The test the guard is actually for. Re-renders alone re-run nothing (the effect depends on the
   * severities, not on the draft), so a broken guard stays invisible until a prescriber deletes the
   * offending line and puts it back — one episode, one hesitation, and the counter would report two
   * alerts. Written after a deliberately broken guard survived every other case here.
   */
  it('does not count again when the offending line is removed and put back', () => {
    const props = { overrideReason: '', onOverrideReason: () => {}, prescriberRole: 'Physician' }
    const { rerender } = renderPanel([blocking])
    rerender(<SafetyPanel findings={[]} blocked={false} {...props} />)
    rerender(<SafetyPanel findings={[blocking]} blocked {...props} />)
    expect(codes()).toEqual(['prescription.safety_blocked'])
  })

  it('does not count a second line that raises the same severity', () => {
    const { rerender } = renderPanel([warning])
    rerender(
      <SafetyPanel
        findings={[warning, { ...warning, lineIndex: 2, lineLabel: 'Ibuprofène 400 mg' }]}
        blocked={false}
        overrideReason=""
        onOverrideReason={() => {}}
        prescriberRole="Physician"
      />,
    )
    expect(codes()).toEqual(['prescription.safety_warning'])
  })

  /**
   * A finding that appears only once the line is complete must still be counted — the panel is
   * mounted (rendering nothing) for the whole draft, so the guard cannot be "count on mount".
   */
  it('counts a finding that appears mid-draft, having counted nothing before it', () => {
    const { rerender } = renderPanel([])
    expect(codes()).toEqual([])
    rerender(
      <SafetyPanel
        findings={[blocking]}
        blocked
        overrideReason=""
        onOverrideReason={() => {}}
        prescriberRole="Physician"
      />,
    )
    expect(codes()).toEqual(['prescription.safety_blocked'])
  })

  /**
   * The override rate is read per rule: an allergy alert people click through must not hide behind
   * a dose alert they respect. Each rule met in an episode is one count, under that rule.
   */
  it('counts each rule met once, under its own rule', () => {
    const interaction: SafetyFinding = {
      kind: 'interaction',
      severity: 'blocking',
      lineIndex: 1,
      lineLabel: 'Méthotrexate 2,5 mg',
      interactionWithLineIndex: 0,
    }
    const { rerender } = renderPanel([blocking, { ...blocking, lineIndex: 2 }, warning])
    expect(events.map((e) => `${e.code} ${e.rule}`).sort()).toEqual([
      'prescription.safety_blocked allergy-class',
      'prescription.safety_warning duplicate-ingredient',
    ])
    // A second rule met later in the same draft is counted; the first is not counted again.
    rerender(
      <SafetyPanel
        findings={[blocking, interaction, warning]}
        blocked
        overrideReason=""
        onOverrideReason={() => {}}
        prescriberRole="Physician"
      />,
    )
    expect(events.map((e) => `${e.code} ${e.rule}`).sort()).toEqual([
      'prescription.safety_blocked allergy-class',
      'prescription.safety_blocked interaction',
      'prescription.safety_warning duplicate-ingredient',
    ])
  })

  it('counts nothing while the draft is clean', () => {
    renderPanel([])
    expect(codes()).toEqual([])
  })
})

describe('rankSafetyFindings', () => {
  it('puts blocking findings before warnings and drops duplicates', () => {
    const ranked = rankSafetyFindings([
      warning,
      blocking,
      { ...blocking, lineLabel: 'Amoxicilline 1 g' },
      { ...warning, lineIndex: 3, lineLabel: 'Autre' },
    ])
    expect(ranked.map((f) => f.severity)).toEqual(['blocking', 'warning', 'warning'])
    expect(ranked[0]?.allergenCode).toBe('PENICILLINE')
    expect(ranked.map((f) => f.lineIndex)).toEqual([0, 1, 3])
  })
})
