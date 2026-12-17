/**
 * Pure zoom / pan / swipe maths for the fullscreen image viewer.
 *
 * The viewer renders the image centred inside its stage and applies
 * `translate(x, y) scale(s)` with a centre transform origin. Every point is
 * therefore expressed relative to the stage centre, and the pan offset is
 * limited so the zoomed image never leaves a gap inside the stage.
 */

export const MIN_SCALE = 1
export const MAX_SCALE = 6
/** Scale applied by a double tap / double click on the unzoomed image. */
export const DOUBLE_TAP_SCALE = 2.5
/** Below this scale a released pinch snaps back to the fitted image. */
export const SNAP_BACK_SCALE = 1.05

export const SWIPE_MIN_DISTANCE = 56
export const SWIPE_FAST_DISTANCE = 28
export const SWIPE_FAST_VELOCITY = 0.45 // px per ms
export const TAP_MAX_DISTANCE = 10
export const TAP_MAX_DURATION_MS = 300
export const DOUBLE_TAP_WINDOW_MS = 300
export const DOUBLE_CLICK_WINDOW_MS = 500
export const DOUBLE_TAP_MAX_DISTANCE = 32

export type Point = { x: number; y: number }
export type Size = { width: number; height: number }
export type ViewTransform = { scale: number; x: number; y: number }

export const IDENTITY_TRANSFORM: ViewTransform = { scale: 1, x: 0, y: 0 }

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return MIN_SCALE
  return clamp(scale, MIN_SCALE, MAX_SCALE)
}

/** Largest allowed |offset| per axis for the given scale. */
export function maxOffset(scale: number, container: Size, content: Size): Point {
  return {
    x: Math.max(0, (content.width * scale - container.width) / 2),
    y: Math.max(0, (content.height * scale - container.height) / 2),
  }
}

export function clampTransform(
  transform: ViewTransform,
  container: Size,
  content: Size
): ViewTransform {
  const scale = clampScale(transform.scale)
  if (scale <= MIN_SCALE) return IDENTITY_TRANSFORM
  const max = maxOffset(scale, container, content)
  return {
    scale,
    x: clamp(transform.x, -max.x, max.x),
    y: clamp(transform.y, -max.y, max.y),
  }
}

/**
 * Change the scale while keeping the content under `anchor` (relative to the
 * stage centre) fixed on screen.
 */
export function zoomAround(
  transform: ViewTransform,
  nextScale: number,
  anchor: Point,
  container: Size,
  content: Size
): ViewTransform {
  const scale = clampScale(nextScale)
  const ratio = scale / transform.scale
  return clampTransform(
    {
      scale,
      x: anchor.x - (anchor.x - transform.x) * ratio,
      y: anchor.y - (anchor.y - transform.y) * ratio,
    },
    container,
    content
  )
}

export type PinchStart = {
  transform: ViewTransform
  center: Point
  distance: number
}

/** Transform for a two-finger gesture, relative to where it started. */
export function pinchTransform(
  start: PinchStart,
  current: { center: Point; distance: number },
  container: Size,
  content: Size
): ViewTransform {
  if (start.distance <= 0) return start.transform
  const scale = clampScale(
    (start.transform.scale * current.distance) / start.distance
  )
  const ratio = scale / start.transform.scale
  return clampTransform(
    {
      scale,
      x: current.center.x - (start.center.x - start.transform.x) * ratio,
      y: current.center.y - (start.center.y - start.transform.y) * ratio,
    },
    container,
    content
  )
}

/** Double tap: zoom in around the tap, or back out when already zoomed. */
export function toggleZoom(
  transform: ViewTransform,
  anchor: Point,
  container: Size,
  content: Size
): ViewTransform {
  if (transform.scale > MIN_SCALE + 0.01) return IDENTITY_TRANSFORM
  return zoomAround(transform, DOUBLE_TAP_SCALE, anchor, container, content)
}

/** Multiplicative zoom step for a wheel event (trackpad pinch sends ctrl+wheel). */
export function wheelScaleFactor(
  deltaY: number,
  deltaMode: number,
  ctrlKey: boolean
): number {
  const lines = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 100 : deltaY
  const sensitivity = ctrlKey ? 0.01 : 0.0015
  return Math.exp(-clamp(lines, -120, 120) * sensitivity)
}

/**
 * Decide whether a horizontal drag on the unzoomed image is a swipe.
 * Returns +1 for "next" (finger moved left), -1 for "previous", 0 otherwise.
 */
export function resolveSwipe(
  delta: Point,
  elapsedMs: number
): -1 | 0 | 1 {
  const distance = Math.abs(delta.x)
  if (distance < SWIPE_FAST_DISTANCE) return 0
  // Mostly vertical drags are not a browse gesture.
  if (distance < Math.abs(delta.y) * 1.2) return 0
  const velocity = distance / Math.max(elapsedMs, 1)
  if (distance >= SWIPE_MIN_DISTANCE || velocity >= SWIPE_FAST_VELOCITY) {
    return delta.x < 0 ? 1 : -1
  }
  return 0
}

export function isTap(delta: Point, elapsedMs: number): boolean {
  return (
    Math.hypot(delta.x, delta.y) <= TAP_MAX_DISTANCE &&
    elapsedMs <= TAP_MAX_DURATION_MS
  )
}

export function isDoubleTap(
  previous: { at: number; point: Point } | null,
  current: { at: number; point: Point },
  windowMs: number = DOUBLE_TAP_WINDOW_MS
): boolean {
  if (!previous) return false
  const gap = current.at - previous.at
  return (
    gap >= 0 &&
    gap <= windowMs &&
    Math.hypot(
      current.point.x - previous.point.x,
      current.point.y - previous.point.y
    ) <= DOUBLE_TAP_MAX_DISTANCE
  )
}

/** Dragging past the first / last image (or with a single image) resists. */
export function rubberBand(delta: number, canMove: boolean): number {
  return canMove ? delta : delta * 0.25
}
