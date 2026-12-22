export type TradeGroupingMode = "none" | "same-order" | "position"

export type TradeGroupingConfig = {
  /**
   * How individual Trade rows are grouped when computing Win Rate & dashboard statistics:
   * - "none": count each stored Trade row as-is (still merges manual groupId when respectManualGroups is true)
   * - "same-order": merge split fills from the same order (same account/instrument/side within sliding windowSeconds, or identical entryId+closeId)
   * - "position": merge overlapping / flat-to-flat positions on the same account/instrument/side (including scale-ins and partial exits)
   */
  mode: TradeGroupingMode
  /** Sliding time window in seconds for "same-order" split-fill grouping (default: 2). */
  windowSeconds: number
  /** Whether to merge trades sharing a non-empty manual groupId from the trade table (default: true). */
  respectManualGroups: boolean
}

export const TRADE_GROUPING_WINDOW_OPTIONS = [2, 5, 10, 30] as const

export const DEFAULT_TRADE_GROUPING_CONFIG: TradeGroupingConfig = {
  mode: "same-order",
  windowSeconds: 2,
  respectManualGroups: true,
}

export const UNGROUPED_TRADE_GROUPING_CONFIG: TradeGroupingConfig = {
  mode: "none",
  windowSeconds: 2,
  respectManualGroups: false,
}

export function isValidTradeGroupingMode(value: unknown): value is TradeGroupingMode {
  return value === "none" || value === "same-order" || value === "position"
}

export function normalizeTradeGroupingConfig(
  input?: Partial<TradeGroupingConfig> | null,
): TradeGroupingConfig {
  if (!input || typeof input !== "object") {
    return { ...DEFAULT_TRADE_GROUPING_CONFIG }
  }

  const mode = isValidTradeGroupingMode(input.mode)
    ? input.mode
    : DEFAULT_TRADE_GROUPING_CONFIG.mode

  const rawWindow = Number(input.windowSeconds)
  const windowSeconds =
    Number.isFinite(rawWindow) && rawWindow >= 0 && rawWindow <= 300
      ? rawWindow
      : DEFAULT_TRADE_GROUPING_CONFIG.windowSeconds

  const respectManualGroups =
    typeof input.respectManualGroups === "boolean"
      ? input.respectManualGroups
      : DEFAULT_TRADE_GROUPING_CONFIG.respectManualGroups

  return {
    mode,
    windowSeconds,
    respectManualGroups,
  }
}
