/**
 * Patient bundle entry: `/`, `/rdv/…`, `/r/…`, `/cabinet/…`, `/annuaire`, `/legal…`,
 * `/professionnels`. Separate from clinical — no local DB, no clinical strings.
 */
import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { watchThemePreference } from '@/app/themePreference'
import { createBookingApi, createCommercialApi, createDirectoryApi, createManageApi } from './api'
import { BookingPage } from './BookingPage'
import { DirectoryPage } from './DirectoryPage'
import { HomePage } from './HomePage'
import { LegalPage } from './LegalPage'
import { ManagePage } from './ManagePage'
import { ProfessionalsPage } from './ProfessionalsPage'
import { ProfilePage } from './ProfilePage'
import { NotFoundPage } from './NotFoundPage'
import { migrateLegacyProHash } from '@/app/proRoute'
import { accountPath, manageTokenFromPath, patientPageOf, siteIdFromPath } from './route'
import './patient.css'

// Same appearance storage as the clinical app.
watchThemePreference()

// Legacy `#/rdv/…` → booking path; `#/compte` / `#/home` → `/pro/…`. `/compte` path → account door.
const leave =
  migrateLegacyProHash() ??
  (patientPageOf(window.location.pathname) === 'account' ? accountPath() : null)
if (leave) {
  window.location.replace(leave)
} else {
  mount()
}

function mount() {
  const root = document.getElementById('root')
  if (!root) throw new Error('Missing #root element.')
  const path = window.location.pathname
  const siteId = siteIdFromPath(path)

  function page(): ReactNode {
    switch (patientPageOf(path)) {
      case 'home':
        return <HomePage />
      case 'manage': {
        const token = manageTokenFromPath(path)
        return <ManagePage api={token ? createManageApi(token) : null} />
      }
      case 'profile':
        return <ProfilePage api={siteId ? createBookingApi(siteId) : null} />
      case 'directory':
        return <DirectoryPage api={createDirectoryApi()} />
      case 'legal':
        return <LegalPage pathname={path} />
      case 'professionals':
        return <ProfessionalsPage api={createCommercialApi()} />
      case 'booking':
        return <BookingPage api={siteId ? createBookingApi(siteId) : null} />
      case 'account':
      case 'not-found':
        return <NotFoundPage />
    }
  }

  createRoot(root).render(<StrictMode>{page()}</StrictMode>)
}
