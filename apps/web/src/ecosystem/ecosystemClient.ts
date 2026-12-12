/**
 * Browser door to the person account. Session is tab sessionStorage only — not the facility
 * session and not the sealed local DB.
 */
import type {
  AccountAppointment,
  AccountAppointmentsResponse,
  AccountProfile,
  AccountProfileInput,
  AccountProfilesResponse,
  ChartAccessDecision,
  ChartGrantDuration,
  EcosystemAccount,
  EcosystemChart,
  EcosystemEntryRequest,
  EcosystemGrant,
  EcosystemHome,
  FacilityLoginResponse,
  PersonMfaSetupResponse,
  PersonMfaStatusResponse,
  PersonSubjectRequest,
  SubjectRequestKind,
  SubjectRequestOpened,
} from '@kenelafia/api-contract'
import { readProblem, syncApiBase } from '@/api/publicHttp'

const SESSION_KEY = 'kenelafia.ecosystem.session'

/** The second-factor challenge a refusal may carry: finished on `/facility/mfa/complete`. */
export interface EcosystemMfaChallenge {
  ticket: string
  otpauthUrl?: string
  totpSecret?: string
  /** True when the challenged person may finish with a passkey. */
  webauthnAvailable?: boolean
}

export class EcosystemRequestError extends Error {
  constructor(
    readonly code: string,
    readonly challenge?: EcosystemMfaChallenge,
  ) {
    super(code)
    this.name = 'EcosystemRequestError'
  }
}

export interface EcosystemClient {
  login(input: { login: string; password: string }): Promise<EcosystemHome>
  register(input: { login: string; password: string; displayName: string }): Promise<EcosystemHome>
  /** Finish an account-door MFA challenge opened by `login`. */
  completeMfa(input: { ticket: string; code: string }): Promise<EcosystemHome>
  mfaStatus(): Promise<PersonMfaStatusResponse>
  setupMfa(currentCode?: string): Promise<PersonMfaSetupResponse>
  confirmMfa(code: string): Promise<void>
  disableMfa(code: string): Promise<void>
  account(): Promise<EcosystemAccount>
  chart(): Promise<EcosystemChart>
  /** The person's appointments across their establishments. */
  appointments(): Promise<AccountAppointment[]>
  /** The people the account books for, the holder first. */
  profiles(): Promise<AccountProfile[]>
  addProfile(input: AccountProfileInput): Promise<AccountProfile>
  updateProfile(id: string, input: AccountProfileInput): Promise<AccountProfile>
  removeProfile(id: string): Promise<void>
  grant(input: {
    granteeLogin: string
    sourceSiteId: string
    duration?: ChartGrantDuration
  }): Promise<EcosystemGrant>
  revoke(grantId: string): Promise<void>
  unlink(siteId: string): Promise<void>
  /** Confirm working at an establishment that named this account; the password is proven again. */
  confirmWorkplace(siteId: string, password: string): Promise<void>
  /** Decline a workplace that waits for an answer, or leave a confirmed one. */
  leaveWorkplace(siteId: string): Promise<void>
  /** Enter one of the account's establishments: the workstation session a facility login mints. */
  enter(input: EcosystemEntryRequest): Promise<FacilityLoginResponse>
  /** Answer a clinician's request; an empty list declines. */
  answerAccessRequest(
    requestId: string,
    decision: ChartAccessDecision,
  ): Promise<{ status: 'approved' | 'declined' }>
  /** File a data-subject request with one establishment. */
  request(input: {
    kind: SubjectRequestKind
    siteId: string
  }): Promise<SubjectRequestOpened<PersonSubjectRequest>>
  /** The person's own requests across establishments, newest first. */
  requests(): Promise<PersonSubjectRequest[]>
  /** Delete the account; the password is proven again on the server. */
  deleteAccount(password: string): Promise<void>
  /** Clears the local session; also asks the server to bump the account epoch when online. */
  logout(): void
  hasSession(): boolean
}

function readSession(): string | null {
  try {
    return sessionStorage.getItem(SESSION_KEY)
  } catch {
    return null
  }
}

function writeSession(token: string): void {
  sessionStorage.setItem(SESSION_KEY, token)
}

function clearSession(): void {
  sessionStorage.removeItem(SESSION_KEY)
}

async function send<T>(path: string, init: RequestInit = {}, session = readSession()): Promise<T> {
  const headers = new Headers(init.headers)
  if (!headers.has('Content-Type') && init.body) headers.set('Content-Type', 'application/json')
  if (session) headers.set('X-Ecosystem-Session', session)
  let res: Response
  try {
    res = await fetch(`${syncApiBase()}/api/v1/ecosystem${path}`, { ...init, headers })
  } catch {
    throw new EcosystemRequestError('ecosystem.offline')
  }
  if (!res.ok) {
    const { code, mfaTicket, otpauthUrl, totpSecret, webauthnAvailable } = await readProblem(res)
    if (code === 'ecosystem.session_invalid' || code === 'ecosystem.session_required') clearSession()
    const challenge: EcosystemMfaChallenge | undefined =
      mfaTicket === undefined
        ? undefined
        : { ticket: mfaTicket, otpauthUrl, totpSecret, webauthnAvailable }
    throw new EcosystemRequestError(code, challenge)
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

export function createEcosystemClient(): EcosystemClient {
  return {
    hasSession: () => readSession() !== null,
    logout() {
      const session = readSession()
      clearSession()
      // Local clear is the UI contract; server bump stops a stolen session copy.
      if (session) {
        void send('/logout', { method: 'POST' }, session).catch(() => undefined)
      }
    },
    async login(input) {
      const home = await send<EcosystemHome>('/login', {
        method: 'POST',
        body: JSON.stringify(input),
      })
      writeSession(home.session)
      return home
    },
    async register(input) {
      const home = await send<EcosystemHome>('/register', {
        method: 'POST',
        body: JSON.stringify(input),
      })
      writeSession(home.session)
      return home
    },
    async completeMfa(input) {
      const home = await send<EcosystemHome>('/mfa/complete', {
        method: 'POST',
        body: JSON.stringify(input),
      })
      writeSession(home.session)
      return home
    },
    mfaStatus: () => send<PersonMfaStatusResponse>('/mfa'),
    setupMfa: (currentCode) =>
      send<PersonMfaSetupResponse>('/mfa/setup', {
        method: 'POST',
        body: JSON.stringify(currentCode ? { currentCode } : {}),
      }),
    async confirmMfa(code) {
      await send('/mfa/confirm', { method: 'POST', body: JSON.stringify({ code }) })
    },
    async disableMfa(code) {
      await send('/mfa/disable', { method: 'POST', body: JSON.stringify({ code }) })
    },
    account: () => send<EcosystemAccount>('/me'),
    chart: () => send<EcosystemChart>('/chart'),
    appointments: async () => (await send<AccountAppointmentsResponse>('/appointments')).appointments,
    profiles: async () => (await send<AccountProfilesResponse>('/profiles')).profiles,
    addProfile: (input) =>
      send<AccountProfile>('/profiles', { method: 'POST', body: JSON.stringify(input) }),
    updateProfile: (id, input) =>
      send<AccountProfile>(`/profiles/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(input),
      }),
    async removeProfile(id) {
      await send(`/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' })
    },
    async grant(input) {
      return send<EcosystemGrant>('/grants', { method: 'POST', body: JSON.stringify(input) })
    },
    async revoke(grantId) {
      await send(`/grants/${encodeURIComponent(grantId)}`, { method: 'DELETE' })
    },
    async unlink(siteId) {
      await send(`/records/${encodeURIComponent(siteId)}`, { method: 'DELETE' })
    },
    async confirmWorkplace(siteId, password) {
      await send(`/memberships/${encodeURIComponent(siteId)}/confirm`, {
        method: 'POST',
        body: JSON.stringify({ password }),
      })
    },
    async leaveWorkplace(siteId) {
      await send(`/memberships/${encodeURIComponent(siteId)}`, { method: 'DELETE' })
    },
    enter: (input) =>
      send<FacilityLoginResponse>('/enter', { method: 'POST', body: JSON.stringify(input) }),
    answerAccessRequest: (requestId, decision) =>
      send(`/access-requests/${encodeURIComponent(requestId)}`, {
        method: 'POST',
        body: JSON.stringify(decision),
      }),
    request: (input) =>
      send<SubjectRequestOpened<PersonSubjectRequest>>('/requests', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    async requests() {
      const body = await send<{ requests: PersonSubjectRequest[] }>('/requests')
      return body.requests
    },
    async deleteAccount(password) {
      await send('/me', { method: 'DELETE', body: JSON.stringify({ password }) })
      clearSession()
    },
  }
}
