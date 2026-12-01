import { Prisma } from "@/prisma/generated/prisma/client"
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

export function tradovateRecomputeTradeScope(params: {
  userId: string
  accountIds: string[]
  accountNumbers: string[]
}): Prisma.TradeWhereInput {
  const { userId, accountIds, accountNumbers } = params
  const accountClauses: Prisma.TradeWhereInput[] = []
  if (accountIds.length > 0) {
    accountClauses.push({ accountId: { in: accountIds } })
  }
  if (accountNumbers.length > 0) {
    accountClauses.push({
      accountId: null,
      accountNumber: { in: accountNumbers },
    })
  }
  return {
    userId,
    AND: [
      {
        OR: [
          { feeBreakdown: { not: Prisma.DbNull } },
          { tags: { has: TRADOVATE_TRADE_TAG } },
        ],
      },
      accountClauses.length === 1
        ? accountClauses[0]
        : { OR: accountClauses },
    ],
  }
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
  client: Pick<typeof prisma, "connection"> = prisma,
): Promise<TradovateIncludedFeeTypes | boolean | null> {
  const row = await client.connection.findFirst({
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
  const tradeScope = tradovateRecomputeTradeScope({
    userId,
    accountIds,
    accountNumbers,
  })

  const trades = await prisma.trade.findMany({
    where: tradeScope,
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
        const chunk = ids.slice(offset, offset + UPDATE_CHUNK_SIZE)
        const wrote = await prisma.$transaction(async (tx) => {
          await tx.$queryRaw`
            SELECT id
            FROM "Synchronization"
            WHERE id = ${connectionId}
              AND "userId" = ${userId}
              AND service = 'tradovate'
            FOR UPDATE
          `
          const latest = await readFeePreference(userId, connectionId, tx)
          if (
            latest == null ||
            !tradovateFeePreferencesEqual(latest, includedFeeTypes)
          ) {
            return null
          }
          const liveAccounts = await tx.account.findMany({
            where: { userId, connectionId },
            select: { id: true, number: true },
          })
          const liveScope = tradovateRecomputeTradeScope({
            userId,
            accountIds: liveAccounts.map((account) => account.id),
            accountNumbers: liveAccounts.map((account) => account.number),
          })
          const liveRows = await tx.trade.findMany({
            where: { AND: [liveScope, { id: { in: chunk } }] },
            select: { id: true, commission: true, feeBreakdown: true },
          })
          const stillNeeded = liveRows
            .filter((row) => {
              const next = commissionFromFeeBreakdown(
                parseTradovateFeeBreakdown(row.feeBreakdown),
                latest,
              )
              return next === commission && next !== row.commission
            })
            .map((row) => row.id)
          if (stillNeeded.length === 0) return 0
          // The account ownership check is evaluated atomically in this
          // UPDATE so a relink after the live-account read cannot let the
          // previous connection overwrite the new owner's commission.
          const result = await tx.trade.updateMany({
            where: {
              AND: [
                liveScope,
                { id: { in: stillNeeded }, commission: { not: commission } },
                {
                  OR: [
                    {
                      accountId: null,
                      accountNumber: {
                        in: liveAccounts.map((account) => account.number),
                      },
                    },
                    {
                      account: {
                        is: { connectionId, userId },
                      },
                    },
                  ],
                },
              ],
            },
            data: { commission },
          })
          return result.count
        })
        if (wrote == null) {
          if (updated > 0) await invalidateTradeCaches(userId)
          return { updated, alreadyCorrect, keptCurrentFees }
        }
        updated += wrote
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
