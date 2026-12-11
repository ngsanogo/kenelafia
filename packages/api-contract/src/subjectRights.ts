/**
 * Data-subject requests (access, erasure, account deletion). One queue for staff and patient;
 * every step writes an access-audit row.
 */

export type SubjectRequestKind = 'access' | 'erasure' | 'account_deletion'

/**
 * Kinds staff may register for a patient. Account deletion is not one of them: the account belongs
 * to the person, who deletes it from `/pro/compte` (or asks an establishment that knows them to).
 */
export type StaffSubjectRequestKind = Exclude<SubjectRequestKind, 'account_deletion'>

export type SubjectRequestStatus = 'received' | 'fulfilled' | 'refused'

export type SubjectRequestFiler = 'patient' | 'staff'

export function isSubjectRequestKind(value: unknown): value is SubjectRequestKind {
  return value === 'access' || value === 'erasure' || value === 'account_deletion'
}

export function isStaffSubjectRequestKind(value: unknown): value is StaffSubjectRequestKind {
  return value === 'access' || value === 'erasure'
}

/** One request, as staff see it in Settings. */
export interface SubjectRequest {
  requestId: string
  siteId: string
  kind: SubjectRequestKind
  status: SubjectRequestStatus
  /** The record the request is about; null for an account deletion. Never shown to a user. */
  patientId: string | null
  /**
   * The record number staff know the patient by. Null for an account deletion, and once the record
   * has been erased (the number goes with the record).
   */
  recordNumber: string | null
  requestedBy: SubjectRequestFiler
  /** Display name of the staff member who registered it; null when the person filed it. */
  requestedByName: string | null
  createdAt: string
  /** When it was honoured or refused; null while it is open. */
  closedAt: string | null
  /** Display name of the staff member who honoured or refused it. */
  closedByName: string | null
  /**
   * While the request is open: when the last attempt to honour it ran, and whether it completed.
   * `false` means that attempt left something behind and the request stayed open on purpose.
   */
  lastAttemptAt: string | null
  lastAttemptComplete: boolean | null
}

/** One request, as the person sees it on `/pro/compte`. No record id, no staff names. */
export interface PersonSubjectRequest {
  requestId: string
  siteId: string
  siteName: string
  kind: SubjectRequestKind
  status: SubjectRequestStatus
  createdAt: string
  closedAt: string | null
}

/** The portable copy of one patient's record, across every record merged into it. */
export interface SubjectAccessExport {
  requestId: string
  patientId: string
  /** The record and every record merged with it; their rows are all in `entities`. */
  recordIds: string[]
  exportedAt: string
  /**
   * Rows that could not be decrypted and so are NOT in the copy. Non-zero means the copy is
   * incomplete and the request stays open.
   */
  unreadableRows: number
  entities: { id: string; kind: string; payload: Record<string, unknown> }[]
}

/** What an erasure removed, summed over the record and every record merged with it. */
export interface SubjectErasureOutcome {
  erasedRecordIds: string[]
  purgedEntities: number
  attachmentObjectsPurged: number
  /** Rows that could not be read, so could not be checked or erased. */
  unreadableRows: number
  /** Attachment files the store refused to delete. */
  attachmentObjectsFailed: number
  /** Attachment files the store was too unavailable to even attempt. */
  attachmentObjectsUnreachable: number
}

/** Answer of `POST /facility/subject-requests/:id/fulfill`. */
export interface SubjectRequestFulfilment {
  /**
   * True when everything the request asks for was done and the request is now honoured. False when
   * something was left behind: the request stays open, and the counters say what.
   */
  complete: boolean
  request: SubjectRequest
  access?: SubjectAccessExport
  erasure?: SubjectErasureOutcome
  /** For an account deletion: false when the account no longer existed. */
  accountDeleted?: boolean
}

/**
 * Answer of `POST /facility/subject-requests` (staff view) and `POST /ecosystem/requests` (the
 * person's view).
 */
export interface SubjectRequestOpened<T extends SubjectRequest | PersonSubjectRequest = SubjectRequest> {
  /** False when an open request of the same kind already existed; it is returned instead. */
  created: boolean
  request: T
}
