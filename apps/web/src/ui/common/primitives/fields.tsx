import {
  useId,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react'
import { AlertTriangle, ChevronDown, Eye, EyeOff } from 'lucide-react'
import { S, fmt } from '@/i18n'
import { formatRecordedDate, formatRecordedDateTime, typedDayInWords } from '@/ui/agenda/agendaFormat'
import { useTypedNumber, type TypedNumberOptions } from '../useTypedNumber'
import {
  Button as RACButton,
  FieldError,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Popover,
  Select as RACSelect,
  SelectValue,
  TextField as RACTextField,
  type TextFieldProps as RACTextFieldProps,
  Text,
  type ValidationResult,
} from 'react-aria-components'

/** Visible required-field marker (decorative `*` + text read by screen readers). */
function RequiredMark() {
  return (
    <>
      <span aria-hidden="true" className="text-alert">
        {' '}
        *
      </span>
      <span className="sr-only"> {S.common.required}</span>
    </>
  )
}

/*
 * A field is a filled well with an edge along its foot: the edge holds 3:1 against the page so the
 * field reads as a field (WCAG 2.2 SC 1.4.11), the well keeps the page calm. Invalid turns the edge
 * to alert; the message under it says what to do.
 */
export const FIELD_LABEL_CLASS = 'text-sm font-medium text-ink'

/** One control alone (input, select, text area). `aria-invalid` covers a plain text area. */
export const FIELD_CLASS =
  'min-h-10 w-full rounded-t-md border-0 border-b border-edge bg-fill px-3 py-2 text-base text-ink transition-colors placeholder:text-muted hover:bg-fill-strong disabled:cursor-not-allowed disabled:opacity-50 user-invalid:border-alert data-[invalid]:border-alert aria-[invalid=true]:border-alert'

/**
 * Dense table-cell variant of `FIELD_CLASS` (`text-sm`). Full-page forms stay on `text-base`;
 * prescription line grids, agenda chrome and the selects of a table may use this compact size.
 */
export const FIELD_CLASS_COMPACT =
  'min-h-10 w-full rounded-t-md border-0 border-b border-edge bg-fill px-3 py-2 text-sm text-ink transition-colors placeholder:text-muted hover:bg-fill-strong disabled:cursor-not-allowed disabled:opacity-50 user-invalid:border-alert data-[invalid]:border-alert aria-[invalid=true]:border-alert'

/** A control inside a field group (a password with its toggle, a measure with its unit). */
export const FIELD_INNER_CLASS =
  'min-h-10 w-full min-w-0 border-0 bg-transparent px-3 py-2 text-base text-ink outline-none placeholder:text-muted'

/** The well around a control and what sits beside it; `data-invalid` turns its edge to alert. */
export const FIELD_GROUP_CLASS =
  'flex w-full items-stretch rounded-t-md border-b border-edge bg-fill transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ink hover:bg-fill-strong data-[invalid]:border-alert'

/** Search box well with a leading icon: same tokens as `FIELD_GROUP_CLASS`, centred. */
export const SEARCH_WELL_CLASS =
  'flex w-full items-center gap-2 rounded-t-md border-b border-edge bg-fill px-3 transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ink hover:bg-fill-strong data-[invalid]:border-alert'

function PasswordVisibilityToggle({ visible, onToggle }: { visible: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={visible ? S.common.hidePassword : S.common.showPassword}
      aria-pressed={visible}
      className="flex shrink-0 items-center justify-center self-stretch px-3 text-muted transition-colors hover:text-ink"
    >
      {visible ? (
        <EyeOff size={16} strokeWidth={1.75} aria-hidden />
      ) : (
        <Eye size={16} strokeWidth={1.75} aria-hidden />
      )}
    </button>
  )
}

/** Native password input with show/hide toggle (lock overlay, etc.). */
export function NativePasswordInput({
  className = '',
  inputClassName = '',
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { inputClassName?: string }) {
  const [visible, setVisible] = useState(false)
  return (
    <div className={`${FIELD_GROUP_CLASS} ${className}`}>
      <input
        {...props}
        type={visible ? 'text' : 'password'}
        className={`${FIELD_INNER_CLASS} ${inputClassName}`}
      />
      <PasswordVisibilityToggle visible={visible} onToggle={() => setVisible((v) => !v)} />
    </div>
  )
}

/**
 * Styled native `<select>` — matches Field sizing (SSOT for native dropdowns). With a `label` it
 * also draws its `description` and its `errorMessage`, both tied to the control for screen readers.
 */
export function NativeSelect({
  label,
  description,
  errorMessage,
  className = '',
  isRequired = false,
  compact = false,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & {
  label?: string
  description?: string
  errorMessage?: string
  isRequired?: boolean
  /** In a table cell: `FIELD_CLASS_COMPACT`, never narrower than its longest choice. */
  compact?: boolean
}) {
  const id = useId()
  const describedBy =
    [props['aria-describedby'], description ? `${id}-hint` : null, errorMessage ? `${id}-error` : null]
      .filter(Boolean)
      .join(' ') || undefined
  const select = (
    <select
      {...props}
      aria-invalid={errorMessage ? true : props['aria-invalid']}
      aria-describedby={describedBy}
      className={`${compact ? `${FIELD_CLASS_COMPACT} min-w-max` : FIELD_CLASS} ${props.multiple ? 'py-2' : ''} ${className}`}
    />
  )
  if (!label) return select
  return (
    <div className="flex flex-col gap-2">
      <label className="flex flex-col gap-2">
        <span className={FIELD_LABEL_CLASS}>
          {label}
          {isRequired ? <RequiredMark /> : null}
        </span>
        {select}
      </label>
      {description ? (
        <p id={`${id}-hint`} className="text-sm text-muted">
          {description}
        </p>
      ) : null}
      {errorMessage ? (
        <p id={`${id}-error`} className="flex items-start gap-1 text-sm text-alert">
          <span className="flex h-5 shrink-0 items-center">
            <AlertTriangle size={16} aria-hidden />
          </span>
          <span>{errorMessage}</span>
        </p>
      ) : null}
    </div>
  )
}

type BrowserRefusal = ValidationResult['validationDetails']

/** What the browser refuses in any field, in our words: it speaks its own language, not the screen's. */
function refusalInWords(details: BrowserRefusal): string | undefined {
  if (details.valueMissing) return S.common.required
  // `email` is the only type that mismatches here, and `time` the only one left half typed.
  if (details.typeMismatch) return S.validation.emailIncomplete
  if (details.badInput) return S.validation.timeIncomplete
  return undefined
}

/** The line under a field when its value is refused: an icon and a sentence that says what to do. */
function FieldErrorLine({
  children,
  refusal,
}: {
  children?: ReactNode
  /** Words closer to this field than {@link refusalInWords}. */
  refusal?: (details: BrowserRefusal) => string | undefined
}) {
  return (
    <FieldError className="flex items-start gap-1 text-sm text-alert">
      {({ validationDetails, validationErrors }) => (
        <>
          <span className="flex h-5 shrink-0 items-center">
            <AlertTriangle size={16} aria-hidden />
          </span>
          <span>
            {children ??
              refusal?.(validationDetails) ??
              refusalInWords(validationDetails) ??
              validationErrors.join(' ')}
          </span>
        </>
      )}
    </FieldError>
  )
}

/**
 * Labelled day (or day and time). The browser's own field, so a tablet shows its picker, with two
 * things it does not give: the day in words under it, because the browser reads `04/12` in the order
 * of its own language, and a refusal in the language of the product.
 */
export function DateField({
  label,
  value,
  onChange,
  withTime = false,
  max,
  description,
  errorMessage,
  ...props
}: Omit<RACTextFieldProps, 'value' | 'defaultValue' | 'onChange' | 'type' | 'children' | 'className'> & {
  label: string
  value: string
  onChange: (value: string) => void
  withTime?: boolean
  /** Last day allowed, `YYYY-MM-DD`; with a time, the last minute, `YYYY-MM-DDTHH:mm`. */
  max?: string
  description?: string
  errorMessage?: string
}) {
  const inWords = typedDayInWords(value)
  // Our own id: React Aria ties a description to the field only if it was there from the start.
  const hintId = useId()
  const hasHint = Boolean(inWords || description)
  return (
    <RACTextField
      {...props}
      aria-describedby={hasHint ? hintId : undefined}
      type={withTime ? 'datetime-local' : 'date'}
      value={value}
      onChange={onChange}
      isInvalid={props.isInvalid ?? (errorMessage ? true : undefined)}
      className="flex flex-col gap-1"
    >
      <Label className={FIELD_LABEL_CLASS}>
        {label}
        {props.isRequired ? <RequiredMark /> : null}
      </Label>
      <Input max={max} className={`${FIELD_CLASS} tabular-nums`} />
      {hasHint ? (
        <div id={hintId} className="flex flex-col text-sm text-muted">
          {inWords ? <span>{inWords}</span> : null}
          {description ? <span>{description}</span> : null}
        </div>
      ) : null}
      <FieldErrorLine
        refusal={(details) => {
          if (details.badInput) return S.validation.dateIncomplete
          if (details.valueMissing) return S.validation.dateRequired
          if (details.rangeOverflow && max)
            return fmt(S.validation.dateTooLate, {
              date: withTime ? formatRecordedDateTime(max) : formatRecordedDate(max),
            })
          return undefined
        }}
      >
        {errorMessage}
      </FieldErrorLine>
    </RACTextField>
  )
}

/** Labelled text field (React Aria TextField). `errorMessage` marks it invalid and says why. */
export function Field({
  label,
  description,
  errorMessage,
  inputMode,
  autoComplete,
  placeholder,
  type,
  ...props
}: RACTextFieldProps & {
  label: string
  description?: string
  errorMessage?: string
  inputMode?: 'text' | 'numeric' | 'tel' | 'email' | 'decimal'
  autoComplete?: string
  placeholder?: string
}) {
  const [passwordVisible, setPasswordVisible] = useState(false)
  const isPassword = type === 'password'
  const resolvedType = isPassword ? (passwordVisible ? 'text' : 'password') : type

  return (
    <RACTextField
      {...props}
      type={resolvedType}
      isInvalid={props.isInvalid ?? (errorMessage ? true : undefined)}
      className="flex flex-col gap-1"
    >
      <Label className={FIELD_LABEL_CLASS}>
        {label}
        {props.isRequired ? <RequiredMark /> : null}
      </Label>
      {isPassword ? (
        <div className={FIELD_GROUP_CLASS}>
          <Input
            inputMode={inputMode}
            autoComplete={autoComplete}
            placeholder={placeholder}
            className={FIELD_INNER_CLASS}
          />
          <PasswordVisibilityToggle
            visible={passwordVisible}
            onToggle={() => setPasswordVisible((v) => !v)}
          />
        </div>
      ) : (
        <Input
          inputMode={inputMode}
          autoComplete={autoComplete}
          placeholder={placeholder}
          className={FIELD_CLASS}
        />
      )}
      {description ? (
        <Text slot="description" className="text-sm text-muted">
          {description}
        </Text>
      ) : null}
      <FieldErrorLine>{errorMessage}</FieldErrorLine>
    </RACTextField>
  )
}

/**
 * Labelled numeric field. React Aria's own NumberField is not used: it reads in the language of the
 * browser and silently drops the mark it does not expect (`37.5` became 375), steps on the wheel,
 * and brings a value outside the bounds back to the nearest one.
 */
export function NumberInput({
  label,
  description,
  errorMessage,
  placeholder,
  value,
  onChange,
  minValue,
  maxValue,
  decimals,
  grouping,
  isInvalid,
  ...props
}: Omit<RACTextFieldProps, 'value' | 'defaultValue' | 'onChange' | 'type' | 'children' | 'className'> &
  TypedNumberOptions & {
    label: string
    description?: string
    errorMessage?: string
    placeholder?: string
  }) {
  const number = useTypedNumber({ value, onChange, minValue, maxValue, decimals, grouping })
  const message = number.refusal ?? errorMessage
  return (
    <RACTextField
      {...props}
      {...number.field}
      isInvalid={isInvalid ?? (message ? true : undefined)}
      className="flex flex-col gap-2"
    >
      <Label className={FIELD_LABEL_CLASS}>
        {label}
        {props.isRequired ? <RequiredMark /> : null}
      </Label>
      <Input {...number.input} placeholder={placeholder} className={`${FIELD_CLASS} tabular-nums`} />
      {description ? (
        <Text slot="description" className="text-sm text-muted">
          {description}
        </Text>
      ) : null}
      <FieldErrorLine>{message}</FieldErrorLine>
    </RACTextField>
  )
}

export interface SelectOption {
  key: string
  label: string
}

/** Labelled dropdown (React Aria Select — accessible, keyboard-first). */
export function SelectField({
  label,
  options,
  selectedKey,
  onChange,
  className = '',
  isRequired = false,
  isDisabled = false,
  errorMessage,
  placeholder = S.common.selectPlaceholder,
}: {
  label: string
  options: SelectOption[]
  selectedKey: string
  onChange: (key: string) => void
  className?: string
  isRequired?: boolean
  isDisabled?: boolean
  errorMessage?: string
  placeholder?: string
}) {
  return (
    <RACSelect
      selectedKey={selectedKey}
      onSelectionChange={(k) => onChange(String(k))}
      isRequired={isRequired}
      isDisabled={isDisabled}
      isInvalid={errorMessage ? true : undefined}
      placeholder={placeholder}
      className={`flex flex-col gap-2 ${className}`}
    >
      <Label className={FIELD_LABEL_CLASS}>
        {label}
        {isRequired ? <RequiredMark /> : null}
      </Label>
      <RACButton className={`flex items-center justify-between gap-2 text-left ${FIELD_CLASS}`}>
        <SelectValue className="min-w-0 break-words data-[placeholder]:text-muted" />
        <ChevronDown size={16} className="shrink-0 text-muted" aria-hidden />
      </RACButton>
      <FieldErrorLine>{errorMessage}</FieldErrorLine>
      <Popover className="w-(--trigger-width) overflow-auto rounded-md bg-surface shadow-overlay">
        <ListBox className="p-1 outline-none">
          {options.map((o) => (
            <ListBoxItem
              key={o.key}
              id={o.key}
              className="cursor-pointer rounded-sm px-3 py-2 text-sm text-ink outline-none transition-colors focus:bg-fill selected:bg-fill-strong selected:font-semibold"
            >
              {o.label}
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </RACSelect>
  )
}

/** Labelled multi-line field (`Field` only draws a single-line input). */
export function AreaField({
  label,
  value,
  onChange,
  rows,
  placeholder,
  className = '',
  disabled,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  rows: number
  placeholder?: string
  className?: string
  disabled?: boolean
}) {
  return (
    <label className="flex flex-col gap-2">
      <span className={FIELD_LABEL_CLASS}>{label}</span>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={rows}
        placeholder={placeholder}
        disabled={disabled}
        className={`${FIELD_CLASS} ${className}`}
      />
    </label>
  )
}
