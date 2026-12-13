import { describe, expect, it } from "vitest"
import {
  DOUBLE_CLICK_WINDOW_MS,
  DOUBLE_TAP_SCALE,
  IDENTITY_TRANSFORM,
  MAX_SCALE,
  clampTransform,
  isDoubleTap,
  isTap,
  maxOffset,
  pinchTransform,
  resolveSwipe,
  rubberBand,
  toggleZoom,
  wheelScaleFactor,
  zoomAround,
} from "./image-viewer-gestures"

const container = { width: 390, height: 600 }
const content = { width: 390, height: 220 } // landscape chart fitted to a phone

describe("maxOffset", () => {
  it("allows no pan while the image is smaller than the stage on that axis", () => {
    expect(maxOffset(1, container, content)).toEqual({ x: 0, y: 0 })
    // Height stays inside the stage until 600 / 220 ≈ 2.7×.
    expect(maxOffset(2, container, content)).toEqual({ x: 195, y: 0 })
  })

  it("grows with the scale once the image overflows", () => {
    expect(maxOffset(4, container, content)).toEqual({ x: 585, y: 140 })
  })
})

describe("clampTransform", () => {
  it("resets to identity at 1×", () => {
    expect(clampTransform({ scale: 1, x: 40, y: 10 }, container, content)).toEqual(
      IDENTITY_TRANSFORM
    )
    expect(clampTransform({ scale: 0.4, x: 5, y: 5 }, container, content)).toEqual(
      IDENTITY_TRANSFORM
    )
  })

  it("clamps scale and pan to the image bounds", () => {
    const result = clampTransform({ scale: 99, x: 5000, y: -5000 }, container, content)
    expect(result.scale).toBe(MAX_SCALE)
    expect(result.x).toBe(maxOffset(MAX_SCALE, container, content).x)
    expect(result.y).toBe(-maxOffset(MAX_SCALE, container, content).y)
  })

  it("ignores a non-finite scale", () => {
    expect(clampTransform({ scale: Number.NaN, x: 3, y: 3 }, container, content)).toEqual(
      IDENTITY_TRANSFORM
    )
  })
})

describe("zoomAround", () => {
  it("keeps the content under the anchor fixed on screen", () => {
    const anchor = { x: 100, y: 0 }
    const next = zoomAround(IDENTITY_TRANSFORM, 2, anchor, container, content)
    expect(next.scale).toBe(2)
    // A point at content coordinate c sits at x + c * scale; it must stay at 100.
    const contentPoint = anchor.x // identity transform: content coordinate == screen
    expect(next.x + contentPoint * next.scale).toBe(anchor.x)
  })

  it("clamps when the anchor is near an edge", () => {
    const next = zoomAround(IDENTITY_TRANSFORM, 2, { x: -300, y: 0 }, container, content)
    expect(next.x).toBe(195)
  })
})

describe("pinchTransform", () => {
  const start = {
    transform: IDENTITY_TRANSFORM,
    center: { x: 0, y: 0 },
    distance: 100,
  }

  it("scales proportionally to the finger distance", () => {
    expect(
      pinchTransform(start, { center: { x: 0, y: 0 }, distance: 250 }, container, content)
        .scale
    ).toBe(2.5)
  })

  it("pans with the centre of the two fingers", () => {
    const result = pinchTransform(
      start,
      { center: { x: 30, y: 0 }, distance: 200 },
      container,
      content
    )
    expect(result.scale).toBe(2)
    expect(result.x).toBe(30)
  })

  it("never exceeds the zoom limits", () => {
    expect(
      pinchTransform(start, { center: { x: 0, y: 0 }, distance: 10_000 }, container, content)
        .scale
    ).toBe(MAX_SCALE)
    expect(
      pinchTransform(start, { center: { x: 0, y: 0 }, distance: 1 }, container, content)
    ).toEqual(IDENTITY_TRANSFORM)
  })

  it("is a no-op for a degenerate gesture", () => {
    expect(
      pinchTransform({ ...start, distance: 0 }, { center: { x: 0, y: 0 }, distance: 50 }, container, content)
    ).toBe(start.transform)
  })
})

describe("toggleZoom", () => {
  it("zooms in on the first double tap and out on the second", () => {
    const zoomed = toggleZoom(IDENTITY_TRANSFORM, { x: 0, y: 0 }, container, content)
    expect(zoomed.scale).toBe(DOUBLE_TAP_SCALE)
    expect(toggleZoom(zoomed, { x: 0, y: 0 }, container, content)).toEqual(IDENTITY_TRANSFORM)
  })
})

describe("wheelScaleFactor", () => {
  it("zooms in when scrolling up and out when scrolling down", () => {
    expect(wheelScaleFactor(-100, 0, false)).toBeGreaterThan(1)
    expect(wheelScaleFactor(100, 0, false)).toBeLessThan(1)
  })

  it("is more sensitive for trackpad pinch (ctrl+wheel)", () => {
    expect(wheelScaleFactor(-10, 0, true)).toBeGreaterThan(wheelScaleFactor(-10, 0, false))
  })

  it("bounds a huge delta", () => {
    expect(wheelScaleFactor(-1e9, 0, true)).toBe(wheelScaleFactor(-120, 0, true))
  })
})

describe("resolveSwipe", () => {
  it("goes to the next image on a left swipe and the previous on a right swipe", () => {
    expect(resolveSwipe({ x: -120, y: 4 }, 300)).toBe(1)
    expect(resolveSwipe({ x: 120, y: -4 }, 300)).toBe(-1)
  })

  it("accepts a short but fast flick", () => {
    expect(resolveSwipe({ x: -40, y: 0 }, 60)).toBe(1)
  })

  it("ignores slow short drags, tiny moves and mostly vertical drags", () => {
    expect(resolveSwipe({ x: -40, y: 0 }, 900)).toBe(0)
    expect(resolveSwipe({ x: -10, y: 0 }, 10)).toBe(0)
    expect(resolveSwipe({ x: -80, y: 140 }, 200)).toBe(0)
  })
})

describe("taps", () => {
  it("separates taps from drags", () => {
    expect(isTap({ x: 2, y: 3 }, 120)).toBe(true)
    expect(isTap({ x: 30, y: 0 }, 120)).toBe(false)
    expect(isTap({ x: 0, y: 0 }, 800)).toBe(false)
  })

  it("detects a double tap by time and distance", () => {
    const first = { at: 1000, point: { x: 100, y: 100 } }
    expect(isDoubleTap(null, first)).toBe(false)
    expect(isDoubleTap(first, { at: 1200, point: { x: 110, y: 104 } })).toBe(true)
    expect(isDoubleTap(first, { at: 1500, point: { x: 100, y: 100 } })).toBe(false)
    expect(isDoubleTap(first, { at: 1450, point: { x: 100, y: 100 } }, DOUBLE_CLICK_WINDOW_MS)).toBe(true)
    expect(isDoubleTap(first, { at: 1600, point: { x: 100, y: 100 } }, DOUBLE_CLICK_WINDOW_MS)).toBe(false)
    expect(isDoubleTap(first, { at: 950, point: { x: 100, y: 100 } })).toBe(false)
    expect(isDoubleTap(first, { at: 1100, point: { x: 300, y: 100 } })).toBe(false)
  })
})

describe("rubberBand", () => {
  it("resists dragging when there is nowhere to go", () => {
    expect(rubberBand(100, true)).toBe(100)
    expect(rubberBand(100, false)).toBe(25)
  })
})
