import { useState } from 'react'
import { AreaField, Field, NativeSelect, SelectField } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { Specimen } from './galleryChrome'

function selectOptions() {
  return [
    { key: 'cpn', label: S.designGallery.optionCpn },
    { key: 'general', label: S.designGallery.optionGeneral },
  ]
}

export function FieldStates() {
  const states = S.designGallery.states
  const [filled, setFilled] = useState(S.designGallery.fieldValue)
  const [empty, setEmpty] = useState('')
  return (
    <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
      <Specimen caption={states.empty}>
        <Field label={S.designGallery.fieldLabel} value={empty} onChange={setEmpty} />
      </Specimen>
      <Specimen caption={states.filled}>
        <Field label={S.designGallery.fieldLabel} value={filled} onChange={setFilled} />
      </Specimen>
      <Specimen caption={states.focus} frozen>
        <div className="[&_input]:outline-2 [&_input]:outline-offset-2 [&_input]:outline-ink">
          <Field label={S.designGallery.fieldLabel} value={S.designGallery.fieldValue} />
        </div>
      </Specimen>
      <Specimen caption={states.disabled}>
        <Field label={S.designGallery.fieldLabel} value={S.designGallery.fieldValue} isDisabled />
      </Specimen>
      <Specimen caption={states.error}>
        <Field
          label={S.designGallery.fieldLabel}
          value="C"
          errorMessage={S.designGallery.fieldErrorMsg}
        />
      </Specimen>
      <Specimen caption={states.described}>
        <Field
          label={S.designGallery.fieldLabel}
          value={S.designGallery.fieldValue}
          description={S.designGallery.fieldHint}
        />
      </Specimen>
      <Specimen caption={states.filled}>
        <AreaField
          label={S.designGallery.fieldLabel}
          value={S.designGallery.fieldValue}
          onChange={() => undefined}
          rows={3}
        />
      </Specimen>
    </div>
  )
}

export function SelectFieldStates() {
  const states = S.designGallery.states
  const [picked, setPicked] = useState('cpn')
  const [unpicked, setUnpicked] = useState('')
  const options = selectOptions()
  return (
    <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
      <Specimen caption={states.empty}>
        <SelectField
          label={S.designGallery.selectLabel}
          options={options}
          selectedKey={unpicked}
          onChange={setUnpicked}
        />
      </Specimen>
      <Specimen caption={states.filled}>
        <SelectField
          label={S.designGallery.selectLabel}
          options={options}
          selectedKey={picked}
          onChange={setPicked}
        />
      </Specimen>
      <Specimen caption={states.focus} frozen>
        <div className="[&_button]:outline-2 [&_button]:outline-offset-2 [&_button]:outline-ink">
          <SelectField
            label={S.designGallery.selectLabel}
            options={options}
            selectedKey="cpn"
            onChange={() => undefined}
          />
        </div>
      </Specimen>
      <Specimen caption={states.disabled}>
        <SelectField
          label={S.designGallery.selectLabel}
          options={options}
          selectedKey="cpn"
          onChange={() => undefined}
          isDisabled
        />
      </Specimen>
      <Specimen caption={states.error}>
        <SelectField
          label={S.designGallery.selectLabel}
          options={options}
          selectedKey=""
          onChange={() => undefined}
          errorMessage={S.designGallery.selectErrorMsg}
        />
      </Specimen>
      <Specimen caption={states.described}>
        <p className="text-sm text-muted">{S.designGallery.notSupported}</p>
      </Specimen>
    </div>
  )
}

export function NativeSelectStates() {
  const states = S.designGallery.states
  const [picked, setPicked] = useState('cpn')
  const [unpicked, setUnpicked] = useState('')
  const options = (
    <>
      <option value="">{S.common.selectPlaceholder}</option>
      {selectOptions().map((o) => (
        <option key={o.key} value={o.key}>
          {o.label}
        </option>
      ))}
    </>
  )
  return (
    <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
      <Specimen caption={states.empty}>
        <NativeSelect
          label={S.designGallery.selectLabel}
          value={unpicked}
          onChange={(e) => setUnpicked(e.target.value)}
        >
          {options}
        </NativeSelect>
      </Specimen>
      <Specimen caption={states.filled}>
        <NativeSelect
          label={S.designGallery.selectLabel}
          value={picked}
          onChange={(e) => setPicked(e.target.value)}
        >
          {options}
        </NativeSelect>
      </Specimen>
      <Specimen caption={states.focus} frozen>
        <div className="[&_select]:outline-2 [&_select]:outline-offset-2 [&_select]:outline-ink">
          <NativeSelect label={S.designGallery.selectLabel} value="cpn" onChange={() => undefined}>
            {options}
          </NativeSelect>
        </div>
      </Specimen>
      <Specimen caption={states.disabled}>
        <NativeSelect
          label={S.designGallery.selectLabel}
          value="cpn"
          onChange={() => undefined}
          disabled
        >
          {options}
        </NativeSelect>
      </Specimen>
      <Specimen caption={states.error}>
        <NativeSelect
          label={S.designGallery.selectLabel}
          value=""
          onChange={() => undefined}
          errorMessage={S.designGallery.selectErrorMsg}
        >
          {options}
        </NativeSelect>
      </Specimen>
      <Specimen caption={states.described}>
        <NativeSelect
          label={S.designGallery.selectLabel}
          value="cpn"
          onChange={() => undefined}
          description={S.designGallery.selectHint}
        >
          {options}
        </NativeSelect>
      </Specimen>
    </div>
  )
}
