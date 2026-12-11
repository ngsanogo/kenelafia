import type {
  AcceptedBooking,
  AccountProfile,
  AccountProfilesResponse,
  Availability,
  BookingRequest,
  DirectoryQuery,
  DirectoryCitiesResponse,
  DirectoryResponse,
  LeadRequest,
  PublicPlan,
  PublicPlansResponse,
  ManagedAppointment,
  PublicBookingCatalog,
} from '@kenelafia/api-contract'
import { readProblem, syncApiBase } from '@/api/publicHttp'
import { accountSession } from './account'

/** Problem code (`booking.slot_taken`, …) or `offline`. */
export class BookingApiError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'BookingApiError'
  }
}

export interface AvailabilityRequest {
  motiveId: string
  clinicianId?: string
  from: string
  days: number
  returning: boolean
}

export interface BookingApi {
  catalog(): Promise<PublicBookingCatalog>
  availability(query: AvailabilityRequest): Promise<Availability>
  book(request: BookingRequest): Promise<AcceptedBooking>
  /**
   * Signed-in account people for the form; [] if none signed in or unreadable — booking never waits
   * on the account.
   */
  profiles(): Promise<AccountProfile[]>
}

export interface ManageApi {
  /** Manage-link secret; the calendar file links back here. */
  readonly token: string
  view(): Promise<ManagedAppointment>
  availability(from: string): Promise<Availability>
  cancel(): Promise<ManagedAppointment>
  move(start: string): Promise<ManagedAppointment>
  earlier(wanted: boolean): Promise<ManagedAppointment>
  stopMessages(): Promise<void>
}

export interface CommercialApi {
  plans(): Promise<PublicPlan[]>
  /** `website` is the honeypot field: empty from a person. */
  requestDemo(request: LeadRequest & { website: string }): Promise<void>
}

export interface DirectoryApi {
  search(query: DirectoryQuery): Promise<DirectoryResponse>
  cities(): Promise<DirectoryCitiesResponse>
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, init)
  } catch {
    throw new BookingApiError('offline')
  }
  if (!res.ok) throw new BookingApiError((await readProblem(res)).code)
  try {
    return (await res.json()) as T
  } catch {
    // Non-JSON (e.g. static HTML) — treat as unreachable booking API.
    throw new BookingApiError('offline')
  }
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export function createBookingApi(siteId: string, base = syncApiBase()): BookingApi {
  const root = `${base}/api/v1/book/${encodeURIComponent(siteId)}`
  return {
    catalog: () => call(root),
    availability(query) {
      const params = new URLSearchParams({
        motiveId: query.motiveId,
        from: query.from,
        days: String(query.days),
        returning: query.returning ? '1' : '0',
      })
      if (query.clinicianId) params.set('clinicianId', query.clinicianId)
      return call(`${root}/availability?${params.toString()}`)
    },
    book(request) {
      // Attach session so a signed-in booking lands in the account.
      const session = accountSession()
      const init = post(request)
      if (session)
        init.headers = { ...(init.headers as Record<string, string>), 'X-Ecosystem-Session': session }
      return call(root, init)
    },
    async profiles() {
      const session = accountSession()
      if (!session) return []
      try {
        const answer = await call<AccountProfilesResponse>(`${base}/api/v1/ecosystem/profiles`, {
          headers: { 'X-Ecosystem-Session': session },
        })
        return answer.profiles
      } catch {
        return []
      }
    },
  }
}

export function createManageApi(token: string, base = syncApiBase()): ManageApi {
  const root = `${base}/api/v1/manage/${encodeURIComponent(token)}`
  return {
    token,
    view: () => call(root),
    availability: (from) => call(`${root}/availability?from=${encodeURIComponent(from)}&days=7`),
    cancel: () => call(`${root}/cancel`, post({})),
    move: (start) => call(`${root}/move`, post({ start })),
    earlier: (wanted) => call(`${root}/earlier`, post({ wanted })),
    async stopMessages() {
      await call(`${root}/sms-stop`, post({}))
    },
  }
}

export function createDirectoryApi(base = syncApiBase()): DirectoryApi {
  return {
    search(query) {
      const params = new URLSearchParams()
      if (query.city) params.set('city', query.city)
      if (query.specialty) params.set('specialty', query.specialty)
      if (query.box) {
        params.set('north', String(query.box.north))
        params.set('south', String(query.box.south))
        params.set('east', String(query.box.east))
        params.set('west', String(query.box.west))
      }
      const search = params.toString()
      const suffix = search === '' ? '' : `?${search}`
      return call(`${base}/api/v1/directory${suffix}`)
    },
    cities() {
      return call(`${base}/api/v1/directory/cities`)
    },
  }
}

export function createCommercialApi(base = syncApiBase()): CommercialApi {
  return {
    async plans() {
      const answer = await call<PublicPlansResponse>(`${base}/api/v1/plans`)
      return answer.plans
    },
    async requestDemo(request) {
      await call(`${base}/api/v1/leads`, post(request))
    },
  }
}
