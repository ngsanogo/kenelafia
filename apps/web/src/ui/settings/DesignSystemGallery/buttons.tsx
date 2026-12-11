import { X } from 'lucide-react'
import { Button, IconButton, Table, TD_CLASS, TH_CLASS } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { Frozen, Specimen } from './galleryChrome'

type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger'

/**
 * The hover each variant applies in primitives.tsx (`hover:…`), frozen. The `!` is needed only
 * here: the variant's own background is the same property, and would otherwise win by its place
 * in the stylesheet.
 */
const BUTTON_VARIANTS: readonly { variant: ButtonVariant; label: () => string; hover: string }[] = [
  { variant: 'primary', label: () => S.designGallery.variants.primary, hover: 'bg-accent-hover!' },
  { variant: 'secondary', label: () => S.designGallery.variants.secondary, hover: 'bg-fill-strong!' },
  { variant: 'quiet', label: () => S.designGallery.variants.quiet, hover: 'bg-fill!' },
  { variant: 'danger', label: () => S.designGallery.variants.danger, hover: 'opacity-90' },
]

/** The global focus ring of index.css, frozen. */
const FOCUS_RING = 'outline-2 outline-offset-2 outline-ink'

export function ButtonMatrix() {
  const states = S.designGallery.states
  return (
    <div className="flex flex-col gap-4">
      <Table caption={S.designGallery.buttonsTitle} captionHidden>
        <thead>
          <tr>
            <th className={TH_CLASS}>{S.designGallery.variantCol}</th>
            <th className={TH_CLASS}>{states.rest}</th>
            <th className={TH_CLASS}>{states.hover}</th>
            <th className={TH_CLASS}>{states.focus}</th>
            <th className={TH_CLASS}>{states.disabled}</th>
            <th className={TH_CLASS}>{states.pending}</th>
          </tr>
        </thead>
        <tbody>
          {BUTTON_VARIANTS.map(({ variant, label, hover }) => (
            <tr key={variant}>
              <th scope="row" className={`${TD_CLASS} text-left font-mono font-normal text-muted`}>
                {variant}
              </th>
              <td className={TD_CLASS}>
                <Button variant={variant}>{label()}</Button>
              </td>
              <Frozen>
                <Button variant={variant} className={hover}>
                  {label()}
                </Button>
              </Frozen>
              <Frozen>
                <Button variant={variant} className={FOCUS_RING}>
                  {label()}
                </Button>
              </Frozen>
              <Frozen>
                <Button variant={variant} isDisabled>
                  {label()}
                </Button>
              </Frozen>
              <Frozen>
                <Button variant={variant} isPending>
                  {label()}
                </Button>
              </Frozen>
            </tr>
          ))}
        </tbody>
      </Table>
      <p className="text-sm text-muted">{S.designGallery.staticNote}</p>
      <div className="flex flex-wrap items-end gap-8">
        <Specimen caption={S.designGallery.sizeLg}>
          <Button variant="primary" size="lg">
            {S.designGallery.variants.primary}
          </Button>
        </Specimen>
        <Specimen caption={S.designGallery.iconButton}>
          <IconButton label={S.common.close}>
            <X size={18} aria-hidden />
          </IconButton>
        </Specimen>
      </div>
    </div>
  )
}
