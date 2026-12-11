/**
 * Fires when the cash queue changes (invoice issued/voided, payment taken/reversed) so the shell
 * can recount the billing badge without waiting for sync. Carries no detail, like
 * `SYNC_APPLIED_EVENT`: no patient data rides it.
 */
export const CASH_QUEUE_CHANGED_EVENT = 'kenelafia:cash-queue-changed'

export function emitCashQueueChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CASH_QUEUE_CHANGED_EVENT))
}
