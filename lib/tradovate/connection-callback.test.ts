import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  cookieValues: new Map<string, string>(),
  fetch: vi.fn(),
  event: vi.fn(),
  transaction: vi.fn(),
  warn: vi.fn(),
}))

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = mocks.cookieValues.get(name)
      return value ? { value } : undefined
    },
    set: (name: string, value: string) => mocks.cookieValues.set(name, value),
    delete: (name: string) => mocks.cookieValues.delete(name),
  }),
}))
vi.mock('@/server/auth', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'synthetic-user' } } }) },
  }),
}))
vi.mock('@/lib/prisma', () => ({ prisma: { $transaction: mocks.transaction } }))
vi.mock('@/lib/posthog-server', () => ({ capturePostHogEvent: vi.fn() }))
vi.mock('@/lib/connection-analytics-server', () => ({ captureServerConnection: mocks.event }))
vi.mock('@/lib/tradovate/fetch', () => ({ tradovateFetch: mocks.fetch }))
vi.mock('@/server/database', () => ({ saveTradesAction: vi.fn() }))
vi.mock('@/server/tick-details', () => ({ getTickDetails: vi.fn() }))
vi.mock('@/app/[locale]/dashboard/connections/data', () => ({ invalidateConnectionsPageCache: vi.fn() }))

async function getActions() {
  return import('@/app/[locale]/dashboard/components/import/tradovate/sync/actions')
}

describe('Tradovate connection callback', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubEnv('ENCRYPTION_KEY', 'synthetic local test key')
    vi.stubEnv('TRADOVATE_CLIENT_ID', 'synthetic-client')
    vi.stubEnv('TRADOVATE_CLIENT_SECRET', 'synthetic-secret')
    vi.stubEnv('TRADOVATE_REDIRECT_URI', 'https://example.test/dashboard/connections')
    mocks.cookieValues.clear()
    mocks.fetch.mockReset()
    mocks.event.mockReset()
    mocks.transaction.mockReset()
    mocks.warn.mockReset()
    vi.spyOn(console, 'warn').mockImplementation(mocks.warn)
    return () => {
      vi.unstubAllEnvs()
      vi.restoreAllMocks()
    }
  })

  it('rejects a callback whose state did not originate from this session before token exchange', async () => {
    const { handleTradovateCallback } = await getActions()
    const result = await handleTradovateCallback('synthetic-code', `demo.${'a'.repeat(64)}`)
    expect(result.error).toBe('OAUTH_STATE_INVALID')
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('reports the penalty ticket as rate limiting and consumes the matched state', async () => {
    const { handleTradovateCallback, initiateTradovateOAuth } = await getActions()
    const { state } = await initiateTradovateOAuth('live')
    expect(state).toMatch(/^live\./)
    mocks.fetch.mockResolvedValueOnce(Response.json({ 'p-ticket': 'private-ticket' }))

    expect((await handleTradovateCallback('synthetic-code', state!)).error).toBe('RATE_LIMITED')
    expect(mocks.event).toHaveBeenCalledWith(
      'synthetic-user', 'tradovate', 'token_exchange', { environment: 'live' }, 'RATE_LIMITED',
    )
    expect((await handleTradovateCallback('synthetic-code', state!)).error).toBe('OAUTH_STATE_INVALID')
    expect(mocks.fetch).toHaveBeenCalledOnce()
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain('private-ticket')
  })

  it('reports storage failure instead of returning tokens or success', async () => {
    const { handleTradovateCallback, initiateTradovateOAuth } = await getActions()
    const { state } = await initiateTradovateOAuth('demo')
    expect(state).toMatch(/^demo\./)
    mocks.fetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/oauthtoken')) {
        return Response.json({ access_token: 'private-access', refresh_token: 'private-refresh', expires_in: 3600 })
      }
      if (url.endsWith('/v1/organization/list')) return Response.json([{ id: 1, name: 'Synthetic firm' }])
      return Response.json([{ id: 2, name: 'private-account' }])
    })
    mocks.transaction.mockRejectedValueOnce(Object.assign(new Error('private database details'), { code: 'P2002' }))

    expect(await handleTradovateCallback('synthetic-code', state!))
      .toEqual({ error: 'STORAGE_FAILED', step: 'storage' })
    expect(mocks.event).toHaveBeenCalledExactlyOnceWith(
      'synthetic-user', 'tradovate', 'storage', { environment: 'demo' }, 'STORAGE_FAILED',
    )
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toMatch(/private-access|private-refresh|private-account|private database/)
  })
})
