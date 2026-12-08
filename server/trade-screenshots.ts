'use server'

import { prisma } from '@/lib/prisma'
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

  const dateWindow = isSubscribed
    ? {}
    : { entryDate: { gte: freePlanEntryDateCutoff() } }

  const [withImages, withLegacyOnly] = await Promise.all([
    prisma.trade.findMany({
      where: { userId, images: { isEmpty: false }, ...dateWindow },
      select: LIGHT_TRADE_SELECT,
      orderBy: { entryDate: 'desc' },
    }),
    prisma.trade.findMany({
      where: {
        userId,
        images: { isEmpty: true },
        OR: [
          { imageBase64: { not: null } },
          { imageBase64Second: { not: null } },
        ],
        ...dateWindow,
      },
      select: {
        ...LIGHT_TRADE_SELECT,
        imageBase64: true,
        imageBase64Second: true,
      },
      orderBy: { entryDate: 'desc' },
    }),
  ])

  const trades: TradeScreenshotTrade[] = []
  for (const row of withImages) {
    const trade = toTradeScreenshotTrade({
      ...row,
      imageBase64: null,
      imageBase64Second: null,
    })
    if (trade) trades.push(trade)
  }
  for (const row of withLegacyOnly) {
    const trade = toTradeScreenshotTrade(row)
    if (trade) trades.push(trade)
  }

  return { trades }
}
