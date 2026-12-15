// @vitest-environment happy-dom

import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Account } from '@/context/data-provider'
import en from '@/locales/en/propfirm'
import fr from '@/locales/fr/propfirm'
import { normalizeTemplateConfig, useCustomPropfirmTemplatesStore } from '@/store/custom-propfirm-templates-store'
import { AccountConfigurator } from './account-configurator'
import { AccountRulesPreview } from './account-rules-preview'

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
    account, locale: 'en', groupName: '', onChange: vi.fn(),
    onDailyLossUnitChange: vi.fn(), onRenewalChange: vi.fn(),
  }
  const view = render(<AccountRulesPreview {...props} />)
  const target = screen.getByRole('slider', { name: 'Profit target' })
  const track = target.closest<HTMLElement>('[data-rule-track]')!
  track.setPointerCapture = vi.fn()
  vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 180))
  return { ...view, props, target, track }
}

describe('account rules interaction', () => {
  const pointer = { pointerId: 7, isPrimary: true, button: 0, pointerType: 'touch', clientY: 100 }

  it('previews locally, ignores other pointers and sends the release position exactly once', () => {
    const { props, target, track } = setup()
    fireEvent.pointerDown(target, pointer)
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
    const { props, rerender } = setup()
    const daily = screen.getByRole('slider', { name: 'Daily loss limit' })
    expect(daily.getAttribute('aria-orientation')).toBe('vertical')
    fireEvent.keyDown(daily, { key: 'ArrowUp' })
    expect(props.onChange).toHaveBeenCalledWith('dailyLoss', 4.5)
    rerender(<AccountRulesPreview {...props} account={{ ...props.account, dailyLoss: 0 }} />)
    expect(daily.getAttribute('aria-valuetext')).toBe('No limit')
    fireEvent.click(screen.getByRole('button', { name: 'Daily loss in %' }))
    expect(props.onDailyLossUnitChange).toHaveBeenCalledWith('amount')
    fireEvent.click(screen.getByRole('button', { name: 'No news trading' }))
    expect(props.onChange).toHaveBeenCalledWith('tradingNewsAllowed', true)
    fireEvent.click(screen.getByRole('button', { name: 'Renewal reminders off' }))
    expect(props.onRenewalChange).toHaveBeenCalledWith(true)
    expect(screen.getAllByRole('button').every(button => button.getAttribute('type') === 'button')).toBe(true)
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
  fireEvent.click(screen.getByRole('button', { name: 'Daily loss in %' }))
  expect(template.classList.contains('ring-primary')).toBe(false)
  expect(updates).toHaveBeenLastCalledWith(expect.objectContaining({
    dailyLoss: 2000, dailyLossUnit: 'amount', startingBalance: 50_000,
  }))
  fireEvent.keyDown(screen.getByRole('slider', { name: 'Profit target' }), { key: 'ArrowUp' })
  expect(updates).toHaveBeenLastCalledWith(expect.objectContaining({ profitTarget: 3050, dailyLoss: 2000 }))
  expect(screen.getByDisplayValue('3050')).toBeTruthy()
  fireEvent.click(screen.getByText('propFirm.configurator.sections.drawdownRules'))
  fireEvent.click(screen.getByText('propFirm.configurator.sections.resetDate'))
  expect(screen.getAllByRole('button', { name: 'propFirm.configurator.tooltips.about' })).toHaveLength(5)
})
