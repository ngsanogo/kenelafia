import { useState } from 'react'
import { HelpCircle } from 'lucide-react'
import { IconButton, ModalShell } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { resolveHelp, type HelpTopicKey } from './helpContent'

/**
 * A per-screen help affordance: an icon button that opens a modal with the screen's help, resolved
 * from the i18n catalogue (`resolveHelp`). The roles the topic addresses are shown before the
 * content, so a reader knows at a glance whether it is meant for them.
 *
 * Text is never hard-coded here: `resolveHelp` reads it from `S.help`, so it is translated by the
 * same mechanism as the rest of the interface.
 */
export function HelpButton({ topic }: { topic: HelpTopicKey }) {
  const [open, setOpen] = useState(false)
  const help = resolveHelp(topic)
  return (
    <>
      <IconButton label={S.help.open} onPress={() => setOpen(true)}>
        <HelpCircle size={18} aria-hidden />
      </IconButton>
      {open ? (
        <ModalShell onClose={() => setOpen(false)} title={help.title}>
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted">
              {S.help.rolesLabel} : {help.roles.join(' · ')}
            </p>
            {help.body.map((paragraph, i) => (
              <p key={i} className="text-base text-ink">
                {paragraph}
              </p>
            ))}
          </div>
        </ModalShell>
      ) : null}
    </>
  )
}
