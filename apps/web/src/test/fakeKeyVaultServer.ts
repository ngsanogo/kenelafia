import type { FacilityKeyVaultResponse } from '@kenelafia/api-contract'

/** In-memory facility key-vault for suites that stub `fetch`. `respond` returns null for other paths. */
export function fakeKeyVaultServer(): {
  respond: (path: string, init?: RequestInit) => Response | null
  current: () => FacilityKeyVaultResponse | null
} {
  let stored: FacilityKeyVaultResponse | null = null
  const problem = (status: number, code: string) =>
    new Response(JSON.stringify({ code }), {
      status,
      headers: { 'Content-Type': 'application/problem+json' },
    })
  return {
    current: () => stored,
    respond: (path, init) => {
      if (!path.endsWith('/api/v1/facility/key-vault')) return null
      if ((init?.method ?? 'GET') === 'GET') {
        return stored
          ? new Response(JSON.stringify(stored), { status: 200 })
          : problem(404, 'keyvault.not_found')
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        vault: FacilityKeyVaultResponse['vault']
        baseVersion: number
      }
      if ((stored?.version ?? 0) !== body.baseVersion) return problem(409, 'keyvault.conflict')
      stored = { vault: body.vault, version: body.baseVersion + 1 }
      return new Response(JSON.stringify(stored), { status: 200 })
    },
  }
}
