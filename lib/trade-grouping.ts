import { canonicalRithmicFillId } from "@/lib/rithmic-protocol/dedupe-fills"
import {
  DEFAULT_TRADE_GROUPING_CONFIG,
  normalizeTradeGroupingConfig,
  type TradeGroupingConfig,
} from "@/types/trade-grouping"

export interface GroupableTrade {
  id?: string
  accountNumber: string
  instrument: string
  side?: string | null
  quantity: number
  pnl: number
  commission?: number | null
  entryDate: string
  closeDate?: string | null
  timeInPosition?: number | null
  entryPrice?: string | null
  closePrice?: string | null
  entryId?: string | null
  closeId?: string | null
  groupId?: string | null
  tags?: string[]
}

interface IndexedTrade<T extends GroupableTrade> {
  trade: T
  index: number
  entryMs: number | null
  closeMs: number | null
  pairKey: string | null
}

function parseTimestampMs(value: string | null | undefined): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  if (!Number.isNaN(ms)) return ms
  const normalized = value.trim().replace(" ", "T")
  const retry = Date.parse(normalized)
  return Number.isNaN(retry) ? null : retry
}

function normalizeSide(side: string | null | undefined): "long" | "short" | "" {
  const s = String(side ?? "").trim().toLowerCase()
  if (s === "long" || s === "buy" || s === "b") return "long"
  if (s === "short" || s === "sell" || s === "s") return "short"
  return ""
}

function partitionKey(trade: GroupableTrade): string {
  const account = (trade.accountNumber ?? "").trim()
  const instrument = (trade.instrument ?? "").trim().toUpperCase()
  const side = normalizeSide(trade.side)
  return `${account}|${instrument}|${side}`
}

function canonicalPairKey(trade: GroupableTrade): string | null {
  const entryId = canonicalRithmicFillId(trade.entryId)
  const closeId = canonicalRithmicFillId(trade.closeId)
  if (!entryId || !closeId) return null
  return `${entryId}|${closeId}`
}

function weightedAveragePrice(
  items: GroupableTrade[],
  field: "entryPrice" | "closePrice",
  fallback: string | null | undefined,
): string | null | undefined {
  const values = items.map((t) => t[field])
  const nonEmpty = values.filter((v): v is string => typeof v === "string" && v.trim() !== "")
  if (nonEmpty.length === 0) return fallback
  if (nonEmpty.every((v) => v === nonEmpty[0])) return nonEmpty[0]

  let weightedSum = 0
  let totalWeight = 0
  for (const item of items) {
    const raw = item[field]
    if (typeof raw !== "string" || raw.trim() === "") continue
    const price = Number(raw)
    if (!Number.isFinite(price)) return fallback
    const weight = item.quantity > 0 ? item.quantity : 1
    weightedSum += price * weight
    totalWeight += weight
  }
  if (totalWeight <= 0) return fallback
  return String(Number((weightedSum / totalWeight).toFixed(6)))
}

function unionTags(items: GroupableTrade[]): string[] | undefined {
  let hasTagsField = false
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of items) {
    if (Array.isArray(item.tags)) {
      hasTagsField = true
      for (const tag of item.tags) {
        if (!seen.has(tag)) {
          seen.add(tag)
          result.push(tag)
        }
      }
    }
  }
  return hasTagsField ? result : undefined
}

function mergeCluster<T extends GroupableTrade>(cluster: IndexedTrade<T>[]): {
  trade: T
  orderIndex: number
} {
  const orderIndex = Math.min(...cluster.map((c) => c.index))
  if (cluster.length === 1) {
    return { trade: cluster[0].trade, orderIndex }
  }

  const sorted = [...cluster].sort((a, b) => {
    const aEntry = a.entryMs ?? Number.POSITIVE_INFINITY
    const bEntry = b.entryMs ?? Number.POSITIVE_INFINITY
    if (aEntry !== bEntry) return aEntry - bEntry
    const aClose = a.closeMs ?? Number.POSITIVE_INFINITY
    const bClose = b.closeMs ?? Number.POSITIVE_INFINITY
    if (aClose !== bClose) return aClose - bClose
    return a.index - b.index
  })

  const trades = sorted.map((s) => s.trade)
  const first = trades[0]

  let pnl = 0
  let commission = 0
  let quantity = 0
  let maxDuration = 0

  let earliestEntry: { ms: number; raw: string } | null = null
  let latestClose: { ms: number; raw: string } | null = null

  for (const item of sorted) {
    pnl += Number(item.trade.pnl || 0)
    commission += Number(item.trade.commission || 0)
    quantity += Number(item.trade.quantity || 0)
    const dur = Number(item.trade.timeInPosition || 0)
    if (dur > maxDuration) maxDuration = dur

    if (item.entryMs !== null) {
      if (!earliestEntry || item.entryMs < earliestEntry.ms) {
        earliestEntry = { ms: item.entryMs, raw: item.trade.entryDate }
      }
    }
    if (item.closeMs !== null && item.trade.closeDate) {
      if (!latestClose || item.closeMs > latestClose.ms) {
        latestClose = { ms: item.closeMs, raw: item.trade.closeDate }
      }
    }
  }

  const entryDate = earliestEntry ? earliestEntry.raw : first.entryDate
  const closeDate = latestClose
    ? latestClose.raw
    : trades[trades.length - 1].closeDate

  let timeInPosition = maxDuration
  if (earliestEntry && latestClose && latestClose.ms > earliestEntry.ms) {
    timeInPosition = Math.max(
      0,
      Math.round((latestClose.ms - earliestEntry.ms) / 1000),
    )
  }

  const merged: T = {
    ...first,
    pnl,
    commission,
    quantity,
    entryDate,
    closeDate,
    timeInPosition,
  }

  if ("entryPrice" in first) {
    merged.entryPrice = weightedAveragePrice(
      trades,
      "entryPrice",
      first.entryPrice,
    )
  }
  if ("closePrice" in first) {
    merged.closePrice = weightedAveragePrice(
      trades,
      "closePrice",
      trades[trades.length - 1].closePrice,
    )
  }

  const tags = unionTags(trades)
  if (tags !== undefined) {
    merged.tags = tags
  }

  return { trade: merged, orderIndex }
}

interface SameOrderCluster<T extends GroupableTrade> {
  items: IndexedTrade<T>[]
  minEntryMs: number | null
  maxEntryMs: number | null
  minCloseMs: number | null
  maxCloseMs: number | null
  pairKeys: Set<string>
}

function addItemToSameOrderCluster<T extends GroupableTrade>(
  cluster: SameOrderCluster<T>,
  item: IndexedTrade<T>,
): void {
  cluster.items.push(item)
  if (item.entryMs !== null) {
    cluster.minEntryMs =
      cluster.minEntryMs === null
        ? item.entryMs
        : Math.min(cluster.minEntryMs, item.entryMs)
    cluster.maxEntryMs =
      cluster.maxEntryMs === null
        ? item.entryMs
        : Math.max(cluster.maxEntryMs, item.entryMs)
  }
  if (item.closeMs !== null) {
    cluster.minCloseMs =
      cluster.minCloseMs === null
        ? item.closeMs
        : Math.min(cluster.minCloseMs, item.closeMs)
    cluster.maxCloseMs =
      cluster.maxCloseMs === null
        ? item.closeMs
        : Math.max(cluster.maxCloseMs, item.closeMs)
  }
  if (item.pairKey) {
    cluster.pairKeys.add(item.pairKey)
  }
}

function mergeSameOrderClusters<T extends GroupableTrade>(
  target: SameOrderCluster<T>,
  source: SameOrderCluster<T>,
): void {
  for (const item of source.items) {
    addItemToSameOrderCluster(target, item)
  }
}

function groupPartitionSameOrder<T extends GroupableTrade>(
  items: IndexedTrade<T>[],
  windowMs: number,
): IndexedTrade<T>[][] {
  const sorted = [...items].sort((a, b) => {
    const aEntry = a.entryMs ?? Number.POSITIVE_INFINITY
    const bEntry = b.entryMs ?? Number.POSITIVE_INFINITY
    if (aEntry !== bEntry) return aEntry - bEntry
    const aClose = a.closeMs ?? Number.POSITIVE_INFINITY
    const bClose = b.closeMs ?? Number.POSITIVE_INFINITY
    if (aClose !== bClose) return aClose - bClose
    return a.index - b.index
  })

  const clusters: SameOrderCluster<T>[] = []
  const activeWindowClusters: SameOrderCluster<T>[] = []
  const pairKeyToCluster = new Map<string, SameOrderCluster<T>>()

  for (const item of sorted) {
    // Expire clusters whose latest entry is beyond the sliding window
    if (item.entryMs !== null) {
      let write = 0
      for (let i = 0; i < activeWindowClusters.length; i++) {
        const c = activeWindowClusters[i]
        if (c.maxEntryMs !== null && item.entryMs - c.maxEntryMs <= windowMs) {
          activeWindowClusters[write++] = c
        }
      }
      activeWindowClusters.length = write
    }

    const matches = new Set<SameOrderCluster<T>>()

    if (item.pairKey) {
      const byPair = pairKeyToCluster.get(item.pairKey)
      if (byPair) matches.add(byPair)
    }

    if (item.entryMs !== null && item.closeMs !== null) {
      for (const c of activeWindowClusters) {
        if (
          c.maxEntryMs !== null &&
          c.minCloseMs !== null &&
          c.maxCloseMs !== null &&
          item.entryMs - c.maxEntryMs <= windowMs &&
          item.closeMs >= c.minCloseMs - windowMs &&
          item.closeMs <= c.maxCloseMs + windowMs
        ) {
          matches.add(c)
        }
      }
    }

    if (matches.size === 0) {
      const created: SameOrderCluster<T> = {
        items: [],
        minEntryMs: null,
        maxEntryMs: null,
        minCloseMs: null,
        maxCloseMs: null,
        pairKeys: new Set(),
      }
      addItemToSameOrderCluster(created, item)
      clusters.push(created)
      if (item.entryMs !== null && item.closeMs !== null) {
        activeWindowClusters.push(created)
      }
      if (item.pairKey) {
        pairKeyToCluster.set(item.pairKey, created)
      }
    } else {
      const matchedList = [...matches]
      const primary = matchedList[0]
      addItemToSameOrderCluster(primary, item)
      if (item.pairKey) {
        pairKeyToCluster.set(item.pairKey, primary)
      }
      for (let i = 1; i < matchedList.length; i++) {
        const secondary = matchedList[i]
        mergeSameOrderClusters(primary, secondary)
        for (const key of secondary.pairKeys) {
          pairKeyToCluster.set(key, primary)
        }
        const idx = clusters.indexOf(secondary)
        if (idx !== -1) clusters.splice(idx, 1)
        const activeIdx = activeWindowClusters.indexOf(secondary)
        if (activeIdx !== -1) activeWindowClusters.splice(activeIdx, 1)
      }
      if (
        item.entryMs !== null &&
        item.closeMs !== null &&
        !activeWindowClusters.includes(primary)
      ) {
        activeWindowClusters.push(primary)
      }
    }
  }

  return clusters.map((c) => c.items)
}

function groupPartitionPosition<T extends GroupableTrade>(
  items: IndexedTrade<T>[],
): IndexedTrade<T>[][] {
  const valid: IndexedTrade<T>[] = []
  const invalid: IndexedTrade<T>[] = []

  for (const item of items) {
    if (item.entryMs !== null && item.closeMs !== null) {
      valid.push(item)
    } else {
      invalid.push(item)
    }
  }

  valid.sort((a, b) => {
    if (a.entryMs! !== b.entryMs!) return a.entryMs! - b.entryMs!
    if (a.closeMs! !== b.closeMs!) return a.closeMs! - b.closeMs!
    return a.index - b.index
  })

  const clusters: IndexedTrade<T>[][] = []
  let current: IndexedTrade<T>[] = []
  let currentEnd = Number.NEGATIVE_INFINITY

  for (const item of valid) {
    const start = item.entryMs!
    const end = Math.max(start, item.closeMs!)
    if (current.length === 0) {
      current = [item]
      currentEnd = end
    } else if (start <= currentEnd) {
      current.push(item)
      if (end > currentEnd) currentEnd = end
    } else {
      clusters.push(current)
      current = [item]
      currentEnd = end
    }
  }
  if (current.length > 0) {
    clusters.push(current)
  }

  for (const item of invalid) {
    clusters.push([item])
  }

  return clusters
}

/**
 * Pure, non-destructive stats-level trade grouping.
 *
 * Combines related Trade rows into logical trades for statistics calculation
 * (Win Rate, Profit Factor, Avg Win/Loss, Trade Count, etc.) without mutating
 * the input array or underlying database records.
 */
export function groupTradesForStats<T extends GroupableTrade>(
  trades: readonly T[],
  configInput?: Partial<TradeGroupingConfig> | null,
): T[] {
  if (!trades || trades.length === 0) return []

  const config = configInput
    ? normalizeTradeGroupingConfig(configInput)
    : DEFAULT_TRADE_GROUPING_CONFIG

  if (config.mode === "none" && !config.respectManualGroups) {
    return [...trades]
  }

  const manualGroups = new Map<string, IndexedTrade<T>[]>()
  const ungrouped: IndexedTrade<T>[] = []

  for (let index = 0; index < trades.length; index++) {
    const trade = trades[index]
    const indexed: IndexedTrade<T> = {
      trade,
      index,
      entryMs: parseTimestampMs(trade.entryDate),
      closeMs: parseTimestampMs(trade.closeDate),
      pairKey: canonicalPairKey(trade),
    }

    const manualGroupId =
      config.respectManualGroups && typeof trade.groupId === "string"
        ? trade.groupId.trim()
        : ""

    if (manualGroupId) {
      const bucket = manualGroups.get(manualGroupId)
      if (bucket) {
        bucket.push(indexed)
      } else {
        manualGroups.set(manualGroupId, [indexed])
      }
    } else {
      ungrouped.push(indexed)
    }
  }

  const mergedResults: Array<{ trade: T; orderIndex: number }> = []

  for (const cluster of manualGroups.values()) {
    mergedResults.push(mergeCluster(cluster))
  }

  if (config.mode === "none") {
    for (const item of ungrouped) {
      mergedResults.push({ trade: item.trade, orderIndex: item.index })
    }
  } else {
    const partitions = new Map<string, IndexedTrade<T>[]>()
    for (const item of ungrouped) {
      const key = partitionKey(item.trade)
      const bucket = partitions.get(key)
      if (bucket) {
        bucket.push(item)
      } else {
        partitions.set(key, [item])
      }
    }

    const windowMs = Math.max(0, config.windowSeconds) * 1000

    for (const partitionItems of partitions.values()) {
      const clusters =
        config.mode === "same-order"
          ? groupPartitionSameOrder(partitionItems, windowMs)
          : groupPartitionPosition(partitionItems)

      for (const cluster of clusters) {
        mergedResults.push(mergeCluster(cluster))
      }
    }
  }

  mergedResults.sort((a, b) => a.orderIndex - b.orderIndex)
  return mergedResults.map((r) => r.trade)
}
