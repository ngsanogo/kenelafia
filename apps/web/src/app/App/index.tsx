import { useEffect, useMemo, useState } from 'react'
import { createEcosystemClient } from '@/ecosystem/ecosystemClient'
import { AccountScreen } from '@/ecosystem/AccountScreen'
import { PlatformLoginScreen } from '@/ui/screens/PlatformLoginScreen'
import { PlatformConsoleScreen } from '@/ui/screens/PlatformConsoleScreen'
import { loadPlatformToken } from '@/api/platform'
import { isPlatformConsoleRoute } from '@/app/platformRouting'
import { legacyBookingPath } from '@/booking/publicRoute'
import { isAccountRoute } from '@/ecosystem/accountRoute'
import { migrateLegacyProHash } from '@/app/proRoute'
import { S } from '@/i18n'
import { documentTitle } from '@/ui/shell/useDocumentTitle'
import { ClinicalApp } from './ClinicalApp'

/**
 * Application shell: opens the local runtime then routes according to state —
 * enrollment (1st startup) → login (PIN) → workspace (auto sync in background).
 */
export function App() {
  const [platformMode, setPlatformMode] = useState(isPlatformConsoleRoute())
  const [platformAuthed, setPlatformAuthed] = useState(() => !!loadPlatformToken())
  const [accountOpen, setAccountOpen] = useState(() => isAccountRoute())
  const ecosystemClient = useMemo(() => createEcosystemClient(), [])

  // The public doors name the browser tab themselves; the clinical shell names it per screen.
  const doorTitle = accountOpen ? S.ecosystem.title : platformMode ? S.platform.login.title : null
  useEffect(() => {
    if (doorTitle) document.title = documentTitle(doorTitle)
  }, [doorTitle])

  useEffect(() => {
    const syncRoute = () => {
      // An old booking link followed from inside the app leaves for the patient page.
      const booking = legacyBookingPath(window.location.hash)
      if (booking) {
        window.location.assign(booking)
        return
      }
      // Bookmarks that still carry `#/compte` / `#/home` become paths under `/pro/`.
      migrateLegacyProHash()
      setPlatformMode(isPlatformConsoleRoute())
      setPlatformAuthed(!!loadPlatformToken())
      setAccountOpen(isAccountRoute())
    }
    window.addEventListener('popstate', syncRoute)
    window.addEventListener('hashchange', syncRoute)
    return () => {
      window.removeEventListener('popstate', syncRoute)
      window.removeEventListener('hashchange', syncRoute)
    }
  }, [])

  if (accountOpen) {
    return <AccountScreen client={ecosystemClient} />
  }

  if (platformMode) {
    return platformAuthed ? (
      <PlatformConsoleScreen onLogout={() => setPlatformAuthed(false)} />
    ) : (
      <PlatformLoginScreen onLoggedIn={() => setPlatformAuthed(true)} />
    )
  }

  return <ClinicalApp ecosystemClient={ecosystemClient} />
}
