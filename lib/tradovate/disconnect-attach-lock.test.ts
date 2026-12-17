import { beforeEach, describe, expect, it, vi } from "vitest"

const queryRaw = vi.fn()
const transaction = vi.fn()
const updateManyAccounts = vi.fn()
const deleteConnection = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: (...args: unknown[]) => queryRaw(...args),
    $transaction: (...args: unknown[]) => transaction(...args),
    account: {
      updateMany: (...args: unknown[]) => updateManyAccounts(...args),
      findMany: vi.fn(),
    },
    connection: {
      delete: (...args: unknown[]) => deleteConnection(...args),
      findFirst: vi.fn(),
    },
    trade: { findMany: vi.fn(), updateMany: vi.fn() },
    $executeRaw: vi.fn(),
  },
}))
vi.mock("next/cache", () => ({ revalidateTag: vi.fn(), updateTag: vi.fn() }))

import { deleteConnectionDetachingAccounts } from "@/server/connections"
import { attachAndRecomputeMovedTradovateCommissions } from "./recompute-commissions"

function flattenSql(strings: readonly string[], values: unknown[]): string {
  let text = ""
  strings.forEach((part, index) => {
    text += part
    if (index >= values.length) return
    const value = values[index]
    if (
      value &&
      typeof value === "object" &&
      "strings" in value &&
      "values" in value
    ) {
      text += flattenSql(
        (value as { strings: string[] }).strings,
        (value as { values: unknown[] }).values,
      )
      return
    }
    text += "?"
  })
  return text
}

function sqlText(call: unknown[] | undefined): string {
  if (!call || call.length === 0) return ""
  const first = call[0] as { strings?: string[]; values?: unknown[] } | string
  if (typeof first === "string") return first
  if (Array.isArray(first)) return flattenSql(first as string[], call.slice(1))
  if (typeof first === "object" && first?.strings) {
    return flattenSql(first.strings, first.values ?? call.slice(1))
  }
  return JSON.stringify(call)
}

function txClient() {
  return {
    $queryRaw: (...args: unknown[]) => queryRaw(...args),
    account: {
      updateMany: (...args: unknown[]) => updateManyAccounts(...args),
      findMany: vi.fn(),
    },
    connection: {
      delete: (...args: unknown[]) => deleteConnection(...args),
    },
  }
}

describe("disconnect and attach connection locks", () => {
  beforeEach(() => {
    queryRaw.mockReset()
    updateManyAccounts.mockReset().mockResolvedValue({ count: 1 })
    deleteConnection.mockReset().mockResolvedValue({ id: "conn" })
    transaction.mockReset().mockImplementation(async (ops: unknown) => {
      if (typeof ops === "function") {
        return (ops as (tx: unknown) => unknown)(txClient())
      }
      return Promise.all(ops as Promise<unknown>[])
    })
  })

  it("detaches accounts and deletes the connection in one transaction after locking the connection", async () => {
    queryRaw
      .mockResolvedValueOnce([{ id: "conn" }])
      .mockResolvedValueOnce([{ id: "acct-b" }, { id: "acct-a" }])

    await deleteConnectionDetachingAccounts({
      userId: "u1",
      connectionId: "conn",
    })

    expect(transaction).toHaveBeenCalledTimes(1)
    const queries = queryRaw.mock.calls.map((call) => sqlText(call as unknown[]))
    expect(queries[0]).toContain("Synchronization")
    expect(queries[0]).toContain("FOR UPDATE")
    expect(queries[0]).not.toContain("FOR NO KEY UPDATE")
    expect(queries[1]).toContain("Account")
    expect(queries[1]).toContain("FOR NO KEY UPDATE")
    expect(updateManyAccounts).toHaveBeenCalledTimes(1)
    const update = updateManyAccounts.mock.calls[0][0] as {
      where: { id: { in: string[] }; connectionId: string }
      data: { connectionId: null }
    }
    expect(update.where.id.in).toEqual(["acct-b", "acct-a"])
    expect(update.where.connectionId).toBe("conn")
    expect(update.data.connectionId).toBeNull()
    expect(deleteConnection).toHaveBeenCalledWith({ where: { id: "conn" } })
  })

  it("does not attach or recompute when the connection row is already gone", async () => {
    queryRaw.mockResolvedValue([])
    const attach = vi.fn()

    await attachAndRecomputeMovedTradovateCommissions({
      userId: "u1",
      accountNumbers: ["A"],
      connectionId: "conn",
      attach,
    })

    expect(attach).not.toHaveBeenCalled()
    expect(deleteConnection).not.toHaveBeenCalled()
  })
})
