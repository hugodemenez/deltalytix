import { Prisma } from "@/prisma/generated/prisma/client"
import { sortAccountNumbersForLock } from "@/lib/account-lock-order"

type OwnedWriteClient = {
  $queryRaw: (
    query: TemplateStringsArray | Prisma.Sql,
    ...values: unknown[]
  ) => Promise<unknown>
  $executeRaw: (
    query: TemplateStringsArray | Prisma.Sql,
    ...values: unknown[]
  ) => Promise<unknown>
}

export function tradovateTradeOwnedByConnectionSql(
  userId: string,
  connectionId: string,
): Prisma.Sql {
  return Prisma.sql`
    EXISTS (
      SELECT 1
      FROM "Account" AS a
      WHERE a."userId" = ${userId}
        AND a."connectionId" = ${connectionId}
        AND (
          a.id = t."accountId"
          OR (t."accountId" IS NULL AND a.number = t."accountNumber")
        )
    )
  `
}


/**
 * Hold the Synchronization row so attach, sync, recompute, and disconnect
 * serialize on the same connection. Returns false when the row is gone
 * (already deleted or never existed), so callers can skip work instead
 * of attaching to a connection that is being removed.
 */
export async function lockConnectionForUpdate(
  client: Pick<OwnedWriteClient, "$queryRaw">,
  params: {
    userId: string
    connectionId: string
    service?: string
  },
): Promise<boolean> {
  const { userId, connectionId, service } = params
  const serviceFilter = service
    ? Prisma.sql`AND service = ${service}`
    : Prisma.empty
  const rows = await client.$queryRaw`
    SELECT id
    FROM "Synchronization"
    WHERE id = ${connectionId}
      AND "userId" = ${userId}
      ${serviceFilter}
    FOR UPDATE
  `
  return Array.isArray(rows) && rows.length > 0
}

/**
 * Hold the connection's current Account rows so a concurrent relink cannot
 * commit mid-write. Call this in the same transaction as the Trade UPDATE,
 * after locking the connection itself. Accounts already moved to another
 * connection are not locked and will fail the ownership check.
 */
export async function lockTradovateConnectionAccounts(
  client: Pick<OwnedWriteClient, "$queryRaw">,
  userId: string,
  connectionId: string,
  accountNumbers?: readonly string[],
): Promise<void> {
  const numberFilter =
    accountNumbers && accountNumbers.length > 0
      ? Prisma.sql`AND a.number IN (${Prisma.join(
          sortAccountNumbersForLock(accountNumbers).map((number) => Prisma.sql`${number}`),
        )})`
      : Prisma.empty
  await client.$queryRaw`
    SELECT a.id
    FROM "Account" AS a
    WHERE a."userId" = ${userId}
      AND a."connectionId" = ${connectionId}
      ${numberFilter}
    ORDER BY a.number COLLATE "C"
    FOR UPDATE
  `
}

export async function lockUserAccountsByNumbers(
  client: Pick<OwnedWriteClient, "$queryRaw">,
  userId: string,
  accountNumbers: readonly string[],
): Promise<void> {
  const numbers = sortAccountNumbersForLock([
    ...new Set(accountNumbers.filter((number) => number.length > 0)),
  ])
  if (numbers.length === 0) return
  const numberList = Prisma.join(numbers.map((number) => Prisma.sql`${number}`))
  await client.$queryRaw`
    SELECT a.id
    FROM "Account" AS a
    WHERE a."userId" = ${userId}
      AND a.number IN (${numberList})
    ORDER BY a.number COLLATE "C"
    FOR UPDATE
  `
}


/**
 * Update `commission` only when the trade still belongs to this
 * connection at write time. A relink that moves the Account row (or
 * later attaches a previously null `accountId` to a different
 * connection) cannot match: ownership is checked against live Account
 * rows in the same UPDATE, after those rows have been locked.
 */
export async function updateTradovateCommissionsIfOwned(
  client: Pick<OwnedWriteClient, "$executeRaw">,
  params: {
    userId: string
    connectionId: string
    ids: readonly string[]
    commission: number
  },
): Promise<number> {
  const { userId, connectionId, ids, commission } = params
  if (ids.length === 0) return 0
  const idList = Prisma.join(ids.map((id) => Prisma.sql`${id}`))
  const owned = tradovateTradeOwnedByConnectionSql(userId, connectionId)
  const result = await client.$executeRaw`
    UPDATE "Trade" AS t
    SET commission = ${commission}
    WHERE t.id IN (${idList})
      AND t."userId" = ${userId}
      AND t.commission IS DISTINCT FROM ${commission}
      AND ${owned}
  `
  return Number(result)
}
