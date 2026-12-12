import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Resend } from "resend"
import { RESEND_MISSING_KEY_WARNING, getResendClient } from "./resend"

const ORIGINAL_KEY = process.env.RESEND_API_KEY

describe("getResendClient", () => {
  let warn: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  })

  afterEach(() => {
    warn.mockRestore()
    if (ORIGINAL_KEY === undefined) {
      delete process.env.RESEND_API_KEY
    } else {
      process.env.RESEND_API_KEY = ORIGINAL_KEY
    }
  })

  it("returns a Resend client when RESEND_API_KEY is set", () => {
    process.env.RESEND_API_KEY = "re_test_key"
    const client = getResendClient()
    expect(client).toBeInstanceOf(Resend)
    expect(warn).not.toHaveBeenCalled()
  })

  it("returns null and warns instead of throwing when the key is unset", () => {
    delete process.env.RESEND_API_KEY
    expect(getResendClient()).toBeNull()
    expect(warn).toHaveBeenCalledWith(RESEND_MISSING_KEY_WARNING)
  })

  it("returns null and warns when the key is empty", () => {
    process.env.RESEND_API_KEY = ""
    expect(getResendClient()).toBeNull()
    expect(warn).toHaveBeenCalledWith(RESEND_MISSING_KEY_WARNING)
  })

  it("shows the old top-level pattern throws without a key", () => {
    delete process.env.RESEND_API_KEY
    expect(() => new Resend(process.env.RESEND_API_KEY)).toThrow(
      /Missing API key/,
    )
  })
})
