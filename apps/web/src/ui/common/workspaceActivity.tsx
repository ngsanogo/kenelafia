import { createContext, useContext, type ReactNode } from 'react'

/**
 * Whether the person is at the workspace, for the work that runs on its own behind the screen.
 *
 * The inactivity lock purges the key, narrows the read guard to the sign-in screen's scope, and
 * detaches the sync credentials — but every screen stays mounted behind the opaque lock, so an
 * entry in progress survives it. A loader that kept reading through the lock would hit the narrowed
 * scope or a credential-less server call, and its error would still be on screen after the unlock.
 *
 * `locked`: nobody is at the screen. `useLoadable` and `useLoadEffect` read nothing while it holds,
 * and read again when it lifts.
 *
 * `resumed`: bumped once the unlock has proven the person to the server again, so a read that also
 * reaches the server — the bookings waiting for a chart, the patients' changes — re-reads with the
 * fresh session instead of keeping what a lapsed one was refused.
 */
export interface WorkspaceActivity {
  locked: boolean
  resumed: number
}

const ACTIVE: WorkspaceActivity = { locked: false, resumed: 0 }

const WorkspaceActivityContext = createContext<WorkspaceActivity>(ACTIVE)

export function WorkspaceActivityProvider({
  value,
  children,
}: {
  value: WorkspaceActivity
  children: ReactNode
}) {
  return <WorkspaceActivityContext.Provider value={value}>{children}</WorkspaceActivityContext.Provider>
}

/** Outside a workspace (sign-in, account, platform screens) the person is always present. */
export function useWorkspaceActivity(): WorkspaceActivity {
  return useContext(WorkspaceActivityContext)
}
