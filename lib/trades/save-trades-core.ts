import { Prisma, type Trade } from "@/prisma/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { formatTimestamp } from "@/lib/date-utils"
import { capturePostHogEvent } from "@/lib/posthog-server"
import { revalidateTag, updateTag } from "next/cache"
import {
  generatePersistedTradeUUID,
  RITHMIC_PROTOCOL_TRADE_TAG,
} from "@/lib/trade-id-utils"
import {
  canonicalRithmicFillId,
  filterRithmicProtocolTradesCoveredByStoredRows,
  resolveRithmicProtocolPersistedId,
} from "@/lib/rithmic-protocol/dedupe-fills"
import {
  listConfirmedDistinctFillIds,
  manualTradeReplacedByPlantTrade,
} from "@/lib/rithmic-protocol/fill-ledger"
import {
  isTradovatePersistedTrade,
  resolveTradovatePersistedId,
  tradovateFillIdLookupValues,
  tradovateFillPairKey,
  TRADOVATE_TRADE_TAG,
} from "@/lib/tradovate/identity"
import { isDuplicateTradesOnlySave } from "@/lib/trades/save-trades-outcome"
import {
  lockConnectionForUpdate,
  lockTradovateConnectionAccounts,
  lockUserAccountsByNumbers,
  tradovateTradeOwnedByConnectionSql,
  updateTradovateCommissionsIfOwned,
} from "@/lib/tradovate/update-owned-commissions"
import { attachAndRecomputeMovedTradovateCommissions } from "@/lib/tradovate/recompute-commissions"
import { compareAccountNumbersForLock } from "@/lib/account-lock-order"
import { normalizeTradeDates } from "@/lib/trades/normalize-trade-date"
import {
  createManyTradesInChunks,
  TRADE_CREATE_MANY_CHUNK_SIZE,
} from "@/lib/trades/create-many-trades"
import { encryptJournalField } from "@/lib/journal-field-crypto"
import {
  commissionFromFeeBreakdown,
  mergeTradovateFeeBreakdowns,
  parseTradovateFeeBreakdown,
  serializeTradovateFeeBreakdown,
  tradovateFeeBreakdownsEqual,
  type TradovateFeeBreakdown,
  type TradovateIncludedFeeTypes,
} from "@/app/[locale]/dashboard/components/import/tradovate/sync/fee-types"


export type TradeError =
  | "DUPLICATE_TRADES"
  | "NO_TRADES_ADDED"
  | "DATABASE_ERROR"
  | "INVALID_DATA"

export interface TradeSaveResult {
  error: TradeError | false
  numberOfTradesAdded: number
  details?: unknown
  trades?: Trade[]
}

export function generateTradeUUID(trade: Partial<Trade>): string {
  return generatePersistedTradeUUID(trade)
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


export type TradovateFeeDbClient = {
  connection: {
    findFirst: typeof prisma.connection.findFirst
  }
  $queryRaw: typeof prisma.$queryRaw
  $executeRaw: typeof prisma.$executeRaw
  trade: {
    findMany: typeof prisma.trade.findMany
    updateMany: typeof prisma.trade.updateMany
    createMany: typeof prisma.trade.createMany
  }
  account: {
    findMany: typeof prisma.account.findMany
  }
}

async function lockTradovateConnection(
  client: { $queryRaw: typeof prisma.$queryRaw },
  userId: string,
  connectionId: string,
): Promise<boolean> {
  return lockConnectionForUpdate(client, {
    userId,
    connectionId,
    service: "tradovate",
  })
}

class CommissionBackfillPartialError extends Error {
  readonly updated: number

  constructor(updated: number, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause))
    this.name = "CommissionBackfillPartialError"
    this.updated = updated
    if (cause instanceof Error) this.cause = cause
  }
}

async function backfillExistingTradeCommissions(
  userId: string,
  trades: Trade[],
  tag: string,
  allowedFillPairKeys?: ReadonlySet<string>,
  isBackfillStillValid?: () => Promise<boolean>,
): Promise<number> {
  const tagged = trades.filter((trade) => {
    if (!trade.tags?.includes(tag) || !trade.id) return false
    if (!allowedFillPairKeys) return true
    const key = tradovateFillPairKey(trade)
    return key != null && allowedFillPairKeys.has(key)
  })
  if (tagged.length === 0) return 0

  const existing = await prisma.trade.findMany({
    where: { userId, id: { in: tagged.map((trade) => trade.id) } },
    select: { id: true, commission: true },
  })
  const currentById = new Map(existing.map((row) => [row.id, row.commission]))
  const updates = tagged.filter((trade) => {
    const current = currentById.get(trade.id)
    return current != null && current !== trade.commission
  })
  if (updates.length === 0) return 0

  const idsByCommission = new Map<number, string[]>()
  for (const trade of updates) {
    const ids = idsByCommission.get(trade.commission)
    if (ids) ids.push(trade.id)
    else idsByCommission.set(trade.commission, [trade.id])
  }

  const chunkSize = 100
  let updated = 0
  try {
    for (const [commission, ids] of idsByCommission) {
      for (let offset = 0; offset < ids.length; offset += chunkSize) {
        if (isBackfillStillValid && !(await isBackfillStillValid())) {
          return updated
        }
        const chunk = ids.slice(offset, offset + chunkSize)
        const result = await prisma.trade.updateMany({
          where: { id: { in: chunk }, userId },
          data: { commission },
        })
        updated += result.count
      }
    }
  } catch (error) {
    throw new CommissionBackfillPartialError(updated, error)
  }
  console.log(
    `[saveTrades] Updated commission on ${updated} existing ${tag} trade(s)`,
  )
  return updated
}

async function backfillRithmicProtocolCommissions(
  userId: string,
  trades: Trade[],
): Promise<number> {
  return backfillExistingTradeCommissions(
    userId,
    trades,
    RITHMIC_PROTOCOL_TRADE_TAG,
  )
}

async function backfillTradovateCommissions(
  userId: string,
  trades: Trade[],
  allowedFillPairKeys?: ReadonlySet<string>,
  isBackfillStillValid?: (client?: TradovateFeeDbClient) => Promise<boolean>,
  resolveCommissionFromBreakdown?: (breakdown: unknown) => number | null,
  connectionId?: string | null,
  readLatestIncludedFeeTypes?: (
    client?: TradovateFeeDbClient,
  ) => Promise<TradovateIncludedFeeTypes | boolean | null>,
): Promise<number> {
  const tagged = trades.filter(
    (trade) => trade.tags?.includes(TRADOVATE_TRADE_TAG) && Boolean(trade.id),
  )
  if (tagged.length === 0) return 0

  const existing = await prisma.trade.findMany({
    where: { userId, id: { in: tagged.map((trade) => trade.id) } },
    select: { id: true, commission: true, feeBreakdown: true },
  })
  const currentById = new Map(existing.map((row) => [row.id, row]))

  type CommissionBreakdownUpdate = {
    id: string
    commission: number
    commissionChanged: boolean
    applyResolvedCommission: boolean
    mergeBreakdown: boolean
    feeBreakdown: TradovateFeeBreakdown | null
  }
  const updates: CommissionBreakdownUpdate[] = []
  for (const trade of tagged) {
    const current = currentById.get(trade.id)
    if (!current) continue

    const key = tradovateFillPairKey(trade)
    const canWriteCommission =
      allowedFillPairKeys == null ||
      (key != null && allowedFillPairKeys.has(key))

    const incomingBreakdown = parseTradovateFeeBreakdown(trade.feeBreakdown)
    const existingBreakdown = parseTradovateFeeBreakdown(current.feeBreakdown)
    const nextBreakdown = mergeTradovateFeeBreakdowns(
      existingBreakdown,
      incomingBreakdown,
    )
    // Only apply a stored-breakdown total when this fill pair came back
    // with usable fee records. Otherwise a routine sync would overwrite a
    // manual commission (or a preserved historical total) even though the
    // incoming fetch was incomplete.
    const resolvedCommission =
      canWriteCommission && resolveCommissionFromBreakdown
        ? resolveCommissionFromBreakdown(nextBreakdown)
        : null
    const nextCommission =
      resolvedCommission != null
        ? resolvedCommission
        : canWriteCommission
          ? trade.commission
          : current.commission

    const commissionChanged = nextCommission !== current.commission
    const breakdownChanged = !tradovateFeeBreakdownsEqual(
      existingBreakdown,
      nextBreakdown,
    )
    // When the latest preference is read under the lock, a mid-sync fee
    // change can make the incoming breakdown newly authoritative even if
    // the in-memory total and stored keys did not change.
    if (
      !commissionChanged &&
      !breakdownChanged &&
      !(readLatestIncludedFeeTypes && incomingBreakdown)
    ) {
      continue
    }

    updates.push({
      id: trade.id,
      commission: nextCommission,
      commissionChanged,
      applyResolvedCommission: canWriteCommission,
      mergeBreakdown: breakdownChanged,
      feeBreakdown: incomingBreakdown,
    })
  }
  if (updates.length === 0) return 0

  const groups = new Map<
    string,
    {
      commission: number
      commissionChanged: boolean
      applyResolvedCommission: boolean
      mergeBreakdown: boolean
      feeBreakdown: TradovateFeeBreakdown | null
      ids: string[]
    }
  >()
  for (const update of updates) {
    const groupKey = `${update.commissionChanged ? update.commission : "keep"}|${
      update.applyResolvedCommission ? "apply" : "keepFee"
    }|${update.mergeBreakdown ? "merge" : "keepBreakdown"}|${
      update.feeBreakdown
        ? serializeTradovateFeeBreakdown(update.feeBreakdown)
        : ""
    }`
    const group = groups.get(groupKey)
    if (group) group.ids.push(update.id)
    else {
      groups.set(groupKey, {
        commission: update.commission,
        commissionChanged: update.commissionChanged,
        applyResolvedCommission: update.applyResolvedCommission,
        mergeBreakdown: update.mergeBreakdown,
        feeBreakdown: update.feeBreakdown,
        ids: [update.id],
      })
    }
  }

  const resolveFromMerged = (
    stored: unknown,
    incoming: TradovateFeeBreakdown | null,
    types: TradovateIncludedFeeTypes | boolean | null,
  ): number | null => {
    const merged = mergeTradovateFeeBreakdowns(
      parseTradovateFeeBreakdown(stored),
      incoming,
    )
    if (types != null) return commissionFromFeeBreakdown(merged, types)
    return resolveCommissionFromBreakdown
      ? resolveCommissionFromBreakdown(merged)
      : null
  }

  const writeChunk = async (
    client: TradovateFeeDbClient,
    group: {
      commission: number
      commissionChanged: boolean
      applyResolvedCommission: boolean
      mergeBreakdown: boolean
      feeBreakdown: TradovateFeeBreakdown | null
    },
    chunk: string[],
  ): Promise<number | null> => {
    let latest: TradovateIncludedFeeTypes | boolean | null = null
    if (connectionId) {
      if (!(await lockTradovateConnection(client, userId, connectionId))) {
        return null
      }
      await lockTradovateConnectionAccounts(client, userId, connectionId)
      latest = readLatestIncludedFeeTypes
        ? await readLatestIncludedFeeTypes(client)
        : null
      if (readLatestIncludedFeeTypes && latest == null) {
        return null
      }
      if (
        !readLatestIncludedFeeTypes &&
        isBackfillStillValid &&
        !(await isBackfillStillValid(client))
      ) {
        return null
      }
    } else if (readLatestIncludedFeeTypes) {
      latest = await readLatestIncludedFeeTypes(client)
    }

    const incomingHasAmounts =
      group.feeBreakdown != null &&
      Object.keys(group.feeBreakdown).length > 0
    // Use the same coverage rule as commissionFromFeeBreakdown, including
    // empty selections which require every known fee line, not just the
    // (vacuous) selected set.
    const incomingCoversLatest =
      latest != null &&
      commissionFromFeeBreakdown(group.feeBreakdown, latest) != null
    const shouldResolve =
      group.applyResolvedCommission ||
      incomingCoversLatest ||
      group.commissionChanged ||
      (incomingHasAmounts && Boolean(readLatestIncludedFeeTypes))
    if (!group.feeBreakdown && !shouldResolve) return 0

    const rows = await client.trade.findMany({
      where: { id: { in: chunk }, userId },
      select: { id: true, commission: true, feeBreakdown: true },
    })
    const mergeIds: string[] = []
    const idsByCommission = new Map<number, string[]>()
    for (const row of rows) {
      const stored = parseTradovateFeeBreakdown(row.feeBreakdown)
      const merged = mergeTradovateFeeBreakdowns(stored, group.feeBreakdown)
      if (
        group.feeBreakdown &&
        !tradovateFeeBreakdownsEqual(stored, merged)
      ) {
        mergeIds.push(row.id)
      }
      if (!shouldResolve) continue
      // A follow-up sync may supply only the missing lines. The incoming
      // payload alone is not authoritative, but the merged breakdown can
      // now cover the latest selection. An empty or unchanged incoming
      // fetch still must not overwrite a manual commission from stored
      // lines alone.
      const storedTotal =
        latest != null ? commissionFromFeeBreakdown(stored, latest) : null
      const storedCoversLatest = storedTotal != null
      const mergedTotal =
        latest != null ? commissionFromFeeBreakdown(merged, latest) : null
      const mergedCoversLatest = mergedTotal != null
      const mergeChangedBreakdown =
        group.feeBreakdown != null &&
        !tradovateFeeBreakdownsEqual(stored, merged)
      // A changed unselected line must not rewrite a manual commission
      // when the stored breakdown already covered the latest selection.
      // If the stored commission still equals the pre-merge selected
      // total and a partial selected-line correction changes that
      // total, write the new total. A manual commission that differs
      // from the old total stays untouched.
      const selectedTotalChangedFromStored =
        incomingHasAmounts &&
        mergeChangedBreakdown &&
        storedCoversLatest &&
        mergedCoversLatest &&
        storedTotal !== mergedTotal &&
        row.commission === storedTotal
      const mayWriteThisRow =
        incomingCoversLatest ||
        (incomingHasAmounts &&
          !storedCoversLatest &&
          mergedCoversLatest &&
          mergeChangedBreakdown) ||
        selectedTotalChangedFromStored ||
        (group.applyResolvedCommission && latest == null)
      if (!mayWriteThisRow) continue
      const resolved =
        latest != null
          ? commissionFromFeeBreakdown(merged, latest)
          : resolveCommissionFromBreakdown
            ? resolveCommissionFromBreakdown(merged)
            : null
      // When the latest preference is known and the merged breakdown
      // does not cover it, keep the stored commission.
      const next =
        resolved != null
          ? resolved
          : latest != null
            ? null
            : group.commissionChanged
              ? group.commission
              : null
      if (next == null || next === row.commission) continue
      const ids = idsByCommission.get(next)
      if (ids) ids.push(row.id)
      else idsByCommission.set(next, [row.id])
    }

    let count = 0
    if (mergeIds.length > 0 && group.feeBreakdown) {
      const idList = Prisma.join(mergeIds.map((id) => Prisma.sql`${id}`))
      const incomingBreakdown = JSON.stringify(group.feeBreakdown)
      const merged = connectionId
        ? await client.$executeRaw`
            UPDATE "Trade" AS t
            SET "feeBreakdown" = COALESCE(t."feeBreakdown", '{}'::jsonb)
              || ${incomingBreakdown}::jsonb
            WHERE t.id IN (${idList})
              AND t."userId" = ${userId}
              AND ${tradovateTradeOwnedByConnectionSql(userId, connectionId)}
          `
        : await client.$executeRaw`
            UPDATE "Trade"
            SET "feeBreakdown" = COALESCE("feeBreakdown", '{}'::jsonb)
              || ${incomingBreakdown}::jsonb
            WHERE id IN (${idList})
              AND "userId" = ${userId}
          `
      count += Number(merged)
    }
    for (const [commission, ids] of idsByCommission) {
      if (connectionId) {
        count += await updateTradovateCommissionsIfOwned(client, {
          userId,
          connectionId,
          ids,
          commission,
        })
      } else {
        const result = await client.trade.updateMany({
          where: {
            id: { in: ids },
            userId,
            commission: { not: commission },
          },
          data: { commission },
        })
        count += result.count
      }
    }
    return count
  }

  const chunkSize = 100
  let updated = 0
  try {
    for (const group of groups.values()) {
      for (let offset = 0; offset < group.ids.length; offset += chunkSize) {
        const chunk = group.ids.slice(offset, offset + chunkSize)
        const wrote = connectionId
          ? await prisma.$transaction(async (tx) =>
              writeChunk(tx as unknown as TradovateFeeDbClient, group, chunk),
            )
          : await (async () => {
              if (isBackfillStillValid && !(await isBackfillStillValid())) {
                return null
              }
              return writeChunk(
                prisma as unknown as TradovateFeeDbClient,
                group,
                chunk,
              )
            })()
        if (wrote == null) return updated
        updated += wrote
      }
    }
  } catch (error) {
    throw new CommissionBackfillPartialError(updated, error)
  }
  console.log(
    `[saveTrades] Updated commission/fee breakdown on ${updated} existing ${TRADOVATE_TRADE_TAG} trade(s)`,
  )
  return updated
}


async function assignExistingTradovateIds(
  userId: string,
  trades: Trade[],
): Promise<Trade[]> {
  const tradovateTrades = trades.filter(isTradovatePersistedTrade)
  if (tradovateTrades.length === 0) return trades

  const fillCandidates = [
    ...new Set(
      tradovateTrades.flatMap((trade) => [
        ...tradovateFillIdLookupValues(trade.entryId),
        ...tradovateFillIdLookupValues(trade.closeId),
      ]),
    ),
  ]
  if (fillCandidates.length === 0) return trades

  const existing = await prisma.trade.findMany({
    where: {
      userId,
      OR: [
        { entryId: { in: fillCandidates } },
        { closeId: { in: fillCandidates } },
      ],
    },
    select: { id: true, accountNumber: true, entryId: true, closeId: true },
  })
  if (existing.length === 0) return trades

  return trades.map((trade) => {
    if (!isTradovatePersistedTrade(trade)) return trade
    const existingId = resolveTradovatePersistedId(trade, existing)
    return existingId ? { ...trade, id: existingId } : trade
  })
}

async function loadConfirmedDistinctMarkers(
  userId: string,
  trades: Array<{ entryId?: string | null; closeId?: string | null }>,
): Promise<Map<string, ReadonlySet<string>>> {
  const manualIds = new Set<string>()
  for (const trade of trades) {
    for (const raw of [trade.entryId, trade.closeId]) {
      const id = canonicalRithmicFillId(raw)
      if (id?.startsWith("manual-")) manualIds.add(id)
    }
  }
  if (manualIds.size === 0) return new Map()
  const rows = await prisma.rithmicProtocolFill.findMany({
    where: {
      userId,
      fillId: { in: [...manualIds] },
      source: "manual",
    },
    select: {
      fillId: true,
      confirmedDistinctFillId: true,
      confirmedDistinctFillIds: true,
    },
  })
  const markers = new Map<string, ReadonlySet<string>>()
  for (const row of rows) {
    const manualId = canonicalRithmicFillId(row.fillId)
    const plantIds = listConfirmedDistinctFillIds(row)
    if (manualId && plantIds.length > 0) markers.set(manualId, new Set(plantIds))
  }
  return markers
}

function isRithmicProtocolPersistedTrade(trade: {
  tags?: string[] | null
}): boolean {
  return trade.tags?.includes(RITHMIC_PROTOCOL_TRADE_TAG) === true
}

/**
 * #536 started persisting bare history fill ids. Rows stored earlier with
 * Replay `basketId_fillId` hashed to a different UUID. Reuse that UUID so
 * `skipDuplicates` does not insert a second round-trip.
 */
async function assignExistingRithmicProtocolIds(
  userId: string,
  trades: Trade[],
): Promise<Trade[]> {
  const protocolTrades = trades.filter(isRithmicProtocolPersistedTrade)
  if (protocolTrades.length === 0) return trades

  const accountNumbers = [
    ...new Set(
      protocolTrades
        .map((trade) => trade.accountNumber)
        .filter((accountNumber): accountNumber is string => Boolean(accountNumber)),
    ),
  ]
  if (accountNumbers.length === 0) return trades

  const existing = await prisma.trade.findMany({
    where: {
      userId,
      accountNumber: { in: accountNumbers },
      tags: { has: RITHMIC_PROTOCOL_TRADE_TAG },
    },
    select: {
      id: true,
      accountNumber: true,
      instrument: true,
      entryDate: true,
      closeDate: true,
      entryId: true,
      closeId: true,
      side: true,
      quantity: true,
      entryPrice: true,
      closePrice: true,
    },
  })
  if (existing.length === 0) return trades

  const distinctPlantIdByManualFillId = await loadConfirmedDistinctMarkers(
    userId,
    [...trades, ...existing],
  )
  const context = {
    derivedBatch: trades,
    distinctPlantIdByManualFillId,
  }
  const claimed = new Set<string>()
  const directId = new Map<Trade, string>()
  for (const trade of trades) {
    if (!isRithmicProtocolPersistedTrade(trade)) continue
    const id = resolveRithmicProtocolPersistedId(trade, existing)
    if (!id || claimed.has(id)) continue
    claimed.add(id)
    directId.set(trade, id)
  }
  const assigned = trades.map((trade) => {
    if (!isRithmicProtocolPersistedTrade(trade)) return trade
    const direct = directId.get(trade)
    if (direct) return { ...trade, id: direct }
    const pool = existing.filter((row) => !claimed.has(row.id))
    const replaced = pool.find((row) =>
      manualTradeReplacedByPlantTrade(row, trade, context),
    )
    if (!replaced) return trade
    claimed.add(replaced.id)
    return { ...trade, id: replaced.id }
  })

  // Stored rows can pair the same contracts differently (rebuilt from a
  // broker export, or saved before split order pieces were merged). Skip a
  // trade whose entry and exit contracts are already stored so the sync does
  // not insert a second copy next to them.
  const { skipped } = filterRithmicProtocolTradesCoveredByStoredRows(
    assigned.filter(isRithmicProtocolPersistedTrade),
    existing,
  )
  if (skipped.length === 0) return assigned
  console.log(
    `[saveTrades] Skipped ${skipped.length} ${RITHMIC_PROTOCOL_TRADE_TAG} trade(s) already covered by stored rows`,
  )
  const skippedSet = new Set(skipped)
  return assigned.filter((trade) => !skippedSet.has(trade))
}

export async function saveTradesCore(
  data: Trade[],
  options: {
    userId: string
    connectionId?: string | null
    /** When false, do not move an account already attached to another connection. */
    reassignAccountConnection?: boolean
    /**
     * When true, update commission on existing Tradovate fill-pair rows
     * that this save already resolved (sync / fee-settings resync). Off
     * for CSV and API imports so a file without fees cannot zero them.
     * When `backfillCommissionKeys` is set (including an empty set), only
     * those fill-pair keys are eligible — used so a missing broker fee
     * record cannot overwrite a stored commission with 0.
     */
    backfillCommissions?: boolean
    backfillCommissionKeys?: ReadonlySet<string>
    /** Return false to skip commission writes if the preference changed mid-save. */
    isBackfillStillValid?: (client?: TradovateFeeDbClient) => Promise<boolean>
    /**
     * Re-apply the latest fee preference to in-memory Tradovate trades
     * immediately before insert, using each trade's stored fee breakdown.
     * When a client is passed, it is the locked transaction client.
     */
    applyLatestFeePreference?: (
      trades: Trade[],
      client?: TradovateFeeDbClient,
    ) => Promise<Trade[]>
    /** Latest selected total from a (possibly merged) breakdown, or null if incomplete. */
    resolveCommissionFromBreakdown?: (
      breakdown: unknown,
    ) => number | null
    /** Current included fee types for this connection, read through the given client. */
    readLatestIncludedFeeTypes?: (
      client?: TradovateFeeDbClient,
    ) => Promise<TradovateIncludedFeeTypes | boolean | null>
  },
): Promise<TradeSaveResult> {
  const { userId } = options

  if (!Array.isArray(data) || data.length === 0) {
    return {
      error: "INVALID_DATA",
      numberOfTradesAdded: 0,
      details: "No trades provided",
    }
  }

  // Every importer, broker sync, and API route lands here, so this is the one
  // place that guarantees the stored date shape. Reject the batch rather than
  // store a value `/api/v1/trades` and the calendar would mis-sort.
  const dateCheck = normalizeTradeDates(data)
  if (!dateCheck.ok) {
    return {
      error: "INVALID_DATA",
      numberOfTradesAdded: 0,
      details: {
        message:
          "entryDate and closeDate must be ISO 8601 dates (e.g. 2025-01-06T14:30:00Z)",
        invalidDates: dateCheck.issues.slice(0, 20),
      },
    }
  }
  const normalizedDates = dateCheck.trades

  // Declared outside the try so a throw after createMany (commission backfill,
  // cache tags, analytics) still reports the rows that already committed and
  // clears the user cache.
  let committed = 0
  try {
    const hadExistingTrades = Boolean(
      await prisma.trade.findFirst({
        where: { userId },
        select: { id: true },
      }),
    )

    const accountNumbers = data
      .map((trade) => trade.accountNumber)
      .filter((n): n is string => Boolean(n))

    const { upsertAccountsForNumbers } = await import("@/server/connections")
    let accountIdByNumber = new Map<string, string>()
    if (options.connectionId && options.backfillCommissions) {
      await attachAndRecomputeMovedTradovateCommissions({
        userId,
        accountNumbers,
        connectionId: options.connectionId,
        attach: async (attachedNumbers, client) => {
          accountIdByNumber = await upsertAccountsForNumbers(
            userId,
            accountNumbers,
            options.connectionId,
            {
              reassignConnection: options.reassignAccountConnection,
              attachedNumbers,
              client,
            },
          )
        },
      })
    } else {
      accountIdByNumber = await upsertAccountsForNumbers(
        userId,
        accountNumbers,
        options.connectionId,
        { reassignConnection: options.reassignAccountConnection },
      )
    }

    const preparedTrades = data.map((trade, index) => {
      const accountId =
        trade.accountId ||
        (trade.accountNumber
          ? accountIdByNumber.get(trade.accountNumber)
          : undefined) ||
        null

      return {
        ...trade,
        // Hash the dates exactly as the importer produced them so rows saved
        // before normalization keep deduping on re-import; store canonical.
        id: generatePersistedTradeUUID({ ...trade, userId }),
        entryDate: normalizedDates[index].entryDate,
        closeDate: normalizedDates[index].closeDate,
        userId,
        accountId,
      } as Trade
    })

    const tradovateAssignedTrades = await assignExistingTradovateIds(
      userId,
      preparedTrades,
    )
    let userAssignedTrades = await assignExistingRithmicProtocolIds(
      userId,
      tradovateAssignedTrades,
    )
    // When a connection-scoped insert will re-apply the latest preference
    // under the account lock, skip this unlocked pass. An intermediate
    // preference change here would mutate commissions that a later locked
    // chunk could keep after the preference reverts to the planned types.
    if (options.applyLatestFeePreference && !options.connectionId) {
      userAssignedTrades = await options.applyLatestFeePreference(
        userAssignedTrades,
      )
    }

    // Ids are deterministic and skipDuplicates is ON CONFLICT DO NOTHING, so
    // each chunk is safe to retry. A single statement needs no interactive
    // transaction. Larger imports commit per chunk: one 120s transaction would
    // fail the whole import on timeout and hold row locks for the duration.
    // A later chunk can fail after earlier chunks are committed. That count
    // has to come back so the cache is dropped and the UI shows the rows.
    // Acquire Account FOR KEY SHARE locks in the same C-collation number
    // order as relink FOR UPDATE locks, so a multi-account insert cannot
    // deadlock with a concurrent attach.
    userAssignedTrades = [...userAssignedTrades].sort((left, right) =>
      compareAccountNumbersForLock(
        left.accountNumber ?? "",
        right.accountNumber ?? "",
      ) || compareAccountNumbersForLock(left.id, right.id),
    )
    const allowFeeBreakdown = Boolean(options.backfillCommissions)
    const toInsertData = (trades: Trade[]) =>
      trades.map((trade) => ({
        ...trade,
        comment: encryptJournalField(trade.comment),
        // CSV/API imports must not persist a client-supplied breakdown.
        feeBreakdown: allowFeeBreakdown
          ? parseTradovateFeeBreakdown(trade.feeBreakdown) ?? Prisma.DbNull
          : Prisma.DbNull,
      }))
    const tradesById = new Map(
      userAssignedTrades.map((trade) => [trade.id, trade]),
    )
    const insertChunk = async (trades: Trade[]) => {
      if (options.connectionId && options.applyLatestFeePreference) {
        return prisma.$transaction(async (tx) => {
          if (!(await lockTradovateConnection(tx, userId, options.connectionId!))) {
            return { count: 0 }
          }
          await lockTradovateConnectionAccounts(tx, userId, options.connectionId!)
          const latestTrades = await options.applyLatestFeePreference!(
            trades,
            tx as unknown as TradovateFeeDbClient,
          )
          const liveAccounts = await tx.account.findMany({
            where: { userId, connectionId: options.connectionId },
            select: { id: true, number: true },
          })
          const ownedIds = new Set(liveAccounts.map((account) => account.id))
          const ownedNumbers = new Set(
            liveAccounts.map((account) => account.number),
          )
          const insertable = latestTrades
            .filter((trade) =>
              trade.accountId
                ? ownedIds.has(trade.accountId)
                : Boolean(trade.accountNumber) &&
                  ownedNumbers.has(trade.accountNumber),
            )
            .sort((left, right) =>
              compareAccountNumbersForLock(
                left.accountNumber ?? "",
                right.accountNumber ?? "",
              ) || compareAccountNumbersForLock(left.id, right.id),
            )
          for (const trade of insertable) tradesById.set(trade.id, trade)
          return tx.trade.createMany({
            data: toInsertData(insertable),
            skipDuplicates: true,
          })
        })
      }
      // Lock accounts first so a CSV or API insert cannot take the trade
      // unique index and then wait on the account FK while a live sync
      // holds the account and waits on the same trade id.
      return prisma.$transaction(async (tx) => {
        await lockUserAccountsByNumbers(
          tx,
          userId,
          trades.map((trade) => trade.accountNumber ?? ""),
        )
        return tx.trade.createMany({
          data: toInsertData(trades),
          skipDuplicates: true,
        })
      })
    }
    const result =
      userAssignedTrades.length <= TRADE_CREATE_MANY_CHUNK_SIZE
        ? await insertChunk(userAssignedTrades)
        : await createManyTradesInChunks(async (chunk) => {
            try {
              const chunkResult = await insertChunk(chunk.data as Trade[])
              committed += chunkResult.count
              return chunkResult
            } catch (error) {
              throw new TradeInsertPartialError(committed, error)
            }
          }, { data: userAssignedTrades, skipDuplicates: true })
    committed = result.count
    userAssignedTrades = userAssignedTrades.map(
      (trade) => tradesById.get(trade.id) ?? trade,
    )

    let commissionsUpdated = await backfillRithmicProtocolCommissions(
      userId,
      userAssignedTrades,
    )
    if (options.backfillCommissions) {
      commissionsUpdated += await backfillTradovateCommissions(
        userId,
        userAssignedTrades,
        options.backfillCommissionKeys,
        options.isBackfillStillValid,
        options.resolveCommissionFromBreakdown,
        options.connectionId,
        options.readLatestIncludedFeeTypes,
      )
    }

    if (isDuplicateTradesOnlySave(result.count, commissionsUpdated)) {
      const tradeIds = userAssignedTrades.map((trade) => trade.id)
      const existingTrades = await prisma.trade.findMany({
        where: { id: { in: tradeIds } },
        select: {
          id: true,
          entryDate: true,
          instrument: true,
        },
      })

      if (existingTrades.length > 0) {
        return {
          error: "DUPLICATE_TRADES",
          numberOfTradesAdded: 0,
          details: existingTrades,
        }
      }
    }

    await invalidateTradeCaches(userId)

    if (result.count > 0) {
      const sources = Array.from(
        new Set(userAssignedTrades.flatMap((trade) => trade.tags ?? [])),
      )

      await capturePostHogEvent({
        distinctId: userId,
        event: "trades_imported",
        properties: {
          imported_trade_count: result.count,
          attempted_trade_count: data.length,
          import_sources: sources.join(","),
          is_first_import: !hadExistingTrades,
        },
      })

      if (!hadExistingTrades) {
        await capturePostHogEvent({
          distinctId: userId,
          event: "first_trade_imported",
          properties: {
            imported_trade_count: result.count,
            import_sources: sources.join(","),
          },
        })
      }
    }

    return {
      error:
        result.count === 0 && commissionsUpdated === 0
          ? "NO_TRADES_ADDED"
          : false,
      numberOfTradesAdded: result.count,
      trades: result.count > 0 ? userAssignedTrades : undefined,
    }
  } catch (error) {
    const inserted =
      error instanceof TradeInsertPartialError ? error.committed : committed
    const commissionsCommitted =
      error instanceof CommissionBackfillPartialError ? error.updated : 0
    console.error("[saveTradesCore] Database error:", error)
    if (inserted > 0 || commissionsCommitted > 0) {
      try {
        await invalidateTradeCaches(userId)
      } catch (cacheError) {
        console.error("[saveTradesCore] Cache invalidation after partial insert failed:", cacheError)
      }
    }
    return {
      error: "DATABASE_ERROR",
      numberOfTradesAdded: inserted,
      details: error instanceof Error ? error.message : String(error),
    }
  }
}

class TradeInsertPartialError extends Error {
  readonly committed: number

  constructor(committed: number, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause))
    this.name = "TradeInsertPartialError"
    this.committed = committed
  }
}

/** Normalize API trade input into a Trade-shaped object ready for saveTradesCore. */
export function normalizeTradeInput(
  input: Record<string, unknown>,
  userId: string,
): Trade {
  const entryDate =
    typeof input.entryDate === "string"
      ? formatTimestamp(input.entryDate)
      : new Date().toISOString()
  const closeDate =
    typeof input.closeDate === "string"
      ? formatTimestamp(input.closeDate)
      : new Date().toISOString()

  return {
    id: "",
    accountNumber: String(input.accountNumber ?? ""),
    accountId: null,
    quantity: Number(input.quantity ?? 0),
    entryId: input.entryId != null ? String(input.entryId) : "",
    closeId: input.closeId != null ? String(input.closeId) : "",
    instrument: String(input.instrument ?? ""),
    entryPrice: String(input.entryPrice ?? "0"),
    closePrice: String(input.closePrice ?? "0"),
    entryDate,
    closeDate,
    pnl: Number(input.pnl ?? 0),
    timeInPosition: Number(input.timeInPosition ?? 0),
    userId,
    side: input.side != null ? String(input.side) : "",
    commission: Number(input.commission ?? 0),
    feeBreakdown: null,
    createdAt: new Date(),
    comment: input.comment != null ? String(input.comment) : null,
    tags: Array.isArray(input.tags)
      ? input.tags.map(String)
      : [],
    imageBase64: null,
    videoUrl: null,
    imageBase64Second: null,
    groupId: "",
    images: [],
  } as Trade
}
