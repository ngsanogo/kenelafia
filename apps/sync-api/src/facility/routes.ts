import { Hono } from 'hono'
import type pg from 'pg'
import { authMiddleware } from '../auth/auth.js'
import { personSessionScope } from '../auth/personSessionScope.js'
import { createOnlineBookingStaffRoutes } from '../booking/routes.js'
import { createSmsFacilityRoutes } from '../sms/routes.js'
import { createAssistantFacilityRoutes } from '../assistant/routes.js'
import { createFacilitySubscriptionRoutes } from '../commercial/routes.js'
import { createFacilityVerificationRoutes } from '../verification/routes.js'
import { createFacilityAuthRoutes } from './routes/auth.js'
import { createFacilitySessionUsersRoutes } from './routes/sessionUsers.js'
import { createFacilitySiteAdminRoutes } from './routes/siteAdmin.js'
import { createFacilityMfaRoutes } from './routes/mfa.js'
import { createFacilityIntegrationsRoutes } from './routes/integrations.js'
import { createFacilitySubjectRequestRoutes } from './routes/subjectRequests.js'
import { createFacilityEcosystemRoutes } from './routes/ecosystem.js'
import { createFacilityGovernanceRoutes } from './routes/governance.js'

export function createFacilityRoutes(pool: pg.Pool): Hono {
  const facility = new Hono()

  facility.route('/', createFacilityAuthRoutes(pool))

  const authed = new Hono()
  authed.use('*', authMiddleware(pool))
  // Every route below requires a live person session except `POST /session`, which mints one
  // (`personSessionScope.ts`).
  authed.use('*', personSessionScope())

  authed.route('/', createFacilitySessionUsersRoutes(pool))
  authed.route('/', createFacilitySiteAdminRoutes(pool))
  authed.route('/', createFacilityMfaRoutes(pool))
  authed.route('/', createFacilityIntegrationsRoutes(pool))
  authed.route('/', createFacilitySubjectRequestRoutes(pool))
  authed.route('/', createFacilityEcosystemRoutes(pool))
  authed.route('/', createFacilityGovernanceRoutes(pool))

  authed.route('/', createOnlineBookingStaffRoutes(pool))
  authed.route('/', createSmsFacilityRoutes(pool))
  authed.route('/', createAssistantFacilityRoutes())
  authed.route('/', createFacilitySubscriptionRoutes(pool))
  authed.route('/verification-documents', createFacilityVerificationRoutes(pool))

  facility.route('/', authed)
  return facility
}
