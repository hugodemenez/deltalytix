import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { oauthError } from "@/lib/api/errors"
import {
  authenticateOAuthClient,
  InvalidOAuthRequestBody,
  readOAuthFormOrJson,
  resolveClientCredentials,
} from "@/lib/api/oauth-client"
import {
  setPublicApiRequestLogContext,
  type OAuthGrantFailureReason,
} from "@/lib/api/request-log"
import { lockOAuthUserAppGrant, revokePriorOAuthTokensForUserApp } from "@/lib/api/revoke-prior-oauth-grants"
import { withPublicApiRequestLog } from "@/lib/api/with-request-log"
import { getOAuthIssuer } from "@/lib/agent-discovery/metadata"
import { isPublicOAuthClient } from "@/lib/api/oauth-pkce"
import {
  canonicalMcpResource,
  resourceIndicatorProblem,
} from "@/lib/api/oauth-resource"
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_ROTATION_GRACE_SECONDS,
  accessTokenExpiresAt,
  generateAccessToken,
  generateRefreshToken,
  pkceS256Challenge,
  refreshTokenExpiresAt,
  sha256,
} from "@/lib/api/tokens"

// RFC 6749 §5.1: responses carrying tokens must not be cached.
const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" }

/** Thrown inside the token transaction when another exchange won the race. */
class AuthorizationCodeAlreadyUsed extends Error {}

function invalidGrant(reason: OAuthGrantFailureReason, description: string) {
  setPublicApiRequestLogContext({ errorReason: reason })
  return oauthError(400, "invalid_grant", description)
}

function invalidAuthorizationCode(reason: OAuthGrantFailureReason) {
  return invalidGrant(reason, "Invalid or expired authorization code")
}

function invalidRefreshToken(reason: OAuthGrantFailureReason) {
  return invalidGrant(reason, "Invalid or expired refresh token")
}

async function postHandler(request: NextRequest) {
  try {
    const body = await readOAuthFormOrJson(request)
    const credentials = resolveClientCredentials(request, body)
    const grantType = body.grant_type

    if (credentials.clientId) {
      setPublicApiRequestLogContext({
        tokenType: "client",
        clientId: credentials.clientId,
      })
    }

    if (grantType === "authorization_code") {
      const { code, redirect_uri, code_verifier } = body
      if (!code || !redirect_uri || !credentials.clientId) {
        return oauthError(
          400,
          "invalid_request",
          "code, redirect_uri, and client_id are required",
        )
      }

      const app = await authenticateOAuthClient(credentials)
      if (!app) {
        return oauthError(401, "invalid_client", "Invalid client credentials")
      }

      setPublicApiRequestLogContext({
        tokenType: "client",
        appId: app.id,
        clientId: app.clientId,
      })

      const pending = await prisma.oAuthAuthorizationCode.findUnique({
        where: { codeHash: sha256(code) },
      })

      if (!pending) return invalidAuthorizationCode("unknown")
      if (pending.appId !== app.id) return invalidAuthorizationCode("client_mismatch")
      if (pending.consumedAt) return invalidAuthorizationCode("consumed")
      if (pending.expiresAt.getTime() <= Date.now()) {
        return invalidAuthorizationCode("expired")
      }
      if (pending.redirectUri !== redirect_uri) {
        return invalidAuthorizationCode("redirect_uri_mismatch")
      }

      setPublicApiRequestLogContext({ userId: pending.userId })

      if (isPublicOAuthClient(app) && !pending.codeChallenge) {
        return invalidAuthorizationCode("pkce")
      }

      if (pending.codeChallenge) {
        const method = pending.codeChallengeMethod || "S256"
        if (
          !code_verifier ||
          method !== "S256" ||
          pkceS256Challenge(code_verifier) !== pending.codeChallenge
        ) {
          return invalidAuthorizationCode("pkce")
        }
      }

      const issuer = getOAuthIssuer(request)
      const requestedResource = body.resource?.trim()
      if (requestedResource) {
        if (
          resourceIndicatorProblem(requestedResource, issuer) ||
          !pending.resource ||
          pending.resource !== canonicalMcpResource(issuer)
        ) {
          return oauthError(
            400,
            "invalid_target",
            "resource does not match the authorization request",
          )
        }
      }

      const accessToken = generateAccessToken()
      const refreshToken = generateRefreshToken()
      const scopes = pending.scopes
      const audience = pending.resource

      // Burn the code and mint the tokens together. `updateMany` filtered on
      // `consumedAt: null` makes the burn a single conditional write, so two
      // concurrent exchanges of one code cannot both pass; the transaction then
      // makes sure a code is never left consumed with no tokens issued.
      try {
        await prisma.$transaction(async (tx) => {
          await lockOAuthUserAppGrant(tx, { userId: pending.userId, appId: app.id })
          const consumed = await tx.oAuthAuthorizationCode.updateMany({
            where: { id: pending.id, consumedAt: null },
            data: { consumedAt: new Date() },
          })

          if (consumed.count === 0) {
            throw new AuthorizationCodeAlreadyUsed()
          }

          await revokePriorOAuthTokensForUserApp(tx, {
            userId: pending.userId,
            appId: app.id,
          })

          await tx.oAuthAccessToken.create({
            data: {
              tokenHash: sha256(accessToken),
              refreshTokenHash: sha256(refreshToken),
              appId: app.id,
              userId: pending.userId,
              scopes,
              expiresAt: accessTokenExpiresAt(),
              refreshTokenExpiresAt: refreshTokenExpiresAt(),
              resource: audience,
            },
          })
        })
      } catch (error) {
        if (error instanceof AuthorizationCodeAlreadyUsed) {
          return invalidAuthorizationCode("consumed")
        }
        throw error
      }

      return NextResponse.json({
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_TTL_SECONDS,
        refresh_token: refreshToken,
        scope: scopes.join(" "),
      }, { headers: NO_STORE })
    }

    if (grantType === "refresh_token") {
      const { refresh_token } = body
      if (!refresh_token || !credentials.clientId) {
        return oauthError(
          400,
          "invalid_request",
          "refresh_token and client_id are required",
        )
      }

      const app = await authenticateOAuthClient(credentials)
      if (!app) {
        return oauthError(401, "invalid_client", "Invalid client credentials")
      }

      setPublicApiRequestLogContext({
        tokenType: "client",
        appId: app.id,
        clientId: app.clientId,
      })

      const hash = sha256(refresh_token)
      const refreshResource = body.resource?.trim()

      for (let attempt = 0; attempt < 2; attempt++) {
        const existing = await prisma.oAuthAccessToken.findFirst({
          where: {
            OR: [{ refreshTokenHash: hash }, { previousRefreshTokenHash: hash }],
          },
        })

        if (!existing) {
          return invalidRefreshToken(attempt === 0 ? "unknown" : "rotation_race")
        }
        if (existing.appId !== app.id) return invalidRefreshToken("client_mismatch")
        if (existing.revokedAt) return invalidRefreshToken("revoked")

        const now = new Date()
        if (
          !existing.refreshTokenExpiresAt ||
          existing.refreshTokenExpiresAt.getTime() <= now.getTime()
        ) {
          return invalidRefreshToken("expired")
        }

        setPublicApiRequestLogContext({ userId: existing.userId })

        const usingPreviousToken = existing.refreshTokenHash !== hash
        if (
          usingPreviousToken &&
          (!existing.rotatedAt ||
            now.getTime() - existing.rotatedAt.getTime() >
              REFRESH_TOKEN_ROTATION_GRACE_SECONDS * 1000)
        ) {
          return invalidRefreshToken("reused")
        }

        if (refreshResource) {
          const issuer = getOAuthIssuer(request)
          if (
            resourceIndicatorProblem(refreshResource, issuer) ||
            existing.resource !== canonicalMcpResource(issuer)
          ) {
            return oauthError(400, "invalid_target", "resource does not match this token")
          }
        }

        const accessToken = generateAccessToken()
        const refreshToken = generateRefreshToken()

        // A grace retry replaces the previous slot with the current hash,
        // so the presented old hash can only be used once. Concurrent
        // writers must match the slots they read, then re-read on a lost race.
        const rotated = await prisma.oAuthAccessToken.updateMany({
          where: {
            id: existing.id,
            refreshTokenHash: existing.refreshTokenHash,
            ...(usingPreviousToken ? { previousRefreshTokenHash: hash } : {}),
            revokedAt: null,
          },
          data: {
            tokenHash: sha256(accessToken),
            refreshTokenHash: sha256(refreshToken),
            previousRefreshTokenHash: existing.refreshTokenHash,
            rotatedAt: now,
            expiresAt: accessTokenExpiresAt(now),
            refreshTokenExpiresAt: refreshTokenExpiresAt(now),
            lastUsedAt: now,
          },
        })

        if (rotated.count === 0) continue

        return NextResponse.json({
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: ACCESS_TOKEN_TTL_SECONDS,
          refresh_token: refreshToken,
          scope: existing.scopes.join(" "),
        }, { headers: NO_STORE })
      }

      return invalidRefreshToken("rotation_race")
    }

    return oauthError(400, "unsupported_grant_type", "Unsupported grant_type")
  } catch (error) {
    if (error instanceof InvalidOAuthRequestBody) {
      return oauthError(400, "invalid_request", error.message)
    }
    console.error("[oauth/token]", error)
    return oauthError(500, "server_error", "Unexpected server error")
  }
}

export const POST = withPublicApiRequestLog(postHandler)
