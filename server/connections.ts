import 'server-only'
import type { Prisma } from '@/prisma/generated/prisma/client'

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
  db: Pick<Prisma.TransactionClient, 'account'> = prisma,
): Promise<Map<string, string>> {
  const uniqueNumbers = [...new Set(accountNumbers.filter(Boolean))]
  const accountIdByNumber = new Map<string, string>()

  if (uniqueNumbers.length === 0) {
    return accountIdByNumber
  }

  for (const number of uniqueNumbers) {
    const account = await db.account.upsert({
      where: {
        number_userId: {
          number,
          userId,
        },
      },
      update: connectionId
        ? { connectionId }
        : {},
      create: {
        number,
        userId,
        ...(connectionId ? { connectionId } : {}),
      },
      select: { id: true, number: true },
    })
    accountIdByNumber.set(account.number, account.id)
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
}, db: Pick<Prisma.TransactionClient, 'connection'> = prisma) {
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

  return db.connection.upsert({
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
