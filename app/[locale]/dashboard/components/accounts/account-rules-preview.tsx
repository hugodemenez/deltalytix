import type { ReactNode } from 'react'
import { Card, CardTitle } from '@/components/ui/card'
import type { Account } from '@/context/data-provider'
import { formatDailyLoss, formatDailyLossAmount } from '@/lib/daily-loss'
import { useScopedI18n } from '@/locales/client'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { consistencyLevel, type BalanceField } from './account-rules-visual'
import { AccountRulesPlot, marks, RuleHandle, useRuleEditor } from './account-rules-plot'

function Rule({ field, label, children }: { field?: BalanceField; label: string; children: ReactNode }) {
  const mark = field && marks[field]
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-2">
      <dt className="flex items-center gap-2">
        {mark ? <mark.icon aria-hidden className="size-4 shrink-0" style={{ color: mark.color }} /> :
          <span aria-hidden className="mx-[5px] size-1.5 rounded-full bg-primary" />}
        {label}
      </dt>
      <dd className="ml-auto text-right font-medium">{children}</dd>
    </div>
  )
}

function Toggle({ pressed, onClick, children, disabled }: { pressed: boolean; onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return (
    <Button type="button" variant="outline" size="sm" disabled={disabled} aria-pressed={pressed} onClick={onClick}
      className="h-auto min-h-6 max-w-full gap-1 whitespace-normal rounded-full px-2 py-0.5 text-xs shadow-none aria-pressed:border-foreground/30 aria-pressed:bg-muted">
      {pressed && <Check aria-hidden className="size-3" />}
      {children}
    </Button>
  )
}

type PreviewProps = {
  account: Account
  groupName: string
  locale: string
  onChange: <K extends keyof Account>(field: K, value: Account[K]) => void
  onDailyLossUnitChange: (unit: 'percent' | 'amount') => void
  onRenewalChange: (checked: boolean) => void
}

export function AccountRulesPreview({
  account, groupName, locale, onChange, onDailyLossUnitChange, onRenewalChange,
}: PreviewProps) {
  const t = useScopedI18n('propFirm.configurator.preview')
  const config = useScopedI18n('propFirm.configurator')
  const frequencies = {
    MONTHLY: config('paymentFrequencies.monthly'),
    QUARTERLY: config('paymentFrequencies.quarterly'),
    BIANNUAL: config('paymentFrequencies.biannual'),
    ANNUAL: config('paymentFrequencies.annual'),
    CUSTOM: config('paymentFrequencies.custom'),
  }
  const editor = useRuleEditor(account, onChange)
  const { rules } = editor
  const { start, targetBalance, initialFloor, days, consistency, examples } = rules
  const money = (value: number, example = false) => {
    const amount = formatDailyLossAmount(value, locale)
    return example ? t('example', { amount }) : amount
  }
  const percent = (ratio: number) => ratio.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 2 })
  const date = (value: Date) => new Date(value).toLocaleDateString(locale, { dateStyle: 'medium' })
  const dailyLoss = formatDailyLoss(rules.dailyRule, locale)
  const needsBalance = examples.start && !!dailyLoss
  const trailing = rules.mode !== 'static'
  const intraday = account.trailing === 'Intraday'
  const isPercent = account.dailyLossUnit === 'percent'
  const exclude = account.considerBuffer ?? true
  const beforeReset = account.shouldConsiderTradesBeforeReset ?? true
  const labels = {
    startingBalance: { label: t('start'), value: money(start, examples.start) },
    profitTarget: { label: t('target'), value: targetBalance == null ? t('noTarget') : money(rules.target, examples.target) },
    drawdownThreshold: { label: config('fields.drawdown'), value: money(rules.drawdown, examples.drawdown) },
    trailingStopProfit: { label: config('fields.trailingStopProfit'), value: rules.stop ? money(rules.stop) : t('none') },
    buffer: { label: config('fields.buffer'), value: money(rules.buffer) },
    dailyLoss: { label: config('fields.dailyLoss'), value: dailyLoss && examples.start && isPercent ? t('example', { amount: dailyLoss }) : dailyLoss ?? t('none') },
    consistencyPercentage: { label: t('consistency'), value: consistency.limit == null ? t('off') : percent(consistency.limit / 100) },
  }
  const readout = editor.readout && editor.readout !== 'consistencyPercentage' && labels[editor.readout]
  const floorMode = trailing ? (intraday ? config('trailingTypes.intraday') : config('trailingTypes.eod')) : t('static')
  const summary = [
    t('summary', {
      days: days.length, start: labels.startingBalance.value, end: money(days[days.length - 1].close),
      floor: [t('floor'), floorMode, money(initialFloor, examples.drawdown || examples.start)].join(' · '), counted: rules.counted,
    }),
    targetBalance == null ? t('noTarget') : [t('target'), money(targetBalance, examples.target || examples.start)].join(' · '),
    [config('fields.dailyLoss'), labels.dailyLoss.value].join(' · '),
    rules.counted ? [t('counted', { min: money(rules.minPnl) }),
      days.filter(day => day.counted).map(day => day.index + 1).join(', ')].join(' · ') : '',
  ].join('. ')
  const template = account.accountSizeName || account.accountSize
  const details = [
    t('payout', { days: account.minTradingDaysForPayout ?? 0 }),
    t('price', { amount: money(account.price ?? 0) }),
    account.nextPaymentDate ? t('next', { date: date(account.nextPaymentDate) }) : config('placeholders.noPaymentDateSet'),
    account.resetDate ? t('reset', { date: date(account.resetDate) }) : t('noReset'),
  ]
  const templateDetails = template && [
    account.evaluation ? t('evaluation') : t('direct'),
    account.minDays && t('minDays', { days: account.minDays }),
    account.balanceRequired && t('required', { amount: money(account.balanceRequired) }),
    account.priceWithPromo !== account.price && account.priceWithPromo != null && t('promo', { amount: money(account.priceWithPromo) }),
    account.activationFees && t('activation', { amount: money(account.activationFees) }),
    account.isRecursively === 'Monthly' && t('monthly'),
    account.isRecursively === 'Unique' && t('once'),
  ].filter(Boolean)

  return (
    <Card className="space-y-2 p-3 text-xs tabular-nums [overflow-wrap:anywhere] sm:p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <CardTitle className="text-sm font-medium">{t('title')}</CardTitle>
        <span className="text-muted-foreground">
          {[account.propfirm, template, groupName].filter(Boolean).join(' · ')}
        </span>
      </div>
      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,3fr)_minmax(21rem,2fr)] lg:gap-6">
        <div className="min-w-0">
          <div className="relative flex min-h-6 flex-wrap items-center gap-x-2">
            <span aria-hidden className="w-4 border-t-[3px] border-info" />
            {t('path', { days: days.length })}
            <span className="text-muted-foreground">{t('hint')}</span>
            {readout && (
              <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center bg-card">
                <span className="rounded bg-primary px-2 py-1 text-primary-foreground">
                  {readout.label} · {readout.value}
                </span>
              </div>
            )}
          </div>
          <AccountRulesPlot editor={editor} labels={labels} summary={summary} />
          <div aria-hidden className="flex text-center text-muted-foreground">
            {days.map(day => (
              <div key={day.index} className="flex flex-1 flex-col items-center gap-1">
                <span className={`size-1.5 rounded-full ${day.counted ? 'bg-primary' : 'border border-muted-foreground'}`} />
                {day.index + 1}
              </div>
            ))}
          </div>
          {rules.eligiblePoints && (
            <div className="flex items-center gap-2">
              <span aria-hidden className="w-4 shrink-0 border-t-2 border-dashed border-foreground" />
              {t('eligible')}
            </div>
          )}
        </div>

        <div className="space-y-3">
          <dl className="space-y-1">
            <Rule field="startingBalance" label={t('start')}>{labels.startingBalance.value}</Rule>
            <Rule field="profitTarget" label={t('target')}>
              {targetBalance == null ? t('noTarget') : money(targetBalance, examples.target || examples.start)}
              {targetBalance != null && !examples.target && ` (+${labels.profitTarget.value})`}
            </Rule>
            <Rule field="drawdownThreshold" label={t('floor')}>
              {money(initialFloor, examples.drawdown || examples.start)} (−{money(rules.drawdown)})
            </Rule>
            {trailing && (
              <Rule field="trailingStopProfit" label={t('lockLabel')}>
                {rules.lockFloor == null ? t('none') : t('lock', { floor: money(rules.lockFloor, examples.drawdown || examples.start), profit: money(rules.stop) })}
              </Rule>
            )}
            <Rule field="buffer" label={config('fields.buffer')}>{labels.buffer.value}</Rule>
            <Rule field="dailyLoss" label={config('fields.dailyLoss')}>
              {labels.dailyLoss.value}
              {dailyLoss && account.rulesDailyLoss === 'Lock' && ` · ${config('rulesDailyLoss.lock')}`}
              {dailyLoss && account.rulesDailyLoss === 'Violation' && ` · ${config('rulesDailyLoss.violation')}`}
            </Rule>
            <Rule label={t('counted', { min: money(rules.minPnl) })}>
              {rules.counted} / {days.length}
            </Rule>
          </dl>

          <div className="space-y-4 pb-3">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <Toggle pressed={consistency.limit != null}
                onClick={() => onChange('consistencyPercentage', consistency.limit == null ? 30 : 100)}>
                {t('consistency')} {consistency.limit == null ? t('off') : `≤ ${labels.consistencyPercentage.value}`}
              </Toggle>
              <span>{consistency.ratio == null ? t('noProfit') : (
                <>{consistency.base > consistency.total ? t('bestTarget') : t('best')} · {percent(consistency.ratio)}</>
              )}</span>
            </div>
            <div className="relative mx-2 h-1.5 rounded-full bg-muted" {...editor.trackEvents}>
              <div aria-hidden className="h-full rounded-full bg-info" style={{ width: `${Math.min(1, consistency.ratio ?? 0) * 100}%` }} />
              <RuleHandle level={consistencyLevel(rules)} editor={editor} text={labels.consistencyPercentage} />
            </div>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap gap-1">
        <Toggle pressed={trailing} onClick={() => onChange('trailingDrawdown', !trailing)}>
          {trailing ? t('trailing') : t('static')}
        </Toggle>
        {trailing && <Toggle pressed={intraday} onClick={() => onChange('trailing', intraday ? 'EOD' : 'Intraday')}>
          {intraday ? config('trailingTypes.intraday') : config('trailingTypes.eod')}
        </Toggle>}
        <Toggle pressed={exclude} onClick={() => onChange('considerBuffer', !exclude)}>
          {exclude ? t('excluded') : t('included')}
        </Toggle>
        <Toggle disabled={needsBalance} pressed={isPercent} onClick={() => onDailyLossUnitChange(isPercent ? 'amount' : 'percent')}>
          {t('dailyUnit', { unit: isPercent ? '%' : '$' })}
        </Toggle>
        <Toggle pressed={!!account.tradingNewsAllowed} onClick={() => onChange('tradingNewsAllowed', !account.tradingNewsAllowed)}>
          {account.tradingNewsAllowed ? t('newsAllowed') : t('newsBlocked')}
        </Toggle>
        <Toggle pressed={!!account.isPerformance} onClick={() => onChange('isPerformance', !account.isPerformance)}>
          {account.isPerformance ? config('fields.funded') : config('fields.challenge')}
        </Toggle>
        <Toggle pressed={!!account.autoRenewal} onClick={() => onRenewalChange(!account.autoRenewal)}>
          {account.autoRenewal ? t('reminder', { days: account.renewalNotice ?? 3 }) : t('noReminder')}
        </Toggle>
        <Toggle pressed={beforeReset} onClick={() => onChange('shouldConsiderTradesBeforeReset', !beforeReset)}>
          {beforeReset ? t('beforeReset') : t('afterReset')}
        </Toggle>
        <select aria-label={config('fields.paymentFrequency')} value={account.paymentFrequency ?? 'MONTHLY'}
          className="min-h-6 rounded-full border bg-background px-2 text-base sm:text-xs font-medium focus-visible:outline-2 focus-visible:outline-ring"
          onChange={event => onChange('paymentFrequency', event.target.value as Account['paymentFrequency'])}>
          {Object.entries(frequencies).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      <div className="space-y-1 border-t pt-2 text-pretty text-xs leading-normal text-muted-foreground">
        {trailing && <p>{t('simulation')}</p>}
        {needsBalance && <p>{t('needsBalance')}</p>}
        <p>{details.join(' · ')}</p>
        {templateDetails && <p>{templateDetails.join(' · ')}</p>}
      </div>
    </Card>
  )
}
