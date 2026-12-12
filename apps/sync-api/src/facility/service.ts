// Users (and other modules that do not import `platform`) are re-exported before
// `admission`, which imports `platform/service`. `platform` in turn imports
// `insertFacilityUserFromBootstrap` from this barrel; listing it first keeps that
// binding available when the circular import re-enters this module.
export {
  upsertFacilityUser,
  facilityLogoutPerson,
  readFacilityUserRole,
  reopenIdleAccount,
  insertFacilityUserFromBootstrap,
  insertBootstrapNote,
  provisionFirstAdministrator,
} from './service/users.js'
export { loadLoginSiteRow } from './service/siteInfo.js'
export {
  regenerateInstallationKey,
  updateSiteSecurity,
  updateSiteConfig,
  readSiteSecurity,
} from './service/siteSettings.js'
export { listFacilityDevices, revokeFacilityDevice } from './service/devices.js'
export { listFacilityAccessAudit, exportFacilityAccessAuditCsv } from './service/accessAudit.js'
export { eraseFacilityPatientSubject } from './service/erasure.js'
export {
  facilityJoin,
  type FacilityAdmissionRefusal,
  facilityLogin,
  admitToFacility,
  completeFacilityMfa,
  facilityRefreshPersonSession,
} from './service/admission.js'
