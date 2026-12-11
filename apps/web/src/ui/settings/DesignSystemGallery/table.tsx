import { CircleCheck, CircleDashed, LogIn, type LucideIcon } from 'lucide-react'
import { Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S } from '@/i18n'

/** Synthetic register rows: names invented for the gallery, never a real patient. */
const TABLE_ROWS: readonly {
  time: string
  name: string
  reason: () => string
  status: () => string
  icon: LucideIcon
}[] = [
  {
    time: '08:00',
    name: 'Awa Sissoko',
    reason: () => S.designGallery.optionCpn,
    status: () => S.designGallery.statusDone,
    icon: CircleCheck,
  },
  {
    time: '10:00',
    name: 'Yaya Coulibaly',
    reason: () => S.designGallery.optionGeneral,
    status: () => S.designGallery.statusArrived,
    icon: LogIn,
  },
  {
    time: '10:30',
    name: 'Fanta Camara',
    reason: () => S.designGallery.optionCpn,
    status: () => S.designGallery.statusPlanned,
    icon: CircleDashed,
  },
]
const SELECTED_ROW = 1

export function TableSpecimen() {
  return (
    <div className="flex flex-col gap-2">
      <Table caption={S.designGallery.tableCaption}>
        <thead>
          <tr>
            <th className={TH_CLASS}>{S.designGallery.colTime}</th>
            <th className={TH_CLASS}>{S.designGallery.colPatient}</th>
            <th className={TH_CLASS}>{S.designGallery.colReason}</th>
            <th className={TH_CLASS}>{S.designGallery.colStatus}</th>
          </tr>
        </thead>
        <tbody>
          {TABLE_ROWS.map((row, i) => {
            const Icon = row.icon
            const selected = i === SELECTED_ROW
            return (
              <tr key={row.time} aria-selected={selected} className={TR_CLASS}>
                <td className={`${TD_CLASS} font-semibold tabular-nums`}>{row.time}</td>
                <td className={`${TD_CLASS} text-base ${selected ? 'font-semibold' : ''}`}>
                  {row.name}
                </td>
                <td className={TD_CLASS}>{row.reason()}</td>
                <td className={TD_CLASS}>
                  <span className="inline-flex items-center gap-1">
                    <Icon size={14} aria-hidden />
                    {row.status()}
                  </span>
                </td>
              </tr>
            )
          })}
        </tbody>
      </Table>
      <p className="text-sm text-muted">{S.designGallery.tableHint}</p>
    </div>
  )
}
