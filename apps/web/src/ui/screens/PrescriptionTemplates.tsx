import { useCallback, useState } from 'react'
import { Archive, BookmarkPlus } from 'lucide-react'
import type { MedicationLine, PrescriptionTemplate } from '@kenelafia/domain/entities'
import { formatMedicationLabel } from '@kenelafia/domain/prescription'
import { S, fmt } from '@/i18n'
import type { WriteContext } from '@/repo/repository'
import {
  archivePrescriptionTemplate,
  listPrescriptionTemplates,
  savePrescriptionTemplate,
  TEMPLATE_NAME_MAX,
} from '@/repo/prescriptionTemplates'
import {
  Alert,
  Button,
  Card,
  Field,
  NativeSelect,
  Table,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
} from '@/ui/common/primitives'
import { useLoadable } from '@/ui/common/useLoadable'
import { userFacingError } from '@/ui/common/errorMessage'
import type { ModuleScreenProps } from '@/ui/modules/contract'

/** Apply a template onto the form, or save the form's complete lines as a new template. */
export function TemplateBar({
  rt,
  ctx,
  lines,
  onUse,
}: {
  rt: ModuleScreenProps['rt']
  ctx: WriteContext
  /** Complete lines on the form (what a new template would store). */
  lines: readonly MedicationLine[]
  onUse: (lines: MedicationLine[]) => void
}) {
  const load = useCallback(() => listPrescriptionTemplates(rt.repos, ctx.userId), [rt, ctx.userId])
  const { data: templates, reload } = useLoadable(load)
  const [saving, setSaving] = useState(false)
  const [name, setName] = useState('')
  const [shared, setShared] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  async function save() {
    try {
      const saved = await savePrescriptionTemplate(rt.repos, { name, lines, shared }, ctx)
      setMessage({ ok: true, text: fmt(S.prescription.templateSaved, { name: saved.name }) })
      setSaving(false)
      setName('')
      setShared(false)
      await reload()
    } catch (err) {
      setMessage({ ok: false, text: userFacingError(err, S.prescription.templateSaveFailed) })
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        {templates && templates.length > 0 ? (
          <NativeSelect
            label={S.prescription.templateUse}
            value=""
            onChange={(e) => {
              const template = templates.find((t) => t.id === e.target.value)
              if (template) onUse(template.lines)
            }}
          >
            <option value="">{S.prescription.templateChoose}</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </NativeSelect>
        ) : null}
        {lines.length > 0 && !saving ? (
          <Button variant="quiet" onPress={() => setSaving(true)}>
            <BookmarkPlus size={16} aria-hidden /> {S.prescription.templateSave}
          </Button>
        ) : null}
      </div>
      {saving ? (
        <div className="flex flex-col gap-3 rounded-md border border-line px-4 py-3">
          <Field
            label={S.prescription.templateName}
            value={name}
            onChange={setName}
            maxLength={TEMPLATE_NAME_MAX}
          />
          <label className="flex items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={shared}
              onChange={(e) => setShared(e.target.checked)}
              className="size-4 accent-ink"
            />
            {S.prescription.templateShared}
          </label>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" isDisabled={name.trim() === ''} onPress={() => void save()}>
              {S.prescription.templateSaveConfirm}
            </Button>
            <Button variant="quiet" onPress={() => setSaving(false)}>
              {S.common.cancel}
            </Button>
          </div>
        </div>
      ) : null}
      {message ? <Alert tone={message.ok ? 'success' : 'error'}>{message.text}</Alert> : null}
    </div>
  )
}

/** Own templates (archivable) and colleagues' shared ones. */
export function TemplatesCard({ rt, ctx }: { rt: ModuleScreenProps['rt']; ctx: WriteContext }) {
  const load = useCallback(() => listPrescriptionTemplates(rt.repos, ctx.userId), [rt, ctx.userId])
  const { data: templates, reload } = useLoadable(load)
  const [error, setError] = useState<string | null>(null)
  if (!templates || templates.length === 0) return null

  async function archive(template: PrescriptionTemplate) {
    setError(null)
    try {
      await archivePrescriptionTemplate(rt.repos, template.id, ctx)
      await reload()
    } catch (err) {
      setError(userFacingError(err))
    }
  }

  return (
    <Card title={S.prescription.templatesTitle} description={S.prescription.templatesHint}>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Table caption={S.prescription.templatesTitle} captionHidden>
        <thead>
          <tr>
            <th scope="col" className={TH_CLASS}>
              {S.prescription.templateName}
            </th>
            <th scope="col" className={TH_CLASS}>
              {S.prescription.linesTitle}
            </th>
            <th scope="col" className={TH_CLASS}>
              <span className="sr-only">{S.common.actions}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {templates.map((t) => (
            <tr key={t.id} className={TR_CLASS}>
              <td className={`${TD_CLASS} font-medium text-ink`}>
                {t.name}
                {t.ownerId !== ctx.userId ? (
                  <span className="block text-xs font-normal text-muted">
                    {S.prescription.templateFromColleague}
                  </span>
                ) : t.shared ? (
                  <span className="block text-xs font-normal text-muted">
                    {S.prescription.templateSharedBadge}
                  </span>
                ) : null}
              </td>
              <td className={TD_CLASS}>
                <ul>
                  {t.lines.map((line, i) => (
                    <li key={i}>{formatMedicationLabel(line)}</li>
                  ))}
                </ul>
              </td>
              <td className={`${TD_CLASS} text-right`}>
                {t.ownerId === ctx.userId ? (
                  <Button variant="quiet" onPress={() => void archive(t)}>
                    <Archive size={16} aria-hidden /> {S.prescription.templateArchive}
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  )
}
