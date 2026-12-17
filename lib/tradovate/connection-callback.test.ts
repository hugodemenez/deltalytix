import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  cookieValues: new Map<string, string>(),
  fetch: vi.fn(),
  event: vi.fn(),
  transaction: vi.fn(),
  warn: vi.fn(),
  userId: 'synthetic-user',
  findUnique: vi.fn(),
  findMany: vi.fn(),
  upsertConnection: vi.fn(),
  upsertAccount: vi.fn(),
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
    auth: { getUser: async () => ({ data: { user: { id: mocks.userId } } }) },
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
    mocks.userId = 'synthetic-user'
    mocks.findUnique.mockReset().mockResolvedValue(null)
    mocks.findMany.mockReset().mockResolvedValue([])
    mocks.upsertConnection.mockReset().mockImplementation(({ create }) => ({ id: 'connection-1', ...create }))
    mocks.upsertAccount.mockReset().mockImplementation(({ create }) => ({ id: 'account-1', ...create }))
    mocks.transaction.mockImplementation(async (write) => write({
      connection: { findUnique: mocks.findUnique, findMany: mocks.findMany, upsert: mocks.upsertConnection },
      account: { upsert: mocks.upsertAccount },
    }))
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

  it('keeps attempts independent and binds each one to the user who started it', async () => {
    const { handleTradovateCallback, initiateTradovateOAuth } = await getActions()
    const { state: demo } = await initiateTradovateOAuth('demo')
    const { state: live } = await initiateTradovateOAuth('live')
    mocks.fetch.mockImplementation(async () => Response.json({ 'p-ticket': 'private-ticket' }))

    mocks.userId = 'different-user'
    expect((await handleTradovateCallback('code', demo!)).error).toBe('OAUTH_STATE_INVALID')
    expect(mocks.fetch).not.toHaveBeenCalled()
    mocks.userId = 'synthetic-user'
    expect((await handleTradovateCallback('code', live!)).error).toBe('RATE_LIMITED')
    expect((await handleTradovateCallback('code', demo!)).error).toBe('RATE_LIMITED')
    expect(mocks.cookieValues.size).toBe(0)
  })

  it.each(['demo', 'live'] as const)('completes %s OAuth without a refresh token', async (environment) => {
    const { handleTradovateCallback, initiateTradovateOAuth } = await getActions()
    const { decryptConnectionToken } = await import('@/lib/connection-token-crypto')
    const { authUrl, state } = await initiateTradovateOAuth(environment)
    const redirect = new URL(authUrl!)
    expect(redirect.origin).toBe('https://trader.tradovate.com')
    expect(redirect.searchParams.get('redirect_uri')).toBe('https://example.test/dashboard/connections')
    expect(redirect.searchParams.get('state')).toBe(state)

    mocks.fetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/oauthtoken')) {
        return Response.json({
          access_token: 'private-access',
          expires_in: 3600,
          apiHosts: { [environment]: `${environment}-firm.tradovateapi.com` },
        })
      }
      if (url.endsWith('/organization/list')) return Response.json([{ name: 'Synthetic firm' }])
      return Response.json(url.includes(`${environment}-firm`) ? [{ id: 2, name: 'private-account' }] : [])
    })

    expect(await handleTradovateCallback('synthetic-code', state!))
      .toEqual({ accountId: 'Synthetic firm', connectionRegistered: true })
    expect(mocks.fetch.mock.calls[0][0]).toBe(`https://${environment}.tradovateapi.com/auth/oauthtoken`)
    expect(mocks.fetch.mock.calls[0][1].body.get('code')).toBe('synthetic-code')
    const { create, update } = mocks.upsertConnection.mock.calls[0][0]
    expect(create.environment).toBe(environment)
    expect(create.apiHosts).toEqual({ [environment]: `${environment}-firm.tradovateapi.com` })
    expect(create.token).not.toContain('private-access')
    expect(decryptConnectionToken(create.token)).toBe('private-access')
    expect(decryptConnectionToken(update.token)).toBe('private-access')
    expect(mocks.upsertAccount).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      create: { userId: 'synthetic-user', connectionId: 'connection-1', number: 'private-account' },
    }))
    expect(mocks.event).toHaveBeenCalledExactlyOnceWith('synthetic-user', 'tradovate', 'storage', { environment })
  })

  it.each(['timeout', 'invalid JSON'])('reuses linked identity when organization lookup ends in %s', async (problem) => {
    const { handleTradovateCallback, initiateTradovateOAuth } = await getActions()
    const { state } = await initiateTradovateOAuth('live')
    mocks.findMany.mockResolvedValue([{ externalId: 'Existing firm', environment: 'live' }])
    mocks.fetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/oauthtoken')) return Response.json({ access_token: 'private-access', expires_in: 3600 })
      if (url.endsWith('/organization/list')) {
        if (problem === 'timeout') throw new DOMException('private broker detail', 'TimeoutError')
        return new Response('private malformed response')
      }
      if (url.endsWith('/auth/me')) return Response.json({ userId: 7 })
      return Response.json(url.includes('live.') ? [{ id: 2, name: 'linked-account' }] : [])
    })

    expect(await handleTradovateCallback('code', state!))
      .toEqual({ accountId: 'Existing firm', connectionRegistered: true })
    expect(mocks.findUnique.mock.calls[0][0].where.userId_service_externalId.externalId).toBe('tradovate-user-7')
    expect(mocks.findMany).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      where: expect.objectContaining({ accounts: { some: { userId: 'synthetic-user', number: { in: ['linked-account'] } } } }),
    }))
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain('private')
  })

  it.each([
    ['timeout', 'live'],
    ['empty', 'demo'],
  ] as const)('stores %s account discovery with the correct environment', async (primaryResult, environment) => {
    const { handleTradovateCallback, initiateTradovateOAuth } = await getActions()
    const { state } = await initiateTradovateOAuth('live')
    mocks.fetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/oauthtoken')) return Response.json({ access_token: 'private-access', expires_in: 3600 })
      if (url.endsWith('/organization/list')) return Response.json([{ name: 'Synthetic firm' }])
      if (url.includes('demo.')) return Response.json([{ id: 2, name: 'demo-account' }])
      if (primaryResult === 'timeout') throw new DOMException('Timed out', 'TimeoutError')
      return Response.json([])
    })

    expect((await handleTradovateCallback('code', state!)).connectionRegistered).toBe(true)
    expect(mocks.upsertConnection.mock.calls[0][0].create.environment).toBe(environment)
  })

  it('retains the saved environment when its account request fails during a reconnect', async () => {
    const { handleTradovateCallback, initiateTradovateOAuth } = await getActions()
    const { state } = await initiateTradovateOAuth('demo')
    mocks.findUnique.mockResolvedValue({ externalId: 'Existing firm', environment: 'live' })
    mocks.fetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/oauthtoken')) return Response.json({ access_token: 'private-access', expires_in: 3600 })
      if (url.endsWith('/organization/list')) return Response.json([{ name: 'Existing firm' }])
      if (url.includes('demo.')) return Response.json([{ id: 2, name: 'demo-account' }])
      return Response.json({ errorText: 'private upstream error' }, { status: 503 })
    })

    expect((await handleTradovateCallback('code', state!)).connectionRegistered).toBe(true)
    expect(mocks.upsertConnection.mock.calls[0][0].update.environment).toBe('live')
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain('private upstream error')
  })

  it('reports storage failure instead of returning tokens or success', async () => {
    const { handleTradovateCallback, initiateTradovateOAuth } = await getActions()
    const { state } = await initiateTradovateOAuth('demo')
    expect(state).toMatch(/^demo\./)
    mocks.fetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/oauthtoken')) {
        return Response.json({ access_token: 'private-access', expires_in: 3600 })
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

  it('redacts malformed refresh payloads from server logs', async () => {
    const { refreshTradovateToken } = await getActions()
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.fetch.mockResolvedValueOnce(Response.json({ access_token: 'private-access', errorText: 'private broker text' }))

    expect(await refreshTradovateToken('private-refresh')).toHaveProperty('error')
    expect(errorLog).toHaveBeenCalledWith(
      '[TRADOVATE] refresh token failed',
      { status: 200, errorCode: 'BROKER_RESPONSE_INVALID' },
    )
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('private')
  })
})
