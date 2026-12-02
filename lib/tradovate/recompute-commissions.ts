import { Prisma } from "@/prisma/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { revalidateTag, updateTag } from "next/cache"
import { TRADOVATE_TRADE_TAG } from "@/lib/tradovate/identity"
import {
  lockTradovateConnectionAccounts,
  updateTradovateCommissionsIfOwned,
} from "@/lib/tradovate/update-owned-commissions"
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

export class TradovateCommissionRecomputePartialError extends Error {
  writtenIds: string[]
  override cause: unknown

  constructor(writtenIds: string[], cause: unknown) {
    super("Tradovate commission recompute failed after partial writes")
    this.name = "TradovateCommissionRecomputePartialError"
    this.writtenIds = writtenIds
    this.cause = cause
  }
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
 * Scoped to `userId` + the connection's accounts, or to `accountNumbers`
 * when that list is provided (still intersected with current ownership).
 * Idempotent. Does not call
 * Tradovate and never writes pnl, ids, or trade count.
 */
export async function recomputeTradovateCommissionsFromBreakdown(params: {
  userId: string
  connectionId: string
  accountNumbers?: readonly string[]
  client?: typeof prisma
  deferCacheInvalidation?: boolean
}): Promise<TradovateCommissionRecomputeResult> {
  const { userId, connectionId } = params
  const db = params.client ?? prisma
  const deferCacheInvalidation = Boolean(
    params.deferCacheInvalidation || params.client,
  )

  const includedFeeTypes = await readFeePreference(userId, connectionId, db)
  if (includedFeeTypes == null) return { ...EMPTY_RECOMPUTE }

  const accounts = await db.account.findMany({
    where: {
      userId,
      connectionId,
      ...(params.accountNumbers && params.accountNumbers.length > 0
        ? { number: { in: [...params.accountNumbers] } }
        : {}),
    },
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

  const trades = await db.trade.findMany({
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
  const writtenIds: string[] = []
  try {
    for (const [commission, ids] of idsByCommission) {
      for (let offset = 0; offset < ids.length; offset += UPDATE_CHUNK_SIZE) {
        const chunk = ids.slice(offset, offset + UPDATE_CHUNK_SIZE)
        const runChunk = async (tx: typeof prisma) => {
          await tx.$queryRaw`
            SELECT id
            FROM "Synchronization"
            WHERE id = ${connectionId}
              AND "userId" = ${userId}
              AND service = 'tradovate'
            FOR UPDATE
          `
          await lockTradovateConnectionAccounts(tx, userId, connectionId, params.accountNumbers)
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
          if (stillNeeded.length === 0) return { count: 0, ids: [] as string[] }
          // Ownership is checked against live Account rows in this UPDATE
          // so a relink after the live-account read cannot let the previous
          // connection overwrite the new owner's commission, including
          // trades whose accountId is still null.
          const count = await updateTradovateCommissionsIfOwned(tx, {
            userId,
            connectionId,
            ids: stillNeeded,
            commission,
          })
          return { count, ids: count > 0 ? stillNeeded : [] }
        }
        const wrote = params.client
          ? await runChunk(db)
          : await prisma.$transaction((tx) => runChunk(tx as typeof prisma))
        if (wrote == null) {
          if (updated > 0 && !deferCacheInvalidation) {
            await invalidateTradeCaches(userId)
          }
          return { updated, alreadyCorrect, keptCurrentFees }
        }
        updated += wrote.count
        writtenIds.push(...wrote.ids)
      }
    }
  } catch (error) {
    if (updated > 0 && !deferCacheInvalidation) {
      try {
        await invalidateTradeCaches(userId)
      } catch (cacheError) {
        console.error(
          "[recomputeTradovateCommissionsFromBreakdown] cache invalidation after partial update failed:",
          cacheError,
        )
      }
    }
    throw new TradovateCommissionRecomputePartialError(writtenIds, error)
  }

  if (updated > 0 && !deferCacheInvalidation) await invalidateTradeCaches(userId)

  return { updated, alreadyCorrect, keptCurrentFees }
}

export async function loadAccountConnectionIds(
  userId: string,
  accountNumbers: string[],
): Promise<Map<string, string | null>> {
  if (accountNumbers.length === 0) return new Map()
  const rows = await prisma.account.findMany({
    where: { userId, number: { in: accountNumbers } },
    select: { number: true, connectionId: true },
  })
  return new Map(rows.map((row) => [row.number, row.connectionId]))
}

async function revertMovedAccountLinks(params: {
  userId: string
  connectionId: string
  moved: readonly string[]
  before: ReadonlyMap<string, string | null>
}): Promise<void> {
  const previousIds = [
    ...new Set(
      params.moved
        .map((number) => params.before.get(number))
        .filter((id): id is string => Boolean(id)),
    ),
  ]
  const existing = previousIds.length
    ? await prisma.connection.findMany({
        where: { id: { in: previousIds } },
        select: { id: true },
      })
    : []
  const existingIds = new Set(existing.map((row) => row.id))
  for (const number of params.moved) {
    const previous = params.before.get(number) ?? null
    const restoreTo =
      previous && existingIds.has(previous) ? previous : null
    await prisma.account.updateMany({
      where: {
        userId: params.userId,
        number,
        connectionId: params.connectionId,
      },
      data: { connectionId: restoreTo },
    })
  }
}

async function snapshotTradovateCommissions(params: {
  userId: string
  connectionId: string
  accountNumbers: readonly string[]
}): Promise<Array<{ id: string; commission: number }>> {
  if (params.accountNumbers.length === 0) return []
  const accounts = await prisma.account.findMany({
    where: {
      userId: params.userId,
      connectionId: params.connectionId,
      number: { in: [...params.accountNumbers] },
    },
    select: { id: true, number: true },
  })
  if (accounts.length === 0) return []
  return prisma.trade.findMany({
    where: tradovateRecomputeTradeScope({
      userId: params.userId,
      accountIds: accounts.map((account) => account.id),
      accountNumbers: accounts.map((account) => account.number),
    }),
    select: { id: true, commission: true },
  })
}

async function restoreTradovateCommissions(params: {
  userId: string
  connectionId: string
  rows: Array<{ id: string; commission: number }>
}): Promise<void> {
  const idsByCommission = new Map<number, string[]>()
  for (const row of params.rows) {
    const ids = idsByCommission.get(row.commission)
    if (ids) ids.push(row.id)
    else idsByCommission.set(row.commission, [row.id])
  }
  for (const [commission, ids] of idsByCommission) {
    for (let offset = 0; offset < ids.length; offset += UPDATE_CHUNK_SIZE) {
      await updateTradovateCommissionsIfOwned(prisma, {
        userId: params.userId,
        connectionId: params.connectionId,
        ids: ids.slice(offset, offset + UPDATE_CHUNK_SIZE),
        commission,
      })
    }
  }
}

/**
 * Recompute commissions only for accounts this operation attached.
 * If the recompute fails after the attach already committed, restore
 * the previous commissions and revert those links so a retry can try again.
 */
export async function recomputeCommissionsIfAccountsMovedToConnection(params: {
  userId: string
  connectionId: string
  attachedNumbers: readonly string[]
  before: ReadonlyMap<string, string | null>
}): Promise<void> {
  void params.before
  const movedNumbers = [...new Set(params.attachedNumbers)]
  if (movedNumbers.length === 0) return
  let previousCommissions: Array<{ id: string; commission: number }> = []
  try {
    previousCommissions = await snapshotTradovateCommissions({
      userId: params.userId,
      connectionId: params.connectionId,
      accountNumbers: movedNumbers,
    })
    await recomputeTradovateCommissionsFromBreakdown({
      userId: params.userId,
      connectionId: params.connectionId,
      accountNumbers: movedNumbers,
    })
  } catch (error) {
    const writtenIds =
      error instanceof TradovateCommissionRecomputePartialError
        ? error.writtenIds
        : []
    const previousById = new Map(
      previousCommissions.map((row) => [row.id, row.commission]),
    )
    const toRestore = writtenIds
      .map((id) => {
        const commission = previousById.get(id)
        return commission == null ? null : { id, commission }
      })
      .filter((row): row is { id: string; commission: number } => row != null)
    try {
      if (toRestore.length > 0) {
        await restoreTradovateCommissions({
          userId: params.userId,
          connectionId: params.connectionId,
          rows: toRestore,
        })
      }
    } catch (restoreError) {
      console.error(
        "[recomputeCommissionsIfAccountsMovedToConnection] failed to restore commissions after a failed recompute:",
        restoreError,
      )
    }
    // Link rollback stays in attachAndRecomputeMovedTradovateCommissions
    // so a successful retry is not undone by a second revert.
    throw error
  }
}

/**
 * Attach accounts, then recompute only the accounts this attach moved.
 * On any failure after a link committed, restore commissions and revert
 * only those links (not a concurrent attach this call did not make).
 */
export async function attachAndRecomputeMovedTradovateCommissions(params: {
  userId: string
  accountNumbers: string[]
  connectionId: string
  attach: (
    attachedNumbers: string[],
    client: typeof prisma,
  ) => Promise<void>
}): Promise<void> {
  if (params.accountNumbers.length === 0) return
  let updated = 0
  await prisma.$transaction(async (tx) => {
    const client = tx as typeof prisma
    await client.$queryRaw`
      SELECT id
      FROM "Synchronization"
      WHERE id = ${params.connectionId}
        AND "userId" = ${params.userId}
        AND service = 'tradovate'
      FOR UPDATE
    `
    const numbers = Prisma.join(
      [...params.accountNumbers].sort().map((number) => Prisma.sql`${number}`),
    )
    await client.$queryRaw`
      SELECT id
      FROM "Account"
      WHERE "userId" = ${params.userId}
        AND number IN (${numbers})
      ORDER BY number
      FOR UPDATE
    `
    const attachedNumbers: string[] = []
    await params.attach(attachedNumbers, client)
    if (attachedNumbers.length === 0) return
    const result = await recomputeTradovateCommissionsFromBreakdown({
      userId: params.userId,
      connectionId: params.connectionId,
      accountNumbers: attachedNumbers,
      client,
      deferCacheInvalidation: true,
    })
    updated = result.updated
  }, { timeout: 60_000, maxWait: 10_000 })
  if (updated > 0) await invalidateTradeCaches(params.userId)
}
