import type { Account } from '@/context/data-provider'
import { dailyLossAmount, normalizeDailyLoss } from '@/lib/daily-loss'

type Rules = Partial<Pick<Account,
  | 'startingBalance' | 'profitTarget' | 'drawdownThreshold'
  | 'trailingDrawdown' | 'trailing' | 'trailingStopProfit'
  | 'buffer' | 'considerBuffer' | 'dailyLoss' | 'dailyLossUnit'
  | 'minPnlToCountAsDay' | 'consistencyPercentage' | 'minTradingDaysForPayout'
>>

// Illustrate EOD with one trade at each close and intraday with three trades.
// The live account metrics always update the high-water mark per trade.
const sessions = [
  [-4, 14, 10], [18, 30, 23], [27, 12, 16], [25, 46, 42],
  [38, 56, 49], [51, 37, 44], [57, 72, 65], [61, 89, 84],
  [87, 71, 76], [82, 98, 92], [88, 110, 104], [113, 122, 116],
]

type Point = { time: number; value: number }

function positive(value?: number | null) {
  return value && Number.isFinite(value) && value > 0 ? value : 0
}

export type BalanceField = 'startingBalance' | 'profitTarget' | 'drawdownThreshold' | 'buffer' | 'dailyLoss' | 'trailingStopProfit'
export type PlotKind = 'balance' | 'drawdown' | 'daily'
export type RuleField = BalanceField | 'consistencyPercentage' | 'minTradingDaysForPayout'
type Scale = { min: number; max: number }
const plotHeight = 84 // percent of the viewBox, leaving room for the handles

export function balanceToY(value: number, scale: Scale) {
  return (100 - plotHeight) / 2 + plotHeight * (scale.max - value) / (scale.max - scale.min || 1)
}

export function buildAccountRulesVisual(rules: Rules, kind: PlotKind = 'balance', fixedScale?: Scale) {
  const size = positive(rules.startingBalance)
  const threshold = positive(rules.drawdownThreshold)
  const target = positive(rules.profitTarget)
  const examples = { start: !size, drawdown: !threshold, target: !size && !threshold && !target }
  const start = size || 50_000
  const drawdown = threshold || Math.min(start, 2_000)
  // The example can still move without a target. Only a blank form gets a sample target line.
  const move = target || 3_000
  const targetBalance = (target || examples.target) ? start + move : null
  const mode: 'static' | 'intraday' | 'eod' = !rules.trailingDrawdown ? 'static' : rules.trailing === 'Intraday' ? 'intraday' : 'eod'
  const stop = mode === 'static' ? 0 : positive(rules.trailingStopProfit)
  const initialFloor = start - drawdown
  const lockFloor = stop ? initialFloor + stop : null
  const buffer = positive(rules.buffer)
  const excluded = (rules.considerBuffer ?? true) ? buffer : 0
  const dailyRule = {
    startingBalance: start,
    dailyLoss: normalizeDailyLoss(rules.dailyLoss, rules.dailyLossUnit),
    dailyLossUnit: rules.dailyLossUnit,
  }
  const dailyLimit = dailyLossAmount(dailyRule)
  const minPnl = rules.minPnlToCountAsDay ?? 0

  const eligible: Point[] = [{ time: 0, value: start }]
  let crossed = false
  const balance: Point[] = [{ time: 0, value: start }]
  const floor: Point[] = [{ time: 0, value: initialFloor }]
  let peak = 0
  let previous = balance[0]

  function addMark(time: number, value: number, isClose: boolean) {
    const next = { time, value }
    balance.push(next)
    if (excluded && (mode === 'intraday' || isClose)) {
      if (value >= start + excluded) crossed = true
      // The drawdown comparison can dip below start after crossing the buffer.
      eligible.push({ time, value: crossed ? value - excluded : start })
    }
    if (mode === 'intraday' || (mode === 'eod' && isClose)) {
      // Only profit above an excluded buffer advances the high-water mark.
      const profit = value - start - excluded
      const nextPeak = Math.min(profit, stop || Infinity)
      if (nextPeak > peak) {
        // At EOD both points share a timestamp (a vertical step). Intraday,
        // interpolate the exact instants the old peak and the lock are crossed.
        const crossing = (level: number) => mode === 'eod' ? time :
          previous.time + (time - previous.time) * ((start + excluded + level - previous.value) / (value - previous.value))
        floor.push({ time: crossing(peak), value: initialFloor + peak })
        floor.push({ time: crossing(nextPeak), value: initialFloor + nextPeak })
        peak = nextPeak
      }
    }
    previous = next
  }

  const amount = (percent: number) => start + Math.round(move * percent) / 100
  const days = sessions.map(([first, second, close], index) => {
    const open = previous.value
    const marks = [amount(first), amount(second), amount(close)]
    addMark(index + 0.3, marks[0], false)
    addMark(index + 0.7, marks[1], false)
    addMark(index + 1, marks[2], true)

    // Account metrics keep a crossing trade in full, including a loss back
    // through the threshold. Only those trades contribute to daily P&L.
    let included = false
    let pnl = 0
    let prior = open
    for (const value of mode === 'intraday' ? marks : [marks[2]]) {
      if (!excluded || Math.max(prior, value) >= start + excluded) {
        included = true
        pnl += value - prior
      }
      prior = value
    }
    pnl = Math.round(pnl * 100) / 100
    return {
      index, open, close: previous.value, pnl, included, counted: included && pnl >= minPnl,
      dailyFloor: dailyLimit == null ? null : open - dailyLimit,
    }
  })
  floor.push({ time: days.length, value: initialFloor + peak })

  const total = Math.max(0, Math.round((previous.value - start - excluded) * 100) / 100)
  const best = Math.max(0, ...days.filter(day => day.included).map(day => day.pnl))
  const limit = rules.consistencyPercentage ?? 100
  const base = Math.max(total, targetBalance == null ? 0 : move)
  const ratio = total > 0 ? best / base : null
  // Fit only visible series. A large loss limit must not flatten the other charts.
  const values = balance.map(p => p.value)
  if (kind === 'drawdown') {
    values.push(initialFloor, start + buffer, lockFloor ?? start, ...eligible.map(p => p.value))
  } else if (kind === 'daily') {
    values.push(...days.map(day => day.dailyFloor ?? day.open))
  } else {
    values.push(targetBalance ?? start)
  }
  const min = Math.min(...values)
  const max = Math.max(...values)
  // One horizontal unit per session, with Y normalized to a 100-unit viewBox.
  // Keep the original bounds while dragging inward. Expand outward only as
  // needed so that a large drag cannot push the path out of the viewport.
  const scale = fixedScale
    ? { min: Math.min(min, fixedScale.min), max: Math.max(max, fixedScale.max) }
    : { min, max }
  const y = (value: number) => balanceToY(value, scale)
  const points = (line: Point[]) => line.map(p => `${p.time},${y(p.value)}`).join(' ')
  const horizontal = (value: number, x = 0, width = days.length) => `M${x} ${y(value)}h${width}`
  const paths: Record<BalanceField, string> = {
    startingBalance: horizontal(start),
    profitTarget: targetBalance == null ? '' : horizontal(targetBalance),
    buffer: buffer ? horizontal(start + buffer) : '',
    dailyLoss: days.map(day => day.dailyFloor == null ? '' : horizontal(day.dailyFloor, day.index, 1)).join(''),
    drawdownThreshold: `M${points(floor)}`,
    trailingStopProfit: lockFloor == null ? '' : horizontal(lockFloor, days.length - 3, 3),
  }

  return {
    start, targetBalance, target: targetBalance == null ? 0 : move, drawdown, initialFloor, mode, stop, lockFloor,
    buffer, excluded, dailyRule, dailyLimit, minPnl, days, balance, floor,
    kind, examples, payoutDays: rules.minTradingDaysForPayout ?? 0,
    counted: days.filter(day => day.counted).length,
    consistency: { best, total, base, ratio, limit: limit === 100 ? null : limit },
    paths, scale, y, balancePoints: points(balance), eligiblePoints: excluded ? points(eligible) : null,
  }
}

export type RulesVisual = ReturnType<typeof buildAccountRulesVisual>

// Spread handles across different sessions so coincident levels stay editable.
// Values are in form units. Positions are in absolute balance dollars.
export function ruleLevels(chart: RulesVisual) {
  const { start, initialFloor, dailyRule } = chart
  const percent = dailyRule.dailyLossUnit === 'percent'
  const day = chart.days[6]
  // Even an account smaller than one snap step needs a positive upper bound.
  const maxLoss = Math.floor(start / 50) * 50 || start
  const minimum = Math.min(50, maxLoss)
  const minSize = chart.examples.drawdown ? 50 : Math.max(50, Math.ceil(chart.drawdown / 50) * 50)
  const maxSize = Math.max(10_000_000, Math.ceil(start / 50) * 50, minSize)
  function level(field: BalanceField, time: number, balance: number, value: number, min: number, max: number) {
    const isPercent = field === 'dailyLoss' && percent
    return {
      orientation: 'vertical' as const, field, value, min: Math.min(min, value), max, step: isPercent ? 0.5 : 50,
      dollarsPerUnit: isPercent ? start / 100 : 1,
      direction: field === 'drawdownThreshold' || field === 'dailyLoss' ? -1 : 1,
      x: 100 * time / chart.days.length, y: chart.y(balance),
    }
  }

  const levels = [
    level('startingBalance', 2.5, start, start, minSize, maxSize),
    level('profitTarget', 8.5, chart.targetBalance ?? start, chart.target, minimum, maxLoss),
    level('drawdownThreshold', 0.3, initialFloor, chart.drawdown, minimum, maxLoss),
    level('buffer', 6.5, start + chart.buffer, chart.buffer, 0, maxLoss),
    level('dailyLoss', day.index + 0.5, day.dailyFloor ?? day.open, dailyRule.dailyLoss ?? 0, 0, percent ? 100 : maxLoss),
  ]
  if (chart.mode !== 'static') {
    levels.push(level('trailingStopProfit', 11, chart.lockFloor ?? initialFloor, chart.stop, minimum, maxLoss))
  }
  return levels
}

export function consistencyLevel(chart: RulesVisual) {
  const value = chart.consistency.limit ?? 100
  return {
    orientation: 'horizontal' as const, field: 'consistencyPercentage' as const, min: value === 0 ? 0 : 0.5, max: 100, step: 0.5,
    x: Math.max(0, Math.min(100, value)), y: 50, value,
  }
}

export function payoutLevel(chart: RulesVisual, initialDays: number | null = chart.payoutDays) {
  // Keep the original range when dragging a minimum longer than the example.
  const max = Math.max(chart.days.length, initialDays ?? 0)
  return {
    orientation: 'horizontal' as const, field: 'minTradingDaysForPayout' as const, min: 0, max, step: 1,
    x: Math.max(0, 100 * chart.payoutDays / max), y: 50, value: chart.payoutDays,
  }
}

export type RuleLevel = ReturnType<typeof ruleLevels>[number] | ReturnType<typeof consistencyLevel> | ReturnType<typeof payoutLevel>

export function snapRuleValue(level: RuleLevel, value: number) {
  if (value <= level.min) return level.min
  if (value >= level.max) return level.max
  return Math.min(level.max, Math.max(level.min, Math.round(value / level.step) * level.step))
}

// Always measure from pointer-down, even if the form has re-rendered or a
// different segment of the trailing floor was grabbed.
export function dragRuleValue(level: RuleLevel, scale: Scale, length: number, delta: number) {
  if (length <= 0 || !delta) return level.value
  if (level.orientation === 'horizontal') return snapRuleValue(level, level.value + level.max * delta / length)
  const dollars = -delta * (scale.max - scale.min) / (length * plotHeight / 100)
  return snapRuleValue(level, level.value + level.direction * dollars / level.dollarsPerUnit)
}

export function keyboardRuleValue(level: RuleLevel, key: string) {
  // Move to the next grid point in the requested direction, even when the
  // form contains an unsnapped value from a template or unit conversion.
  const up = Math.floor(level.value / level.step)
  const down = Math.ceil(level.value / level.step)
  switch (key) {
    case 'Home': return level.min
    case 'End': return level.max
    case 'ArrowRight':
    case 'ArrowUp': return snapRuleValue(level, (up + 1) * level.step)
    case 'ArrowLeft':
    case 'ArrowDown': return snapRuleValue(level, (down - 1) * level.step)
    case 'PageUp': return snapRuleValue(level, (up + 10) * level.step)
    case 'PageDown': return snapRuleValue(level, (down - 10) * level.step)
    default: return null
  }
}
