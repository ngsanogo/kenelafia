import { Component, type ErrorInfo, type ReactNode } from 'react'
import { S } from '@/i18n'
import { Button } from '@/ui/common/primitives'
import { reportEvent } from '@/core/observability'
import { logFailure } from '@/telemetry/consoleSafe'
import type { ModuleId } from '@kenelafia/api-contract'

interface Props {
  children: ReactNode
  /** Value change → resets the guard (e.g. session/site change, or tab change). */
  resetKey?: string
  /**
   * Custom fallback on crash, INSTEAD OF the default full-screen fallback.
   * CONFINEs a crash to a zone (e.g. module screen in Workspace) without bringing down
   * the whole shell — header and tabs stay usable. Absent = full-screen fallback.
   */
  fallback?: ReactNode
  /**
   * Current module and role when known: telemetry dimensions, never displayed.
   * `userRole` not `role`: `role` is the ARIA attribute, and confusion is real — ESLint
   * and human reviewers read `<ErrorBoundary role="Physician">` as an ARIA role.
   */
  module?: ModuleId
  userRole?: string
}
interface State {
  error: Error | null
}

/**
 * Display guard rail: prevents a component crash (power cuts, low-end Android) from blanking the
 * entire screen — shows a clear message and a reload button. Resets when `resetKey` changes (e.g.
 * reconnection). The error is logged to the console for diagnosis; never patient data in the
 * displayed message.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // Goes through the common extension point, like `globalErrors.ts`, rather than a direct
    // `console.error`, so a render crash is visible wherever errors are watched, not only the console.
    reportEvent('error.boundary', {
      errorName: error.name,
      module: this.props.module,
      role: this.props.userRole,
    })
    // Component stacks can quote PHI-bearing React trees, so the stack is development-only and
    // production gets scope + bucketed name. `logFailure` owns that split.
    logFailure('ErrorBoundary.renderCrash', error, info.componentStack)
  }

  /**
   * Reload is EMITTED, not inferred. `performance.navigation.type === 'reload'` conflates
   * three causes: user F5, this button, and service worker update.
   * Without this signal, a recovered crash would count as a mundane refresh — therefore
   * invisible, yet exactly the event we track.
   */
  private reloadAfterCrash = (): void => {
    reportEvent('app.reload_requested', { module: this.props.module, role: this.props.userRole })
    window.location.reload()
  }

  override componentDidUpdate(prev: Props): void {
    if (prev.resetKey !== this.props.resetKey && this.state.error !== null) {
      // The guarded reset an error boundary needs: it fires only when `resetKey` changed AND an error is
      // showing, so it cannot loop. React gives a class boundary no other hook for clearing a caught
      // error when the subtree it wraps is replaced.
      // eslint-disable-next-line react/no-did-update-set-state -- see above
      this.setState({ error: null })
    }
  }

  override render(): ReactNode {
    if (this.state.error !== null) {
      // Confined fallback from caller (e.g. module screen), otherwise default full-screen fallback.
      if (this.props.fallback !== undefined) return this.props.fallback
      return (
        <div role="alert" className="mx-auto flex max-w-md flex-col items-start gap-4 px-4 py-16">
          <h1 className="text-xl font-semibold text-ink">{S.errors.displayTitle}</h1>
          <p className="text-base text-muted">{S.errors.displayBody}</p>
          <Button variant="primary" onPress={this.reloadAfterCrash}>
            {S.errors.reload}
          </Button>
        </div>
      )
    }
    return this.props.children
  }
}
