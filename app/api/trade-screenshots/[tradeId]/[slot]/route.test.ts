import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'

const { findFirst, getUserId, getSubscriptionDetails } = vi.hoisted(() => ({
  findFirst: vi.fn(),
  getUserId: vi.fn(),
  getSubscriptionDetails: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: { trade: { findFirst } } }))
vi.mock('@/server/auth', () => ({ getUserId }))
vi.mock('@/server/subscription', () => ({ getSubscriptionDetails }))

const context = { params: Promise.resolve({ tradeId: 'trade-1', slot: 'l1' }) }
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
  findFirst.mockResolvedValue({ imageBase64 })
})

function request(query: string, etag?: string, signal?: AbortSignal) {
  return new Request(`https://test.example/api/trade-screenshots/trade-1/l1?${query}`, {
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
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: 'trade-1', userId: 'user-1', entryDate: { gte: expect.any(String) } },
      select: { imageBase64: true },
    })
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

  it('keeps unversioned thumbnails private and ignores unsupported widths', async () => {
    const thumbnail = await GET(request('w=640'), context)
    expect(thumbnail.headers.get('content-type')).toBe('image/webp')
    expect(thumbnail.headers.get('cache-control')).toBe('private, no-store')

    const full = await GET(request(`v=${revision}&w=321`), context)
    expect(full.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await full.arrayBuffer())).toEqual(original)
    expect(full.headers.get('etag')).not.toBe(thumbnail.headers.get('etag'))
  })

  it('checks authentication, ownership, the free-plan window and the revision before a conditional response', async () => {
    getUserId.mockRejectedValueOnce(new Error('signed out'))
    const unauthorized = await GET(request(`v=${revision}&w=320`, '*'), context)
    expect(unauthorized.status).toBe(401)
    expect(findFirst).not.toHaveBeenCalled()

    findFirst.mockResolvedValueOnce(null)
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
    findFirst.mockResolvedValueOnce({ imageBase64: 'data:image/png;base64,AAAA!' })
    const response = await GET(request('w=320'), context)
    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'not_found' } })
  })

  it('serves the original with its own ETag when resizing fails', async () => {
    const resize = vi.spyOn(sharp.prototype as sharp.Sharp, 'toBuffer')
    try {
      resize.mockRejectedValueOnce(new Error('resize failed'))
      const query = `v=${revision}&w=320`
      const response = await GET(request(query), context)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('image/png')
      expect(response.headers.get('etag')).toBe(`"${revision}"`)
      expect(Buffer.from(await response.arrayBuffer())).toEqual(original)

      resize.mockRejectedValueOnce(new Error('resize failed again'))
      const unchanged = await GET(request(query, `"${revision}"`), context)
      expect(unchanged.status).toBe(304)

      const recovered = await GET(request(query, `"${revision}"`), context)
      expect(recovered.status).toBe(200)
      expect(recovered.headers.get('content-type')).toBe('image/webp')
    } finally {
      resize.mockRestore()
    }
  })

  it('bounds thumbnail admission before fetching, and frees canceled waiting slots immediately', async () => {
    const { promise: blocked, resolve: unblock } = Promise.withResolvers<void>()
    findFirst.mockImplementation(async () => {
      await blocked
      return null
    })
    const active = Array.from({ length: 4 }, () => GET(request('w=320'), context))
    const abortController = new AbortController()
    const cancelable = GET(request('w=320', undefined, abortController.signal), context)
    const queued = Array.from({ length: 11 }, () => GET(request('w=320'), context))
    const pending = [...active, cancelable, ...queued]

    try {
      const excess = await GET(request('w=320'), context)
      expect(excess.status).toBe(429)
      expect(excess.headers.get('Retry-After')).toBe('1')
      expect(excess.headers.get('Cache-Control')).toBe('no-store')
      await expect(excess.json()).resolves.toMatchObject({ error: { code: 'rate_limited', status: 429 } })
      expect(findFirst).toHaveBeenCalledTimes(4)

      abortController.abort()
      expect((await cancelable).status).toBe(499)
      const replacement = GET(request('w=320'), context)
      pending.push(replacement)
      expect((await GET(request('w=320'), context)).status).toBe(429)
      expect(findFirst).toHaveBeenCalledTimes(4)

      unblock()
      expect((await replacement).status).toBe(404)
      expect(findFirst).toHaveBeenCalledTimes(16)
    } finally {
      unblock()
      await Promise.all(pending)
    }
  })
})
