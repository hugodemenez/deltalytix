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
  timeInPosition: number
  pnl: number
  commission: number
  quantity: number
  side: string | null
  accountNumber: string
  accountId: string | null
  /** Loadable image URLs, in display order. */
  images: string[]
  /**
   * Stable identity of each image (the URL, or a content digest for inline
   * images whose delivery URL carries the trade id). Used to group trades.
   */
  imageKeys: string[]
}

/** The list query returns URL sources or inline revisions in storage order. */
export type TradeScreenshotSourceRow = Omit<
  TradeScreenshotTrade,
  "images" | "imageKeys"
> & {
  screenshots: {
    slot: InlineScreenshotSlot
    source: string | null
    revision: string | null
  }[]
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

const THUMBNAIL_WIDTHS = [320, 640] as const
export const THUMBNAIL_RETRY_SECONDS = 1
// Allow older uploads above the editor's 5 MB limit. A 14 MB base64 data URL
// can decode to at most 10.5 MB, even without padding.
export const MAX_SCREENSHOT_DATA_URL_BYTES = 14_000_000
type ScreenshotThumbnailWidth = (typeof THUMBNAIL_WIDTHS)[number]

export function parseScreenshotThumbnailWidth(value: string | null): ScreenshotThumbnailWidth | null {
  return THUMBNAIL_WIDTHS.find((width) => String(width) === value) ?? null
}

export function inlineScreenshotPath(
  tradeId: string,
  slot: InlineScreenshotSlot,
  revision?: string
): string {
  const path = `/api/trade-screenshots/${encodeURIComponent(tradeId)}/${slot}`
  return revision ? `${path}?v=${encodeURIComponent(revision)}` : path
}

/**
 * Cheap, deterministic digest for detecting changes in the client trade store.
 */
export function hashContent(value: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 0x01000193)
    h2 = Math.imul(h2 + code, 0x85ebca6b) ^ (h2 >>> 13)
  }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}${value.length.toString(36)}`
}

export function parseInlineScreenshotSlot(
  slot: string
): InlineScreenshotSlot | null {
  if (slot === "l1" || slot === "l2") return slot
  const match = /^a(\d{1,3})$/.exec(slot)
  return match ? (slot as InlineScreenshotSlot) : null
}

// Both PostgreSQL and JavaScript use this full data-URL pattern. Require at
// least two base64 digits so decoding yields bytes, and accept legacy ASCII
// whitespace and optional trailing padding.
const BASE64_SPACE = "[ \t\r\n\f\v]"
const BASE64_DIGIT = "[A-Za-z0-9+/]"
export const INLINE_SCREENSHOT_DATA_URL_PATTERN =
  `^data:(image/(?:png|jpe?g|webp|gif));base64,(${BASE64_SPACE}*${BASE64_DIGIT}${BASE64_SPACE}*${BASE64_DIGIT}[A-Za-z0-9+/ \t\r\n\f\v]*(?:=${BASE64_SPACE}*){0,2})$`
const inlineScreenshotDataUrl = new RegExp(INLINE_SCREENSHOT_DATA_URL_PATTERN, "i")

const LOCAL_BASE = "https://same-origin.invalid"

/** Parse a same-origin path the way a browser would; null if it leaves the origin. */
function parseLocalPath(value: string): URL | null {
  // Single-slash paths only: `//host`, `/\\host` and control characters are
  // authority-relative or ambiguous once a browser normalizes them.
  if (!/^\/(?![/\\])[^\u0000-\u001f\u007f\\]*$/.test(value)) return null
  try {
    const url = new URL(value, LOCAL_BASE)
    return url.origin === LOCAL_BASE ? url : null
  } catch {
    return null
  }
}

/**
 * Stored sources are user-controlled strings. Only same-origin paths and
 * http(s) URLs are ever rendered; everything else is dropped.
 */
export function isRenderableScreenshotSource(value: string): boolean {
  if (value.startsWith("/")) return parseLocalPath(value) !== null
  try {
    const url = new URL(value)
    return url.protocol === "https:" || url.protocol === "http:"
  } catch {
    return false
  }
}

export function toTradeScreenshotTrade(
  row: TradeScreenshotSourceRow
): TradeScreenshotTrade | null {
  const images: string[] = []
  const imageKeys: string[] = []
  for (const { slot, source, revision } of row.screenshots) {
    if (revision) {
      images.push(inlineScreenshotPath(row.id, slot, revision))
      imageKeys.push(`inline:${revision}`)
    } else if (source && isRenderableScreenshotSource(source)) {
      images.push(source)
      imageKeys.push(source)
    }
    if (images.length === MAX_TRADE_SCREENSHOTS) break
  }
  if (images.length === 0) return null
  return {
    id: row.id,
    groupId: row.groupId || null,
    instrument: row.instrument,
    entryDate: row.entryDate,
    timeInPosition: row.timeInPosition,
    pnl: row.pnl,
    commission: row.commission,
    quantity: row.quantity,
    side: row.side,
    accountNumber: row.accountNumber,
    accountId: row.accountId,
    images,
    imageKeys,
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
  groupId: string | null
  tradeIds: string[]
  instrument: string
  side: string | null
  entryDate: string
  timeInPosition: number
  netPnl: number
  outcome: TradeOutcome
  accountNumbers: string[]
  accountIds: Array<string | null>
  images: string[]
  imageKeys: string[]
}

export type ScreenshotTile = {
  key: string
  entry: ScreenshotEntry
  src: string
  imageIdentity: string
  occurrence: number
  /** Index of this image within its entry. */
  imageIndex: number
}

function groupKey(trade: TradeScreenshotTrade): string {
  // The trade table edits a whole group at once, so every trade of an explicit
  // group carries the same images; show those once. Ungrouped trades are never
  // merged, even when they share an image file.
  return trade.groupId
    ? JSON.stringify([trade.groupId, trade.imageKeys])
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
        groupId: trade.groupId,
        tradeIds: [trade.id],
        instrument: trade.instrument,
        side: trade.side,
        entryDate: trade.entryDate,
        timeInPosition: trade.timeInPosition,
        netPnl: tradeNetPnl(trade),
        outcome: "breakeven",
        accountNumbers: [trade.accountNumber],
        accountIds: [trade.accountId],
        images: trade.images,
        imageKeys: trade.imageKeys,
      })
      continue
    }
    existing.tradeIds.push(trade.id)
    existing.netPnl += tradeNetPnl(trade)
    if (trade.entryDate < existing.entryDate) existing.entryDate = trade.entryDate
    // Match the trade table's duration for grouped trades.
    existing.timeInPosition = Math.max(existing.timeInPosition, trade.timeInPosition)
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
    // Key by image identity (plus an occurrence counter for repeats) so a
    // removed or reordered screenshot never shifts onto another tile's key.
    const seen = new Map<string, number>()
    entry.images.forEach((src, imageIndex) => {
      const identity = entry.imageKeys[imageIndex] ?? src
      const occurrence = seen.get(identity) ?? 0
      seen.set(identity, occurrence + 1)
      tiles.push({
        key: JSON.stringify([entry.key, identity, occurrence]),
        entry,
        src,
        imageIdentity: identity,
        occurrence,
        imageIndex,
      })
    })
  }
  return tiles
}

export function findScreenshotTileIndex(tiles: ScreenshotTile[], selected: ScreenshotTile): number {
  const exact = tiles.findIndex((tile) => tile.key === selected.key)
  if (exact !== -1) return exact
  if (!selected.entry.groupId) return -1

  // A group can temporarily have multiple entries with different image lists.
  // Prefer one that still contains a trade from the selected entry.
  const candidates = tiles.flatMap((tile, index) =>
    tile.entry.groupId === selected.entry.groupId &&
    tile.imageIdentity === selected.imageIdentity &&
    tile.occurrence === selected.occurrence
      ? [index]
      : []
  )
  const sameTrade = candidates.find((index) =>
    tiles[index].entry.tradeIds.some((id) => selected.entry.tradeIds.includes(id))
  )
  return sameTrade ?? (candidates.length === 1 ? candidates[0] : -1)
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
  const match = inlineScreenshotDataUrl.exec(value)
  if (!match) return null
  return { contentType: match[1].toLowerCase(), bytes: Buffer.from(match[2], "base64") }
}

/** Hosts `next.config.ts` allows `next/image` to optimize from. */
const OPTIMIZABLE_IMAGE_HOSTS = new Set(["fhvmtnvjiotzztimdxbi.supabase.co"])

/**
 * Same-origin static paths and public objects on the configured storage host
 * go through the image optimizer. Signed URLs must be requested directly so
 * the optimizer cannot serve them beyond their expiration.
 */
export function isOptimizableScreenshotSource(src: string): boolean {
  if (src.startsWith("/")) {
    const local = parseLocalPath(src)
    return (
      local !== null &&
      local.search === "" &&
      !local.pathname.startsWith("/api/")
    )
  }
  try {
    const url = new URL(src)
    return (url.protocol === "https:" || url.protocol === "http:") &&
      OPTIMIZABLE_IMAGE_HOSTS.has(url.hostname) &&
      url.pathname.startsWith("/storage/v1/object/public/")
  } catch {
    return false
  }
}

export type ScreenshotThumbnailSource =
  | { kind: "inline"; src: string; largeSrc: string; srcSet: string }
  | { kind: "optimized" | "original"; src: string }

export function getScreenshotThumbnail(src: string): ScreenshotThumbnailSource {
  const url = parseLocalPath(src)
  if (url && /^\/api\/trade-screenshots\/[^/]+\/(?:l[12]|a\d{1,3})$/.test(url.pathname)) {
    const variants = THUMBNAIL_WIDTHS.map((width) => {
      url.searchParams.set("w", String(width))
      return { src: url.pathname + url.search, width }
    })
    return {
      kind: "inline",
      src: variants[0].src,
      largeSrc: variants[1].src,
      srcSet: variants.map(({ src, width }) => `${src} ${width}w`).join(", "),
    }
  }
  return { kind: isOptimizableScreenshotSource(src) ? "optimized" : "original", src }
}
