import { describe, expect, it } from 'vitest'
import type { Account } from '@/context/data-provider'
import { computeAccountMetrics } from '@/lib/account-metrics'
import type { Trade } from '@/prisma/generated/prisma/browser'
import { propFirms } from './config'
import { buildAccountRulesVisual as preview } from './account-rules-visual'

const account = { startingBalance: 50_000, profitTarget: 3_000, drawdownThreshold: 2_000 }
const trailing = { ...account, trailingDrawdown: true }

describe('account rules preview', () => {
  it('identifies example amounts without inventing optional rules', () => {
    const empty = preview({ startingBalance: 0, drawdownThreshold: 0 })
    expect(empty).toMatchObject({
      start: 50_000, targetBalance: 53_000, initialFloor: 48_000,
      examples: { start: true, target: true, drawdown: true },
      buffer: 0, dailyLimit: null, lockFloor: null,
    })
    expect(empty.days).toHaveLength(12)
    expect(empty.balancePoints).toEqual(preview({}).balancePoints)
    expect(preview({ ...account, profitTarget: 0 }).targetBalance).toBeNull()
  })

  it('keeps the path, bands and rule levels in view across the bundled account sizes', () => {
    for (const firm of Object.values(propFirms)) {
      for (const size of Object.values(firm.accountSizes)) {
        const settings = {
          startingBalance: size.balance, profitTarget: size.target, drawdownThreshold: size.drawdown,
          trailingDrawdown: size.trailing === 'EOD' || size.trailing === 'Intraday',
          trailing: size.trailing, trailingStopProfit: size.target,
          dailyLoss: size.dailyLoss, dailyLossUnit: size.dailyLossUnit,
        }
        for (const kind of ['balance', 'drawdown', 'daily'] as const) {
          const chart = preview(settings, kind)
          const values = chart.balance.map(p => p.value)
          if (kind === 'balance') values.push(chart.targetBalance ?? chart.start)
          if (kind === 'drawdown') values.push(...chart.floor.map(p => p.value), chart.lockFloor ?? chart.start)
          if (kind === 'daily') values.push(...chart.days.map(day => day.dailyFloor ?? day.open))
          expect(values.every(value => chart.y(value) >= 0 && chart.y(value) <= 100), size.name).toBe(true)
        }
      }
    }
  })

  it('scales each plot independently of hidden rules', () => {
    const largeLoss = { ...account, dailyLoss: 40_000, buffer: 80_000 }
    expect(preview(largeLoss, 'balance').scale).toEqual(preview(account, 'balance').scale)
    expect(preview(largeLoss, 'drawdown').scale).toEqual({ min: 48_000, max: 130_000 })
    expect(preview(largeLoss, 'daily').scale).toEqual({ min: 10_000, max: 53_660 })
  })

  it('draws the configured starting balance, target and flat floor even with stale trailing fields', () => {
    const chart = preview({
      startingBalance: 100_000, profitTarget: 6_000, drawdownThreshold: 3_500,
      trailingDrawdown: false, trailing: 'Intraday', trailingStopProfit: 2_000,
    }, 'drawdown')
    expect(chart.examples).toEqual({ start: false, target: false, drawdown: false })
    expect(chart.balance[0].value).toBe(100_000)
    expect(chart.targetBalance).toBe(106_000)
    expect(chart.lockFloor).toBeNull()
    expect(chart.floor).toEqual([{ time: 0, value: 96_500 }, { time: 12, value: 96_500 }])
    expect(chart.y(106_000)).toBeLessThan(chart.y(100_000))
    expect(chart.y(100_000)).toBeLessThan(chart.y(96_500))
  })

  it('steps only at record closes for end-of-day trailing', () => {
    const chart = preview({ ...trailing, trailing: 'EOD' })
    let peak = account.startingBalance
    for (const day of chart.days) {
      const step = chart.floor.filter(p => p.time === day.index + 1)
      if (day.close > peak) {
        expect(step[0].value).toBe(peak - account.drawdownThreshold)
        peak = day.close
        expect(step[1].value).toBe(peak - account.drawdownThreshold)
      } else {
        expect(step).toHaveLength(0)
      }
    }
    expect(chart.floor.every(p => Number.isInteger(p.time))).toBe(true)
  })

  it('tracks intraday peaks before close and stays flat through pullbacks', () => {
    const chart = preview({ ...trailing, trailing: 'Intraday' })
    const firstHigh = Math.max(...chart.balance.filter(p => p.time < 1).map(p => p.value))
    expect(firstHigh).toBeGreaterThan(chart.days[0].close)
    expect(chart.floor.filter(p => p.time < 1).at(-1)?.value).toBe(firstHigh - chart.drawdown)
    expect(chart.floor.at(-1)?.value).toBe(Math.max(...chart.balance.map(p => p.value)) - chart.drawdown)
    for (const [i, point] of chart.floor.entries()) {
      if (!i) continue
      expect(point.time).toBeGreaterThanOrEqual(chart.floor[i - 1].time)
      expect(point.value).toBeGreaterThanOrEqual(chart.floor[i - 1].value)
    }
  })

  it.each(['Intraday', 'EOD'])('locks the %s floor at start + stop profit − drawdown', mode => {
    const chart = preview({ ...trailing, trailing: mode, trailingStopProfit: 2_100 })
    expect(chart.lockFloor).toBe(50_100)
    expect(chart.floor.at(-1)?.value).toBe(50_100)
    expect(chart.floor.every(p => p.value <= 50_100)).toBe(true)
    const lock = chart.floor.find(p => p.value === chart.lockFloor)!
    expect(Number.isInteger(lock.time)).toBe(mode === 'EOD')
    expect(lock.time).toBeLessThan(chart.days.length)
  })

  it('restarts each loss band at the day open with a fixed percentage of account size', () => {
    const chart = preview({ ...account, dailyLossUnit: 'percent', dailyLoss: 4 })
    expect(chart.dailyLimit).toBe(2_000)
    expect(chart.days).toEqual(preview({ ...account, dailyLossUnit: 'amount', dailyLoss: 2_000 }).days)
    for (const day of chart.days) {
      expect(day.open).toBe(chart.days[day.index - 1]?.close ?? account.startingBalance)
      expect(day.dailyFloor).toBe(day.open - 2_000)
    }
    expect(preview({ ...account, startingBalance: 100_000, dailyLossUnit: 'percent', dailyLoss: 4 }).dailyLimit).toBe(4_000)
    expect(preview({ ...account, dailyLoss: 0 }).days.every(day => day.dailyFloor == null)).toBe(true)
  })

  it('counts the threshold inclusively and compares best day to total net profit', () => {
    const chart = preview({ ...account, minPnlToCountAsDay: 300, consistencyPercentage: 30 })
    expect(chart.days[0]).toMatchObject({ pnl: 300, counted: true })
    expect(chart.days.filter(day => day.counted).map(day => day.index + 1)).toEqual([1, 2, 4, 7, 8, 10, 11, 12])
    expect(chart.counted).toBe(8)
    expect(chart.consistency).toEqual({ best: 780, total: 3_480, base: 3_480, ratio: 780 / 3_480, limit: 30 })
    expect(preview({ ...account, consistencyPercentage: 100 }).consistency.limit).toBeNull()
  })

  it.each(['EOD', 'Intraday'])('matches account metrics on the simulated %s trades', mode => {
    for (const buffer of [0, 500, 1_200, 3_500]) {
      const settings = {
        ...trailing, number: 'demo', trailing: mode, trailingStopProfit: 2_500,
        buffer, minPnlToCountAsDay: 250, consistencyPercentage: 30,
      }
      const chart = preview(settings)
      const trades: Trade[] = []
      let last = chart.start
      for (const point of chart.balance.slice(1)) {
        if (mode === 'EOD' && !Number.isInteger(point.time)) continue
        trades.push({
          entryDate: new Date(Date.UTC(2026, 0, Math.ceil(point.time), trades.length % 3)).toISOString(),
          accountNumber: settings.number, pnl: point.value - last, commission: 0,
        } as Trade)
        last = point.value
      }
      const { metrics } = computeAccountMetrics(settings as Account, trades)
      expect(chart.counted).toBe(metrics.validTradingDays)
      expect(chart.floor.at(-1)?.value).toBe(metrics.drawdownLevel)
      expect(chart.consistency.total).toBe(metrics.totalProfit)
      expect(chart.consistency.best).toBe(metrics.highestProfitDay)
      if (metrics.hasProfitableData) {
        expect(chart.consistency.base * 0.3).toBeCloseTo(metrics.maxAllowedDailyProfit!)
        expect(chart.consistency.ratio! <= 0.3).toBe(metrics.isConsistent)
      } else {
        expect(chart.consistency.ratio).toBeNull()
      }
    }
  })

  it('excludes pre-buffer days but keeps the crossing trade, and trails only eligible profit', () => {
    const chart = preview({ ...trailing, buffer: 500, considerBuffer: true })
    const all = preview({ ...trailing, buffer: 500, considerBuffer: false })
    expect(chart.days[0].counted).toBe(false)
    expect(chart.days[1].counted).toBe(true)
    expect(all.days[0].counted).toBe(true)
    expect(chart.consistency.total).toBe(all.consistency.total - 500)
    expect(chart.floor.at(-1)?.value).toBe(all.floor.at(-1)!.value - 500)
    const below = preview({ ...trailing, buffer: 5_000 })
    expect(below.consistency.ratio).toBeNull()
    expect(below.counted).toBe(0)
    expect(below.floor.at(-1)?.value).toBe(below.initialFloor)
  })
})
