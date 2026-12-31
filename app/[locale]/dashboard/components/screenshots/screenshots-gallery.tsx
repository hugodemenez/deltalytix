'use client'

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { formatInTimeZone } from 'date-fns-tz'
import { enUS, fr } from 'date-fns/locale'
import { ChevronLeft, ChevronRight, ImageIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { useData } from '@/context/data-provider'
import { getTradeScreenshotsAction } from '@/server/trade-screenshots'
import { useI18n, useCurrentLocale } from '@/locales/client'
import { useUserStore } from '@/store/user-store'
import { useTradesStore } from '@/store/trades-store'
import { useBreakevenStore } from '@/store/widgets/breakeven-store'
import { useDashboardHomeTabsStore } from '@/store/dashboard-home-tabs-store'
import type { Trade } from '@/prisma/generated/prisma/browser'
import { cn, parsePositionTime } from '@/lib/utils'
import {
  buildScreenshotEntries,
  buildScreenshotTiles,
  countScreenshotsByOutcome,
  findScreenshotTileIndex,
  getScreenshotThumbnail,
  hashContent,
  type ScreenshotOutcomeFilter,
  type ScreenshotTile,
  type TradeScreenshotTrade,
} from '@/lib/trade-screenshots'
import { DASHBOARD_VIEW_PANEL_IDS } from '../dashboard-view-tabs'
import { createInlineThumbnailQueue, fetchInlineThumbnail } from './inline-thumbnail-loader'
import {
  OUTCOME_BADGE_CLASSES,
  OUTCOME_PNL_CLASSES,
  formatNetPnl,
  outcomeLabelKey,
} from './screenshot-outcome'
import { ScreenshotThumbnail } from './screenshot-thumbnail'
import { ScreenshotsLightbox } from './screenshots-lightbox'
import type { WidgetSize } from '../../types/dashboard'

const FILTERS: ScreenshotOutcomeFilter[] = ['all', 'win', 'loss']
const PAGE_SIZE = 24
const GRID_CLASS = 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,12rem),1fr))] gap-3'

type LoadState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; trades: TradeScreenshotTrade[] }

type ScreenshotSourceTrade = Pick<Trade, 'id' | 'images' | 'imageBase64' | 'imageBase64Second'>
type ScreenshotSignatureEntry = { images: string[]; first: string; second: string; hash: string }

function createScreenshotSignature() {
  let previous = new Map<string, ScreenshotSignatureEntry>()

  return (trades: ScreenshotSourceTrade[]) => {
    const current = new Map<string, ScreenshotSignatureEntry>()
    const parts: string[] = []
    for (const trade of trades) {
      const images = trade.images ?? []
      const first = trade.imageBase64 ?? ''
      const second = trade.imageBase64Second ?? ''
      if (images.length === 0 && !first && !second) continue

      const cached = previous.get(trade.id)
      const unchanged = cached && cached.first === first && cached.second === second &&
        cached.images.length === images.length && images.every((image, index) => image === cached.images[index])
      const entry = unchanged ? cached : {
        images: [...images],
        first,
        second,
        hash: hashContent(
          [images.map(hashContent).join('\n'), hashContent(first), hashContent(second)].join('\u0000')
        ),
      }
      current.set(trade.id, entry)
      parts.push(`${trade.id}:${entry.hash}`)
    }
    previous = current // Drop references to images of trades no longer in the store.
    return parts.join('|')
  }
}

export function ScreenshotsGallery({ size }: { size?: WidgetSize }) {
  const { isSharedView } = useData()
  const t = useI18n()
  if (isSharedView) {
    return (
      <Card className="flex h-full flex-col overflow-y-auto">
        <CardHeader className="p-3">
          <CardTitle className="text-sm font-medium">{t('widgets.types.screenshotsGallery')}</CardTitle>
        </CardHeader>
        <CardContent className="px-3 pb-3 text-sm text-muted-foreground">
          {t('widgets.shared.unavailableDescription')}
        </CardContent>
      </Card>
    )
  }
  return <PrivateScreenshotsGallery size={size} />
}

function PrivateScreenshotsGallery({ size }: { size?: WidgetSize }) {
  const t = useI18n()
  const locale = useCurrentLocale()
  const timezone = useUserStore((state) => state.timezone)
  const breakevenRange = useBreakevenStore((state) => state.range)
  const setActiveTab = useDashboardHomeTabsStore((state) => state.setActiveTab)
  const allTrades = useTradesStore((store) => store.trades)
  const { formattedTrades, isLoading: isDataLoading, hasFinishedInitialTradeLoad } = useData()
  const accounts = useUserStore((state) => state.accounts)
  const titleId = useId()
  const isTiny = size === 'tiny'
  const isSmall = size === 'small'

  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [filter, setFilter] = useState<ScreenshotOutcomeFilter>('all')
  const [page, setPage] = useState(0)
  const [isTitleHidden, setIsTitleHidden] = useState(false)
  const [selection, setSelection] = useState<{ tile: ScreenshotTile; thumbnails: Map<string, string> } | null>(null)
  // Card of a trade with several screenshots whose grid is open.
  const [gridTile, setGridTile] = useState<ScreenshotTile | null>(null)
  const gridButtons = useRef(new Map<string, HTMLButtonElement>())
  const gridOpenerRef = useRef<string | null>(null)
  const openerRef = useRef<ScreenshotTile | null>(null)
  const tileButtons = useRef(new Map<string, { tile: ScreenshotTile; button: HTMLButtonElement }>())
  const scrollRef = useRef<HTMLDivElement>(null)
  const titleSpaceRef = useRef<HTMLDivElement>(null)
  const titleTextRef = useRef<HTMLSpanElement>(null)
  const filterRefs = useRef<Array<HTMLButtonElement | null>>([])
  const [reloadToken, setReloadToken] = useState(0)
  const [enqueueThumbnail] = useState(createInlineThumbnailQueue)

  // Key the request by the unfiltered images so dashboard filters never refetch.
  const [getScreenshotSignature] = useState(createScreenshotSignature)
  const screenshotSignature = useMemo(() => getScreenshotSignature(allTrades), [getScreenshotSignature, allTrades])

  useEffect(() => {
    if (!hasFinishedInitialTradeLoad) return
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
  }, [hasFinishedInitialTradeLoad, screenshotSignature, reloadToken])

  // Use the dashboard's visible trades and live details, including hidden accounts and edits.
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
        timeInPosition: live.timeInPosition ?? trade.timeInPosition,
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
  const tiles = useMemo(() => isTiny ? [] : buildScreenshotTiles(entries, filter), [entries, filter, isTiny])
  const cards = useMemo(() => tiles.filter((tile) => tile.imageIndex === 0), [tiles])
  const openIndex = selection ? findScreenshotTileIndex(tiles, selection.tile) : -1
  // The grid belongs to the trade, so it stays open when the card's first image is replaced.
  const gridIndex = !gridTile ? -1 : (() => {
    const index = findScreenshotTileIndex(tiles, gridTile)
    if (index !== -1) return index
    return tiles.findIndex((tile) =>
      tile.entry.key === gridTile.entry.key ||
      tile.entry.tradeIds.some((id) => gridTile.entry.tradeIds.includes(id))
    )
  })()
  const gridEntry = gridIndex === -1 ? null : tiles[gridIndex].entry
  const gridTiles = gridEntry ? tiles.filter((tile) => tile.entry.key === gridEntry.key) : []
  // The viewer only browses the screenshots of the opened trade.
  const openEntry = openIndex === -1 ? null : tiles[openIndex].entry
  const viewerTiles = openEntry ? tiles.filter((tile) => tile.entry.key === openEntry.key) : []
  const viewerIndex = openEntry ? viewerTiles.findIndex((tile) => tile.key === tiles[openIndex].key) : -1
  const pageCount = Math.ceil(cards.length / PAGE_SIZE)
  const currentPage = Math.min(page, Math.max(0, pageCount - 1))

  // Drop a removed selection so it cannot reopen when its tile comes back later.
  if (selection && openIndex === -1) setSelection(null)
  if (gridTile && gridIndex === -1) setGridTile(null)
  if (page !== currentPage) setPage(currentPage)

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

  const describe = useCallback((tile: ScreenshotTile) => {
    const { entry } = tile
    const date = new Date(entry.entryDate)
    const dateLocale = locale === 'fr' ? fr : enUS
    const seconds = entry.timeInPosition
    return {
      date: Number.isNaN(date.getTime())
        ? entry.entryDate
        : formatInTimeZone(date, timezone, 'PPp', { locale: dateLocale }),
      duration: Number.isFinite(seconds) && seconds >= 0 ? parsePositionTime(seconds) : null,
      accounts: entry.accountNumbers.map((number, index) => {
        const id = entry.accountIds[index]
        return (
          (id ? accountLabelByKey.get(`id:${id}`) : undefined) ??
          accountLabelByKey.get(`number:${number}`) ??
          number
        )
      }).join(', '),
    }
  }, [accountLabelByKey, locale, timezone])

  function changeFilter(value: ScreenshotOutcomeFilter) {
    setFilter(value)
    setPage(0)
    setSelection(null)
    setGridTile(null)
    scrollRef.current?.scrollTo({ top: 0 })
  }

  function changePage(next: number) {
    setPage(next)
    scrollRef.current?.scrollTo({ top: 0 })
    scrollRef.current?.focus({ preventScroll: true })
  }

  // Reuse loaded thumbnails (including blob URLs) without starting any new
  // requests for offscreen tiles.
  function collectThumbnails() {
    const thumbnails = new Map<string, string>()
    const add = (src: string | undefined, image: Element | undefined) => {
      if (src && image instanceof HTMLImageElement && image.complete && image.naturalWidth && image.currentSrc) {
        thumbnails.set(src, image.currentSrc)
      }
    }
    for (const { tile, button } of tileButtons.current.values()) {
      const images = button.querySelectorAll('img')
      tile.entry.images.forEach((src, index) => add(src, images[index]))
    }
    for (const [key, button] of gridButtons.current) {
      add(tiles.find((tile) => tile.key === key)?.src, button.querySelector('img') ?? undefined)
    }
    return thumbnails
  }

  function restoreFocus() {
    const mounted = [...tileButtons.current.values()]
    const opener = openerRef.current?.entry
    const openerButton = mounted.find(({ tile }) =>
      tile.entry.key === opener?.key || tile.entry.tradeIds.some((id) => opener?.tradeIds.includes(id))
    )?.button
    for (const target of [openerButton, filterRefs.current[FILTERS.indexOf(filter)], scrollRef.current]) {
      if (!target?.isConnected) continue
      target.focus()
      if (document.activeElement === target) return true
    }
    return false
  }

  const isLoading = state.status === 'loading' || (isDataLoading && visibleTrades.length === 0)
  const hasAnyScreenshots = state.status === 'ready' && state.trades.length > 0
  const showOutcomeFilter = !isTiny && !isLoading && hasAnyScreenshots

  useLayoutEffect(() => {
    const titleSpace = titleSpaceRef.current
    const titleText = titleTextRef.current
    if (!showOutcomeFilter || !titleSpace || !titleText) return

    // Measure the full title even when it is visually hidden.
    const updateTitleVisibility = () => {
      setIsTitleHidden(titleText.offsetWidth > titleSpace.clientWidth)
    }
    updateTitleVisibility()
    const observer = new ResizeObserver(updateTitleVisibility)
    observer.observe(titleSpace)
    observer.observe(titleText)
    return () => observer.disconnect()
  }, [showOutcomeFilter])

  function retry() {
    setState({ status: 'loading' })
    setReloadToken((token) => token + 1)
  }

  function openTable() {
    flushSync(() => setActiveTab('table'))
    document.getElementById(DASHBOARD_VIEW_PANEL_IDS.table)?.focus()
  }

  if (isTiny) {
    const format = new Intl.NumberFormat(locale)
    return (
      <Card
        role="region"
        aria-labelledby={titleId}
        aria-busy={isLoading}
        className="flex h-full min-w-0 flex-col justify-center gap-2 overflow-hidden px-3 py-2.5"
      >
        <CardTitle id={titleId} className="truncate text-xs font-medium leading-tight tracking-[-0.02em] text-[#686D67] dark:text-muted-foreground">
          {t('widgets.types.screenshotsGallery')}
        </CardTitle>
        {isLoading ? (
          <Skeleton aria-hidden className="h-5 w-32 max-w-full" />
        ) : state.status === 'error' ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`${t('dashboard.screenshots.loadError')} ${t('dashboard.screenshots.retry')}`}
            className="h-6 self-start px-2"
            onClick={retry}
          >
            {t('dashboard.screenshots.retry')}
          </Button>
        ) : (
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 tabular-nums">
            <span className="text-xl font-semibold leading-none tracking-[-0.025em]">{format.format(counts.all)}</span>
            <span className={cn('text-xs', OUTCOME_PNL_CLASSES.win)}>
              {t('dashboard.screenshots.summary.wins', { count: format.format(counts.win) })}
            </span>
            <span className={cn('text-xs', OUTCOME_PNL_CLASSES.loss)}>
              {t('dashboard.screenshots.summary.losses', { count: format.format(counts.loss) })}
            </span>
          </div>
        )}
      </Card>
    )
  }

  return (
    <Card className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
      <CardHeader
        className={cn(
          'flex min-h-11 shrink-0 flex-col items-stretch justify-center space-y-0 border-b',
          isSmall ? 'p-2' : 'px-3 py-2.5',
          showOutcomeFilter && 'py-1.5'
        )}
      >
        <div className="flex items-center justify-between">
          <div ref={titleSpaceRef} className="relative min-w-0 flex-1 overflow-hidden">
            <CardTitle
              id={titleId}
              className={cn('text-xs font-semibold tracking-[-0.02em]', showOutcomeFilter && isTitleHidden && 'sr-only')}
            >
              <span ref={titleTextRef} className={cn('block w-max whitespace-nowrap', showOutcomeFilter && 'pe-1.5')}>
                {t('widgets.types.screenshotsGallery')}
              </span>
            </CardTitle>
          </div>
          {showOutcomeFilter && (
            <div
              role="radiogroup"
              aria-label={`${t('widgets.types.screenshotsGallery')}: ${t('dashboard.screenshots.filter.ariaLabel')}`}
              className="flex max-w-full shrink-0 flex-wrap items-center justify-end gap-0.5 rounded-lg bg-muted p-0.5"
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
                      const next = (filterIndex + step + FILTERS.length) % FILTERS.length
                      changeFilter(FILTERS[next])
                      filterRefs.current[next]?.focus()
                    }}
                    onClick={() => changeFilter(value)}
                    className={cn(
                      'inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1 py-1 text-xs font-medium',
                      !isSmall && 'sm:px-2',
                      'focus-visible:outline-2 focus-visible:outline-ring',
                      selected
                        ? 'bg-background text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {t(`dashboard.screenshots.filter.${value}`)}{' '}
                    <span className="tabular-nums text-muted-foreground">{counts[value]}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent
        ref={scrollRef}
        role="region"
        aria-labelledby={titleId}
        tabIndex={0}
        data-scrollable="true"
        className="min-h-0 flex-1 overflow-y-auto p-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        aria-busy={isLoading}
      >
        {isLoading ? (
          <GallerySkeleton />
        ) : state.status === 'error' ? (
          <div className="flex flex-col items-center gap-2 py-2 text-center">
            <p className="text-sm text-muted-foreground">{t('dashboard.screenshots.loadError')}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={retry}
            >
              {t('dashboard.screenshots.retry')}
            </Button>
          </div>
        ) : !hasAnyScreenshots ? (
          <EmptyState
            title={t('dashboard.screenshots.empty.title')}
            description={t('dashboard.screenshots.empty.description')}
          >
            <Button type="button" variant="outline" size="sm" onClick={openTable}>
              {t('dashboard.screenshots.empty.cta')}
            </Button>
          </EmptyState>
        ) : (
          <>
            {cards.length === 0 ? (
              <EmptyState
                title={t('dashboard.screenshots.emptyFiltered.title')}
                description={t('dashboard.screenshots.emptyFiltered.description')}
              />
            ) : (
              <ul className={GRID_CLASS}>
                {cards.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map((tile, index) => {
                  const { entry } = tile
                  const pnl = formatNetPnl(entry.netPnl, locale)
                  const outcome = t(outcomeLabelKey(entry.outcome))
                  const { date, duration, accounts } = describe(tile)
                  const metadataId = `${titleId}-tile-${index}`
                  const accountId = `${metadataId}-account`

                  return (
                    <li key={entry.key} className="relative min-w-0">
                      <button
                        ref={(button) => {
                          if (button) tileButtons.current.set(tile.key, { tile, button })
                          else tileButtons.current.delete(tile.key)
                        }}
                        type="button"
                        onClick={() => {
                          openerRef.current = tile
                          if (entry.images.length > 1) {
                            setGridTile(tile)
                            return
                          }
                          setSelection({ tile, thumbnails: collectThumbnails() })
                        }}
                        aria-label={t('dashboard.screenshots.tile.open', {
                          instrument: entry.instrument,
                          outcome,
                          pnl,
                        })}
                        aria-describedby={`${metadataId} ${accountId}`}
                        className="group relative flex w-full flex-col overflow-hidden rounded-lg border bg-background text-left transition-colors hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        <div className="relative aspect-video w-full overflow-hidden bg-muted">
                          {entry.images.length > 1 ? (
                            <CardImageGrid images={entry.images} enqueueThumbnail={enqueueThumbnail} />
                          ) : (
                            <TileImage key={tile.src} src={tile.src} enqueueThumbnail={enqueueThumbnail} />
                          )}
                          <Badge className={cn('absolute top-2 left-2 shadow-xs', OUTCOME_BADGE_CLASSES[entry.outcome])}>
                            {outcome}
                          </Badge>
                        </div>
                        <div className="w-full space-y-0.5 p-2.5">
                          <div className="flex items-start justify-between gap-3">
                            <p className="truncate text-sm font-semibold">{entry.instrument}</p>
                            <p className={cn('shrink-0 text-sm font-semibold tabular-nums', OUTCOME_PNL_CLASSES[entry.outcome])}>
                              {pnl}
                            </p>
                          </div>
                          <div id={metadataId} className="flex flex-wrap gap-x-1.5 text-xs text-muted-foreground">
                            <time dateTime={entry.entryDate}>{date}</time>
                            {duration && <span><span aria-hidden>· </span>{duration}</span>}
                            {entry.images.length > 1 && (
                              <span className="sr-only">
                                {t('dashboard.screenshots.tile.position', {
                                  current: tile.imageIndex + 1,
                                  total: entry.images.length,
                                })}
                              </span>
                            )}
                          </div>
                          <p id={accountId} className="text-xs break-words text-muted-foreground">{accounts}</p>
                        </div>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}

            {pageCount > 1 && (
              <div className="mt-3 flex items-center justify-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label={t('dashboard.screenshots.pagination.previous')}
                  disabled={currentPage === 0}
                  onClick={() => changePage(currentPage - 1)}
                >
                  <ChevronLeft aria-hidden />
                </Button>
                <span className="text-xs text-muted-foreground" aria-live="polite">
                  {t('dashboard.screenshots.pagination.page', { current: currentPage + 1, total: pageCount })}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label={t('dashboard.screenshots.pagination.next')}
                  disabled={currentPage === pageCount - 1}
                  onClick={() => changePage(currentPage + 1)}
                >
                  <ChevronRight aria-hidden />
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>

      <Dialog open={gridEntry !== null && selection === null} onOpenChange={(open) => !open && setGridTile(null)}>
        {gridEntry && (
          <DialogContent
            closeLabel={t('dashboard.screenshots.lightbox.close')}
            className="flex max-h-[90dvh] w-[calc(100%-1.5rem)] max-w-3xl flex-col gap-3 overflow-hidden rounded-lg p-4 sm:p-6"
            onCloseAutoFocus={(event) => {
              if (restoreFocus()) event.preventDefault()
            }}
          >
            <DialogHeader className="shrink-0 pr-8 text-left">
              <DialogTitle className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="truncate">{gridEntry.instrument}</span>
                {gridEntry.side && (
                  <span className="text-sm font-semibold">{gridEntry.side.toUpperCase()}</span>
                )}
                <span className={cn('text-sm font-semibold tabular-nums', OUTCOME_PNL_CLASSES[gridEntry.outcome])}>
                  {formatNetPnl(gridEntry.netPnl, locale)}
                </span>
              </DialogTitle>
              <DialogDescription>
                {describe(gridTiles[0]).date}
                {' · '}
                {t('dashboard.screenshots.grid.count', { count: gridTiles.length })}
              </DialogDescription>
            </DialogHeader>
            <ul className="grid min-h-0 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
              {gridTiles.map((tile) => (
                <li key={tile.key} className="min-w-0">
                  <button
                    ref={(button) => {
                      if (button) gridButtons.current.set(tile.key, button)
                      else gridButtons.current.delete(tile.key)
                    }}
                    type="button"
                    onClick={() => {
                      gridOpenerRef.current = tile.key
                      setSelection({ tile, thumbnails: collectThumbnails() })
                    }}
                    aria-label={t('dashboard.screenshots.grid.open', {
                      current: tile.imageIndex + 1,
                      total: gridTiles.length,
                    })}
                    className="group relative block aspect-video w-full overflow-hidden rounded-lg border bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <TileImage key={tile.src} src={tile.src} enqueueThumbnail={enqueueThumbnail} />
                    <span aria-hidden className="absolute right-1.5 bottom-1.5 rounded bg-black/60 px-1.5 py-0.5 text-xs text-white tabular-nums">
                      {tile.imageIndex + 1}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </DialogContent>
        )}
      </Dialog>

      <ScreenshotsLightbox
        tiles={viewerTiles}
        index={viewerIndex === -1 ? null : viewerIndex}
        locale={locale}
        describe={describe}
        thumbnails={selection?.thumbnails}
        onIndexChange={(index) => {
          const tile = index === null ? undefined : viewerTiles[index]
          setSelection(previous => tile && previous ? { ...previous, tile } : null)
        }}
        onCloseFocus={() => {
          const gridButton = gridEntry && gridOpenerRef.current
            ? gridButtons.current.get(gridOpenerRef.current)
            : undefined
          if (gridButton?.isConnected) {
            gridButton.focus()
            if (document.activeElement === gridButton) return true
          }
          return restoreFocus()
        }}
      />
    </Card>
  )
}

/** Thumbnails of a trade with several screenshots, laid out inside its card. */
function CardImageGrid({ images, enqueueThumbnail }: {
  images: string[]
  enqueueThumbnail: ReturnType<typeof createInlineThumbnailQueue>
}) {
  const shown = images.slice(0, 4)
  const extra = images.length - shown.length
  return (
    <div
      aria-hidden
      className={cn(
        'absolute inset-0 grid gap-0.5',
        shown.length === 2 ? 'grid-cols-2' : 'grid-cols-2 grid-rows-2'
      )}
    >
      {shown.map((src, index) => (
        <div
          key={src + index}
          className={cn('relative overflow-hidden', shown.length === 3 && index === 0 && 'row-span-2')}
        >
          <TileImage src={src} enqueueThumbnail={enqueueThumbnail} />
          {extra > 0 && index === shown.length - 1 && (
            <span className="absolute inset-0 flex items-center justify-center bg-black/55 text-sm font-semibold text-white tabular-nums">
              +{extra}
            </span>
          )}
        </div>
      ))}
    </div>
  )
}

function TileImage({ src, enqueueThumbnail }: {
  src: string
  enqueueThumbnail: ReturnType<typeof createInlineThumbnailQueue>
}) {
  const imageArea = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [inlineSrc, setInlineSrc] = useState<string>()
  const thumbnail = useMemo(() => getScreenshotThumbnail(src), [src])

  useEffect(() => {
    const target = imageArea.current
    if (!target) return

    if (typeof IntersectionObserver === 'undefined') {
      const frame = requestAnimationFrame(() => setVisible(true))
      return () => cancelAnimationFrame(frame)
    }

    // The viewport observer also clips to the widget scroller and mobile carousel.
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      setVisible(true)
      observer.disconnect()
    }, { threshold: 0.01 })
    observer.observe(target)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!visible || thumbnail.kind !== 'inline') return

    const controller = new AbortController()
    const pixelWidth = (imageArea.current?.clientWidth ?? 0) * window.devicePixelRatio
    const url = pixelWidth > 320 ? thumbnail.largeSrc : thumbnail.src
    let objectUrl: string | undefined
    // Fetch exposes rate-limit headers and keeps the browser from issuing a
    // second thumbnail request when the image is rendered.
    async function loadThumbnail() {
      try {
        const blob = await fetchInlineThumbnail(url, controller.signal, enqueueThumbnail)
        if (controller.signal.aborted) return
        if (!blob) {
          setStatus('error')
          return
        }
        objectUrl = URL.createObjectURL(blob)
        setInlineSrc(objectUrl)
      } catch {
        if (!controller.signal.aborted) setStatus('error')
      }
    }
    void loadThumbnail()

    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [enqueueThumbnail, thumbnail, visible])

  const image = thumbnail.kind === 'inline'
    ? inlineSrc && { kind: 'original' as const, src: inlineSrc }
    : thumbnail

  return (
    <div ref={imageArea} className="absolute inset-0">
      {status === 'loading' && <Skeleton className="size-full rounded-none" />}
      {status === 'error' ? (
        <div className="flex size-full items-center justify-center text-muted-foreground">
          <ImageIcon className="size-6" aria-hidden />
        </div>
      ) : visible && image && (
        <ScreenshotThumbnail
          thumbnail={image}
          alt=""
          sizes="auto, 320px"
          loading={thumbnail.kind === 'inline' ? 'eager' : 'lazy'}
          className={cn(
            'object-cover transition-transform duration-200 group-hover:scale-[1.02] motion-reduce:transition-none',
            status === 'loading' && 'opacity-0'
          )}
          onLoad={() => setStatus('ready')}
          onError={() => setStatus('error')}
        />
      )}
    </div>
  )
}

function EmptyState({ title, description, children }: { title: string; description: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 py-2 text-center">
      <p className="text-sm font-medium">{title}</p>
      <p className="max-w-sm text-xs text-muted-foreground">{description}</p>
      {children}
    </div>
  )
}

function GallerySkeleton() {
  return (
    <div className="space-y-3" aria-hidden>
      <Skeleton className="h-7 w-48 max-w-full rounded-lg" />
      <div className={GRID_CLASS}>
        {Array.from({ length: 4 }).map((_, index) => (
          <Skeleton key={index} className="aspect-video w-full rounded-lg" />
        ))}
      </div>
    </div>
  )
}

export function ScreenshotsGalleryPreview({ className }: { className?: string }) {
  const t = useI18n()

  return (
    <Card className={cn("h-[200px] overflow-hidden", className)}>
      <CardHeader className="px-4 pt-4 pb-3">
        <CardTitle className="text-sm font-medium">{t('widgets.types.screenshotsGallery')}</CardTitle>
        <CardDescription>{t('widgets.screenshotsGallery.description')}</CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-2 gap-3 px-4" aria-hidden>
        {[0, 1].map((index) => (
          <div key={index} className="flex h-24 items-center justify-center rounded-lg border bg-muted text-muted-foreground">
            <ImageIcon className="size-5" />
          </div>
        ))}
      </CardContent>
    </Card>
  )
}
