import { beforeEach, describe, expect, it, vi } from "vitest"

const findFirstConnection = vi.fn()
const findManyAccounts = vi.fn()
const findManyTrades = vi.fn()
const updateMany = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connection: { findFirst: (...args: unknown[]) => findFirstConnection(...args) },
    account: { findMany: (...args: unknown[]) => findManyAccounts(...args) },
    trade: {
      findMany: (...args: unknown[]) => findManyTrades(...args),
      updateMany: (...args: unknown[]) => updateMany(...args),
    },
  },
}))
const { updateTag } = vi.hoisted(() => ({ updateTag: vi.fn() }))
vi.mock("next/cache", () => ({ revalidateTag: vi.fn(), updateTag }))

import { ALL_INCLUDED_FEE_TYPES, DEFAULT_INCLUDED_FEE_TYPES } from "@/app/[locale]/dashboard/components/import/tradovate/sync/fee-types"
import { TRADOVATE_TRADE_TAG } from "@/lib/tradovate/identity"
import { recomputeTradovateCommissionsFromBreakdown } from "./recompute-commissions"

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
    expect(updateMany).toHaveBeenCalledTimes(1)
    const update = updateMany.mock.calls[0][0]
    expect(update.where).toMatchObject({
      id: { in: ["t1"] },
      userId: USER,
      commission: { not: 1.9 },
    })
    expect(update.data).toEqual({ commission: 1.9 })
    expect(update.data).not.toHaveProperty("pnl")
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
    expect(updateMany.mock.calls[0][0].data).toEqual({ commission: 0.78 })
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
    expect(updateMany.mock.calls[0][0].where.id.in).toEqual(["with-breakdown"])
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
    const tradeQuery = findManyTrades.mock.calls[0][0]
    expect(tradeQuery.where.userId).toBe(USER)
    expect(tradeQuery.where.tags).toEqual({ has: TRADOVATE_TRADE_TAG })
    expect(tradeQuery.where.OR).toEqual([
      { accountId: { in: [ACCOUNT_ID] } },
      { accountNumber: { in: [ACCOUNT_NUMBER] } },
    ])
    expect(updateMany.mock.calls[0][0].where.userId).toBe(USER)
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
    updateMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) => {
      return { count: args.where.id.in.length }
    })
    findFirstConnection
      .mockResolvedValueOnce({ includedFeeTypes: ALL_INCLUDED_FEE_TYPES })
      .mockResolvedValueOnce({ includedFeeTypes: ALL_INCLUDED_FEE_TYPES })
      .mockResolvedValueOnce({ includedFeeTypes: DEFAULT_INCLUDED_FEE_TYPES })

    const result = await recomputeTradovateCommissionsFromBreakdown({
      userId: USER,
      connectionId: CONNECTION,
    })

    // Both rows need different next commissions (1.90 and 3.80), so they
    // are in two groups. The first batch writes; the second sees the new
    // preference and stops.
    expect(updateMany).toHaveBeenCalledTimes(1)
    expect(result.updated).toBe(1)
    expect(updateTag).toHaveBeenCalledWith(`trades-${USER}`)
  })
})
