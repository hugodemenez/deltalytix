import { describe, expect, it, vi } from "vitest"
import {
  consumeUnusedOAuthCodesForUserApp,
  revokePriorOAuthTokensForUserApp,
} from "./revoke-prior-oauth-grants"

const userId = "user_1"
const appId = "app_only"
const now = new Date("2026-10-17T12:00:00.000Z")

describe("revokePriorOAuthTokensForUserApp", () => {
  it.each([2, 0])("revokes %i active token rows scoped to the given user and app", async (count) => {
    const updateMany = vi.fn().mockResolvedValue({ count })

    await expect(
      revokePriorOAuthTokensForUserApp({ oAuthAccessToken: { updateMany } }, { userId, appId, now }),
    ).resolves.toEqual({ revokedTokens: count })

    expect(updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { userId, appId, revokedAt: null },
      data: { revokedAt: now },
    })
  })
})

describe("consumeUnusedOAuthCodesForUserApp", () => {
  it.each([1, 0])("consumes %i unused codes scoped to the given user and app", async (count) => {
    const updateMany = vi.fn().mockResolvedValue({ count })

    await expect(
      consumeUnusedOAuthCodesForUserApp({ oAuthAuthorizationCode: { updateMany } }, { userId, appId, now }),
    ).resolves.toEqual({ consumedCodes: count })

    expect(updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { userId, appId, consumedAt: null },
      data: { consumedAt: now },
    })
  })
})
