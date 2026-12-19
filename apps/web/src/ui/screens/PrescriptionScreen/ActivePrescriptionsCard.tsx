import { CircleX, FilePen, Printer, Repeat } from 'lucide-react'
import { Card, Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import type { Patient, Prescription } from '@kenelafia/domain/entities'
import { formatMedicationLabel } from '@kenelafia/domain/prescription'
import { SealStatusBadge } from '@/ui/common/SealStatusBadge'
import { RowAction } from '@/ui/screens/RowAction'
import { QueueBody } from '@/ui/common/QueueBody'
import { formatPatientName } from '@/ui/patient/patientLabels'
import type { ModuleScreenProps } from '@/ui/modules/contract'

/** Board of active prescriptions with print / renew / revise / cancel actions. */
export function ActivePrescriptionsCard({
  active,
  patients,
  seals,
  loadError,
  nav,
  onPrint,
  onRenew,
  onRevise,
  onCancel,
}: {
  active: Prescription[] | null
  patients: Map<string, Patient>
  seals: Map<string, boolean>
  loadError: string | null
  nav: ModuleScreenProps['nav']
  onPrint: (rx: Prescription) => void
  onRenew: (rx: Prescription) => void
  onRevise: (rx: Prescription) => void
  onCancel: (rx: Prescription) => void
}) {
  const name = (id: string) => {
    const p = patients.get(id)
    return p ? formatPatientName(p) : id.slice(0, 8)
  }

  return (
    <Card
      title={
        <>
          {S.prescription.activeTitle}
          <span className="ml-2 font-normal text-muted tabular-nums">{active?.length ?? '…'}</span>
        </>
      }
    >
      <QueueBody
        loading={active == null}
        empty={(active?.length ?? 0) === 0}
        emptyMessage={S.prescription.activeEmpty}
        loadError={loadError}
      >
        {/* Sized by its section, not by its rows: a wide table scrolls in its own region. */}
        <Table caption={S.prescription.activeTitle} captionHidden>
          <thead>
            <tr>
              <th scope="col" className={TH_CLASS}>
                {S.common.date}
              </th>
              <th scope="col" className={TH_CLASS}>
                {S.prescription.patientLabel}
              </th>
              <th scope="col" className={TH_CLASS}>
                {S.prescription.linesTitle}
              </th>
              <th scope="col" className={TH_CLASS}>
                {S.prescription.colSeal}
              </th>
              <th scope="col" className={TH_CLASS}>
                <span className="sr-only">{S.common.actions}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {(active ?? []).map((rx) => (
              <tr key={rx.id} className={TR_CLASS}>
                <td className={`${TD_CLASS} whitespace-nowrap text-muted tabular-nums`}>
                  {formatRecordedDay(rx.prescribedAt)}
                  {rx.supersedes ? (
                    <span className="block text-xs text-muted">{S.prescription.revisionBadge}</span>
                  ) : null}
                </td>
                <td className={TD_CLASS}>
                  <button
                    type="button"
                    onClick={() => nav.dispatch({ kind: 'open-patient', patientId: rx.patientId })}
                    className="inline-flex rounded-sm text-left font-semibold text-ink underline-offset-2 hover:underline"
                  >
                    {name(rx.patientId)}
                  </button>
                </td>
                <td className={TD_CLASS}>
                  <ul>
                    {rx.lines.map((l, i) => (
                      <li key={i}>{formatMedicationLabel(l)}</li>
                    ))}
                  </ul>
                </td>
                {/* The badge has no text baseline of its own (it starts with an icon): top-aligned,
                    padded to sit on the row's first line. */}
                <td className="px-3 pt-3 pb-2 align-top whitespace-nowrap">
                  <SealStatusBadge
                    intact={seals.get(rx.id) === true}
                    intactLabel={S.prescription.sealIntact}
                    brokenLabel={S.prescription.sealBroken}
                  />
                </td>
                <td className="px-3 align-baseline">
                  {/* Four actions do not fit beside the seal on a laptop: they wrap in their cell
                      rather than push the last one past the board's edge. */}
                  <div className="flex flex-wrap justify-end gap-1">
                    <RowAction icon={Printer} label={S.prescription.print} onPress={() => onPrint(rx)} />
                    <RowAction
                      icon={Repeat}
                      label={S.prescription.renew}
                      isDisabled={seals.get(rx.id) !== true}
                      onPress={() => onRenew(rx)}
                    />
                    <RowAction
                      icon={FilePen}
                      label={S.prescription.revise}
                      // A broken seal cannot be revised (its lines would be re-signed): re-issue instead.
                      isDisabled={seals.get(rx.id) !== true}
                      onPress={() => onRevise(rx)}
                    />
                    <RowAction
                      icon={CircleX}
                      label={S.prescription.cancel}
                      danger
                      onPress={() => onCancel(rx)}
                    />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </QueueBody>
    </Card>
  )
}
