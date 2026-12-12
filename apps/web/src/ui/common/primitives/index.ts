/*
 * The base components of the Register direction. Every value comes from
 * the tokens in packages/config/tailwind/theme.css; the design-system gallery (Settings, `pnpm dev`)
 * shows each component in every state.
 *
 * Rules these components carry so screens do not have to:
 * - the accent belongs to `variant="primary"` only, and a screen has one;
 * - selection and focus are ink;
 * - status is a word or an icon first, a tone second;
 * - nothing truncates: text wraps.
 */

export { Button, FileButton, Spinner, IconButton, Kbd } from './buttons'
export {
  FIELD_LABEL_CLASS,
  FIELD_CLASS,
  FIELD_CLASS_COMPACT,
  FIELD_INNER_CLASS,
  FIELD_GROUP_CLASS,
  SEARCH_WELL_CLASS,
  NativePasswordInput,
  NativeSelect,
  Field,
  DateField,
  NumberInput,
  SelectField,
  AreaField,
  type SelectOption,
} from './fields'
export { SectionHeading, Card, Table, TH_CLASS, TD_CLASS, TR_CLASS } from './structure'
export { Alert, Badge, IconCircle, EmptyState, type AlertTone, type BadgeTone } from './feedback'
export { ModalShell, Sheet, BottomBanner } from './overlays'
export { nextTabIndex, TabStrip, TabPanel, SegmentedControl } from './tabs'
