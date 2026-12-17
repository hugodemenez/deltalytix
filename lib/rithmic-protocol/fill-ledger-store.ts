import { randomUUID } from 'node:crypto'
import { prisma, prismaBase } from '@/lib/prisma'
import { RITHMIC_PROTOCOL_TRADE_TAG } from '@/lib/trade-id-utils'
import type { RithmicProtocolFill } from './types'
import { canonicalRithmicFillId, fillIdentityKey } from './dedupe-fills'
import { compareAccountNumbersForLock } from '@/lib/account-lock-order'
import {
  type AnnotatedProtocolTrade,
  type DistinctPlantIdByManualFillId,
  countDistinctManualTradesKept,
  countRetiredManualTradesKept,
  partitionIncomingFills,
  phantomProtocolTradeIds,
} from './fill-ledger'

const UPSERT_CHUNK = 100

type FillRow = {
  accountNumber: string
  accountId: string | null
  identityKey: string
  fillId: string
  rawFillId: string | null
  symbol: string
  exchange: string | null
  transactionType: string
  fillPrice: number
  fillSize: number
  fillDate: string | null
  fillTime: string | null
  basketId: string | null
  sequenceNumber: string | null
  ssboe: number | null
  usecs: number | null
  source: string
  confirmedDistinctFillId?: string | null
  confirmedDistinctFillIds?: string[]
}

/** Persist and reload `manual` as itself. Anything else unknown stays history. */
export function normalizePersistedFillSource(
  value: string | null | undefined,
): NonNullable<RithmicProtocolFill['source']> {
  if (value === 'replay' || value === 'manual' || value === 'manual-retired') return value
  return 'history'
}

function sourceOf(
  value: string | null | undefined,
): NonNullable<RithmicProtocolFill['source']> {
  return normalizePersistedFillSource(value)
}

export function rowToFill(row: FillRow): RithmicProtocolFill {
  return {
    accountId: row.accountNumber,
    symbol: row.symbol,
    exchange: row.exchange ?? undefined,
    transactionType: row.transactionType,
    fillPrice: row.fillPrice,
    fillSize: row.fillSize,
    fillId: row.fillId || undefined,
    fillDate: row.fillDate ?? undefined,
    fillTime: row.fillTime ?? undefined,
    basketId: row.basketId ?? undefined,
    sequenceNumber: row.sequenceNumber ?? undefined,
    ssboe: row.ssboe ?? undefined,
    usecs: row.usecs ?? undefined,
    source: sourceOf(row.source),
    confirmedDistinctFillId: row.confirmedDistinctFillId || undefined,
    confirmedDistinctFillIds: row.confirmedDistinctFillIds?.filter(
      (id): id is string => Boolean(id),
    ),
  }
}

function fillToRow(
  fill: RithmicProtocolFill,
  params: {
    userId: string
    accountIdByNumber: Map<string, string>
    connectionId?: string | null
  },
): FillRow & {
  id: string
  userId: string
  connectionId: string | null
  createdAt: Date
  updatedAt: Date
} {
  const canonicalId = canonicalRithmicFillId(fill.fillId) ?? ''
  const rawFillId =
    fill.fillId && canonicalId && fill.fillId !== canonicalId ? fill.fillId : null
  const now = new Date()
  return {
    id: randomUUID(),
    userId: params.userId,
    accountNumber: fill.accountId,
    accountId: params.accountIdByNumber.get(fill.accountId) ?? null,
    identityKey: fillIdentityKey(fill),
    fillId: canonicalId,
    rawFillId,
    symbol: fill.symbol,
    exchange: fill.exchange ?? null,
    transactionType: fill.transactionType,
    fillPrice: fill.fillPrice,
    fillSize: fill.fillSize,
    fillDate: fill.fillDate ?? null,
    fillTime: fill.fillTime ?? null,
    basketId: fill.basketId ?? null,
    sequenceNumber: fill.sequenceNumber ?? null,
    ssboe: typeof fill.ssboe === 'number' ? fill.ssboe : null,
    usecs: typeof fill.usecs === 'number' ? fill.usecs : null,
    source: sourceOf(fill.source),
    connectionId: params.connectionId ?? null,
    createdAt: now,
    updatedAt: now,
  }
}

type ProtocolStore = {
  rithmicProtocolFill: {
    findMany: typeof prisma.rithmicProtocolFill.findMany
    createMany: typeof prisma.rithmicProtocolFill.createMany
    updateMany: typeof prisma.rithmicProtocolFill.updateMany
  }
  trade: {
    findMany: typeof prisma.trade.findMany
    deleteMany: typeof prisma.trade.deleteMany
  }
}

export async function loadRithmicProtocolFills(params: {
  userId: string
  accountNumbers: string[]
  db?: ProtocolStore
}): Promise<RithmicProtocolFill[]> {
  if (params.accountNumbers.length === 0) return []
  const db = params.db ?? prisma
  const rows = await db.rithmicProtocolFill.findMany({
    where: {
      userId: params.userId,
      accountNumber: { in: params.accountNumbers },
    },
  })
  return rows.map(rowToFill)
}

export async function upsertRithmicProtocolFills(params: {
  userId: string
  fills: RithmicProtocolFill[]
  stored: RithmicProtocolFill[]
  accountIdByNumber: Map<string, string>
  connectionId?: string | null
  db?: ProtocolStore
}): Promise<{ inserted: number; updated: number; skipped: number }> {
  const { inserts, updates, skipped } = partitionIncomingFills(
    params.fills,
    params.stored,
  )
  const db = params.db ?? prisma
  const toRow = (fill: RithmicProtocolFill) =>
    fillToRow(fill, {
      userId: params.userId,
      accountIdByNumber: params.accountIdByNumber,
      connectionId: params.connectionId,
    })

  const byAccountNumber = (left: RithmicProtocolFill, right: RithmicProtocolFill) =>
    compareAccountNumbersForLock(left.accountId, right.accountId)
  const orderedInserts = [...inserts].sort(byAccountNumber)
  const orderedUpdates = [...updates].sort(byAccountNumber)

  for (let offset = 0; offset < orderedInserts.length; offset += UPSERT_CHUNK) {
    const chunk = orderedInserts.slice(offset, offset + UPSERT_CHUNK).map(toRow)
    await db.rithmicProtocolFill.createMany({
      data: chunk,
      skipDuplicates: true,
    })
  }

  const applyUpdates = async (store: ProtocolStore, chunk: RithmicProtocolFill[]) => {
    for (const fill of chunk) {
      const row = toRow(fill)
      await store.rithmicProtocolFill.updateMany({
        where: {
          userId: params.userId,
          identityKey: row.identityKey,
        },
        data: {
          fillId: row.fillId,
          rawFillId: row.rawFillId,
          symbol: row.symbol,
          exchange: row.exchange,
          transactionType: row.transactionType,
          fillPrice: row.fillPrice,
          fillSize: row.fillSize,
          fillDate: row.fillDate,
          fillTime: row.fillTime,
          basketId: row.basketId,
          sequenceNumber: row.sequenceNumber,
          ssboe: row.ssboe,
          usecs: row.usecs,
          source: row.source,
          accountId: row.accountId,
          connectionId: row.connectionId,
          updatedAt: row.updatedAt,
        },
      })
    }
  }

  for (let offset = 0; offset < orderedUpdates.length; offset += UPSERT_CHUNK) {
    const chunk = orderedUpdates.slice(offset, offset + UPSERT_CHUNK)
    if (params.db) {
      await applyUpdates(db, chunk)
    } else {
      await prisma.$transaction(
        async (tx) => {
          await applyUpdates(tx as unknown as ProtocolStore, chunk)
        },
        { timeout: 60_000, maxWait: 15_000 },
      )
    }
  }

  return { inserted: inserts.length, updated: updates.length, skipped }
}

export async function deleteUnannotatedPhantomProtocolTrades(params: {
  userId: string
  accountNumbers: string[]
  derivedTrades: Array<{
    id: string
    accountNumber?: string | null
    instrument?: string | null
    entryDate?: string | null
    closeDate?: string | null
    entryId?: string | null
    closeId?: string | null
  }>
  ledgerFillIds: Set<string>
  /** `manual-retired` fill ids still present on the ledger. Annotated trades that use them are counted, not deleted. */
  retiredFillIds?: Set<string>
  /** Manual fill id → plant fill ids confirmed as different executions. */
  distinctPlantIdByManualFillId?: DistinctPlantIdByManualFillId
  /** Accounts whose symbol was skipped as a manual near-miss. Do not reap those trades. */
  retainAccountNumbers?: string[]
  db?: ProtocolStore
}): Promise<{
  removed: number
  retiredManualTradesKept: number
  distinctManualTradesKept: number
}> {
  if (params.accountNumbers.length === 0) {
    return { removed: 0, retiredManualTradesKept: 0, distinctManualTradesKept: 0 }
  }
  const db = params.db ?? prismaBase
  const existing = (await db.trade.findMany({
    where: {
      userId: params.userId,
      accountNumber: { in: params.accountNumbers },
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
      comment: true,
      tags: true,
      imageBase64: true,
      imageBase64Second: true,
      videoUrl: true,
      images: true,
      groupId: true,
    },
  })) as AnnotatedProtocolTrade[]

  const classification = {
    derived: params.derivedTrades,
    ledgerFillIds: params.ledgerFillIds,
    distinctPlantIdByManualFillId: params.distinctPlantIdByManualFillId,
  }
  const retiredManualTradesKept = countRetiredManualTradesKept({
    existing,
    ...classification,
    retiredFillIds: params.retiredFillIds ?? new Set(),
  })
  const distinctManualTradesKept = countDistinctManualTradesKept({
    existing,
    ...classification,
  })
  const retainedAccounts = new Set(params.retainAccountNumbers ?? [])
  const ids = phantomProtocolTradeIds({
    existing: existing.filter((row) => !retainedAccounts.has(row.accountNumber ?? '')),
    ...classification,
  })
  if (ids.length === 0) {
    return { removed: 0, retiredManualTradesKept, distinctManualTradesKept }
  }

  const result = await db.trade.deleteMany({
      where: {
        userId: params.userId,
        id: { in: ids },
        tags: { has: RITHMIC_PROTOCOL_TRADE_TAG },
      },
    })
  return { removed: result.count, retiredManualTradesKept, distinctManualTradesKept }
}
