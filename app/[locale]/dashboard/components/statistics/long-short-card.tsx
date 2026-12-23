'use client'

import { useData } from '@/context/data-provider'
import { WidgetSize } from '../../types/dashboard'
import { useI18n } from '@/locales/client'
import { KpiCard } from './kpi-card'

interface LongShortPerformanceCardProps {
  size?: WidgetSize
}

export default function LongShortPerformanceCard(_props: LongShortPerformanceCardProps) {
  void _props
  const { statisticsTrades } = useData()
  const t = useI18n()

  let longNumber = 0
  let shortNumber = 0
  for (const trade of statisticsTrades) {
    const isLong = trade.side
      ? (trade.side.toLowerCase() === 'long' || trade.side.toLowerCase() === 'buy' || trade.side.toLowerCase() === 'b')
      : (new Date(trade.entryDate).getTime() < new Date(trade.closeDate).getTime())
    if (isLong) longNumber += 1
    else shortNumber += 1
  }
  const totalTrades = longNumber + shortNumber
  const longRate = totalTrades > 0 ? Number((longNumber / totalTrades * 100).toFixed(2)) : 0
  const shortRate = totalTrades > 0 ? Number((shortNumber / totalTrades * 100).toFixed(2)) : 0

  return (
    <KpiCard
      title={t('widgets.types.longShortPerformance')}
      value={`${longRate}% / ${shortRate}%`}
      tooltip={t('widgets.longShortPerformance.tooltip')}
    />
  )
}
