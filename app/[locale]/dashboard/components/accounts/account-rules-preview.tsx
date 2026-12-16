import type { ReactNode } from 'react'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import type { Account } from '@/context/data-provider'
import { formatDailyLoss, formatDailyLossAmount } from '@/lib/daily-loss'
import { useScopedI18n } from '@/locales/client'
import { AccountRulesPlot, RuleHandle, marks, useRuleEditor, type RuleText } from './account-rules-plot'
import { consistencyLevel, payoutLevel, type BalanceField, type RuleLevel } from './account-rules-visual'

type ChartProps = {
  account: Account
  locale: string
  onChange: <K extends keyof Account>(field: K, value: Account[K]) => void
}

function Toggle({ pressed, onClick, children, disabled }: { pressed: boolean; onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return (
    <Button type="button" variant="outline" size="sm" disabled={disabled} aria-pressed={pressed} onClick={onClick}
      className="h-auto min-h-7 max-w-full gap-1 whitespace-normal rounded-full px-2 py-0.5 text-xs shadow-none aria-pressed:border-foreground/30 aria-pressed:bg-muted">
      {pressed && <Check aria-hidden className="size-3" />}
      {children}
    </Button>
  )
}

const chartStyle = 'min-w-0 space-y-2 p-3 text-xs tabular-nums shadow-none [overflow-wrap:anywhere]'

function useChartLabels(locale: string) {
  const t = useScopedI18n('propFirm.configurator.preview')
  const config = useScopedI18n('propFirm.configurator')
  function money(value: number, example = false) {
    const amount = formatDailyLossAmount(value, locale)
    return example ? t('example', { amount }) : amount
  }
  return { t, config, money }
}

type Editor = ReturnType<typeof useRuleEditor>
type Legend = Partial<Record<BalanceField, RuleText & { detail?: string }>>

function BalancePlot({ editor, labels, locale, description, children }: {
  editor: Editor
  labels: Legend
  locale: string
  description?: string
  children?: ReactNode
}) {
  const { t, money } = useChartLabels(locale)
  const { days, start, examples } = editor.rules
  const path = t('path', { days: days.length })
  const summary = [
    t('summary', { days: days.length, start: money(start, examples.start), end: money(days[days.length - 1].close) }),
    ...Object.values(labels).map(item => [item.label, item.detail ?? item.value].join(' · ')),
    description,
  ].filter(Boolean).join('. ')

  return (
    <div>
      <dl className="flex flex-wrap gap-x-4 gap-y-1">
        {Object.entries(labels).map(([field, item]) => {
          const mark = marks[field as BalanceField]
          return (
            <div key={field} className="flex flex-wrap items-center gap-x-1.5">
              <dt className="flex items-center gap-1.5">
                <mark.icon aria-hidden className="size-4 shrink-0" style={{ color: mark.color }} />
                {item.label}
              </dt>
              <dd className="font-medium">{item.detail ?? item.value}</dd>
            </div>
          )
        })}
      </dl>
      <AccountRulesPlot editor={editor} labels={labels} summary={summary} />
      {children}
      <div className="flex flex-wrap items-center justify-between gap-x-2 text-muted-foreground">
        <span className="flex items-center gap-1.5"><span aria-hidden className="w-4 shrink-0 border-t-[3px] border-info" />{path}</span>
        <span>{t('hint')}</span>
      </div>
    </div>
  )
}

export function BasicInfoChart({ account, locale, onChange }: ChartProps) {
  const { t, config, money } = useChartLabels(locale)
  const editor = useRuleEditor(account, onChange, 'balance')
  const { start, target, targetBalance, examples } = editor.rules
  return (
    <Card className={chartStyle}>
      <BalancePlot editor={editor} locale={locale} labels={{
        startingBalance: { label: t('start'), value: money(start, examples.start) },
        profitTarget: {
          label: t('target'), value: targetBalance == null ? t('noTarget') : money(target, examples.target),
          detail: targetBalance == null ? t('noTarget') : `${money(targetBalance, examples.target || examples.start)} (+${money(target)})`,
        },
      }} />
      <Toggle pressed={!!account.isPerformance} onClick={() => onChange('isPerformance', !account.isPerformance)}>
        {account.isPerformance ? config('fields.funded') : config('fields.challenge')}
      </Toggle>
    </Card>
  )
}

export function DrawdownChart({ account, locale, onChange }: ChartProps) {
  const { t, config, money } = useChartLabels(locale)
  const editor = useRuleEditor(account, onChange, 'drawdown')
  const { mode, drawdown, initialFloor, buffer, eligiblePoints, stop, lockFloor, examples } = editor.rules
  const trailing = mode !== 'static'
  const intraday = mode === 'intraday'
  const exclude = account.considerBuffer ?? true
  const example = examples.drawdown || examples.start
  const labels: Legend = {
    drawdownThreshold: {
      label: config('fields.drawdown'), value: money(drawdown, examples.drawdown),
      detail: t('floor', { amount: money(drawdown), floor: money(initialFloor, example) }),
    },
    buffer: { label: config('fields.buffer'), value: money(buffer) },
  }
  if (trailing) {
    labels.trailingStopProfit = {
      label: config('fields.trailingStopProfit'), value: stop ? money(stop) : t('none'),
      detail: lockFloor == null ? t('none') : t('lock', { floor: money(lockFloor, example), profit: money(stop) }),
    }
  }
  return (
    <Card className={chartStyle}>
      <BalancePlot editor={editor} locale={locale} labels={labels} />
      {eligiblePoints && (
        <div className="flex items-center gap-1.5">
          <span aria-hidden className="w-4 shrink-0 border-t-2 border-dashed border-foreground" />
          {t('eligible')}
        </div>
      )}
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
      </div>
      {trailing && <p className="text-muted-foreground">{t('simulation')}</p>}
    </Card>
  )
}

export function DailyRulesChart({ account, locale, onChange, onDailyLossUnitChange }: ChartProps & {
  onDailyLossUnitChange: (unit: 'percent' | 'amount') => void
}) {
  const { t, config, money } = useChartLabels(locale)
  const editor = useRuleEditor(account, onChange, 'daily')
  const { dailyRule, days, minPnl, counted, examples } = editor.rules
  const dailyLoss = formatDailyLoss(dailyRule, locale)
  const isPercent = dailyRule.dailyLossUnit === 'percent'
  const needsBalance = examples.start && !!dailyLoss
  const value = needsBalance && isPercent ? t('example', { amount: dailyLoss }) : dailyLoss ?? t('none')
  const policy = account.rulesDailyLoss === 'Lock' ? config('rulesDailyLoss.lock')
    : account.rulesDailyLoss === 'Violation' ? config('rulesDailyLoss.violation') : null
  const qualifying = t('counted', { min: money(minPnl) })
  const dayNumbers = days.filter(day => day.counted).map(day => day.index + 1).join(', ')
  return (
    <Card className={chartStyle}>
      <BalancePlot editor={editor} locale={locale} labels={{
        dailyLoss: { label: config('fields.dailyLoss'), value, detail: dailyLoss && policy ? `${value} · ${policy}` : value },
      }} description={counted ? [qualifying, dayNumbers].join(' · ') : undefined}>
        <div aria-hidden dir="ltr" className="mx-1 mb-2 flex text-center text-muted-foreground">
          {days.map(day => (
            <div key={day.index} className="flex min-w-0 flex-1 flex-col items-center gap-1">
              <span className={`size-1.5 rounded-full ${day.counted ? 'bg-primary' : 'border border-muted-foreground'}`} />
              <span className="whitespace-nowrap">{day.index + 1}</span>
            </div>
          ))}
        </div>
      </BalancePlot>
      <div className="flex flex-wrap items-center gap-x-1.5">
        <span aria-hidden className="size-1.5 rounded-full bg-primary" />
        {qualifying} <span className="font-medium">{counted} / {days.length}</span>
      </div>
      <div className="flex flex-wrap gap-1">
        <Toggle disabled={needsBalance} pressed={isPercent} onClick={() => onDailyLossUnitChange(isPercent ? 'amount' : 'percent')}>
          {t('dailyUnit', { unit: isPercent ? '%' : '$' })}
        </Toggle>
        <Toggle pressed={!!account.tradingNewsAllowed} onClick={() => onChange('tradingNewsAllowed', !account.tradingNewsAllowed)}>
          {account.tradingNewsAllowed ? t('newsAllowed') : t('newsBlocked')}
        </Toggle>
      </div>
      {needsBalance && <p className="text-muted-foreground">{t('needsBalance')}</p>}
    </Card>
  )
}

function ThresholdBar({ editor, level, text, ratio }: {
  editor: Editor
  level: RuleLevel
  text: RuleText
  ratio: number
}) {
  return (
    <div className="mx-2 py-3">
      <div dir="ltr" className="relative h-2 rounded-full bg-muted" {...editor.trackEvents}>
        <div aria-hidden className="h-full rounded-full bg-info" style={{ width: `${Math.min(1, ratio) * 100}%` }} />
        <RuleHandle level={level} editor={editor} text={text} />
      </div>
    </div>
  )
}

export function ConsistencyChart({ account, locale, onChange }: ChartProps) {
  const { t } = useChartLabels(locale)
  const editor = useRuleEditor(account, onChange)
  const { consistency: { base, total, ratio, limit } } = editor.rules
  const percent = (ratio: number) => ratio.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 2 })
  const value = limit == null ? t('off') : percent(limit / 100)
  return (
    <Card className={chartStyle}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{ratio == null ? t('noProfit') : (
          <>{base > total ? t('bestTarget') : t('best')} · {t('example', { amount: percent(ratio) })}</>
        )}</span>
        <Toggle pressed={limit != null} onClick={() => onChange('consistencyPercentage', limit == null ? 30 : 100)}>
          {t('consistency')} {limit == null ? value : `≤ ${value}`}
        </Toggle>
      </div>
      <ThresholdBar editor={editor} level={consistencyLevel(editor.rules)} text={{ label: t('consistency'), value }} ratio={ratio ?? 0} />
    </Card>
  )
}

export function PayoutDaysChart({ account, locale, onChange, onRenewalChange }: ChartProps & {
  onRenewalChange: (checked: boolean) => void
}) {
  const { t, config } = useChartLabels(locale)
  const editor = useRuleEditor(account, onChange)
  const { counted, days } = editor.rules
  const level = payoutLevel(editor.rules, account.minTradingDaysForPayout)
  const value = t('payout', { days: level.value })
  return (
    <Card className={chartStyle}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{t('qualifying', { counted, days: days.length })}</span>
        <span className="font-medium">{value}</span>
      </div>
      <ThresholdBar editor={editor} level={level} text={{ label: config('fields.minTradingDays'), value }} ratio={counted / level.max} />
      <Toggle pressed={!!account.autoRenewal} onClick={() => onRenewalChange(!account.autoRenewal)}>
        {account.autoRenewal ? t('reminder', { days: account.renewalNotice ?? 3 }) : t('noReminder')}
      </Toggle>
    </Card>
  )
}
