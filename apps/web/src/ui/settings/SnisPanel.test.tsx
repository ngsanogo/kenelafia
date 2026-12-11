// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { S } from '@/i18n'
import { SnisPanel } from './SnisPanel'

vi.mock('@/repo/consent', () => ({
  patientsExcludedFromQualityReporting: () => Promise.resolve(new Set<string>()),
}))

/** A runtime whose facility recorded nothing: the panel's morbidity block is all that is read. */
function emptyRuntime(): AppRuntime {
  const none = () => Promise.resolve([])
  return {
    db: {
      encounters: { where: () => ({ equals: () => ({ toArray: none }) }) },
      observations: { filter: () => ({ toArray: none }) },
    },
    repos: {
      encounters: { hydrateRows: none },
      observations: { hydrateRows: none },
    },
  } as unknown as AppRuntime
}

afterEach(cleanup)

describe('SnisPanel — morbidity and the coding pack', () => {
  it('says morbidity needs the operator’s coding pack when the catalogues carry no ICD-10 code', async () => {
    render(<SnisPanel rt={emptyRuntime()} site={{ name: 'CSCOM Test' } as SiteSingleton} />)
    fireEvent.click(screen.getByRole('button', { name: S.snis.compute }))

    expect(await screen.findByText(S.snis.morbidityNeedsCodingPack)).toBeInTheDocument()
    // Not "no case this period": that would read as a count of zero.
    expect(screen.queryByText(S.snis.morbidityEmpty)).toBeNull()
  })
})
