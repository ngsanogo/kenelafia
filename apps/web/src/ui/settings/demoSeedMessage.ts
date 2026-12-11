import { S, fmt, getIntlLocaleTag } from '@/i18n'
import type { ModuleId } from '@kenelafia/api-contract'
import { moduleLabel } from '@/ui/platform/contractLabels'

/**
 * What the panel says once the bench has run. The shape of `DemoSeedResult`, restated: this module
 * ships in the panel, and no production module imports the demo graph statically.
 */
export function demoSeedMessage(result: {
  added: number
  alreadyPresent: boolean
  missingModules: readonly ModuleId[]
}): string {
  if (result.missingModules.length > 0) {
    const modules = new Intl.ListFormat(getIntlLocaleTag(), { type: 'conjunction' }).format(
      result.missingModules.map(moduleLabel),
    )
    return fmt(S.settings.demoModulesMissing, { modules })
  }
  if (result.alreadyPresent) return S.settings.demoAlready
  return fmt(S.settings.demoAdded, { n: result.added })
}
