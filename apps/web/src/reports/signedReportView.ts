import type { ClinicalReport } from '@kenelafia/domain/entities'
import type {
  ConsultationReportData,
  ReportField,
  ReportLetter,
  ReportObservation,
  ReportSignatureLine,
} from './consultationReport'
import { verifyReportIntegrity } from './clinicalReport'
import { canonicalJson } from '@/core/keyvault'
import { roleLabel } from '@/auth/roleLabel'
import { S, fmt } from '@/i18n'
import { localCalendarDate } from '@/core/clock'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'

/**
 * Signed-report view: freeze/re-read snapshot, signature lines, printable assembly. Snapshot is
 * self-contained at signing; print re-reads it as-is despite later observation edits (medico-legal).
 */

interface ReportSnapshot {
  identity: ReportField[]
  encounter: ReportField[]
  observations: ReportObservation[]
  contentApproved: boolean
  /** A letter's block. Absent from a report, and from every snapshot taken before letters. */
  letter?: ReportLetter
}

const EMPTY_SNAPSHOT: ReportSnapshot = {
  identity: [],
  encounter: [],
  observations: [],
  // Fail-closed: missing/corrupt snapshot must not look clinically validated.
  contentApproved: false,
}

/** Freeze structured fields for `finalizeReport`. */
export function reportSnapshotFrom(data: ConsultationReportData): string {
  return canonicalJson({
    identity: data.identity,
    encounter: data.encounter,
    observations: data.observations,
    contentApproved: data.contentApproved,
    // Only on a letter: a report's snapshot stays byte for byte what it was.
    ...(data.letter ? { letter: data.letter } : {}),
  })
}

const LETTER_PURPOSES: ReadonlySet<string> = new Set(['referral', 'counter-referral'])
const isStringList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string')

/** A letter block read back as it was frozen, or nothing if it is not one. */
function parseLetter(raw: unknown): ReportLetter | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const o = raw as Record<string, unknown>
  if (typeof o.purpose !== 'string' || !LETTER_PURPOSES.has(o.purpose)) return undefined
  if (typeof o.recipient !== 'string') return undefined
  if (!isStringList(o.allergies) || !isStringList(o.treatments) || !isStringList(o.problems)) {
    return undefined
  }
  return {
    purpose: o.purpose as ReportLetter['purpose'],
    recipient: o.recipient,
    allergies: o.allergies,
    treatments: o.treatments,
    problems: o.problems,
  }
}

function parseSnapshot(raw: string | undefined): ReportSnapshot {
  if (!raw) return EMPTY_SNAPSHOT
  try {
    const o = JSON.parse(raw) as Partial<ReportSnapshot>
    const letter = parseLetter(o.letter)
    return {
      identity: o.identity ?? [],
      encounter: o.encounter ?? [],
      observations: o.observations ?? [],
      contentApproved: o.contentApproved ?? false,
      ...(letter ? { letter } : {}),
    }
  } catch {
    return EMPTY_SNAPSHOT
  }
}

/**
 * Signature lines for print. Co-signature renders only when server-policed `coSignedBy` matches
 * the sealed `signatoryId`.
 */
export function reportSignatureLines(
  report: ClinicalReport,
  numbers: ReadonlyMap<string, string> = new Map(),
): ReportSignatureLine[] {
  const lines: ReportSignatureLine[] = []
  const sig = report.signature
  if (sig) {
    lines.push({
      label: S.documents.signedBy,
      name: sig.signatoryName,
      detail: fmt(S.documents.signedAtBy, {
        date: formatRecordedDate(sig.signedAt),
        role: roleLabel(sig.signatoryRole),
      }),
      number: numbers.get(sig.signatoryId),
    })
  }
  const co = report.coSignature
  // Co-signature only when server-policed `coSignedBy` matches. report:write cannot set
  // `coSignedBy` (report:cosign), so a forged sealed coSignature without the marker is refused.
  if (co && report.coSignedBy && report.coSignedBy === co.signatoryId) {
    lines.push({
      label: S.documents.coSignedBy,
      name: co.signatoryName,
      detail: fmt(S.documents.signedAtBy, {
        date: formatRecordedDate(co.signedAt),
        role: roleLabel(co.signatoryRole),
      }),
      number: numbers.get(co.signatoryId),
    })
  }
  return lines
}

/**
 * Printable signed report from the entity alone — no live observations. `numbers` gives the
 * professional number of each signatory, read from their account: it is not part of what is sealed.
 */
export async function signedReportPrintData(
  report: ClinicalReport,
  numbers?: ReadonlyMap<string, string>,
): Promise<ConsultationReportData> {
  const snap = parseSnapshot(report.contentSnapshot)
  const integrityVerified = report.signature ? await verifyReportIntegrity(report) : undefined
  return {
    title: report.title,
    identity: snap.identity,
    encounter: snap.encounter,
    observations: snap.observations,
    practitionerName: report.authorName,
    generatedAt: localCalendarDate(report.finalizedAt ?? report.updatedAt),
    contentApproved: snap.contentApproved,
    narrative: report.narrative,
    signatures: reportSignatureLines(report, numbers),
    integrityVerified,
    ...(snap.letter ? { letter: snap.letter } : {}),
  }
}
