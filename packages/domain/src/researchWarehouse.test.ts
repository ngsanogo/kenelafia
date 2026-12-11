import { describe, expect, it } from 'vitest'
import {
  assertForbiddenUsesAcknowledged,
  assertProtocolRef,
  assertReidentifyPurpose,
  assertResearchExportGovernance,
  ForbiddenUsesAckRequiredError,
  isPastResearchWarehouseRetention,
  isReidentifyPurpose,
  normalizeProtocolRef,
  ProtocolRefRequiredError,
  REIDENTIFY_PURPOSES,
  RESEARCH_FORBIDDEN_USES,
  RESEARCH_WAREHOUSE_RETENTION_YEARS_MAX,
  reidentifyAuditReason,
  ReidentifyPurposeRequiredError,
  researchExportAuditReason,
} from './researchWarehouse'

describe('research warehouse governance', () => {
  it('lists the two forbidden secondary uses', () => {
    expect(RESEARCH_FORBIDDEN_USES).toContain(
      'promotion-of-health-products-to-professionals-or-facilities',
    )
    expect(RESEARCH_FORBIDDEN_USES).toContain('insurance-exclusion-or-premium-adjustment')
    expect(RESEARCH_FORBIDDEN_USES).toHaveLength(2)
  })

  it('bounds re-identification to the SEC-REI purpose set', () => {
    expect(REIDENTIFY_PURPOSES).toContain('study-contact')
    expect(REIDENTIFY_PURPOSES).toContain('medical-emergency')
    expect(isReidentifyPurpose('study-contact')).toBe(true)
    expect(isReidentifyPurpose('curiosity')).toBe(false)
    expect(() => assertReidentifyPurpose('curiosity')).toThrow(ReidentifyPurposeRequiredError)
  })

  it('refuses a blank or too-short protocol reference', () => {
    expect(() => assertProtocolRef('')).toThrow(ProtocolRefRequiredError)
    expect(() => assertProtocolRef('  ab  ')).toThrow(ProtocolRefRequiredError)
    expect(assertProtocolRef('  EDS-2026-01  ')).toBe('EDS-2026-01')
    expect(normalizeProtocolRef('  x  ')).toBe('x')
  })

  it('refuses export without an explicit forbidden-uses acknowledgement', () => {
    expect(() => assertForbiddenUsesAcknowledged(false)).toThrow(ForbiddenUsesAckRequiredError)
    expect(() => assertForbiddenUsesAcknowledged(undefined)).toThrow(ForbiddenUsesAckRequiredError)
    expect(() =>
      assertResearchExportGovernance({ protocolRef: 'OK-1', forbiddenUsesAcknowledged: false }),
    ).toThrow(ForbiddenUsesAckRequiredError)
    expect(
      assertResearchExportGovernance({ protocolRef: 'OK-1', forbiddenUsesAcknowledged: true }),
    ).toBe('OK-1')
  })

  it('builds parseable, non-nominative audit reasons', () => {
    expect(researchExportAuditReason('MR-004', 'STUDY-A')).toBe(
      'protocol=MR-004;study=STUDY-A;forbiddenUsesAck=1',
    )
    expect(researchExportAuditReason('MR-004')).toBe('protocol=MR-004;study=—;forbiddenUsesAck=1')
    expect(reidentifyAuditReason('health-risk-warning', '  outbreak follow-up  ')).toBe(
      'purpose=health-risk-warning;note=outbreak follow-up',
    )
  })

  it(`marks research copies past the ${RESEARCH_WAREHOUSE_RETENTION_YEARS_MAX}-year ceiling`, () => {
    const now = new Date('2026-10-10T00:00:00.000Z')
    expect(isPastResearchWarehouseRetention('2000-01-01T00:00:00.000Z', now)).toBe(true)
    expect(isPastResearchWarehouseRetention('2010-10-11T00:00:00.000Z', now)).toBe(false)
    expect(isPastResearchWarehouseRetention('not-a-date', now)).toBe(false)
  })
})
