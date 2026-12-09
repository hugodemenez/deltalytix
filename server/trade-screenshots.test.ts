import { describe, expect, it, vi } from 'vitest'
import { INLINE_SCREENSHOT_DATA_URL_PATTERN, MAX_SCREENSHOT_DATA_URL_BYTES, MAX_TRADE_SCREENSHOTS } from '@/lib/trade-screenshots'
import { getTradeScreenshotsAction } from './trade-screenshots'

const { queryRaw } = vi.hoisted(() => ({ queryRaw: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: { $queryRaw: queryRaw } }))
vi.mock('./auth', () => ({ getUserId: async () => 'user-1' }))
vi.mock('./subscription', () => ({ getSubscriptionDetails: async () => ({ isActive: true }) }))

describe('trade screenshot listing', () => {
  it('only validates and hashes inline data within the delivery byte limit', async () => {
    queryRaw.mockResolvedValueOnce([{
      id: 'trade-1',
      screenshots: [
        { slot: 'a0', source: null, revision: null },
        { slot: 'a1', source: null, revision: 'valid-revision' },
      ],
    }])

    const result = await getTradeScreenshotsAction()

    expect(queryRaw).toHaveBeenCalledWith(expect.objectContaining({
      sql: expect.stringMatching(/WHEN candidate\.is_inline AND octet_length\(candidate\.value\) <= \?\s+THEN CASE WHEN candidate\.value COLLATE "C" ~\* \?\s+THEN md5\(candidate\.value\)/),
      values: [MAX_SCREENSHOT_DATA_URL_BYTES, INLINE_SCREENSHOT_DATA_URL_PATTERN, 2048, MAX_TRADE_SCREENSHOTS, 'user-1'],
    }))
    expect(queryRaw.mock.lastCall?.[0].sql).toMatch(
      /ELSE char_length\(slots\.value\) <= \?\s+END\s+ORDER BY slots\.position\s+LIMIT \?\s+\) AS candidate/
    )
    expect(result.trades[0].images).toEqual(['/api/trade-screenshots/trade-1/a1?v=valid-revision'])
  })
})
