// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import { WorkspaceSelectorScreen } from './WorkspaceSelectorScreen'

describe('WorkspaceSelectorScreen', () => {
  afterEach(() => cleanup())

  it('says why a facility is gone when this browser erased a revoked workstation (SEC-04)', () => {
    render(
      <WorkspaceSelectorScreen
        workspaces={[]}
        onOpen={() => {}}
        notice={S.workspaces.workstationRevoked}
      />,
    )
    expect(screen.getByText(/ses données ont été effacées de ce navigateur/)).toBeInTheDocument()
  })

  it('shows no notice in the ordinary case', () => {
    render(<WorkspaceSelectorScreen workspaces={[]} onOpen={() => {}} />)
    expect(screen.queryByText(/effacées/)).toBeNull()
  })
})
