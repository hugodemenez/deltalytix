'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Image from 'next/image'
import { formatInTimeZone } from 'date-fns-tz'
import { enUS, fr } from 'date-fns/locale'
import { ImageIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useData } from '@/context/data-provider'
import { getTradeScreenshotsAction } from '@/server/trade-screenshots'
import { useI18n, useCurrentLocale } from '@/locales/client'
import { useUserStore } from '@/store/user-store'
import { useTradesStore } from '@/store/trades-store'
import { useBreakevenStore } from '@/store/widgets/breakeven-store'
import { useDashboardHomeTabsStore } from '@/store/dashboard-home-tabs-store'
import { cn } from '@/lib/utils'
import {
  buildScreenshotEntries,
  buildScreenshotTiles,
  isOptimizableScreenshotSource,
  countScreenshotsByOutcome,
  type ScreenshotOutcomeFilter,
  type ScreenshotTile,
  type TradeScreenshotTrade,
} from '@/lib/trade-screenshots'
import {
  OUTCOME_BADGE_CLASSES,
  OUTCOME_PNL_CLASSES,
  formatNetPnl,
  outcomeLabelKey,
} from './screenshot-outcome'
import { ScreenshotsLightbox } from './screenshots-lightbox'

const FILTERS: ScreenshotOutcomeFilter[] = ['all', 'win', 'loss']

type LoadState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; trades: TradeScreenshotTrade[] }

export function ScreenshotsGallery() {
  const t = useI18n()
  const locale = useCurrentLocale()
  const timezone = useUserStore((state) => state.timezone)
  const breakevenRange = useBreakevenStore((state) => state.range)
  const setActiveTab = useDashboardHomeTabsStore((state) => state.setActiveTab)
  const allTrades = useTradesStore((store) => store.trades)
  const { formattedTrades, isLoading: isDataLoading } = useData()
  const accounts = useUserStore((state) => state.accounts)

  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [filter, setFilter] = useState<ScreenshotOutcomeFilter>('all')
  const [openKey, setOpenKey] = useState<string | null>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const filterRefs = useRef<Array<HTMLButtonElement | null>>([])
  const [reloadToken, setReloadToken] = useState(0)

  // Re-query only when a trade gains, loses or swaps a screenshot. Keyed off
  // the unfiltered trade list so changing dashboard filters never refetches.
  const screenshotSignature = useMemo(() => {
    const parts: string[] = []
    for (const trade of allTrades) {
      const images = trade.images ?? []
      if (images.length === 0 && !trade.imageBase64 && !trade.imageBase64Second) {
        continue
      }
      parts.push(
        `${trade.id}:${hashString(
          [
            images.map(sampleContent).join('\n'),
            sampleContent(trade.imageBase64),
            sampleContent(trade.imageBase64Second),
          ].join('\u0000')
        )}`
      )
    }
    return parts.join('|')
  }, [allTrades])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const result = await getTradeScreenshotsAction()
        if (!cancelled) setState({ status: 'ready', trades: result.trades })
      } catch (error) {
        console.error('[ScreenshotsGallery] Failed to load screenshots', error)
        if (!cancelled) setState({ status: 'error' })
      }
    })()
    return () => {
      cancelled = true
    }
    // `screenshotSignature` is the cache key: refetch when images change.
  }, [screenshotSignature, reloadToken])

  // Respect the dashboard's account / date / instrument / tag filters (and
  // hidden accounts) by only keeping trades the dashboard currently shows, and
  // read P&L and trade details from the live trade so edits show immediately.
  const visibleTrades = useMemo(() => {
    if (state.status !== 'ready') return []
    const liveById = new Map(formattedTrades.map((trade) => [trade.id, trade]))
    const result: TradeScreenshotTrade[] = []
    for (const trade of state.trades) {
      const live = liveById.get(trade.id)
      if (!live) continue
      result.push({
        ...trade,
        groupId: live.groupId || null,
        instrument: live.instrument,
        entryDate: live.entryDate,
        pnl: live.pnl,
        commission: live.commission,
        quantity: live.quantity,
        side: live.side,
        accountNumber: live.accountNumber,
        accountId: live.accountId ?? null,
      })
    }
    return result
  }, [state, formattedTrades])

  const entries = useMemo(
    () => buildScreenshotEntries(visibleTrades, breakevenRange),
    [visibleTrades, breakevenRange]
  )
  const counts = useMemo(() => countScreenshotsByOutcome(entries), [entries])
  const tiles = useMemo(
    () => buildScreenshotTiles(entries, filter),
    [entries, filter]
  )

  const openIndex = useMemo(() => {
    if (openKey === null) return null
    const index = tiles.findIndex((tile) => tile.key === openKey)
    return index === -1 ? null : index
  }, [openKey, tiles])

  // A tile that disappears (live update, filter change) must not reopen the
  // dialog if it comes back later: drop the stale key while rendering.
  if (openKey !== null && openIndex === null) {
    setOpenKey(null)
  }

  const dateLocale = locale === 'fr' ? fr : enUS
  const accountLabelByKey = useMemo(() => {
    const labels = new Map<string, string>()
    for (const account of accounts) {
      const label = account.propfirm
        ? `${account.propfirm} (${account.number})`
        : account.number
      labels.set(`id:${account.id}`, label)
      if (!labels.has(`number:${account.number}`)) {
        labels.set(`number:${account.number}`, label)
      }
    }
    return labels
  }, [accounts])

  const accountLabels = useCallback(
    (tile: ScreenshotTile) =>
      tile.entry.accountNumbers.map((number, index) => {
        const id = tile.entry.accountIds[index]
        return (
          (id ? accountLabelByKey.get(`id:${id}`) : undefined) ??
          accountLabelByKey.get(`number:${number}`) ??
          number
        )
      }),
    [accountLabelByKey]
  )

  const formatDate = useCallback(
    (entryDate: string) => {
      const date = new Date(entryDate)
      if (Number.isNaN(date.getTime())) return entryDate
      return formatInTimeZone(date, timezone, 'PP', { locale: dateLocale })
    },
    [timezone, dateLocale]
  )

  const describe = useCallback(
    (tile: ScreenshotTile) => ({
      date: formatInTimeZone(
        new Date(tile.entry.entryDate),
        timezone,
        'PPp',
        { locale: dateLocale }
      ),
      accounts: accountLabels(tile).join(', '),
    }),
    [accountLabels, timezone, dateLocale]
  )

  const hasAnyScreenshots =
    state.status === 'ready' && state.trades.length > 0

  if (
    state.status === 'loading' ||
    (isDataLoading && visibleTrades.length === 0)
  ) {
    return <GallerySkeleton />
  }

  if (state.status === 'error') {
    return (
      <div className="flex flex-col items-center justify-center gap-3 px-4 py-20 text-center">
        <p className="text-sm text-muted-foreground">
          {t('dashboard.screenshots.loadError')}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setState({ status: 'loading' })
            setReloadToken((token) => token + 1)
          }}
        >
          {t('dashboard.screenshots.retry')}
        </Button>
      </div>
    )
  }

  if (!hasAnyScreenshots) {
    return (
      <EmptyState
        title={t('dashboard.screenshots.empty.title')}
        description={t('dashboard.screenshots.empty.description')}
        actionLabel={t('dashboard.screenshots.empty.cta')}
        onAction={() => setActiveTab('table')}
      />
    )
  }

  return (
    <section className="flex flex-col gap-4 p-3 sm:p-6 lg:px-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="radiogroup"
          aria-label={t('dashboard.screenshots.filter.ariaLabel')}
          className="inline-flex items-center gap-1 rounded-[10px] bg-[#F5F5F5] p-[3px] dark:bg-muted"
        >
          {FILTERS.map((value, filterIndex) => {
            const selected = filter === value
            return (
              <button
                key={value}
                ref={(node) => {
                  filterRefs.current[filterIndex] = node
                }}
                type="button"
                role="radio"
                aria-checked={selected}
                tabIndex={selected ? 0 : -1}
                onKeyDown={(event) => {
                  const step =
                    event.key === 'ArrowRight' || event.key === 'ArrowDown'
                      ? 1
                      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                        ? -1
                        : 0
                  if (step === 0) return
                  event.preventDefault()
                  const next =
                    (filterIndex + step + FILTERS.length) % FILTERS.length
                  setFilter(FILTERS[next])
                  setOpenKey(null)
                  filterRefs.current[next]?.focus()
                }}
                onClick={() => {
                  setFilter(value)
                  setOpenKey(null)
                }}
                className={cn(
                  'whitespace-nowrap rounded-lg px-3 py-1.5 text-[13px] font-medium leading-4 transition-colors',
                  'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                  selected
                    ? 'bg-white text-[#171717] shadow-[0_1px_2px_#0000000A] dark:bg-background dark:text-foreground'
                    : 'text-[#686D67] hover:text-[#171717] dark:text-muted-foreground dark:hover:text-foreground'
                )}
              >
                {t(`dashboard.screenshots.filter.${value}`)}
                <span className="ml-1.5 tabular-nums text-[#A3A3A3] dark:text-muted-foreground">
                  {value === 'all' ? counts.all : counts[value]}
                </span>
              </button>
            )
          })}
        </div>
        <p className="text-[13px] text-[#686D67] dark:text-muted-foreground">
          {t('dashboard.screenshots.count', { count: tiles.length })}
        </p>
      </div>

      {tiles.length === 0 ? (
        <EmptyState
          title={t('dashboard.screenshots.emptyFiltered.title')}
          description={t('dashboard.screenshots.emptyFiltered.description')}
        />
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {tiles.map((tile) => {
            const { entry } = tile
            const pnl = formatNetPnl(entry.netPnl, locale)
            const outcome = t(outcomeLabelKey(entry.outcome))
            return (
              <li key={tile.key}>
                <button
                  type="button"
                  onClick={(event) => {
                    openerRef.current = event.currentTarget
                    setOpenKey(tile.key)
                  }}
                  aria-label={t('dashboard.screenshots.tile.open', {
                    instrument: entry.instrument,
                    outcome,
                    pnl,
                  })}
                  className="group flex w-full flex-col overflow-hidden rounded-lg border border-[#E5E5E5] bg-white text-left transition-colors hover:border-primary/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 dark:border-border dark:bg-background"
                >
                  <div className="relative aspect-video w-full overflow-hidden bg-muted">
                    <TileImage
                      key={tile.src}
                      src={tile.src}
                      alt={t('dashboard.screenshots.tile.alt', {
                        instrument: entry.instrument,
                      })}
                    />
                    <Badge
                      className={cn(
                        'absolute left-2 top-2 shadow-xs',
                        OUTCOME_BADGE_CLASSES[entry.outcome]
                      )}
                    >
                      {outcome}
                    </Badge>
                    {entry.images.length > 1 ? (
                      <span className="absolute bottom-2 right-2 rounded bg-black/60 px-1.5 py-0.5 text-xs text-white tabular-nums">
                        {tile.imageIndex + 1}/{entry.images.length}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-start justify-between gap-3 p-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-[#171717] dark:text-foreground">
                        {entry.instrument}
                      </p>
                      <p className="truncate text-xs text-[#686D67] dark:text-muted-foreground">
                        {formatDate(entry.entryDate)}
                      </p>
                      <p className="truncate text-xs text-[#686D67] dark:text-muted-foreground">
                        {accountLabels(tile).join(', ')}
                      </p>
                    </div>
                    <p
                      className={cn(
                        'shrink-0 text-sm font-semibold tabular-nums',
                        OUTCOME_PNL_CLASSES[entry.outcome]
                      )}
                    >
                      {pnl}
                    </p>
                  </div>
                </button>
              </li>
            )
          })}
        </ul>
      )}

      <ScreenshotsLightbox
        tiles={tiles}
        index={openIndex}
        locale={locale}
        describe={describe}
        onIndexChange={(index) =>
          setOpenKey(index === null ? null : (tiles[index]?.key ?? null))
        }
        onCloseFocus={() => {
          const opener = openerRef.current
          if (opener?.isConnected) {
            opener.focus()
          } else {
            filterRefs.current[FILTERS.indexOf(filter)]?.focus()
          }
        }}
      />
    </section>
  )
}

function TileImage({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false)
  if (failed) {
    return (
      <div className="flex h-full w-full items-center justify-center text-muted-foreground">
        <ImageIcon className="h-6 w-6" aria-hidden />
      </div>
    )
  }
  return (
    <Image
      src={src}
      alt={alt}
      fill
      sizes="(min-width: 1280px) 25vw, (min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
      className="object-cover transition-transform duration-200 group-hover:scale-[1.02] motion-reduce:transition-none"
      loading="lazy"
      unoptimized={!isOptimizableScreenshotSource(src)}
      onError={() => setFailed(true)}
    />
  )
}

/** Length plus head and tail: cheap even for multi-megabyte inline images. */
function sampleContent(value: string | null | undefined): string {
  if (!value) return ''
  return value.length <= 160
    ? value
    : `${value.length}:${value.slice(0, 80)}:${value.slice(-80)}`
}

function hashString(value: string): string {
  let hash = 5381
  for (let index = 0; index < value.length; index++) {
    hash = ((hash << 5) + hash + value.charCodeAt(index)) | 0
  }
  return (hash >>> 0).toString(36)
}

function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
}: {
  title: string
  description: string
  actionLabel?: string
  onAction?: () => void
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-4 py-16 text-center">
      <div className="flex h-10 w-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <ImageIcon className="h-5 w-5" aria-hidden />
      </div>
      <h2 className="text-base font-semibold text-[#171717] dark:text-foreground">
        {title}
      </h2>
      <p className="max-w-md text-sm text-[#686D67] dark:text-muted-foreground">
        {description}
      </p>
      {actionLabel && onAction ? (
        <Button type="button" variant="outline" size="sm" onClick={onAction}>
          {actionLabel}
        </Button>
      ) : null}
    </div>
  )
}

function GallerySkeleton() {
  return (
    <div
      className="flex flex-col gap-4 p-3 sm:p-6 lg:px-10"
      aria-busy="true"
      aria-live="polite"
    >
      <Skeleton className="h-9 w-56 rounded-[10px]" />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {Array.from({ length: 8 }).map((_, index) => (
          <Skeleton key={index} className="aspect-[4/3] w-full rounded-lg" />
        ))}
      </div>
    </div>
  )
}
