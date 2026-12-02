'use server'

import { encryptConnectionToken } from '@/lib/connection-token-crypto'
import { defaultDailySyncTime } from '@/lib/daily-sync-schedule'
import { prisma } from '@/lib/prisma'
import { sortAccountNumbersForLock } from '@/lib/account-lock-order'
import { supportsDailySync } from '@/app/[locale]/dashboard/connections/daily-sync-services'

/**
 * Upsert trading accounts by number and optionally attach them to a Connection.
 * Returns a map of accountNumber → Account.id for dual-writing Trade.accountId.
 */
export async function upsertAccountsForNumbers(
  userId: string,
  accountNumbers: string[],
  connectionId?: string | null,
  options?: {
    reassignConnection?: boolean
    attachedNumbers?: string[]
    client?: typeof prisma
  },
): Promise<Map<string, string>> {
  const uniqueNumbers = [...new Set(accountNumbers.filter(Boolean))]
  const accountIdByNumber = new Map<string, string>()
  const reassignConnection = options?.reassignConnection !== false
  const db = options?.client ?? prisma

  if (uniqueNumbers.length === 0) {
    return accountIdByNumber
  }

  // Lock each account in a stable order so overlapping upserts cannot
  // deadlock each other.
  const lockedNumbers = sortAccountNumbersForLock(uniqueNumbers)

  const upsertOne = async (tx: typeof prisma, number: string) => {
    const locked = await tx.$queryRaw<
      Array<{ id: string; connectionId: string | null }>
    >`
      SELECT id, "connectionId"
      FROM "Account"
      WHERE number = ${number} AND "userId" = ${userId}
      FOR UPDATE
    `
    let account: { id: string; number: string; connectionId: string | null }
    let previousConnectionId = locked[0]?.connectionId ?? null
    let created = false

    if (!locked[0]) {
      try {
        // Nested transaction is a savepoint so a P2002 unique conflict
        // does not abort the outer transaction (SQLSTATE 25P02).
        account = await tx.$transaction(async (inner) =>
          inner.account.create({
            data: {
              number,
              userId,
              ...(connectionId ? { connectionId } : {}),
            },
            select: { id: true, number: true, connectionId: true },
          }),
        )
        created = true
        previousConnectionId = null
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
        previousConnectionId = row.connectionId
        created = false
      }
    } else {
      account = { ...locked[0], number }
    }
    if (
      !created &&
      reassignConnection &&
      connectionId &&
      previousConnectionId !== connectionId
    ) {
      account = await tx.account.update({
        where: { id: account.id },
        data: { connectionId },
        select: { id: true, number: true, connectionId: true },
      })
    }

    let attached = false
    if (connectionId) {
      if (created && account.connectionId === connectionId) {
        attached = true
      } else if (!reassignConnection && account.connectionId == null) {
        const updated = await tx.account.updateMany({
          where: { id: account.id, connectionId: null },
          data: { connectionId },
        })
        attached = updated.count > 0
      } else if (
        reassignConnection &&
        previousConnectionId !== connectionId &&
        account.connectionId === connectionId
      ) {
        attached = true
      }
    }
    return { id: account.id, number: account.number, attached }
  }

  for (const number of lockedNumbers) {
    const result = options?.client
      ? await upsertOne(db, number)
      : await prisma.$transaction((tx) => upsertOne(tx as typeof prisma, number))
    if (result.attached) options?.attachedNumbers?.push(result.number)
    accountIdByNumber.set(result.number, result.id)
  }

  return accountIdByNumber
}


/**
 * Delete a connection after detaching its accounts in C-collation
 * number order. Do not lock Account and Synchronization in the same
 * transaction: attach/sync lock Synchronization first, then Account,
 * and fill inserts take Account then Synchronization KEY SHARE.
 *
 * Phase 1 locks current accounts, nulls only those IDs, and commits.
 * Phase 2 locks the connection, and deletes it only if no accounts
 * still point at it. If a concurrent attach re-links a row, release
 * the connection lock and retry phase 1 instead of updating or
 * cascading rows that were not locked in order.
 */
export async function deleteConnectionDetachingAccounts(params: {
  userId: string
  connectionId: string
}): Promise<void> {
  const { userId, connectionId } = params
  const maxAttempts = 8
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const outcome = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT a.id
        FROM "Account" AS a
        WHERE a."connectionId" = ${connectionId}
          AND a."userId" = ${userId}
        ORDER BY a.number COLLATE "C"
        FOR UPDATE
      `
      if (locked.length > 0) {
        await tx.account.updateMany({
          where: {
            id: { in: locked.map((row) => row.id) },
            userId,
            connectionId,
          },
          data: { connectionId: null },
        })
        return "detached" as const
      }
      const connection = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM "Synchronization"
        WHERE id = ${connectionId}
          AND "userId" = ${userId}
        FOR UPDATE
      `
      if (connection.length === 0) return "deleted" as const
      const leftover = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT a.id
        FROM "Account" AS a
        WHERE a."connectionId" = ${connectionId}
          AND a."userId" = ${userId}
      `
      if (leftover.length > 0) return "retry" as const
      await tx.connection.delete({
        where: { id: connectionId },
      })
      return "deleted" as const
    })
    if (outcome === "deleted") return
  }
  throw new Error("Failed to delete connection after detaching accounts")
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
