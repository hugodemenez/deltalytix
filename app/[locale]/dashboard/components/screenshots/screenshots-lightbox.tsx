'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ImageIcon } from 'lucide-react'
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
  getScreenshotThumbnail,
  type ScreenshotTile,
} from '@/lib/trade-screenshots'
import {
  OUTCOME_BADGE_CLASSES,
  OUTCOME_PNL_CLASSES,
  formatNetPnl,
  outcomeLabelKey,
} from './screenshot-outcome'
import { ScreenshotThumbnail } from './screenshot-thumbnail'

export type ScreenshotDetails = {
  date: string
  duration: string | null
  accounts: string
}

interface ScreenshotsLightboxProps {
  tiles: ScreenshotTile[]
  /** Index into `tiles`, or null when closed. */
  index: number | null
  locale: string
  describe: (tile: ScreenshotTile) => ScreenshotDetails
  thumbnailSrc?: string
  onIndexChange: (index: number | null) => void
  /** Called when the dialog closes so focus can return to the opening tile. */
  onCloseFocus?: () => boolean
}

export function ScreenshotsLightbox({
  tiles,
  index,
  locale,
  describe,
  thumbnailSrc,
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

  if (!tile || index === null) return null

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
          <DialogTitle className="min-w-0 wrap-anywhere text-base font-semibold">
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
          <DialogDescription className="ml-auto text-xs text-muted-foreground" aria-live="polite" aria-atomic="true">
            {t('dashboard.screenshots.lightbox.description', {
              current: index + 1,
              total,
            })}
          </DialogDescription>
        </div>

        <div className="relative min-h-[30dvh] flex-1 basis-[55dvh] bg-muted/40">
          <LightboxImage
            key={tile.src}
            src={tile.src}
            thumbnailSrc={thumbnailSrc}
            alt={t('dashboard.screenshots.tile.alt', { instrument })}
            previousSrc={total > 1 ? tiles[(index - 1 + total) % total].src : undefined}
            nextSrc={total > 1 ? tiles[(index + 1) % total].src : undefined}
          />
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
          {details.duration && (
            <Detail
              label={t('dashboard.screenshots.details.duration')}
              value={details.duration}
            />
          )}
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

function LightboxImage({
  src,
  thumbnailSrc,
  alt,
  previousSrc,
  nextSrc,
}: {
  src: string
  thumbnailSrc?: string
  alt: string
  previousSrc?: string
  nextSrc?: string
}) {
  const t = useI18n()
  const imageArea = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [thumbnailFailed, setThumbnailFailed] = useState(false)
  const thumbnail = thumbnailSrc
    ? { kind: 'original' as const, src: thumbnailSrc }
    : getScreenshotThumbnail(src)
  const showThumbnail = status !== 'ready' && !thumbnailFailed &&
    (thumbnail.kind !== 'original' || thumbnail.src !== src)

  // Give the selected original the network first. Only the two neighbours
  // are warmed, at low priority, after the current image has finished loading.
  useEffect(() => {
    if (status !== 'ready') return
    for (const neighbour of new Set([previousSrc, nextSrc])) {
      if (!neighbour || neighbour === src) continue
      const preload = new window.Image()
      preload.fetchPriority = 'low'
      preload.src = neighbour
    }
  }, [status, src, previousSrc, nextSrc])

  return (
    <div ref={imageArea} tabIndex={-1} className="absolute inset-0">
      {showThumbnail && (
        <ScreenshotThumbnail
          thumbnail={thumbnail}
          alt={status === 'error' ? alt : ''}
          sizes="320px"
          loading="eager"
          className="object-contain"
          onError={() => setThumbnailFailed(true)}
        />
      )}
      {status === 'error' && !showThumbnail && (
        <div className="flex size-full items-center justify-center text-muted-foreground" role="img" aria-label={alt}>
          <ImageIcon className="size-8" aria-hidden />
        </div>
      )}
      {status !== 'error' && (
        <ScreenshotThumbnail
          thumbnail={{ kind: 'original', src }}
          alt={alt}
          className={cn('object-contain', status !== 'ready' && 'opacity-0')}
          loading="eager"
          fetchPriority="high"
          onLoad={() => setStatus('ready')}
          onError={() => setStatus('error')}
        />
      )}
      <div aria-live="polite" aria-atomic="true" className="absolute inset-x-2 bottom-2 flex justify-center">
        {status === 'error' && (
          <div className="flex flex-wrap items-center justify-center gap-x-2 rounded-md border bg-background px-2 py-1 text-sm shadow-sm">
            <span>{t('dashboard.screenshots.lightbox.loadError')}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 px-2"
              onClick={() => {
                imageArea.current?.focus({ preventScroll: true })
                setStatus('loading')
              }}
            >
              {t('dashboard.screenshots.lightbox.retry')}
            </Button>
          </div>
        )}
      </div>
    </div>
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
      <dd className={cn('break-words', valueClassName)}>{value}</dd>
    </div>
  )
}
