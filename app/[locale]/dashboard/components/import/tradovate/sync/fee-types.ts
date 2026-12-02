/** Fee type keys matching TradovateFillFee fields - shared with client components */
export const TRADOVATE_FEE_TYPE_KEYS = [
  'commission',
  'exchangeFee',
  'clearingFee',
  'nfaFee',
  'brokerageFee',
  'orderRoutingFee',
] as const

export type TradovateFeeTypeKey = (typeof TRADOVATE_FEE_TYPE_KEYS)[number]

/** Default: commission only (matches legacy behavior) */
export const DEFAULT_INCLUDED_FEE_TYPES: Record<TradovateFeeTypeKey, boolean> = {
  commission: true,
  exchangeFee: false,
  clearingFee: false,
  nfaFee: false,
  brokerageFee: false,
  orderRoutingFee: false,
}

/** Every Tradovate fee line that can be rolled into trade commission */
export const ALL_INCLUDED_FEE_TYPES: Record<TradovateFeeTypeKey, boolean> = {
  commission: true,
  exchangeFee: true,
  clearingFee: true,
  nfaFee: true,
  brokerageFee: true,
  orderRoutingFee: true,
}

export type TradovateIncludedFeeTypes = Partial<Record<TradovateFeeTypeKey, boolean>>

export type TradovateFeeExampleChoice = 'commission-only' | 'all-fees'

/**
 * Illustrative 3-contract MNQ round-turn, labeled as an example (not a live quote).
 * Totals match a real report: commission-only $2.34 vs all-in $5.70.
 */
export const TRADOVATE_FEE_EXAMPLE_FILL: Record<TradovateFeeTypeKey, number> = {
  commission: 2.34,
  exchangeFee: 1.5,
  clearingFee: 1.2,
  nfaFee: 0.06,
  brokerageFee: 0.42,
  orderRoutingFee: 0.18,
}

export const TRADOVATE_FEE_EXAMPLE = {
  instrument: 'MNQ',
  quantity: 3,
  fill: TRADOVATE_FEE_EXAMPLE_FILL,
} as const

export type TradovateFillFeeAmounts = Partial<
  Record<TradovateFeeTypeKey, number | null>
>

/**
 * Treat null/{} as "preference never set" and fall back to commission-only
 * (or the provided fallback). An explicit all-false object is left alone.
 */
export function resolveTradovateIncludedFeeTypes(
  value: unknown,
  fallback: TradovateIncludedFeeTypes | boolean = DEFAULT_INCLUDED_FEE_TYPES,
): TradovateIncludedFeeTypes | boolean {
  if (value === true) return true
  if (!isTradovateFeePreferenceUnset(value)) {
    return value as TradovateIncludedFeeTypes
  }
  if (fallback === true) return true
  if (fallback === false || isTradovateFeePreferenceUnset(fallback)) {
    return { ...DEFAULT_INCLUDED_FEE_TYPES }
  }
  return fallback
}

export function tradovateFeePreferencesEqual(
  a: TradovateIncludedFeeTypes | boolean,
  b: TradovateIncludedFeeTypes | boolean,
): boolean {
  const left = resolveTradovateIncludedFeeTypes(a)
  const right = resolveTradovateIncludedFeeTypes(b)
  const asRecord = (
    value: TradovateIncludedFeeTypes | boolean,
  ): TradovateIncludedFeeTypes =>
    value === true ? ALL_INCLUDED_FEE_TYPES : value === false ? DEFAULT_INCLUDED_FEE_TYPES : value
  const leftObj = asRecord(left)
  const rightObj = asRecord(right)
  return TRADOVATE_FEE_TYPE_KEYS.every(
    (key) => Boolean(leftObj[key]) === Boolean(rightObj[key]),
  )
}

/** Sum fill-fee lines that the user asked to include in trade commission. */
export function getTotalFeeFromFillFee(
  fee: TradovateFillFeeAmounts,
  includedFeeTypes: TradovateIncludedFeeTypes | boolean
): number {
  const resolved = resolveTradovateIncludedFeeTypes(includedFeeTypes)
  if (resolved === true) {
    return TRADOVATE_FEE_TYPE_KEYS.reduce(
      (total, key) => total + Number(fee[key] ?? 0),
      0
    )
  }
  const types =
    typeof resolved === 'object' && resolved
      ? resolved
      : DEFAULT_INCLUDED_FEE_TYPES
  let total = 0
  for (const key of TRADOVATE_FEE_TYPE_KEYS) {
    if (types[key]) total += Number(fee[key] ?? 0)
  }
  return total
}

/**
 * True when every fee line the user enabled is present on this broker fee
 * record (explicit 0 counts). A missing selected field is not authoritative
 * and must not be used to backfill a stored commission.
 */
export function fillFeeCoversIncludedTypes(
  fee: TradovateFillFeeAmounts,
  includedFeeTypes: TradovateIncludedFeeTypes | boolean,
): boolean {
  const resolved = resolveTradovateIncludedFeeTypes(includedFeeTypes)
  const types =
    resolved === true
      ? ALL_INCLUDED_FEE_TYPES
      : resolved === false
        ? DEFAULT_INCLUDED_FEE_TYPES
        : resolved
  return TRADOVATE_FEE_TYPE_KEYS.every((key) => {
    if (!types[key]) return true
    const value = fee[key]
    return value != null && Number.isFinite(Number(value))
  })
}

/** Expand a stored preference to a full checkbox map (omitted keys stay off). */
export function includedFeeTypesForDialog(
  value: unknown,
): Record<TradovateFeeTypeKey, boolean> {
  const resolved = resolveTradovateIncludedFeeTypes(value)
  if (resolved === true) return { ...ALL_INCLUDED_FEE_TYPES }
  const record = { ...DEFAULT_INCLUDED_FEE_TYPES }
  for (const key of TRADOVATE_FEE_TYPE_KEYS) record[key] = false
  if (typeof resolved === 'object' && resolved) {
    for (const key of TRADOVATE_FEE_TYPE_KEYS) {
      record[key] = Boolean(resolved[key])
    }
  }
  return record
}

export function includedFeeTypesForExampleChoice(
  choice: TradovateFeeExampleChoice
): Record<TradovateFeeTypeKey, boolean> {
  return choice === 'all-fees'
    ? { ...ALL_INCLUDED_FEE_TYPES }
    : { ...DEFAULT_INCLUDED_FEE_TYPES }
}

/**
 * Never persisted (null/empty) — not “commission-only after the user chose it”.
 * Dismissing the first-sync picker persists DEFAULT so we do not ask again.
 */
export function isTradovateFeePreferenceUnset(value: unknown): boolean {
  if (value == null) return true
  if (typeof value !== 'object' || Array.isArray(value)) return true
  return Object.keys(value as object).length === 0
}

export function shouldShowTradovateFeeSettings(service: string): boolean {
  return service === 'tradovate'
}

export function shouldPromptTradovateFeeExample(
  service: string,
  includedFeeTypes: unknown
): boolean {
  return (
    shouldShowTradovateFeeSettings(service) &&
    isTradovateFeePreferenceUnset(includedFeeTypes)
  )
}

/** Connexions row: settings sits next to Synchroniser and opens fee config. */
export function tradovateConnectionRowControls(service: string): {
  showFeeSettings: boolean
  feeSettingsOpens: 'fee-config' | null
} {
  if (!shouldShowTradovateFeeSettings(service)) {
    return { showFeeSettings: false, feeSettingsOpens: null }
  }
  return { showFeeSettings: true, feeSettingsOpens: 'fee-config' }
}

/** Stored per-trade sums of each Tradovate fee line (both fill-pair legs). */
export type TradovateFeeBreakdown = Partial<Record<TradovateFeeTypeKey, number>>

export function pickPresentFeeAmounts(
  fee: TradovateFillFeeAmounts | null | undefined,
): TradovateFeeBreakdown {
  const out: TradovateFeeBreakdown = {}
  if (!fee) return out
  for (const key of TRADOVATE_FEE_TYPE_KEYS) {
    const value = fee[key]
    if (value != null && Number.isFinite(Number(value))) {
      out[key] = Number(value)
    }
  }
  return out
}

export function scaleFeeAmounts(
  amounts: TradovateFeeBreakdown,
  fillQty: number,
  pairQty: number,
): TradovateFeeBreakdown {
  const qty = fillQty > 0 ? fillQty : 1
  const out: TradovateFeeBreakdown = {}
  for (const key of TRADOVATE_FEE_TYPE_KEYS) {
    const value = amounts[key]
    if (value == null) continue
    out[key] = (value / qty) * pairQty
  }
  return out
}

export function sumTradovateFeeBreakdown(
  buy: TradovateFeeBreakdown,
  sell: TradovateFeeBreakdown,
): TradovateFeeBreakdown {
  const out: TradovateFeeBreakdown = {}
  for (const key of TRADOVATE_FEE_TYPE_KEYS) {
    const buyValue = buy[key]
    const sellValue = sell[key]
    if (buyValue == null || sellValue == null) continue
    if (!Number.isFinite(buyValue) || !Number.isFinite(sellValue)) continue
    // Keep full precision so the selected total can be rounded once,
    // matching sync (which rounds only the final commission).
    out[key] = buyValue + sellValue
  }
  return out
}

export function buildTradovateFeeBreakdown(params: {
  buy: TradovateFillFeeAmounts | null | undefined
  buyFillQty: number
  sell: TradovateFillFeeAmounts | null | undefined
  sellFillQty: number
  pairQty: number
}): TradovateFeeBreakdown | null {
  const summed = sumTradovateFeeBreakdown(
    scaleFeeAmounts(
      pickPresentFeeAmounts(params.buy),
      params.buyFillQty,
      params.pairQty,
    ),
    scaleFeeAmounts(
      pickPresentFeeAmounts(params.sell),
      params.sellFillQty,
      params.pairQty,
    ),
  )
  return Object.keys(summed).length > 0 ? summed : null
}

export function parseTradovateFeeBreakdown(
  value: unknown,
): TradovateFeeBreakdown | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const out: TradovateFeeBreakdown = {}
  const record = value as Record<string, unknown>
  for (const key of TRADOVATE_FEE_TYPE_KEYS) {
    const raw = record[key]
    if (raw == null || raw === '') continue
    const amount = typeof raw === 'number' ? raw : Number(raw)
    if (Number.isFinite(amount)) out[key] = amount
  }
  return Object.keys(out).length > 0 ? out : null
}

/**
 * Merge a newly fetched breakdown into a stored one. Incoming keys overwrite,
 * but a partial fetch must never drop keys that were already stored.
 */
export function mergeTradovateFeeBreakdowns(
  existing: TradovateFeeBreakdown | null | undefined,
  incoming: TradovateFeeBreakdown | null | undefined,
): TradovateFeeBreakdown | null {
  const hasIncoming = incoming != null && Object.keys(incoming).length > 0
  const hasExisting = existing != null && Object.keys(existing).length > 0
  if (!hasIncoming) return hasExisting ? { ...existing } : null
  if (!hasExisting) return { ...incoming }
  return { ...existing, ...incoming }
}

export function tradovateFeeBreakdownsEqual(
  a: TradovateFeeBreakdown | null | undefined,
  b: TradovateFeeBreakdown | null | undefined,
): boolean {
  const left = a ?? {}
  const right = b ?? {}
  return TRADOVATE_FEE_TYPE_KEYS.every((key) => {
    const leftValue = left[key]
    const rightValue = right[key]
    if (leftValue == null && rightValue == null) return true
    if (leftValue == null || rightValue == null) return false
    return leftValue === rightValue
  })
}

export function tradovateFeeSelectionIsEmpty(
  includedFeeTypes: TradovateIncludedFeeTypes | boolean,
): boolean {
  const resolved = resolveTradovateIncludedFeeTypes(includedFeeTypes)
  const types =
    resolved === true
      ? ALL_INCLUDED_FEE_TYPES
      : resolved === false
        ? DEFAULT_INCLUDED_FEE_TYPES
        : resolved
  return !TRADOVATE_FEE_TYPE_KEYS.some((key) => types[key])
}

/**
 * Sum of the currently selected fee lines. Returns null when the stored
 * breakdown is missing any enabled line, so callers keep the current commission.
 * An empty selection totals 0 only when every known fee line is stored, so
 * a later settings change can restore the total. A missing or partial
 * breakdown stays null so historical commissions are not erased.
 */
export function commissionFromFeeBreakdown(
  breakdown: TradovateFeeBreakdown | null | undefined,
  includedFeeTypes: TradovateIncludedFeeTypes | boolean,
): number | null {
  if (tradovateFeeSelectionIsEmpty(includedFeeTypes)) {
    return breakdown &&
      fillFeeCoversIncludedTypes(breakdown, ALL_INCLUDED_FEE_TYPES)
      ? 0
      : null
  }
  if (!breakdown) return null
  if (!fillFeeCoversIncludedTypes(breakdown, includedFeeTypes)) return null
  return Number(getTotalFeeFromFillFee(breakdown, includedFeeTypes).toFixed(2))
}

export function serializeTradovateFeeBreakdown(
  breakdown: TradovateFeeBreakdown,
): string {
  const out: Record<string, number> = {}
  for (const key of TRADOVATE_FEE_TYPE_KEYS) {
    const value = breakdown[key]
    if (value != null) out[key] = value
  }
  return JSON.stringify(out)
}
