import { describe, expect, it, vi } from "vitest"
import {
  consumeUnusedOAuthCodesForUserApp,
  lockOAuthUserAppGrant,
  revokePriorOAuthTokensForUserApp,
} from "./revoke-prior-oauth-grants"

const userId = "user_1"
const appId = "app_only"
const now = new Date("2026-10-17T12:00:00.000Z")

describe("lockOAuthUserAppGrant", () => {
  it("binds the user and app lock key as a parameter", async () => {
    const tx = { $executeRaw: vi.fn().mockResolvedValue(0) }

    await lockOAuthUserAppGrant(tx, { userId, appId })

    expect(tx.$executeRaw).toHaveBeenCalledExactlyOnceWith(
      ["SELECT pg_advisory_xact_lock(hashtextextended(", ", 0))"],
      `oauth-grant:${userId}:${appId}`,
    )
  })
})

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
