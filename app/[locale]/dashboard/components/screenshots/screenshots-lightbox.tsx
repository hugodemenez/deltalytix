'use client'

import { useMemo, useState } from 'react'
import { ImageIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { ImageViewer } from '@/components/ui/image-viewer'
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
  thumbnails?: ReadonlyMap<string, string>
  onIndexChange: (index: number | null) => void
  /** Called when the dialog closes so focus can return to the opening tile. */
  onCloseFocus?: () => boolean
}

/**
 * Fullscreen screenshot viewer: swipe / arrows to browse, pinch or double tap
 * to zoom. The controls sit around the image, never over it.
 */
export function ScreenshotsLightbox({
  tiles,
  index,
  locale,
  describe,
  thumbnails,
  onIndexChange,
  onCloseFocus,
}: ScreenshotsLightboxProps) {
  const t = useI18n()
  const items = useMemo(
    () =>
      tiles.map((tile) => ({
        src: tile.src,
        previewSrc: thumbnails?.get(tile.src),
        alt: t('dashboard.screenshots.tile.alt', { instrument: tile.entry.instrument }),
      })),
    [tiles, thumbnails, t]
  )
  const tile = index !== null ? tiles[index] : undefined

  if (!tile || index === null) return null

  const { entry } = tile
  const details = describe(tile)
  const pnl = formatNetPnl(entry.netPnl, locale)
  const instrument = entry.instrument

  return (
    <ImageViewer
      open
      items={items}
      index={index}
      onIndexChange={onIndexChange}
      onClose={() => onIndexChange(null)}
      title={instrument}
      headerExtras={
        <>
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
        </>
      }
      description={t('dashboard.screenshots.lightbox.description', {
        current: index + 1,
        total: tiles.length,
      })}
      labels={{
        close: t('dashboard.screenshots.lightbox.close'),
        previous: t('dashboard.screenshots.lightbox.previous'),
        next: t('dashboard.screenshots.lightbox.next'),
        loadError: t('dashboard.screenshots.lightbox.loadError'),
        retry: t('dashboard.screenshots.lightbox.retry'),
      }}
      renderPlaceholder={({ status, alt }) => (
        <LightboxPlaceholder
          key={tile.src}
          src={tile.src}
          thumbnailSrc={thumbnails?.get(tile.src)}
          alt={alt}
          status={status}
        />
      )}
      onCloseAutoFocus={(event) => {
        // Only override Radix's default when we actually moved focus.
        if (onCloseFocus?.()) event.preventDefault()
      }}
      footer={
        <>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 px-1 text-sm sm:grid-cols-4">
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
            <p className="mt-1.5 px-1 text-xs text-muted-foreground">
              {t('dashboard.screenshots.details.image', {
                current: tile.imageIndex + 1,
                total: entry.images.length,
              })}
            </p>
          ) : null}
        </>
      }
    />
  )
}

/** Low-resolution stand-in shown behind the original while it loads. */
function LightboxPlaceholder({
  src,
  thumbnailSrc,
  alt,
  status,
}: {
  src: string
  thumbnailSrc?: string
  alt: string
  status: 'loading' | 'error'
}) {
  const [thumbnailFailed, setThumbnailFailed] = useState(false)
  const thumbnail = thumbnailSrc
    ? { kind: 'original' as const, src: thumbnailSrc }
    : getScreenshotThumbnail(src)
  const showThumbnail =
    !thumbnailFailed && (thumbnail.kind !== 'original' || thumbnail.src !== src)

  if (showThumbnail) {
    return (
      <ScreenshotThumbnail
        thumbnail={thumbnail}
        alt={status === 'error' ? alt : ''}
        sizes="320px"
        loading="eager"
        className="object-contain"
        onError={() => setThumbnailFailed(true)}
      />
    )
  }
  if (status === 'error') {
    return (
      <div
        className="absolute inset-0 flex items-center justify-center text-white/60"
        role="img"
        aria-label={alt}
      >
        <ImageIcon className="size-8" aria-hidden />
      </div>
    )
  }
  return null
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
