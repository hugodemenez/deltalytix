import { describe, expect, it } from 'vitest'
import { convertDailyLossUnit, dailyLossAmount } from '@/lib/daily-loss'
import {
  balanceToY, buildAccountRulesVisual, consistencyLevel, dragRuleValue, keyboardRuleValue, ruleLevels,
  type BalanceField,
} from './account-rules-visual'

const account = {
  startingBalance: 50_000, profitTarget: 3_000, drawdownThreshold: 2_000,
  trailingDrawdown: true, trailingStopProfit: 2_500, buffer: 500,
  dailyLoss: 4, dailyLossUnit: 'percent',
} as const

const chart = buildAccountRulesVisual(account)
const height = 200
const pixels = (dollars: number) =>
  (balanceToY(chart.start + dollars, chart.scale) - chart.y(chart.start)) * height / 100
const level = (field: BalanceField, visual = chart) => ruleLevels(visual).find(item => item.field === field)!
const drag = (field: BalanceField, dollars: number) =>
  dragRuleValue(level(field), chart.scale, height, pixels(dollars))

describe('editing account rules', () => {
  it.each([
    ['startingBalance', 50_100], ['profitTarget', 3_100], ['buffer', 600],
    ['drawdownThreshold', 1_900], ['trailingStopProfit', 2_600],
  ] as const)('maps upward motion on %s to the nearest $50', (field, expected) => {
    expect(drag(field, 84)).toBe(expected)
    expect(drag(field, 124)).toBe(expected)
  })

  it('uses the day open for the band and the starting balance for percentage steps', () => {
    const daily = level('dailyLoss')
    expect(daily.y).toBe(chart.y(chart.days[6].open - 2_000))
    expect(drag('dailyLoss', -120)).toBe(4)
    expect(drag('dailyLoss', -130)).toBe(4.5)
    expect(drag('dailyLoss', 260)).toBe(3.5)
    const updated = { ...account, dailyLoss: drag('dailyLoss', -265) }
    const amount = convertDailyLossUnit(updated)
    expect(amount).toBe(2_250)
    const dollars = buildAccountRulesVisual({ ...updated, dailyLossUnit: 'amount', dailyLoss: amount })
    expect(dollars.days).toEqual(buildAccountRulesVisual(updated).days)
    expect(dragRuleValue(level('dailyLoss', dollars), chart.scale, height, pixels(80))).toBe(2_150)
  })

  it('allows zero to turn off daily loss in either unit and restores it from the open', () => {
    for (const dailyLossUnit of ['amount', 'percent'] as const) {
      const current = buildAccountRulesVisual({ ...account, dailyLossUnit })
      const dailyLoss = dragRuleValue(level('dailyLoss', current), current.scale, height, -height)
      expect(dailyLoss).toBe(0)
      const off = buildAccountRulesVisual({ ...account, dailyLossUnit, dailyLoss })
      expect(dailyLossAmount(off.dailyRule)).toBeNull()
      expect(level('dailyLoss', off).y).toBe(off.y(off.days[6].open))
      expect(keyboardRuleValue(level('dailyLoss', off), 'ArrowUp')).toBe(dailyLossUnit === 'amount' ? 50 : 0.5)
    }
  })

  it('clamps losses, target, stop, buffer and account size', () => {
    expect(drag('drawdownThreshold', -90_000)).toBe(account.startingBalance)
    expect(drag('startingBalance', -90_000)).toBe(account.drawdownThreshold)
    expect(drag('dailyLoss', -90_000)).toBe(100)
    expect(drag('buffer', -90_000)).toBe(0)
    for (const field of ['profitTarget', 'trailingStopProfit'] as const) {
      expect(drag(field, -90_000)).toBe(50)
    }
  })

  it('uses a horizontal percentage scale for the consistency cap and 100 to disable it', () => {
    const cap = consistencyLevel(buildAccountRulesVisual({ ...account, consistencyPercentage: 30 }))
    expect(dragRuleValue(cap, chart.scale, 240, 24)).toBe(40)
    expect(dragRuleValue(cap, chart.scale, 240, -240)).toBe(0.5)
    expect(keyboardRuleValue(cap, 'PageDown')).toBe(25)
    expect(keyboardRuleValue(cap, 'ArrowUp')).toBe(30.5)
    expect(keyboardRuleValue(cap, 'End')).toBe(100)
    expect(consistencyLevel(chart).value).toBe(100)
  })

  it('keeps large drags visible without changing the original pointer scale', () => {
    const moved = buildAccountRulesVisual({ ...account, dailyLoss: 100 }, chart.scale)
    expect(moved.y(moved.days[0].dailyFloor!)).toBeGreaterThan(0)
    expect(moved.y(moved.days[0].dailyFloor!)).toBeLessThan(100)
    expect(moved.scale.min).toBe(0)
    expect(chart.scale.min).toBe(48_000)
    expect(drag('dailyLoss', -250)).toBe(4.5)
  })

  it('preserves off-grid inputs on taps and goes to the adjacent step on arrow keys', () => {
    const custom = buildAccountRulesVisual({ ...account, profitTarget: 3_029, dailyLoss: 2.7 })
    const target = level('profitTarget', custom)
    expect(dragRuleValue(target, custom.scale, height, 0)).toBe(3_029)
    expect(keyboardRuleValue(target, 'ArrowUp')).toBe(3_050)
    expect(keyboardRuleValue(target, 'ArrowDown')).toBe(3_000)
    expect(keyboardRuleValue(level('dailyLoss', custom), 'ArrowDown')).toBe(2.5)
  })

  it('exposes valid ranges even for zero-cap templates and small custom balances', () => {
    const custom = buildAccountRulesVisual({
      ...account, startingBalance: 35, drawdownThreshold: 5, profitTarget: 30,
      trailingStopProfit: 30, buffer: 0, consistencyPercentage: 0,
    })
    for (const item of [...ruleLevels(custom), consistencyLevel(custom)]) {
      expect(item.value).toBeGreaterThanOrEqual(item.min)
      expect(item.value).toBeLessThanOrEqual(item.max)
    }
    expect(keyboardRuleValue(level('drawdownThreshold', custom), 'End')).toBe(35)
  })

  it('clamps edits even when manual values exceed slider bounds', () => {
    const custom = buildAccountRulesVisual({ ...account, buffer: 60_000, consistencyPercentage: 140 })
    expect(keyboardRuleValue(level('buffer', custom), 'ArrowDown')).toBe(50_000)
    expect(keyboardRuleValue(consistencyLevel(custom), 'End')).toBe(100)
  })

  it('uses one or ten snap steps and the same bounds for keyboard editing', () => {
    const target = level('profitTarget')
    const daily = level('dailyLoss')
    expect(keyboardRuleValue(target, 'ArrowUp')).toBe(3_050)
    expect(keyboardRuleValue(target, 'ArrowDown')).toBe(2_950)
    expect(keyboardRuleValue(target, 'PageDown')).toBe(2_500)
    expect(keyboardRuleValue(daily, 'PageUp')).toBe(9)
    expect(keyboardRuleValue(daily, 'PageDown')).toBe(0)
    expect(keyboardRuleValue(daily, 'Home')).toBe(0)
    expect(keyboardRuleValue(daily, 'End')).toBe(100)
    expect(keyboardRuleValue(target, 'Tab')).toBeNull()
  })
})
