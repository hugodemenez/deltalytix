import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { pkceS256Challenge, sha256 } from "@/lib/api/tokens"

const prisma = vi.hoisted(() => ({
  oAuthApp: { findUnique: vi.fn() },
  oAuthAccessToken: { findFirst: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  oAuthAuthorizationCode: { findUnique: vi.fn(), updateMany: vi.fn() },
  $transaction: vi.fn(),
  $executeRaw: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({ prisma }))

import { POST } from "./route"
import { POST as revoke } from "../revoke/route"

const clientId = "dltx_app_test"
const appId = "app"
const userId = "user"
const original = "dltx_rt_original"
const code = "dltx_ac_pending"
const verifier = "test-verifier"
const redirectUri = "https://client.test/callback"
const now = new Date("2026-12-10T21:00:00Z")

type Token = {
  id: string
  appId: string
  userId: string
  scopes: string[]
  tokenHash: string
  refreshTokenHash: string
  previousRefreshTokenHash: string | null
  rotatedAt: Date | null
  revokedAt: Date | null
  refreshTokenExpiresAt: Date | null
}

type Code = {
  id: string
  appId: string
  userId: string
  codeHash: string
  scopes: string[]
  redirectUri: string
  expiresAt: Date
  consumedAt: Date | null
  codeChallenge: string
  codeChallengeMethod: string
  resource: null
}

type Where<T> = {
  [K in keyof T]?: T[K] | { gt: Date } | { gte: Date }
} & { OR?: Where<T>[] }

function matches<T extends object>(row: T, { OR, ...fields }: Where<T>): boolean {
  return (
    Object.entries(fields).every(([key, value]) => {
      const actual = row[key as keyof T]
      if (value && typeof value === "object" && "gt" in value) {
        return actual instanceof Date && value.gt instanceof Date && actual > value.gt
      }
      if (value && typeof value === "object" && "gte" in value) {
        return actual instanceof Date && value.gte instanceof Date && actual >= value.gte
      }
      return actual === value
    }) &&
    (!OR || OR.some((condition) => matches(row, condition)))
  )
}

function updateMany<T extends object>(rows: T[], where: Where<T>, data: Partial<T>) {
  const matching = rows.filter((row) => matches(row, where))
  for (const row of matching) Object.assign(row, data)
  return { count: matching.length }
}

function request(body: Record<string, string>, endpoint = "token") {
  return new NextRequest(`https://example.test/api/oauth/${endpoint}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_id: clientId, ...body }),
  })
}

function refresh(token = original, resource?: string) {
  return POST(request({
    grant_type: "refresh_token",
    refresh_token: token,
    ...(resource ? { resource } : {}),
  }))
}

function exchange(codeVerifier = verifier) {
  return POST(request({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  }))
}

function expectNoStore(response: Response) {
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(response.headers.get("pragma")).toBe("no-cache")
}

async function expectInvalidGrant(response: Response, reason: string, grant = "refresh token") {
  expect(response.status).toBe(400)
  expectNoStore(response)
  expect(await response.json()).toEqual({
    error: "invalid_grant",
    error_description: `Invalid or expired ${grant}`,
  })
  const line = String(vi.mocked(console.info).mock.lastCall?.[0])
  expect(JSON.parse(line)).toMatchObject({ errorCode: "invalid_grant", errorReason: reason })
  expect(line).not.toContain(original)
  expect(line).not.toContain(sha256(original))
  expect(line).not.toContain(code)
  expect(line).not.toContain(sha256(code))
}

describe("POST /api/oauth/token", () => {
  let tokens: Token[]
  let codes: Code[]

  beforeEach(() => {
    vi.resetAllMocks()
    vi.spyOn(console, "info").mockImplementation(() => undefined)
    vi.useFakeTimers()
    vi.setSystemTime(now)

    tokens = [{
      id: "token",
      appId,
      userId,
      scopes: ["trades:read"],
      tokenHash: sha256("dltx_at_original"),
      refreshTokenHash: sha256(original),
      previousRefreshTokenHash: null,
      rotatedAt: null,
      revokedAt: null,
      refreshTokenExpiresAt: new Date("2027-01-01T00:00:00Z"),
    }]
    codes = [{
      id: "code",
      appId,
      userId,
      codeHash: sha256(code),
      scopes: ["trades:read"],
      redirectUri,
      expiresAt: new Date("2026-12-10T21:10:00Z"),
      consumedAt: null,
      codeChallenge: pkceS256Challenge(verifier),
      codeChallengeMethod: "S256",
      resource: null,
    }]

    prisma.oAuthApp.findUnique.mockResolvedValue({
      id: appId, clientId, tokenEndpointAuthMethod: "none", clientSecretHash: null,
    })
    prisma.oAuthAccessToken.findFirst.mockImplementation(async ({ where }) => {
      const row = tokens.find((token) => matches(token, where))
      return row ? { ...row } : null
    })
    prisma.oAuthAccessToken.updateMany.mockImplementation(async ({ where, data }) =>
      updateMany(tokens, where, data),
    )
    prisma.oAuthAccessToken.create.mockImplementation(async ({ data }) => {
      const row: Token = {
        id: "new-token", revokedAt: null, previousRefreshTokenHash: null, rotatedAt: null, ...data,
      }
      tokens.push(row)
      return row
    })
    prisma.oAuthAuthorizationCode.findUnique.mockImplementation(async ({ where }) => {
      const row = codes.find((pending) => matches(pending, where))
      return row ? { ...row } : null
    })
    prisma.oAuthAuthorizationCode.updateMany.mockImplementation(async ({ where, data }) =>
      updateMany(codes, where, data),
    )
    prisma.$executeRaw.mockResolvedValue(0)
    prisma.$transaction.mockImplementation(async (run) => run(prisma))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("rotates the pair and returns scope with no-store headers", async () => {
    const response = await refresh()

    expect(prisma.$executeRaw).not.toHaveBeenCalled()
    expect(response.status).toBe(200)
    expectNoStore(response)
    const body = await response.json()
    expect(body).toEqual({
      access_token: expect.stringMatching(/^dltx_at_/),
      refresh_token: expect.stringMatching(/^dltx_rt_/),
      token_type: "Bearer",
      expires_in: 3600,
      scope: "trades:read",
    })
    expect(body.refresh_token).not.toBe(original)
    expect(tokens[0]).toMatchObject({
      tokenHash: sha256(body.access_token),
      refreshTokenHash: sha256(body.refresh_token),
      previousRefreshTokenHash: sha256(original),
      rotatedAt: now,
    })
  })

  it("logs revoked without including credentials", async () => {
    tokens[0].revokedAt = now
    await expectInvalidGrant(await refresh(), "revoked")
  })

  it("logs unknown for an unrecognized hash", async () => {
    await expectInvalidGrant(await refresh("dltx_rt_unknown"), "unknown")
  })

  it.each([null, now])("logs expired for an unusable expiry (%s)", async (expiry) => {
    tokens[0].refreshTokenExpiresAt = expiry
    await expectInvalidGrant(await refresh(), "expired")
  })

  it("rejects a refresh token that matches the read but is expired when written", async () => {
    const expiredToken = { ...tokens[0], refreshTokenExpiresAt: now }
    prisma.oAuthAccessToken.updateMany.mockImplementationOnce(async ({ where, data }) => {
      tokens[0] = expiredToken
      return updateMany(tokens, where, data)
    })

    await expectInvalidGrant(await refresh(), "expired")
    expect(prisma.oAuthAccessToken.findFirst).toHaveBeenCalledTimes(2)
    expect(prisma.oAuthAccessToken.updateMany).toHaveBeenCalledTimes(1)
    expect(tokens[0].refreshTokenHash).toBe(sha256(original))
    expect(tokens[0].rotatedAt).toBeNull()
  })

  it("logs client_mismatch for a token belonging to another app", async () => {
    tokens[0].appId = "other-app"
    await expectInvalidGrant(await refresh(), "client_mismatch")
  })

  it("rejects mismatched resources before changing either slot", async () => {
    const response = await refresh(original, "https://other.test/mcp")
    expect(response.status).toBe(400)
    expectNoStore(response)
    expect(await response.json()).toMatchObject({ error: "invalid_target" })
    expect(prisma.oAuthAccessToken.updateMany).not.toHaveBeenCalled()
  })

  it("allows one grace retry and keeps the newest token usable", async () => {
    const first = await (await refresh()).json()

    const retryAt = new Date(now.getTime() + 60_000)
    vi.setSystemTime(retryAt)
    const retry = await refresh()
    expect(retry.status).toBe(200)
    expect(prisma.oAuthAccessToken.updateMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: expect.objectContaining({
        previousRefreshTokenHash: sha256(original),
        refreshTokenExpiresAt: { gt: retryAt },
        rotatedAt: { gte: now },
      }),
    }))
    const newest = await retry.json()
    expect(newest.refresh_token).not.toBe(first.refresh_token)
    expect(tokens[0].previousRefreshTokenHash).toBe(sha256(first.refresh_token))

    // The displaced hash is absent from both slots on a fresh request.
    await expectInvalidGrant(await refresh(), "unknown")
    expect((await refresh(newest.refresh_token)).status).toBe(200)
  })

  it("rejects a previous token outside grace", async () => {
    expect((await refresh()).status).toBe(200)
    vi.setSystemTime(now.getTime() + 61_000)
    await expectInvalidGrant(await refresh(), "reused")
  })

  it("recovers a concurrent rotation and leaves one current hash", async () => {
    const responses = await Promise.all([refresh(), refresh()])
    expect(responses.map((response) => response.status)).toEqual([200, 200])
    const pairs = await Promise.all(responses.map((response) => response.json()))
    expect(pairs.filter((pair) => sha256(pair.refresh_token) === tokens[0].refreshTokenHash))
      .toHaveLength(1)
    expect(tokens).toHaveLength(1)
  })

  it("allows only one concurrent grace retry", async () => {
    expect((await refresh()).status).toBe(200)
    const responses = await Promise.all([refresh(), refresh()])
    expect(responses.map((response) => response.status).sort()).toEqual([200, 400])
    await expectInvalidGrant(responses.find((response) => response.status === 400)!, "rotation_race")
  })

  it("ignores a spent token presented to revoke after the grace window", async () => {
    const current = await (await refresh()).json()
    vi.setSystemTime(new Date(now.getTime() + 61_000))
    expect((await revoke(request({ token: original }, "revoke"))).status).toBe(200)
    expect(tokens[0].revokedAt).toBeNull()
    expect((await refresh(current.refresh_token)).status).toBe(200)
  })

  it("revokes a grant when the previous token is presented to revoke", async () => {
    const current = await (await refresh()).json()
    expect((await revoke(request({ token: original }, "revoke"))).status).toBe(200)
    await expectInvalidGrant(await refresh(), "revoked")
    await expectInvalidGrant(await refresh(current.refresh_token), "revoked")
  })

  it("consumes only the exchanged code and replaces prior tokens in one transaction", async () => {
    codes.push({ ...codes[0], id: "other-code", codeHash: sha256("other-code") })
    tokens.push({ ...tokens[0], id: "other-token", userId: "other-user" })

    prisma.$transaction.mockImplementationOnce(async (run) => {
      expect(tokens[0].revokedAt).toBeNull()
      expect(codes[0].consumedAt).toBeNull()
      await run(prisma)
      expect(tokens[0].revokedAt).toEqual(now)
      expect(codes.map((pending) => pending.consumedAt)).toEqual([now, null])
      expect(tokens[2].revokedAt).toBeNull()
    })

    expect((await exchange()).status).toBe(200)
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.$executeRaw).toHaveBeenCalledExactlyOnceWith(expect.any(Array), `oauth-grant:${userId}:${appId}`)
    expect(prisma.$executeRaw).toHaveBeenCalledBefore(prisma.oAuthAuthorizationCode.updateMany)
    expect(prisma.oAuthAuthorizationCode.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: codes[0].id, consumedAt: null, expiresAt: { gt: now } },
      data: { consumedAt: now },
    })
    expect(prisma.oAuthAuthorizationCode.updateMany)
      .toHaveBeenCalledBefore(prisma.oAuthAccessToken.updateMany)
    expect(prisma.oAuthAccessToken.updateMany)
      .toHaveBeenCalledBefore(prisma.oAuthAccessToken.create)
    expect(tokens[1].revokedAt).toBeNull()
  })

  it("leaves existing tokens valid when the code verifier is wrong", async () => {
    await expectInvalidGrant(await exchange("wrong-verifier"), "pkce", "authorization code")
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(codes[0].consumedAt).toBeNull()
    expect(tokens[0].revokedAt).toBeNull()
    expect((await refresh()).status).toBe(200)
  })

  it("rejects a code that expires while waiting for the grant lock", async () => {
    prisma.$executeRaw.mockImplementationOnce(async () => {
      vi.setSystemTime(codes[0].expiresAt)
      return 0
    })

    await expectInvalidGrant(await exchange(), "expired", "authorization code")
    expect(prisma.oAuthAuthorizationCode.updateMany).toHaveBeenCalledTimes(1)
    expect(codes[0].consumedAt).toBeNull()
    expect(prisma.oAuthAccessToken.updateMany).not.toHaveBeenCalled()
    expect(prisma.oAuthAccessToken.create).not.toHaveBeenCalled()
  })

  it("leaves existing grants alone when another exchange wins the code burn", async () => {
    prisma.oAuthAuthorizationCode.updateMany.mockResolvedValueOnce({ count: 0 })
    await expectInvalidGrant(await exchange(), "consumed", "authorization code")
    expect(prisma.oAuthAccessToken.updateMany).not.toHaveBeenCalled()
    expect(prisma.oAuthAccessToken.create).not.toHaveBeenCalled()
    expect(tokens[0].revokedAt).toBeNull()
    expect((await refresh()).status).toBe(200)
  })
})
