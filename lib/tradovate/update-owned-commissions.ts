import { Prisma } from "@/prisma/generated/prisma/client"

type ExecuteRawClient = {
  $executeRaw: (
    query: TemplateStringsArray | Prisma.Sql,
    ...values: unknown[]
  ) => Promise<unknown>
}

/**
 * Update `commission` only when the trade still belongs to this
 * connection at write time. A relink that moves the Account row (or
 * later attaches a previously null `accountId` to a different
 * connection) cannot match: ownership is checked against live Account
 * rows in the same UPDATE.
 */
export async function updateTradovateCommissionsIfOwned(
  client: ExecuteRawClient,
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
  const result = await client.$executeRaw`
    UPDATE "Trade" AS t
    SET commission = ${commission}
    WHERE t.id IN (${idList})
      AND t."userId" = ${userId}
      AND t.commission IS DISTINCT FROM ${commission}
      AND EXISTS (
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
  return Number(result)
}
