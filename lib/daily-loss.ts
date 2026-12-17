import type { DailyLossUnit } from "@/prisma/generated/prisma/browser"

type DailyLossRule = {
  dailyLoss?: number | null
  dailyLossUnit?: DailyLossUnit
  startingBalance?: number | null
}

export function normalizeDailyLoss(value: number | null | undefined, unit: DailyLossUnit = "amount") {
  if (value == null || !Number.isFinite(value) || value < 0) return null
  return unit === "percent" ? Math.min(100, value) : value
}

function decimalParts(value: number) {
  const [mantissa, exponent = "0"] = String(value).split("e")
  const [whole, fraction = ""] = mantissa.split(".")
  return { digits: BigInt(whole + fraction), exponent: Number(exponent) - fraction.length }
}

export function dailyLossAmount({ dailyLoss, dailyLossUnit, startingBalance }: DailyLossRule) {
  const value = normalizeDailyLoss(dailyLoss, dailyLossUnit)
  if (value == null || value === 0) return null
  if (dailyLossUnit !== "percent") return value
  if (!startingBalance || startingBalance < 0 || !Number.isFinite(startingBalance)) return null

  // Multiply decimal digits before dividing by 100 so half cents stay intact.
  const balance = decimalParts(startingBalance)
  const percent = decimalParts(value)
  return Number(`${balance.digits * percent.digits}e${balance.exponent + percent.exponent - 2}`)
}

const amountPrecision = { minimumFractionDigits: 0, maximumFractionDigits: 2 }
// Match the currency preview's rounding while keeping the result parseable by Number.
const decimalAmount = new Intl.NumberFormat("en-US", { ...amountPrecision, useGrouping: false })

// Keep the same limit when switching units, if the account size is known.
export function convertDailyLossUnit(rule: DailyLossRule) {
  const { dailyLossUnit, startingBalance } = rule
  const amount = dailyLossAmount(rule)
  if (amount == null) return null
  if (dailyLossUnit === "percent") return Number(decimalAmount.format(amount))
  if (!startingBalance || startingBalance < 0 || !Number.isFinite(startingBalance)) return null
  // Round only the displayed percentage so converting back preserves cents.
  return Math.min(100, (amount * 100) / startingBalance)
}

export function formatDailyLossAmount(amount: number, locale: string) {
  return amount.toLocaleString(locale, {
    style: "currency", currency: "USD", currencyDisplay: "narrowSymbol",
    ...amountPrecision,
  })
}

export function formatDailyLoss(rule: DailyLossRule, locale: string) {
  const value = normalizeDailyLoss(rule.dailyLoss, rule.dailyLossUnit)
  if (value == null || value === 0) return null
  if (rule.dailyLossUnit !== "percent") return formatDailyLossAmount(value, locale)
  const percent = (value / 100).toLocaleString(locale, { style: "percent", maximumFractionDigits: 6 })
  const amount = dailyLossAmount(rule)
  return amount == null ? percent : `${percent} (${formatDailyLossAmount(amount, locale)})`
}
