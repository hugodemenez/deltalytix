import { describe, expect, it } from "vitest"
import { convertDailyLossUnit, dailyLossAmount, formatDailyLoss, normalizeDailyLoss } from "./daily-loss"

const rule = { dailyLoss: 4, dailyLossUnit: "percent", startingBalance: 50_000 } as const

describe("daily loss limits", () => {
  it("keeps legacy amounts independent of account size", () => {
    expect(dailyLossAmount({ dailyLoss: 550 })).toBe(550)
    expect(formatDailyLoss({ dailyLoss: 550 }, "en")).toBe("$550")
    expect(dailyLossAmount({ dailyLoss: null })).toBeNull()
  })

  it.each(["amount", "percent"] as const)("treats zero in %s mode as no daily limit", (dailyLossUnit) => {
    const limit = { ...rule, dailyLossUnit, dailyLoss: 0 }
    expect(dailyLossAmount(limit)).toBeNull()
    expect(formatDailyLoss(limit, "en")).toBeNull()
    expect(convertDailyLossUnit(limit)).toBeNull()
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

  it.each(["amount", "percent"] as const)("rejects negative limits in %s mode", (dailyLossUnit) => {
    const limit = { ...rule, dailyLossUnit, dailyLoss: -500 }
    expect(normalizeDailyLoss(limit.dailyLoss, dailyLossUnit)).toBeNull()
    expect(dailyLossAmount(limit)).toBeNull()
    expect(convertDailyLossUnit(limit)).toBeNull()
  })

  it("clamps only percentages and ignores non-finite inputs", () => {
    expect(normalizeDailyLoss(550, "amount")).toBe(550)
    expect(normalizeDailyLoss(101, "percent")).toBe(100)
    expect(dailyLossAmount({ ...rule, dailyLoss: 120 })).toBe(rule.startingBalance)
    expect(dailyLossAmount({ ...rule, dailyLoss: NaN })).toBeNull()
    expect(formatDailyLoss({ ...rule, dailyLoss: Infinity }, "en")).toBeNull()
  })

  it("converts the limit on unit changes without reinterpreting dollars as percent", () => {
    expect(convertDailyLossUnit(rule)).toBe(2_000)
    expect(convertDailyLossUnit({ dailyLoss: 550, startingBalance: 25_000 })).toBe(2.2)
    expect(convertDailyLossUnit({ dailyLoss: 550, startingBalance: 500 })).toBe(100)
  })

  it("preserves cents when converting a small percentage back to dollars", () => {
    const startingBalance = 3_000_000
    const dailyLoss = convertDailyLossUnit({ dailyLoss: 550.01, startingBalance })
    const limit = { ...rule, dailyLoss, startingBalance }
    expect(formatDailyLoss(limit, "en")).toBe("0.018334% ($550.01)")
    expect(convertDailyLossUnit(limit)).toBe(550.01)
  })

  it("preserves no daily limit when switching units in either direction", () => {
    const percent = convertDailyLossUnit({ dailyLoss: 0, startingBalance: 50_000 })
    expect(percent).toBeNull()
    expect(convertDailyLossUnit({ ...rule, dailyLoss: percent })).toBeNull()
    expect(convertDailyLossUnit({ ...rule, dailyLoss: 0 })).toBeNull()
  })

  it.each([
    [1.03, 260.075, 260.08],
    [1.01, 255.025, 255.03],
  ])("rounds half cents consistently in the preview and conversion for %s percent", (dailyLoss, amount, rounded) => {
    const limit = { ...rule, dailyLoss, startingBalance: 25_250 }
    expect(dailyLossAmount(limit)).toBe(amount)
    expect(formatDailyLoss(limit, "en")).toBe(`${dailyLoss}% ($${rounded})`)
    expect(convertDailyLossUnit(limit)).toBe(rounded)
  })
})
