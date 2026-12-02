'use server'

import { encryptConnectionToken } from '@/lib/connection-token-crypto'
import { defaultDailySyncTime } from '@/lib/daily-sync-schedule'
import { prisma } from '@/lib/prisma'
import { supportsDailySync } from '@/app/[locale]/dashboard/connections/daily-sync-services'

/**
 * Upsert trading accounts by number and optionally attach them to a Connection.
 * Returns a map of accountNumber → Account.id for dual-writing Trade.accountId.
 */
export async function upsertAccountsForNumbers(
  userId: string,
  accountNumbers: string[],
  connectionId?: string | null,
  options?: { reassignConnection?: boolean; attachedNumbers?: string[] },
): Promise<Map<string, string>> {
  const uniqueNumbers = [...new Set(accountNumbers.filter(Boolean))]
  const accountIdByNumber = new Map<string, string>()
  const reassignConnection = options?.reassignConnection !== false

  if (uniqueNumbers.length === 0) {
    return accountIdByNumber
  }

  // Lock each account in a stable order so overlapping upserts cannot
  // mis-attribute a concurrent attach, and cannot deadlock each other.
  uniqueNumbers.sort()

  for (const number of uniqueNumbers) {
    const result = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ id: string; connectionId: string | null }>
      >`
        SELECT id, "connectionId"
        FROM "Account"
        WHERE number = ${number} AND "userId" = ${userId}
        FOR UPDATE
      `
      let existing = locked[0] ?? null
      let previousConnectionId = existing?.connectionId ?? null

      let account: { id: string; number: string; connectionId: string | null }
      try {
        account = await tx.account.upsert({
          where: {
            number_userId: {
              number,
              userId,
            },
          },
          // Keep a non-empty update so Prisma emits INSERT ... ON CONFLICT.
          // An in-flight sync can pass reassignConnection: false to avoid
          // undoing a relink. OAuth / explicit link keep the default and
          // may take over an account from an expired connection.
          update:
            reassignConnection && connectionId
              ? { connectionId }
              : { number },
          create: {
            number,
            userId,
            ...(connectionId ? { connectionId } : {}),
          },
          select: { id: true, number: true, connectionId: true },
        })
      } catch (error) {
        if ((error as { code?: string }).code !== "P2002") throw error
        const conflicted = await tx.$queryRaw<
          Array<{ id: string; number: string; connectionId: string | null }>
        >`
          SELECT id, number, "connectionId"
          FROM "Account"
          WHERE number = ${number} AND "userId" = ${userId}
          FOR UPDATE
        `
        const row = conflicted[0]
        if (!row) throw error
        account = row
        existing = row
        previousConnectionId = row.connectionId
      }

      let attached = false
      if (connectionId) {
        if (!reassignConnection && account.connectionId == null) {
          // Only attach if the row is still unowned. A relink that commits
          // between the upsert read and this write must not be overwritten.
          const updated = await tx.account.updateMany({
            where: { id: account.id, connectionId: null },
            data: { connectionId },
          })
          attached = updated.count > 0
        } else if (
          reassignConnection
            ? previousConnectionId !== connectionId
            : !existing && account.connectionId === connectionId
        ) {
          attached = true
        }
      }
      return { id: account.id, number: account.number, attached }
    })
    // Record immediately so a later account in this loop can fail and the
    // caller can still roll back only the links this call created.
    if (result.attached) options?.attachedNumbers?.push(result.number)
    accountIdByNumber.set(result.number, result.id)
  }

  return accountIdByNumber
}

/**
 * Ensure a Connection row exists for a broker sync service.
 */
export async function ensureConnection(params: {
  userId: string
  service: string
  externalId: string
  token?: string | null
  tokenExpiresAt?: Date | null
  environment?: string
  lastSyncedAt?: Date
  dailySyncTime?: Date | null
  includedFeeTypes?: unknown
}) {
  const {
    userId,
    service,
    externalId,
    token,
    tokenExpiresAt,
    environment = 'demo',
    lastSyncedAt = new Date(),
    dailySyncTime,
    includedFeeTypes,
  } = params

  const encryptedToken =
    token !== undefined ? encryptConnectionToken(token) : undefined

  return prisma.connection.upsert({
    where: {
      userId_service_externalId: {
        userId,
        service,
        externalId,
      },
    },
    update: {
      lastSyncedAt,
      ...(encryptedToken !== undefined ? { token: encryptedToken } : {}),
      ...(tokenExpiresAt !== undefined ? { tokenExpiresAt } : {}),
      ...(dailySyncTime !== undefined ? { dailySyncTime } : {}),
      ...(includedFeeTypes !== undefined
        ? { includedFeeTypes: includedFeeTypes as object }
        : {}),
      environment,
    },
    create: {
      userId,
      service,
      externalId,
      lastSyncedAt,
      token: encryptedToken ?? null,
      tokenExpiresAt: tokenExpiresAt ?? null,
      // Daily end-of-day sync for new connections of schedulable services.
      // Create-only, so an existing row — including one switched to manual —
      // is left untouched. A caller-supplied time wins.
      dailySyncTime:
        dailySyncTime != null
          ? dailySyncTime
          : supportsDailySync(service)
            ? defaultDailySyncTime()
            : null,
      includedFeeTypes: includedFeeTypes as object | undefined,
      environment,
    },
  })
}

export async function getConnectionsForUser(userId: string) {
  return prisma.connection.findMany({
    where: { userId },
    include: {
      accounts: {
        // An account row can point at this connection without sharing its
        // user. Never return that row from a user-scoped read.
        where: { userId },
        select: {
          id: true,
          number: true,
          propfirm: true,
          connectionId: true,
          createdAt: true,
        },
      },
    },
    orderBy: [{ service: 'asc' }, { createdAt: 'asc' }],
  })
}
