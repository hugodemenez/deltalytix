'use client'

import { useCallback, useEffect } from 'react'
import Image from 'next/image'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/locales/client'
import { cn } from '@/lib/utils'
import {
  isOptimizableScreenshotSource,
  type ScreenshotTile,
} from '@/lib/trade-screenshots'
import {
  OUTCOME_BADGE_CLASSES,
  OUTCOME_PNL_CLASSES,
  formatNetPnl,
  outcomeLabelKey,
} from './screenshot-outcome'

export type ScreenshotDetails = {
  date: string
  accounts: string
}

interface ScreenshotsLightboxProps {
  tiles: ScreenshotTile[]
  /** Index into `tiles`, or null when closed. */
  index: number | null
  locale: string
  describe: (tile: ScreenshotTile) => ScreenshotDetails
  onIndexChange: (index: number | null) => void
  /** Called when the dialog closes so focus can return to the opening tile. */
  onCloseFocus?: () => boolean
}

export function ScreenshotsLightbox({
  tiles,
  index,
  locale,
  describe,
  onIndexChange,
  onCloseFocus,
}: ScreenshotsLightboxProps) {
  const t = useI18n()
  const open = index !== null && tiles[index] !== undefined
  const tile = open ? tiles[index] : null
  const total = tiles.length

  const go = useCallback(
    (delta: number) => {
      if (index === null || total === 0) return
      onIndexChange((index + delta + total) % total)
    },
    [index, total, onIndexChange]
  )

  // Warm the neighbouring screenshots so next/previous feel instant.
  useEffect(() => {
    if (index === null) return
    for (const neighbour of [tiles[index - 1], tiles[index + 1]]) {
      if (!neighbour) continue
      const preload = new window.Image()
      preload.src = neighbour.src
    }
  }, [index, tiles])

  if (!tile) return null

  const { entry } = tile
  const details = describe(tile)
  const pnl = formatNetPnl(entry.netPnl, locale)
  const instrument = entry.instrument

  return (
    <Dialog open onOpenChange={(next) => !next && onIndexChange(null)}>
      <DialogContent
        className="flex max-h-[92dvh] w-[calc(100vw-1.5rem)] max-w-6xl flex-col gap-0 overflow-y-auto p-0 sm:rounded-lg"
        closeLabel={t('dashboard.screenshots.lightbox.close')}
        onCloseAutoFocus={(event) => {
          // Only override Radix's default when we actually moved focus.
          if (onCloseFocus?.()) event.preventDefault()
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft') {
            event.preventDefault()
            go(-1)
          } else if (event.key === 'ArrowRight') {
            event.preventDefault()
            go(1)
          }
        }}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-3 pr-12">
          <DialogTitle className="text-base font-semibold">
            {instrument}
          </DialogTitle>
          <Badge className={cn(OUTCOME_BADGE_CLASSES[entry.outcome])}>
            {t(outcomeLabelKey(entry.outcome))}
          </Badge>
          <span
            className={cn(
              'text-sm font-semibold tabular-nums',
              OUTCOME_PNL_CLASSES[entry.outcome]
            )}
          >
            {pnl}
          </span>
          <DialogDescription className="ml-auto text-xs text-muted-foreground">
            {t('dashboard.screenshots.lightbox.description', {
              current: (index ?? 0) + 1,
              total,
            })}
          </DialogDescription>
        </div>

        <div className="relative min-h-[30dvh] flex-1 basis-[55dvh] bg-muted/40">
          <div className="absolute inset-0">
            <Image
              key={tile.src}
              src={tile.src}
              alt={t('dashboard.screenshots.tile.alt', { instrument })}
              fill
              sizes="(min-width: 1280px) 1152px, 100vw"
              className="object-contain"
              unoptimized={!isOptimizableScreenshotSource(tile.src)}
              priority
            />
          </div>
          {total > 1 ? (
            <>
              <Button
                type="button"
                variant="secondary"
                size="icon"
                className="absolute left-2 top-1/2 h-9 w-9 -translate-y-1/2 rounded-full shadow-md"
                aria-label={t('dashboard.screenshots.lightbox.previous')}
                onClick={() => go(-1)}
              >
                <ChevronLeft className="h-5 w-5" aria-hidden />
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="icon"
                className="absolute right-2 top-1/2 h-9 w-9 -translate-y-1/2 rounded-full shadow-md"
                aria-label={t('dashboard.screenshots.lightbox.next')}
                onClick={() => go(1)}
              >
                <ChevronRight className="h-5 w-5" aria-hidden />
              </Button>
            </>
          ) : null}
        </div>

        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 border-t px-4 py-3 text-sm sm:grid-cols-4">
          <Detail
            label={t('dashboard.screenshots.details.instrument')}
            value={instrument}
          />
          <Detail
            label={t('dashboard.screenshots.details.date')}
            value={details.date}
          />
          <Detail
            label={t('dashboard.screenshots.details.netPnl')}
            value={pnl}
            valueClassName={cn(
              'font-semibold tabular-nums',
              OUTCOME_PNL_CLASSES[entry.outcome]
            )}
          />
          <Detail
            label={t('dashboard.screenshots.details.account')}
            value={details.accounts}
          />
          {entry.tradeIds.length > 1 ? (
            <Detail
              label={t('dashboard.screenshots.details.trades')}
              value={String(entry.tradeIds.length)}
            />
          ) : null}
        </dl>
        {entry.images.length > 1 ? (
          <p className="border-t px-4 py-2 text-xs text-muted-foreground">
            {t('dashboard.screenshots.details.image', {
              current: tile.imageIndex + 1,
              total: entry.images.length,
            })}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function Detail({
  label,
  value,
  valueClassName,
  className,
}: {
  label: string
  value: string
  valueClassName?: string
  className?: string
}) {
  return (
    <div className={cn('min-w-0', className)}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn('truncate', valueClassName)}>{value}</dd>
    </div>
  )
}
