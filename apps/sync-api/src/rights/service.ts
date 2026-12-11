/**
 * Data-subject access, erasure, and account deletion. Honour only when fully complete; audit each
 * step in the same transaction as the act (failed audit rolls back); close with
 * `UPDATE … WHERE status = 'received'` so only the winning call emits events. Scope is the merge
 * family (`record.ts`), not a single Patient row.
 */
export {
  listSubjectRequests,
  openStaffSubjectRequest,
  openPersonSubjectRequest,
  listPersonSubjectRequests,
  refuseSubjectRequest,
} from './service/openList.js'
export { fulfillSubjectRequest } from './service/fulfill.js'
export { deleteEcosystemAccount } from './service/accountDeletion.js'
