import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'

const { queryRaw, getUserId, getSubscriptionDetails } = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  getUserId: vi.fn(),
  getSubscriptionDetails: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: { $queryRaw: queryRaw } }))
vi.mock('@/server/auth', () => ({ getUserId }))
vi.mock('@/server/subscription', () => ({ getSubscriptionDetails }))

function screenshotContext(slot = 'l1') {
  return { params: Promise.resolve({ tradeId: 'trade-1', slot }) }
}

const context = screenshotContext()
let original: Buffer
let imageBase64: string
let revision: string

beforeAll(async () => {
  original = await sharp({
    create: { width: 800, height: 400, channels: 3, background: '#aabbcc' },
  }).png().toBuffer()
  imageBase64 = `data:image/png;base64,${original.toString('base64')}`
  revision = createHash('md5').update(imageBase64).digest('hex')
})

beforeEach(() => {
  vi.resetAllMocks()
  getUserId.mockResolvedValue('user-1')
  getSubscriptionDetails.mockResolvedValue({ isActive: false })
  queryRaw.mockResolvedValue([{ value: imageBase64, tooLarge: false }])
})

function request(query: string, etag?: string, signal?: AbortSignal, slot = 'l1') {
  return new Request(`https://test.example/api/trade-screenshots/trade-1/${slot}?${query}`, {
    headers: etag ? { 'If-None-Match': etag } : undefined,
    signal,
  })
}

describe('GET trade screenshot', () => {
  it('serves a private versioned WebP and revalidates the same variant', async () => {
    const query = `v=${revision}&w=320`
    const response = await GET(request(query), context)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/webp')
    expect(response.headers.get('cache-control')).toBe('private, max-age=3600, must-revalidate')
    expect(response.headers.get('vary')).toBe('Cookie')
    expect(queryRaw).toHaveBeenCalledWith(expect.objectContaining({
      sql: expect.stringMatching(/SELECT "imageBase64" AS value\s+FROM "public"\."Trade"\s+WHERE "id" = \?\s+AND "userId" = \?\s+AND "entryDate" >= \?/),
      values: [14_000_000, 14_000_000, 'trade-1', 'user-1', expect.any(String)],
    }))
    await expect(sharp(Buffer.from(await response.arrayBuffer())).metadata()).resolves.toMatchObject({
      format: 'webp',
      width: 320,
      height: 160,
    })

    const etag = response.headers.get('etag')
    expect(etag).toBeTruthy()
    const unchanged = await GET(request(query, `W/${etag}`), context)
    expect(unchanged.status).toBe(304)
    expect(unchanged.headers.get('etag')).toBe(etag)
    expect(unchanged.headers.get('cache-control')).toBe('private, max-age=3600, must-revalidate')
    const larger = await GET(request(`v=${revision}&w=640`, etag!), context)
    expect(larger.status).toBe(200)
    expect(larger.headers.get('etag')).not.toBe(etag)
  })

  it('keeps unversioned thumbnails private and reserves original delivery for URLs without w', async () => {
    const thumbnail = await GET(request('w=640'), context)
    expect(thumbnail.headers.get('content-type')).toBe('image/webp')
    expect(thumbnail.headers.get('cache-control')).toBe('private, no-store')

    for (const width of ['321', '']) {
      const invalid = await GET(request(`v=${revision}&w=${width}`), context)
      expect(invalid.status).toBe(400)
      expect(invalid.headers.get('cache-control')).toBe('no-store')
    }

    const full = await GET(request(`v=${revision}`), context)
    expect(full.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await full.arrayBuffer())).toEqual(original)
    expect(full.headers.get('etag')).not.toBe(thumbnail.headers.get('etag'))
  })

  it('checks authentication, ownership, the free-plan window and the revision before a conditional response', async () => {
    getUserId.mockRejectedValueOnce(new Error('signed out'))
    const unauthorized = await GET(request(`v=${revision}&w=320`, '*'), context)
    expect(unauthorized.status).toBe(401)
    expect(queryRaw).not.toHaveBeenCalled()

    queryRaw.mockResolvedValueOnce([])
    const inaccessible = await GET(request(`v=${revision}&w=320`, '*'), context)
    expect(inaccessible.status).toBe(404)

    const stale = await GET(request('v=stale&w=320', '*'), context)
    expect(stale.status).toBe(404)
    expect(stale.headers.get('cache-control')).toBe('no-store')
    await expect(stale.json()).resolves.toMatchObject({
      error: { code: 'not_found', status: 404 },
    })
  })

  it('returns a JSON 404 for a malformed inline payload', async () => {
    queryRaw.mockResolvedValueOnce([{ value: 'data:image/png;base64,AAAA!', tooLarge: false }])
    const response = await GET(request('w=320'), context)
    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'not_found' } })
  })

  it.each([
    { slot: 'l1', query: '', column: '"imageBase64"', slotParams: [] },
    { slot: 'l2', query: '&w=640', column: '"imageBase64Second"', slotParams: [] },
    { slot: 'a1', query: '&w=320', column: '"images"[?]', slotParams: [2] },
  ])('rejects an oversized $slot payload for v=stale$query before returning image bytes', async ({ slot, query, column, slotParams }) => {
    queryRaw.mockResolvedValueOnce([{ value: null, tooLarge: true }])
    getSubscriptionDetails.mockResolvedValueOnce({ isActive: true })

    const response = await GET(request(`v=stale${query}`, '*', undefined, slot), screenshotContext(slot))
    expect(response.status).toBe(413)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('content-type')).toContain('application/json')
    const body = await response.text()
    expect(body.length).toBeLessThan(512)
    expect(JSON.parse(body)).toMatchObject({ error: { code: 'bad_request', status: 413 } })

    const [statement] = queryRaw.mock.calls[0]
    expect(statement.sql).toContain(`SELECT ${column} AS value`)
    expect(statement.sql).toContain('CASE WHEN octet_length(value) <= ? THEN value END AS value')
    expect(statement.sql).toContain('octet_length(value) > ? AS "tooLarge"')
    expect(statement.values).toEqual([14_000_000, 14_000_000, ...slotParams, 'trade-1', 'user-1'])
  })

  it('returns a bounded, uncached JSON error if resizing fails, even with an original ETag', async () => {
    const resize = vi.spyOn(sharp.prototype as sharp.Sharp, 'toBuffer')
    try {
      resize.mockRejectedValueOnce(new Error('resize failed'))
      const query = `v=${revision}&w=320`
      const response = await GET(request(query, `"${revision}"`), context)
      expect(response.status).toBe(422)
      expect(response.headers.get('content-type')).toContain('application/json')
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('etag')).toBeNull()
      const body = await response.text()
      expect(body.length).toBeLessThan(512)
      expect(JSON.parse(body)).toMatchObject({ error: { code: 'unprocessable_entity', status: 422 } })

      const recovered = await GET(request(query, `"${revision}"`), context)
      expect(recovered.status).toBe(200)
      expect(recovered.headers.get('content-type')).toBe('image/webp')
    } finally {
      resize.mockRestore()
    }
  })

  it('caps each user across variants and frees a canceled waiting slot immediately', async () => {
    const { promise: blocked, resolve: unblock } = Promise.withResolvers<void>()
    queryRaw.mockImplementation(async () => {
      await blocked
      return []
    })
    const active = ['', 'w=640'].map((query) => GET(request(query), context))
    const abortController = new AbortController()
    const cancelable = GET(request('', undefined, abortController.signal), context)
    const queued = Array.from({ length: 5 }, () => GET(request('w=320'), context))
    const pending = [...active, cancelable, ...queued]

    try {
      for (const query of ['', 'w=640', 'w=320']) {
        const excess = await GET(request(query, undefined, AbortSignal.timeout(1000)), context)
        expect(excess.status).toBe(429)
        expect(excess.headers.get('Retry-After')).toBe('1')
        expect(excess.headers.get('Cache-Control')).toBe('no-store')
        await expect(excess.json()).resolves.toMatchObject({ error: { code: 'rate_limited', status: 429 } })
      }
      expect(queryRaw).toHaveBeenCalledTimes(2)

      abortController.abort()
      expect((await cancelable).status).toBe(499)
      const replacement = GET(request('w=640'), context)
      pending.push(replacement)
      expect((await GET(request('w=320', undefined, AbortSignal.timeout(1000)), context)).status).toBe(429)
      expect(queryRaw).toHaveBeenCalledTimes(2)

      unblock()
      expect((await replacement).status).toBe(404)
      expect(queryRaw).toHaveBeenCalledTimes(8)
    } finally {
      unblock()
      await Promise.all(pending)
    }
  })

  it('keeps the global caps and grants work to an eligible user behind a saturated one', async () => {
    const userOne = Promise.withResolvers<void>()
    const userTwo = Promise.withResolvers<void>()
    const userThree = Promise.withResolvers<void>()
    const blockedByUser = new Map([
      ['user-1', userOne.promise],
      ['user-2', userTwo.promise],
      ['user-3', userThree.promise],
    ])
    queryRaw.mockImplementation(async ({ values }) => {
      await blockedByUser.get(values[3])
      return []
    })
    const loadAs = (userId: string, signal?: AbortSignal) => {
      getUserId.mockResolvedValueOnce(userId)
      return GET(request('w=320', undefined, signal), context)
    }
    const pending = [
      ...Array.from({ length: 8 }, () => loadAs('user-1')),
      ...Array.from({ length: 2 }, () => loadAs('user-2')),
      ...Array.from({ length: 6 }, () => loadAs('user-3')),
    ]

    try {
      const excess = await loadAs('user-4', AbortSignal.timeout(1000))
      expect(excess.status).toBe(429)
      expect(excess.headers.get('Retry-After')).toBe('1')
      const activeUsers = () => queryRaw.mock.calls.map(([statement]) => statement.values[3])
      expect(activeUsers()).toEqual(['user-1', 'user-1', 'user-2', 'user-2'])

      userTwo.resolve()
      await vi.waitFor(() => {
        expect(activeUsers()).toEqual(['user-1', 'user-1', 'user-2', 'user-2', 'user-3', 'user-3'])
      })
    } finally {
      userOne.resolve()
      userTwo.resolve()
      userThree.resolve()
      await Promise.all(pending)
    }
    expect(queryRaw).toHaveBeenCalledTimes(16)
    expect((await loadAs('user-1')).status).toBe(404)
  })
})
