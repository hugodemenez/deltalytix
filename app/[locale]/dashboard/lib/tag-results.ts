import { tradeNetPnl } from '@/lib/trade-screenshots'
import type { Trade } from '@/prisma/generated/prisma/browser'
import { classifyTradeOutcome, type BreakevenRange } from '@/types/breakeven'

type TaggedTrade = Pick<Trade, 'tags' | 'pnl' | 'commission'>

interface TagTotals {
  tradeCount: number
  netPnl: number
  wins: number
  losses: number
  winTotal: number
  lossTotal: number
  grossProfit: number
  grossLoss: number
}

export function aggregateTagResults(trades: readonly TaggedTrade[], range?: BreakevenRange) {
  // Keep the untagged group distinct from any user-defined tag name.
  const totals = new Map<string | null, TagTotals>()

  for (const trade of trades) {
    const pnl = tradeNetPnl(trade)
    const outcome = classifyTradeOutcome(pnl, range)
    const tags = new Set(trade.tags.map(tag => tag.trim()).filter(Boolean))

    for (const tag of tags.size ? tags : [null]) {
      let row = totals.get(tag)
      if (!row) {
        row = {
          tradeCount: 0, netPnl: 0, wins: 0, losses: 0,
          winTotal: 0, lossTotal: 0, grossProfit: 0, grossLoss: 0,
        }
        totals.set(tag, row)
      }

      row.tradeCount++
      row.netPnl += pnl
      // Like the dashboard profit factor, include all net gains and losses,
      // even when the user's breakeven range excludes them from win/loss stats.
      row.grossProfit += Math.max(pnl, 0)
      row.grossLoss += Math.max(-pnl, 0)
      if (outcome === 'win') {
        row.wins++
        row.winTotal += pnl
      } else if (outcome === 'loss') {
        row.losses++
        row.lossTotal += pnl
      }
    }
  }

  return Array.from(totals, ([tag, row]) => ({
    tag,
    tradeCount: row.tradeCount,
    netPnl: row.netPnl,
    winRate: row.wins / row.tradeCount,
    profitFactor: row.grossLoss > 0
      ? row.grossProfit / row.grossLoss
      : row.grossProfit > 0 ? Infinity : 1,
    averageWin: row.wins ? row.winTotal / row.wins : null,
    averageLoss: row.losses ? row.lossTotal / row.losses : null,
  })).sort((a, b) => b.netPnl - a.netPnl)
}
