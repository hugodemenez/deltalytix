import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { oauthError } from "@/lib/api/errors"
import { REFRESH_TOKEN_ROTATION_GRACE_SECONDS, sha256 } from "@/lib/api/tokens"
import {
  authenticateOAuthClient,
  InvalidOAuthRequestBody,
  readOAuthFormOrJson,
  resolveClientCredentials,
} from "@/lib/api/oauth-client"
import { setPublicApiRequestLogContext } from "@/lib/api/request-log"
import { withPublicApiRequestLog } from "@/lib/api/with-request-log"

async function postHandler(request: NextRequest) {
  try {
    const body = await readOAuthFormOrJson(request)
    const credentials = resolveClientCredentials(request, body)
    const { token } = body

    if (credentials.clientId) {
      setPublicApiRequestLogContext({
        tokenType: "client",
        clientId: credentials.clientId,
      })
    }

    const app = await authenticateOAuthClient(credentials)
    if (!app) {
      return oauthError(401, "invalid_client", "Client authentication failed")
    }

    setPublicApiRequestLogContext({
      tokenType: "client",
      appId: app.id,
      clientId: app.clientId,
    })

    if (!token) {
      return oauthError(400, "invalid_request", "token is required")
    }

    // RFC 7009: a token that is unknown or belongs to another client is still 200.
    const hash = sha256(token)
    // Resolve the credential to the grant row first and revoke by id, so a
    // concurrent rotation that moves the hash between slots cannot make the
    // revoke match nothing.
    const grant = await prisma.oAuthAccessToken.findFirst({
      where: {
        appId: app.id,
        OR: [
          { tokenHash: hash },
          { refreshTokenHash: hash },
          {
            // A spent token only identifies its grant during the same window
            // in which /token still accepts it.
            previousRefreshTokenHash: hash,
            rotatedAt: {
              gte: new Date(Date.now() - REFRESH_TOKEN_ROTATION_GRACE_SECONDS * 1000),
            },
          },
        ],
        revokedAt: null,
      },
      select: { id: true },
    })
    if (grant) {
      await prisma.oAuthAccessToken.updateMany({
        where: { id: grant.id, revokedAt: null },
        data: { revokedAt: new Date() },
      })
    }
  } catch (error) {
    if (error instanceof InvalidOAuthRequestBody) {
      return oauthError(400, "invalid_request", error.message)
    }
    console.error("[oauth/revoke]", error)
    return oauthError(500, "server_error", "Unexpected server error")
  }

  return new NextResponse(null, { status: 200 })
}

export const POST = withPublicApiRequestLog(postHandler)
