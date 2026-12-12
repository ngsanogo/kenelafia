import { AlertTriangle, Plus, Trash2 } from 'lucide-react'
import { Button, Field, IconButton, SelectField } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { PatientIdentifier } from '@/core/identifier'
import { identifierChoices, identifierLabel } from './patientIdentifierInput'

/**
 * Identifier rows hold raw input; shape checks run on save. Empty rows are legal here; refusals
 * sit under the list (`errorMessage`), not on a single row.
 */
export function PatientIdentifierFields({
  identifiers,
  setIdentifiers,
  nationalIdName,
  errorMessage,
}: {
  identifiers: PatientIdentifier[]
  setIdentifiers: (next: PatientIdentifier[]) => void
  /** What the facility's country calls its national number (`SiteConfig.nationalIdName`). */
  nationalIdName?: string
  errorMessage?: string
}) {
  const patch = (at: number, over: Partial<PatientIdentifier>) =>
    setIdentifiers(identifiers.map((id, i) => (i === at ? { ...id, ...over } : id)))

  return (
    <div className="flex flex-col gap-6">
      {identifiers.map((id, at) => (
        // Index as key: rows have no stable identity while being typed, and a value-derived key
        // would remount the field on every keystroke, losing focus.
        <div key={at} className="flex items-end gap-2">
          <div className="grid min-w-0 flex-1 gap-4 sm:grid-cols-2 sm:gap-2">
            <SelectField
              label={S.patient.identifierSystem}
              options={identifierChoices(id, nationalIdName).map((c) => ({
                key: c.system,
                label: identifierLabel(c),
              }))}
              selectedKey={id.system}
              onChange={(k) =>
                patch(at, {
                  name: undefined,
                  ...identifierChoices(id, nationalIdName).find((c) => c.system === k),
                })
              }
            />
            <Field
              label={S.patient.identifierValue}
              value={id.value}
              onChange={(v) => patch(at, { value: v })}
              autoComplete="off"
            />
          </div>
          <IconButton
            label={S.patient.identifierRemove}
            onPress={() => setIdentifiers(identifiers.filter((_, i) => i !== at))}
          >
            <Trash2 size={16} aria-hidden />
          </IconButton>
        </div>
      ))}

      {errorMessage ? (
        <p role="alert" className="flex items-start gap-1 text-sm text-alert">
          <span className="flex h-5 shrink-0 items-center">
            <AlertTriangle size={16} aria-hidden />
          </span>
          {errorMessage}
        </p>
      ) : null}

      <div>
        <Button
          type="button"
          variant="quiet"
          className="-ml-4"
          onPress={() =>
            setIdentifiers([
              ...identifiers,
              { ...identifierChoices(undefined, nationalIdName)[0], value: '' },
            ])
          }
        >
          <Plus size={16} aria-hidden /> {S.patient.identifierAdd}
        </Button>
      </div>
    </div>
  )
}
