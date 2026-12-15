import type { DailyLossUnit } from "@/prisma/generated/prisma/browser"

type DailyLossRule = {
  dailyLoss?: number | null
  dailyLossUnit?: DailyLossUnit
  startingBalance?: number | null
}

export function normalizeDailyLoss(value: number | null | undefined, unit: DailyLossUnit = "amount") {
  if (value == null || !Number.isFinite(value)) return null
  return unit === "percent" ? Math.min(100, Math.max(0, value)) : value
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
  const { dailyLoss, dailyLossUnit, startingBalance } = rule
  if (dailyLoss === 0) return null
  if (dailyLossUnit === "percent") {
    const amount = dailyLossAmount(rule)
    return amount == null ? null : Number(decimalAmount.format(amount))
  }
  if (dailyLoss == null || !Number.isFinite(dailyLoss)) return null
  if (!startingBalance || startingBalance < 0 || !Number.isFinite(startingBalance)) return null
  const percent = Math.min(1, Math.max(0, dailyLoss / startingBalance)) * 100
  return Number(percent.toFixed(6))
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
