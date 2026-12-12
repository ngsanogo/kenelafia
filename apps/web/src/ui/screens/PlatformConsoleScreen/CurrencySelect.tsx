import { useMemo } from 'react'
import { getIntlLocaleTag } from '@/i18n/locale'
import { NativeSelect } from '@/ui/common/primitives'

/** The currency a facility will count in, by the name the reader knows it under. */
export function CurrencySelect({
  label,
  description,
  value,
  onChange,
}: {
  label: string
  description: string
  value: string
  onChange: (currency: string) => void
}) {
  const locale = getIntlLocaleTag()
  const choices = useMemo(() => {
    const names = new Intl.DisplayNames(locale, { type: 'currency' })
    return Intl.supportedValuesOf('currency')
      .map((code) => ({ code, name: names.of(code) ?? code }))
      .sort((a, b) => a.name.localeCompare(b.name, locale))
  }, [locale])
  return (
    <NativeSelect
      label={label}
      description={description}
      isRequired
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {choices.map(({ code, name }) => (
        <option key={code} value={code}>
          {`${name} (${code})`}
        </option>
      ))}
    </NativeSelect>
  )
}
