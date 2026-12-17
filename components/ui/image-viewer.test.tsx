// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/locales/en'
import { ImageViewer, type ImageViewerProps } from './image-viewer'

vi.mock('@/locales/client', () => ({
  useCurrentLocale: () => 'en',
  useI18n: () => (key: keyof typeof en, values: Record<string, string | number> = {}) =>
    String(en[key]).replace(/\{(\w+)\}/g, (match, name) => String(values[name] ?? match)),
}))

const items = [
  { src: '/a.png', alt: 'Chart A' },
  { src: '/b.png', alt: 'Chart B' },
  { src: '/c.png', alt: 'Chart C' },
]

async function setup(overrides: Partial<ImageViewerProps> = {}) {
  const onIndexChange = vi.fn()
  const onClose = vi.fn()
  render(
    <ImageViewer
      open
      items={items}
      index={0}
      onIndexChange={onIndexChange}
      onClose={onClose}
      title="MNQ"
      footer={<p>Footer details</p>}
      {...overrides}
    />
  )
  const dialog = screen.getByRole('dialog')
  const image = screen.getByRole('img', { name: items[overrides.index ?? 0].alt })
  const surface = image.parentElement!.parentElement!
  fireEvent.load(image)
  await finishDecoding()
  return { onIndexChange, onClose, dialog, image, surface }
}

function swipe(surface: Element, from: number, to: number, pointerType = 'touch') {
  fireEvent.pointerDown(surface, { pointerId: 1, pointerType, clientX: from, clientY: 300, button: 0 })
  fireEvent.pointerMove(surface, { pointerId: 1, pointerType, clientX: (from + to) / 2, clientY: 302 })
  fireEvent.pointerMove(surface, { pointerId: 1, pointerType, clientX: to, clientY: 304 })
  fireEvent.pointerUp(surface, { pointerId: 1, pointerType, clientX: to, clientY: 304 })
}

const originalDecode = HTMLImageElement.prototype.decode

beforeEach(() => {
  // Resolve decodes on demand so tests can observe the state before decoding finishes.
  HTMLImageElement.prototype.decode = vi.fn(() => Promise.resolve())
})

async function finishDecoding() {
  await act(async () => {})
}

afterEach(() => {
  cleanup()
  HTMLImageElement.prototype.decode = originalDecode
})

describe('ImageViewer', () => {
  it('renders nothing while closed or when the index is out of range', async () => {
    const { rerender } = render(
      <ImageViewer open={false} items={items} index={0} onIndexChange={vi.fn()} onClose={vi.fn()} title="MNQ" />
    )
    expect(screen.queryByRole('dialog')).toBeNull()
    rerender(
      <ImageViewer open items={items} index={7} onIndexChange={vi.fn()} onClose={vi.fn()} title="MNQ" />
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('is a fullscreen dialog whose controls are outside the image stage', async () => {
    const { dialog, surface } = await setup()
    expect(dialog.className).toContain('h-dvh')
    expect(dialog.className).toContain('inset-x-0')
    expect(surface.className).toContain('touch-none')
    // Neither the browse arrows nor the zoom buttons overlay the image.
    for (const name of ['Previous image', 'Next image', 'Zoom in', 'Zoom out', 'Close']) {
      expect(surface.contains(screen.getByRole('button', { name }))).toBe(false)
    }
    expect(screen.getByText('Image 1 of 3')).toBeTruthy()
    expect(screen.getByText('Footer details')).toBeTruthy()
  })

  it('browses with the toolbar buttons and wraps around', async () => {
    const { onIndexChange } = await setup()
    fireEvent.click(screen.getByRole('button', { name: 'Next image' }))
    expect(onIndexChange).toHaveBeenLastCalledWith(1)
    fireEvent.click(screen.getByRole('button', { name: 'Previous image' }))
    expect(onIndexChange).toHaveBeenLastCalledWith(2)
  })

  it('browses with the arrow keys', async () => {
    const { dialog, onIndexChange } = await setup({ index: 1 })
    fireEvent.keyDown(dialog, { key: 'ArrowRight' })
    expect(onIndexChange).toHaveBeenLastCalledWith(2)
    fireEvent.keyDown(dialog, { key: 'ArrowLeft' })
    expect(onIndexChange).toHaveBeenLastCalledWith(0)
  })

  it('closes with Escape and the close button', async () => {
    const { dialog, onClose } = await setup()
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('swipes left for the next image and right for the previous one on touch', async () => {
    const { surface, onIndexChange } = await setup()
    swipe(surface, 300, 120)
    expect(onIndexChange).toHaveBeenLastCalledWith(1)
    swipe(surface, 100, 300)
    expect(onIndexChange).toHaveBeenLastCalledWith(2)
  })

  it('preloads only the two neighbours at low priority and reuses them after a swipe', async () => {
    const gallery = [...items, { src: '/d.png', alt: 'Chart D' }]
    const props = { open: true, items: gallery, onIndexChange: vi.fn(), onClose: vi.fn(), title: 'MNQ' }
    const { rerender } = render(<ImageViewer {...props} index={0} />)
    const surface = screen.getByRole('img').parentElement!.parentElement!
    const slides = () => Array.from(surface.querySelectorAll('img'))
    const [previous, current, next] = slides()
    expect(slides().map(image => image.getAttribute('src'))).toEqual(['/d.png', '/a.png', '/b.png'])
    for (const image of [previous, next]) {
      expect(image.getAttribute('loading')).toBe('eager')
      expect(image.getAttribute('fetchpriority')).toBe('low')
    }
    swipe(surface, 300, 100)
    rerender(<ImageViewer {...props} index={1} />)
    expect(slides()[0]).toBe(current)
    expect(slides()[1]).toBe(next)
    expect(next.getAttribute('fetchpriority')).toBe('high')
    expect(slides()[2].getAttribute('src')).toBe('/c.png')
  })

  it('keeps the neighbour thumbnail visible until the original has decoded', async () => {
    const { surface } = await setup({ items: items.map(item => ({ ...item, previewSrc: item.src + '.thumb' })) })
    const incoming = surface.querySelector<HTMLImageElement>('img[src="/b.png"]')!
    let finish!: () => void
    const decoded = new Promise<void>(resolve => { finish = resolve })
    incoming.decode = vi.fn(() => decoded)
    fireEvent.load(incoming)
    await finishDecoding()
    expect(incoming.decode).toHaveBeenCalledOnce()
    expect(surface.querySelector('img[src="/b.png.thumb"]')).toBeTruthy()
    await act(async () => { finish() })
    expect(surface.querySelector('img[src="/b.png.thumb"]')).toBeNull()
    expect(incoming.classList.contains('opacity-0')).toBe(false)
  })

  it('moves both neighbours with the finger and snaps back on cancellation', async () => {
    const { surface, image, onIndexChange } = await setup()
    const previous = surface.querySelector('img[src="/c.png"]')!.parentElement!
    const next = surface.querySelector('img[src="/b.png"]')!.parentElement!
    const pointer = { pointerId: 1, pointerType: 'touch', clientY: 100 }
    fireEvent.pointerDown(surface, { ...pointer, clientX: 200 })
    fireEvent.pointerMove(surface, { ...pointer, clientX: 80 })
    expect(next.style.transform).toContain('100% + -108px')
    expect(image.parentElement!.style.transform).toContain('0% + -120px')
    expect(screen.getAllByRole('img')).toHaveLength(1)
    fireEvent.pointerMove(surface, { ...pointer, clientX: 280 })
    expect(previous.style.transform).toContain('-100% + 68px')
    fireEvent.pointerCancel(surface, pointer)
    expect(image.parentElement!.style.transform).toContain('0% + 0px')
    expect(onIndexChange).not.toHaveBeenCalled()
  })

  it.each([[-1, 0], [1, 2]])('keeps the incoming slide mounted for direction %i', async (direction, slot) => {
    const props = { open: true, items: items.slice(0, 2), onIndexChange: vi.fn(), onClose: vi.fn(), title: 'MNQ' }
    const { rerender } = render(<ImageViewer {...props} index={0} />)
    const surface = screen.getByRole('img').parentElement!.parentElement!
    const incoming = surface.querySelectorAll('img')[slot]
    Object.defineProperties(incoming, { complete: { value: true }, naturalWidth: { value: 800 } })
    swipe(surface, 200, 200 - direction * 150)
    expect(props.onIndexChange).toHaveBeenCalledWith(1)
    rerender(<ImageViewer {...props} index={1} />)
    await finishDecoding()
    expect(screen.getByRole('img', { name: 'Chart B' })).toBe(incoming)
    expect(incoming.classList.contains('opacity-0')).toBe(false)
    expect(incoming.parentElement!.style.transform).toContain('0% + 0px')
  })

  it('does not browse on a short drag or a mouse drag', async () => {
    const { surface, onIndexChange } = await setup()
    swipe(surface, 200, 190)
    swipe(surface, 300, 100, 'mouse')
    expect(onIndexChange).not.toHaveBeenCalled()
  })

  it('reloads the image element when browsing to an entry that shares its URL', async () => {
    const shared = [
      { src: '/same.png', alt: 'First' },
      { src: '/same.png', alt: 'Second' },
    ]
    const props = { open: true, items: shared, onIndexChange: vi.fn(), onClose: vi.fn(), title: 'MNQ' }
    const { rerender } = render(<ImageViewer {...props} index={0} />)
    const first = screen.getByRole('img', { name: 'First' })
    fireEvent.load(first)
    await finishDecoding()
    expect(first.classList.contains('opacity-0')).toBe(false)

    rerender(<ImageViewer {...props} index={1} />)
    const second = screen.getByRole('img', { name: 'Second' })
    expect(second).not.toBe(first)
    expect(second.classList.contains('opacity-0')).toBe(true)
    fireEvent.load(second)
    await finishDecoding()
    expect(second.classList.contains('opacity-0')).toBe(false)
  })

  it('does not offer browsing for a single image', async () => {
    const { surface, onIndexChange } = await setup({ items: [items[0]] })
    expect(screen.queryByRole('button', { name: 'Next image' })).toBeNull()
    swipe(surface, 300, 100)
    expect(onIndexChange).not.toHaveBeenCalled()
  })

  it('shows a retry action when the image fails to load', async () => {
    const { image } = await setup()
    fireEvent.error(image)
    expect(screen.getByText("Couldn't load the image.")).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(screen.getByRole('img', { name: 'Chart A' })).toBeTruthy()
  })

  it('hides the chrome when a touch tap is not followed by a second tap', async () => {
    vi.useFakeTimers()
    try {
      const { surface } = await setup()
      const header = screen.getByRole('heading', { name: 'MNQ' }).closest('header')!
      fireEvent.pointerDown(surface, { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100, button: 0 })
      fireEvent.pointerUp(surface, { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100 })
      act(() => {
        vi.advanceTimersByTime(400)
      })
      expect(header.className).toContain('hidden')
    } finally {
      vi.useRealTimers()
    }
  })

  it('applies footerClassName and resets footer scroll when changing images', async () => {
    const props = {
      open: true,
      items,
      onIndexChange: vi.fn(),
      onClose: vi.fn(),
      title: 'MNQ',
      footer: <p>Footer details</p>,
      footerClassName: 'h-24 overflow-hidden',
    }
    const { rerender } = render(<ImageViewer {...props} index={0} />)
    const footer = screen.getByText('Footer details').parentElement!
    expect(footer.className).toContain('h-24')
    expect(footer.className).toContain('overflow-hidden')
    footer.scrollTop = 40
    rerender(<ImageViewer {...props} index={1} />)
    expect(footer.scrollTop).toBe(0)
  })

  it('toggles zoom on a normal desktop double click and a touch double tap with a slower second press', async () => {
    vi.useFakeTimers()
    try {
      const { surface, image } = await setup()
      Object.defineProperties(surface, {
        clientWidth: { value: 800, configurable: true },
        clientHeight: { value: 600, configurable: true },
      })
      Object.defineProperties(image, {
        offsetWidth: { value: 800, configurable: true },
        offsetHeight: { value: 450, configurable: true },
      })

      // Desktop mouse double-click with a 400ms gap between clicks and 90ms press durations.
      fireEvent.pointerDown(surface, { pointerId: 1, pointerType: 'mouse', clientX: 200, clientY: 200, button: 0 })
      vi.advanceTimersByTime(90)
      fireEvent.pointerUp(surface, { pointerId: 1, pointerType: 'mouse', clientX: 200, clientY: 200, button: 0 })
      vi.advanceTimersByTime(400)
      fireEvent.pointerDown(surface, { pointerId: 1, pointerType: 'mouse', clientX: 200, clientY: 200, button: 0 })
      vi.advanceTimersByTime(90)
      fireEvent.pointerUp(surface, { pointerId: 1, pointerType: 'mouse', clientX: 200, clientY: 200, button: 0 })
      expect(screen.getByRole('button', { name: 'Reset zoom' }).textContent).toBe('250%')

      // Touch double-tap where the second tap starts 250ms after release and is held 150ms (400ms up-to-up).
      fireEvent.pointerDown(surface, { pointerId: 2, pointerType: 'touch', clientX: 200, clientY: 200, button: 0 })
      vi.advanceTimersByTime(80)
      fireEvent.pointerUp(surface, { pointerId: 2, pointerType: 'touch', clientX: 200, clientY: 200, button: 0 })
      vi.advanceTimersByTime(250)
      fireEvent.pointerDown(surface, { pointerId: 3, pointerType: 'touch', clientX: 200, clientY: 200, button: 0 })
      vi.advanceTimersByTime(150)
      fireEvent.pointerUp(surface, { pointerId: 3, pointerType: 'touch', clientX: 200, clientY: 200, button: 0 })
      expect(screen.getByRole('button', { name: 'Reset zoom' }).textContent).toBe('100%')

      // Two mouse clicks spaced beyond the 500ms double-click window do not zoom.
      fireEvent.pointerDown(surface, { pointerId: 1, pointerType: 'mouse', clientX: 200, clientY: 200, button: 0 })
      vi.advanceTimersByTime(60)
      fireEvent.pointerUp(surface, { pointerId: 1, pointerType: 'mouse', clientX: 200, clientY: 200, button: 0 })
      vi.advanceTimersByTime(600)
      fireEvent.pointerDown(surface, { pointerId: 1, pointerType: 'mouse', clientX: 200, clientY: 200, button: 0 })
      vi.advanceTimersByTime(60)
      fireEvent.pointerUp(surface, { pointerId: 1, pointerType: 'mouse', clientX: 200, clientY: 200, button: 0 })
      expect(screen.getByRole('button', { name: 'Reset zoom' }).textContent).toBe('100%')
    } finally {
      vi.useRealTimers()
    }
  })

  it('mounts a fresh fitted slide wrapper when browsing away from a zoomed image', async () => {
    const props = { open: true, items, onIndexChange: vi.fn(), onClose: vi.fn(), title: 'MNQ' }
    const { rerender } = render(<ImageViewer {...props} index={0} />)
    const first = screen.getByRole('img', { name: 'Chart A' })
    const surface = first.parentElement!.parentElement!
    fireEvent.load(first)
    await finishDecoding()
    Object.defineProperties(surface, {
      clientWidth: { value: 800, configurable: true },
      clientHeight: { value: 600, configurable: true },
    })
    Object.defineProperties(first, {
      offsetWidth: { value: 800, configurable: true },
      offsetHeight: { value: 450, configurable: true },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    const zoomedWrapper = first.parentElement!
    expect(zoomedWrapper.style.transform).toContain('scale(1.5)')

    rerender(<ImageViewer {...props} index={1} />)
    const secondWrapper = screen.getByRole('img', { name: 'Chart B' }).parentElement!
    expect(secondWrapper).not.toBe(zoomedWrapper)
    expect(secondWrapper.style.transform).toContain('scale(1)')
  })

  function measurable(surface: Element, image: Element) {
    Object.defineProperties(surface, {
      clientWidth: { value: 800, configurable: true },
      clientHeight: { value: 600, configurable: true },
    })
    Object.defineProperties(image, {
      offsetWidth: { value: 800, configurable: true },
      offsetHeight: { value: 450, configurable: true },
    })
  }

  function tap(surface: Element, pointerType: string, x = 200) {
    fireEvent.pointerDown(surface, { pointerId: 1, pointerType, clientX: x, clientY: 200, button: 0 })
    fireEvent.pointerUp(surface, { pointerId: 1, pointerType, clientX: x, clientY: 200, button: 0 })
  }

  it('recentres the swipe track when a second finger interrupts a swipe while loading', async () => {
    const props = { open: true, items, onIndexChange: vi.fn(), onClose: vi.fn(), title: 'MNQ' }
    render(<ImageViewer {...props} index={0} />)
    // Do not load the current image: it is still loading.
    const surface = document.querySelector('img[src="/a.png"]')!.parentElement!.parentElement!
    const current = surface.querySelector('img[src="/a.png"]')!.parentElement!
    const pointer = { pointerType: 'touch', clientY: 100 }
    fireEvent.pointerDown(surface, { ...pointer, pointerId: 1, clientX: 200 })
    fireEvent.pointerMove(surface, { ...pointer, pointerId: 1, clientX: 120 })
    expect(current.style.transform).toContain('0% + -80px')
    fireEvent.pointerDown(surface, { ...pointer, pointerId: 2, clientX: 300 })
    fireEvent.pointerUp(surface, { ...pointer, pointerId: 2, clientX: 300 })
    fireEvent.pointerUp(surface, { ...pointer, pointerId: 1, clientX: 120 })
    expect(current.style.transform).toContain('0% + 0px')
    expect(props.onIndexChange).not.toHaveBeenCalled()
  })

  it('does not pair taps separated by a short swipe into a double tap', async () => {
    const { surface, image } = await setup()
    measurable(surface, image)
    const pointer = { pointerId: 1, pointerType: 'touch', clientY: 200 }
    tap(surface, 'touch')
    fireEvent.pointerDown(surface, { ...pointer, clientX: 200 })
    fireEvent.pointerMove(surface, { ...pointer, clientX: 185 })
    fireEvent.pointerMove(surface, { ...pointer, clientX: 180 })
    fireEvent.pointerUp(surface, { ...pointer, clientX: 180 })
    tap(surface, 'touch')
    expect(screen.getByRole('button', { name: 'Reset zoom' }).textContent).toBe('100%')
  })

  it('keeps a small wheel zoom after a single click', async () => {
    const { surface, image } = await setup()
    measurable(surface, image)
    fireEvent.wheel(surface, { deltaY: -20 })
    const zoom = screen.getByRole('button', { name: 'Reset zoom' }).textContent!
    expect(zoom).not.toBe('100%')
    tap(surface, 'mouse')
    expect(screen.getByRole('button', { name: 'Reset zoom' }).textContent).toBe(zoom)
  })

  it('keeps the thumbnail until a promoted neighbour finishes decoding', async () => {
    const props = {
      open: true,
      items: items.map(item => ({ ...item, previewSrc: item.src + '.thumb' })),
      onIndexChange: vi.fn(),
      onClose: vi.fn(),
      title: 'MNQ',
    }
    const { rerender } = render(<ImageViewer {...props} index={0} />)
    const first = screen.getByRole('img', { name: 'Chart A' })
    fireEvent.load(first)
    await finishDecoding()
    const surface = first.parentElement!.parentElement!
    const incoming = surface.querySelector<HTMLImageElement>('img[src="/b.png"]')!
    let finish!: () => void
    const decoded = new Promise<void>(resolve => { finish = resolve })
    incoming.decode = vi.fn(() => decoded)
    fireEvent.load(incoming)
    await finishDecoding()
    Object.defineProperties(incoming, { complete: { value: true }, naturalWidth: { value: 800 } })

    swipe(surface, 300, 100)
    rerender(<ImageViewer {...props} index={1} />)
    expect(screen.getByRole('img', { name: 'Chart B' })).toBe(incoming)
    expect(surface.querySelector('img[src="/b.png.thumb"]')).toBeTruthy()
    expect(incoming.classList.contains('opacity-0')).toBe(true)

    await act(async () => { finish() })
    expect(surface.querySelector('img[src="/b.png.thumb"]')).toBeNull()
    expect(incoming.classList.contains('opacity-0')).toBe(false)
  })

  it('shows the retry action when a neighbour that failed offscreen becomes current', async () => {
    const props = { open: true, items, onIndexChange: vi.fn(), onClose: vi.fn(), title: 'MNQ' }
    const { rerender } = render(<ImageViewer {...props} index={0} />)
    const first = screen.getByRole('img', { name: 'Chart A' })
    fireEvent.load(first)
    await finishDecoding()
    const surface = first.parentElement!.parentElement!
    const incoming = surface.querySelector<HTMLImageElement>('img[src="/b.png"]')!
    fireEvent.error(incoming)
    Object.defineProperties(incoming, { complete: { value: true }, naturalWidth: { value: 0 } })
    swipe(surface, 300, 100)
    rerender(<ImageViewer {...props} index={1} />)
    // The promoted slide retries once in the foreground before offering Retry.
    const retried = screen.getByRole('img', { name: 'Chart B' })
    expect(retried).not.toBe(incoming)
    expect(screen.queryByText("Couldn't load the image.")).toBeNull()
    fireEvent.error(retried)
    expect(screen.getByText("Couldn't load the image.")).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    const manual = screen.getByRole('img', { name: 'Chart B' })
    fireEvent.error(manual)
    expect(screen.getByText("Couldn't load the image.")).toBeTruthy()
  })

  it('shows a neighbour that failed offscreen once its foreground retry loads', async () => {
    const props = { open: true, items, onIndexChange: vi.fn(), onClose: vi.fn(), title: 'MNQ' }
    const { rerender } = render(<ImageViewer {...props} index={0} />)
    const first = screen.getByRole('img', { name: 'Chart A' })
    fireEvent.load(first)
    await finishDecoding()
    const surface = first.parentElement!.parentElement!
    const incoming = surface.querySelector<HTMLImageElement>('img[src="/b.png"]')!
    fireEvent.error(incoming)
    swipe(surface, 300, 100)
    rerender(<ImageViewer {...props} index={1} />)
    const retried = screen.getByRole('img', { name: 'Chart B' })
    fireEvent.load(retried)
    await finishDecoding()
    expect(retried.classList.contains('opacity-0')).toBe(false)
    expect(screen.queryByText("Couldn't load the image.")).toBeNull()
  })

  it('ignores a stale neighbour decode after browsing on to a failed image', async () => {
    const props = { open: true, items, onIndexChange: vi.fn(), onClose: vi.fn(), title: 'MNQ' }
    const { rerender } = render(<ImageViewer {...props} index={0} />)
    const first = screen.getByRole('img', { name: 'Chart A' })
    fireEvent.load(first)
    await finishDecoding()
    const surface = first.parentElement!.parentElement!
    const b = surface.querySelector<HTMLImageElement>('img[src="/b.png"]')!
    let finish!: () => void
    const decoded = new Promise<void>(resolve => { finish = resolve })
    b.decode = vi.fn(() => decoded)
    fireEvent.load(b)
    await finishDecoding()

    swipe(surface, 300, 100)
    rerender(<ImageViewer {...props} index={1} />)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' })
    rerender(<ImageViewer {...props} index={2} />)
    fireEvent.error(screen.getByRole('img', { name: 'Chart C' }))
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()

    await act(async () => { finish() })
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  })

  it('pans from the zoom reached by the wheel while the mouse button is held', async () => {
    const { surface, image } = await setup()
    measurable(surface, image)
    const pointer = { pointerId: 1, pointerType: 'mouse', clientY: 300, button: 0 }
    fireEvent.pointerDown(surface, { ...pointer, clientX: 400 })
    fireEvent.wheel(surface, { deltaY: -20, clientX: 400, clientY: 300 })
    const zoomed = image.parentElement!.style.transform
    expect(zoomed).not.toContain('scale(1)')
    fireEvent.pointerMove(surface, { ...pointer, clientX: 380 })
    const scale = (value: string) => value.match(/scale\(([^)]+)\)/)![1]
    expect(scale(image.parentElement!.style.transform)).toBe(scale(zoomed))
  })

  it('shows the current thumbnail once while the current image loads, even with a placeholder', async () => {
    const props = {
      open: true,
      items: items.map(item => ({ ...item, previewSrc: item.src + '.thumb' })),
      onIndexChange: vi.fn(),
      onClose: vi.fn(),
      title: 'MNQ',
      renderPlaceholder: ({ status }: { status: string }) =>
        status === "loading" ? <span data-testid="placeholder" /> : null,
    }
    render(<ImageViewer {...props} index={0} />)
    const current = document.querySelector('img[src="/a.png"]')!.parentElement!
    expect(current.querySelectorAll('img[src="/a.png.thumb"]')).toHaveLength(1)
    expect(screen.queryByTestId("placeholder")).toBeNull()
  })

  it('returns to the fitted size when a pinch in and back out ends where it started', async () => {
    const { surface, image } = await setup()
    measurable(surface, image)
    const zoom = () => screen.getByRole('button', { name: 'Reset zoom' }).textContent
    const finger = (id: number, x: number) => ({ pointerId: id, pointerType: 'touch', clientX: x, clientY: 300, button: 0 })
    fireEvent.pointerDown(surface, finger(1, 340))
    fireEvent.pointerDown(surface, finger(2, 460))
    fireEvent.pointerMove(surface, finger(1, 370))
    fireEvent.pointerMove(surface, finger(2, 430))
    fireEvent.pointerMove(surface, finger(1, 340))
    fireEvent.pointerMove(surface, finger(2, 460))
    expect(zoom()).toBe('100%')
    fireEvent.pointerMove(surface, finger(1, 280))
    fireEvent.pointerMove(surface, finger(2, 520))
    expect(zoom()).toBe('200%')
  })

  it('keeps the current preview until the loaded image has decoded', async () => {
    let finish!: () => void
    HTMLImageElement.prototype.decode = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
    const props = {
      open: true,
      items: items.map(item => ({ ...item, previewSrc: item.src + '.thumb' })),
      onIndexChange: vi.fn(),
      onClose: vi.fn(),
      title: 'MNQ',
    }
    render(<ImageViewer {...props} index={0} />)
    const image = document.querySelector<HTMLImageElement>('img[src="/a.png"]')!
    const slide = image.parentElement!
    fireEvent.load(image)
    expect(slide.querySelector('img[src="/a.png.thumb"]')).toBeTruthy()
    expect(image.classList.contains('opacity-0')).toBe(true)
    await act(async () => { finish() })
    expect(slide.querySelector('img[src="/a.png.thumb"]')).toBeNull()
    expect(image.classList.contains('opacity-0')).toBe(false)
  })
})
