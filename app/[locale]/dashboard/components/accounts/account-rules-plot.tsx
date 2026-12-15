import { useState, type PointerEvent } from 'react'
import { CalendarMinus, Flag, Layers, LockKeyhole, Shield, Wallet } from 'lucide-react'
import type { Account } from '@/context/data-provider'
import { cn } from '@/lib/utils'
import {
  buildAccountRulesVisual, dragRuleValue, keyboardRuleValue, ruleLevels,
  type RuleField, type RuleLevel, type RulesVisual,
} from './account-rules-visual'

// Mix toward the theme foreground to keep thin strokes legible on tinted cards.
const stroke = (token: string) => `color-mix(in srgb, hsl(var(--${token})) 75%, hsl(var(--foreground)))`

export const marks = {
  startingBalance: { icon: Wallet, color: stroke('muted-foreground'), dash: '4 3' },
  profitTarget: { icon: Flag, color: stroke('chart-2'), dash: '8 4' },
  drawdownThreshold: { icon: Shield, color: stroke('chart-loss'), dash: undefined },
  buffer: { icon: Layers, color: stroke('chart-5'), dash: '5 2' },
  dailyLoss: { icon: CalendarMinus, color: stroke('chart-7'), dash: '2 2' },
  trailingStopProfit: { icon: LockKeyhole, color: stroke('chart-8'), dash: '2 4' },
}

type Drag = {
  level: RuleLevel
  scale: RulesVisual['scale']
  pointerId: number
  origin: number
  length: number
  value: number
}

type Edit = (field: RuleField, value: number) => void

export function useRuleEditor(account: Account, edit: Edit) {
  // Preview locally, then update the dialog once on release. The pending
  // form lives above the entire accounts list. Cancelled gestures leave it alone.
  const [focused, setFocused] = useState<RuleField>()
  const [hovered, setHovered] = useState<RuleField>()
  const [drag, setDrag] = useState<Drag | null>(null)
  const draft = drag && drag.value !== drag.level.value
    ? { ...account, [drag.level.field]: drag.value }
    : account
  const rules = buildAccountRulesVisual(draft, drag?.scale)

  function begin(event: PointerEvent<SVGPathElement | HTMLDivElement>, level: RuleLevel) {
    if (!event.isPrimary || event.button !== 0 || drag) return
    // A swipe on a line must still scroll the dialog. Only the handles
    // reserve touch gestures. Mouse users can also grab a line.
    if (event.pointerType === 'touch' && event.currentTarget.tagName === 'path') return
    event.preventDefault()
    // Capture on the track, which survives even when a line disappears at zero.
    const track = event.currentTarget.closest('[data-rule-track]')
    if (!track) return
    track.setPointerCapture(event.pointerId)
    const horizontal = level.field === 'consistencyPercentage'
    const rect = track.getBoundingClientRect()
    setDrag({
      level, value: level.value, scale: rules.scale, pointerId: event.pointerId,
      length: horizontal ? rect.width : rect.height,
      origin: horizontal ? event.clientX : event.clientY,
    })
  }

  function pointerValue(event: PointerEvent<HTMLDivElement>, gesture: Drag) {
    const { level, scale, length, origin } = gesture
    const position = level.field === 'consistencyPercentage' ? event.clientX : event.clientY
    const delta = position - origin
    // Tapping an example or an off-grid amount must not dirty the form.
    if (Math.abs(delta) < (event.pointerType === 'touch' ? 3 : 1)) return level.value
    return dragRuleValue(level, scale, length, delta)
  }

  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (drag?.pointerId === event.pointerId) setDrag(null)
  }

  const trackEvents = {
    'data-rule-track': '',
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      if (!drag || drag.pointerId !== event.pointerId) return
      const value = pointerValue(event, drag)
      if (value !== drag.value) setDrag({ ...drag, value })
    },
    onPointerUp(event: PointerEvent<HTMLDivElement>) {
      if (!drag || drag.pointerId !== event.pointerId) return
      const value = pointerValue(event, drag)
      setDrag(null)
      if (value !== drag.level.value) edit(drag.level.field, value)
    },
    onPointerCancel: cancel,
    onLostPointerCapture: cancel,
  }

  return {
    rules, edit, begin, trackEvents, active: drag?.level.field,
    readout: drag?.level.field ?? focused ?? hovered, setFocused, setHovered,
  }
}

type Editor = ReturnType<typeof useRuleEditor>
export type RuleText = { label: string; value: string }

export function RuleHandle({ level, editor, text }: { level: RuleLevel; editor: Editor; text: RuleText }) {
  const horizontal = level.field === 'consistencyPercentage'
  const mark = level.field !== 'consistencyPercentage' ? marks[level.field] : null
  const active = editor.active === level.field
  return (
    <div
      role="slider" tabIndex={0} aria-label={text.label}
      aria-orientation={horizontal ? 'horizontal' : 'vertical'}
      // Manual entries can exceed a drag bound. Describe the actual value
      // until the user edits it, without expanding the permitted drag range.
      aria-valuemin={Math.min(level.min, level.value)} aria-valuemax={Math.max(level.max, level.value)}
      aria-valuenow={level.value} aria-valuetext={text.value}
      className={cn(
        'group absolute grid size-8 -translate-x-1/2 -translate-y-1/2 touch-none select-none place-items-center rounded-full focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring',
        horizontal ? 'cursor-ew-resize' : 'cursor-ns-resize', active && 'z-10',
      )}
      style={{ left: `${level.x}%`, top: `${Math.max(6, Math.min(94, level.y))}%` }}
      onPointerDown={event => editor.begin(event, level)}
      onPointerEnter={() => editor.setHovered(level.field)}
      onPointerLeave={() => editor.setHovered(undefined)}
      onFocus={() => editor.setFocused(level.field)}
      onBlur={() => editor.setFocused(undefined)}
      onKeyDown={event => {
        const value = keyboardRuleValue(level, event.key)
        if (value == null) return
        event.preventDefault()
        if (!editor.active && value !== level.value) editor.edit(level.field, value)
      }}
    >
      {mark ? (
        <span className={cn('grid size-6 place-items-center rounded-full border-2 bg-card shadow-xs group-hover:bg-muted',
          !level.value && 'border-dashed')} style={{ borderColor: mark.color }}>
          <mark.icon aria-hidden className="size-3.5" />
        </span>
      ) : <span className="h-4 w-2 rounded-sm border border-card bg-foreground" />}
      {horizontal && editor.readout === level.field && (
        <span aria-hidden className={cn(
          'pointer-events-none absolute bottom-full w-max rounded bg-primary px-2 py-1 text-primary-foreground',
          level.x > 50 ? 'right-2' : 'left-2',
        )}>{text.value}</span>
      )}
    </div>
  )
}

export function AccountRulesPlot({ editor, summary, labels }: {
  editor: Editor
  summary: string
  labels: Record<RuleField, RuleText>
}) {
  const { rules } = editor
  const { start, days, y } = rules
  const levels = ruleLevels(rules)
  return (
    <div className="relative my-1 h-36 sm:h-44" {...editor.trackEvents}>
      <svg role="img" aria-label={summary} viewBox={`0 0 ${days.length} 100`}
        preserveAspectRatio="none" className="h-full w-full" fill="none">
        {rules.buffer > 0 && (
          <rect width={days.length} y={y(start + rules.buffer)} height={y(start) - y(start + rules.buffer)}
            fill={marks.buffer.color} opacity={0.1} />
        )}
        {days.map(day => (
          <g key={day.index}>
            <path d={`M${day.index} 0v100`} className="stroke-border" vectorEffect="non-scaling-stroke" />
            {day.dailyFloor != null && (
              <rect x={day.index} y={y(day.open)} width={1} height={y(day.dailyFloor) - y(day.open)}
                fill={marks.dailyLoss.color} opacity={0.12} />
            )}
          </g>
        ))}
        {levels.map(({ field }) => (
          <path key={field} d={rules.paths[field]} stroke={marks[field].color}
            strokeDasharray={marks[field].dash} strokeWidth={editor.active === field ? 3 : 1.8}
            strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        ))}
        <polyline points={rules.balancePoints} className="stroke-info"
          strokeWidth={2.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        {rules.eligiblePoints && (
          <polyline points={rules.eligiblePoints} className="stroke-foreground" strokeDasharray="5 3"
            strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        )}
        {levels.map(level => (
          <path key={level.field} d={rules.paths[level.field]} stroke="transparent" strokeWidth={12}
            className="cursor-ns-resize" vectorEffect="non-scaling-stroke"
            onPointerDown={event => editor.begin(event, level)} />
        ))}
      </svg>
      {/* Keep the sliders outside role="img" so assistive technology can reach them. */}
      {levels.map(level => (
        <RuleHandle key={level.field} level={level} editor={editor} text={labels[level.field]} />
      ))}
    </div>
  )
}
