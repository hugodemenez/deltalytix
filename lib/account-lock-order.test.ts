import { describe, expect, it } from "vitest"
import { compareAccountNumbersForLock, sortAccountNumbersForLock } from "./account-lock-order"

describe("compareAccountNumbersForLock", () => {
  it("matches PostgreSQL COLLATE C for mixed-case ASCII", () => {
    expect(sortAccountNumbersForLock(["a100", "Z100"])).toEqual(["Z100", "a100"])
  })

  it("matches PostgreSQL COLLATE C for emoji vs fullwidth A", () => {
    // UTF-8: "Ａ" is EE BC A1, "😀" is F0 9F 98 80, so "Ａ" < "😀"
    expect(compareAccountNumbersForLock("Ａ", "😀")).toBeLessThan(0)
    expect(sortAccountNumbersForLock(["😀", "Ａ"])).toEqual(["Ａ", "😀"])
  })
})
