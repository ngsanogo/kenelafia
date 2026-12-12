/**
 * One account across establishments.
 *
 * The pool here is the table owner, not the tenant role. Memberships, links and
 * grants are control-plane tables the tenant role cannot read.
 * Clinical bytes are decrypted only after a grant — or because the caller is the
 * patient — and the local establishment chart is never rebuilt from this path.
 */
export { PORTAL_DEVICE_ID, audit } from './service/common.js'
export {
  logoutPerson,
  registerPerson,
  loginPerson,
  homeForPersonId,
  readAccount,
  proveAccountPassword,
  enterEstablishment,
} from './service/account.js'
export {
  grantChartAccess,
  requestChartAccess,
  resolveChartAccessRequest,
  revokeChartAccess,
} from './service/grants.js'
export { readOwnChart, sharedRecord } from './service/chart.js'
export {
  confirmWorkplace,
  leaveWorkplace,
  linkMembership,
  linkPatient,
  unlinkRecord,
} from './service/links.js'
