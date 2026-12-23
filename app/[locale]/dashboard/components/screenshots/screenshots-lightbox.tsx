'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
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
  const detailsRef = useRef<HTMLDListElement>(null)
  const items = useMemo(
    () =>
      tiles.map((tile) => ({
        src: tile.src,
        previewSrc: thumbnails?.get(tile.src),
        alt: t('dashboard.screenshots.tile.alt', { instrument: tile.entry.instrument }),
      })),
    [tiles, thumbnails, t]
  )
  // Keep header, grid columns, and footer height identical across every tile
  // in the gallery so browsing never shifts the toolbar or image stage.
  const { hasDirection, hasDuration, hasSecondRow, hasFourthMobileRow, hasMultiImageEntry } = useMemo(() => {
    let direction = false
    let duration = false
    let multiTrade = false
    let multiImage = false
    for (const { entry } of tiles) {
      if (entry.side) direction = true
      if (Number.isFinite(entry.timeInPosition) && entry.timeInPosition >= 0) {
        duration = true
      }
      if (entry.tradeIds.length > 1) multiTrade = true
      if (entry.images.length > 1) multiImage = true
      if (direction && duration && multiTrade && multiImage) break
    }
    return {
      hasDirection: direction,
      hasDuration: duration,
      hasSecondRow: direction || duration || multiTrade,
      hasFourthMobileRow: direction && duration && multiTrade,
      hasMultiImageEntry: multiImage,
    }
  }, [tiles])
  const tile = index !== null ? tiles[index] : undefined
  const tileKey = tile?.key

  useEffect(() => {
    if (detailsRef.current) detailsRef.current.scrollTop = 0
  }, [tileKey])

  if (!tile || index === null) return null

  const { entry } = tile
  const details = describe(tile)
  const pnl = formatNetPnl(entry.netPnl, locale)
  const instrument = entry.instrument
  const footerHeightClass = hasSecondRow
    ? hasMultiImageEntry
      ? 'h-[min(10.75rem,32dvh)] sm:h-[min(7.75rem,32dvh)]'
      : 'h-[min(9rem,32dvh)] sm:h-[min(6.25rem,32dvh)]'
    : hasMultiImageEntry
      ? 'h-[min(7.5rem,32dvh)] sm:h-[min(5rem,32dvh)]'
      : 'h-[min(6.25rem,32dvh)] sm:h-[min(3.5rem,32dvh)]'

  return (
    <ImageViewer
      open
      items={items}
      index={index}
      onIndexChange={onIndexChange}
      onClose={() => onIndexChange(null)}
      title={instrument}
      headerExtras={
        <span className="inline-flex min-w-0 shrink items-center gap-2 whitespace-nowrap">
          {/* Hidden on narrow phones so the P&L and counter stay readable; the outcome
              colour is still shown on the P&L itself. */}
          <Badge className={cn('max-sm:hidden', OUTCOME_BADGE_CLASSES[entry.outcome])}>
            {t(outcomeLabelKey(entry.outcome))}
          </Badge>
          <span
            className={cn(
              'text-sm leading-5 font-semibold tabular-nums',
              OUTCOME_PNL_CLASSES[entry.outcome]
            )}
          >
            {pnl}
          </span>
        </span>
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
      renderPlaceholder={({ status, alt, failedPreviewSrc }) => (
        <LightboxPlaceholder
          key={tile.src}
          src={tile.src}
          thumbnailSrc={thumbnails?.get(tile.src)}
          failedPreviewSrc={failedPreviewSrc}
          alt={alt}
          status={status}
        />
      )}
      onCloseAutoFocus={(event) => {
        // Only override Radix's default when we actually moved focus.
        if (onCloseFocus?.()) event.preventDefault()
      }}
      footerClassName={cn(
        'flex flex-col overflow-hidden',
        footerHeightClass,
        hasFourthMobileRow && (hasMultiImageEntry ? 'h-[min(12.75rem,32dvh)]' : 'h-[min(11.25rem,32dvh)]')
      )}
      footer={
        <>
          <dl
            ref={detailsRef}
            className="grid min-h-0 flex-1 grid-cols-2 content-start gap-x-4 gap-y-1.5 overflow-y-auto px-1 text-sm sm:grid-cols-4 sm:gap-x-6"
          >
            <Detail
              label={t('dashboard.screenshots.details.instrument')}
              value={instrument}
            />
            {entry.side ? (
              <Detail
                label={t('dashboard.screenshots.details.direction')}
                value={entry.side.toUpperCase()}
              />
            ) : hasDirection ? (
              <div aria-hidden="true" />
            ) : null}
            <Detail
              label={t('dashboard.screenshots.details.date')}
              value={details.date}
            />
            {details.duration ? (
              <Detail
                label={t('dashboard.screenshots.details.duration')}
                value={details.duration}
              />
            ) : hasDuration ? (
              <div aria-hidden="true" />
            ) : null}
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
          {hasMultiImageEntry ? (
            <p
              aria-hidden={entry.images.length <= 1 || undefined}
              className="mt-1.5 min-h-4 shrink-0 truncate px-1 text-xs leading-4 text-muted-foreground tabular-nums"
            >
              {entry.images.length > 1
                ? t('dashboard.screenshots.details.image', {
                    current: tile.imageIndex + 1,
                    total: entry.images.length,
                  })
                : null}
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
  failedPreviewSrc,
  alt,
  status,
}: {
  src: string
  thumbnailSrc?: string
  /** previewSrc that failed inside the viewer, so skip it and use a fresh source. */
  failedPreviewSrc?: string
  alt: string
  status: 'loading' | 'error'
}) {
  const [thumbnailFailed, setThumbnailFailed] = useState(false)
  const thumbnail =
    thumbnailSrc && thumbnailSrc !== failedPreviewSrc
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
      <dt className="text-xs leading-4 text-muted-foreground">{label}</dt>
      <dd className={cn('leading-5 break-words', valueClassName)}>{value}</dd>
    </div>
  )
}
