import { useRef, useState, type PointerEvent } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useScopedI18n } from '@/locales/client'
import {
  BasicInfoChart, ConsistencyChart, DailyRulesChart, DrawdownChart, PayoutDaysChart, chartStyle, type ChartProps,
} from './account-rules-preview'

type MobileRulesProps = ChartProps & {
  onDailyLossUnitChange: (unit: 'percent' | 'amount') => void
  onRenewalChange: (checked: boolean) => void
}

export function MobileRulesChart(props: MobileRulesProps) {
  const t = useScopedI18n('propFirm.configurator.preview')
  const [selected, setSelected] = useState('balance')
  const swipe = useRef<{ pointerId: number; x: number; y: number } | null>(null)
  const slides = [
    { id: 'balance', title: t('balanceSlide'), chart: <BasicInfoChart {...props} /> },
    { id: 'floor', title: t('floorSlide'), chart: <DrawdownChart {...props} focus="floor" /> },
    { id: 'lock', title: t('lockSlide'), chart: <DrawdownChart {...props} focus="lock" /> },
    { id: 'daily', title: t('dailySlide'), chart: <DailyRulesChart {...props} /> },
    { id: 'consistency', title: t('consistency'), chart: <ConsistencyChart {...props} /> },
    { id: 'payout', title: t('payoutSlide'), chart: <PayoutDaysChart {...props} /> },
  ].filter(slide => slide.id !== 'lock' || props.account.trailingDrawdown)

  // A template or form edit can remove the lock while it is selected.
  const current = selected === 'lock' && !props.account.trailingDrawdown ? 'floor' : selected
  const index = slides.findIndex(slide => slide.id === current)
  const slide = slides[index]
  function move(direction: number) {
    setSelected(slides[(index + direction + slides.length) % slides.length].id)
  }

  function startSwipe(event: PointerEvent<HTMLDivElement>) {
    // Handles and lines stop pointer-down at the editor. Native touch
    // capture delivers the end of a swipe even outside the card.
    if (!event.isPrimary || event.pointerType !== 'touch' || event.button !== 0) return
    if ((event.target as Element).closest('button, [role="option"]')) return
    swipe.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
  }

  function endSwipe(event: PointerEvent<HTMLDivElement>) {
    const start = swipe.current
    if (start?.pointerId !== event.pointerId) return
    swipe.current = null
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.5) move(dx < 0 ? 1 : -1)
  }

  return (
    <Card className={`md:hidden touch-pan-y ${chartStyle}`}
      onPointerDown={startSwipe} onPointerUp={endSwipe}
      onPointerCancel={event => {
        if (swipe.current?.pointerId === event.pointerId) swipe.current = null
      }}>
      <div className="flex items-center gap-1">
        <Select value={current} onValueChange={setSelected}>
          <SelectTrigger aria-label={t('chooseSetting')}
            className="h-auto min-h-9 min-w-0 flex-1 gap-1 px-2 py-1 text-start font-medium [&>span]:line-clamp-none [&>svg]:shrink-0">
            <SelectValue>{slide.title}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {slides.map(item => <SelectItem key={item.id} value={item.id}>{item.title}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button type="button" size="icon-sm" variant="ghost" aria-label={t('previousSetting')} onClick={() => move(-1)}>
          <ChevronLeft aria-hidden />
        </Button>
        <span role="status" className="whitespace-nowrap">
          <span className="sr-only">{slide.title} </span>{index + 1} / {slides.length}
        </span>
        <Button type="button" size="icon-sm" variant="ghost" aria-label={t('nextSetting')} onClick={() => move(1)}>
          <ChevronRight aria-hidden />
        </Button>
      </div>
      <div key={current} className="space-y-2">{slide.chart}</div>
    </Card>
  )
}
