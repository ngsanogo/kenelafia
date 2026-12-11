import { FIELD_DATE_CLASS, FIELD_LABEL_CLASS } from '@/ui/common/primitives'

/** Native date input so the device can show its own picker. */
export function DateInput({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <label className="flex flex-col gap-2">
      <span className={FIELD_LABEL_CLASS}>{label}</span>
      <input
        type="date"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={FIELD_DATE_CLASS}
      />
    </label>
  )
}
