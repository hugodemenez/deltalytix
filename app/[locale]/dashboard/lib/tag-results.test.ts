import { describe, expect, it } from 'vitest'
import { aggregateTagResults } from './tag-results'

describe('aggregateTagResults', () => {
  it('counts the full net result once per distinct tag and ranks rows by net P&L', () => {
    const rows = aggregateTagResults([
      { tags: ['Breakout', 'Retest', 'Breakout'], pnl: 105, commission: 5 },
      { tags: ['Breakout'], pnl: -45, commission: 5 },
      { tags: [], pnl: 101, commission: 21 },
    ])

    expect(rows.map(({ tag, tradeCount, netPnl }) => [tag, tradeCount, netPnl])).toEqual([
      ['Retest', 1, 100],
      [null, 1, 80],
      ['Breakout', 2, 50],
    ])
  })

  it('uses net outcomes for averages and counts breakevens in the win rate denominator', () => {
    const [row] = aggregateTagResults([
      { tags: ['Pullback'], pnl: 42, commission: 2 },
      { tags: ['Pullback'], pnl: 21, commission: 1 },
      { tags: ['Pullback'], pnl: 1, commission: 3 },
      { tags: ['Pullback'], pnl: -16, commission: 2 },
      { tags: ['Pullback'], pnl: 2, commission: 2 },
    ])

    expect(row).toEqual({
      tag: 'Pullback', tradeCount: 5, netPnl: 40, winRate: 0.4,
      profitFactor: 3, averageWin: 30, averageLoss: -10,
    })
  })

  it('applies the dashboard breakeven range while retaining all net P&L for profit factor', () => {
    const [row] = aggregateTagResults([
      { tags: [], pnl: 10, commission: 0 },
      { tags: [], pnl: 2, commission: 0 },
      { tags: [], pnl: -2, commission: 0 },
      { tags: [], pnl: -4, commission: 0 },
    ], { min: -2, max: 2 })

    expect(row).toMatchObject({
      netPnl: 6, winRate: 0.25, profitFactor: 2, averageWin: 10, averageLoss: -4,
    })
  })

  it('keeps a literal Untagged tag separate and handles no losses or only flat trades', () => {
    const [winner, flat] = aggregateTagResults([
      { tags: ['Untagged'], pnl: 10, commission: 1 },
      { tags: [], pnl: 1, commission: 1 },
    ])

    expect(winner).toMatchObject({ tag: 'Untagged', profitFactor: Infinity, averageLoss: null })
    expect(flat).toMatchObject({ tag: null, profitFactor: 1, averageWin: null, averageLoss: null })
  })

  it('returns no rows for an empty selection', () => {
    expect(aggregateTagResults([])).toEqual([])
  })
})
