'use client'

import { useMemo } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useData } from '@/context/data-provider'
import { cn } from '@/lib/utils'
import { useCurrentLocale, useI18n } from '@/locales/client'
import { useBreakevenStore } from '@/store/widgets/breakeven-store'
import { classifyTradeOutcome } from '@/types/breakeven'
import { aggregateTagResults } from '../../lib/tag-results'
import { OUTCOME_PNL_CLASSES } from '../screenshots/screenshot-outcome'

export function TagResultsTable() {
  const { formattedTrades } = useData()
  const range = useBreakevenStore(state => state.range)
  const t = useI18n()
  const locale = useCurrentLocale()

  // The tag filter already selects matching trades. Keep all their tags here
  // so selecting a setup also shows the other tags used alongside it.
  const rows = useMemo(() => aggregateTagResults(formattedTrades, range), [formattedTrades, range])
  const currency = new Intl.NumberFormat(locale, {
    style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', signDisplay: 'exceptZero',
  })
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 })
  const factor = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const title = t('widgets.types.tagResultsTable')

  function pnlCell(value: number | null) {
    return (
      <TableCell className={cn('font-medium', value !== null && OUTCOME_PNL_CLASSES[classifyTradeOutcome(value)])}>
        {value === null ? '—' : currency.format(value)}
      </TableCell>
    )
  }

  return (
    <Card className="flex h-full flex-col overflow-hidden">
      <CardHeader className="shrink-0 border-b px-4 py-3">
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription className="text-xs">{t('widgets.tagResultsTable.note')}</CardDescription>
      </CardHeader>
      <CardContent className="flex min-h-0 flex-1 p-0">
        {rows.length === 0 ? (
          <p className="m-auto p-4 text-center text-sm text-muted-foreground">
            {t('widgets.tagResultsTable.empty')}
          </p>
        ) : (
          <Table aria-label={title} className="whitespace-nowrap text-right tabular-nums">
            <TableHeader className="sticky top-0 z-10 bg-card">
              <TableRow className="[&>th:not(:first-child)]:text-right">
                <TableHead scope="col" className="sticky left-0 bg-card">
                  {t('widgets.tagResultsTable.tag')}
                </TableHead>
                <TableHead scope="col">{t('widgets.tagResultsTable.trades')}</TableHead>
                <TableHead scope="col" aria-sort="descending">{t('widgets.tagResultsTable.netPnl')}</TableHead>
                <TableHead scope="col">{t('statistics.performance.winRate')}</TableHead>
                <TableHead scope="col">{t('widgets.types.profitFactor')}</TableHead>
                <TableHead scope="col">{t('statistics.performance.avgWin')}</TableHead>
                <TableHead scope="col">{t('statistics.performance.avgLoss')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(row => (
                <TableRow key={row.tag ?? ''} className="[&>td]:py-3">
                  <TableHead scope="row" className={cn(
                    'sticky left-0 max-w-44 whitespace-normal break-words bg-card',
                    row.tag === null ? 'italic' : 'text-foreground',
                  )}>
                    {row.tag ?? t('widgets.tagResultsTable.untagged')}
                  </TableHead>
                  <TableCell>{row.tradeCount.toLocaleString(locale)}</TableCell>
                  {pnlCell(row.netPnl)}
                  <TableCell>{percent.format(row.winRate)}</TableCell>
                  <TableCell>{factor.format(row.profitFactor)}</TableCell>
                  {pnlCell(row.averageWin)}
                  {pnlCell(row.averageLoss)}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}
