import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '@/app/App'
import { ErrorBoundary } from '@/ui/shell/ErrorBoundary'
import { ConfirmProvider } from '@/ui/common/ConfirmDialog'
import { ExportConfirmProvider } from '@/ui/common/ExportConfirmDialog'
import { StepUpProvider } from '@/ui/account/StepUpDialog'
import { ToastProvider } from '@/ui/common/Toast'
import { installGlobalErrorHandlers } from '@/core/globalErrors'
import '@/app/fonts'
import '@/app/index.css'
import { watchThemePreference } from '@/app/themePreference'
import { migrateLegacyProHash } from '@/app/proRoute'

// Handlers feed `installTelemetry` after the local DB opens — no separate outbound crash channel here.
installGlobalErrorHandlers()
watchThemePreference()

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element.')

// Legacy `#/rdv/<id>` → patient booking; `#/compte` / `#/home` → `/pro/…` paths.
const leave = migrateLegacyProHash()
if (leave) window.location.replace(leave)
else renderApp(root)

function renderApp(container: HTMLElement): void {
  createRoot(container).render(
    <StrictMode>
      <ErrorBoundary>
        <ConfirmProvider>
          <ExportConfirmProvider>
            <StepUpProvider>
              <ToastProvider>
                <App />
              </ToastProvider>
            </StepUpProvider>
          </ExportConfirmProvider>
        </ConfirmProvider>
      </ErrorBoundary>
    </StrictMode>,
  )
}
