import { expect, it, vi } from "vitest"
import { pkceS256Challenge, sha256 } from "@/lib/api/tokens"

const { prisma, redirect } = vi.hoisted(() => ({
  prisma: {
    oAuthApp: { findUnique: vi.fn() },
    oAuthAuthorizationCode: { create: vi.fn(), updateMany: vi.fn() },
    oAuthAccessToken: { updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
  redirect: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({ prisma }))
vi.mock("next/navigation", () => ({ redirect }))
vi.mock("next/headers", () => ({ headers: async () => new Headers() }))
vi.mock("@/server/auth", () => ({ createClient: vi.fn() }))
vi.mock("@/lib/api/db-user", () => ({ resolveDbUserId: async () => "user" }))

import { approveAuthorizationAction } from "./actions"

it("supersedes unused codes in one transaction and preserves existing tokens at re-consent", async () => {
  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    oAuthAuthorizationCode: {
      create: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    oAuthAccessToken: prisma.oAuthAccessToken,
  }
  prisma.$transaction.mockImplementation(async (run) => run(tx))
  const redirectUri = "https://client.test/callback"
  const challenge = pkceS256Challenge("verifier")
  prisma.oAuthApp.findUnique.mockResolvedValue({
    id: "app",
    redirectUris: [redirectUri],
    scopes: ["trades:read"],
    tokenEndpointAuthMethod: "none",
  })
  const form = new FormData()
  form.set("client_id", "dltx_app_test")
  form.set("redirect_uri", redirectUri)
  form.set("scope", "trades:read")
  form.set("code_challenge", challenge)
  form.set("code_challenge_method", "S256")

  await approveAuthorizationAction(form)

  expect(redirect).toHaveBeenCalledTimes(1)
  const destination = new URL(redirect.mock.calls[0][0])
  const code = destination.searchParams.get("code")
  expect(code).toMatch(/^dltx_ac_/)
  expect(tx.oAuthAuthorizationCode.create).toHaveBeenCalledExactlyOnceWith({
    data: {
      codeHash: sha256(code!),
      appId: "app",
      userId: "user",
      scopes: ["trades:read"],
      redirectUri,
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
      resource: null,
      expiresAt: expect.any(Date),
    },
  })
  expect(prisma.$transaction).toHaveBeenCalledTimes(1)
  expect(tx.$executeRaw).toHaveBeenCalledExactlyOnceWith(expect.any(Array), "oauth-grant:user:app")
  expect(tx.$executeRaw).toHaveBeenCalledBefore(tx.oAuthAuthorizationCode.updateMany)
  expect(tx.oAuthAuthorizationCode.updateMany).toHaveBeenCalledExactlyOnceWith({
    where: { userId: "user", appId: "app", consumedAt: null },
    data: { consumedAt: expect.any(Date) },
  })
  expect(tx.oAuthAuthorizationCode.updateMany).toHaveBeenCalledBefore(tx.oAuthAuthorizationCode.create)
  expect(prisma.oAuthAccessToken.updateMany).not.toHaveBeenCalled()
  expect(prisma.oAuthAuthorizationCode.create).not.toHaveBeenCalled()
  expect(prisma.oAuthAuthorizationCode.updateMany).not.toHaveBeenCalled()
})
