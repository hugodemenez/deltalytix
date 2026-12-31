// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getScreenshotThumbnail, hashContent, type TradeScreenshotTrade } from '@/lib/trade-screenshots'
import { DEFAULT_BREAKEVEN_RANGE } from '@/types/breakeven'
import en from '@/locales/en'
import fr from '@/locales/fr'
import { getTradeScreenshotsAction } from '@/server/trade-screenshots'
import { Tabs, TabsContent } from '@/components/ui/tabs'
import { useDashboardHomeTabsStore } from '@/store/dashboard-home-tabs-store'
import { DASHBOARD_VIEW_PANEL_IDS } from '../dashboard-view-tabs'
import { ScreenshotThumbnail } from './screenshot-thumbnail'
import { ScreenshotsGallery } from './screenshots-gallery'

let trades: TradeScreenshotTrade[]
let sourceTrades: Array<Pick<TradeScreenshotTrade, 'id' | 'images'> & {
  imageBase64?: string
  imageBase64Second?: string
  tags?: string[]
}> | undefined
let locale: 'en' | 'fr' = 'en'
let isDataLoading = false
let hasFinishedInitialTradeLoad = true
const user = { timezone: 'America/New_York', accounts: [] }
const breakeven = { range: DEFAULT_BREAKEVEN_RANGE }

vi.mock('@/lib/trade-screenshots', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/trade-screenshots')>()
  return { ...original, hashContent: vi.fn(original.hashContent) }
})
vi.mock('@/context/data-provider', () => ({
  useData: () => ({ formattedTrades: trades, isLoading: isDataLoading, isSharedView: false, hasFinishedInitialTradeLoad }),
}))
vi.mock('@/server/trade-screenshots', () => ({
  getTradeScreenshotsAction: vi.fn(async () => ({ trades })),
}))
vi.mock('@/store/trades-store', () => ({
  useTradesStore: (select: (state: { trades: NonNullable<typeof sourceTrades> }) => unknown) =>
    select({ trades: sourceTrades ?? trades }),
}))
vi.mock('@/store/user-store', () => ({
  useUserStore: (select: (state: typeof user) => unknown) => select(user),
}))
vi.mock('@/store/widgets/breakeven-store', () => ({
  useBreakevenStore: (select: (state: typeof breakeven) => unknown) => select(breakeven),
}))
vi.mock('@/locales/client', () => ({
  useCurrentLocale: () => locale,
  useI18n: () => (key: keyof typeof en & keyof typeof fr, values: Record<string, string> = {}) =>
    String((locale === 'fr' ? fr : en)[key]).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match),
}))

function trade(id: string, imageKeys: string[], groupId: string | null = null): TradeScreenshotTrade {
  return {
    id,
    groupId,
    instrument: 'MNQ',
    entryDate: '2026-12-08T14:30:00.000Z',
    timeInPosition: 125,
    pnl: 30,
    commission: 2,
    quantity: 1,
    side: 'long',
    accountNumber: 'ACC-1',
    accountId: null,
    images: imageKeys.map((revision, slot) => `/api/trade-screenshots/${id}/a${slot}?v=${revision}`),
    imageKeys,
  }
}

function mockIntersections() {
  const reveal: Array<(...isIntersecting: boolean[]) => void> = []
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private intersect: IntersectionObserverCallback) {}
    observe() {
      reveal.push((...isIntersecting) => this.intersect(
        isIntersecting.map((value) => ({ isIntersecting: value, intersectionRatio: value ? 1 : 0 }) as IntersectionObserverEntry),
        this as unknown as IntersectionObserver,
      ))
    }
    disconnect() {}
  })
  return reveal
}

function rateLimited(retryAfter?: string) {
  return new Response(null, {
    status: 429,
    headers: retryAfter ? { 'Retry-After': retryAfter } : undefined,
  })
}

afterEach(() => {
  cleanup()
  sourceTrades = undefined
  locale = 'en'
  isDataLoading = false
  hasFinishedInitialTradeLoad = true
  useDashboardHomeTabsStore.getState().setActiveTab('widgets')
  vi.clearAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Screenshots gallery widget', () => {
  it.each([false, true])('waits for the initial trade load before fetching (has trades: %s)', async (hasTrades) => {
    trades = []
    hasFinishedInitialTradeLoad = false
    const { rerender } = render(<ScreenshotsGallery />)
    const region = screen.getByRole('region', { name: 'Screenshots', busy: true })
    expect(region.querySelector('.animate-pulse')).toBeTruthy()
    expect(screen.queryByRole('radiogroup')).toBeNull()
    expect(getTradeScreenshotsAction).not.toHaveBeenCalled()

    isDataLoading = true
    rerender(<ScreenshotsGallery />)
    expect(getTradeScreenshotsAction).not.toHaveBeenCalled()

    trades = hasTrades ? [trade('trade-1', ['first'])] : []
    hasFinishedInitialTradeLoad = true
    rerender(<ScreenshotsGallery />)
    if (hasTrades) await screen.findByRole('button', { name: /Open screenshot of MNQ/ })
    isDataLoading = false
    rerender(<ScreenshotsGallery />)
    if (!hasTrades) await screen.findByText('No screenshots yet')
    expect(getTradeScreenshotsAction).toHaveBeenCalledTimes(1)
  })

  it.each([
    { language: 'en', name: 'Screenshots', wins: 'Wins: 2', losses: 'Losses: 1' },
    { language: 'fr', name: "Captures d'écran", wins: 'Gagnants : 2', losses: 'Perdants : 1' },
  ] as const)('shows localized screenshot counts in the tiny widget in $language', async ({ language, name, wins, losses }) => {
    locale = language
    trades = [
      trade('trade-1', ['first', 'second']),
      { ...trade('trade-2', ['third']), pnl: -30 },
      { ...trade('trade-3', ['fourth']), pnl: 2 },
    ]
    const { rerender } = render(<ScreenshotsGallery size="tiny" />)
    const widget = within(screen.getByRole('region', { name }))
    await widget.findByText('4')
    expect(widget.getByText(wins)).toBeTruthy()
    expect(widget.getByText(losses)).toBeTruthy()
    expect(widget.queryByRole('radiogroup')).toBeNull()
    expect(widget.queryByRole('list')).toBeNull()
    expect(widget.queryByRole('img')).toBeNull()

    rerender(<ScreenshotsGallery size="small" />)
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(getTradeScreenshotsAction).toHaveBeenCalledTimes(1)
  })

  it('keeps the counted outcome radios in the header and supports keyboard filtering', async () => {
    trades = [trade('trade-1', ['first', 'second']), { ...trade('trade-2', ['third']), pnl: -30 }]
    render(<ScreenshotsGallery size="small" />)

    const heading = screen.getByRole('heading', { name: 'Screenshots' })
    const header = heading.closest<HTMLElement>('[data-slot="card-header"]')!
    const region = screen.getByRole('region', { name: 'Screenshots' })
    const filters = await within(header).findByRole('radiogroup', { name: 'Screenshots: Filter screenshots by result' })
    expect(within(region).queryByRole('radiogroup')).toBeNull()
    expect(screen.queryByText('Screenshots: 3')).toBeNull()

    const all = within(filters).getByRole('radio', { name: 'All 3', checked: true })
    const wins = within(filters).getByRole('radio', { name: 'Wins 2' })
    const losses = within(filters).getByRole('radio', { name: 'Losses 1' })
    expect([all.tabIndex, wins.tabIndex, losses.tabIndex]).toEqual([0, -1, -1])
    all.focus()
    fireEvent.keyDown(all, { key: 'ArrowLeft' })

    expect(document.activeElement).toBe(losses)
    expect(within(filters).getByRole('radio', { checked: true })).toBe(losses)
    expect([all.tabIndex, wins.tabIndex, losses.tabIndex]).toEqual([-1, -1, 0])
    expect(within(region).getAllByRole('listitem')).toHaveLength(1)

    fireEvent.click(wins)
    expect(within(filters).getByRole('radio', { checked: true })).toBe(wins)
    expect(within(region).getAllByRole('listitem')).toHaveLength(1)
  })

  it('hides the header filter on a load error until a retry succeeds', async () => {
    trades = [trade('trade-1', ['first'])]
    vi.mocked(getTradeScreenshotsAction).mockRejectedValueOnce(new Error('Load failed'))
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      render(<ScreenshotsGallery />)
      const retry = await screen.findByRole('button', { name: 'Try again' })
      expect(screen.queryByRole('radiogroup')).toBeNull()

      fireEvent.click(retry)
      expect(await screen.findByRole('radiogroup', { name: 'Screenshots: Filter screenshots by result' })).toBeTruthy()
    } finally {
      logError.mockRestore()
    }
  })

  it('keeps the title accessible when the header has room only for the filter', async () => {
    trades = [trade('trade-1', ['first'])]
    let updateHeader = () => {}
    vi.stubGlobal('ResizeObserver', class {
      constructor(update: () => void) { updateHeader = update }
      observe() {}
      disconnect() {}
    })
    render(<ScreenshotsGallery size="small" />)
    await screen.findByRole('radiogroup')

    const heading = screen.getByRole('heading', { name: 'Screenshots' })
    const availableWidth = vi.spyOn(heading.parentElement!, 'clientWidth', 'get').mockReturnValue(40)
    vi.spyOn(within(heading).getByText('Screenshots'), 'offsetWidth', 'get').mockReturnValue(80)
    act(updateHeader)

    expect(heading.classList.contains('sr-only')).toBe(true)
    expect(screen.getByRole('region', { name: 'Screenshots' })).toBeTruthy()

    availableWidth.mockReturnValue(100)
    act(updateHeader)
    expect(heading.classList.contains('sr-only')).toBe(false)
  })

  it('renders a signed storage URL directly in a plain image', () => {
    const src = 'https://fhvmtnvjiotzztimdxbi.supabase.co/storage/v1/object/sign/trades/a.png?token=example'
    render(<ScreenshotThumbnail thumbnail={getScreenshotThumbnail(src)} alt="Signed screenshot" />)

    const image = screen.getByRole('img', { name: 'Signed screenshot' })
    expect(image.getAttribute('src')).toBe(src)
    expect(image.getAttribute('srcset')).toBeNull()
    expect(image.getAttribute('data-nimg')).toBeNull()
  })

  it('reuses unchanged screenshot hashes across tag edits and refetches only when images change', async () => {
    const first = 'data:image/png;base64,AAAA'
    const second = 'data:image/png;base64,BBBB'
    const edited = 'data:image/png;base64,CCCC'
    const legacy = 'data:image/png;base64,DDDD'
    trades = [trade('trade-1', ['first']), trade('trade-2', ['second'])]
    sourceTrades = [{ id: 'trade-1', images: [first] }, { id: 'trade-2', images: [], imageBase64Second: second }]

    const hashedInputs = () => vi.mocked(hashContent).mock.calls.map(([value]) => value)
    const { rerender } = render(<ScreenshotsGallery />)
    await screen.findAllByRole('button', { name: /Open screenshot of MNQ/ })
    expect(hashedInputs()).toEqual(expect.arrayContaining([first, second]))
    expect(getTradeScreenshotsAction).toHaveBeenCalledTimes(1)
    vi.mocked(hashContent).mockClear()

    sourceTrades = sourceTrades.map((trade) => ({ ...trade, images: [...trade.images], tags: ['reviewed'] }))
    rerender(<ScreenshotsGallery />)
    expect(hashContent).not.toHaveBeenCalled()
    expect(getTradeScreenshotsAction).toHaveBeenCalledTimes(1)

    trades = [trade('trade-1', ['edited']), trades[1]]
    sourceTrades = [{ ...sourceTrades[0], images: [edited] }, sourceTrades[1]]
    rerender(<ScreenshotsGallery />)
    await waitFor(() => expect(getTradeScreenshotsAction).toHaveBeenCalledTimes(2))
    expect(hashedInputs()).toContain(edited)
    expect(hashedInputs()).not.toContain(second)
    vi.mocked(hashContent).mockClear()

    trades = [trades[0], trade('trade-2', ['legacy'])]
    sourceTrades = [sourceTrades[0], { ...sourceTrades[1], imageBase64Second: legacy }]
    rerender(<ScreenshotsGallery />)
    await waitFor(() => expect(getTradeScreenshotsAction).toHaveBeenCalledTimes(3))
    expect(hashedInputs()).toContain(legacy)
    expect(hashedInputs()).not.toContain(edited)
  })

  it('mounts a page of trade cards and waits for intersection before attaching thumbnail sources', async () => {
    const reveal = mockIntersections()
    const fetchThumbnail = vi.fn<typeof fetch>().mockResolvedValue(new Response('thumbnail'))
    vi.stubGlobal('fetch', fetchThumbnail)
    trades = Array.from({ length: 205 }, (_, i) => trade(`trade-${i}`, [`image-${i}`, `second-${i}`]))

    render(<ScreenshotsGallery />)
    const region = screen.getByRole('region', { name: 'Screenshots' })
    const gallery = within(region)
    await gallery.findByText('Page 1 of 9')
    expect(gallery.getAllByRole('listitem')).toHaveLength(24)
    // Each card shows both of its trade's screenshots.
    expect(reveal).toHaveLength(48)
    expect(gallery.getAllByText('Dec 8, 2026, 9:30 AM')).toHaveLength(24)
    expect(gallery.getAllByText('2m 5s')).toHaveLength(24)
    expect(gallery.getAllByRole('button', { name: /Open screenshot of MNQ/, description: /ACC-1/ })).toHaveLength(24)
    expect(region.querySelectorAll('img')).toHaveLength(0)
    expect(fetchThumbnail).not.toHaveBeenCalled()
    await act(async () => reveal[0](false, true))
    const thumbnails = region.querySelectorAll('img')
    expect(thumbnails).toHaveLength(1)
    expect(thumbnails[0].getAttribute('src')).toMatch(/^blob:/)
    expect(fetchThumbnail).toHaveBeenCalledWith(`${trades[0].images[0]}&w=320`, expect.anything())
  })

  it('switches the empty gallery to the Table panel and moves focus there', async () => {
    trades = []

    function DashboardTabs() {
      const activeTab = useDashboardHomeTabsStore((state) => state.activeTab)
      return (
        <Tabs value={activeTab}>
          <TabsContent value="widgets"><ScreenshotsGallery /></TabsContent>
          <TabsContent value="table" id={DASHBOARD_VIEW_PANEL_IDS.table}>Trades</TabsContent>
        </Tabs>
      )
    }

    render(<DashboardTabs />)
    const button = await screen.findByRole('button', { name: 'Go to the Table view' })
    expect(screen.queryByRole('radiogroup')).toBeNull()
    button.focus()
    fireEvent.click(button)

    expect(screen.getByRole('tabpanel').textContent).toBe('Trades')
    expect(document.activeElement).toBe(screen.getByRole('tabpanel'))
  })

  it.each(['long', 'short'])('shows one grid card for three images and the %s direction in the viewer', async (side) => {
    trades = [{ ...trade('trade-1', ['first', 'second', 'third']), side }]
    render(<ScreenshotsGallery />)
    const card = await screen.findByRole('button', { name: /Open screenshot of MNQ/ })
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    expect(card.parentElement!.querySelectorAll(':scope > span[aria-hidden]')).toHaveLength(0)
    expect(card.querySelectorAll('img, .animate-pulse')).toHaveLength(3)
    fireEvent.click(card)

    const grid = within(screen.getByRole('dialog', { name: /^MNQ/ }))
    expect(grid.getByText(side.toUpperCase())).toBeTruthy()
    fireEvent.click(grid.getByRole('button', { name: 'Open image 1 of 3' }))

    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByText('Direction').nextElementSibling?.textContent).toBe(side.toUpperCase())
    for (const [index, src] of trades[0].images.entries()) {
      if (index > 0) fireEvent.click(dialog.getByRole('button', { name: 'Next screenshot' }))
      expect(dialog.getByRole('img', { name: 'Trade screenshot, MNQ' }).getAttribute('src')).toBe(src)
    }
    fireEvent.click(dialog.getByRole('button', { name: 'Close' }))
    // Closing the viewer returns to the trade's grid.
    await screen.findByRole('button', { name: 'Open image 3 of 3' })
    fireEvent.click(within(screen.getByRole('dialog', { name: /^MNQ/ })).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(document.activeElement).toBe(card))
  })

  it('shows a thumbnail grid on multi-screenshot cards, with +N beyond four images', async () => {
    trades = [
      trade('trade-1', ['a']),
      trade('trade-2', ['b1', 'b2']),
      trade('trade-3', ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']),
    ].map((item, index) => ({ ...item, entryDate: `2026-12-0${8 - index}T14:30:00.000Z` }))
    render(<ScreenshotsGallery />)
    const cards = await screen.findAllByRole('button', { name: /Open screenshot of MNQ/ })
    expect(cards).toHaveLength(3)
    const images = (card: HTMLElement) => card.querySelectorAll('img, .animate-pulse').length
    expect(images(cards[0])).toBe(1)
    expect(images(cards[1])).toBe(2)
    expect(images(cards[2])).toBe(4)
    expect(within(cards[2]).getByText('+2')).toBeTruthy()
    expect(screen.queryByText('1/2')).toBeNull()
  })

  it('opens a grid of only that trade screenshots and keeps viewer navigation inside the trade', async () => {
    trades = [
      { ...trade('trade-1', ['a1', 'a2', 'a3']), entryDate: '2026-12-10T14:30:00.000Z' },
      { ...trade('trade-2', ['b1']), entryDate: '2026-12-09T14:30:00.000Z', side: 'short' },
      { ...trade('trade-3', ['c1', 'c2']), entryDate: '2026-12-08T14:30:00.000Z' },
    ]
    render(<ScreenshotsGallery />)
    const cards = await screen.findAllByRole('button', { name: /Open screenshot of MNQ/ })
    fireEvent.click(cards[0])

    const grid = screen.getByRole('dialog', { name: /^MNQ/ })
    const thumbnails = within(grid).getAllByRole('button', { name: /^Open image \d of 3$/ })
    expect(thumbnails).toHaveLength(3)
    expect(within(grid).getByText('LONG')).toBeTruthy()
    expect(within(grid).getByText(/3 screenshots/)).toBeTruthy()
    expect(grid.textContent).toContain('Dec 10, 2026')

    fireEvent.click(thumbnails[2])
    let viewer = screen.getByRole('dialog')
    const imageSrc = () => within(viewer).getByRole('img', { name: 'Trade screenshot, MNQ' }).getAttribute('src')
    expect(imageSrc()).toBe(trades[0].images[2])
    expect(viewer.textContent).toContain('Screenshot 3 of 3')

    // Past the last image, navigation wraps inside the trade instead of moving to the next trade.
    fireEvent.keyDown(viewer, { key: 'ArrowRight' })
    expect(imageSrc()).toBe(trades[0].images[0])
    fireEvent.click(within(viewer).getByRole('button', { name: 'Previous screenshot' }))
    expect(imageSrc()).toBe(trades[0].images[2])
    expect(within(viewer).getByText('Direction').nextElementSibling?.textContent).toBe('LONG')

    fireEvent.click(within(viewer).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1))
    viewer = screen.getByRole('dialog', { name: /^MNQ/ })
    expect(within(viewer).getAllByRole('button', { name: /^Open image \d of 3$/ })).toHaveLength(3)
    fireEvent.keyDown(viewer, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // A single-screenshot trade opens straight in the viewer and cannot reach other trades.
    fireEvent.click(cards[1])
    viewer = screen.getByRole('dialog')
    expect(within(viewer).queryByRole('button', { name: 'Next screenshot' })).toBeNull()
    fireEvent.keyDown(viewer, { key: 'ArrowRight' })
    fireEvent.keyDown(viewer, { key: 'ArrowLeft' })
    expect(imageSrc()).toBe(trades[1].images[0])
    expect(within(viewer).getByText('Direction').nextElementSibling?.textContent).toBe('SHORT')
  })

  it('keeps a surviving grouped image open and focuses the scroller when the gallery empties', async () => {
    trades = [trade('trade-1', ['first', 'selected'], 'group-1')]
    const { rerender } = render(<ScreenshotsGallery />)
    fireEvent.click(await screen.findByRole('button', { name: /Open screenshot of MNQ/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Open image 2 of 2' }))

    const dialog = screen.getByRole('dialog')
    const imageSrc = () => within(dialog).getByRole('img', { name: 'Trade screenshot, MNQ' }).getAttribute('src')
    expect(imageSrc()).toMatch(/\/api\/trade-screenshots\/trade-1\/a1\?v=selected$/)

    trades = [trade('trade-1', ['selected', 'replacement'], 'group-1')]
    rerender(<ScreenshotsGallery />)
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBe(dialog)
      expect(imageSrc()).toMatch(/\/api\/trade-screenshots\/trade-1\/a0\?v=selected$/)
    })

    trades = []
    rerender(<ScreenshotsGallery />)
    await screen.findByText('No screenshots yet')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Screenshots' })))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })

  it('restores focus to a remounted opener after a sibling screenshot edit', async () => {
    trades = [trade('trade-1', ['first', 'selected'], 'group-1')]
    const { rerender } = render(<ScreenshotsGallery />)
    const opener = await screen.findByRole('button', { name: /Open screenshot of MNQ/ })
    fireEvent.click(opener)
    fireEvent.click(screen.getByRole('button', { name: 'Open image 2 of 2' }))

    trades = [trade('trade-1', ['selected', 'replacement'], 'group-1')]
    rerender(<ScreenshotsGallery />)
    await waitFor(() => expect(opener.isConnected).toBe(false))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: /^MNQ/ })).getByRole('button', { name: 'Close' }))

    const [remountedOpener] = await screen.findAllByRole('button', { name: /Open screenshot of MNQ/ })
    await waitFor(() => expect(document.activeElement).toBe(remountedOpener))
  })

  it('restores focus to the selected header radio when the opener is removed', async () => {
    trades = [trade('trade-1', ['first']), { ...trade('trade-2', ['second']), pnl: -30 }]
    const { rerender } = render(<ScreenshotsGallery />)
    const filters = await screen.findByRole('radiogroup')
    const wins = within(filters).getByRole('radio', { name: /Wins/ })
    fireEvent.click(wins)
    fireEvent.click(screen.getByRole('button', { name: /Open screenshot of MNQ/ }))
    expect(screen.getByRole('dialog')).toBeTruthy()

    trades = [trades[1]]
    rerender(<ScreenshotsGallery />)
    await screen.findByText('No screenshots match these filters')
    await waitFor(() => expect(document.activeElement).toBe(wins))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('describes the entry date and zero-second duration on the tile button', async () => {
    trades = [{ ...trade('trade-1', ['selected']), timeInPosition: 0 }]
    render(<ScreenshotsGallery />)
    const tile = await screen.findByRole('button', {
      name: /Open screenshot of MNQ/,
      description: /Dec 8, 2026, 9:30 AM.*0m 0s/,
    })
    expect(within(tile).getByText('0m 0s')).toBeTruthy()
  })

  it.each([
    { language: 'en', tilePosition: 'Image 1 of 2', first: 'Screenshot 1 of 2', second: 'Screenshot 2 of 2', next: 'Next screenshot' },
    { language: 'fr', tilePosition: 'Image 1 sur 2', first: 'Capture 1 sur 2', second: 'Capture 2 sur 2', next: 'Capture suivante' },
  ] as const)('describes tile positions and announces navigation within the trade grid in $language', async ({ language, tilePosition, first, second, next }) => {
    locale = language
    const instrument = 'LONGUNBROKENINSTRUMENT'.repeat(4)
    trades = [{ ...trade('trade-1', ['first', 'second']), instrument }]
    render(<ScreenshotsGallery />)

    const tile = await screen.findByRole('button', { description: new RegExp(tilePosition) })
    fireEvent.click(tile)
    const grid = within(screen.getByRole('dialog'))
    fireEvent.click(grid.getByRole('button', { name: language === 'fr' ? "Ouvrir l'image 1 sur 2" : 'Open image 1 of 2' }))

    const dialog = within(screen.getByRole('dialog', { name: instrument, description: first }))
    const heading = dialog.getByRole('heading', { name: instrument })
    expect(heading.classList.contains('min-w-0')).toBe(true)
    expect(heading.classList.contains('wrap-anywhere')).toBe(true)

    const livePosition = dialog.getByText(first, { selector: '[aria-live="polite"][aria-atomic="true"]' })
    fireEvent.click(dialog.getByRole('button', { name: next }))
    expect(livePosition.textContent).toBe(second)
  })

  it('keeps the lightbox footer height and detail slots stable across single and multi-screenshot trades', async () => {
    trades = [
      { ...trade('trade-1', ['single']), entryDate: '2026-12-10T14:30:00.000Z', timeInPosition: 125 },
      { ...trade('trade-2', ['first', 'second']), entryDate: '2026-12-09T14:30:00.000Z', timeInPosition: -1, side: null },
    ]
    render(<ScreenshotsGallery />)
    const tiles = await screen.findAllByRole('button', { name: /Open screenshot of MNQ/ })
    fireEvent.click(tiles[0])

    const dialog = within(screen.getByRole('dialog'))
    const details = dialog.getByText('Instrument').closest('dl')!
    const footer = details.parentElement!
    const initialFooterClass = footer.className

    // A single-screenshot trade is viewed on its own, so it has no multi-image line.
    expect(footer.querySelector('p')).toBeNull()
    expect(details.children).toHaveLength(6)

    expect(details.children[4].textContent).toContain('Net P&L')
    fireEvent.click(dialog.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // The multi-screenshot trade without direction or duration keeps the detail slots.
    fireEvent.click(tiles[1])
    fireEvent.click(screen.getByRole('button', { name: 'Open image 1 of 2' }))
    const multiDialog = within(screen.getByRole('dialog'))
    const multiDetails = multiDialog.getByText('Instrument').closest('dl')!
    const multiFooter = multiDetails.parentElement!
    expect(initialFooterClass).toContain('flex flex-col')
    expect(multiFooter.querySelector('p')!.textContent).toBe('Image 1 of 2 for this trade')
    // Missing direction and duration no longer reserve slots: the viewer only shows this trade.
    expect(multiDetails.children).toHaveLength(4)
    expect(multiDetails.children[2].textContent).toContain('Net P&L')
  })

  it('omits the multi-screenshot footer line when no trade has multiple screenshots', async () => {
    trades = [trade('trade-1', ['only-one'])]
    render(<ScreenshotsGallery />)
    fireEvent.click(await screen.findByRole('button', { name: /Open screenshot of MNQ/ }))

    const dialog = within(screen.getByRole('dialog'))
    const footer = dialog.getByText('Instrument').closest('dl')!.parentElement!
    expect(footer.querySelector('p')).toBeNull()
  })

  it.each([
    { language: 'en', alt: 'Trade screenshot, MNQ', error: "Couldn't load the full image.", retry: 'Retry' },
    { language: 'fr', alt: "Capture d'écran du trade, MNQ", error: 'Impossible de charger l’image en taille réelle.', retry: 'Réessayer' },
  ] as const)('announces a failed original and lets the user retry in $language', async ({ language, alt, error, retry }) => {
    locale = language
    trades = [trade('trade-1', ['first'])]
    render(<ScreenshotsGallery />)
    fireEvent.click(await screen.findByRole('button', { name: /MNQ/ }))

    const dialog = within(screen.getByRole('dialog'))
    const original = dialog.getByRole('img', { name: alt })
    const originalUrl = trades[0].images[0]
    expect(original.getAttribute('src')).toBe(originalUrl)
    fireEvent.error(original)

    const retryButton = dialog.getByRole('button', { name: retry })
    expect(retryButton.tagName).toBe('BUTTON')
    expect(retryButton.closest('[aria-live="polite"][aria-atomic="true"]')?.textContent).toContain(error)
    expect(dialog.getByRole('img', { name: alt }).getAttribute('src')).toBe(`${originalUrl}&w=320`)

    fireEvent.click(retryButton)
    const reloaded = dialog.getByRole('img', { name: alt })
    expect(reloaded).not.toBe(original)
    expect(reloaded.getAttribute('src')).toBe(originalUrl)
    fireEvent.load(reloaded)
    // The viewer reveals the image once it has decoded.
    await act(async () => {})
    expect(dialog.queryByText(error)).toBeNull()
    expect(reloaded.classList.contains('opacity-0')).toBe(false)
  })

  it('loads inline thumbnails four at a time in intersection order and cancels work on unmount', async () => {
    const reveal = mockIntersections()
    const requests = Array.from({ length: 5 }, () => Promise.withResolvers<Response>())
    const fetchThumbnail = vi.fn<typeof fetch>()
    for (const { promise } of requests) fetchThumbnail.mockReturnValueOnce(promise)
    vi.stubGlobal('fetch', fetchThumbnail)
    trades = Array.from({ length: 6 }, (_, i) => trade(`trade-${i}`, [`image-${i}`]))

    const { unmount } = render(<ScreenshotsGallery />)
    await screen.findAllByRole('button', { name: /Open screenshot of MNQ/ })
    act(() => reveal.forEach((intersect) => intersect(true)))
    const requested = () => fetchThumbnail.mock.calls.map(([url]) => url)
    const expected = trades.map((trade) => `${trade.images[0]}&w=320`)
    expect(requested()).toEqual(expected.slice(0, 4))

    await act(async () => requests[1].resolve(new Response('thumbnail')))
    expect(requested()).toEqual(expected.slice(0, 5))

    unmount()
    const signals = fetchThumbnail.mock.calls.map(([, options]) => options?.signal)
    expect(signals.every((signal) => signal?.aborted)).toBe(true)
    await act(async () => requests.forEach(({ resolve }) => resolve(new Response('thumbnail'))))
    expect(requested()).toEqual(expected.slice(0, 5))
  })

  it('honors Retry-After and retries again with backoff after a second 429', async () => {
    const reveal = mockIntersections()
    const fetchThumbnail = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(rateLimited('3'))
      .mockResolvedValueOnce(rateLimited())
      .mockResolvedValueOnce(new Response('thumbnail'))
    vi.stubGlobal('fetch', fetchThumbnail)
    trades = [trade('trade-1', ['first'])]
    render(<ScreenshotsGallery />)
    const tile = await screen.findByRole('button', { name: /Open screenshot of MNQ/ })

    vi.useFakeTimers()
    await act(async () => reveal[0](true))
    await act(() => vi.advanceTimersByTimeAsync(2999))
    expect(fetchThumbnail).toHaveBeenCalledTimes(1)
    expect(tile.querySelector('img')).toBeNull()
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(fetchThumbnail).toHaveBeenCalledTimes(2)
    await act(() => vi.advanceTimersByTimeAsync(1999))
    expect(fetchThumbnail).toHaveBeenCalledTimes(2)
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(fetchThumbnail).toHaveBeenCalledTimes(3)

    const image = tile.querySelector('img')!
    expect(image.getAttribute('src')).toMatch(/^blob:/)
    fireEvent.load(image)
    expect(image.classList.contains('opacity-0')).toBe(false)
  })

  it('times out a stalled response body, releases the slot, and retries after backoff', async () => {
    const reveal = mockIntersections()
    const fetchThumbnail = vi.fn<typeof fetch>(async () => new Response('thumbnail'))
      .mockImplementationOnce(async (_url, options) => {
        const signal = options!.signal!
        const response = new Response()
        vi.spyOn(response, 'blob').mockImplementation(() => new Promise<Blob>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        }))
        return response
      })
    for (let index = 0; index < 3; index++) {
      fetchThumbnail.mockImplementationOnce(async (_url, options) => new Promise<Response>((_resolve, reject) => {
        const signal = options!.signal!
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      }))
    }
    vi.stubGlobal('fetch', fetchThumbnail)
    trades = Array.from({ length: 5 }, (_, i) => trade(`trade-${i}`, [`image-${i}`]))
    render(<ScreenshotsGallery />)
    const tiles = await screen.findAllByRole('button', { name: /Open screenshot of MNQ/ })

    vi.useFakeTimers()
    await act(async () => reveal.forEach((intersect) => intersect(true)))
    await act(() => vi.advanceTimersByTimeAsync(14_999))
    expect(fetchThumbnail).toHaveBeenCalledTimes(4)
    expect(tiles[0].querySelector('img')).toBeNull()

    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(fetchThumbnail.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expect(fetchThumbnail).toHaveBeenCalledTimes(5)
    expect(fetchThumbnail.mock.calls[4][0]).toBe(`${trades[4].images[0]}&w=320`)

    await act(() => vi.advanceTimersByTimeAsync(999))
    expect(fetchThumbnail).toHaveBeenCalledTimes(5)
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(fetchThumbnail).toHaveBeenCalledTimes(9)
    expect(fetchThumbnail.mock.calls[5][0]).toBe(fetchThumbnail.mock.calls[0][0])
    expect(fetchThumbnail.mock.calls[5][1]?.signal?.aborted).toBe(false)
    expect(tiles[0].querySelector('img')?.getAttribute('src')).toMatch(/^blob:/)
  })

  it('honors an HTTP-date Retry-After and shows the placeholder after three retries', async () => {
    const reveal = mockIntersections()
    const fetchThumbnail = vi.fn<typeof fetch>().mockImplementation(async () => rateLimited())
    vi.stubGlobal('fetch', fetchThumbnail)
    trades = [trade('trade-1', ['first'])]
    render(<ScreenshotsGallery />)
    const tile = await screen.findByRole('button', { name: /Open screenshot of MNQ/ })

    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-08T14:30:00Z'))
    fetchThumbnail.mockResolvedValueOnce(rateLimited(new Date(Date.now() + 3000).toUTCString()))
    await act(async () => reveal[0](true))
    await act(() => vi.advanceTimersByTimeAsync(2999))
    expect(fetchThumbnail).toHaveBeenCalledTimes(1)
    await act(() => vi.advanceTimersByTimeAsync(6001))
    expect(fetchThumbnail).toHaveBeenCalledTimes(4)
    expect(tile.querySelector('img')).toBeNull()
    expect(tile.querySelector('svg.lucide-image')).toBeTruthy()
    await act(() => vi.advanceTimersByTimeAsync(8000))
    expect(fetchThumbnail).toHaveBeenCalledTimes(4)
  })
})
