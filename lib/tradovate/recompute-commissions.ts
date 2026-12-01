import { prisma } from "@/lib/prisma"
import { revalidateTag, updateTag } from "next/cache"
import { TRADOVATE_TRADE_TAG } from "@/lib/tradovate/identity"
import {
  commissionFromFeeBreakdown,
  parseTradovateFeeBreakdown,
  resolveTradovateIncludedFeeTypes,
  tradovateFeePreferencesEqual,
  type TradovateIncludedFeeTypes,
} from "@/app/[locale]/dashboard/components/import/tradovate/sync/fee-types"

const UPDATE_CHUNK_SIZE = 100

export type TradovateCommissionRecomputeResult = {
  updated: number
  alreadyCorrect: number
  keptCurrentFees: number
}

const EMPTY_RECOMPUTE: TradovateCommissionRecomputeResult = {
  updated: 0,
  alreadyCorrect: 0,
  keptCurrentFees: 0,
}

async function invalidateTradeCaches(userId: string): Promise<void> {
  try {
    updateTag(`trades-${userId}`)
    updateTag(`user-data-${userId}`)
  } catch {
    revalidateTag(`trades-${userId}`, { expire: 0 })
    revalidateTag(`user-data-${userId}`, { expire: 0 })
  }
}

async function readFeePreference(
  userId: string,
  connectionId: string,
): Promise<TradovateIncludedFeeTypes | boolean | null> {
  const row = await prisma.connection.findFirst({
    where: { id: connectionId, userId, service: "tradovate" },
    select: { includedFeeTypes: true },
  })
  if (!row) return null
  return resolveTradovateIncludedFeeTypes(row.includedFeeTypes)
}

/**
 * Recompute `commission` from the stored fee breakdown for every Tradovate
 * trade on this connection's accounts. Rows without a usable breakdown (older
 * trades stored before breakdowns existed, or missing a selected fee line)
 * keep their current commission and are counted in `keptCurrentFees`.
 *
 * Scoped to `userId` + the connection's accounts. Idempotent. Does not call
 * Tradovate and never writes pnl, ids, or trade count.
 */
export async function recomputeTradovateCommissionsFromBreakdown(params: {
  userId: string
  connectionId: string
}): Promise<TradovateCommissionRecomputeResult> {
  const { userId, connectionId } = params

  const includedFeeTypes = await readFeePreference(userId, connectionId)
  if (includedFeeTypes == null) return { ...EMPTY_RECOMPUTE }

  const accounts = await prisma.account.findMany({
    where: { userId, connectionId },
    select: { id: true, number: true },
  })
  if (accounts.length === 0) return { ...EMPTY_RECOMPUTE }

  const accountIds = accounts.map((account) => account.id)
  const accountNumbers = accounts.map((account) => account.number)

  const trades = await prisma.trade.findMany({
    where: {
      userId,
      tags: { has: TRADOVATE_TRADE_TAG },
      OR: [
        { accountId: { in: accountIds } },
        { accountNumber: { in: accountNumbers } },
      ],
    },
    select: { id: true, commission: true, feeBreakdown: true },
  })

  const idsByCommission = new Map<number, string[]>()
  let alreadyCorrect = 0
  let keptCurrentFees = 0

  for (const trade of trades) {
    const nextCommission = commissionFromFeeBreakdown(
      parseTradovateFeeBreakdown(trade.feeBreakdown),
      includedFeeTypes,
    )
    if (nextCommission == null) {
      keptCurrentFees += 1
      continue
    }
    if (nextCommission === trade.commission) {
      alreadyCorrect += 1
      continue
    }
    const ids = idsByCommission.get(nextCommission)
    if (ids) ids.push(trade.id)
    else idsByCommission.set(nextCommission, [trade.id])
  }

  let updated = 0
  try {
    for (const [commission, ids] of idsByCommission) {
      for (let offset = 0; offset < ids.length; offset += UPDATE_CHUNK_SIZE) {
        const latest = await readFeePreference(userId, connectionId)
        if (
          latest == null ||
          !tradovateFeePreferencesEqual(latest, includedFeeTypes)
        ) {
          if (updated > 0) await invalidateTradeCaches(userId)
          return { updated, alreadyCorrect, keptCurrentFees }
        }

        const chunk = ids.slice(offset, offset + UPDATE_CHUNK_SIZE)
        const result = await prisma.trade.updateMany({
          where: { id: { in: chunk }, userId, commission: { not: commission } },
          data: { commission },
        })
        updated += result.count
      }
    }
  } catch (error) {
    if (updated > 0) {
      try {
        await invalidateTradeCaches(userId)
      } catch (cacheError) {
        console.error(
          "[recomputeTradovateCommissionsFromBreakdown] cache invalidation after partial update failed:",
          cacheError,
        )
      }
    }
    throw error
  }

  if (updated > 0) await invalidateTradeCaches(userId)

  return { updated, alreadyCorrect, keptCurrentFees }
}
