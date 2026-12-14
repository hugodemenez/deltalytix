'use client'

import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import {
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/locales/client'
import { cn } from '@/lib/utils'
import {
  DOUBLE_CLICK_WINDOW_MS,
  DOUBLE_TAP_WINDOW_MS,
  IDENTITY_TRANSFORM,
  MAX_SCALE,
  MIN_SCALE,
  SNAP_BACK_SCALE,
  clampTransform,
  isDoubleTap,
  isTap,
  pinchTransform,
  resolveSwipe,
  rubberBand,
  toggleZoom,
  wheelScaleFactor,
  zoomAround,
  type PinchStart,
  type Point,
  type Size,
  type ViewTransform,
} from '@/lib/image-viewer-gestures'

export type ImageViewerItem = {
  src: string
  previewSrc?: string
  alt: string
}

export type ImageViewerStatus = 'loading' | 'ready' | 'error'

export type ImageViewerLabels = {
  close: string
  previous: string
  next: string
  zoomIn: string
  zoomOut: string
  resetZoom: string
  loadError: string
  retry: string
}

export interface ImageViewerProps {
  open: boolean
  items: ImageViewerItem[]
  /** Index of the shown item in `items`. */
  index: number
  onIndexChange: (index: number) => void
  onClose: () => void
  /** Accessible dialog title, rendered in the top bar. */
  title: ReactNode
  /** Extra header content next to the title (badges, P&L...). */
  headerExtras?: ReactNode
  /** Accessible description, also shown as the image counter. */
  description?: string
  /** Content under the toolbar (details, thumbnails...). Hidden with the chrome. */
  footer?: ReactNode
  /** Extra classes for the footer container (e.g. fixed height to avoid shifts). */
  footerClassName?: string
  labels?: Partial<ImageViewerLabels>
  /** Rendered under the image while it loads or when it fails. */
  renderPlaceholder?: (context: {
    status: Exclude<ImageViewerStatus, 'ready'>
    alt: string
    /** The item's previewSrc, when that preview failed to load. */
    failedPreviewSrc?: string
  }) => ReactNode
  onCloseAutoFocus?: (event: Event) => void
}

const BUTTON_STEP = 1.5
const MOVE_THRESHOLD = 8
const SLIDE_GAP = 12

function supportsDecode(image: HTMLImageElement): boolean {
  return typeof image.decode === 'function'
}

/** Midpoint of two pointers, relative to the centre of the stage. */
function centerOf(surface: HTMLElement | null, a: Point, b: Point): Point {
  const rect = surface?.getBoundingClientRect()
  if (!rect) return { x: 0, y: 0 }
  return {
    x: (a.x + b.x) / 2 - (rect.left + rect.width / 2),
    y: (a.y + b.y) / 2 - (rect.top + rect.height / 2),
  }
}

/** Size of the picture drawn inside a stage-sized object-contain image. */
function fittedSize(image: HTMLImageElement): Size {
  const box = { width: image.offsetWidth, height: image.offsetHeight }
  const { naturalWidth, naturalHeight } = image
  if (!naturalWidth || !naturalHeight || !box.width || !box.height) return box
  const fit = Math.min(box.width / naturalWidth, box.height / naturalHeight)
  return { width: naturalWidth * fit, height: naturalHeight * fit }
}

type Gesture = {
  kind: 'pending' | 'pan' | 'swipe' | 'pinch' | 'none'
  start: Point
  startTime: number
  startTransform: ViewTransform
  pointerType: string
  /** True once a second finger touched, so the release is never a tap. */
  multiTouch: boolean
  pinch?: PinchStart
  /** Last pointer position while panning, for incremental pan deltas. */
  last?: Point
}

/**
 * Fullscreen image viewer shared by the screenshots lightbox and the trade
 * table image gallery.
 *
 * - Edge-to-edge on every viewport (`100dvh`, safe-area aware); the image is
 *   never covered by arrows. Browsing and zoom controls live in a toolbar
 *   below the image.
 * - Touch: swipe to browse (unzoomed), pinch to zoom, double tap to toggle
 *   2.5×, drag to pan when zoomed, single tap hides / shows the chrome.
 * - Desktop: arrow keys, `+` / `-` / `0`, wheel zoom, double click, drag to pan.
 */
export function ImageViewer(props: ImageViewerProps) {
  const { open, items, index } = props
  if (!open || items[index] === undefined) return null
  return <ImageViewerDialog {...props} />
}

function ImageViewerDialog({
  items,
  index,
  onIndexChange,
  onClose,
  title,
  headerExtras,
  description,
  footer,
  footerClassName,
  labels: labelOverrides,
  renderPlaceholder,
  onCloseAutoFocus,
}: ImageViewerProps) {
  const t = useI18n()
  const labels: ImageViewerLabels = {
    close: t('imageViewer.close'),
    previous: t('imageViewer.previous'),
    next: t('imageViewer.next'),
    zoomIn: t('imageViewer.zoomIn'),
    zoomOut: t('imageViewer.zoomOut'),
    resetZoom: t('imageViewer.resetZoom'),
    loadError: t('imageViewer.loadError'),
    retry: t('imageViewer.retry'),
    ...labelOverrides,
  }
  const total = items.length
  const item = items[index]
  const multiple = total > 1

  const surfaceRef = useRef<HTMLDivElement | null>(null)
  // The dialog content mounts in a portal after the first render, so effects
  // that attach listeners must wait for the element itself.
  const [surfaceElement, setSurfaceElement] = useState<HTMLDivElement | null>(null)
  const setSurface = useCallback((node: HTMLDivElement | null) => {
    surfaceRef.current = node
    setSurfaceElement(node)
  }, [])
  const imageRef = useRef<HTMLImageElement>(null)
  const footerRef = useRef<HTMLDivElement>(null)
  const transformRef = useRef<ViewTransform>(IDENTITY_TRANSFORM)
  const statusRef = useRef<ImageViewerStatus>('loading')
  const pointers = useRef(new Map<number, Point>())
  const gesture = useRef<Gesture | null>(null)
  const lastTap = useRef<{ at: number; point: Point; pointerType: string } | null>(null)
  const tapTimer = useRef<number | undefined>(undefined)

  const [transform, setTransform] = useState<ViewTransform>(IDENTITY_TRANSFORM)
  const [dragX, setDragX] = useState(0)
  const [interacting, setInteracting] = useState(false)
  const [chromeVisible, setChromeVisible] = useState(true)
  const [status, setStatus] = useState<ImageViewerStatus>('loading')
  // Keep the incoming slide mounted across wraparound, even when both
  // neighbours show the same image in a two-item gallery.
  const [position, setPosition] = useState(0)
  const [swipeDirection, setSwipeDirection] = useState(0)
  const [jumpCut, setJumpCut] = useState(false)
  // Signed browse direction requested by the toolbar, keys or a swipe.
  const [browseDirection, setBrowseDirection] = useState(0)
  const [failedPreviews, setFailedPreviews] = useState<ReadonlySet<string>>(() => new Set())
  const onPreviewError = useCallback(
    (src: string) =>
      setFailedPreviews((failed) => (failed.has(src) ? failed : new Set(failed).add(src))),
    []
  )
  const attachImage = useCallback((image: HTMLImageElement | null) => {
    imageRef.current = image
    // A preloaded slide may have fired its load event while offscreen.
    // Images that can decode asynchronously are marked ready by their slide
    // once decoding finishes, so the preview stays until the picture can paint.
    if (image?.complete && (!image.naturalWidth || !supportsDecode(image))) {
      setStatus(image.naturalWidth ? 'ready' : 'error')
    }
  }, [])

  // Identify the shown image by position and URL: two entries may share a URL.
  const imageKey = index + ':' + item.src
  const [shownKey, setShownKey] = useState(imageKey)
  const [shownIndex, setShownIndex] = useState(index)

  // Reset zoom and let the incoming image ref pick up any completed preload.
  if (shownKey !== imageKey) {
    setShownKey(imageKey)
    // Move the track by the browse direction so the incoming neighbour stays
    // mounted, whether the change came from a swipe, a button, a key or a thumbnail.
    let shift = swipeDirection || browseDirection
    if (shift === 0 && total > 1 && shownIndex !== index) {
      if ((shownIndex + 1) % total === index) shift = 1
      else if ((shownIndex - 1 + total) % total === index) shift = -1
    }
    setShownIndex(index)
    setPosition(position + shift)
    setSwipeDirection(0)
    setBrowseDirection(0)
    // Browsing without a swipe jumps straight to the fitted slide (no zoom or slide animation).
    if (swipeDirection === 0) setJumpCut(true)
    else if (jumpCut) setJumpCut(false)
    setInteracting(false)
    setStatus('loading')
    setTransform(IDENTITY_TRANSFORM)
    setDragX(0)
  }

  const applyTransform = useCallback((next: ViewTransform, options?: { fromPinch?: boolean }) => {
    transformRef.current = next
    setTransform(next)
    // Rebase an active pinch on the new transform and finger positions, so a
    // keyboard, button or wheel zoom during the pinch is not undone.
    const pinchGesture = gesture.current
    if (
      !options?.fromPinch &&
      pinchGesture?.kind === 'pinch' &&
      pinchGesture.pinch &&
      pointers.current.size >= 2
    ) {
      const [a, b] = Array.from(pointers.current.values())
      pinchGesture.pinch = {
        transform: next,
        center: centerOf(surfaceRef.current, a, b),
        distance: Math.hypot(a.x - b.x, a.y - b.y),
      }
    }
    // Zooming (keys, buttons, wheel) while a finger swipes ends the swipe, so the
    // release cannot browse away and drop the new zoom.
    const active = gesture.current
    if (active?.kind === 'swipe' && next.scale > MIN_SCALE) {
      active.kind = 'pan'
      active.startTransform = next
      const pointer = Array.from(pointers.current.values())[0]
      if (pointer) active.last = pointer
      setDragX(0)
    }
  }, [])

  useEffect(() => {
    statusRef.current = status
  }, [status])
  useEffect(() => {
    transformRef.current = transform
  }, [transform])
  useEffect(() => {
    return () => window.clearTimeout(tapTimer.current)
  }, [])
  // Re-enable transitions after a jump cut has painted.
  useEffect(() => {
    if (!jumpCut) return
    const frame = requestAnimationFrame(() => setJumpCut(false))
    return () => cancelAnimationFrame(frame)
  }, [jumpCut, imageKey])

  // Drop any in-flight gesture and tap history when the image changes, so a
  // finger that is still down cannot restore the previous image's zoom.
  useEffect(() => {
    pointers.current.clear()
    gesture.current = null
    lastTap.current = null
    window.clearTimeout(tapTimer.current)
    transformRef.current = IDENTITY_TRANSFORM
    if (footerRef.current) footerRef.current.scrollTop = 0
  }, [imageKey])

  const go = useCallback(
    (delta: number) => {
      if (total < 2) return
      // Remember the signed direction: with two items, previous and next land on the same index.
      setBrowseDirection(delta > 0 ? 1 : -1)
      onIndexChange((index + delta + total) % total)
    },
    [index, total, onIndexChange]
  )

  const measure = useCallback((): { container: Size; content: Size } | null => {
    const surface = surfaceRef.current
    const image = imageRef.current
    if (!surface || !image || statusRef.current !== 'ready') return null
    const container = { width: surface.clientWidth, height: surface.clientHeight }
    // The <img> fills the stage; the visible picture is its object-contain fit.
    const content = fittedSize(image)
    if (!container.width || !container.height || !content.width || !content.height) {
      // Layout is not measurable yet (e.g. before the first paint).
      return null
    }
    return { container, content }
  }, [])

  const relativeToCenter = useCallback((point: Point): Point => {
    const rect = surfaceRef.current?.getBoundingClientRect()
    if (!rect) return { x: 0, y: 0 }
    return {
      x: point.x - (rect.left + rect.width / 2),
      y: point.y - (rect.top + rect.height / 2),
    }
  }, [])

  const zoomBy = useCallback(
    (factor: number) => {
      const size = measure()
      if (!size) return
      const current = transformRef.current
      applyTransform(
        zoomAround(current, current.scale * factor, { x: 0, y: 0 }, size.container, size.content)
      )
    },
    [applyTransform, measure]
  )

  const resetZoom = useCallback(() => applyTransform(IDENTITY_TRANSFORM), [applyTransform])

  // Keep the pan inside the image when the stage resizes (rotation, chrome toggle).
  useEffect(() => {
    const surface = surfaceElement
    if (!surface || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const size = measure()
      if (!size) return
      const current = transformRef.current
      const clamped = clampTransform(current, size.container, size.content)
      if (
        clamped.scale !== current.scale ||
        clamped.x !== current.x ||
        clamped.y !== current.y
      ) {
        applyTransform(clamped)
      }
    })
    observer.observe(surface)
    return () => observer.disconnect()
  }, [applyTransform, measure, surfaceElement])

  // React registers wheel listeners as passive, so zoom needs a native one.
  useEffect(() => {
    const surface = surfaceElement
    if (!surface) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const size = measure()
      if (!size) return
      const current = transformRef.current
      applyTransform(
        zoomAround(
          current,
          current.scale * wheelScaleFactor(event.deltaY, event.deltaMode, event.ctrlKey),
          relativeToCenter({ x: event.clientX, y: event.clientY }),
          size.container,
          size.content
        )
      )
    }
    surface.addEventListener('wheel', onWheel, { passive: false })
    return () => surface.removeEventListener('wheel', onWheel)
  }, [applyTransform, measure, relativeToCenter, surfaceElement])

  const beginSingle = (point: Point, pointerType: string, multiTouch: boolean, at: number) => {
    gesture.current = {
      kind: multiTouch ? (transformRef.current.scale > MIN_SCALE ? 'pan' : 'none') : 'pending',
      start: point,
      startTime: at,
      startTransform: transformRef.current,
      pointerType,
      multiTouch,
    }
  }

  const beginPinch = (at: number) => {
    const [a, b] = Array.from(pointers.current.values())
    const current = gesture.current
    gesture.current = {
      kind: 'pinch',
      start: current?.start ?? a,
      startTime: current?.startTime ?? at,
      startTransform: transformRef.current,
      pointerType: current?.pointerType ?? 'touch',
      multiTouch: true,
      pinch: {
        transform: transformRef.current,
        center: relativeToCenter({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }),
        distance: Math.hypot(a.x - b.x, a.y - b.y),
      },
    }
    setDragX(0)
  }

  const snapBackIfNearlyFitted = () => {
    const current = transformRef.current
    if (current.scale > MIN_SCALE && current.scale < SNAP_BACK_SCALE) {
      applyTransform(IDENTITY_TRANSFORM)
    }
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if (pointers.current.size >= 2) return
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Synthetic or already-released pointers cannot be captured.
    }
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    // A pending single-tap action must not fire in the middle of a new gesture.
    window.clearTimeout(tapTimer.current)
    setInteracting(true)
    if (pointers.current.size === 2) {
      // A second finger interrupts a swipe; put the track back in place.
      if (gesture.current?.kind === 'swipe') setDragX(0)
      lastTap.current = null
      if (statusRef.current === 'ready') beginPinch(event.timeStamp)
      else gesture.current = { ...(gesture.current as Gesture), kind: 'none', multiTouch: true }
    } else {
      beginSingle({ x: event.clientX, y: event.clientY }, event.pointerType, false, event.timeStamp)
    }
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = gesture.current
    if (!active || !pointers.current.has(event.pointerId)) return
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })

    if (active.kind === 'pinch' && active.pinch) {
      const size = measure()
      if (!size || pointers.current.size < 2) return
      const [a, b] = Array.from(pointers.current.values())
      applyTransform(
        pinchTransform(
          active.pinch,
          {
            center: relativeToCenter({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }),
            distance: Math.hypot(a.x - b.x, a.y - b.y),
          },
          size.container,
          size.content
        ),
        { fromPinch: true }
      )
      return
    }
    if (pointers.current.size !== 1) return

    const delta = { x: event.clientX - active.start.x, y: event.clientY - active.start.y }
    if (active.kind === 'pending' && Math.hypot(delta.x, delta.y) > MOVE_THRESHOLD) {
      // Any drag breaks a tap sequence, so it cannot pair with a later tap.
      lastTap.current = null
      window.clearTimeout(tapTimer.current)
      if (transformRef.current.scale > MIN_SCALE) {
        active.kind = 'pan'
        active.last = active.start
      } else if (active.pointerType !== 'mouse' && Math.abs(delta.x) > Math.abs(delta.y)) {
        active.kind = 'swipe'
      } else active.kind = 'none'
    }
    if (active.kind === 'pan') {
      const size = measure()
      if (!size) return
      // Apply incremental deltas to the live transform, so wheel zoom during a pan sticks.
      const last = active.last ?? active.start
      const live = transformRef.current
      active.last = { x: event.clientX, y: event.clientY }
      applyTransform(
        clampTransform(
          {
            scale: live.scale,
            x: live.x + event.clientX - last.x,
            y: live.y + event.clientY - last.y,
          },
          size.container,
          size.content
        )
      )
    } else if (active.kind === 'swipe') {
      setDragX(rubberBand(delta.x, multiple))
    }
  }

  const finishPointer = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const active = gesture.current
    if (!pointers.current.delete(event.pointerId) || !active) return
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // Already released.
    }

    if (active.kind === 'pinch') {
      snapBackIfNearlyFitted()
      const remaining = Array.from(pointers.current.values())[0]
      if (remaining) {
        // One finger is still down: keep panning from where it is now.
        beginSingle(remaining, active.pointerType, true, event.timeStamp)
      if (gesture.current) gesture.current.last = remaining
        return
      }
      lastTap.current = null
      gesture.current = null
      setInteracting(false)
      return
    }
    if (pointers.current.size > 0) return

    gesture.current = null
    setInteracting(false)
    // Only a pinch that ends near the fitted size snaps back; a tap or click
    // must not undo a small wheel / button zoom.
    if (dragX !== 0) setDragX(0)
    const point = { x: event.clientX, y: event.clientY }
    const delta = { x: point.x - active.start.x, y: point.y - active.start.y }
    const elapsed = event.timeStamp - active.startTime

    if (active.kind === 'swipe') {
      setDragX(0)
      if (!cancelled) {
        const direction = resolveSwipe(delta, elapsed)
        if (multiple && direction !== 0) {
          setSwipeDirection(direction)
          go(direction)
        }
      }
      return
    }
    if (!cancelled && !active.multiTouch && active.kind === 'pending' && isTap(delta, elapsed)) {
      handleTap(point, active.pointerType, active.startTime, event.timeStamp)
    } else {
      lastTap.current = null
    }
  }

  const handleTap = (
    point: Point,
    pointerType: string,
    startedAt: number,
    endedAt: number
  ) => {
    window.clearTimeout(tapTimer.current)
    const windowMs =
      pointerType === 'mouse' ? DOUBLE_CLICK_WINDOW_MS : DOUBLE_TAP_WINDOW_MS
    // Measure from the previous release to this press's start so the second
    // press duration does not eat into the double-tap / double-click window.
    if (
      lastTap.current?.pointerType === pointerType &&
      isDoubleTap(lastTap.current, { at: startedAt, point }, windowMs)
    ) {
      lastTap.current = null
      const size = measure()
      if (size) {
        applyTransform(
          toggleZoom(transformRef.current, relativeToCenter(point), size.container, size.content)
        )
      }
      return
    }
    lastTap.current = { at: endedAt, point, pointerType }
    // A single touch tap shows / hides the controls once it cannot be a double tap.
    if (pointerType !== 'mouse') {
      tapTimer.current = window.setTimeout(
        () => setChromeVisible((visible) => !visible),
        DOUBLE_TAP_WINDOW_MS
      )
    }
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    switch (event.key) {
      case 'ArrowLeft':
        event.preventDefault()
        go(-1)
        break
      case 'ArrowRight':
        event.preventDefault()
        go(1)
        break
      case '+':
      case '=':
        event.preventDefault()
        zoomBy(BUTTON_STEP)
        break
      case '-':
      case '_':
        event.preventDefault()
        zoomBy(1 / BUTTON_STEP)
        break
      case '0':
        event.preventDefault()
        resetZoom()
        break
    }
  }

  const zoomed = transform.scale > MIN_SCALE
  const canZoom = status === 'ready'
  const counter = description ?? t('imageViewer.description', { current: index + 1, total })
  // The current slide paints its own previewSrc while loading, so the
  // placeholder would draw the same thumbnail twice.
  const slideShowsPreview =
    status === 'loading' &&
    !!item.previewSrc &&
    item.previewSrc !== item.src &&
    !failedPreviews.has(item.previewSrc)
  const placeholder =
    status !== 'ready' && !slideShowsPreview
      ? renderPlaceholder?.({
          status,
          alt: item.alt,
          failedPreviewSrc:
            item.previewSrc && failedPreviews.has(item.previewSrc) ? item.previewSrc : undefined,
        })
      : null
  const chromeClass = chromeVisible ? undefined : 'hidden'

  return (
    <DialogPrimitive.Root open onOpenChange={(next) => !next && onClose()}>
      <DialogPrimitive.Portal>
        {/* The overlay registers this layer with Radix's scroll lock, so a parent
            dialog or drawer (e.g. the calendar day view) does not cancel the
            viewer's touch and wheel events. It also keeps pinch-zoom allowed. */}
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black" />
        <DialogPrimitive.Content
          className="dark fixed inset-x-0 top-0 z-50 flex h-dvh max-h-dvh flex-col overflow-hidden bg-black text-white outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0"
          onCloseAutoFocus={onCloseAutoFocus}
          onKeyDown={handleKeyDown}
        >
          <header
            className={cn(
              'flex shrink-0 items-center gap-2 border-b border-white/10 bg-black/80 pb-2 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] pt-[max(0.5rem,env(safe-area-inset-top))]',
              chromeClass
            )}
          >
            <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-x-2.5">
              <DialogPrimitive.Title className="min-w-0 truncate wrap-anywhere text-base leading-5 font-semibold">
                {title}
              </DialogPrimitive.Title>
              {headerExtras}
            </div>
            <DialogPrimitive.Description
              className="shrink-0 text-xs text-white/70 tabular-nums"
              aria-live="polite"
              aria-atomic="true"
            >
              {counter}
            </DialogPrimitive.Description>
            <DialogPrimitive.Close asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-11 shrink-0 text-white hover:bg-white/10 hover:text-white"
                aria-label={labels.close}
              >
                <X className="size-5" aria-hidden />
              </Button>
            </DialogPrimitive.Close>
          </header>

          <div className="relative min-h-0 flex-1">
            <div
              ref={setSurface}
              tabIndex={-1}
              className={cn(
                'absolute inset-0 touch-none select-none overflow-hidden outline-none',
                zoomed ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'
              )}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={(event) => finishPointer(event, false)}
              onPointerCancel={(event) => finishPointer(event, true)}
              onLostPointerCapture={(event) => {
                if (pointers.current.has(event.pointerId)) finishPointer(event, true)
              }}
            >
              {/* Eager, low-priority neighbours double as the swipe previews. */}
              {(multiple ? [-1, 0, 1] : [0]).map((offset) => {
                const current = offset === 0
                const slideIndex = (index + offset + total) % total
                const slide = items[slideIndex]
                const view = current ? transform : IDENTITY_TRANSFORM
                return (
                  <div
                    key={`${position + offset}:${slideIndex}:${slide.src}`}
                    aria-hidden={!current}
                    className={cn(
                      'absolute inset-0 flex items-center justify-center',
                      !interacting && !jumpCut && 'motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out'
                    )}
                    style={{
                      transform: `translate3d(calc(${offset * 100}% + ${view.x + dragX + offset * SLIDE_GAP}px), ${view.y}px, 0) scale(${view.scale})`,
                    }}
                  >
                    {current && placeholder}
                    {(!current || status !== 'error') && (
                      <SlideImage
                        slide={slide}
                        current={current}
                        ready={current && status === 'ready'}
                        status={current ? status : 'loading'}
                        onPreviewError={onPreviewError}
                        attachImage={attachImage}
                        activeImageRef={imageRef}
                        setStatus={setStatus}
                      />
                    )}
                  </div>
                )
              })}
            </div>
            <div
              aria-live="polite"
              aria-atomic="true"
              className="pointer-events-none absolute inset-x-2 bottom-2 flex justify-center"
            >
              {status === 'error' && (
                <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-x-2 rounded-md border border-white/20 bg-black/80 px-2 py-1 text-sm shadow-sm">
                  <span>{labels.loadError}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 border-white/30 bg-transparent px-2 text-white hover:bg-white/10 hover:text-white"
                    onClick={() => {
                      surfaceRef.current?.focus({ preventScroll: true })
                      setStatus('loading')
                    }}
                  >
                    {labels.retry}
                  </Button>
                </div>
              )}
            </div>
          </div>

          <div
            className={cn(
              'shrink-0 border-t border-white/10 bg-black/80 pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))]',
              chromeClass
            )}
          >
            <div className="flex items-center justify-center gap-1 py-1.5">
              {multiple && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-11 text-white hover:bg-white/10 hover:text-white"
                  aria-label={labels.previous}
                  onClick={() => go(-1)}
                >
                  <ChevronLeft className="size-5" aria-hidden />
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-11 text-white hover:bg-white/10 hover:text-white aria-disabled:opacity-50"
                aria-label={labels.zoomOut}
                aria-disabled={!canZoom || transform.scale <= MIN_SCALE}
                onClick={() => zoomBy(1 / BUTTON_STEP)}
              >
                <ZoomOut className="size-5" aria-hidden />
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="h-11 min-w-16 px-2 tabular-nums text-white hover:bg-white/10 hover:text-white aria-disabled:opacity-50"
                aria-label={labels.resetZoom}
                aria-disabled={!zoomed}
                onClick={resetZoom}
              >
                {Math.round(transform.scale * 100)}%
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-11 text-white hover:bg-white/10 hover:text-white aria-disabled:opacity-50"
                aria-label={labels.zoomIn}
                aria-disabled={!canZoom || transform.scale >= MAX_SCALE}
                onClick={() => zoomBy(BUTTON_STEP)}
              >
                <ZoomIn className="size-5" aria-hidden />
              </Button>
              {multiple && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-11 text-white hover:bg-white/10 hover:text-white"
                  aria-label={labels.next}
                  onClick={() => go(1)}
                >
                  <ChevronRight className="size-5" aria-hidden />
                </Button>
              )}
            </div>
            {footer ? (
              <div
                ref={footerRef}
                className={cn(
                  'max-h-[32dvh] overflow-y-auto border-t border-white/10 py-2',
                  footerClassName
                )}
              >
                {footer}
              </div>
            ) : null}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

// Keep loading state on the slide so a neighbour can paint its cached
// thumbnail before the full image arrives, without rerendering the viewer.
const SlideImage = memo(function SlideImage({
  slide,
  current,
  ready,
  status,
  onPreviewError,
  attachImage,
  activeImageRef,
  setStatus,
}: {
  slide: ImageViewerItem
  current: boolean
  ready: boolean
  status: ImageViewerStatus
  onPreviewError: (src: string) => void
  attachImage: (image: HTMLImageElement | null) => void
  activeImageRef: { readonly current: HTMLImageElement | null }
  setStatus: (status: ImageViewerStatus) => void
}) {
  // `decoded`: the full image has loaded and, for neighbours, finished decoding.
  const [decoded, setDecoded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [previewFailed, setPreviewFailed] = useState(false)
  const imageEl = useRef<HTMLImageElement | null>(null)
  const decodePending = useRef(false)
  const wasCurrent = useRef(current)
  // Bumped to re-request an image that failed while it was an offscreen neighbour.
  const [attempt, setAttempt] = useState(0)
  const retriedAfterPreloadFailure = useRef(false)
  const decodeThenReveal = (image: HTMLImageElement) => {
    decodePending.current = true
    image.decode().then(
      () => {
        // Ignore results from an element that a retry has since replaced.
        if (imageEl.current !== image) return
        decodePending.current = false
        setDecoded(true)
        // Only the slide that is still on screen may update the viewer status.
        if (wasCurrent.current && activeImageRef.current === image) setStatus('ready')
      },
      () => {
        // Ignore results from an element that a retry has since replaced.
        if (imageEl.current !== image) return
        // A decode failure (e.g. EncodingError) means the image cannot be shown.
        decodePending.current = false
        setFailed(true)
        if (wasCurrent.current && activeImageRef.current === image) setStatus('error')
      }
    )
  }

  const setImage = useCallback(
    (image: HTMLImageElement | null) => {
      imageEl.current = image
      if (!current) return
      attachImage(image)
      // A cached image attached as current may already be loaded but not decoded.
      if (image?.complete && image.naturalWidth && supportsDecode(image) && !decodePending.current) {
        decodeThenReveal(image)
      }
    },
    // decodeThenReveal only uses refs and stable setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [current, attachImage]
  )

  // A neighbour promoted by a swipe keeps its node. If its decode is still
  // pending, wait for it before calling the image ready; if it had already
  // failed offscreen, surface the error (and retry) now.
  useEffect(() => {
    const promoted = current && !wasCurrent.current
    wasCurrent.current = current
    if (!promoted) return
    const image = imageEl.current
    if (failed || (image?.complete && !image.naturalWidth && image.getAttribute('src'))) {
      if (!retriedAfterPreloadFailure.current) {
        // The offscreen failure may have been transient: try once more in the foreground.
        retriedAfterPreloadFailure.current = true
        setFailed(false)
        setStatus('loading')
        setAttempt((value) => value + 1)
      } else {
        setFailed(true)
        setStatus('error')
      }
    } else if (decodePending.current) {
      setStatus('loading')
    } else if (!decoded && image?.complete && image.naturalWidth && supportsDecode(image)) {
      setStatus('loading')
      decodeThenReveal(image)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, failed, setStatus])

  return (
    <>
      {!decoded &&
        (!current || status === 'loading') &&
        slide.previewSrc &&
        slide.previewSrc !== slide.src &&
        !previewFailed && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={slide.previewSrc}
          alt=""
          draggable={false}
          onError={() => {
            setPreviewFailed(true)
            onPreviewError(slide.previewSrc!)
          }}
          className="pointer-events-none absolute inset-0 size-full object-contain"
        />
      )}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        key={attempt}
        ref={setImage}
        src={slide.src}
        alt={current ? slide.alt : ''}
        draggable={false}
        onContextMenu={(event) => event.stopPropagation()}
        loading="eager"
        decoding="async"
        fetchPriority={current ? 'high' : 'low'}
        className={cn(
          // Fill the stage like the previewSrc thumbnail and beta's lightbox, so a
          // small screenshot does not change size when the full image arrives.
          'absolute inset-0 size-full object-contain',
          // Let the browser offer "Save image" / "Copy image" on the shown image.
          !(current && ready) && 'pointer-events-none',
          !decoded && !ready && 'opacity-0'
        )}
        onLoad={({ currentTarget }) => {
          if (supportsDecode(currentTarget)) {
            // Wait for decoding so the preview stays until the picture can paint.
            // Neighbours also decode offscreen so the first drag doesn't have to do it.
            decodeThenReveal(currentTarget)
            return
          }
          if (current) setStatus('ready')
          setDecoded(true)
        }}
        onError={() => {
          decodePending.current = false
          setFailed(true)
          if (current) setStatus('error')
        }}
      />
    </>
  )
})
