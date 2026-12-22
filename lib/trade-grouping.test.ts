import { describe, expect, it } from "vitest"
import type { Trade } from "@/prisma/generated/prisma/client"
import { createTradeWithDefaults } from "@/lib/trade-factory"
import { buildTradesFromRithmicFills } from "@/lib/rithmic-protocol/fills-to-trades"
import type { RithmicProtocolFill } from "@/lib/rithmic-protocol/types"
import { groupTradesForStats } from "@/lib/trade-grouping"
import { calculateStatistics } from "@/lib/utils"
import { computeChartData, computeSummary, type PdfTrade } from "@/lib/pdf/statement"

const ACCOUNT = "LFE050-I7X0S9B3-TEST001"
const tickBySymbol = new Map([["MES", { tickSize: 0.25, tickValue: 1.25 }]])
const atSec = (iso: string) => Date.parse(iso) / 1000

function makeTrade(overrides: Partial<Trade> = {}): Trade {
  return createTradeWithDefaults({
    id: overrides.id ?? crypto.randomUUID(),
    accountNumber: ACCOUNT,
    instrument: "MES",
    side: "Long",
    quantity: 1,
    entryPrice: "5000",
    closePrice: "5005",
    entryDate: "2026-09-30T14:00:00.000Z",
    closeDate: "2026-09-30T14:05:00.000Z",
    pnl: 25,
    commission: 1,
    timeInPosition: 300,
    userId: "u1",
    tags: [],
    groupId: null,
    entryId: "",
    closeId: "",
    ...overrides,
  })
}

describe("groupTradesForStats", () => {
  it("merges Lucid Sep 30 split-order Rithmic fills into one logical trade without mutating input", () => {
    const rawFills: RithmicProtocolFill[] = [
      {
        accountId: ACCOUNT,
        symbol: "MESZ6",
        transactionType: "SELL",
        fillPrice: 7761,
        fillSize: 1,
        fillId: "1245660",
        ssboe: atSec("2026-09-30T13:57:21Z"),
      },
      {
        accountId: ACCOUNT,
        symbol: "MESZ6",
        transactionType: "SELL",
        fillPrice: 7761,
        fillSize: 1,
        fillId: "1245661",
        ssboe: atSec("2026-09-30T13:57:21Z"),
      },
      {
        accountId: ACCOUNT,
        symbol: "MESZ6",
        transactionType: "SELL",
        fillPrice: 7761,
        fillSize: 1,
        fillId: "1245662",
        ssboe: atSec("2026-09-30T13:57:21Z"),
      },
      {
        accountId: ACCOUNT,
        symbol: "MESZ6",
        transactionType: "SELL",
        fillPrice: 7761,
        fillSize: 2,
        fillId: "1245663",
        ssboe: atSec("2026-09-30T13:57:22Z"),
      },
      {
        accountId: ACCOUNT,
        symbol: "MESZ6",
        transactionType: "1",
        fillPrice: 7764.75,
        fillSize: 5,
        fillId: "1246380",
        ssboe: atSec("2026-09-30T13:59:42Z"),
      },
    ]

    // Skip consolidateOrderFills to simulate stored split Trade rows in DB
    const { trades: splitRows } = buildTradesFromRithmicFills(
      rawFills,
      "u1",
      tickBySymbol,
    )
    expect(splitRows).toHaveLength(4)

    const winner = makeTrade({
      id: "win-1",
      instrument: "MES",
      side: "Long",
      quantity: 2,
      entryDate: "2026-09-30T14:15:00.000Z",
      closeDate: "2026-09-30T14:20:00.000Z",
      pnl: 150,
      commission: 2,
      timeInPosition: 300,
    })

    const allTrades = [...splitRows, winner]
    const snapshot = structuredClone(allTrades)

    // Without grouping: 1 win out of 5 rows -> 20% win rate
    const rawStats = calculateStatistics(allTrades)
    expect(rawStats.nbTrades).toBe(5)
    expect(rawStats.nbWin).toBe(1)
    expect(rawStats.nbLoss).toBe(4)
    expect(rawStats.winRate).toBeCloseTo(20)

    // With same-order grouping: 4 split rows collapse into 1 losing trade -> 50% win rate
    const grouped = groupTradesForStats(allTrades, {
      mode: "same-order",
      windowSeconds: 2,
      respectManualGroups: true,
    })
    expect(grouped).toHaveLength(2)
    expect(grouped[0].quantity).toBe(5)
    expect(grouped[0].pnl).toBeCloseTo(-93.75)
    expect(grouped[0].timeInPosition).toBe(141)

    const groupedStats = calculateStatistics(allTrades, [], undefined, {
      mode: "same-order",
      windowSeconds: 2,
      respectManualGroups: true,
    })
    expect(groupedStats.nbTrades).toBe(2)
    expect(groupedStats.nbWin).toBe(1)
    expect(groupedStats.nbLoss).toBe(1)
    expect(groupedStats.winRate).toBeCloseTo(50)
    expect(groupedStats.cumulativePnl).toBeCloseTo(rawStats.cumulativePnl)
    expect(groupedStats.cumulativeFees).toBeCloseTo(rawStats.cumulativeFees)

    // Input trades were never mutated
    expect(allTrades).toEqual(snapshot)
  })

  it("merges manual groupId rows even in mode='none' and honors respectManualGroups=false", () => {
    const t1 = makeTrade({
      id: "m1",
      groupId: "manual-grp-1",
      entryDate: "2026-09-30T10:00:00.000Z",
      closeDate: "2026-09-30T10:02:00.000Z",
      quantity: 2,
      pnl: 40,
      commission: 2,
      tags: ["breakout", "morning"],
    })
    const t2 = makeTrade({
      id: "m2",
      groupId: "manual-grp-1",
      entryDate: "2026-09-30T10:01:00.000Z",
      closeDate: "2026-09-30T10:05:00.000Z",
      quantity: 3,
      pnl: -10,
      commission: 3,
      tags: ["morning", "scale-in"],
    })
    const t3 = makeTrade({
      id: "standalone",
      groupId: null,
      entryDate: "2026-09-30T11:00:00.000Z",
      closeDate: "2026-09-30T11:05:00.000Z",
      quantity: 1,
      pnl: 20,
      commission: 1,
      tags: ["solo"],
    })

    const grouped = groupTradesForStats([t1, t2, t3], {
      mode: "none",
      respectManualGroups: true,
    })
    expect(grouped).toHaveLength(2)
    expect(grouped[0]).toMatchObject({
      accountNumber: ACCOUNT,
      instrument: "MES",
      side: "Long",
      quantity: 5,
      pnl: 30,
      commission: 5,
      entryDate: "2026-09-30T10:00:00.000Z",
      closeDate: "2026-09-30T10:05:00.000Z",
      timeInPosition: 300,
      tags: ["breakout", "morning", "scale-in"],
    })

    const ungrouped = groupTradesForStats([t1, t2, t3], {
      mode: "none",
      respectManualGroups: false,
    })
    expect(ungrouped).toHaveLength(3)
  })

  it("evaluates breakeven range on grouped net PnL (sum(pnl) - sum(commission))", () => {
    // Two split fills: +8 net and -6 net -> individually 1 win + 1 loss, combined +2 net (breakeven in [-5, 5])
    const bePair = [
      makeTrade({
        id: "be-1",
        entryDate: "2026-09-30T10:00:00.000Z",
        closeDate: "2026-09-30T10:01:00.000Z",
        pnl: 9,
        commission: 1,
      }),
      makeTrade({
        id: "be-2",
        entryDate: "2026-09-30T10:00:01.000Z",
        closeDate: "2026-09-30T10:01:01.000Z",
        pnl: -5,
        commission: 1,
      }),
    ]
    // Two split fills: +4 net each -> individually breakeven in [-5, 5], combined +8 net (win!)
    const winPair = [
      makeTrade({
        id: "w-1",
        entryDate: "2026-09-30T11:00:00.000Z",
        closeDate: "2026-09-30T11:01:00.000Z",
        pnl: 5,
        commission: 1,
      }),
      makeTrade({
        id: "w-2",
        entryDate: "2026-09-30T11:00:01.000Z",
        closeDate: "2026-09-30T11:01:00.500Z",
        pnl: 5,
        commission: 1,
      }),
    ]

    const stats = calculateStatistics(
      [...bePair, ...winPair],
      [],
      { min: -5, max: 5 },
      { mode: "same-order", windowSeconds: 2, respectManualGroups: true },
    )
    expect(stats.nbTrades).toBe(2)
    expect(stats.nbBe).toBe(1)
    expect(stats.nbWin).toBe(1)
    expect(stats.nbLoss).toBe(0)
    expect(stats.winRate).toBeCloseTo(50)
  })

  it("never merges distinct accounts, distinct instruments, or opposite sides", () => {
    const base = {
      entryDate: "2026-09-30T12:00:00.000Z",
      closeDate: "2026-09-30T12:05:00.000Z",
    }
    const trades = [
      makeTrade({ ...base, id: "a", accountNumber: "ACC-1", instrument: "MES", side: "Long" }),
      makeTrade({ ...base, id: "b", accountNumber: "ACC-2", instrument: "MES", side: "Long" }),
      makeTrade({ ...base, id: "c", accountNumber: "ACC-1", instrument: "MNQ", side: "Long" }),
      makeTrade({ ...base, id: "d", accountNumber: "ACC-1", instrument: "MES", side: "Short" }),
    ]

    expect(
      groupTradesForStats(trades, { mode: "same-order", windowSeconds: 30 }),
    ).toHaveLength(4)
    expect(
      groupTradesForStats(trades, { mode: "position" }),
    ).toHaveLength(4)
  })

  it("uses a sliding window without clock-bucket boundary bugs (:04.9 and :05.1)", () => {
    const t1 = makeTrade({
      id: "edge-1",
      entryDate: "2026-09-30T13:57:04.900Z",
      closeDate: "2026-09-30T13:59:24.900Z",
      quantity: 1,
      pnl: 10,
    })
    const t2 = makeTrade({
      id: "edge-2",
      entryDate: "2026-09-30T13:57:05.100Z",
      closeDate: "2026-09-30T13:59:25.100Z",
      quantity: 2,
      pnl: 20,
    })
    const t3 = makeTrade({
      id: "later",
      entryDate: "2026-09-30T13:57:08.500Z",
      closeDate: "2026-09-30T13:59:28.500Z",
      quantity: 1,
      pnl: 15,
    })

    // 2s window: :04.9 and :05.1 (0.2s apart) merge, :08.5 (3.4s later) stays separate
    const grouped2s = groupTradesForStats([t1, t2, t3], {
      mode: "same-order",
      windowSeconds: 2,
    })
    expect(grouped2s).toHaveLength(2)
    expect(grouped2s[0].quantity).toBe(3)
    expect(grouped2s[0].pnl).toBe(30)
    expect(grouped2s[1].quantity).toBe(1)

    // 5s window: all three chain within 5s
    const grouped5s = groupTradesForStats([t1, t2, t3], {
      mode: "same-order",
      windowSeconds: 5,
    })
    expect(grouped5s).toHaveLength(1)
    expect(grouped5s[0].quantity).toBe(4)
  })

  it("distinguishes same-order split fills from flat-to-flat positions with scale-ins/partials", () => {
    // Scale-out: same entry, partial exit at +2m, runner exit at +10m
    const partial1 = makeTrade({
      id: "p1",
      entryId: "E100",
      closeId: "C101",
      entryDate: "2026-09-30T10:00:00.000Z",
      closeDate: "2026-09-30T10:02:00.000Z",
      quantity: 2,
      pnl: 50,
    })
    const partial2 = makeTrade({
      id: "p2",
      entryId: "E100",
      closeId: "C102",
      entryDate: "2026-09-30T10:00:00.000Z",
      closeDate: "2026-09-30T10:10:00.000Z",
      quantity: 2,
      pnl: 120,
    })
    // Scale-in overlapping the runner
    const scaleIn = makeTrade({
      id: "p3",
      entryId: "E101",
      closeId: "C103",
      entryDate: "2026-09-30T10:05:00.000Z",
      closeDate: "2026-09-30T10:12:00.000Z",
      quantity: 1,
      pnl: -20,
    })
    // Brand new position after going flat at 10:12:00
    const nextPosition = makeTrade({
      id: "p4",
      entryId: "E200",
      closeId: "C200",
      entryDate: "2026-09-30T10:12:01.000Z",
      closeDate: "2026-09-30T10:15:00.000Z",
      quantity: 1,
      pnl: 30,
    })

    const trades = [partial1, partial2, scaleIn, nextPosition]

    // same-order keeps scale-outs and scale-ins separate
    const sameOrder = groupTradesForStats(trades, {
      mode: "same-order",
      windowSeconds: 5,
    })
    expect(sameOrder).toHaveLength(4)

    // position merges all overlapping legs [10:00..10:12] into 1 trade, keeps [10:12:01..10:15] separate
    const positions = groupTradesForStats(trades, { mode: "position" })
    expect(positions).toHaveLength(2)
    expect(positions[0]).toMatchObject({
      quantity: 5,
      pnl: 150,
      entryDate: "2026-09-30T10:00:00.000Z",
      closeDate: "2026-09-30T10:12:00.000Z",
      timeInPosition: 720,
    })
    expect(positions[1]).toMatchObject({
      quantity: 1,
      pnl: 30,
    })
  })

  it("applies tradeGrouping consistently in PDF statement summary and distribution", () => {
    const pdfTrades: PdfTrade[] = [
      {
        entryDate: "2026-09-30T13:57:21.000Z",
        closeDate: "2026-09-30T13:59:42.000Z",
        pnl: -18.75,
        commission: 1,
        accountNumber: ACCOUNT,
        side: "Short",
        quantity: 1,
        instrument: "MES",
        timeInPosition: 141,
      },
      {
        entryDate: "2026-09-30T13:57:22.000Z",
        closeDate: "2026-09-30T13:59:42.000Z",
        pnl: -37.5,
        commission: 2,
        accountNumber: ACCOUNT,
        side: "Short",
        quantity: 2,
        instrument: "MES",
        timeInPosition: 140,
      },
      {
        entryDate: "2026-09-30T14:15:00.000Z",
        closeDate: "2026-09-30T14:20:00.000Z",
        pnl: 100,
        commission: 2,
        accountNumber: ACCOUNT,
        side: "Long",
        quantity: 2,
        instrument: "MES",
        timeInPosition: 300,
      },
    ]

    const grouping = { mode: "same-order" as const, windowSeconds: 2, respectManualGroups: true }
    const summary = computeSummary(pdfTrades, undefined, grouping)
    const charts = computeChartData(pdfTrades, "UTC", undefined, grouping)

    expect(summary.totalTrades).toBe(2)
    expect(summary.winRate).toBeCloseTo(50)
    expect(charts.distribution).toEqual({ win: 1, breakeven: 0, loss: 1 })
  })

  it("does not merge trades days apart that share recycled fill IDs or generic importer labels", () => {
    const day1 = makeTrade({
      id: "d1",
      entryId: "1245660",
      closeId: "1246380",
      entryDate: "2026-09-29T13:57:21.000Z",
      closeDate: "2026-09-29T13:59:42.000Z",
      pnl: 50,
    })
    const day2 = makeTrade({
      id: "d2",
      entryId: "1245660",
      closeId: "1246380",
      entryDate: "2026-09-30T13:57:21.000Z",
      closeDate: "2026-09-30T13:59:42.000Z",
      pnl: -25,
    })
    const nt1 = makeTrade({
      id: "nt1",
      entryId: "Entry1",
      closeId: "Profit target",
      entryDate: "2026-09-30T10:00:00.000Z",
      closeDate: "2026-09-30T10:05:00.000Z",
      pnl: 40,
    })
    const nt2 = makeTrade({
      id: "nt2",
      entryId: "Entry1",
      closeId: "Profit target",
      entryDate: "2026-09-30T11:00:00.000Z",
      closeDate: "2026-09-30T11:05:00.000Z",
      pnl: 40,
    })

    const grouped = groupTradesForStats([day1, day2, nt1, nt2], {
      mode: "same-order",
      windowSeconds: 2,
    })
    expect(grouped).toHaveLength(4)
  })

  it("preserves payout eligibility for all accounts in a multi-account manual group", () => {
    const t1 = makeTrade({
      id: "ma-1",
      accountNumber: "ACC-A",
      groupId: "multi-acc-grp",
      pnl: 100,
      commission: 2,
    })
    const t2 = makeTrade({
      id: "ma-2",
      accountNumber: "ACC-B",
      groupId: "multi-acc-grp",
      pnl: 100,
      commission: 2,
    })
    const accounts = [
      {
        number: "ACC-A",
        resetDate: null,
        payouts: [{ amount: 500, date: "2026-09-30T15:00:00.000Z" }],
      },
      {
        number: "ACC-B",
        resetDate: null,
        payouts: [{ amount: 750, date: "2026-09-30T15:00:00.000Z" }],
      },
    ] as unknown as Parameters<typeof calculateStatistics>[1]

    const stats = calculateStatistics([t1, t2], accounts, undefined, {
      mode: "same-order",
      windowSeconds: 2,
      respectManualGroups: true,
    })
    expect(stats.nbTrades).toBe(1)
    expect(stats.nbPayouts).toBe(2)
    expect(stats.totalPayouts).toBe(1250)
  })

  it("requires at least one cluster member to match both entry and close window bounds", () => {
    const baseMs = Date.parse("2026-09-30T14:00:00.000Z")
    const iso = (offsetSec: number) => new Date(baseMs + offsetSec * 1000).toISOString()

    // (0, 60) and (2, 62) are within 2s on both entry & close -> merge
    // (4, 58) is 4s from (0, 60) on entry and 4s from (2, 62) on close -> must NOT merge
    const t1 = makeTrade({ id: "w1", entryDate: iso(0), closeDate: iso(60), quantity: 1 })
    const t2 = makeTrade({ id: "w2", entryDate: iso(2), closeDate: iso(62), quantity: 1 })
    const t3 = makeTrade({ id: "w3", entryDate: iso(4), closeDate: iso(58), quantity: 1 })

    const grouped = groupTradesForStats([t1, t2, t3], {
      mode: "same-order",
      windowSeconds: 2,
    })
    expect(grouped).toHaveLength(2)
    expect(grouped[0].quantity).toBe(2)
    expect(grouped[1].quantity).toBe(1)
  })

  it("normalizes floating-point residue on grouped monetary totals for exact breakeven classification", () => {
    const f1 = makeTrade({
      id: "fp-1",
      entryDate: "2026-09-30T14:00:00.000Z",
      closeDate: "2026-09-30T14:01:00.000Z",
      pnl: 0.1,
      commission: 0.15,
    })
    const f2 = makeTrade({
      id: "fp-2",
      entryDate: "2026-09-30T14:00:01.000Z",
      closeDate: "2026-09-30T14:01:00.500Z",
      pnl: 0.2,
      commission: 0.15,
    })

    const grouping = { mode: "same-order" as const, windowSeconds: 2, respectManualGroups: true }
    const stats = calculateStatistics([f1, f2], [], { min: 0, max: 0 }, grouping)
    expect(stats.nbTrades).toBe(1)
    expect(stats.nbBe).toBe(1)
    expect(stats.nbWin).toBe(0)
    expect(stats.nbLoss).toBe(0)
    expect(stats.winRate).toBe(0)

    const pdfSummary = computeSummary(
      [f1, f2].map((t) => ({
        entryDate: t.entryDate,
        closeDate: t.closeDate,
        pnl: t.pnl,
        commission: t.commission,
        accountNumber: t.accountNumber,
        side: t.side,
        quantity: t.quantity,
        instrument: t.instrument,
        timeInPosition: t.timeInPosition,
      })),
      { min: 0, max: 0 },
      grouping,
    )
    expect(pdfSummary.totalTrades).toBe(1)
    expect(pdfSummary.winRate).toBe(0)
  })

  it("keeps disjoint back-to-back scalps separate while merging overlapping split fills", () => {
    const baseMs = Date.parse("2026-09-30T14:00:00.000Z")
    const iso = (offsetSec: number) => new Date(baseMs + offsetSec * 1000).toISOString()

    // Disjoint back-to-back scalps: 0–1s and 2–3s (within 2s window, but no overlapping exposure)
    const scalp1 = makeTrade({ id: "s1", entryDate: iso(0), closeDate: iso(1), pnl: 10 })
    const scalp2 = makeTrade({ id: "s2", entryDate: iso(2), closeDate: iso(3), pnl: -10 })
    expect(
      groupTradesForStats([scalp1, scalp2], { mode: "same-order", windowSeconds: 2 }),
    ).toHaveLength(2)

    // Overlapping split fills: 0–60s and 1–61s
    const fill1 = makeTrade({ id: "o1", entryDate: iso(0), closeDate: iso(60), quantity: 1, pnl: 20 })
    const fill2 = makeTrade({ id: "o2", entryDate: iso(1), closeDate: iso(61), quantity: 2, pnl: 40 })
    const merged = groupTradesForStats([fill1, fill2], { mode: "same-order", windowSeconds: 2 })
    expect(merged).toHaveLength(1)
    expect(merged[0].quantity).toBe(3)
    expect(merged[0].pnl).toBe(60)
  })
})
