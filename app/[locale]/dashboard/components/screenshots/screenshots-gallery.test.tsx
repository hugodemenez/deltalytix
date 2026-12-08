// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TradeScreenshotTrade } from '@/lib/trade-screenshots'
import { DEFAULT_BREAKEVEN_RANGE } from '@/types/breakeven'
import en from '@/locales/en'
import { ScreenshotsGallery } from './screenshots-gallery'

let trades: TradeScreenshotTrade[]
const user = { timezone: 'America/New_York', accounts: [] }
const breakeven = { range: DEFAULT_BREAKEVEN_RANGE }

vi.mock('@/context/data-provider', () => ({
  useData: () => ({ formattedTrades: trades, isLoading: false, isSharedView: false }),
}))
vi.mock('@/server/trade-screenshots', () => ({
  getTradeScreenshotsAction: async () => ({ trades }),
}))
vi.mock('@/store/trades-store', () => ({
  useTradesStore: (select: (state: { trades: TradeScreenshotTrade[] }) => unknown) => select({ trades }),
}))
vi.mock('@/store/user-store', () => ({
  useUserStore: (select: (state: typeof user) => unknown) => select(user),
}))
vi.mock('@/store/widgets/breakeven-store', () => ({
  useBreakevenStore: (select: (state: typeof breakeven) => unknown) => select(breakeven),
}))
vi.mock('@/locales/client', () => ({
  useCurrentLocale: () => 'en',
  useI18n: () => (key: keyof typeof en, values: Record<string, string> = {}) =>
    String(en[key]).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match),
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

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Screenshots gallery widget', () => {
  it('mounts a page of tiles and waits for intersection before attaching thumbnail sources', async () => {
    const reveal: Array<() => void> = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private intersect: IntersectionObserverCallback) {}
      observe() {
        reveal.push(() => this.intersect(
          [{ intersectionRatio: 1 } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        ))
      }
      disconnect() {}
    })
    trades = Array.from({ length: 205 }, (_, i) => trade(`trade-${i}`, [`image-${i}`]))

    render(<ScreenshotsGallery />)
    const region = screen.getByRole('region', { name: 'Screenshots' })
    const gallery = within(region)
    await gallery.findByText('Page 1 of 9')
    expect(gallery.getAllByRole('listitem')).toHaveLength(24)
    expect(gallery.getAllByText('Dec 8, 2026, 9:30 AM')).toHaveLength(24)
    expect(gallery.getAllByText('2m 5s')).toHaveLength(24)
    expect(region.querySelectorAll('img')).toHaveLength(0)
    act(() => reveal[0]())
    const thumbnails = region.querySelectorAll('img')
    expect(thumbnails).toHaveLength(1)
    expect(thumbnails[0].getAttribute('srcset')).toMatch(/&w=320 320w, .*&w=640 640w/)
  })

  it('keeps a surviving grouped image open and focuses the scroller when the gallery empties', async () => {
    trades = [trade('trade-1', ['first', 'selected'], 'group-1')]
    const { rerender } = render(<ScreenshotsGallery />)
    const tiles = await screen.findAllByRole('button', { name: /Open screenshot of MNQ/ })
    fireEvent.click(tiles[1])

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
    const [, opener] = await screen.findAllByRole('button', { name: /Open screenshot of MNQ/ })
    fireEvent.click(opener)

    trades = [trade('trade-1', ['selected', 'replacement'], 'group-1')]
    rerender(<ScreenshotsGallery />)
    await waitFor(() => expect(opener.isConnected).toBe(false))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))

    const [remountedOpener] = await screen.findAllByRole('button', { name: /Open screenshot of MNQ/ })
    await waitFor(() => expect(document.activeElement).toBe(remountedOpener))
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

  it('retries a failed inline thumbnail once after a delay and keeps the existing fallback', async () => {
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private intersect: IntersectionObserverCallback) {}
      observe() {
        this.intersect(
          [{ intersectionRatio: 1 } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        )
      }
      disconnect() {}
    })
    trades = [trade('trade-1', ['first', 'second'])]
    render(<ScreenshotsGallery />)
    const tiles = await screen.findAllByRole('button', { name: /Open screenshot of MNQ/ })
    const initial = tiles.map((tile) => tile.querySelector('img')!)
    expect(initial[0].getAttribute('srcset')).not.toContain('retry')

    vi.useFakeTimers()
    initial.forEach((image) => fireEvent.error(image))
    act(() => vi.advanceTimersByTime(999))
    expect(tiles[0].querySelector('img')).toBe(initial[0])

    act(() => vi.advanceTimersByTime(251))
    const retried = tiles.map((tile) => tile.querySelector('img')!)
    expect(retried[0]).not.toBe(initial[0])
    expect(retried[0].getAttribute('srcset')).toMatch(/retry=1&w=320 320w, .*retry=1&w=640 640w/)

    fireEvent.load(retried[0])
    fireEvent.error(retried[1])
    act(() => vi.advanceTimersByTime(1500))
    expect(tiles[0].querySelector('img')).toBe(retried[0])
    expect(tiles[1].querySelector('img')).toBeNull()
    expect(tiles[1].querySelector('svg.lucide-image')).toBeTruthy()
  })
})
