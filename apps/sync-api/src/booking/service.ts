/**
 * Patient self-booking store (the funnel).
 *
 * The public page never reads a chart. It reads what the facility offers (`catalog.ts`) and the
 * free times its agenda index leaves, and books one. The name and phone of the person
 * who books are encrypted at rest; a keyed digest of the phone counts the bookings one number holds.
 * The workstation imports the row later, under a person session, into a sealed patient and
 * appointment.
 */
export type { Fail, SiteRow, BookingRules } from './service/site.js'
export { publicSite, bookingRules, publicContactOf } from './service/site.js'
export type { AvailabilityQuery } from './service/availability.js'
export {
  availabilityOf,
  earliestFree,
  firstOpening,
  publicAvailability,
  holdFreeSlot,
  publicCatalog,
} from './service/availability.js'
export { manageLinkHash, manageLinkExpiry, sendConfirmation, publicBook } from './service/book.js'
export {
  listStaffBookings,
  claimBooking,
  releaseBookingClaim,
  markBookingImported,
  setBookingBlock,
} from './service/staff.js'
