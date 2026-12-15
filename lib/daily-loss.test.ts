import { describe, expect, it } from "vitest"
import { convertDailyLossUnit, dailyLossAmount, formatDailyLoss, normalizeDailyLoss } from "./daily-loss"

const rule = { dailyLoss: 4, dailyLossUnit: "percent", startingBalance: 50_000 } as const

describe("daily loss limits", () => {
  it("keeps legacy amounts independent of account size", () => {
    expect(dailyLossAmount({ dailyLoss: 550 })).toBe(550)
    expect(formatDailyLoss({ dailyLoss: 550 }, "en")).toBe("$550")
    expect(formatDailyLoss({ dailyLoss: 0 }, "en")).toBeNull()
    expect(dailyLossAmount({ dailyLoss: null })).toBeNull()
  })

  it("recalculates the limit from the starting balance, including fractional percentages", () => {
    expect(dailyLossAmount(rule)).toBe(2_000)
    expect(dailyLossAmount({ ...rule, startingBalance: 25_000 })).toBe(1_000)
    expect(dailyLossAmount({ ...rule, dailyLoss: 0.5 })).toBe(250)
    expect(formatDailyLoss(rule, "en")).toBe("4% ($2,000)")
    expect(formatDailyLoss(rule, "fr")?.replace(/\s/g, " ")).toBe("4 % (2 000 $)")
  })

  it.each([undefined, null, 0, -1, NaN, Infinity])("omits the amount for invalid size %s", (startingBalance) => {
    const noSize = { ...rule, startingBalance }
    expect(dailyLossAmount(noSize)).toBeNull()
    expect(formatDailyLoss(noSize, "en")).toBe("4%")
    expect(convertDailyLossUnit(noSize)).toBeNull()
    expect(convertDailyLossUnit({ ...noSize, dailyLossUnit: "amount" })).toBeNull()
  })

  it("clamps only percentages and ignores non-finite inputs", () => {
    expect(normalizeDailyLoss(550, "amount")).toBe(550)
    expect(normalizeDailyLoss(101, "percent")).toBe(100)
    expect(normalizeDailyLoss(-1, "percent")).toBe(0)
    expect(dailyLossAmount({ ...rule, dailyLoss: 120 })).toBe(rule.startingBalance)
    expect(dailyLossAmount({ ...rule, dailyLoss: NaN })).toBeNull()
    expect(formatDailyLoss({ ...rule, dailyLoss: Infinity }, "en")).toBeNull()
  })

  it("converts the limit on unit changes without reinterpreting dollars as percent", () => {
    expect(convertDailyLossUnit(rule)).toBe(2_000)
    expect(convertDailyLossUnit({ dailyLoss: 550, startingBalance: 25_000 })).toBe(2.2)
    expect(convertDailyLossUnit({ dailyLoss: 550, startingBalance: 500 })).toBe(100)
  })

  it("preserves no daily limit when switching units in either direction", () => {
    const percent = convertDailyLossUnit({ dailyLoss: 0, startingBalance: 50_000 })
    expect(percent).toBeNull()
    expect(convertDailyLossUnit({ ...rule, dailyLoss: percent })).toBeNull()
    expect(convertDailyLossUnit({ ...rule, dailyLoss: 0 })).toBeNull()
  })

  it("rounds half cents the same way in the preview and the converted amount", () => {
    const limit = { ...rule, dailyLoss: 1.03, startingBalance: 25_250 }
    expect(formatDailyLoss(limit, "en")).toBe("1.03% ($260.08)")
    expect(convertDailyLossUnit(limit)).toBe(260.08)
  })
})
