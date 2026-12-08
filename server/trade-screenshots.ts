'use server'

import { prisma } from '@/lib/prisma'
import { Prisma } from '@/prisma/generated/prisma/client'
import {
  freePlanEntryDateCutoff,
  toTradeScreenshotTrade,
  type TradeScreenshotsResult,
  type TradeScreenshotTrade,
} from '@/lib/trade-screenshots'
import { getUserId } from './auth'
import { getSubscriptionDetails } from './subscription'

const LIGHT_TRADE_SELECT = {
  id: true,
  groupId: true,
  instrument: true,
  entryDate: true,
  pnl: true,
  commission: true,
  quantity: true,
  side: true,
  accountNumber: true,
  accountId: true,
  images: true,
} as const

/**
 * Trades with a legacy screenshot field but no `images` entries. The column
 * can be SQL NULL on old rows, which Prisma's `isEmpty` filter skips, so the
 * ids come from a small raw query and the rows from the typed client.
 */
async function findLegacyOnlyTrades(userId: string, cutoff: string | null) {
  const ids = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id"
    FROM "public"."Trade"
    WHERE "userId" = ${userId}
      AND COALESCE(cardinality("images"), 0) = 0
      AND ("imageBase64" IS NOT NULL OR "imageBase64Second" IS NOT NULL)
      ${cutoff ? Prisma.sql`AND "entryDate" >= ${cutoff}` : Prisma.empty}
  `)
  if (ids.length === 0) return []
  return prisma.trade.findMany({
    where: { userId, id: { in: ids.map((row) => row.id) } },
    select: {
      ...LIGHT_TRADE_SELECT,
      imageBase64: true,
      imageBase64Second: true,
    },
    orderBy: { entryDate: 'desc' },
  })
}

/**
 * Every trade of the signed-in user that has at least one screenshot, trimmed
 * to the columns a gallery tile needs.
 *
 * - Scoped to the authenticated user, never to a client-provided id.
 * - Applies the same free-plan window as `getTradesAction`.
 * - Legacy inline base64 screenshots are not sent: they are only read for
 *   trades that have no `images` URLs, and they are replaced by a same-origin
 *   URL that loads the bytes lazily (`/api/trade-screenshots/...`).
 */
export async function getTradeScreenshotsAction(): Promise<TradeScreenshotsResult> {
  const userId = await getUserId()
  const subscription = await getSubscriptionDetails()
  const isSubscribed = subscription?.isActive || false

  const cutoff = isSubscribed ? null : freePlanEntryDateCutoff()
  const dateWindow = cutoff ? { entryDate: { gte: cutoff } } : {}

  const [withImages, withLegacyOnly] = await Promise.all([
    prisma.trade.findMany({
      where: { userId, images: { isEmpty: false }, ...dateWindow },
      select: LIGHT_TRADE_SELECT,
      orderBy: { entryDate: 'desc' },
    }),
    findLegacyOnlyTrades(userId, cutoff),
  ])

  const trades: TradeScreenshotTrade[] = []
  for (const row of withImages) {
    const trade = toTradeScreenshotTrade({
      ...row,
      images: row.images ?? [],
      imageBase64: null,
      imageBase64Second: null,
    })
    if (trade) trades.push(trade)
  }
  const seen = new Set(withImages.map((row) => row.id))
  for (const row of withLegacyOnly) {
    // A concurrent upload can move a trade into both result sets.
    if (seen.has(row.id)) continue
    const trade = toTradeScreenshotTrade({ ...row, images: row.images ?? [] })
    if (trade) trades.push(trade)
  }

  return { trades }
}
