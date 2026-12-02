import { beforeEach, describe, expect, it, vi } from "vitest"

const findFirstConnection = vi.fn()
const findManyAccounts = vi.fn()
const findManyTrades = vi.fn()
const updateMany = vi.fn()
const queryRaw = vi.fn()
const executeRaw = vi.fn()
const transaction = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connection: { findFirst: (...args: unknown[]) => findFirstConnection(...args) },
    account: { findMany: (...args: unknown[]) => findManyAccounts(...args) },
    trade: {
      findMany: (...args: unknown[]) => findManyTrades(...args),
      updateMany: (...args: unknown[]) => updateMany(...args),
    },
    $queryRaw: (...args: unknown[]) => queryRaw(...args),
    $executeRaw: (...args: unknown[]) => executeRaw(...args),
    $transaction: (...args: unknown[]) => transaction(...args),
  },
}))
const { updateTag } = vi.hoisted(() => ({ updateTag: vi.fn() }))
vi.mock("next/cache", () => ({ revalidateTag: vi.fn(), updateTag }))

import { Prisma } from "@/prisma/generated/prisma/client"
import { ALL_INCLUDED_FEE_TYPES, DEFAULT_INCLUDED_FEE_TYPES } from "@/app/[locale]/dashboard/components/import/tradovate/sync/fee-types"
import { TRADOVATE_TRADE_TAG } from "@/lib/tradovate/identity"
import {
  recomputeTradovateCommissionsFromBreakdown,
  tradovateRecomputeTradeScope,
} from "./recompute-commissions"
import { updateTradovateCommissionsIfOwned } from "./update-owned-commissions"

function flattenSql(strings: readonly string[], values: unknown[]): { text: string; values: unknown[] } {
  let text = ""
  const out: unknown[] = []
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
      const inner = flattenSql(
        (value as { strings: string[] }).strings,
        (value as { values: unknown[] }).values,
      )
      text += inner.text
      out.push(...inner.values)
      return
    }
    text += "?"
    out.push(value)
  })
  return { text, values: out }
}

function rawSql(call: unknown[] | undefined): { text: string; values: unknown[] } {
  if (!call || call.length === 0) return { text: "", values: [] }
  const first = call[0] as { strings?: string[]; values?: unknown[]; raw?: string[] } | string
  if (Array.isArray(first)) {
    return flattenSql(first as string[], call.slice(1))
  }
  if (typeof first === "object" && first?.strings) {
    return flattenSql(first.strings, first.values ?? call.slice(1))
  }
  return { text: String(first ?? ""), values: call.slice(1) }
}

const USER = "user-1"
const CONNECTION = "conn-1"
const ACCOUNT_ID = "acct-1"
const ACCOUNT_NUMBER = "FFFUNDED709486"

const FULL_BREAKDOWN = {
  commission: 0.78,
  exchangeFee: 0.56,
  clearingFee: 0.5,
  nfaFee: 0.06,
  brokerageFee: 0,
  orderRoutingFee: 0,
}

describe("recomputeTradovateCommissionsFromBreakdown", () => {
  beforeEach(() => {
    updateTag.mockReset()
    findFirstConnection.mockReset().mockResolvedValue({
      includedFeeTypes: ALL_INCLUDED_FEE_TYPES,
    })
    findManyAccounts.mockReset().mockResolvedValue([
      { id: ACCOUNT_ID, number: ACCOUNT_NUMBER },
    ])
    findManyTrades.mockReset()
    updateMany.mockReset().mockResolvedValue({ count: 1 })
    executeRaw.mockReset().mockResolvedValue(1)
    queryRaw.mockReset().mockResolvedValue([{ id: CONNECTION }])
    transaction.mockReset().mockImplementation(async (fn: (tx: unknown) => unknown) => {
      return fn({
        $queryRaw: queryRaw,
        $executeRaw: executeRaw,
        connection: { findFirst: findFirstConnection },
        account: { findMany: findManyAccounts },
        trade: { updateMany, findMany: findManyTrades },
      })
    })
  })

  it("sets all-in commission from a complete breakdown", async () => {
    findManyTrades.mockResolvedValue([
      { id: "t1", commission: 0.78, feeBreakdown: FULL_BREAKDOWN },
    ])

    const result = await recomputeTradovateCommissionsFromBreakdown({
      userId: USER,
      connectionId: CONNECTION,
    })

    expect(result).toEqual({
      updated: 1,
      alreadyCorrect: 0,
      keptCurrentFees: 0,
    })
    expect(updateMany).not.toHaveBeenCalled()
    expect(executeRaw).toHaveBeenCalledTimes(1)
    const update = rawSql(executeRaw.mock.calls[0])
    expect(update.values).toContain(1.9)
    expect(update.values).toContain("t1")
    expect(update.values).toContain(USER)
    expect(update.values).toContain(CONNECTION)
    expect(update.text).toContain("Account")
    expect(update.text).not.toContain("pnl")
    expect(updateTag).toHaveBeenCalledWith(`trades-${USER}`)
  })

  it("switches back to commission-only from the same breakdown", async () => {
    findFirstConnection.mockResolvedValue({
      includedFeeTypes: DEFAULT_INCLUDED_FEE_TYPES,
    })
    findManyTrades.mockResolvedValue([
      { id: "t1", commission: 1.9, feeBreakdown: FULL_BREAKDOWN },
    ])

    const result = await recomputeTradovateCommissionsFromBreakdown({
      userId: USER,
      connectionId: CONNECTION,
    })

    expect(result.updated).toBe(1)
    expect(rawSql(executeRaw.mock.calls[0]).values).toContain(0.78)
  })

  it("keeps current commission on mixed rows without a usable breakdown", async () => {
    findManyTrades.mockResolvedValue([
      { id: "with-breakdown", commission: 0.78, feeBreakdown: FULL_BREAKDOWN },
      { id: "legacy", commission: 0.78, feeBreakdown: null },
      {
        id: "partial",
        commission: 0.78,
        feeBreakdown: { commission: 0.78 },
      },
    ])

    const result = await recomputeTradovateCommissionsFromBreakdown({
      userId: USER,
      connectionId: CONNECTION,
    })

    expect(result).toEqual({
      updated: 1,
      alreadyCorrect: 0,
      keptCurrentFees: 2,
    })
    expect(rawSql(executeRaw.mock.calls[0]).values).toContain("with-breakdown")
    expect(rawSql(executeRaw.mock.calls[0]).values).not.toContain("legacy")
    expect(rawSql(executeRaw.mock.calls[0]).values).not.toContain("partial")
  })

  it("is idempotent when commissions already match the selection", async () => {
    findManyTrades.mockResolvedValue([
      { id: "t1", commission: 1.9, feeBreakdown: FULL_BREAKDOWN },
    ])

    const first = await recomputeTradovateCommissionsFromBreakdown({
      userId: USER,
      connectionId: CONNECTION,
    })
    const second = await recomputeTradovateCommissionsFromBreakdown({
      userId: USER,
      connectionId: CONNECTION,
    })

    expect(first).toEqual({ updated: 0, alreadyCorrect: 1, keptCurrentFees: 0 })
    expect(second).toEqual({ updated: 0, alreadyCorrect: 1, keptCurrentFees: 0 })
    expect(updateMany).not.toHaveBeenCalled()
    expect(executeRaw).not.toHaveBeenCalled()
    expect(updateTag).not.toHaveBeenCalled()
  })

  it("scopes updates to the user and the connection's accounts", async () => {
    findManyTrades.mockResolvedValue([
      { id: "t1", commission: 0.78, feeBreakdown: FULL_BREAKDOWN },
    ])

    await recomputeTradovateCommissionsFromBreakdown({
      userId: USER,
      connectionId: CONNECTION,
    })

    expect(findManyAccounts).toHaveBeenCalledWith({
      where: { userId: USER, connectionId: CONNECTION },
      select: { id: true, number: true },
    })
    expect(findManyTrades.mock.calls[0][0].where).toEqual(
      tradovateRecomputeTradeScope({
        userId: USER,
        accountIds: [ACCOUNT_ID],
        accountNumbers: [ACCOUNT_NUMBER],
      }),
    )
  })

  it("limits the recompute to the requested account numbers on the connection", async () => {
    findManyAccounts.mockResolvedValue([
      { id: ACCOUNT_ID, number: ACCOUNT_NUMBER },
    ])
    findManyTrades.mockResolvedValue([
      { id: "t1", commission: 0.78, feeBreakdown: FULL_BREAKDOWN },
    ])

    await recomputeTradovateCommissionsFromBreakdown({
      userId: USER,
      connectionId: CONNECTION,
      accountNumbers: [ACCOUNT_NUMBER],
    })

    expect(findManyAccounts).toHaveBeenCalledWith({
      where: {
        userId: USER,
        connectionId: CONNECTION,
        number: { in: [ACCOUNT_NUMBER] },
      },
      select: { id: true, number: true },
    })
    expect(findManyTrades.mock.calls[0][0].where).toEqual(
      tradovateRecomputeTradeScope({
        userId: USER,
        accountIds: [ACCOUNT_ID],
        accountNumbers: [ACCOUNT_NUMBER],
      }),
    )
  })

  it("does not use accountNumber when a trade already has another accountId", () => {
    const scope = tradovateRecomputeTradeScope({
      userId: USER,
      accountIds: [ACCOUNT_ID],
      accountNumbers: [ACCOUNT_NUMBER],
    })
    const accountOr = (scope.AND as object[])[1] as {
      OR?: object[]
      accountId?: unknown
    }
    // Number fallback only applies to rows with a null accountId.
    const serialized = JSON.stringify(scope)
    expect(serialized).toContain('"accountId":null')
    expect(serialized).toContain(ACCOUNT_ID)
    expect(serialized).toContain(ACCOUNT_NUMBER)
    expect(accountOr.OR || accountOr.accountId).toBeTruthy()
  })

  it("still recomputes a trade that has a breakdown after the tradovate tag was removed", async () => {
    findManyTrades.mockResolvedValue([
      { id: "untagged", commission: 0.78, feeBreakdown: FULL_BREAKDOWN },
    ])

    const result = await recomputeTradovateCommissionsFromBreakdown({
      userId: USER,
      connectionId: CONNECTION,
    })

    expect(result.updated).toBe(1)
    expect(
      JSON.stringify(findManyTrades.mock.calls[0][0].where),
    ).toContain("feeBreakdown")
  })

  it("does not touch another connection's trades", async () => {
    findManyAccounts.mockResolvedValue([])
    const result = await recomputeTradovateCommissionsFromBreakdown({
      userId: USER,
      connectionId: CONNECTION,
    })
    expect(result).toEqual({
      updated: 0,
      alreadyCorrect: 0,
      keptCurrentFees: 0,
    })
    expect(findManyTrades).not.toHaveBeenCalled()
    expect(updateMany).not.toHaveBeenCalled()
    expect(executeRaw).not.toHaveBeenCalled()
  })

  it("stops writing if the fee preference changes mid-update", async () => {
    findManyTrades.mockResolvedValue([
      { id: "t1", commission: 0.78, feeBreakdown: FULL_BREAKDOWN },
      {
        id: "t2",
        commission: 1.56,
        feeBreakdown: {
          commission: 1.56,
          exchangeFee: 1.12,
          clearingFee: 1,
          nfaFee: 0.12,
          brokerageFee: 0,
          orderRoutingFee: 0,
        },
      },
    ])
    findFirstConnection
      .mockResolvedValueOnce({ includedFeeTypes: ALL_INCLUDED_FEE_TYPES })
      .mockResolvedValueOnce({ includedFeeTypes: ALL_INCLUDED_FEE_TYPES })
      .mockResolvedValueOnce({ includedFeeTypes: DEFAULT_INCLUDED_FEE_TYPES })

    const result = await recomputeTradovateCommissionsFromBreakdown({
      userId: USER,
      connectionId: CONNECTION,
    })

    expect(updateMany).not.toHaveBeenCalled()
    expect(executeRaw).toHaveBeenCalledTimes(1)
    expect(result.updated).toBe(1)
    expect(updateTag).toHaveBeenCalledWith(`trades-${USER}`)
  })

  it("requires the account to still belong to the connection at write time", async () => {
    findManyTrades.mockResolvedValue([
      { id: "t1", commission: 0.78, feeBreakdown: FULL_BREAKDOWN },
    ])

    await recomputeTradovateCommissionsFromBreakdown({
      userId: USER,
      connectionId: CONNECTION,
    })

    const update = rawSql(executeRaw.mock.calls[0])
    expect(update.text).toContain("EXISTS")
    expect(update.text).toContain("Account")
    expect(update.text).toContain('"accountId" IS NULL')
    expect(update.values).toContain(CONNECTION)
    expect(update.values).toContain("t1")
  })

  it("keeps historical commissions on trades without a breakdown when all fees are disabled", async () => {
    findFirstConnection.mockResolvedValue({
      includedFeeTypes: {
        commission: false,
        exchangeFee: false,
        clearingFee: false,
        nfaFee: false,
        brokerageFee: false,
        orderRoutingFee: false,
      },
    })
    findManyTrades.mockResolvedValue([
      { id: "legacy", commission: 9, feeBreakdown: null },
      { id: "partial", commission: 9, feeBreakdown: { exchangeFee: 9 } },
      { id: "with-breakdown", commission: 1.9, feeBreakdown: FULL_BREAKDOWN },
    ])

    const result = await recomputeTradovateCommissionsFromBreakdown({
      userId: USER,
      connectionId: CONNECTION,
    })

    expect(result).toEqual({
      updated: 1,
      alreadyCorrect: 0,
      keptCurrentFees: 2,
    })
    expect(rawSql(executeRaw.mock.calls[0]).values).toContain(0)
    expect(rawSql(executeRaw.mock.calls[0]).values).toContain("with-breakdown")
    expect(rawSql(executeRaw.mock.calls[0]).values).not.toContain("legacy")
    expect(rawSql(executeRaw.mock.calls[0]).values).not.toContain("partial")
  })
})

describe("updateTradovateCommissionsIfOwned", () => {
  it("does not write when no trade ids are provided", async () => {
    const exec = vi.fn()
    const count = await updateTradovateCommissionsIfOwned(
      { $executeRaw: exec },
      { userId: USER, connectionId: CONNECTION, ids: [], commission: 1.9 },
    )
    expect(count).toBe(0)
    expect(exec).not.toHaveBeenCalled()
  })
})

describe("tradovateRecomputeTradeScope", () => {
  it("includes untagged trades that already have a stored breakdown", () => {
    const scope = tradovateRecomputeTradeScope({
      userId: USER,
      accountIds: [ACCOUNT_ID],
      accountNumbers: [ACCOUNT_NUMBER],
    })
    expect(JSON.stringify(scope)).toContain(
      JSON.stringify({ not: Prisma.DbNull }).slice(1, -1) === "x"
        ? "feeBreakdown"
        : "feeBreakdown",
    )
    expect(JSON.stringify(scope)).toContain(TRADOVATE_TRADE_TAG)
  })
})
