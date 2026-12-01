import { beforeEach, describe, expect, it, vi } from "vitest"

const createMany = vi.fn()
const findFirst = vi.fn()
const findMany = vi.fn()
const updateMany = vi.fn()
const transaction = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    trade: {
      createMany: (...args: unknown[]) => createMany(...args),
      findFirst: (...args: unknown[]) => findFirst(...args),
      findMany: (...args: unknown[]) => findMany(...args),
      updateMany: (...args: unknown[]) => updateMany(...args),
    },
    $transaction: (...args: unknown[]) => transaction(...args),
  },
}))
vi.mock("next/cache", () => ({ revalidateTag: vi.fn(), updateTag: vi.fn() }))
vi.mock("@/lib/posthog-server", () => ({ capturePostHogEvent: vi.fn() }))
vi.mock("@/server/connections", () => ({
  upsertAccountsForNumbers: vi.fn(async () => new Map()),
}))

import type { Trade } from "@/prisma/generated/prisma/client"
import { TRADOVATE_TRADE_TAG } from "@/lib/tradovate/identity"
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

function mockExisting(storedCommission: number) {
  findMany.mockImplementation(async (args: { select?: { commission?: boolean } }) => {
    if (args?.select?.commission) {
      return [{ id: STORED_ID, commission: storedCommission }]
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

describe("saveTradesCore Tradovate commission backfill", () => {
  beforeEach(() => {
    createMany.mockReset().mockResolvedValue({ count: 0 })
    findFirst.mockReset().mockResolvedValue({ id: "x" })
    findMany.mockReset()
    updateMany.mockReset().mockImplementation(async (args: unknown) => {
      return { count: 1, args }
    })
    transaction.mockReset().mockImplementation(async (ops: unknown[]) => {
      return Promise.all(ops as Promise<unknown>[])
    })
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
    expect(update.where).toEqual({ id: STORED_ID, userId: "u1" })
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
    expect(transaction).not.toHaveBeenCalled()
    // No rows inserted and no commission change: same duplicate outcome as today.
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
})
