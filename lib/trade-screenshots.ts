import {
  classifyTradeOutcome,
  DEFAULT_BREAKEVEN_RANGE,
  type BreakevenRange,
  type TradeOutcome,
} from "@/types/breakeven"

/** Same cap the trade image editor enforces per trade. */
export const MAX_TRADE_SCREENSHOTS = 10

/** Free plans only see the last 14 days of trades (see getTradesAction). */
export const FREE_PLAN_TRADE_WINDOW_DAYS = 14

/** ISO lower bound on `Trade.entryDate` for plans without a subscription. */
export function freePlanEntryDateCutoff(now: Date = new Date()): string {
  const since = new Date(now)
  since.setHours(0, 0, 0, 0)
  since.setDate(since.getDate() - FREE_PLAN_TRADE_WINDOW_DAYS)
  return since.toISOString()
}

/**
 * Lightweight trade row used by the screenshots gallery. It carries only what a
 * tile needs, never the whole Trade row, and image sources are already resolved
 * to loadable URLs (legacy inline `data:` blobs become same-origin API paths).
 */
export type TradeScreenshotTrade = {
  id: string
  groupId: string | null
  instrument: string
  entryDate: string
  pnl: number
  commission: number
  quantity: number
  side: string | null
  accountNumber: string
  accountId: string | null
  images: string[]
}

/** Raw columns read from the database for one trade that has screenshots. */
export type TradeScreenshotSourceRow = Omit<TradeScreenshotTrade, "images"> & {
  images: string[]
  imageBase64: string | null
  imageBase64Second: string | null
}

export type TradeScreenshotsResult = {
  trades: TradeScreenshotTrade[]
}

/**
 * An inline (base64) screenshot is addressed by where it is stored on the trade:
 * `a<index>` for an entry of the `images` array, `l1` / `l2` for the two legacy
 * fields. The API route resolves the slot back to the stored bytes.
 */
export type InlineScreenshotSlot = `a${number}` | "l1" | "l2"

export function inlineScreenshotPath(
  tradeId: string,
  slot: InlineScreenshotSlot
): string {
  return `/api/trade-screenshots/${encodeURIComponent(tradeId)}/${slot}`
}

export function parseInlineScreenshotSlot(
  slot: string
): InlineScreenshotSlot | null {
  if (slot === "l1" || slot === "l2") return slot
  const match = /^a(\d{1,3})$/.exec(slot)
  return match ? (slot as InlineScreenshotSlot) : null
}

function isInlineImage(value: string): boolean {
  return value.startsWith("data:")
}

/**
 * Stored sources are user-controlled strings. Only same-origin paths and
 * http(s) URLs are ever rendered; everything else is dropped.
 */
export function isRenderableScreenshotSource(value: string): boolean {
  if (value.startsWith("/")) return !value.startsWith("//")
  try {
    const url = new URL(value)
    return url.protocol === "https:" || url.protocol === "http:"
  } catch {
    return false
  }
}

/**
 * Resolve the screenshots of one trade the way the trade image editor does:
 * the `images` array wins; otherwise fall back to the two legacy fields.
 * Inline base64 blobs are never returned, they are replaced with a lazy URL
 * keyed by their storage slot so order is preserved.
 */
export function resolveTradeScreenshotSources(
  row: Pick<
    TradeScreenshotSourceRow,
    "id" | "images" | "imageBase64" | "imageBase64Second"
  >
): string[] {
  const resolve = (value: string | null, slot: InlineScreenshotSlot) => {
    if (!value || value.trim().length === 0) return null
    if (isInlineImage(value)) return inlineScreenshotPath(row.id, slot)
    return isRenderableScreenshotSource(value) ? value : null
  }

  if (row.images.some((image) => image.trim().length > 0)) {
    return row.images
      .map((image, index) => resolve(image, `a${index}`))
      .filter((image): image is string => image !== null)
      .slice(0, MAX_TRADE_SCREENSHOTS)
  }

  return [resolve(row.imageBase64, "l1"), resolve(row.imageBase64Second, "l2")]
    .filter((image): image is string => image !== null)
}

export function toTradeScreenshotTrade(
  row: TradeScreenshotSourceRow
): TradeScreenshotTrade | null {
  const images = resolveTradeScreenshotSources(row)
  if (images.length === 0) return null
  return {
    id: row.id,
    groupId: row.groupId || null,
    instrument: row.instrument,
    entryDate: row.entryDate,
    pnl: row.pnl,
    commission: row.commission,
    quantity: row.quantity,
    side: row.side,
    accountNumber: row.accountNumber,
    accountId: row.accountId,
    images,
  }
}

/** Net P&L, defined everywhere in the app as `pnl - commission`. */
export function tradeNetPnl(trade: { pnl: number; commission: number }): number {
  return trade.pnl - (trade.commission || 0)
}

/**
 * One screenshot entry (a trade, or a group of trades that share the same
 * screenshots) holding every image to show for it.
 */
export type ScreenshotEntry = {
  key: string
  tradeIds: string[]
  instrument: string
  entryDate: string
  netPnl: number
  outcome: TradeOutcome
  accountNumbers: string[]
  accountIds: Array<string | null>
  images: string[]
}

export type ScreenshotTile = {
  key: string
  entry: ScreenshotEntry
  src: string
  /** Index of this image within its entry. */
  imageIndex: number
}

function groupKey(trade: TradeScreenshotTrade): string {
  // The trade table edits a whole group at once, so every trade of an explicit
  // group carries the same images; show those once. Ungrouped trades are never
  // merged, even when they share an image file.
  return trade.groupId
    ? `group:${trade.groupId}|${trade.images.join("\n")}`
    : `trade:${trade.id}`
}

/**
 * Collapse trades that share identical screenshots into one entry and compute
 * the win/loss/breakeven outcome from the summed net P&L.
 */
export function buildScreenshotEntries(
  trades: TradeScreenshotTrade[],
  breakevenRange: BreakevenRange = DEFAULT_BREAKEVEN_RANGE
): ScreenshotEntry[] {
  const byKey = new Map<string, ScreenshotEntry>()

  for (const trade of trades) {
    if (trade.images.length === 0) continue
    const key = groupKey(trade)
    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, {
        key,
        tradeIds: [trade.id],
        instrument: trade.instrument,
        entryDate: trade.entryDate,
        netPnl: tradeNetPnl(trade),
        outcome: "breakeven",
        accountNumbers: [trade.accountNumber],
        accountIds: [trade.accountId],
        images: trade.images,
      })
      continue
    }
    existing.tradeIds.push(trade.id)
    existing.netPnl += tradeNetPnl(trade)
    if (trade.entryDate < existing.entryDate) existing.entryDate = trade.entryDate
    if (!existing.accountNumbers.includes(trade.accountNumber)) {
      existing.accountNumbers.push(trade.accountNumber)
      existing.accountIds.push(trade.accountId)
    }
  }

  const entries = Array.from(byKey.values())
  for (const entry of entries) {
    entry.outcome = classifyTradeOutcome(entry.netPnl, breakevenRange)
  }

  // Newest first.
  return entries.sort((a, b) =>
    a.entryDate === b.entryDate
      ? a.key.localeCompare(b.key)
      : a.entryDate < b.entryDate
        ? 1
        : -1
  )
}

export type ScreenshotOutcomeFilter = "all" | "win" | "loss"

export function buildScreenshotTiles(
  entries: ScreenshotEntry[],
  filter: ScreenshotOutcomeFilter = "all"
): ScreenshotTile[] {
  const tiles: ScreenshotTile[] = []
  for (const entry of entries) {
    if (filter !== "all" && entry.outcome !== filter) continue
    entry.images.forEach((src, imageIndex) => {
      tiles.push({ key: `${entry.key}#${imageIndex}`, entry, src, imageIndex })
    })
  }
  return tiles
}

export function countScreenshotsByOutcome(entries: ScreenshotEntry[]) {
  const counts = { all: 0, win: 0, loss: 0, breakeven: 0 }
  for (const entry of entries) {
    const count = entry.images.length
    counts.all += count
    counts[entry.outcome] += count
  }
  return counts
}

/**
 * Parse a `data:image/...;base64,...` URL into bytes plus content type.
 * Only raster image types are served; anything else (notably SVG, which can
 * carry script) is rejected.
 */
export function parseInlineImage(
  value: string
): { contentType: string; bytes: Buffer } | null {
  const match = /^data:(image\/(?:png|jpe?g|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(
    value
  )
  if (!match) return null
  const bytes = Buffer.from(match[2].replace(/\s/g, ""), "base64")
  if (bytes.length === 0) return null
  return { contentType: match[1].toLowerCase(), bytes }
}

/** Hosts `next.config.ts` allows `next/image` to optimize from. */
const OPTIMIZABLE_IMAGE_HOSTS = new Set(["fhvmtnvjiotzztimdxbi.supabase.co"])

/**
 * Same-origin static paths and the configured storage host go through the
 * image optimizer. Everything else (API-served inline images, other hosts) is
 * rendered as-is so an unknown host never breaks the grid.
 */
export function isOptimizableScreenshotSource(src: string): boolean {
  if (src.startsWith("/api/")) return false
  if (src.startsWith("/")) return true
  try {
    return OPTIMIZABLE_IMAGE_HOSTS.has(new URL(src).hostname)
  } catch {
    return false
  }
}
