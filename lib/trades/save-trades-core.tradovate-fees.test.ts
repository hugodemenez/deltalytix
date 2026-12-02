import { beforeEach, describe, expect, it, vi } from "vitest"

const createMany = vi.fn()
const findFirst = vi.fn()
const findMany = vi.fn()
const updateMany = vi.fn()
const transaction = vi.fn()
const executeRaw = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    trade: {
      createMany: (...args: unknown[]) => createMany(...args),
      findFirst: (...args: unknown[]) => findFirst(...args),
      findMany: (...args: unknown[]) => findMany(...args),
      updateMany: (...args: unknown[]) => updateMany(...args),
    },
    account: {
      findMany: async () => [
        { number: "FFFUNDED709486", connectionId: "conn-1" },
      ],
      updateMany: async () => ({ count: 0 }),
    },
    connection: {
      findMany: async () => [],
      findFirst: async () => null,
    },
    $transaction: (...args: unknown[]) => transaction(...args),
    $executeRaw: (...args: unknown[]) => executeRaw(...args),
  },
}))
const { updateTag } = vi.hoisted(() => ({ updateTag: vi.fn() }))
vi.mock("next/cache", () => ({ revalidateTag: vi.fn(), updateTag }))
vi.mock("@/lib/posthog-server", () => ({ capturePostHogEvent: vi.fn() }))
vi.mock("@/server/connections", () => ({
  upsertAccountsForNumbers: vi.fn(async () => new Map()),
}))

import { Prisma, type Trade } from "@/prisma/generated/prisma/client"
import {
  ALL_INCLUDED_FEE_TYPES,
  commissionFromFeeBreakdown,
  parseTradovateFeeBreakdown,
} from "@/app/[locale]/dashboard/components/import/tradovate/sync/fee-types"
import { tradovateFillPairKey, TRADOVATE_TRADE_TAG } from "@/lib/tradovate/identity"
import { saveTradesCore } from "./save-trades-core"

const ACCOUNT = "FFFUNDED709486"
const STORED_ID = "stored-fff-709486-1"
const ENTRY_ID = "705803900015"
const CLOSE_ID = "705803900018"

function mickaTrade(commission: number): Trade {
  return {
    id: "",
    accountNumber: ACCOUNT,
    accountId: null,
    quantity: 1,
    entryId: ENTRY_ID,
    closeId: CLOSE_ID,
    instrument: "MNQ",
    entryPrice: "25600",
    closePrice: "25615.5",
    entryDate: "2026-11-05T14:54:44.882+00:00",
    closeDate: "2026-11-05T15:56:04.000+00:00",
    pnl: 15.5,
    timeInPosition: 80,
    userId: "",
    side: "Long",
    commission,
    feeBreakdown: null,
    createdAt: new Date(),
    comment: null,
    tags: [TRADOVATE_TRADE_TAG],
    imageBase64: null,
    videoUrl: null,
    imageBase64Second: null,
    groupId: "",
    images: [],
  } as Trade
}

function filterByIdIn<T extends { id: string }>(
  args: { where?: { id?: { in?: string[] } } } | undefined,
  rows: T[],
): T[] {
  const ids = args?.where?.id?.in
  return ids ? rows.filter((row) => ids.includes(row.id)) : rows
}

function mockExisting(
  storedCommission: number,
  feeBreakdown?: Record<string, number> | null,
) {
  findMany.mockImplementation(async (args: {
    select?: { commission?: boolean }
    where?: { id?: { in?: string[] } }
  }) => {
    if (args?.select?.commission) {
      return filterByIdIn(args, [
        {
          id: STORED_ID,
          commission: storedCommission,
          ...(feeBreakdown !== undefined ? { feeBreakdown } : {}),
        },
      ])
    }
    return [
      {
        id: STORED_ID,
        accountNumber: ACCOUNT,
        entryId: ENTRY_ID,
        closeId: CLOSE_ID,
      },
    ]
  })
}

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

function lockedClient() {
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ id: "conn-1" }]),
    $executeRaw: (...args: unknown[]) => executeRaw(...args),
    connection: { findFirst: vi.fn() },
    trade: {
      createMany: (...args: unknown[]) => createMany(...args),
      findMany: (...args: unknown[]) => findMany(...args),
      updateMany: (...args: unknown[]) => updateMany(...args),
    },
    account: {
      findMany: vi.fn().mockResolvedValue([{ id: "acct-1", number: ACCOUNT }]),
    },
  }
}

describe("saveTradesCore Tradovate commission backfill", () => {
  beforeEach(() => {
    updateTag.mockReset()
    createMany.mockReset().mockResolvedValue({ count: 0 })
    findFirst.mockReset().mockResolvedValue({ id: "x" })
    findMany.mockReset()
    updateMany.mockReset().mockImplementation(async (args: unknown) => {
      return { count: 1, args }
    })
    transaction.mockReset().mockImplementation(async (ops: unknown) => {
      if (typeof ops === "function") {
        return (ops as (tx: unknown) => unknown)(lockedClient())
      }
      return Promise.all(ops as Promise<unknown>[])
    })
    executeRaw.mockReset().mockResolvedValue(1)
  })

  it("updates a 1-lot MNQ round-turn from commission-only 0.78 to all-in 1.90", async () => {
    mockExisting(0.78)
    const incoming = mickaTrade(1.9)
    const pnlBefore = incoming.pnl

    const result = await saveTradesCore([incoming], {
      userId: "u1",
      backfillCommissions: true,
    })

    expect(result.error).toBe(false)
    expect(result.numberOfTradesAdded).toBe(0)
    expect(updateMany).toHaveBeenCalledTimes(1)
    const update = updateMany.mock.calls[0][0] as {
      where: { id: string; userId: string }
      data: Record<string, unknown>
    }
    expect(update.where).toEqual({
      id: { in: [STORED_ID] },
      userId: "u1",
      commission: { not: 1.9 },
    })
    expect(update.data).toEqual({ commission: 1.9 })
    expect(update.data).not.toHaveProperty("pnl")
    expect(update.data).not.toHaveProperty("id")
    expect(update.data).not.toHaveProperty("entryId")
    expect(incoming.pnl).toBe(pnlBefore)
  })

  it("is idempotent when the stored commission already matches the incoming fee", async () => {
    mockExisting(1.9)

    const result = await saveTradesCore([mickaTrade(1.9)], {
      userId: "u1",
      backfillCommissions: true,
    })

    expect(updateMany).not.toHaveBeenCalled()
    // No commission change. The insert path still takes a short
    // account-lock transaction around skipDuplicates createMany.
    expect(result.error).toBe("DUPLICATE_TRADES")
    expect(result.numberOfTradesAdded).toBe(0)
  })

  it("leaves a commission-only 0.78 trade unchanged when that is still the selected fee", async () => {
    mockExisting(0.78)

    const result = await saveTradesCore([mickaTrade(0.78)], {
      userId: "u1",
      backfillCommissions: true,
    })

    expect(updateMany).not.toHaveBeenCalled()
    expect(result.error).toBe("DUPLICATE_TRADES")
    expect(result.numberOfTradesAdded).toBe(0)
  })

  it("does not rewrite commissions on CSV / API import when backfillCommissions is unset", async () => {
    mockExisting(0.78)

    const result = await saveTradesCore([mickaTrade(1.9)], {
      userId: "u1",
    })

    expect(updateMany).not.toHaveBeenCalled()
    expect(result.error).toBe("DUPLICATE_TRADES")
  })

  it("does not rewrite a stored commission when the incoming fill pair lacks fee records", async () => {
    mockExisting(0.78)
    const incoming = mickaTrade(0)

    const result = await saveTradesCore([incoming], {
      userId: "u1",
      backfillCommissions: true,
      backfillCommissionKeys: new Set(),
    })

    expect(updateMany).not.toHaveBeenCalled()
    expect(result.error).toBe("DUPLICATE_TRADES")
  })

  it("does not overwrite a manual commission from a stored breakdown when incoming fees are missing", async () => {
    mockExisting(2.5, { commission: 0.78, exchangeFee: 0.56, clearingFee: 0.5, nfaFee: 0.06, brokerageFee: 0, orderRoutingFee: 0 })
    const incoming = mickaTrade(0)

    const result = await saveTradesCore([incoming], {
      userId: "u1",
      backfillCommissions: true,
      backfillCommissionKeys: new Set(),
      resolveCommissionFromBreakdown: () => 1.9,
    })

    expect(updateMany).not.toHaveBeenCalled()
    expect(result.error).toBe("DUPLICATE_TRADES")
  })

  it("rewrites commission when a mid-sync fee change makes the incoming breakdown cover the latest selection", async () => {
    mockExisting(2, { commission: 0.78 })
    const incoming = mickaTrade(2)
    incoming.feeBreakdown = { commission: 0.78 }

    const result = await saveTradesCore([incoming], {
      userId: "u1",
      connectionId: "conn-1",
      backfillCommissions: true,
      backfillCommissionKeys: new Set(),
      readLatestIncludedFeeTypes: async () => ({
        commission: true,
        exchangeFee: false,
        clearingFee: false,
        nfaFee: false,
        brokerageFee: false,
        orderRoutingFee: false,
      }),
    })

    expect(result.error).toBe(false)
    const commissionWrite = executeRaw.mock.calls
      .map((call) => rawSql(call as unknown[]))
      .find((sql) => sql.text.includes("IS DISTINCT FROM"))
    expect(commissionWrite).toBeTruthy()
    expect(commissionWrite?.values).toContain(0.78)
  })

  it("does not rewrite an unchanged fee breakdown on a routine resync", async () => {
    mockExisting(0.78, { commission: 0.78 })
    const incoming = mickaTrade(0.78)
    incoming.feeBreakdown = { commission: 0.78 }

    const result = await saveTradesCore([incoming], {
      userId: "u1",
      connectionId: "conn-1",
      backfillCommissions: true,
      backfillCommissionKeys: new Set(),
      readLatestIncludedFeeTypes: async () => ({
        commission: true,
        exchangeFee: false,
        clearingFee: false,
        nfaFee: false,
        brokerageFee: false,
        orderRoutingFee: false,
      }),
    })

    expect(result.error).toBe("DUPLICATE_TRADES")
    expect(
      executeRaw.mock.calls
        .map((call) => rawSql(call as unknown[]))
        .some((sql) => sql.text.includes("feeBreakdown")),
    ).toBe(false)
  })

  it("still writes an authoritative zero when every fee type is disabled", async () => {
    mockExisting(0.78)
    const incoming = mickaTrade(0)
    const key = tradovateFillPairKey(incoming)
    expect(key).toBeTruthy()

    const result = await saveTradesCore([incoming], {
      userId: "u1",
      backfillCommissions: true,
      backfillCommissionKeys: new Set([key!]),
    })

    expect(updateMany).toHaveBeenCalledTimes(1)
    const update = updateMany.mock.calls[0][0] as {
      data: Record<string, unknown>
    }
    expect(update.data).toEqual({ commission: 0 })
    expect(result.error).toBe(false)
  })

  it("batches same-commission rows into one updateMany", async () => {
    const first = mickaTrade(1.9)
    const second = {
      ...mickaTrade(1.9),
      entryId: "705803900021",
      closeId: "705803900022",
    } as Trade
    findMany.mockImplementation(async (args: {
      select?: { commission?: boolean }
      where?: { id?: { in?: string[] } }
    }) => {
      if (args?.select?.commission) {
        return filterByIdIn(args, [
          { id: "stored-1", commission: 0.78 },
          { id: "stored-2", commission: 0.78 },
        ])
      }
      return [
        {
          id: "stored-1",
          accountNumber: ACCOUNT,
          entryId: ENTRY_ID,
          closeId: CLOSE_ID,
        },
        {
          id: "stored-2",
          accountNumber: ACCOUNT,
          entryId: "705803900021",
          closeId: "705803900022",
        },
      ]
    })

    const result = await saveTradesCore([first, second], {
      userId: "u1",
      backfillCommissions: true,
    })

    expect(result.error).toBe(false)
    expect(updateMany).toHaveBeenCalledTimes(1)
    const update = updateMany.mock.calls[0][0] as {
      where: { id: { in: string[] }; userId: string }
      data: Record<string, unknown>
    }
    expect(update.where.userId).toBe("u1")
    expect([...update.where.id.in].sort()).toEqual(["stored-1", "stored-2"])
    expect(update.data).toEqual({ commission: 1.9 })
  })

  it("invalidates caches if a later commission batch fails after a committed write", async () => {
    const first = mickaTrade(1.9)
    const second = {
      ...mickaTrade(2.5),
      entryId: "705803900021",
      closeId: "705803900022",
    } as Trade
    findMany.mockImplementation(async (args: {
      select?: { commission?: boolean }
      where?: { id?: { in?: string[] } }
    }) => {
      if (args?.select?.commission) {
        return filterByIdIn(args, [
          { id: "stored-1", commission: 0.78 },
          { id: "stored-2", commission: 0.78 },
        ])
      }
      return [
        {
          id: "stored-1",
          accountNumber: ACCOUNT,
          entryId: ENTRY_ID,
          closeId: CLOSE_ID,
        },
        {
          id: "stored-2",
          accountNumber: ACCOUNT,
          entryId: "705803900021",
          closeId: "705803900022",
        },
      ]
    })
    updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(new Error("db down"))

    const result = await saveTradesCore([first, second], {
      userId: "u1",
      backfillCommissions: true,
    })

    expect(result.error).toBe("DATABASE_ERROR")
    expect(result.numberOfTradesAdded).toBe(0)
    expect(updateTag).toHaveBeenCalledWith("trades-u1")
  })

  it("skips commission writes when the fee preference changed mid-save", async () => {
    mockExisting(0.78)
    const result = await saveTradesCore([mickaTrade(1.9)], {
      userId: "u1",
      backfillCommissions: true,
      isBackfillStillValid: async () => false,
    })

    expect(updateMany).not.toHaveBeenCalled()
    expect(result.error).toBe("DUPLICATE_TRADES")
  })

  it("rechecks the fee preference before each commission batch", async () => {
    const first = mickaTrade(1.9)
    const second = {
      ...mickaTrade(2.5),
      entryId: "705803900021",
      closeId: "705803900022",
    } as Trade
    findMany.mockImplementation(async (args: {
      select?: { commission?: boolean }
      where?: { id?: { in?: string[] } }
    }) => {
      if (args?.select?.commission) {
        return filterByIdIn(args, [
          { id: "stored-1", commission: 0.78 },
          { id: "stored-2", commission: 0.78 },
        ])
      }
      return [
        {
          id: "stored-1",
          accountNumber: ACCOUNT,
          entryId: ENTRY_ID,
          closeId: CLOSE_ID,
        },
        {
          id: "stored-2",
          accountNumber: ACCOUNT,
          entryId: "705803900021",
          closeId: "705803900022",
        },
      ]
    })
    let checks = 0
    const result = await saveTradesCore([first, second], {
      userId: "u1",
      backfillCommissions: true,
      isBackfillStillValid: async () => {
        checks += 1
        return checks === 1
      },
    })

    expect(checks).toBe(2)
    expect(updateMany).toHaveBeenCalledTimes(1)
    expect(result.error).toBe(false)
    expect(result.numberOfTradesAdded).toBe(0)
  })

  it("persists a fee breakdown on an existing row even when commission is already correct", async () => {
    mockExisting(0.78)
    const incoming = mickaTrade(0.78)
    incoming.feeBreakdown = {
      commission: 0.78,
      exchangeFee: 0.56,
      clearingFee: 0.5,
      nfaFee: 0.06,
    }

    const result = await saveTradesCore([incoming], {
      userId: "u1",
      backfillCommissions: true,
    })

    expect(result.error).toBe(false)
    expect(updateMany).not.toHaveBeenCalled()
    expect(executeRaw).toHaveBeenCalledTimes(1)
  })

  it("does not drop stored breakdown keys when the incoming sync is partial", async () => {
    findMany.mockImplementation(async (args: { select?: { commission?: boolean } }) => {
      if (args?.select?.commission) {
        return [
          {
            id: STORED_ID,
            commission: 0.78,
            feeBreakdown: {
              commission: 0.78,
              exchangeFee: 0.56,
              clearingFee: 0.5,
              nfaFee: 0.06,
            },
          },
        ]
      }
      return [
        {
          id: STORED_ID,
          accountNumber: ACCOUNT,
          entryId: ENTRY_ID,
          closeId: CLOSE_ID,
        },
      ]
    })
    const incoming = mickaTrade(0.78)
    incoming.feeBreakdown = { commission: 0.78 }

    await saveTradesCore([incoming], {
      userId: "u1",
      backfillCommissions: true,
    })

    expect(updateMany).not.toHaveBeenCalled()
  })

  it("strips feeBreakdown on CSV/API imports and does not backfill existing rows", async () => {
    mockExisting(0.78)
    const incoming = mickaTrade(1.9)
    incoming.feeBreakdown = {
      commission: 0.78,
      exchangeFee: 0.56,
    }

    const result = await saveTradesCore([incoming], {
      userId: "u1",
    })

    expect(updateMany).not.toHaveBeenCalled()
    expect(result.error).toBe("DUPLICATE_TRADES")
    const inserted = createMany.mock.calls[0][0] as {
      data: Array<{ feeBreakdown: unknown }>
    }
    expect(inserted.data[0].feeBreakdown).toBe(Prisma.DbNull)
  })

  it("writes commission from a merged breakdown even when the incoming fetch is partial", async () => {
    findMany.mockImplementation(async (args: { select?: { commission?: boolean } }) => {
      if (args?.select?.commission) {
        return [
          {
            id: STORED_ID,
            commission: 0.78,
            feeBreakdown: { commission: 0.78 },
          },
        ]
      }
      return [
        {
          id: STORED_ID,
          accountNumber: ACCOUNT,
          entryId: ENTRY_ID,
          closeId: CLOSE_ID,
        },
      ]
    })
    const incoming = mickaTrade(0.78)
    incoming.feeBreakdown = {
      exchangeFee: 0.56,
      clearingFee: 0.5,
      nfaFee: 0.06,
      brokerageFee: 0,
      orderRoutingFee: 0,
    }

    const result = await saveTradesCore([incoming], {
      userId: "u1",
      backfillCommissions: true,
      resolveCommissionFromBreakdown: () => 1.9,
    })

    expect(result.error).toBe(false)
    expect(updateMany).toHaveBeenCalledTimes(1)
    const update = updateMany.mock.calls[0][0] as { data: Record<string, unknown> }
    expect(update.data).toEqual({ commission: 1.9 })
    expect(executeRaw).toHaveBeenCalled()
  })

  it("writes the latest selected total after a mid-sync fee change completes the breakdown", async () => {
    mockExisting(0.78, { commission: 0.78 })
    const incoming = mickaTrade(0.78)
    incoming.feeBreakdown = {
      exchangeFee: 0.56,
      clearingFee: 0.5,
      nfaFee: 0.06,
      brokerageFee: 0,
      orderRoutingFee: 0,
    }

    const result = await saveTradesCore([incoming], {
      userId: "u1",
      connectionId: "conn-1",
      backfillCommissions: true,
      readLatestIncludedFeeTypes: async () => ALL_INCLUDED_FEE_TYPES,
    })

    expect(result.error).toBe(false)
    expect(updateMany).not.toHaveBeenCalled()
    const commissionWrite = executeRaw.mock.calls
      .map((call) => rawSql(call as unknown[]))
      .find((sql) => sql.text.includes("IS DISTINCT FROM"))
    expect(commissionWrite).toBeTruthy()
    expect(commissionWrite?.values).toContain(1.9)
    expect(commissionWrite?.text).toContain("EXISTS")
    expect(commissionWrite?.text).toContain("Account")
    const breakdownMerge = executeRaw.mock.calls
      .map((call) => rawSql(call as unknown[]))
      .find((sql) => sql.text.includes("feeBreakdown"))
    expect(breakdownMerge?.text).toContain("EXISTS")
    expect(breakdownMerge?.text).toContain("Account")
  })

  it("does not fall back to a stale planned commission when the latest selection is uncovered", async () => {
    mockExisting(9, { commission: 2 })
    const incoming = mickaTrade(2)
    incoming.feeBreakdown = { commission: 2 }

    const result = await saveTradesCore([incoming], {
      userId: "u1",
      connectionId: "conn-1",
      backfillCommissions: true,
      readLatestIncludedFeeTypes: async () => ALL_INCLUDED_FEE_TYPES,
    })

    expect(result.error).toBe("DUPLICATE_TRADES")
    expect(updateMany).not.toHaveBeenCalled()
    const commissionWrite = executeRaw.mock.calls
      .map((call) => rawSql(call as unknown[]))
      .find((sql) => sql.text.includes("IS DISTINCT FROM"))
    expect(commissionWrite).toBeUndefined()
  })

  it("writes commission when a partial sync completes a stored breakdown", async () => {
    mockExisting(0.78, { commission: 0.78 })
    const incoming = mickaTrade(0.78)
    incoming.feeBreakdown = {
      exchangeFee: 0.56,
      clearingFee: 0.5,
      nfaFee: 0.06,
      brokerageFee: 0,
      orderRoutingFee: 0,
    }

    const result = await saveTradesCore([incoming], {
      userId: "u1",
      connectionId: "conn-1",
      backfillCommissions: true,
      backfillCommissionKeys: new Set(),
      readLatestIncludedFeeTypes: async () => ALL_INCLUDED_FEE_TYPES,
    })

    expect(result.error).toBe(false)
    const commissionWrite = executeRaw.mock.calls
      .map((call) => rawSql(call as unknown[]))
      .find((sql) => sql.text.includes("IS DISTINCT FROM"))
    expect(commissionWrite).toBeTruthy()
    expect(commissionWrite?.values).toContain(1.9)
  })

  it("does not overwrite a manual commission when a partial payload is unchanged", async () => {
    mockExisting(2.5, {
      commission: 0.78,
      exchangeFee: 0.56,
      clearingFee: 0.5,
      nfaFee: 0.06,
      brokerageFee: 0,
      orderRoutingFee: 0,
    })
    const incoming = mickaTrade(2.5)
    incoming.feeBreakdown = {
      exchangeFee: 0.56,
      clearingFee: 0.5,
      nfaFee: 0.06,
      brokerageFee: 0,
      orderRoutingFee: 0,
    }

    const result = await saveTradesCore([incoming], {
      userId: "u1",
      connectionId: "conn-1",
      backfillCommissions: true,
      backfillCommissionKeys: new Set(),
      readLatestIncludedFeeTypes: async () => ALL_INCLUDED_FEE_TYPES,
    })

    expect(result.error).toBe("DUPLICATE_TRADES")
    const commissionWrite = executeRaw.mock.calls
      .map((call) => rawSql(call as unknown[]))
      .find((sql) => sql.text.includes("IS DISTINCT FROM"))
    expect(commissionWrite).toBeUndefined()
  })

  it("does not zero a manual commission when all fees are off and the partial payload is unchanged", async () => {
    mockExisting(2.5, {
      commission: 0.78,
      exchangeFee: 0.56,
      clearingFee: 0.5,
      nfaFee: 0.06,
      brokerageFee: 0,
      orderRoutingFee: 0,
    })
    const incoming = mickaTrade(2.5)
    incoming.feeBreakdown = {
      exchangeFee: 0.56,
      clearingFee: 0.5,
      nfaFee: 0.06,
      brokerageFee: 0,
      orderRoutingFee: 0,
    }
    const none = {
      commission: false,
      exchangeFee: false,
      clearingFee: false,
      nfaFee: false,
      brokerageFee: false,
      orderRoutingFee: false,
    }

    const result = await saveTradesCore([incoming], {
      userId: "u1",
      connectionId: "conn-1",
      backfillCommissions: true,
      backfillCommissionKeys: new Set(),
      readLatestIncludedFeeTypes: async () => none,
    })

    expect(result.error).toBe("DUPLICATE_TRADES")
    const commissionWrite = executeRaw.mock.calls
      .map((call) => rawSql(call as unknown[]))
      .find((sql) => sql.text.includes("IS DISTINCT FROM"))
    expect(commissionWrite).toBeUndefined()
  })

  it("does not apply a stored total when the latest selection widens after a partial fetch", async () => {
    mockExisting(2.5, {
      commission: 0.78,
      exchangeFee: 0.56,
      clearingFee: 0.5,
      nfaFee: 0.06,
      brokerageFee: 0,
      orderRoutingFee: 0,
    })
    const incoming = mickaTrade(2.5)
    incoming.feeBreakdown = { commission: 0.78 }
    const key = tradovateFillPairKey(incoming)
    if (!key) throw new Error("expected fill pair key")

    const result = await saveTradesCore([incoming], {
      userId: "u1",
      connectionId: "conn-1",
      backfillCommissions: true,
      backfillCommissionKeys: new Set([key]),
      readLatestIncludedFeeTypes: async () => ALL_INCLUDED_FEE_TYPES,
    })

    expect(result.error).toBe("DUPLICATE_TRADES")
    const commissionWrite = executeRaw.mock.calls
      .map((call) => rawSql(call as unknown[]))
      .find((sql) => sql.text.includes("IS DISTINCT FROM"))
    expect(commissionWrite).toBeUndefined()
  })

  it("does not overwrite a manual commission when only an unselected fee line changes", async () => {
    mockExisting(2.5, {
      commission: 0.78,
      exchangeFee: 0.56,
      clearingFee: 0.5,
      nfaFee: 0.06,
      brokerageFee: 0,
      orderRoutingFee: 0,
    })
    const incoming = mickaTrade(2.5)
    incoming.feeBreakdown = { exchangeFee: 0.8 }

    const result = await saveTradesCore([incoming], {
      userId: "u1",
      connectionId: "conn-1",
      backfillCommissions: true,
      backfillCommissionKeys: new Set(),
      readLatestIncludedFeeTypes: async () => ({
        commission: true,
        exchangeFee: false,
        clearingFee: false,
        nfaFee: false,
        brokerageFee: false,
        orderRoutingFee: false,
      }),
    })

    expect(result.error).toBe(false)
    const commissionWrite = executeRaw.mock.calls
      .map((call) => rawSql(call as unknown[]))
      .find((sql) => sql.text.includes("IS DISTINCT FROM"))
    expect(commissionWrite).toBeUndefined()
  })

  it("does not zero a manual commission when all fees are off and an unselected line changes", async () => {
    mockExisting(2.5, {
      commission: 0.78,
      exchangeFee: 0.56,
      clearingFee: 0.5,
      nfaFee: 0.06,
      brokerageFee: 0,
      orderRoutingFee: 0,
    })
    const incoming = mickaTrade(2.5)
    incoming.feeBreakdown = { exchangeFee: 0.8 }
    const none = {
      commission: false,
      exchangeFee: false,
      clearingFee: false,
      nfaFee: false,
      brokerageFee: false,
      orderRoutingFee: false,
    }

    const result = await saveTradesCore([incoming], {
      userId: "u1",
      connectionId: "conn-1",
      backfillCommissions: true,
      backfillCommissionKeys: new Set(),
      readLatestIncludedFeeTypes: async () => none,
    })

    expect(result.error).toBe(false)
    const commissionWrite = executeRaw.mock.calls
      .map((call) => rawSql(call as unknown[]))
      .find((sql) => sql.text.includes("IS DISTINCT FROM"))
    expect(commissionWrite).toBeUndefined()
  })

  it("updates commission when a partial selected-line correction changes the stored total", async () => {
    const selection = {
      commission: true,
      exchangeFee: true,
      clearingFee: false,
      nfaFee: false,
      brokerageFee: false,
      orderRoutingFee: false,
    }
    mockExisting(1.28, { commission: 0.78, exchangeFee: 0.5 })
    const incoming = mickaTrade(1.28)
    incoming.feeBreakdown = { exchangeFee: 0.6 }

    const first = await saveTradesCore([incoming], {
      userId: "u1",
      connectionId: "conn-1",
      backfillCommissions: true,
      backfillCommissionKeys: new Set(),
      readLatestIncludedFeeTypes: async () => selection,
    })

    expect(first.error).toBe(false)
    const firstWrite = executeRaw.mock.calls
      .map((call) => rawSql(call as unknown[]))
      .find((sql) => sql.text.includes("IS DISTINCT FROM"))
    expect(firstWrite).toBeTruthy()
    expect(firstWrite?.values).toContain(1.38)

    mockExisting(1.38, { commission: 0.78, exchangeFee: 0.6 })
    executeRaw.mockClear()
    updateMany.mockClear()
    const second = await saveTradesCore([incoming], {
      userId: "u1",
      connectionId: "conn-1",
      backfillCommissions: true,
      backfillCommissionKeys: new Set(),
      readLatestIncludedFeeTypes: async () => selection,
    })

    expect(second.error).toBe("DUPLICATE_TRADES")
    const secondWrite = executeRaw.mock.calls
      .map((call) => rawSql(call as unknown[]))
      .find((sql) => sql.text.includes("IS DISTINCT FROM"))
    expect(secondWrite).toBeUndefined()
  })

  it("does not overwrite a manual commission that differs from the pre-merge selected total", async () => {
    mockExisting(2.5, { commission: 0.78, exchangeFee: 0.5 })
    const incoming = mickaTrade(2.5)
    incoming.feeBreakdown = { exchangeFee: 0.6 }

    const result = await saveTradesCore([incoming], {
      userId: "u1",
      connectionId: "conn-1",
      backfillCommissions: true,
      backfillCommissionKeys: new Set(),
      readLatestIncludedFeeTypes: async () => ({
        commission: true,
        exchangeFee: true,
        clearingFee: false,
        nfaFee: false,
        brokerageFee: false,
        orderRoutingFee: false,
      }),
    })

    expect(result.error).toBe(false)
    const commissionWrite = executeRaw.mock.calls
      .map((call) => rawSql(call as unknown[]))
      .find((sql) => sql.text.includes("IS DISTINCT FROM"))
    expect(commissionWrite).toBeUndefined()
  })

  it("re-applies the latest fee preference under the connection lock before insert", async () => {
    findMany.mockResolvedValue([])
    createMany.mockResolvedValue({ count: 1 })
    const incoming = mickaTrade(0.78)
    incoming.feeBreakdown = {
      commission: 0.78,
      exchangeFee: 0.56,
      clearingFee: 0.5,
      nfaFee: 0.06,
      brokerageFee: 0,
      orderRoutingFee: 0,
    }
    let applyCalls = 0
    const result = await saveTradesCore([incoming], {
      userId: "u1",
      connectionId: "conn-1",
      backfillCommissions: true,
      applyLatestFeePreference: async (trades) => {
        applyCalls += 1
        return trades.map((trade) => ({ ...trade, commission: 1.9 }))
      },
    })

    expect(result.error).toBe(false)
    expect(applyCalls).toBe(1)
    expect(transaction).toHaveBeenCalled()
    const inserted = createMany.mock.calls[0][0] as {
      data: Array<{ commission: number }>
    }
    expect(inserted.data[0].commission).toBe(1.9)
  })

  it("inserts a zero commission when the latest selection has no fee types and no breakdown", async () => {
    findMany.mockResolvedValue([])
    createMany.mockResolvedValue({ count: 1 })
    const incoming = mickaTrade(9)
    incoming.feeBreakdown = null
    const none = {
      commission: false,
      exchangeFee: false,
      clearingFee: false,
      nfaFee: false,
      brokerageFee: false,
      orderRoutingFee: false,
    }
    const result = await saveTradesCore([incoming], {
      userId: "u1",
      connectionId: "conn-1",
      backfillCommissions: true,
      applyLatestFeePreference: async (trades) =>
        trades.map((trade) => {
          const next = commissionFromFeeBreakdown(
            parseTradovateFeeBreakdown(trade.feeBreakdown),
            none,
          )
          return { ...trade, commission: next ?? 0 }
        }),
    })

    expect(result.error).toBe(false)
    const inserted = createMany.mock.calls[0][0] as {
      data: Array<{ commission: number }>
    }
    expect(inserted.data[0].commission).toBe(0)
  })

  it("does not insert a stale total when the latest nonempty selection is uncovered", async () => {
    findMany.mockResolvedValue([])
    createMany.mockResolvedValue({ count: 1 })
    const incoming = mickaTrade(9)
    incoming.feeBreakdown = { exchangeFee: 9 }
    const brokerageOnly = {
      commission: false,
      exchangeFee: false,
      clearingFee: false,
      nfaFee: false,
      brokerageFee: true,
      orderRoutingFee: false,
    }
    const result = await saveTradesCore([incoming], {
      userId: "u1",
      connectionId: "conn-1",
      backfillCommissions: true,
      applyLatestFeePreference: async (trades) =>
        trades.map((trade) => {
          const next = commissionFromFeeBreakdown(
            parseTradovateFeeBreakdown(trade.feeBreakdown),
            brokerageOnly,
          )
          return { ...trade, commission: next ?? 0 }
        }),
    })

    expect(result.error).toBe(false)
    const inserted = createMany.mock.calls[0][0] as {
      data: Array<{ commission: number }>
    }
    expect(inserted.data[0].commission).toBe(0)
  })

  it("does not insert a trade after its account is relinked to another connection", async () => {
    findMany.mockResolvedValue([])
    createMany.mockResolvedValue({ count: 0 })
    transaction.mockImplementation(async (ops: unknown) => {
      if (typeof ops === "function") {
        const tx = lockedClient()
        tx.account.findMany = vi.fn().mockResolvedValue([])
        return (ops as (client: typeof tx) => unknown)(tx)
      }
      return Promise.all(ops as Promise<unknown>[])
    })
    const incoming = mickaTrade(0.78)
    incoming.accountId = "acct-1"
    incoming.feeBreakdown = {
      commission: 0.78,
      exchangeFee: 0.56,
      clearingFee: 0.5,
      nfaFee: 0.06,
      brokerageFee: 0,
      orderRoutingFee: 0,
    }
    await saveTradesCore([incoming], {
      userId: "u1",
      connectionId: "conn-1",
      backfillCommissions: true,
      applyLatestFeePreference: async (trades) => trades,
    })

    expect(createMany).toHaveBeenCalled()
    const inserted = createMany.mock.calls[0][0] as {
      data: Array<unknown>
    }
    expect(inserted.data).toEqual([])
  })
})
