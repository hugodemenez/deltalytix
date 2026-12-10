type RevokePriorOAuthTokensDb = {
  oAuthAccessToken: {
    updateMany: (args: {
      where: {
        userId: string
        appId: string
        revokedAt: null
      }
      data: { revokedAt: Date }
    }) => Promise<{ count: number }>
  }
}

type ConsumeUnusedOAuthCodesDb = {
  oAuthAuthorizationCode: {
    updateMany: (args: {
      where: {
        userId: string
        appId: string
        consumedAt: null
      }
      data: { consumedAt: Date }
    }) => Promise<{ count: number }>
  }
}

type UserAppGrant = { userId: string; appId: string }
type UserAppGrantParams = UserAppGrant & { now?: Date }

/**
 * Lock before any other transaction statement in approval and code exchange.
 * Serializing both flows lets the last approval supersede unused codes and the
 * last successful exchange leave exactly one active grant. Taking this lock
 * before any row locks also prevents lock-order cycles between the two flows.
 */
export async function lockOAuthUserAppGrant(
  tx: { $executeRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<unknown> },
  { userId, appId }: UserAppGrant,
): Promise<void> {
  const key = "oauth-grant:" + userId + ":" + appId
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`
}

/**
 * Revoke prior access and refresh tokens, which share one token row.
 * Call during code exchange so revocation and replacement are atomic.
 */
export async function revokePriorOAuthTokensForUserApp(
  db: RevokePriorOAuthTokensDb,
  { userId, appId, now = new Date() }: UserAppGrantParams,
): Promise<{ revokedTokens: number }> {
  const tokens = await db.oAuthAccessToken.updateMany({
    where: { userId, appId, revokedAt: null },
    data: { revokedAt: now },
  })

  return { revokedTokens: tokens.count }
}

/**
 * Consume unused codes superseded by a new approval.
 * Call in the same transaction that creates the new code.
 */
export async function consumeUnusedOAuthCodesForUserApp(
  db: ConsumeUnusedOAuthCodesDb,
  { userId, appId, now = new Date() }: UserAppGrantParams,
): Promise<{ consumedCodes: number }> {
  const codes = await db.oAuthAuthorizationCode.updateMany({
    where: { userId, appId, consumedAt: null },
    data: { consumedAt: now },
  })

  return { consumedCodes: codes.count }
}
