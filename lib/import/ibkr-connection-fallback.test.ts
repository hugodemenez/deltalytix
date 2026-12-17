import { readFile } from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'
import { POST as extractText } from '@/app/api/imports/ibkr/ocr/route'
import { POST as extractOrders } from '@/app/api/imports/ibkr/extract-orders/route'
import { POST as matchTrades } from '@/app/api/imports/ibkr/fifo-computation/route'
import { tradeSchema } from '@/app/api/imports/ibkr/fifo-computation/schema'
import { createTradeWithDefaults } from '@/lib/trade-factory'
import { saveTradesCore } from '@/lib/trades/save-trades-core'
import { connectionCsvFallbacks } from './connection-csv-fallback'

const { createMany } = vi.hoisted(() => ({ createMany: vi.fn() }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    trade: { createMany, findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]) },
    account: { upsert: vi.fn().mockResolvedValue({ id: 'linked-account', number: 'journal-account' }) },
  },
}))
vi.mock('next/cache', () => ({ updateTag: vi.fn(), revalidateTag: vi.fn() }))
vi.mock('@/lib/posthog-server', () => ({ capturePostHogEvent: vi.fn() }))

function request(body: unknown) {
  return new Request('https://example.test/api/imports/ibkr', { method: 'POST', body: JSON.stringify(body) })
}

async function extractSamplePdf() {
  const pdf = await readFile(new URL('../../public/samples/import/ibkr-statement-sample.pdf', import.meta.url))
  const response = await extractText(request({
    attachments: [{ type: 'application/pdf', content: pdf.toString('base64') }],
  }))
  expect(response.status).toBe(200)
  return (await response.json()).text as string
}

describe('IBKR connection fallback', () => {
  it('extracts the sample PDF and saves its closed trade with the correct multiplier', async () => {
    createMany.mockResolvedValue({ count: 1 })
    const text = await extractSamplePdf()
    const orderResponse = await extractOrders(request({ texts: [text] }))
    expect(orderResponse.status).toBe(200)
    const parsed = await orderResponse.json()
    expect(parsed.orders).toHaveLength(2)
    expect(parsed.instruments[0]).toMatchObject({ symbol: 'MESM5', multiplier: 5 })

    const tradeResponse = await matchTrades(request(parsed))
    expect(tradeResponse.status).toBe(200)
    const result = await saveTradesCore(tradeSchema.array().parse(await tradeResponse.json()).map((trade) =>
      createTradeWithDefaults({ ...trade, commission: Math.abs(trade.commission), accountNumber: 'journal-account' }),
    ), { userId: 'synthetic-user', fileImportPlatform: connectionCsvFallbacks.ibkr.importer })

    expect(result.numberOfTradesAdded).toBe(1)
    expect(createMany).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      data: [expect.objectContaining({
        accountId: 'linked-account', userId: 'synthetic-user', instrument: 'MES', quantity: 2, pnl: 52.5,
        commission: 2.48,
      })],
    }))
  })

  it('rejects unsupported statements even alongside a supported statement', async () => {
    const supported = await extractSamplePdf()
    const activityStatement = 'Sample Activity Statement Trades Symbol Date/Time Quantity T. Price MES 2025-03-10 09:35:12 2 5125.25'
    const response = await extractOrders(request({ texts: [supported, activityStatement] }))
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({
      error: { code: 'unprocessable_entity', message: 'Unsupported IBKR statement.' },
    })
  })

  it('does not pair fills from different broker accounts', async () => {
    const sample = await extractSamplePdf()
    const closingOrder = /U\*\*\*4567\s+MESM5\s+2025-03-10,\s*09:42:15/
    expect(sample).toMatch(closingOrder)
    const orderResponse = await extractOrders(request({ texts: [sample.replace(closingOrder, 'U7654321 MESM5 2025-03-10, 09:42:15')] }))
    expect(orderResponse.status).toBe(200)
    const tradeResponse = await matchTrades(request(await orderResponse.json()))
    expect(await tradeResponse.json()).toEqual([])
  })
})
