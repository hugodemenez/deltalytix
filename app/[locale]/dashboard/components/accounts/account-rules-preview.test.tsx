// @vitest-environment happy-dom

import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Account } from '@/context/data-provider'
import en from '@/locales/en/propfirm'
import fr from '@/locales/fr/propfirm'
import { normalizeTemplateConfig, useCustomPropfirmTemplatesStore } from '@/store/custom-propfirm-templates-store'
import { AccountConfigurator } from './account-configurator'
import { BasicInfoChart, ConsistencyChart, DailyRulesChart, DrawdownChart, PayoutDaysChart } from './account-rules-preview'

vi.mock('next/navigation', () => ({ useParams: () => ({ locale: 'en' }) }))
vi.mock('@/context/data-provider', () => ({ useData: () => ({}) }))
vi.mock('@/store/user-store', () => ({ useUserStore: () => [] }))
vi.mock('../filters/account-group-board', () => ({ HIDDEN_GROUP_NAME: 'hidden' }))
vi.mock('embla-carousel-react', () => ({ default: () => [null, undefined] }))
vi.mock('@/locales/client', () => ({
  useI18n: () => (key: string) => key,
  useScopedI18n: (scope: string) => (key: string, values: Record<string, string> = {}) => {
    const message = (scope + '.' + key).split('.').reduce<unknown>(
      (obj, part) => (obj as Record<string, unknown>)[part], en,
    )
    return (message as string).replace(/\{(\w+)\}/g, (_, name) => values[name])
  },
}))

afterEach(() => {
  cleanup()
  useCustomPropfirmTemplatesStore.getState().clearTemplates()
})

function setup(overrides: Partial<Account> = {}) {
  const account = {
    startingBalance: 50_000, profitTarget: 3_000, drawdownThreshold: 2_000,
    dailyLoss: 4, dailyLossUnit: 'percent', consistencyPercentage: 30, ...overrides,
  } as Account
  const props = {
    account, locale: 'en', onChange: vi.fn(),
    onDailyLossUnitChange: vi.fn(), onRenewalChange: vi.fn(),
  }
  function charts(account: Account) {
    const inputs = { ...props, account }
    return (
      <>
        <BasicInfoChart {...inputs} />
        <DrawdownChart {...inputs} />
        <DailyRulesChart {...inputs} />
        <ConsistencyChart {...inputs} />
        <PayoutDaysChart {...inputs} />
      </>
    )
  }
  const view = render(charts(account))
  const target = screen.getByRole('slider', { name: 'Profit target' })
  const track = target.closest<HTMLElement>('[data-rule-track]')!
  track.setPointerCapture = vi.fn()
  vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 180))
  return { ...view, props, charts, target, track }
}

describe('account rules interaction', () => {
  const pointer = { pointerId: 7, isPrimary: true, button: 0, pointerType: 'touch', clientY: 100 }

  it('previews locally, ignores other pointers and sends the release position exactly once', () => {
    const { props, target, track } = setup()
    const focus = vi.spyOn(target, 'focus')
    expect(fireEvent.pointerDown(target, { ...pointer, cancelable: true })).toBe(true)
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(track.setPointerCapture).toHaveBeenCalledWith(7)
    fireEvent.pointerMove(track, { ...pointer, clientY: 90 })
    const moved = Number(target.getAttribute('aria-valuenow'))
    expect(moved).toBeGreaterThan(3000)
    fireEvent.pointerUp(track, { ...pointer, pointerId: 2 })
    expect(props.onChange).not.toHaveBeenCalled()
    fireEvent.pointerUp(track, { ...pointer, clientY: 80 })
    expect(props.onChange).toHaveBeenCalledTimes(1)
    expect(props.onChange).toHaveBeenCalledWith('profitTarget', expect.any(Number))
    expect(props.onChange.mock.calls[0][1]).toBeGreaterThan(moved)
  })

  it('abandons a failed pointer capture and leaves modified shortcuts alone', () => {
    const { props, target, track } = setup()
    track.setPointerCapture = () => { throw new DOMException('Pointer released') }
    fireEvent.pointerDown(target, pointer)
    fireEvent.pointerUp(track, { ...pointer, clientY: 80 })
    for (const modifier of ['altKey', 'ctrlKey', 'metaKey']) {
      expect(fireEvent.keyDown(target, { key: 'ArrowUp', [modifier]: true })).toBe(true)
    }
    expect(props.onChange).not.toHaveBeenCalled()
    fireEvent.keyDown(target, { key: 'ArrowUp' })
    expect(props.onChange).toHaveBeenCalledWith('profitTarget', 3050)
  })

  it('discards cancelled drags and never copies example values on a tap or an arrow at a bound', () => {
    const { props, target, track } = setup({ startingBalance: 0, profitTarget: 0, drawdownThreshold: 0 })
    fireEvent.pointerDown(target, pointer)
    fireEvent.pointerMove(track, { ...pointer, clientY: 80 })
    fireEvent.pointerCancel(track, pointer)
    expect(target.getAttribute('aria-valuetext')).toContain('example')
    fireEvent.pointerDown(target, pointer)
    fireEvent.pointerUp(track, { ...pointer, clientY: 101 })
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Buffer' }), { key: 'Home' })
    expect(props.onChange).not.toHaveBeenCalled()
  })

  it('reflects form edits, sends numeric keyboard edits and delegates chip changes', () => {
    const { props, charts, rerender } = setup()
    const daily = screen.getByRole('slider', { name: 'Daily loss limit' })
    expect(daily.getAttribute('aria-orientation')).toBe('vertical')
    fireEvent.keyDown(daily, { key: 'ArrowUp' })
    expect(props.onChange).toHaveBeenCalledWith('dailyLoss', 4.5)
    rerender(charts({ ...props.account, dailyLoss: 0 }))
    expect(daily.getAttribute('aria-valuetext')).toBe('No limit')
    fireEvent.click(screen.getByRole('button', { name: 'Daily loss in %' }))
    expect(props.onDailyLossUnitChange).toHaveBeenCalledWith('amount')
    fireEvent.click(screen.getByRole('button', { name: 'No news trading' }))
    expect(props.onChange).toHaveBeenCalledWith('tradingNewsAllowed', true)
    fireEvent.click(screen.getByRole('button', { name: 'Renewal reminders off' }))
    expect(props.onRenewalChange).toHaveBeenCalledWith(true)
    expect(screen.getAllByRole('button').every(button => button.getAttribute('type') === 'button')).toBe(true)
  })

  it('keeps floor, lock and buffer controls separate from the daily loss bands', () => {
    const { props } = setup({ trailingDrawdown: true, trailing: 'EOD', buffer: 500, trailingStopProfit: 2100 })
    const [balance, floor, daily] = screen.getAllByRole('img')
    expect(balance.querySelectorAll('rect')).toHaveLength(0)
    expect(floor.querySelectorAll('rect')).toHaveLength(1)
    expect(daily.querySelectorAll('rect')).toHaveLength(12)
    expect(floor.querySelectorAll('polyline')).toHaveLength(2)
    expect(daily.querySelectorAll('polyline')).toHaveLength(1)
    expect(daily.getAttribute('aria-label')).toContain('Counted day')
    expect(floor.getAttribute('aria-label')).not.toContain('Counted day')
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Trailing Stop Profit' }), { key: 'ArrowUp' })
    expect(props.onChange).toHaveBeenCalledWith('trailingStopProfit', 2150)
    fireEvent.click(screen.getByRole('button', { name: 'End of Day' }))
    expect(props.onChange).toHaveBeenCalledWith('trailing', 'Intraday')
    fireEvent.click(screen.getByRole('button', { name: 'Pre-buffer trades excluded' }))
    expect(props.onChange).toHaveBeenCalledWith('considerBuffer', false)
    fireEvent.click(screen.getByRole('button', { name: 'Trailing floor' }))
    expect(props.onChange).toHaveBeenCalledWith('trailingDrawdown', false)
  })

  it('uses the same qualifying days for the daily markers and the payout example', () => {
    const { props, charts, rerender } = setup({ minPnlToCountAsDay: 300 })
    expect(screen.getByText('8 / 12')).toBeTruthy()
    expect(screen.getByText('Qualifying days in the example · 8 of 12')).toBeTruthy()
    expect(screen.getByRole('img', { name: /Counted day/ }).getAttribute('aria-label')).toContain('1, 2, 4, 7, 8, 10, 11, 12')
    rerender(charts({ ...props.account, minPnlToCountAsDay: 1000 }))
    expect(screen.getByText('0 / 12')).toBeTruthy()
    expect(screen.getByText('Qualifying days in the example · 0 of 12')).toBeTruthy()
    expect(props.onChange).not.toHaveBeenCalled()
  })

  it('previews whole payout days while dragging horizontally and updates the draft on release', () => {
    const { props } = setup({ minTradingDaysForPayout: 5 })
    const handle = screen.getByRole('slider', { name: 'Min Trading Days for Payout' })
    const track = handle.closest<HTMLElement>('[data-rule-track]')!
    track.setPointerCapture = vi.fn()
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 240, 8))
    fireEvent.pointerDown(handle, { ...pointer, clientX: 100 })
    fireEvent.pointerMove(track, { ...pointer, clientX: 139 })
    expect(handle.getAttribute('aria-valuenow')).toBe('7')
    expect(props.onChange).not.toHaveBeenCalled()
    fireEvent.pointerUp(track, { ...pointer, clientX: 139 })
    expect(props.onChange).toHaveBeenCalledExactlyOnceWith('minTradingDaysForPayout', 7)
  })

  it('cannot clear a limit by converting it using a placeholder balance', () => {
    setup({ startingBalance: 0 })
    expect(screen.getByRole('button', { name: 'Daily loss in %' }).hasAttribute('disabled')).toBe(true)
  })

  it('keeps preview and help messages and their placeholders in sync in both locales', () => {
    function messages(locale: typeof en | typeof fr) {
      const { configurator, resetDate } = locale.propFirm
      const strings = {
        ...configurator.preview, ...configurator.tooltips, ...resetDate,
        ...configurator.fields, ...configurator.paymentFrequencies, ...configurator.trailingTypes,
      }
      return Object.fromEntries(Object.entries(strings).map(([key, text]) => [
        key, text.match(/\{\w+\}/g)?.sort() ?? [],
      ]))
    }
    expect(messages(fr)).toEqual(messages(en))
  })
})

it('edits the pending template, clears selection on a change and retains all five help triggers', () => {
  const account = { number: 'A', startingBalance: 30_000 } as Account
  const config = normalizeTemplateConfig({
    propfirm: 'Example firm', startingBalance: 50_000, profitTarget: 3000,
    drawdownThreshold: 2000, dailyLossUnit: 'percent', dailyLoss: 4,
  })!
  useCustomPropfirmTemplatesStore.getState().addTemplate({ firmName: config.propfirm, sizeName: '50K', config })
  const updates = vi.fn()
  function DialogForm() {
    const [pending, setPending] = useState<Partial<Account> | null>(null)
    return <AccountConfigurator account={account} pendingChanges={pending} isSaving={false}
      setPendingChanges={next => { updates(next); setPending(next) }} />
  }
  render(<DialogForm />)
  const template = screen.getByText('Example firm').closest('[data-slot=card]')!
  fireEvent.click(template)
  expect(template.classList.contains('ring-primary')).toBe(true)
  expect(screen.getAllByRole('slider').map(handle => handle.getAttribute('aria-label'))).toEqual(['Starting balance', 'Profit target'])
  expect(screen.getAllByRole('img')).toHaveLength(1)
  fireEvent.click(screen.getByText('propFirm.configurator.sections.drawdownRules'))
  fireEvent.click(screen.getByRole('button', { name: 'Daily loss in %' }))
  expect(template.classList.contains('ring-primary')).toBe(false)
  expect(updates).toHaveBeenLastCalledWith(expect.objectContaining({
    dailyLoss: 2000, dailyLossUnit: 'amount', startingBalance: 50_000,
  }))
  fireEvent.keyDown(screen.getByRole('slider', { name: 'Profit target' }), { key: 'ArrowUp' })
  expect(updates).toHaveBeenLastCalledWith(expect.objectContaining({ profitTarget: 3050, dailyLoss: 2000 }))
  expect(screen.getByDisplayValue('3050')).toBeTruthy()
  fireEvent.click(screen.getByText('propFirm.consistency.title'))
  const cap = screen.getByRole('slider', { name: 'Consistency' })
  fireEvent.keyDown(cap, { key: 'End' })
  expect(updates).toHaveBeenLastCalledWith(expect.objectContaining({ consistencyPercentage: 100 }))
  fireEvent.click(screen.getByRole('button', { name: 'Consistency Off' }))
  expect(cap.getAttribute('aria-valuenow')).toBe('30')
  fireEvent.click(screen.getByText('propFirm.configurator.sections.pricingPayout'))
  const minimum = screen.getByRole('slider', { name: 'Min Trading Days for Payout' })
  fireEvent.keyDown(minimum, { key: 'ArrowRight' })
  fireEvent.click(screen.getByRole('button', { name: 'Renewal reminders off' }))
  expect(updates).toHaveBeenLastCalledWith(expect.objectContaining({
    minTradingDaysForPayout: 1, autoRenewal: true, renewalNotice: 3, profitTarget: 3050, dailyLoss: 2000,
  }))
  fireEvent.click(screen.getByText('propFirm.configurator.sections.resetDate'))
  expect(screen.getAllByRole('slider')).toHaveLength(7)
  expect(screen.getAllByRole('button', { name: 'propFirm.configurator.tooltips.about' })).toHaveLength(5)
})
