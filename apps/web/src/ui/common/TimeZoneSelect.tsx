import { NativeSelect } from './primitives'

/** The IANA zone this computer runs in — the facility's, when the computer sits in the facility. */
export function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

/** Every IANA zone this browser knows, plus `value` if the browser does not list it. */
function timeZoneChoices(value: string): string[] {
  const known = Intl.supportedValuesOf('timeZone')
  return value && !known.includes(value) ? [value, ...known] : known
}

/**
 * A facility time zone, as its IANA name (`Africa/Bamako`). The names are the zones' own and are
 * not translated: they are what an operator reads in every other tool too.
 */
export function TimeZoneSelect({
  label,
  description,
  value,
  onChange,
  isRequired = false,
}: {
  label: string
  description?: string
  value: string
  onChange: (zone: string) => void
  isRequired?: boolean
}) {
  return (
    <NativeSelect
      label={label}
      description={description}
      isRequired={isRequired}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {timeZoneChoices(value).map((zone) => (
        <option key={zone} value={zone}>
          {zone}
        </option>
      ))}
    </NativeSelect>
  )
}
