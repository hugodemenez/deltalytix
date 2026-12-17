import { describe, expect, it } from "vitest"
import { normalizeTemplateConfig } from "./custom-propfirm-templates-store"

describe("daily loss in custom templates", () => {
  it("preserves legacy dollar limits when migrating saved templates", () => {
    expect(normalizeTemplateConfig({ propfirm: "Legacy", dailyLoss: 550 })).toMatchObject({
      dailyLoss: 550, dailyLossUnit: "amount",
    })
  })

  it("preserves percentage units and clamps invalid percentages", () => {
    const config = { propfirm: "Custom", dailyLoss: 4, dailyLossUnit: "percent" }
    expect(normalizeTemplateConfig(config)).toMatchObject(config)
    expect(normalizeTemplateConfig({ ...config, dailyLoss: 125 })?.dailyLoss).toBe(100)
  })
})
