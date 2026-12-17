'use server'
import { classifyConnectionError, ConnectionError } from '@/lib/connection-errors'
import { captureServerConnection } from '@/lib/connection-analytics-server'
import { prisma } from "@/lib/prisma"
import { getUserId } from "@/server/auth"
import { Connection } from "@/prisma/generated/prisma/client"
import { toDecryptedConnectionViews } from "@/lib/connection-view"
import { encryptConnectionToken } from "@/lib/connection-token-crypto"
import { capturePostHogEvent } from "@/lib/posthog-server"
import { upsertAccountsForNumbers } from "@/server/connections"
import { invalidateConnectionsPageCache } from "@/app/[locale]/dashboard/connections/data"

/** Upper bound on accounts linked in one call, so a malformed body can't fan out. */
const MAX_LINKED_ACCOUNTS = 500

/**
 * `accountNumbers` reaches this action straight from a request body
 * (`/api/rithmic/synchronizations`), so it is untrusted: keep only non-empty
 * strings and cap the count before it hits the database.
 */
function sanitizeAccountNumbers(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const numbers = value
    .filter((n): n is string => typeof n === 'string' && n.trim().length > 0)
    .map((n) => n.trim())
  return [...new Set(numbers)].slice(0, MAX_LINKED_ACCOUNTS)
}

export async function getRithmicSynchronizations() {
  console.log('CHECKING RITHMIC SYNCHRONIZATIONS')
  const userId = await getUserId()
  const connections = await prisma.connection.findMany({
    where: { userId: userId, service: "rithmic" },
  })
  return toDecryptedConnectionViews(connections)
}

/**
 * Upsert the Rithmic Connection and optionally attach trading accounts so they
 * leave the Connections page "standalone / imported without broker sync" bucket.
 */
export async function setRithmicSynchronization(
  synchronization: Partial<Connection> & {
    accountId?: string
    /** Trading account numbers to attach to this Connection */
    accountNumbers?: string[]
  }
) {
  const userId = await getUserId()
  const service = synchronization.service || 'rithmic'
  const externalId = synchronization.externalId || synchronization.accountId || ''
  try {
    const encryptedToken =
      synchronization.token !== undefined
        ? encryptConnectionToken(synchronization.token)
        : undefined
    const { connection, isNew } = await prisma.$transaction(async (tx) => {
      const existingConnection = await tx.connection.findUnique({
        where: {
          userId_service_externalId: { userId, service, externalId },
        },
        select: { id: true },
      })
      const connection = await tx.connection.upsert({
        where: {
          userId_service_externalId: {
            userId: userId,
            service,
            externalId,
          }
        },
        update: {
          service,
          externalId,
          lastSyncedAt: synchronization.lastSyncedAt || new Date(),
          ...(encryptedToken !== undefined ? { token: encryptedToken } : {}),
          tokenExpiresAt: synchronization.tokenExpiresAt,
          dailySyncTime: synchronization.dailySyncTime,
          environment: synchronization.environment,
          userId: userId,
          includedFeeTypes: undefined, // Rithmic has no fee differentiator
        },
        create: {
          service,
          externalId,
          lastSyncedAt: synchronization.lastSyncedAt || new Date(),
          token: encryptedToken ?? null,
          tokenExpiresAt: synchronization.tokenExpiresAt,
          dailySyncTime: synchronization.dailySyncTime,
          environment: synchronization.environment || 'demo',
          userId: userId,
          includedFeeTypes: undefined, // Rithmic has no fee differentiator
        },
        // This action is called from the client; never send the row back wholesale
        // or the encrypted token crosses the boundary with it.
        select: { id: true },
      })

      const accountNumbers = sanitizeAccountNumbers(synchronization.accountNumbers)
      if (accountNumbers.length > 0) {
        await upsertAccountsForNumbers(userId, accountNumbers, connection.id, tx)
      }

      return { connection, isNew: !existingConnection }
    })

    await invalidateConnectionsPageCache(userId)

    if (isNew) {
      await capturePostHogEvent({
        distinctId: userId,
        event: 'integration_connected',
        properties: {
          integration: service,
          is_first_connection: true,
        },
      })
    }

    if (service === 'rithmic') await captureServerConnection(userId, 'rithmic', 'storage')
    return connection
  } catch (error) {
    const failure = classifyConnectionError(error, 'storage')
    console.warn(`[RITHMIC] Storage failed errorCode=${failure.code} upstreamCode=${failure.upstreamCode}`)
    if (service === 'rithmic') {
      await captureServerConnection(userId, 'rithmic', 'storage', undefined, failure.code)
    }
    throw new ConnectionError(failure.code, failure.upstreamCode, 'storage')
  }
}

export async function removeRithmicSynchronization(accountId: string) {
  console.log('REMOVING RITHMIC SYNCHRONIZATION')
  const userId = await getUserId()

  await prisma.connection.deleteMany({
    where: {
      userId,
      service: "rithmic",
      externalId: accountId,
    },
  })

  await invalidateConnectionsPageCache(userId)
}
